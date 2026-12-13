<?php
if (isset($_SERVER['SCRIPT_FILENAME']) && @realpath((string) $_SERVER['SCRIPT_FILENAME']) === __FILE__) {
    http_response_code(404); // библиотека, не эндпоинт
    exit;
}
/**
 * Дикий Лес: общий чат города (ДЛ-22). Сообщение проходит через PHP (фильтр, мут, лимиты, запись),
 * а клиент забирает новые сообщения вместе с sync (РТ-05 ускоряет доставку через realtime, не меняя формат).
 * История лежит в forest_chat; жалобы — в forest_log (kind=chat_report, там же цитата сообщения).
 */
require_once __DIR__ . '/common.php';
require_once __DIR__ . '/rt.php';
require_once dirname(__DIR__, 2) . '/messages/moderation.php';

/** Сколько сообщений отдаём за один запрос (последние при cursor=0, иначе новые после cursor). */
function wf_chat_history(): int
{
    return max(1, min(100, (int) forest_config('chat.history')));
}

/** Можно ли игроку писать: мут из админки личных сообщений (scope=all) действует и здесь. */
function wf_chat_is_muted($conn, int $playerId): bool
{
    try {
        $stmt = $conn->prepare("SELECT 1 FROM `player_dm_admin_mutes` WHERE `user_id` = ? AND `scope` = 'all' AND (`expires_at` IS NULL OR `expires_at` > NOW()) LIMIT 1");
        if (!$stmt) {
            return false;
        }
        $stmt->bind_param('i', $playerId);
        $stmt->execute();
        $res = $stmt->get_result();
        $found = $res ? (bool) $res->fetch_row() : false;
        if ($res instanceof mysqli_result) {
            $res->free();
        }
        $stmt->close();

        return $found;
    } catch (Throwable $error) {
        // Таблицы личных сообщений ещё нет: мут не настроен, чат работает.
        return false;
    }
}

/**
 * Сообщения чата: {cursor, list, more}. cursor=0 — последние history сообщений (по возрастанию id),
 * cursor>0 — только новые после него. Имя — название деревни, чтобы не светить логин аккаунта.
 */
function wf_chat_list($conn, int $after, ?int $limit = null): array
{
    $after = max(0, $after);
    $limit = max(1, min(100, $limit ?? wf_chat_history()));
    $list = [];
    if ($after > 0) {
        $stmt = $conn->prepare(
            'SELECT c.`id`, c.`player_id`, c.`text`, c.`ts`, COALESCE(NULLIF(p.`village_name`, \'\'), \'Игрок\') AS `name`'
            . ' FROM `forest_chat` c LEFT JOIN `forest_players` p ON p.`player_id` = c.`player_id`'
            . ' WHERE c.`channel` = \'city\' AND c.`flags` = 0 AND c.`id` > ? ORDER BY c.`id` ASC LIMIT ?'
        );
        if (!$stmt) {
            throw new RuntimeException('Не удалось прочитать чат.');
        }
        $stmt->bind_param('ii', $after, $limit);
        $stmt->execute();
        $res = $stmt->get_result();
        while ($res && ($r = $res->fetch_assoc())) {
            $list[] = wf_chat_row_out($r);
        }
        if ($res instanceof mysqli_result) {
            $res->free();
        }
        $stmt->close();
    } else {
        // Первый заход: последние N, но в привычном порядке (старые сверху).
        $stmt = $conn->prepare(
            'SELECT c.`id`, c.`player_id`, c.`text`, c.`ts`, COALESCE(NULLIF(p.`village_name`, \'\'), \'Игрок\') AS `name`'
            . ' FROM `forest_chat` c LEFT JOIN `forest_players` p ON p.`player_id` = c.`player_id`'
            . ' WHERE c.`channel` = \'city\' AND c.`flags` = 0 ORDER BY c.`id` DESC LIMIT ?'
        );
        if (!$stmt) {
            throw new RuntimeException('Не удалось прочитать чат.');
        }
        $stmt->bind_param('i', $limit);
        $stmt->execute();
        $res = $stmt->get_result();
        while ($res && ($r = $res->fetch_assoc())) {
            $list[] = wf_chat_row_out($r);
        }
        if ($res instanceof mysqli_result) {
            $res->free();
        }
        $stmt->close();
        $list = array_reverse($list);
    }

    $cursor = $after;
    foreach ($list as $row) {
        if ($row['id'] > $cursor) {
            $cursor = $row['id'];
        }
    }

    return ['cursor' => $cursor, 'list' => $list, 'more' => count($list) >= $limit];
}

/** Одна запись для клиента: без лишних полей, текст уже прогнан фильтром при отправке. */
function wf_chat_row_out(array $r): array
{
    return [
        'id' => (int) $r['id'],
        'pid' => (int) $r['player_id'],
        'name' => (string) $r['name'],
        'text' => (string) $r['text'],
        'ts' => (int) $r['ts'],
    ];
}

