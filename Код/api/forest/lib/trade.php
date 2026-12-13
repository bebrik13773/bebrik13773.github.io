<?php
if (isset($_SERVER['SCRIPT_FILENAME']) && @realpath((string) $_SERVER['SCRIPT_FILENAME']) === __FILE__) {
    http_response_code(404); // библиотека, не эндпоинт
    exit;
}
/**
 * Дикий Лес: обмен между игроками (ДЛ-22).
 *
 * Сессия с двусторонним подтверждением: каждый выкладывает предметы и монеты, любая правка
 * сбрасывает оба «готов», проведение — одной транзакцией с блокировкой строк обоих игроков
 * в порядке возрастания id (против взаимной блокировки). Суточный лимит и журнал — в forest_trade_log.
 *
 * РТ-06 (#72): когда realtime настроен, «готовы оба» больше не проводят обмен сразу. PHP берёт
 * вещи и монеты в резерв на player_trade.reserve_ttl_s, подписывает резерв для каждой стороны
 * (evt k=res), realtime проверяет оба резерва и выдаёт квитанции trade; любую из них клиент
 * присылает в op=commit, и PHP проводит обмен ровно один раз (идемпотентность по rid).
 * Без realtime остаётся прежняя мгновенная проводка одной транзакцией.
 */
require_once __DIR__ . '/common.php';
require_once __DIR__ . '/player.php';
require_once __DIR__ . '/pack.php';
require_once __DIR__ . '/rt.php';

/** Пустое предложение стороны. */
function wf_trade_offer_empty(): array
{
    return ['items' => [], 'coins' => 0];
}

/**
 * Привести предложение клиента к безопасному виду. Лишнее отбрасываем, количества зажимаем,
 * неизвестные предметы не отсекаем здесь: их наличие проверит рюкзак при подтверждении.
 */
function wf_trade_offer_clean($raw): array
{
    $maxItems = max(1, (int) forest_config('player_trade.max_items'));
    $maxQty = max(1, (int) forest_config('player_trade.max_item_qty'));
    $maxCoins = max(0, (int) forest_config('player_trade.max_coins'));
    $items = [];
    $coins = 0;
    if (is_array($raw)) {
        $coins = isset($raw['coins']) && is_numeric($raw['coins']) ? (int) $raw['coins'] : 0;
        $coins = max(0, min($maxCoins, $coins));
        $src = isset($raw['items']) && is_array($raw['items']) ? $raw['items'] : [];
        foreach ($src as $key => $qty) {
            $key = substr(trim((string) $key), 0, 40);
            if ($key === '' || !is_numeric($qty)) {
                continue;
            }
            $q = (int) $qty;
            if ($q <= 0) {
                continue;
            }
            $items[$key] = min($maxQty, $q);
            if (count($items) >= $maxItems) {
                break;
            }
        }
    }
    ksort($items);

    return ['items' => $items, 'coins' => $coins];
}

function wf_trade_offer_from_json($json): array
{
    if (!is_string($json) || $json === '') {
        return wf_trade_offer_empty();
    }
    $data = json_decode($json, true);

    return wf_trade_offer_clean($data);
}

