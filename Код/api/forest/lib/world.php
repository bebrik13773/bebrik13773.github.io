<?php
if (isset($_SERVER['SCRIPT_FILENAME']) && @realpath((string) $_SERVER['SCRIPT_FILENAME']) === __FILE__) {
    http_response_code(404); // библиотека, не эндпоинт
    exit;
}
/**
 * Дикий Лес: общий мир (ДЛ-21). Журнал `forest_chunk_changes` — источник правды: по нему клиент получает
 * изменения других игроков без перезагрузки. Одна и та же выборка служит потоком (id > cursor) и снимком
 * только что загруженных чанков (box_cursor от 0), поэтому отдельная таблица снимков не нужна.
 * Здесь же зона защиты вокруг чужой деревни (world.village_protect_m).
 */
require_once __DIR__ . '/common.php';
require_once __DIR__ . '/worldgen.php';
require_once __DIR__ . '/rt.php';

/**
 * Виды изменений, которые видит клиент. spawn_cell (занятость места) и pond (пруд строится при входе)
 * в поток не попадают. tree_planted пока не используется: саженцы приходят отдельным списком (ДЛ-19).
 */
function wf_world_kinds(): array
{
    return ['tree_felled', 'stump_uprooted', 'clearing', 'building', 'building_ready', 'building_removed'];
}

/** Запись изменения в журнал по координатам: чанк считается из x, z. false = такая запись (kind + key) уже есть. */
function wf_world_insert($conn, string $kind, string $key, int $x, int $z, array $data, int $byPlayer): bool
{
    return wf_world_insert_chunk($conn, $kind, wf_wg_fdiv($x, 32), wf_wg_fdiv($z, 32), $key, $data, $byPlayer);
}

/**
 * Изменения текущего запроса для быстрой доставки (РТ-07). Источник правды остаётся журнал: fanout только
 * ускоряет доставку, а при потере клиент получит те же записи обычным sync по курсору.
 */
function wf_world_pending_store(?array $list = null): array
{
    static $pending = [];
    if ($list !== null) {
        $pending = $list;
    }

    return $pending;
}

/** Сбросить накопленные изменения (в начале sync, до обработки действий). */
function wf_world_pending_reset(): void
{
    wf_world_pending_store([]);
}

/** Запомнить созданную запись журнала для fanout. */
function wf_world_pending_add(array $change): void
{
    $pending = wf_world_pending_store();
    $pending[] = $change;
    wf_world_pending_store($pending);
}

/** Накопленные изменения текущего запроса (в порядке создания). */
function wf_world_pending(): array
{
    return wf_world_pending_store();
}

/** Запись изменения в журнал с явным чанком (дерево знает свой чанк из id). false = дубль. */
function wf_world_insert_chunk($conn, string $kind, int $cx, int $cz, string $key, array $data, int $byPlayer): bool
{
    $json = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    $now = time();
    $stmt = $conn->prepare('INSERT IGNORE INTO `forest_chunk_changes` (`cx`, `cz`, `kind`, `ckey`, `data`, `by_player`, `ts`) VALUES (?, ?, ?, ?, ?, ?, ?)');
    if (!$stmt) {
        throw new RuntimeException('Не удалось записать изменение мира.');
    }
    $stmt->bind_param('iisssii', $cx, $cz, $kind, $key, $json, $byPlayer, $now);
    $stmt->execute();
    $created = $stmt->affected_rows > 0;
    $id = $created ? (int) $conn->insert_id : 0;
    $stmt->close();

    if ($created && in_array($kind, wf_world_kinds(), true)) {
        wf_world_pending_add([
            'id' => $id, 'cx' => $cx, 'cz' => $cz, 'kind' => $kind, 'key' => $key,
            'data' => $data, 'ts' => $now,
        ]);
    }

    return $created;
}

/** Текущий максимум id журнала: с него клиент начинает живой поток после полного состояния. */
function wf_world_cursor($conn): int
{
    $res = $conn->query('SELECT COALESCE(MAX(`id`), 0) AS `c` FROM `forest_chunk_changes`');
    if (!$res) {
        return 0;
    }
    $r = $res->fetch_assoc();

    return (int) ($r['c'] ?? 0);
}

/** Рамка чанков вокруг игрока, внутри которой сервер отдаёт изменения. */
function wf_world_ring(array $row): array
{
    $rad = max(1, (int) forest_config('trees.chop.state_radius_chunks'));
    $pcx = wf_wg_fdiv((int) floor((float) $row['pos_x']), 32);
    $pcz = wf_wg_fdiv((int) floor((float) $row['pos_z']), 32);

    return [$pcx - $rad, $pcz - $rad, $pcx + $rad, $pcz + $rad];
}

