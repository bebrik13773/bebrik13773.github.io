<?php
/**
 * POST /api/forest/trade: окно обмена между двумя игроками рядом (ДЛ-22).
 * Операции: start {player}, get {id}, set {id, version, offer}, ready {id, version}, cancel {id}.
 * Любая правка поднимает версию и сбрасывает оба подтверждения; проведение — одной транзакцией.
 */

require_once __DIR__ . '/lib/trade.php';

header('Cache-Control: no-store');
header('X-Robots-Tag: noindex, nofollow');

/** Ответ-ошибка с актуальным состоянием сессии, если оно уже прочитано. */
function wf_trade_endpoint_fail($conn, int $meId, array $result): void
{
    $extra = [];
    if (!empty($result['trade']) && is_array($result['trade'])) {
        $extra['trade'] = wf_trade_view($conn, $meId, $result['trade'], time());
    }
    forest_error((string) ($result['error'] ?? 'bad_state'), $result['message'] ?? null, $extra);
}

try {
    forest_require_method('POST');
    if (!forest_ip_guard()) {
        forest_error('rate_limited');
    }
    $conn = forest_db();
    $playerId = forest_require_player($conn, true);
    $row = wf_player_row($conn, $playerId);
    if (!$row || (string) $row['village_name'] === '') {
        forest_error('bad_state', 'Игрока в лесу ещё нет.', ['need_join' => true]);
    }
    $in = forest_json_in();
    $op = isset($in['op']) ? (string) $in['op'] : '';
    $now = time();

    if ($op === 'start') {
        if (!forest_rate_limit('trade-start:' . $playerId, 1000)) {
            forest_error('too_fast');
        }
        $partnerId = isset($in['player']) && is_numeric($in['player']) ? (int) $in['player'] : 0;
        $result = wf_trade_open($conn, $row, $partnerId, $now);
        if (empty($result['ok'])) {
            wf_trade_endpoint_fail($conn, $playerId, $result);
        }
        forest_json_out(['trade' => wf_trade_view($conn, $playerId, $result['trade'], $now), 'server_ts' => $now]);
    }

    $tradeId = isset($in['id']) && is_numeric($in['id']) ? (int) $in['id'] : 0;
    if ($tradeId < 1) {
        forest_error('bad_request');
    }
    $trade = wf_trade_row($conn, $tradeId);
    if (!$trade || !wf_trade_member($trade, $playerId)) {
        forest_error('bad_state', 'Такого обмена нет.');
    }
    $version = isset($in['version']) && is_numeric($in['version']) ? (int) $in['version'] : -1;

    if ($op === 'get') {
        if (!forest_rate_limit('trade-get:' . $playerId, 500)) {
            forest_error('too_fast');
        }
        forest_json_out(['trade' => wf_trade_view($conn, $playerId, $trade, $now), 'server_ts' => $now]);
    }

    if ($op === 'set') {
        if (!forest_rate_limit('trade-set:' . $playerId, 100)) {
            forest_error('too_fast');
        }
        $result = wf_trade_set($conn, $playerId, $tradeId, $version, $in['offer'] ?? [], $now);
        if (empty($result['ok'])) {
            wf_trade_endpoint_fail($conn, $playerId, $result);
        }
        forest_json_out(['trade' => wf_trade_view($conn, $playerId, $result['trade'], $now), 'server_ts' => $now]);
    }

    if ($op === 'ready') {
        $result = wf_trade_ready($conn, $playerId, $tradeId, $version, $now);
        if (empty($result['ok'])) {
            wf_trade_endpoint_fail($conn, $playerId, $result);
        }
        forest_json_out([
            'trade' => wf_trade_view($conn, $playerId, $result['trade'], $now),
            'committed' => !empty($result['committed']),
            'server_ts' => $now,
        ]);
    }

    if ($op === 'cancel') {
        $result = wf_trade_cancel($conn, $playerId, $tradeId, $now);
        if (empty($result['ok'])) {
            wf_trade_endpoint_fail($conn, $playerId, $result);
        }
        forest_json_out(['trade' => wf_trade_view($conn, $playerId, $result['trade'], $now), 'server_ts' => $now]);
    }

    forest_error('bad_request', 'Неизвестная операция обмена.');
} catch (Throwable $error) {
    forest_fail($error);
}