/** Сколько сообщений игрок отправил за последние $seconds. */
function wf_chat_count_since($conn, int $playerId, int $seconds): int
{
    $stmt = $conn->prepare('SELECT COUNT(*) FROM `forest_chat` WHERE `player_id` = ? AND `channel` = \'city\' AND `ts` >= ?');
    if (!$stmt) {
        return 0;
    }
    $since = time() - max(1, $seconds);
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

/**
 * Отправка в общий чат. Возвращает ['ok'=>true,'message'=>...] или ['ok'=>false,'error'=>код].
 * Текст режется по длине, управляющие символы убираются, мат смягчается общим фильтром кликера.
 */
function wf_chat_send($conn, array $row, string $text, int $now): array
{
    $playerId = (int) $row['player_id'];
    if (wf_chat_is_muted($conn, $playerId)) {
        return ['ok' => false, 'error' => 'forbidden', 'message' => 'Тебе временно нельзя писать в общий чат.'];
    }
    $text = preg_replace('/[\x00-\x1F\x7F]+/u', ' ', $text);
    $text = trim(preg_replace('/\s+/u', ' ', (string) $text));
    $max = max(1, (int) forest_config('limits.chat_max_len'));
    if ($text === '') {
        return ['ok' => false, 'error' => 'bad_request', 'message' => 'Сообщение пустое.'];
    }
    if (mb_strlen($text, 'UTF-8') > $max) {
        $text = mb_substr($text, 0, $max, 'UTF-8');
    }
    $perWindow = max(1, (int) forest_config('chat.messages_per_10s'));
    if (wf_chat_count_since($conn, $playerId, 10) >= $perWindow) {
        return ['ok' => false, 'error' => 'rate_limited', 'message' => 'Слишком часто. Подожди пару секунд.'];
    }
    if (wf_chat_count_since($conn, $playerId, 86400) >= (int) forest_config('chat.messages_per_day')) {
        return ['ok' => false, 'error' => 'rate_limited', 'message' => 'На сегодня сообщений достаточно.'];
    }
    $text = bober_moderate_text($text, $conn);

    $stmt = $conn->prepare('INSERT INTO `forest_chat` (`channel`, `player_id`, `text`, `ts`, `flags`) VALUES (\'city\', ?, ?, ?, 0)');
    if (!$stmt) {
        throw new RuntimeException('Не удалось отправить сообщение.');
    }
    $stmt->bind_param('isi', $playerId, $text, $now);
    $stmt->execute();
    $id = (int) $conn->insert_id;
    $stmt->close();

    return [
        'ok' => true,
        'message' => [
            'id' => $id,
            'pid' => $playerId,
            'name' => (string) ($row['village_name'] !== '' ? $row['village_name'] : 'Игрок'),
            'text' => $text,
            'ts' => $now,
        ],
    ];
}

/** Жалоба на сообщение: храним цитату в forest_log, чтобы модератор видел контекст. */
function wf_chat_report($conn, int $reporterId, int $messageId, string $reason, int $now): array
{
    $stmt = $conn->prepare('SELECT `id`, `player_id`, `text` FROM `forest_chat` WHERE `id` = ? AND `channel` = \'city\' AND `flags` = 0 LIMIT 1');
    if (!$stmt) {
        throw new RuntimeException('Не удалось найти сообщение.');
    }
    $stmt->bind_param('i', $messageId);
    $stmt->execute();
    $res = $stmt->get_result();
    $msg = $res ? $res->fetch_assoc() : null;
    if ($res instanceof mysqli_result) {
        $res->free();
    }
    $stmt->close();
    if (!is_array($msg)) {
        return ['ok' => false, 'error' => 'bad_state', 'message' => 'Сообщение уже удалено.'];
    }
    if ((int) $msg['player_id'] === $reporterId) {
        return ['ok' => false, 'error' => 'bad_request', 'message' => 'На своё сообщение жаловаться не нужно.'];
    }
    $since = $now - 86400;
    $stmt = $conn->prepare('SELECT COUNT(*) FROM `forest_log` WHERE `player_id` = ? AND `kind` = \'chat_report\' AND `ts` >= ?');
    $count = 0;
    if ($stmt) {
        $stmt->bind_param('ii', $reporterId, $since);
        $stmt->execute();
        $r = $stmt->get_result();
        $row = $r ? $r->fetch_row() : null;
        if ($r instanceof mysqli_result) {
            $r->free();
        }
        $stmt->close();
        $count = $row ? (int) $row[0] : 0;
    }
    if ($count >= (int) forest_config('chat.reports_per_day')) {
        return ['ok' => false, 'error' => 'rate_limited', 'message' => 'На сегодня жалоб достаточно.'];
    }
    $reason = trim(preg_replace('/\s+/u', ' ', $reason));
    if (mb_strlen($reason, 'UTF-8') > 300) {
        $reason = mb_substr($reason, 0, 300, 'UTF-8');
    }
    forest_log($conn, $reporterId, 'chat_report', [
        'message_id' => $messageId,
        'reported_player' => (int) $msg['player_id'],
        'reason' => $reason,
        'text' => mb_substr((string) $msg['text'], 0, 300, 'UTF-8'),
    ]);

    return ['ok' => true];
}

/**
 * Подписанный fanout сообщения для realtime (РТ-05). null — РТ выключен или токен не влез:
 * сообщение всё равно уйдёт обычным sync и опросом панели, ничего не теряется.
 */
function wf_chat_fanout(array $message, ?array $settings = null): ?string
{
    $cfg = $settings ?? wf_rt_settings();
    if (empty($cfg['enabled'])) {
        return null;
    }
    $maxLen = max(256, (int) forest_config('rt.fanout_max_len'));
    $ttl = max(1, (int) forest_config('rt.evt_ttl_s'));
    $token = wf_rt_make_token(
        (string) $cfg['alg'], (string) $cfg['sign_kid'], (string) $cfg['sign_key'], 'evt',
        (int) $message['pid'], ['k' => 'chat', 'chat' => [$message]], time(), $ttl
    );

    return $token !== null && strlen($token) <= $maxLen ? $token : null;
}