/**
 * Видимая рамка: клиент присылает свои загруженные чанки [x0, z0, x1, z1], сервер обрезает её кольцом вокруг
 * игрока (нельзя запросить весь мир). Без рамки или при мусоре — кольцо.
 */
function wf_world_box(array $row, $box): array
{
    $ring = wf_world_ring($row);
    if (!is_array($box) || count($box) !== 4) {
        return $ring;
    }
    $v = [];
    foreach (array_values($box) as $n) {
        if (!is_numeric($n)) {
            return $ring;
        }
        $v[] = (int) floor((float) $n);
    }
    [$x0, $z0, $x1, $z1] = $v;
    if ($x0 > $x1) {
        [$x0, $x1] = [$x1, $x0];
    }
    if ($z0 > $z1) {
        [$z0, $z1] = [$z1, $z0];
    }
    $x0 = max($x0, $ring[0]);
    $z0 = max($z0, $ring[1]);
    $x1 = min($x1, $ring[2]);
    $z1 = min($z1, $ring[3]);
    if ($x1 < $x0 || $z1 < $z0) {
        return $ring;
    }

    return [$x0, $z0, $x1, $z1];
}

/**
 * Страница журнала в рамке чанков после курсора. Возвращает ['list' => [...], 'cursor' => последний id, 'more' => bool].
 * Запись: id, kind, key, data, by. Порядок по id — клиент применяет идемпотентно, повтор безопасен.
 */
function wf_world_page($conn, array $box, int $cursor, int $limit): array
{
    $limit = max(1, $limit);
    $kinds = "'" . implode("','", wf_world_kinds()) . "'";
    $sql = 'SELECT `id`, `kind`, `ckey`, `data`, `by_player` FROM `forest_chunk_changes`'
        . ' WHERE `id` > ? AND `cx` BETWEEN ? AND ? AND `cz` BETWEEN ? AND ? AND `kind` IN (' . $kinds . ')'
        . ' ORDER BY `id` LIMIT ?';
    $stmt = $conn->prepare($sql);
    if (!$stmt) {
        throw new RuntimeException('Не удалось прочитать изменения мира.');
    }
    $take = $limit + 1;
    $stmt->bind_param('iiiiii', $cursor, $box[0], $box[2], $box[1], $box[3], $take);
    $stmt->execute();
    $res = $stmt->get_result();
    $list = [];
    $last = $cursor;
    $more = false;
    while ($res && ($r = $res->fetch_assoc())) {
        if (count($list) >= $limit) {
            $more = true;
            break;
        }
        $data = json_decode((string) $r['data'], true);
        $list[] = [
            'id' => (int) $r['id'],
            'kind' => (string) $r['kind'],
            'key' => (string) $r['ckey'],
            'data' => is_array($data) ? $data : (object) [],
            'by' => (int) $r['by_player'],
        ];
        $last = (int) $r['id'];
    }
    $stmt->close();

    return ['list' => $list, 'cursor' => $last, 'more' => $more];
}

/**
 * Блок changes для sync. $in: cursor (живой поток), box (рамка чанков), box_cursor (снимок загруженных чанков).
 * Если курсоры равны, обе части — одна выборка (обычный случай).
 */
function wf_world_changes($conn, array $row, $in): array
{
    $in = is_array($in) ? $in : [];
    $limit = max(1, (int) forest_config('limits.changes_per_sync'));
    $cursor = isset($in['cursor']) && is_numeric($in['cursor']) ? max(0, (int) $in['cursor']) : 0;
    $boxCursor = isset($in['box_cursor']) && is_numeric($in['box_cursor']) ? max(0, (int) $in['box_cursor']) : 0;
    $box = wf_world_box($row, $in['box'] ?? null);
    if ($boxCursor === $cursor) {
        $page = wf_world_page($conn, $box, $cursor, $limit);

        return [
            'cursor' => $page['cursor'], 'list' => $page['list'], 'more' => $page['more'],
            'box' => $box, 'box_cursor' => $page['cursor'], 'box_list' => $page['list'], 'box_more' => $page['more'],
        ];
    }
    $live = wf_world_page($conn, $box, $cursor, $limit);
    $snap = wf_world_page($conn, $box, $boxCursor, $limit);

    return [
        'cursor' => $live['cursor'], 'list' => $live['list'], 'more' => $live['more'],
        'box' => $box, 'box_cursor' => $snap['cursor'], 'box_list' => $snap['list'], 'box_more' => $snap['more'],
    ];
}