function wf_trade_offer_json(array $offer): string
{
    return json_encode(wf_trade_offer_clean($offer), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
}

/** Хватает ли в рюкзаке предметов на предложение (без изменений). */
function wf_trade_can_take(array $items, array $offer): bool
{
    foreach ($offer['items'] as $key => $qty) {
        if ((int) ($items[$key] ?? 0) < (int) $qty) {
            return false;
        }
    }

    return true;
}

/** Рюкзак после обмена: отдать своё, получить чужое. */
function wf_trade_after_items(array $items, array $mine, array $theirs): array
{
    foreach ($mine['items'] as $key => $qty) {
        $left = (int) ($items[$key] ?? 0) - (int) $qty;
        if ($left > 0) {
            $items[$key] = $left;
        } else {
            unset($items[$key]);
        }
    }
    foreach ($theirs['items'] as $key => $qty) {
        $items[$key] = (int) ($items[$key] ?? 0) + (int) $qty;
    }
    ksort($items);

    return $items;
}

/** Влезает ли итоговый рюкзак в вместимость (сравнение в кг, с запасом на округление). */
function wf_trade_fits(array $items, array $mine, array $theirs, float $capacity): bool
{
    if (!wf_trade_can_take($items, $mine)) {
        return false;
    }

    return wf_pack_kg(wf_trade_after_items($items, $mine, $theirs)) <= $capacity + 0.001;
}

/** Аккаунты уже заходили с одного IP: такой обмен не засчитываем в рейтинг (эвристика, см. план). */
function wf_trade_same_owner($conn, int $a, int $b): bool
{
    if ($a === $b || $a < 1 || $b < 1) {
        return $a === $b;
    }
    try {
        $stmt = $conn->prepare('SELECT 1 FROM `user_ip_history` x JOIN `user_ip_history` y ON y.`ip_address` = x.`ip_address` WHERE x.`user_id` = ? AND y.`user_id` = ? LIMIT 1');
        if (!$stmt) {
            return false;
        }
        $stmt->bind_param('ii', $a, $b);
        $stmt->execute();
        $res = $stmt->get_result();
        $found = $res ? (bool) $res->fetch_row() : false;
        if ($res instanceof mysqli_result) {
            $res->free();
        }
        $stmt->close();

        return $found;
    } catch (Throwable $error) {
        return false; // истории IP может ещё не быть: считаем аккаунты разными
    }
}

/** Сколько обменов игрок провёл за последние сутки (по журналу). */
function wf_trade_count_day($conn, int $playerId, int $now): int
{
    $since = $now - 86400;
    $stmt = $conn->prepare('SELECT COUNT(DISTINCT `trade_id`) FROM `forest_trade_log` WHERE `player_id` = ? AND `ts` >= ?');
    if (!$stmt) {
        return 0;
    }
    $stmt->bind_param('ii', $playerId, $since);
    $stmt->execute();
    $res = $stmt->get_result();
    $row = $res ? $res->fetch_row() : null;
    if ($res instanceof mysqli_result) {
        $res->free();
    }
    $stmt->close();

    return $row ? (int) $row[0] : 0;
}

/** Расстояние между текущими позициями игроков, м. */
function wf_trade_distance(array $a, array $b): float
{
    return hypot((float) $a['pos_x'] - (float) $b['pos_x'], (float) $a['pos_z'] - (float) $b['pos_z']);
}

/** Сессия обмена по id (при $forUpdate — с блокировкой строки). */
function wf_trade_row($conn, int $id, bool $forUpdate = false): ?array
{
    $stmt = $conn->prepare('SELECT * FROM `forest_player_trades` WHERE `id` = ? LIMIT 1' . ($forUpdate ? ' FOR UPDATE' : ''));
    if (!$stmt) {
        throw new RuntimeException('Не удалось прочитать обмен.');
    }
    $stmt->bind_param('i', $id);
    $stmt->execute();
    $res = $stmt->get_result();
    $row = $res ? $res->fetch_assoc() : null;
    if ($res instanceof mysqli_result) {
        $res->free();
    }
    $stmt->close();

    return $row ?: null;
}

/**
 * Лениво протухшая открытая сессия: обмен без правок дольше player_trade.ttl_s закрывается.
 * Резерв так не освобождается: его срок считается от reserved_at и требует транзакции
 * (см. wf_trade_expire_locked и wf_trade_release_locked).
 */
function wf_trade_expire($conn, array $trade, int $now): array
{
    if ((string) $trade['state'] === 'open' && (int) $trade['updated_at'] + (int) forest_config('player_trade.ttl_s') <= $now) {
        $stmt = $conn->prepare("UPDATE `forest_player_trades` SET `state` = 'expired', `version` = `version` + 1 WHERE `id` = ? AND `state` = 'open'");
        if ($stmt) {
            $id = (int) $trade['id'];
            $stmt->bind_param('i', $id);
            $stmt->execute();
            $stmt->close();
            $trade['state'] = 'expired';
            $trade['version'] = (int) $trade['version'] + 1;
        }
    }

    return $trade;
}

/** Истёк ли срок резерва. */
function wf_trade_reserved_stale(array $trade, int $now): bool
{
    return (string) $trade['state'] === 'reserved'
        && (int) $trade['reserved_at'] + (int) forest_config('player_trade.reserve_ttl_s') <= $now;
}

/**
 * Вернуть взятые в резерв вещи и монеты обеим сторонам и закрыть сессию.
 * Вызывать только с заблокированной строкой обмена (или единолично, см. wf_trade_refresh).
 * Идемпотентно: повторный вызов при state != reserved ничего не делает.
 */
function wf_trade_release_locked($conn, array $trade, int $now, string $newState): bool
{
    if ((string) $trade['state'] !== 'reserved') {
        return false;
    }
    $ids = [(int) $trade['initiator_id'], (int) $trade['partner_id']];
    sort($ids, SORT_NUMERIC);
    $rows = [];
    foreach ($ids as $pid) {
        $row = wf_player_row($conn, $pid, true);
        if ($row) {
            $rows[$pid] = $row;
        }
    }
    $offerA = wf_trade_offer_from_json((string) $trade['a_json']);
    $offerB = wf_trade_offer_from_json((string) $trade['b_json']);
    foreach ([[(int) $trade['initiator_id'], $offerA], [(int) $trade['partner_id'], $offerB]] as [$pid, $offer]) {
        if (!isset($rows[$pid])) {
            continue; // игрока уже нет: вещи вернуть некому, но сессию всё равно закрываем
        }
        foreach ($offer['items'] as $item => $qty) {
            wf_pack_add($conn, $pid, (string) $item, (int) $qty);
        }
        if ((int) $offer['coins'] > 0) {
            $stmt = $conn->prepare('UPDATE `forest_players` SET `coins` = `coins` + ? WHERE `player_id` = ?');
            if ($stmt) {
                $add = (int) $offer['coins'];
                $stmt->bind_param('ii', $add, $pid);
                $stmt->execute();
                $stmt->close();
            }
        }
    }

    $state = in_array($newState, ['expired', 'cancelled', 'open'], true) ? $newState : 'expired';
    $stmt = $conn->prepare("UPDATE `forest_player_trades` SET `state` = ?, `version` = `version` + 1, `a_ok` = 0, `b_ok` = 0, `reserved_at` = 0, `updated_at` = ? WHERE `id` = ? AND `state` = 'reserved'");
    if (!$stmt) {
        throw new RuntimeException('Не удалось освободить резерв обмена.');
    }
    $id = (int) $trade['id'];
    $stmt->bind_param('sii', $state, $now, $id);
    $stmt->execute();
    $changed = $stmt->affected_rows > 0;
    $stmt->close();

    return $changed;
}

/**
 * Для чтения вне транзакции: открытая сессия протухает лениво, а просроченный резерв
 * освобождается отдельной транзакцией (вещи и монеты возвращаются один раз).
 */
function wf_trade_refresh($conn, array $trade, int $now): array
{
    if (wf_trade_reserved_stale($trade, $now)) {
        $id = (int) $trade['id'];
        forest_tx(function ($conn) use ($id, $now) {
            $fresh = wf_trade_row($conn, $id, true);
            if ($fresh && wf_trade_reserved_stale($fresh, $now)) {
                wf_trade_release_locked($conn, $fresh, $now, 'expired');
            }

            return true;
        });

        return wf_trade_row($conn, $id) ?? $trade;
    }

    return wf_trade_expire($conn, $trade, $now);
}

/** То же, но внутри уже открытой транзакции с заблокированной строкой обмена. */
function wf_trade_expire_locked($conn, array $trade, int $now): array
{
    if (wf_trade_reserved_stale($trade, $now)) {
        wf_trade_release_locked($conn, $trade, $now, 'expired');

        return wf_trade_row($conn, (int) $trade['id']) ?? $trade;
    }

    return wf_trade_expire($conn, $trade, $now);
}

/** Ленивая уборка брошенных резервов: несколько самых старых за вызов. */
function wf_trade_sweep($conn, int $now): int
{
    $ttl = (int) forest_config('player_trade.reserve_ttl_s');
    $batch = max(1, (int) forest_config('player_trade.sweep_batch'));
    $before = $now - $ttl;
    $stmt = $conn->prepare("SELECT `id` FROM `forest_player_trades` WHERE `state` = 'reserved' AND `reserved_at` <= ? ORDER BY `reserved_at` LIMIT " . $batch);
    if (!$stmt) {
        return 0;
    }
    $stmt->bind_param('i', $before);
    $stmt->execute();
    $res = $stmt->get_result();
    $ids = [];
    while ($res && ($row = $res->fetch_row())) {
        $ids[] = (int) $row[0];
    }
    if ($res instanceof mysqli_result) {
        $res->free();
    }
    $stmt->close();

    $released = 0;
    foreach ($ids as $id) {
        $released += forest_tx(function ($conn) use ($id, $now) {
            $fresh = wf_trade_row($conn, $id, true);
            if (!$fresh || !wf_trade_reserved_stale($fresh, $now)) {
                return 0;
            }

            return wf_trade_release_locked($conn, $fresh, $now, 'expired') ? 1 : 0;
        });
    }

    return $released;
}


/**
 * Начать обмен с игроком. Повторный вызов возвращает уже открытую сессию этой пары.
 * Возвращает ['ok'=>true,'trade'=>строка] или ['ok'=>false,'error'=>код].
 */
function wf_trade_open($conn, array $me, int $partnerId, int $now): array
{
    $myId = (int) $me['player_id'];
    if ($partnerId < 1 || $partnerId === $myId) {
        return ['ok' => false, 'error' => 'bad_request'];
    }
    $partner = wf_player_row($conn, $partnerId);
    if (!$partner || (string) $partner['village_name'] === '') {
        return ['ok' => false, 'error' => 'bad_state', 'message' => 'Этот игрок ещё не в лесу.'];
    }
    if ((int) $partner['last_seen'] < $now - (int) forest_config('limits.presence_ttl_s')) {
        return ['ok' => false, 'error' => 'bad_state', 'message' => 'Игрок сейчас не в лесу.'];
    }
    if (wf_trade_distance($me, $partner) > (float) forest_config('player_trade.radius_m')) {
        return ['ok' => false, 'error' => 'too_far', 'message' => 'Подойди к игроку ближе 10 м.'];
    }
    if (wf_trade_count_day($conn, $myId, $now) >= (int) forest_config('player_trade.trades_per_day')) {
        return ['ok' => false, 'error' => 'trade_limit'];
    }

    $ttl = (int) forest_config('player_trade.ttl_s');
    $stmt = $conn->prepare("SELECT * FROM `forest_player_trades` WHERE `state` IN ('open', 'reserved') AND `updated_at` > ? AND ((`initiator_id` = ? AND `partner_id` = ?) OR (`initiator_id` = ? AND `partner_id` = ?)) ORDER BY `id` DESC LIMIT 1");
    if (!$stmt) {
        throw new RuntimeException('Не удалось найти обмен.');
    }
    $fresh = $now - $ttl;
    $stmt->bind_param('iiiii', $fresh, $myId, $partnerId, $partnerId, $myId);
    $stmt->execute();
    $res = $stmt->get_result();
    $row = $res ? $res->fetch_assoc() : null;
    if ($res instanceof mysqli_result) {
        $res->free();
    }
    $stmt->close();
    if ($row) {
        return ['ok' => true, 'trade' => $row];
    }

    $empty = wf_trade_offer_json(wf_trade_offer_empty());
    $stmt = $conn->prepare('INSERT INTO `forest_player_trades` (`initiator_id`, `partner_id`, `state`, `version`, `a_json`, `b_json`, `a_ok`, `b_ok`, `created_at`, `updated_at`) VALUES (?, ?, \'open\', 1, ?, ?, 0, 0, ?, ?)');
    if (!$stmt) {
        throw new RuntimeException('Не удалось начать обмен.');
    }
    $stmt->bind_param('iissii', $myId, $partnerId, $empty, $empty, $now, $now);
    $stmt->execute();
    $id = (int) $conn->insert_id;
    $stmt->close();

    return ['ok' => true, 'trade' => wf_trade_row($conn, $id)];
}

/** Представление сессии для игрока: своя и чужая сторона, готовность, срок. */
function wf_trade_view($conn, int $meId, array $trade, int $now): array
{
    $trade = wf_trade_refresh($conn, $trade, $now);
    $initiator = (int) $trade['initiator_id'];
    $partner = (int) $trade['partner_id'];
    $side = $meId === $initiator ? 'a' : 'b';
    $mine = wf_trade_offer_from_json($side === 'a' ? (string) $trade['a_json'] : (string) $trade['b_json']);
    $theirs = wf_trade_offer_from_json($side === 'a' ? (string) $trade['b_json'] : (string) $trade['a_json']);

    $names = [];
    $stmt = $conn->prepare('SELECT `player_id`, `village_name` FROM `forest_players` WHERE `player_id` IN (?, ?)');
    if ($stmt) {
        $stmt->bind_param('ii', $initiator, $partner);
        $stmt->execute();
        $res = $stmt->get_result();
        while ($res && ($r = $res->fetch_assoc())) {
            $names[(int) $r['player_id']] = (string) $r['village_name'];
        }
        if ($res instanceof mysqli_result) {
            $res->free();
        }
        $stmt->close();
    }
    $nameOf = function (int $pid) use ($names): string {
        return isset($names[$pid]) && $names[$pid] !== '' ? $names[$pid] : 'Игрок';
    };

    $openState = (string) $trade['state'] === 'open';
    $ttl = (int) forest_config('player_trade.ttl_s');
    $expiresIn = 0;
    if ($openState) {
        $expiresIn = max(0, (int) $trade['updated_at'] + $ttl - $now);
    } elseif ((string) $trade['state'] === 'reserved') {
        $expiresIn = max(0, (int) $trade['reserved_at'] + (int) forest_config('player_trade.reserve_ttl_s') - $now);
    }

    return [
        'id' => (int) $trade['id'],
        'state' => (string) $trade['state'],
        'version' => (int) $trade['version'],
        'side' => $side,
        'me' => [
            'pid' => $meId,
            'name' => $nameOf($meId),
            'items' => (object) $mine['items'],
            'coins' => (int) $mine['coins'],
            'ready' => (bool) ($side === 'a' ? $trade['a_ok'] : $trade['b_ok']),
        ],
        'them' => [
            'pid' => $side === 'a' ? $partner : $initiator,
            'name' => $nameOf($side === 'a' ? $partner : $initiator),
            'items' => (object) $theirs['items'],
            'coins' => (int) $theirs['coins'],
            'ready' => (bool) ($side === 'a' ? $trade['b_ok'] : $trade['a_ok']),
        ],
        'expires_in' => $expiresIn,
        'can_edit' => $openState,
    ];
}

/** Проверка, что игрок участвует в сессии. */
function wf_trade_member(array $trade, int $meId): bool
{
    return (int) $trade['initiator_id'] === $meId || (int) $trade['partner_id'] === $meId;
}

/** Своя строка в сессии: 'a' для инициатора, 'b' для партнёра. */
function wf_trade_side(array $trade, int $meId): string
{
    return (int) $trade['initiator_id'] === $meId ? 'a' : 'b';
}

/**
 * Подписанные резервы для обеих сторон (РТ-06). Клиент каждой стороны отправляет свой токен
 * в realtime; только увидев оба, сервер выдаёт квитанцию trade. null — РТ выключен,
 * резерва нет или токен не влез в лимит сообщения relay.
 */
function wf_trade_reserve_tokens(array $trade, int $now, ?array $settings = null): array
{
    $cfg = $settings ?? wf_rt_settings();
    if (empty($cfg['enabled']) || (string) $trade['state'] !== 'reserved') {
        return [];
    }
    $exp = (int) $trade['reserved_at'] + (int) forest_config('player_trade.reserve_ttl_s');
    if ($exp <= $now) {
        return [];
    }
    $ttl = min((int) forest_config('rt.evt_ttl_s'), $exp - $now);
    if ($ttl < 1) {
        return [];
    }
    $maxLen = max(256, (int) forest_config('rt.fanout_max_len'));
    $offerA = wf_trade_offer_from_json((string) $trade['a_json']);
    $offerB = wf_trade_offer_from_json((string) $trade['b_json']);
    $out = [];
    foreach (['a' => (int) $trade['initiator_id'], 'b' => (int) $trade['partner_id']] as $side => $pid) {
        $extra = [
            'k' => 'res',
            'res' => [
                'tid' => (int) $trade['id'],
                'ver' => (int) $trade['version'],
                'a' => (int) $trade['initiator_id'],
                'b' => (int) $trade['partner_id'],
                'side' => $side,
                'oa' => $offerA,
                'ob' => $offerB,
                'exp' => $exp,
            ],
        ];
        $token = wf_rt_make_token((string) $cfg['alg'], (string) $cfg['sign_kid'], (string) $cfg['sign_key'], 'evt', $pid, $extra, $now, $ttl);
        if ($token !== null && strlen($token) <= $maxLen) {
            $out[$side] = $token;
        }
    }

    return $out;
}

/**
 * Подписанное событие обмена для партнёра (РТ-06): клиент-автор пересылает его в realtime,
 * сервер проверяет поля и отдаёт только второму участнику. null — РТ выключен или токен не влез.
 */
function wf_trade_fanout(array $trade, int $actorPid, int $now, ?array $settings = null): ?string
{
    $cfg = $settings ?? wf_rt_settings();
    if (empty($cfg['enabled']) || !wf_trade_member($trade, $actorPid)) {
        return null;
    }
    $partnerPid = (int) $trade['initiator_id'] === $actorPid ? (int) $trade['partner_id'] : (int) $trade['initiator_id'];
    $trd = [
        'id' => (int) $trade['id'],
        'to' => $partnerPid,
        'a' => (int) $trade['initiator_id'],
        'b' => (int) $trade['partner_id'],
        'ver' => (int) $trade['version'],
        'st' => (string) $trade['state'],
        'ao' => (int) $trade['a_ok'] ? 1 : 0,
        'bo' => (int) $trade['b_ok'] ? 1 : 0,
        'oa' => wf_trade_offer_from_json((string) $trade['a_json']),
        'ob' => wf_trade_offer_from_json((string) $trade['b_json']),
        'ts' => $now,
    ];
    $ttl = max(1, (int) forest_config('rt.evt_ttl_s'));
    $token = wf_rt_make_token(
        (string) $cfg['alg'], (string) $cfg['sign_kid'], (string) $cfg['sign_key'], 'evt',
        $actorPid, ['k' => 'trade', 'trd' => $trd], $now, $ttl
    );

    return $token !== null && strlen($token) <= (int) forest_config('rt.fanout_max_len') ? $token : null;
}

/**
 * Изменить своё предложение. Версия защищает от правок поверх чужого изменения:
 * при расхождении клиент получает conflict и перечитывает окно.
 */
function wf_trade_set($conn, int $meId, int $tradeId, int $version, $offerRaw, int $now): array
{
    return forest_tx($conn, function ($conn) use ($meId, $tradeId, $version, $offerRaw, $now) {
        $trade = wf_trade_row($conn, $tradeId, true);
        if (!$trade || !wf_trade_member($trade, $meId)) {
            return ['ok' => false, 'error' => 'bad_state'];
        }
        $trade = wf_trade_expire_locked($conn, $trade, $now);
        if ((string) $trade['state'] !== 'open') {
            return ['ok' => false, 'error' => 'bad_state'];
        }
        if ((int) $trade['version'] !== $version) {
            return ['ok' => false, 'error' => 'conflict'];
        }
        $side = wf_trade_side($trade, $meId);
        $offer = wf_trade_offer_clean($offerRaw);
        $json = wf_trade_offer_json($offer);
        $column = $side === 'a' ? 'a_json' : 'b_json';
        $stmt = $conn->prepare("UPDATE `forest_player_trades` SET `{$column}` = ?, `version` = `version` + 1, `a_ok` = 0, `b_ok` = 0, `updated_at` = ? WHERE `id` = ?");
        if (!$stmt) {
            throw new RuntimeException('Не удалось изменить обмен.');
        }
        $stmt->bind_param('sii', $json, $now, $tradeId);
        $stmt->execute();
        $stmt->close();

        return ['ok' => true, 'trade' => wf_trade_row($conn, $tradeId)];
    });
}

/** Заблокировать строки обоих игроков в порядке возрастания id (против взаимной блокировки). */
function wf_trade_lock_players($conn, array $trade): array
{
    $ids = [(int) $trade['initiator_id'], (int) $trade['partner_id']];
    sort($ids, SORT_NUMERIC);
    $rows = [];
    foreach ($ids as $pid) {
        $row = wf_player_row($conn, $pid, true);
        if (!$row || (string) $row['village_name'] === '') {
            return ['error' => 'bad_state', 'message' => 'Игрок уже не в лесу.'];
        }
        $rows[$pid] = $row;
    }

    return [
        'a' => $rows[(int) $trade['initiator_id']],
        'b' => $rows[(int) $trade['partner_id']],
    ];
}

/** Общие проверки обмена до первого изменения: расстояние, суточный лимит, предметы, место, монеты. */
function wf_trade_check($conn, array $a, array $b, array $offerA, array $offerB, int $now): ?array
{
    if (wf_trade_distance($a, $b) > (float) forest_config('player_trade.radius_m')) {
        return ['error' => 'too_far', 'message' => 'Вы уже не рядом: обмен отменён.'];
    }
    $limit = (int) forest_config('player_trade.trades_per_day');
    if (wf_trade_count_day($conn, (int) $a['player_id'], $now) >= $limit || wf_trade_count_day($conn, (int) $b['player_id'], $now) >= $limit) {
        return ['error' => 'trade_limit'];
    }

    $packA = wf_player_pack($conn, (int) $a['player_id'])['items'];
    $packB = wf_player_pack($conn, (int) $b['player_id'])['items'];
    $capA = wf_player_pack_capacity((int) $a['pack_lvl']);
    $capB = wf_player_pack_capacity((int) $b['pack_lvl']);

    if (!wf_trade_fits($packA, $offerA, $offerB, $capA) || !wf_trade_fits($packB, $offerB, $offerA, $capB)) {
        return ['error' => 'no_space', 'message' => 'У кого-то не хватает места или предметов. Поправьте обмен.'];
    }
    if ((int) $a['coins'] < $offerA['coins'] || (int) $b['coins'] < $offerB['coins']) {
        return ['error' => 'no_items', 'message' => 'У кого-то не хватает монет.'];
    }

    return null;
}

/** Забрать выложенное у обоих: предметы из рюкзаков, монеты со счёта. */
function wf_trade_take($conn, array $a, array $offerA, array $b, array $offerB): void
{
    foreach ([[$a, $offerA], [$b, $offerB]] as [$row, $offer]) {
        foreach ($offer['items'] as $item => $qty) {
            if (!wf_pack_take($conn, (int) $row['player_id'], (string) $item, (int) $qty)) {
                throw new RuntimeException('Не удалось забрать предмет из рюкзака: ' . $item);
            }
        }
        if ((int) $offer['coins'] > 0) {
            $stmt = $conn->prepare('UPDATE `forest_players` SET `coins` = `coins` - ? WHERE `player_id` = ?');
            if (!$stmt) {
                throw new RuntimeException('Не удалось списать монеты.');
            }
            $coins = (int) $offer['coins'];
            $pid = (int) $row['player_id'];
            $stmt->bind_param('ii', $coins, $pid);
            $stmt->execute();
            $stmt->close();
        }
    }
}

/**
 * Выдать обменянное, закрыть сессию и записать журнал.
 * $meta: ['rid'=>строка квитанции, 'pid'=>кто провёл] — для двухфазного проведения РТ-06.
 */
function wf_trade_give($conn, array $trade, array $a, array $offerA, array $b, array $offerB, int $now, array $meta = []): bool
{
    foreach ([[$a, $offerB], [$b, $offerA]] as [$row, $offer]) {
        foreach ($offer['items'] as $item => $qty) {
            wf_pack_add($conn, (int) $row['player_id'], (string) $item, (int) $qty);
        }
    }
    // Монеты уже списаны в wf_trade_take: перечитываем баланс и добавляем только чужое.
    foreach ([[$a, $offerB], [$b, $offerA]] as [$row, $offer]) {
        $pid = (int) $row['player_id'];
        $current = wf_player_row($conn, $pid, true);
        $newCoins = (int) ($current['coins'] ?? $row['coins']) + (int) $offer['coins'];
        $stmt = $conn->prepare('UPDATE `forest_players` SET `coins` = ? WHERE `player_id` = ?');
        if (!$stmt) {
            throw new RuntimeException('Не удалось обновить монеты.');
        }
        $stmt->bind_param('ii', $newCoins, $pid);
        $stmt->execute();
        $stmt->close();
    }

    $tradeId = (int) $trade['id'];
    $rid = isset($meta['rid']) ? (string) $meta['rid'] : '';
    if ($rid !== '') {
        $stmt = $conn->prepare("UPDATE `forest_player_trades` SET `state` = 'done', `a_ok` = 1, `b_ok` = 1, `version` = `version` + 1, `updated_at` = ?, `done_at` = ?, `reserved_at` = 0, `commit_rid` = ?, `commit_pid` = ?, `witness` = 1 WHERE `id` = ? AND `state` = 'reserved'");
    } else {
        $stmt = $conn->prepare("UPDATE `forest_player_trades` SET `state` = 'done', `a_ok` = 1, `b_ok` = 1, `version` = `version` + 1, `updated_at` = ?, `done_at` = ? WHERE `id` = ? AND `state` = 'open'");
    }
    if (!$stmt) {
        throw new RuntimeException('Не удалось завершить обмен.');
    }
    if ($rid !== '') {
        $commitPid = (int) ($meta['pid'] ?? 0);
        $stmt->bind_param('iiisi', $now, $now, $rid, $commitPid, $tradeId);
    } else {
        $stmt->bind_param('iii', $now, $now, $tradeId);
    }
    $stmt->execute();
    $done = $stmt->affected_rows > 0;
    $stmt->close();
    if (!$done) {
        return false;
    }

    $sameOwner = wf_trade_same_owner($conn, (int) $a['player_id'], (int) $b['player_id']) ? 1 : 0;
    $log = $conn->prepare('INSERT INTO `forest_trade_log` (`trade_id`, `player_id`, `partner_id`, `side`, `items_json`, `coins`, `same_owner`, `ts`) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    if ($log) {
        foreach ([[$a, $b, 'a', $offerA], [$b, $a, 'b', $offerB]] as [$row, $other, $side, $offer]) {
            $pid = (int) $row['player_id'];
            $oid = (int) $other['player_id'];
            $itemsJson = wf_trade_offer_json(['items' => $offer['items'], 'coins' => 0]);
            $coins = (int) $offer['coins'];
            $log->bind_param('iiissiii', $tradeId, $pid, $oid, $side, $itemsJson, $coins, $sameOwner, $now);
            $log->execute();
        }
        $log->close();
    }

    return true;
}

/**
 * Подтвердить свою сторону. Когда готовы оба:
 * - realtime выключен — обмен сразу проводится одной транзакцией (как в ДЛ-22);
 * - realtime включён — вещи и монеты берутся в резерв на reserve_ttl_s, стороны подписывают
 *   резерв, realtime выдаёт квитанции trade, и кто-то из игроков присылает её в op=commit (РТ-06).
 * При нехватке места/предметов/монет подтверждения сбрасываются, сессия остаётся открытой.
 */
function wf_trade_ready($conn, int $meId, int $tradeId, int $version, int $now, ?array $settings = null): array
{
    $cfg = $settings ?? wf_rt_settings();
    return forest_tx($conn, function ($conn) use ($meId, $tradeId, $version, $now, $cfg) {
        $trade = wf_trade_row($conn, $tradeId, true);
        if (!$trade || !wf_trade_member($trade, $meId)) {
            return ['ok' => false, 'error' => 'bad_state'];
        }
        $trade = wf_trade_expire_locked($conn, $trade, $now);
        if ((string) $trade['state'] !== 'open') {
            return ['ok' => false, 'error' => 'bad_state'];
        }
        if ((int) $trade['version'] !== $version) {
            return ['ok' => false, 'error' => 'conflict'];
        }
        $side = wf_trade_side($trade, $meId);
        $column = $side === 'a' ? 'a_ok' : 'b_ok';
        $stmt = $conn->prepare("UPDATE `forest_player_trades` SET `{$column}` = 1, `updated_at` = ? WHERE `id` = ?");
        if (!$stmt) {
            throw new RuntimeException('Не удалось подтвердить обмен.');
        }
        $stmt->bind_param('ii', $now, $tradeId);
        $stmt->execute();
        $stmt->close();
        $trade = wf_trade_row($conn, $tradeId, true);
        if (!$trade || empty($trade['a_ok']) || empty($trade['b_ok'])) {
            // Готов только один: партнёр увидит флажок при следующем опросе.
            return ['ok' => true, 'trade' => wf_trade_row($conn, $tradeId), 'committed' => false, 'reserved' => false];
        }

        if (empty($cfg['enabled'])) {
            $result = wf_trade_commit_locked($conn, $trade, $now);
            if (empty($result['ok'])) {
                wf_trade_reset_ready($conn, $tradeId, $now);

                return ['ok' => false, 'error' => $result['error'], 'message' => $result['message'] ?? null, 'trade' => wf_trade_row($conn, $tradeId)];
            }

            return ['ok' => true, 'trade' => wf_trade_row($conn, $tradeId), 'committed' => true, 'reserved' => false];
        }

        $result = wf_trade_reserve_locked($conn, $trade, $now);
        if (empty($result['ok'])) {
            wf_trade_reset_ready($conn, $tradeId, $now);

            return ['ok' => false, 'error' => $result['error'], 'message' => $result['message'] ?? null, 'trade' => wf_trade_row($conn, $tradeId)];
        }

        return ['ok' => true, 'trade' => wf_trade_row($conn, $tradeId), 'committed' => false, 'reserved' => true];
    });
}

/** Снять оба «готов» после неудачной проводки или резерва. */
function wf_trade_reset_ready($conn, int $tradeId, int $now): void
{
    $stmt = $conn->prepare("UPDATE `forest_player_trades` SET `a_ok` = 0, `b_ok` = 0, `version` = `version` + 1, `updated_at` = ? WHERE `id` = ? AND `state` = 'open'");
    if ($stmt) {
        $stmt->bind_param('ii', $now, $tradeId);
        $stmt->execute();
        $stmt->close();
    }
}

/**
 * Взять вещи и монеты в резерв (РТ-06), не проводя обмен. Всё проверяется до первого изменения;
 * при любой ошибке транзакция откатывается целиком, подтверждения сбрасывает вызывающий.
 */
function wf_trade_reserve_locked($conn, array $trade, int $now): array
{
    $rows = wf_trade_lock_players($conn, $trade);
    if (isset($rows['error'])) {
        return ['ok' => false, 'error' => $rows['error'], 'message' => $rows['message'] ?? null];
    }
    $a = $rows['a'];
    $b = $rows['b'];
    $offerA = wf_trade_offer_from_json((string) $trade['a_json']);
    $offerB = wf_trade_offer_from_json((string) $trade['b_json']);
    $bad = wf_trade_check($conn, $a, $b, $offerA, $offerB, $now);
    if ($bad !== null) {
        return ['ok' => false] + $bad;
    }

    wf_trade_take($conn, $a, $offerA, $b, $offerB);
    $stmt = $conn->prepare("UPDATE `forest_player_trades` SET `state` = 'reserved', `reserved_at` = ?, `version` = `version` + 1, `updated_at` = ? WHERE `id` = ? AND `state` = 'open'");
    if (!$stmt) {
        throw new RuntimeException('Не удалось взять обмен в резерв.');
    }
    $tradeId = (int) $trade['id'];
    $stmt->bind_param('iii', $now, $now, $tradeId);
    $stmt->execute();
    $ok = $stmt->affected_rows > 0;
    $stmt->close();

    return $ok ? ['ok' => true] : ['ok' => false, 'error' => 'bad_state'];
}

/**
 * Проведение обмена при уже заблокированной строке сессии (без realtime, ДЛ-22).
 * Порядок блокировок — по возрастанию player_id; всё проверяется до первого изменения.
 */
function wf_trade_commit_locked($conn, array $trade, int $now): array
{
    $rows = wf_trade_lock_players($conn, $trade);
    if (isset($rows['error'])) {
        return ['ok' => false, 'error' => $rows['error'], 'message' => $rows['message'] ?? null];
    }
    $a = $rows['a'];
    $b = $rows['b'];
    $offerA = wf_trade_offer_from_json((string) $trade['a_json']);
    $offerB = wf_trade_offer_from_json((string) $trade['b_json']);
    $bad = wf_trade_check($conn, $a, $b, $offerA, $offerB, $now);
    if ($bad !== null) {
        return ['ok' => false] + $bad;
    }

    wf_trade_take($conn, $a, $offerA, $b, $offerB);
    if (!wf_trade_give($conn, $trade, $a, $offerA, $b, $offerB, $now)) {
        throw new RuntimeException('Не удалось завершить обмен.');
    }

    return ['ok' => true];
}

/** Поля квитанции trade: целое или строка из цифр. */
function wf_trade_int_field($value): ?int
{
    if (is_int($value) && $value > 0) {
        return $value;
    }
    if (is_string($value) && $value !== '' && ctype_digit($value) && strlen($value) <= 12) {
        return (int) $value;
    }

    return null;
}

/** Предложение из квитанции совпадает с сохранённым в сессии (побайтно, без порядка ключей). */
function wf_trade_offer_same($raw, string $storedJson): bool
{
    return wf_trade_offer_json(wf_trade_offer_clean($raw)) === wf_trade_offer_json(wf_trade_offer_from_json($storedJson));
}

/**
 * Провести обмен по квитанции realtime (РТ-06). Квитанцию подписал РТ, увидев оба резерва;
 * любой участник может прислать свою. Повторный commit (в том числе с другой квитанцией)
 * безопасен: state=done возвращает успех и ничего не меняет. Идемпотентность — по rid.
 */
function wf_trade_commit($conn, int $meId, int $tradeId, string $receipt, int $now, ?array $settings = null): array
{
    $cfg = $settings ?? wf_rt_settings();
    if (empty($cfg['enabled'])) {
        return ['ok' => false, 'error' => 'no_receipt', 'message' => 'Realtime не настроен.'];
    }
    $res = wf_rt_verify_token($receipt, (string) $cfg['alg'], $cfg['verify'], $now, 'rcp');
    if (!$res['ok']) {
        return ['ok' => false, 'error' => $res['error'] === 'expired' ? 'expired' : 'no_receipt'];
    }
    $p = $res['payload'];
    $d = isset($p['d']) && is_array($p['d']) ? $p['d'] : null;
    $rid = $p['rid'] ?? null;
    if (($p['k'] ?? '') !== 'trade' || !is_string($rid) || preg_match('/^[A-Za-z0-9_-]{8,64}$/', $rid) !== 1 || $d === null || (int) ($p['pid'] ?? 0) !== $meId) {
        return ['ok' => false, 'error' => 'no_receipt'];
    }

    return forest_tx($conn, function ($conn) use ($meId, $tradeId, $d, $rid, $now) {
        $trade = wf_trade_row($conn, $tradeId, true);
        if (!$trade || !wf_trade_member($trade, $meId)) {
            return ['ok' => false, 'error' => 'bad_state'];
        }
        if ((string) $trade['state'] === 'done') {
            // Обмен уже проведён (например, второй игрок успел раньше): повтор безопасен.
            return ['ok' => true, 'trade' => wf_trade_row($conn, $tradeId), 'committed' => true, 'dup' => true];
        }
        if ((string) $trade['state'] !== 'reserved') {
            return ['ok' => false, 'error' => 'bad_state', 'trade' => $trade];
        }
        if (wf_trade_reserved_stale($trade, $now)) {
            wf_trade_release_locked($conn, $trade, $now, 'expired');

            return ['ok' => false, 'error' => 'expired', 'message' => 'Резерв истёк, вещи возвращены.', 'trade' => wf_trade_row($conn, $tradeId)];
        }

        $side = wf_trade_side($trade, $meId);
        $tid = wf_trade_int_field($d['tid'] ?? null);
        $ver = wf_trade_int_field($d['ver'] ?? null);
        $aPid = wf_trade_int_field($d['a'] ?? null);
        $bPid = wf_trade_int_field($d['b'] ?? null);
        if ($tid !== $tradeId || $ver !== (int) $trade['version'] || $aPid !== (int) $trade['initiator_id']
            || $bPid !== (int) $trade['partner_id'] || ($d['side'] ?? '') !== $side
            || !wf_trade_offer_same($d['oa'] ?? null, (string) $trade['a_json'])
            || !wf_trade_offer_same($d['ob'] ?? null, (string) $trade['b_json'])) {
            return ['ok' => false, 'error' => 'no_receipt', 'message' => 'Квитанция не совпала с резервом.', 'trade' => $trade];
        }

        $stmt = $conn->prepare('SELECT `id` FROM `forest_player_trades` WHERE `commit_rid` = ? AND `id` <> ? LIMIT 1');
        if ($stmt) {
            $otherId = $tradeId;
            $stmt->bind_param('si', $rid, $otherId);
            $stmt->execute();
            $res2 = $stmt->get_result();
            $used = $res2 ? (bool) $res2->fetch_row() : false;
            if ($res2 instanceof mysqli_result) {
                $res2->free();
            }
            $stmt->close();
            if ($used) {
                return ['ok' => false, 'error' => 'no_receipt', 'message' => 'Квитанция уже использована.'];
            }
        }

        $rows = wf_trade_lock_players($conn, $trade);
        if (isset($rows['error'])) {
            return ['ok' => false, 'error' => $rows['error'], 'message' => $rows['message'] ?? null];
        }
        $offerA = wf_trade_offer_from_json((string) $trade['a_json']);
        $offerB = wf_trade_offer_from_json((string) $trade['b_json']);
        // Пока резерв висел, рюкзак мог заполниться: место проверяем снова, иначе вещи пропадут.
        $empty = wf_trade_offer_empty();
        $capA = wf_player_pack_capacity((int) $rows['a']['pack_lvl']);
        $capB = wf_player_pack_capacity((int) $rows['b']['pack_lvl']);
        $packA = wf_player_pack($conn, (int) $rows['a']['player_id'])['items'];
        $packB = wf_player_pack($conn, (int) $rows['b']['player_id'])['items'];
        if (!wf_trade_fits($packA, $empty, $offerB, $capA) || !wf_trade_fits($packB, $empty, $offerA, $capB)) {
            wf_trade_release_locked($conn, $trade, $now, 'expired');

            return ['ok' => false, 'error' => 'no_space', 'message' => 'Рюкзак заполнился: вещи возвращены.', 'trade' => wf_trade_row($conn, $tradeId)];
        }
        if (!wf_trade_give($conn, $trade, $rows['a'], $offerA, $rows['b'], $offerB, $now, ['rid' => $rid, 'pid' => $meId])) {
            $fresh = wf_trade_row($conn, $tradeId);

            return $fresh && (string) $fresh['state'] === 'done'
                ? ['ok' => true, 'trade' => $fresh, 'committed' => true, 'dup' => true]
                : ['ok' => false, 'error' => 'bad_state', 'trade' => $fresh];
        }

        return ['ok' => true, 'trade' => wf_trade_row($conn, $tradeId), 'committed' => true];
    });
}


/** Отменить сессию (любая сторона): резерв освобождается, вещи и монеты возвращаются. */
function wf_trade_cancel($conn, int $meId, int $tradeId, int $now): array
{
    return forest_tx($conn, function ($conn) use ($meId, $tradeId, $now) {
        $trade = wf_trade_row($conn, $tradeId, true);
        if (!$trade || !wf_trade_member($trade, $meId)) {
            return ['ok' => false, 'error' => 'bad_state'];
        }
        $trade = wf_trade_expire_locked($conn, $trade, $now);
        if ((string) $trade['state'] === 'reserved') {
            wf_trade_release_locked($conn, $trade, $now, 'cancelled');
        } elseif ((string) $trade['state'] === 'open') {
            $stmt = $conn->prepare("UPDATE `forest_player_trades` SET `state` = 'cancelled', `version` = `version` + 1, `updated_at` = ? WHERE `id` = ?");
            if ($stmt) {
                $stmt->bind_param('ii', $now, $tradeId);
                $stmt->execute();
                $stmt->close();
            }
        }

        return ['ok' => true, 'trade' => wf_trade_row($conn, $tradeId)];
    });
}
