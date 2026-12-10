<?php
if (isset($_SERVER['SCRIPT_FILENAME']) && @realpath((string) $_SERVER['SCRIPT_FILENAME']) === __FILE__) {
    http_response_code(404); // библиотека, не эндпоинт
    exit;
}
/**
 * Дикий Лес: присутствие игроков (ДЛ-20).
 *
 * Медленный канал и запасной вариант realtime: клиент раз в несколько секунд присылает позицию,
 * анимацию и эмоцию, сервер пишет их в forest_presence и отдаёт блок near — ближайших игроков
 * (до 20 в радиусе 150 м) и чужие деревни (до 500 м) с упрощённым силуэтом готовых построек.
 *
 * Формат near компактный, массивы вместо объектов (как в плане):
 *   players: [[id, name, level, x, z, ry, anim, emote, age], ...]
 *   villages: [[id, name, level, x, z, [[type, dx, dz, rot, level], ...]], ...]
 * Координаты округлены до 0,1 м, угол до 0,01 рад, постройки — смещения от центра деревни.
 * Сетка интереса — 128 м, один индекс (cell, ts); записи старше presence_ttl_s не показываются.
 */
require_once __DIR__ . '/formulas.php';

/** Допустимые анимации: тот же порядок, что ANIM в realtime/lib/proto.js и STATE_NAMES. */
function wf_presence_anims(): array
{
    return ['idle', 'walk', 'run', 'chop', 'carry', 'sleep', 'scared', 'eat'];
}

/** Допустимые эмодзи-жесты: тот же список, что EMO в протоколе realtime. */
function wf_presence_emotes(): array
{
    return ['wave', 'axe', 'heart', 'fire', 'shake', 'laugh'];
}

/** Размер ячейки сетки интереса, м (limits.presence_cell_m, по умолчанию 128). */
function wf_presence_cell_m(): int
{
    return max(16, (int) forest_config('limits.presence_cell_m'));
}

/**
 * Ключ ячейки сетки. Смещение 1024 ячейки покрывает мир ±100 км при шаге 128 м;
 * формула целочисленная и повторяется на клиенте только для отладки.
 */
function wf_presence_cell(float $x, float $z, ?int $cellM = null): int
{
    $m = $cellM !== null ? max(1, $cellM) : wf_presence_cell_m();
    $cx = (int) floor($x / $m);
    $cz = (int) floor($z / $m);

    return (($cx + 1024) * 2048) + ($cz + 1024);
}

/** Девять ячеек 3×3 вокруг точки: сама и восемь соседних. */
function wf_presence_cells_around(float $x, float $z, ?int $cellM = null): array
{
    $m = $cellM !== null ? max(1, $cellM) : wf_presence_cell_m();
    $cx = (int) floor($x / $m);
    $cz = (int) floor($z / $m);
    $out = [];
    for ($dx = -1; $dx <= 1; $dx++) {
        for ($dz = -1; $dz <= 1; $dz++) {
            $out[] = (($cx + $dx + 1024) * 2048) + ($cz + $dz + 1024);
        }
    }

    return $out;
}

/** Анимация из запроса: неизвестная заменяется на idle. */
function wf_presence_anim($value): string
{
    $name = is_string($value) ? strtolower(trim($value)) : '';

    return in_array($name, wf_presence_anims(), true) ? $name : 'idle';
}

/** Эмоция из запроса: неизвестная или пустая — пустая строка. */
function wf_presence_emote($value): string
{
    $name = is_string($value) ? strtolower(trim($value)) : '';

    return in_array($name, wf_presence_emotes(), true) ? $name : '';
}

/** Свежая ли запись присутствия: старше presence_ttl_s не показываем. */
function wf_presence_fresh(int $ts, int $now): bool
{
    return $ts > 0 && $now - $ts <= (int) forest_config('limits.presence_ttl_s');
}

/**
 * Компактная запись игрока для near: [id, name, level, x, z, ry, anim, emote, age].
 * $p — строка из forest_presence + join forest_players (village_name, xp).
 */