/** Все поляны рядом (свои и чужие): деревья внутри них не рисуются. Список для полного состояния. */
function wf_world_clearings_near($conn, array $row): array
{
    $box = wf_world_ring($row);
    $stmt = $conn->prepare('SELECT `data` FROM `forest_chunk_changes` WHERE `kind` = \'clearing\' AND `cx` BETWEEN ? AND ? AND `cz` BETWEEN ? AND ? ORDER BY `id` LIMIT 500');
    $stmt->bind_param('iiii', $box[0], $box[2], $box[1], $box[3]);
    $stmt->execute();
    $res = $stmt->get_result();
    $out = [];
    $seen = [];
    while ($res && ($r = $res->fetch_assoc())) {
        $data = json_decode((string) $r['data'], true);
        if (!is_array($data) || !isset($data['x'], $data['z'], $data['r'])) {
            continue;
        }
        $x = (float) $data['x'];
        $z = (float) $data['z'];
        $k = round($x, 1) . ':' . round($z, 1);
        if (isset($seen[$k])) {
            continue;
        }
        $seen[$k] = true;
        $out[] = ['x' => $x, 'z' => $z, 'r' => (float) $data['r']];
    }
    $stmt->close();

    return $out;
}

/**
 * Ближайшая чужая деревня, в защитную зону которой попадает точка (центр — спавн деревни).
 * Возвращает ['player' => id, 'name' => имя, 'x' =>, 'z' =>, 'dist' =>] или null.
 */
function wf_world_foreign_village_near($conn, int $playerId, float $x, float $z): ?array
{
    $r = (float) forest_config('world.village_protect_m');
    $stmt = $conn->prepare('SELECT `player_id`, `village_name`, `spawn_x`, `spawn_z` FROM `forest_players` WHERE `spawn_x` BETWEEN ? AND ? AND `spawn_z` BETWEEN ? AND ? AND `player_id` <> ? AND `village_name` <> \'\' LIMIT 50');
    if (!$stmt) {
        return null;
    }
    $x0 = $x - $r;
    $x1 = $x + $r;
    $z0 = $z - $r;
    $z1 = $z + $r;
    $stmt->bind_param('ddddi', $x0, $x1, $z0, $z1, $playerId);
    $stmt->execute();
    $res = $stmt->get_result();
    $best = null;
    $bestD = INF;
    while ($res && ($row = $res->fetch_assoc())) {
        $d = hypot($x - (float) $row['spawn_x'], $z - (float) $row['spawn_z']);
        if ($d <= $r + 1e-9 && $d < $bestD) {
            $bestD = $d;
            $best = [
                'player' => (int) $row['player_id'],
                'name' => (string) $row['village_name'],
                'x' => round((float) $row['spawn_x'], 1),
                'z' => round((float) $row['spawn_z'], 1),
                'dist' => round($d, 1),
            ];
        }
    }
    $stmt->close();

    return $best;
}

/** Данные постройки для журнала: формат wf_build_out без mine (его клиент считает по owner). */
function wf_world_build_data(array $b): array
{
    $out = wf_build_out($b, 0);
    $out['mine'] = false;

    return $out;
}

/**
 * Подписанный батч изменений текущего запроса для realtime (РТ-07): typ=evt, k=chg, chg=[{id, cx, cz, kind, key, data, ts}].
 * Берём только видимые виды и только чанки кольца вокруг игрока, не больше rt.fanout_max_changes записей;
 * если токен длиннее rt.fanout_max_len, лишние записи отбрасываем с конца (их всё равно привезёт sync по курсору).
 * Возвращает null, если realtime выключен или изменений нет.
 */
function wf_world_fanout(array $row, ?array $settings = null): ?string
{
    $cfg = $settings ?? wf_rt_settings();
    if (empty($cfg['enabled'])) {
        return null;
    }
    $pending = wf_world_pending();
    if ($pending === []) {
        return null;
    }
    $ring = wf_world_ring($row);
    $maxChanges = max(1, (int) forest_config('rt.fanout_max_changes'));
    $maxData = max(64, (int) forest_config('rt.fanout_data_bytes'));
    $maxLen = max(256, (int) forest_config('rt.fanout_max_len'));
    $list = [];
    foreach ($pending as $change) {
        if ($change['cx'] < $ring[0] || $change['cx'] > $ring[2] || $change['cz'] < $ring[1] || $change['cz'] > $ring[3]) {
            continue; // чужой чанк: получателей всё равно нет, токен не тратим
        }
        $json = json_encode($change['data'], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        if (!is_string($json) || strlen($json) > $maxData) {
            continue;
        }
        $list[] = $change;
        if (count($list) >= $maxChanges) {
            break;
        }
    }
    if ($list === []) {
        return null;
    }
    $now = time();
    $ttl = max(1, (int) forest_config('rt.evt_ttl_s'));
    while ($list !== []) {
        $token = wf_rt_make_token(
            (string) $cfg['alg'], (string) $cfg['sign_kid'], (string) $cfg['sign_key'], 'evt',
            (int) $row['player_id'], ['k' => 'chg', 'chg' => array_values($list)], $now, $ttl
        );
        if ($token !== null && strlen($token) <= $maxLen) {
            return $token;
        }
        array_pop($list);
    }

    return null;
}
