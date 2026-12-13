// РТ-02: копия протокола для клиента, лимиты PHP-конфига и золотые векторы не должны расходиться с realtime/.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { LIMITS, TYP, ERR, TRADE, tokenInfo, tokenPayload, RELAY, CHG_KINDS, CTL } from '../src/shared/rt-proto.js';

const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), 'utf-8');

test('клиентский rt-proto.js — побайтная копия realtime/lib/proto.js', () => {
  const a = read('../src/shared/rt-proto.js');
  const b = read('../../../../realtime/lib/proto.js');
  assert.equal(a, b, 'скопируй: cp realtime/lib/proto.js Код/games/wild-forest/src/shared/rt-proto.js');
});

test('клиентский rt-snapshot.js — побайтная копия realtime/lib/snapshot.js', () => {
  const a = read('../src/shared/rt-snapshot.js');
  const b = read('../../../../realtime/lib/snapshot.js');
  assert.equal(a, b, 'скопируй: cp realtime/lib/snapshot.js Код/games/wild-forest/src/shared/rt-snapshot.js');
});

test('группа rt в config.php совпадает с LIMITS протокола', () => {
  const cfg = read('../../../api/forest/config.php');
  const block = cfg.match(/'rt' => \[([\s\S]*?)\n    \],/);
  assert.ok(block, 'нет группы rt в config.php');
  const num = (k) => Number(block[1].match(new RegExp(`'${k}'\\s*=>\\s*(\\d+)`))?.[1]);
  const want = {
    token_max_len: LIMITS.tokenMaxLen, token_ttl_s: LIMITS.ttlS, token_refresh_s: LIMITS.refreshS, max_age_s: LIMITS.maxAgeS,
    skew_s: LIMITS.skewS, evt_ttl_s: LIMITS.evtTtlS, receipts_per_sync: LIMITS.receiptsPerSync,
    receipt_data_bytes: LIMITS.receiptDataBytes, cp_interval_s: LIMITS.cpIntervalS, keep_receipts_s: LIMITS.keepReceiptsS,
  };
  for (const [k, v] of Object.entries(want)) assert.equal(num(k), v, k);
});

test('схема v8: миграция и карта таблиц на месте', () => {
  const db = read('../../../api/bootstrap/forest_db.php');
  assert.match(db, /FOREST_SCHEMA_VERSION = 8;/);
  assert.match(db, /6 => 'forest_migration_6'/);
  assert.match(db, /7 => 'forest_migration_7'/);
  assert.match(db, /8 => 'forest_migration_8'/);
  assert.match(db, /'forest_rt_receipts' => 6/);
  assert.match(db, /'forest_player_trades' => 7/);
  assert.match(db, /'forest_trade_log' => 7/);
  assert.match(db, /ascii_bin/); // rid чувствителен к регистру
});

test('клиент читает срок токена без проверки подписи (rt_exp для sync)', () => {
  const vec = JSON.parse(read('./vectors/rt.json'));
  const c = vec.verify.find((x) => x.name === 'ed25519: квитанция cp');
  const info = tokenInfo(c.token);
  assert.equal(info.typ, TYP.receipt);
  assert.equal(info.pid, 42);
  assert.ok(info.exp > info.iat);
  assert.equal(ERR.expired, 'expired');
});

test('РТ-07: лимиты relay совпадают с config.php, виды — с wf_world_kinds, сообщения объявлены', () => {
  const cfg = read('../../../api/forest/config.php');
  const block = cfg.match(/'rt' => \[([\s\S]*?)\n    \],/);
  assert.ok(block, 'нет группы rt в config.php');
  const num = (k) => Number(block[1].match(new RegExp(`'${k}'\\s*=>\\s*(\\d+)`))?.[1]);
  assert.equal(num('fanout_max_changes'), RELAY.maxChanges);
  assert.equal(num('fanout_data_bytes'), RELAY.maxDataBytes);
  assert.equal(num('fanout_max_len'), RELAY.maxTokenLen);
  assert.equal(num('evt_ttl_s'), LIMITS.evtTtlS);

  const world = read('../../../api/forest/lib/world.php');
  const kinds = world.match(/function wf_world_kinds\(\): array\s*\{[\s\S]*?return \[([\s\S]*?)\];/);
  assert.ok(kinds, 'нет wf_world_kinds в world.php');
  const phpKinds = [...kinds[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
  assert.deepEqual(phpKinds, [...CHG_KINDS]);

  assert.ok(CTL.toServer.includes('relay'));
  assert.ok(CTL.toClient.includes('chg'));
  assert.ok(CTL.toClient.includes('chat'));
});

test('РТ-05: лимиты чата совпадают с config.php, PHP подписывает fanout для отправки', () => {
  const cfg = read('../../../api/forest/config.php');
  const limits = cfg.match(/'limits' => \[([\s\S]*?)\n    \],/);
  assert.ok(limits, 'нет группы limits в config.php');
  const num = (k) => Number(limits[1].match(new RegExp(`'${k}'\\s*=>\\s*(\\d+)`))?.[1]);
  assert.equal(num('chat_max_len'), RELAY.maxChatText);

  const lib = read('../../../api/forest/lib/chat.php');
  assert.match(lib, /function wf_chat_fanout/);
  assert.match(lib, /'k' => 'chat'/);
  const endpoint = read('../../../api/forest/chat.php');
  assert.match(endpoint, /wf_chat_fanout/);
  assert.match(endpoint, /fanout/);
});

test('РТ-06: лимиты обмена совпадают с config.php, резерв и квитанция объявлены', () => {
  const cfg = read('../../../api/forest/config.php');
  const block = cfg.match(/'player_trade' => \[([\s\S]*?)\n    \],/);
  assert.ok(block, 'нет группы player_trade в config.php');
  const num = (k) => Number(block[1].match(new RegExp(`'${k}'\\s*=>\\s*(\\d+)`))?.[1]);
  assert.equal(num('max_items'), TRADE.maxItems);
  assert.equal(num('max_item_qty'), TRADE.maxItemQty);
  assert.equal(num('max_coins'), TRADE.maxCoins);
  assert.match(block[1], /'reserve_ttl_s'\s*=>\s*90/);

  const lib = read('../../../api/forest/lib/trade.php');
  assert.match(lib, /function wf_trade_reserve_tokens/);
  assert.match(lib, /'k' => 'res'/);
  assert.match(lib, /function wf_trade_commit/);
  const endpoint = read('../../../api/forest/trade.php');
  assert.match(endpoint, /op === 'commit'/);
  assert.match(endpoint, /'reserve'/);

  assert.ok(CTL.toClient.includes('trade'));
  assert.ok(TRADE.states.includes('reserved'));

  const vec = JSON.parse(read('./vectors/rt.json'));
  const c = vec.verify.find((x) => x.name === 'ed25519: квитанция cp');
  assert.equal(tokenPayload(c.token).k, 'cp');
  assert.equal(typeof tokenPayload(c.token).d.x, 'number');
});
