<?php
/**
 * GET  /api/forest/chat?after=0 — сообщения общего чата города (ДЛ-22).
 * POST /api/forest/chat         — отправить {text} или пожаловаться {report, reason}.
 *
 * Страница игры обычно забирает новые сообщения через sync (блок chat), а этот эндпоинт
 * нужен панели чата: первый заход за историей, отправка и жалобы.
 */

require_once __DIR__ . '/lib/player.php';
require_once __DIR__ . '/lib/chat.php';

header('Cache-Control: no-store');
header('X-Robots-Tag: noindex, nofollow');

try {
    $method = strtoupper((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET'));
    if (!in_array($method, ['GET', 'POST'], true)) {
        header('Allow: GET, POST');
        forest_error('bad_request', 'Метод не поддерживается.', [], 405);
    }
    if (!forest_ip_guard()) {
        forest_error('rate_limited');
    }

    $conn = forest_db();
    $playerId = forest_require_player($conn, $method === 'POST');
    $row = wf_player_row($conn, $playerId);
    if (!$row || (string) $row['village_name'] === '') {
        forest_error('bad_state', 'Игрока в лесу ещё нет.', ['need_join' => true]);
    }
    $now = time();

    if ($method === 'GET') {
        if (!forest_rate_limit('chat-get:' . $playerId, 500)) {
            forest_error('too_fast');
        }
        $after = isset($_GET['after']) && is_numeric($_GET['after']) ? (int) $_GET['after'] : 0;
        $limit = isset($_GET['limit']) && is_numeric($_GET['limit']) ? (int) $_GET['limit'] : null;

        forest_json_out(wf_chat_list($conn, $after, $limit));
    }

    $in = forest_json_in();

    // Жалоба на сообщение: {report: <id>, reason: "..."} — пишется в forest_log.
    if (isset($in['report'])) {
        if (!forest_rate_limit('chat-report:' . $playerId, 2000)) {
            forest_error('too_fast');
        }
        $messageId = (int) $in['report'];
        $reason = isset($in['reason']) && is_string($in['reason']) ? $in['reason'] : '';
        $result = wf_chat_report($conn, $playerId, $messageId, $reason, $now);
        if (empty($result['ok'])) {
            forest_error((string) ($result['error'] ?? 'bad_state'), $result['message'] ?? null);
        }
        forest_json_out(['reported' => $messageId]);
    }

    // Отправка: {text: "..."}.
    if (!forest_rate_limit('chat-send:' . $playerId, 1000)) {
        forest_error('too_fast');
    }
    $text = isset($in['text']) && is_string($in['text']) ? $in['text'] : '';
    $result = wf_chat_send($conn, $row, $text, $now);
    if (empty($result['ok'])) {
        forest_error((string) ($result['error'] ?? 'bad_state'), $result['message'] ?? null);
    }

    $reply = [
        'message' => $result['message'],
        'cursor' => (int) $result['message']['id'],
    ];
    // РТ-05: подписанный fanout клиент-автор сразу перешлёт в realtime, и город увидит сообщение за секунду.
    $fanout = wf_chat_fanout($result['message']);
    if ($fanout !== null) {
        $reply['fanout'] = $fanout;
    }
    forest_json_out($reply);
} catch (Throwable $error) {
    forest_fail($error);
}
