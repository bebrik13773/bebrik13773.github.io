<?php
/**
 * POST /api/forest/trade: окно обмена между двумя игроками рядом (ДЛ-22, РТ-06).
 * Операции: start {player}, get {id}, set {id, version, offer}, ready {id, version},
 * commit {id, receipt}, cancel {id}; старые имена a=reserve/release принимаются как ready/cancel.
 * Любая правка поднимает версию и сбрасывает оба подтверждения. Когда realtime настроен,
 * оба «готов» берут вещи в резерв, а проведение идёт по квитанции realtime (op=commit).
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

/**
 * Ответ с окном и, если есть, резервом/событием для realtime.
 * $withFanout: клиент-автор перешлёт подписанное событие партнёру (РТ-06).
 */
function wf_trade_endpoint_out($conn, int $meId, array $trade, int $now, array $extra = [], bool $withFanout = true): void
{
    $view = wf_trade_view($conn, $meId, $trade, $now);
    $fresh = wf_trade_row($conn, (int) $view['id']) ?? $trade;
    $out = ['trade' => $view, 'server_ts' => $now] + $extra;
    if ($withFanout) {
        $tokens = wf_trade_reserve_tokens($fresh, $now);
        $side = wf_trade_side($fresh, $meId);
        if (isset($tokens[$side])) {
            $out['reserve'] = $tokens[$side];
        }
        $fanout = wf_trade_fanout($fresh, $meId, $now);
        if ($fanout !== null) {
            $out['fanout'] = $fanout;
        }
    } else {
        $tokens = wf_trade_reserve_tokens($fresh, $now);
        $side = wf_trade_side($fresh, $meId);
        if (isset($tokens[$side])) {
            $out['reserve'] = $tokens[$side];
        }
    }
    forest_json_out($out);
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
    $op = isset($in['op']) ? (string) $in['op'] : (isset($in['a']) ? (string) $in['a'] : '');
    if ($op === 'reserve') {
        $op = 'ready';
    } elseif ($op === 'release') {
        $op = 'cancel';
    }
    $now = time();
    wf_trade_sweep($conn, $now); // брошенные резервы возвращают вещи сами, без ожидания игрока

    if ($op === 'start') {
        if (!forest_rate_limit('trade-start:' . $playerId, 1000)) {
            forest_error('too_fast');
        }
        $partnerId = isset($in['player']) && is_numeric($in['player']) ? (int) $in['player'] : 0;
        $result = wf_trade_open($conn, $row, $partnerId, $now);
        if (empty($result['ok'])) {
            wf_trade_endpoint_fail($conn, $playerId, $result);
        }
        wf_trade_endpoint_out($conn, $playerId, $result['trade'], $now);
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
        wf_trade_endpoint_out($conn, $playerId, $trade, $now, [], false);
    }

    if ($op === 'set') {
        if (!forest_rate_limit('trade-set:' . $playerId, 100)) {
            forest_error('too_fast');
        }
        $result = wf_trade_set($conn, $playerId, $tradeId, $version, $in['offer'] ?? [], $now);
        if (empty($result['ok'])) {
            wf_trade_endpoint_fail($conn, $playerId, $result);
        }
        wf_trade_endpoint_out($conn, $playerId, $result['trade'], $now);
    }

    if ($op === 'ready') {
        $result = wf_trade_ready($conn, $playerId, $tradeId, $version, $now);
        if (empty($result['ok'])) {
            wf_trade_endpoint_fail($conn, $playerId, $result);
        }
        wf_trade_endpoint_out($conn, $playerId, $result['trade'], $now, [
            'committed' => !empty($result['committed']),
            'reserved' => !empty($result['reserved']),
        ]);
    }

    if ($op === 'commit') {
        if (!forest_rate_limit('trade-commit:' . $playerId, 100)) {
            forest_error('too_fast');
        }
        $receipt = isset($in['receipt']) && is_string($in['receipt']) ? $in['receipt'] : '';
        $result = wf_trade_commit($conn, $playerId, $tradeId, $receipt, $now);
        if (empty($result['ok'])) {
            wf_trade_endpoint_fail($conn, $playerId, $result);
        }
        wf_trade_endpoint_out($conn, $playerId, $result['trade'], $now, [
            'committed' => !empty($result['committed']),
            'dup' => !empty($result['dup']),
        ]);
    }

    if ($op === 'cancel') {
        $result = wf_trade_cancel($conn, $playerId, $tradeId, $now);
        if (empty($result['ok'])) {
            wf_trade_endpoint_fail($conn, $playerId, $result);
        }
        wf_trade_endpoint_out($conn, $playerId, $result['trade'], $now);
    }

    forest_error('bad_request', 'Неизвестная операция обмена.');
} catch (Throwable $error) {
    forest_fail($error);
}