function wf_presence_pack_player(array $p, int $now): array
{
    $level = wf_level_from_xp((int) ($p['xp'] ?? 0));

    return [
        (int) $p['player_id'],
        (string) ($p['village_name'] ?? ''),
        (int) $level['level'],
        round((float) $p['x'], 1),
        round((float) $p['z'], 1),
        round((float) $p['ry'], 2),
        wf_presence_anim($p['anim'] ?? ''),
        wf_presence_emote($p['emote'] ?? ''),
        max(0, $now - (int) $p['ts']),
    ];
}

/**
 * Компактная запись деревни для near: [id, name, level, x, z, buildings].
 * $cx, $cz — центр деревни; постройки задаются смещениями от него.
 * $buildings — строки forest_buildings (type, x, z, rot).
 */
function wf_presence_pack_village(array $v, array $buildings, float $cx, float $cz): array
{
    $level = wf_level_from_xp((int) ($v['xp'] ?? 0));
    $list = [];
    foreach ($buildings as $b) {
        $list[] = [
            (string) $b['type'],
            round((float) $b['x'] - $cx, 1),
            round((float) $b['z'] - $cz, 1),
            (int) $b['rot'],
            max(1, (int) $b['level']),
        ];
    }

    return [
        (int) $v['player_id'],
        (string) $v['village_name'],
        (int) $level['level'],
        round($cx, 1),
        round($cz, 1),
        $list,
    ];
}

/** Записать или обновить присутствие игрока (одна строка на игрока). */
function wf_presence_touch($conn, int $playerId, float $x, float $z, float $ry, string $anim, string $emote, int $now): void
{
    $cell = wf_presence_cell($x, $z);
    $anim = wf_presence_anim($anim);
    $emote = wf_presence_emote($emote);
    $stmt = $conn->prepare(
        'INSERT INTO `forest_presence` (`player_id`, `x`, `z`, `ry`, `anim`, `emote`, `cell`, `ts`) VALUES (?, ?, ?, ?, ?, ?, ?, ?) '
        . 'ON DUPLICATE KEY UPDATE `x` = VALUES(`x`), `z` = VALUES(`z`), `ry` = VALUES(`ry`), `anim` = VALUES(`anim`), '
        . '`emote` = VALUES(`emote`), `cell` = VALUES(`cell`), `ts` = VALUES(`ts`)'
    );
    if (!$stmt) {
        throw new RuntimeException('Не удалось записать присутствие игрока.');
    }
    $stmt->bind_param('idddssii', $playerId, $x, $z, $ry, $anim, $emote, $cell, $now);
    $stmt->execute();
    $stmt->close();
}

/**
 * Ближайшие игроки и деревни для блока near.
 * $row — актуальная строка forest_players игрока (pos_x, pos_z, player_id).
 */
