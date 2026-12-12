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
 * Живое окно и двухфазное проведение через realtime (резерв, квитанция, commit) — РТ-06 (#72);
 * здесь рабочая PHP-версия, которая не меняет формат сессии.
 */
require_once __DIR__ . '/common.php';
require_once __DIR__ . '/player.php';
require_once __DIR__ . '/pack.php';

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

/** Лениво протухшая сессия: обмен без правок дольше player_trade.ttl_s закрывается. */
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
    $stmt = $conn->prepare("SELECT * FROM `forest_player_trades` WHERE `state` = 'open' AND `updated_at` > ? AND ((`initiator_id` = ? AND `partner_id` = ?) OR (`initiator_id` = ? AND `partner_id` = ?)) ORDER BY `id` DESC LIMIT 1");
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
    $trade = wf_trade_expire($conn, $trade, $now);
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
        'expires_in' => $openState ? max(0, (int) $trade['updated_at'] + $ttl - $now) : 0,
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
        $trade = wf_trade_expire($conn, $trade, $now);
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

/**
 * Подтвердить свою сторону. Когда готовы оба, здесь же проводится обмен:
 * всё проверяется до изменений, затем списание, выдача и журнал — в одной транзакции.
 * При нехватке места/предметов/монет подтверждения сбрасываются, сессия остаётся открытой.
 */
function wf_trade_ready($conn, int $meId, int $tradeId, int $version, int $now): array
{
    return forest_tx($conn, function ($conn) use ($meId, $tradeId, $version, $now) {
        $trade = wf_trade_row($conn, $tradeId, true);
        if (!$trade || !wf_trade_member($trade, $meId)) {
            return ['ok' => false, 'error' => 'bad_state'];
        }
        $trade = wf_trade_expire($conn, $trade, $now);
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
            return ['ok' => true, 'trade' => wf_trade_row($conn, $tradeId), 'committed' => false];
        }

        $result = wf_trade_commit_locked($conn, $trade, $now);
        if (empty($result['ok'])) {
            // Что-то изменилось после подтверждения: снимаем оба флажка, пусть игроки поправят.
            $stmt = $conn->prepare("UPDATE `forest_player_trades` SET `a_ok` = 0, `b_ok` = 0, `version` = `version` + 1, `updated_at` = ? WHERE `id` = ? AND `state` = 'open'");
            if ($stmt) {
                $stmt->bind_param('ii', $now, $tradeId);
                $stmt->execute();
                $stmt->close();
            }

            return ['ok' => false, 'error' => $result['error'], 'message' => $result['message'] ?? null, 'trade' => wf_trade_row($conn, $tradeId)];
        }

        return ['ok' => true, 'trade' => wf_trade_row($conn, $tradeId), 'committed' => true];
    });
}

/**
 * Проведение обмена при уже заблокированной строке сессии.
 * Порядок блокировок — по возрастанию player_id; всё проверяется до первого изменения.
 */
function wf_trade_commit_locked($conn, array $trade, int $now): array
{
    $ids = [(int) $trade['initiator_id'], (int) $trade['partner_id']];
    sort($ids, SORT_NUMERIC);
    $rows = [];
    foreach ($ids as $pid) {
        $row = wf_player_row($conn, $pid, true);
        if (!$row || (string) $row['village_name'] === '') {
            return ['ok' => false, 'error' => 'bad_state', 'message' => 'Игрок уже не в лесу.'];
        }
        $rows[$pid] = $row;
    }
    $a = $rows[(int) $trade['initiator_id']];
    $b = $rows[(int) $trade['partner_id']];

    if (wf_trade_distance($a, $b) > (float) forest_config('player_trade.radius_m')) {
        return ['ok' => false, 'error' => 'too_far', 'message' => 'Вы уже не рядом: обмен отменён.'];
    }
    $limit = (int) forest_config('player_trade.trades_per_day');
    if (wf_trade_count_day($conn, (int) $a['player_id'], $now) >= $limit || wf_trade_count_day($conn, (int) $b['player_id'], $now) >= $limit) {
        return ['ok' => false, 'error' => 'trade_limit'];
    }

    $offerA = wf_trade_offer_from_json((string) $trade['a_json']);
    $offerB = wf_trade_offer_from_json((string) $trade['b_json']);
    $packA = wf_player_pack($conn, (int) $a['player_id'])['items'];
    $packB = wf_player_pack($conn, (int) $b['player_id'])['items'];
    $capA = wf_player_pack_capacity((int) $a['pack_lvl']);
    $capB = wf_player_pack_capacity((int) $b['pack_lvl']);

    if (!wf_trade_fits($packA, $offerA, $offerB, $capA) || !wf_trade_fits($packB, $offerB, $offerA, $capB)) {
        return ['ok' => false, 'error' => 'no_space', 'message' => 'У кого-то не хватает места или предметов. Поправьте обмен.'];
    }
    if ((int) $a['coins'] < $offerA['coins'] || (int) $b['coins'] < $offerB['coins']) {
        return ['ok' => false, 'error' => 'no_items', 'message' => 'У кого-то не хватает монет.'];
    }

    // Сначала списываем у обоих, потом выдаём: при ошибке транзакция откатится целиком.
    foreach ([[$a, $offerA], [$b, $offerB]] as [$row, $offer]) {
        foreach ($offer['items'] as $item => $qty) {
            if (!wf_pack_take($conn, (int) $row['player_id'], (string) $item, (int) $qty)) {
                throw new RuntimeException('Не удалось забрать предмет из рюкзака: ' . $item);
            }
        }
    }
    foreach ([[$a, $offerB], [$b, $offerA]] as [$row, $offer]) {
        foreach ($offer['items'] as $item => $qty) {
            wf_pack_add($conn, (int) $row['player_id'], (string) $item, (int) $qty);
        }
    }
    foreach ([[$a, $offerA, $offerB], [$b, $offerB, $offerA]] as [$row, $mine, $theirs]) {
        $newCoins = (int) $row['coins'] - (int) $mine['coins'] + (int) $theirs['coins'];
        $stmt = $conn->prepare('UPDATE `forest_players` SET `coins` = ? WHERE `player_id` = ?');
        if (!$stmt) {
            throw new RuntimeException('Не удалось обновить монеты.');
        }
        $pid = (int) $row['player_id'];
        $stmt->bind_param('ii', $newCoins, $pid);
        $stmt->execute();
        $stmt->close();
    }

    $stmt = $conn->prepare("UPDATE `forest_player_trades` SET `state` = 'done', `a_ok` = 1, `b_ok` = 1, `version` = `version` + 1, `updated_at` = ?, `done_at` = ? WHERE `id` = ? AND `state` = 'open'");
    if (!$stmt) {
        throw new RuntimeException('Не удалось завершить обмен.');
    }
    $tradeId = (int) $trade['id'];
    $stmt->bind_param('iii', $now, $now, $tradeId);
    $stmt->execute();
    $stmt->close();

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

    return ['ok' => true];
}

/** Отменить сессию (любая сторона, пока она открыта). */
function wf_trade_cancel($conn, int $meId, int $tradeId, int $now): array
{
    return forest_tx($conn, function ($conn) use ($meId, $tradeId, $now) {
        $trade = wf_trade_row($conn, $tradeId, true);
        if (!$trade || !wf_trade_member($trade, $meId)) {
            return ['ok' => false, 'error' => 'bad_state'];
        }
        $trade = wf_trade_expire($conn, $trade, $now);
        if ((string) $trade['state'] === 'open') {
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