function wf_presence_near($conn, array $row, int $now): array
{
    $selfId = (int) $row['player_id'];
    $selfX = (float) $row['pos_x'];
    $selfZ = (float) $row['pos_z'];
    $radius = (float) forest_config('limits.presence_radius_m');
    $max = max(1, (int) forest_config('limits.presence_max'));
    $ttl = (int) forest_config('limits.presence_ttl_s');
    $cells = wf_presence_cells_around($selfX, $selfZ);
    $cellList = implode(',', array_map('intval', $cells));

    // Игроки: 3×3 ячейки, затем точная дальность и сортировка (ближайшие первыми).
    $shown = [];
    $sql = 'SELECT p.`player_id`, p.`x`, p.`z`, p.`ry`, p.`anim`, p.`emote`, p.`ts`, pl.`village_name`, pl.`xp` '
        . 'FROM `forest_presence` p JOIN `forest_players` pl ON pl.`player_id` = p.`player_id` '
        . 'WHERE p.`cell` IN (' . $cellList . ') AND p.`player_id` <> ' . $selfId
        . ' AND p.`ts` >= ' . ($now - $ttl) . " AND pl.`village_name` <> ''";
    $res = $conn->query($sql);
    while ($res && ($p = $res->fetch_assoc())) {
        $d = hypot((float) $p['x'] - $selfX, (float) $p['z'] - $selfZ);
        if ($d > $radius) {
            continue;
        }
        $p['_d'] = $d;
        $shown[] = $p;
    }
    usort($shown, static function ($a, $b) {
        return ($a['_d'] <=> $b['_d']) ?: ((int) $a['player_id'] <=> (int) $b['player_id']);
    });
    $shown = array_slice($shown, 0, $max);
    $players = array_map(static function ($p) use ($now) {
        return wf_presence_pack_player($p, $now);
    }, $shown);

    // Деревни: центр спавна в радиусе villages_radius_m, имя и уровень.
    $vRadius = (float) forest_config('limits.villages_radius_m');
    $vMax = max(1, (int) forest_config('limits.presence_villages_max'));
    $villages = [];
    $stmt = $conn->prepare('SELECT `player_id`, `village_name`, `spawn_x`, `spawn_z`, `xp` FROM `forest_players` '
        . "WHERE `player_id` <> ? AND `village_name` <> '' AND `spawn_x` BETWEEN ? AND ? AND `spawn_z` BETWEEN ? AND ?");
    if (!$stmt) {
        throw new RuntimeException('Не удалось прочитать деревни.');
    }
    $x1 = $selfX - $vRadius;
    $x2 = $selfX + $vRadius;
    $z1 = $selfZ - $vRadius;
    $z2 = $selfZ + $vRadius;
    $stmt->bind_param('idddd', $selfId, $x1, $x2, $z1, $z2);
    $stmt->execute();
    $res = $stmt->get_result();
    while ($res && ($v = $res->fetch_assoc())) {
        $d = hypot((float) $v['spawn_x'] - $selfX, (float) $v['spawn_z'] - $selfZ);
        if ($d > $vRadius) {
            continue;
        }
        $v['_d'] = $d;
        $villages[] = $v;
    }
    $stmt->close();
    usort($villages, static function ($a, $b) {
        return ($a['_d'] <=> $b['_d']) ?: ((int) $a['player_id'] <=> (int) $b['player_id']);
    });
    $villages = array_slice($villages, 0, $vMax);

    // Готовые постройки всех показанных деревень одним запросом; не больше лимита на деревню.
    $byPlayer = [];
    if ($villages) {
        $ids = implode(',', array_map(static function ($v) {
            return (int) $v['player_id'];
        }, $villages));
        $bMax = max(1, (int) forest_config('limits.presence_village_buildings_max'));
        $res = $conn->query('SELECT `player_id`, `type`, `x`, `z`, `rot`, `level` FROM `forest_buildings` '
            . "WHERE `player_id` IN (" . $ids . ") AND `state` = 'ready' ORDER BY `player_id`, `level` DESC, `id`");
        while ($res && ($b = $res->fetch_assoc())) {
            $pid = (int) $b['player_id'];
            if (!isset($byPlayer[$pid])) {
                $byPlayer[$pid] = [];
            }
            if (count($byPlayer[$pid]) < $bMax) {
                $byPlayer[$pid][] = $b;
            }
        }
    }
    $outVillages = [];
    foreach ($villages as $v) {
        $pid = (int) $v['player_id'];
        $outVillages[] = wf_presence_pack_village($v, $byPlayer[$pid] ?? [], (float) $v['spawn_x'], (float) $v['spawn_z']);
    }

    return ['ts' => $now, 'players' => $players, 'villages' => $outVillages];
}

/** Удалить записи присутствия старше TTL. Возвращает число удалённых строк. */
function wf_presence_cleanup($conn, int $now): int
{
    $ttl = (int) forest_config('limits.presence_ttl_s');
    $stmt = $conn->prepare('DELETE FROM `forest_presence` WHERE `ts` < ? LIMIT 200');
    if (!$stmt) {
        return 0;
    }
    $before = $now - $ttl;
    $stmt->bind_param('i', $before);
    $stmt->execute();
    $n = $stmt->affected_rows;
    $stmt->close();

    return max(0, (int) $n);
}
