// РТ-07: быстрая доставка изменений мира. Проверка подписанного fanout, дедуп по id,
// рассылка по кольцу чанков и живой путь relay → chg через WebSocket.
import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { createRealtime } from '../server.js';
import { Hub } from '../lib/hub.js';
import { createChangeDedup, createRelayGate } from '../lib/relay.js';
import { edKeyPair, signToken } from '../lib/tokens.js';
import { TYP, RELAY, CHG_KINDS, ERR, LIMITS, encodeCtl } from '../lib/proto.js';
import { encodePos } from '../lib/snapshot.js';

const NOW = 1_800_000_000;
const php = edKeyPair();
const signer = { alg: 'ed25519', kid: 'p1', key: php.secret };
const keys = new Map([['p1', php.public]]);

const change = (id, over = {}) => ({
  id, cx: 0, cz: 0, kind: 'tree_felled', key: `0:0:${id}`, data: { x: 1, z: 2 }, ts: NOW, ...over,
});
const fanout = (pid, list, opts = {}) => signToken(signer, TYP.events, pid, { k: 'chg', chg: list }, {
  now: NOW, ttl: LIMITS.evtTtlS, ...opts,
});

test('relay: подпись, pid, вид события и записи проверяются до рассылки', () => {
  const gate = createRelayGate({ alg: 'ed25519', keys, nowS: () => NOW });
  const ok = gate.accept(fanout(7, [change(1), change(2, { kind: 'stump_uprooted' })]), 7);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.list.map((c) => c.id), [1, 2]);
  assert.equal(ok.dups, 0);

  const cases = [
    ['чужой pid', fanout(8, [change(3)]), 7, ERR.bad_token],
    ['пустой список', fanout(7, []), 7, ERR.bad_token],
    ['не тот вид записи', fanout(7, [change(4, { kind: 'pond' })]), 7, ERR.bad_token],
    ['нет ключа', fanout(7, [change(5, { key: '' })]), 7, ERR.bad_token],
    ['нет данных', fanout(7, [change(6, { data: null })]), 7, ERR.bad_token],
    ['чужой чанк', fanout(7, [change(7, { cx: 99999 })]), 7, ERR.bad_token],
    ['не число id', fanout(7, [change('x')]), 7, ERR.bad_token],
    ['слишком много записей', fanout(7, Array.from({ length: RELAY.maxChanges + 1 }, (_, i) => change(100 + i))), 7, ERR.bad_token],
    ['вид события не chg', signToken(signer, TYP.events, 7, { k: 'chat', chg: [change(8)] }, { now: NOW, ttl: LIMITS.evtTtlS }), 7, ERR.bad_token],
    ['токен входа вместо события', signToken(signer, TYP.login, 7, { k: 'chg', chg: [change(9)] }, { now: NOW, ttl: LIMITS.ttlS }), 7, ERR.bad_token],
  ];
  for (const [name, tok, pid, code] of cases) {
    const r = gate.accept(tok, pid);
    assert.equal(r.ok, false, name);
    assert.equal(r.error, code, name);
  }
  const big = fanout(7, [change(10, { data: { pad: 'a'.repeat(RELAY.maxDataBytes) } })]);
  assert.equal(gate.accept(big, 7).error, ERR.bad_token, 'размер data');
  assert.equal(gate.accept('x'.repeat(RELAY.maxTokenLen + 1), 7).error, ERR.bad_token, 'длина токена');
  assert.equal(gate.accept(fanout(7, [change(11)], { now: NOW - 10_000 }), 7).error, ERR.expired, 'старый токен');
  const stranger = { alg: 'ed25519', kid: 'p1', key: edKeyPair().secret };
  assert.equal(gate.accept(signToken(stranger, TYP.events, 7, { k: 'chg', chg: [change(12)] }, { now: NOW, ttl: LIMITS.evtTtlS }), 7).error, ERR.bad_token, 'чужая подпись');
});

test('relay: дедуп по id — повтор не проходит, кольцо вытесняет старые', () => {
  const gate = createRelayGate({ alg: 'ed25519', keys, nowS: () => NOW });
  const first = gate.accept(fanout(7, [change(20), change(21)]), 7);
  assert.equal(first.ok, true);
  assert.equal(first.list.length, 2);
  const again = gate.accept(fanout(7, [change(21), change(22)]), 7);
  assert.equal(again.ok, true);
  assert.deepEqual(again.list.map((c) => c.id), [22]);
  assert.equal(again.dups, 1);

  const ring = createChangeDedup(2);
  assert.equal(ring.add(1), true);
  assert.equal(ring.add(1), false);
  assert.equal(ring.add(2), true);
  assert.equal(ring.add(3), true);
  assert.equal(ring.has(1), false, 'старый id вытеснен');
  assert.equal(ring.add(1), true);
  assert.equal(ring.size, 2);
});

function fakeConn() {
  const c = { json: [], bin: [], closed: null, buf: 0 };
  c.sendJson = (m) => c.json.push(m);
  c.sendBin = (b) => c.bin.push(b);
  c.buffered = () => c.buf;
  c.close = (code, why) => { c.closed = [code, why]; };
  return c;
}
const pos = (x, z) => ({ X: Math.round(x * 10), Z: Math.round(z * 10), A: 0, N: 0 });

test('Hub.broadcastChanges: автор не получает, далёкий чанк не получает, медленный пропускается', () => {
  const hub = new Hub();
  const a = fakeConn(); const b = fakeConn(); const far = fakeConn(); const slow = fakeConn();
  const pa = hub.join(a, 1, { nm: 'Автор' }, 0);
  const pb = hub.join(b, 2, { nm: 'Рядом' }, 0);
  const pf = hub.join(far, 3, { nm: 'Далеко' }, 0);
  const ps = hub.join(slow, 4, { nm: 'Медленный' }, 0);
  assert.equal(hub.onPos(pa, pos(0, 0), 0), 'ok');
  assert.equal(hub.onPos(pb, pos(10, 10), 0), 'ok');       // тот же чанк 0
  assert.equal(hub.onPos(pf, pos(RELAY.chunkDm * 100 / 10, 0), 0), 'ok'); // чанк 100
  assert.equal(hub.onPos(ps, pos(5, 5), 0), 'ok');
  slow.buf = 1_000_000;

  const near = [change(30, { cx: 0, cz: 0 })];
  assert.equal(hub.broadcastChanges(near, 1), 1);
  assert.deepEqual(b.json.map((m) => m.t), ['chg']);
  assert.equal(a.json.some((m) => m.t === 'chg'), false, 'автору не шлём');
  assert.equal(far.json.some((m) => m.t === 'chg'), false, 'далёкому не шлём');
  assert.equal(slow.json.some((m) => m.t === 'chg'), false, 'медленному не шлём');

  const remote = [change(31, { cx: 100, cz: 0 })];
  assert.equal(hub.broadcastChanges(remote, 1), 1);
  assert.equal(far.json.filter((m) => m.t === 'chg').length, 1);
  assert.equal(b.json.filter((m) => m.t === 'chg').length, 1, 'рядом чанк 100 не видят');
  assert.ok(hub.stats().chgOut >= 2);
});

test('Hub.broadcastChanges: 20 наблюдателей в кольце получают запись', () => {
  const hub = new Hub();
  const conns = [];
  for (let i = 0; i < 20; i++) {
    const c = fakeConn();
    conns.push(c);
    const p = hub.join(c, 100 + i, { nm: `Бот ${i}` }, 0);
    assert.equal(hub.onPos(p, pos((i % 10) * 3, Math.floor(i / 10) * 3), 0), 'ok');
  }
  const list = [change(50)];
  assert.equal(hub.broadcastChanges(list, 999), 20);
  for (const c of conns) {
    const msg = c.json.find((m) => m.t === 'chg');
    assert.ok(msg, 'наблюдатель без chg');
    assert.deepEqual(msg.list.map((x) => x.id), [50]);
  }
  assert.equal(hub.stats().chgRecords, 20);
});

function open(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { origin: 'http://localhost' });
  const msgs = [];
  const waiters = [];
  ws.on('message', (d, bin) => {
    if (bin) return;
    const m = JSON.parse(d.toString());
    const i = waiters.findIndex((w) => w.pred(m));
    if (i >= 0) { const w = waiters.splice(i, 1)[0]; clearTimeout(w.timer); w.resolve(m); } else msgs.push(m);
  });
  const next = (pred = () => true, ms = 1500) => {
    const i = msgs.findIndex(pred);
    if (i >= 0) return Promise.resolve(msgs.splice(i, 1)[0]);
    return new Promise((resolve, reject) => {
      const w = { pred, resolve };
      w.timer = setTimeout(() => { const j = waiters.indexOf(w); if (j >= 0) waiters.splice(j, 1); reject(new Error('нет сообщения')); }, ms);
      waiters.push(w);
    });
  };
  const closed = new Promise((res) => ws.once('close', (code) => res(code)));
  return { ws, next, closed, opened: new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); }) };
}

test('сервер: relay от автора доходит соседу как chg, повтор не дублируется, чужой pid — ошибка', async () => {
  const rt = createRealtime({
    port: 0, host: '127.0.0.1', origins: ['http://localhost'], maxConn: 5, maxPerIp: 10,
    now: () => NOW,
    auth: { alg: 'ed25519', verifyKeys: keys, signer: null },
  });
  const port = await rt.listen();
  try {
    const a = open(port); const b = open(port);
    await Promise.all([a.opened, b.opened]);
    await a.next((m) => m.t === 'hello');
    await b.next((m) => m.t === 'hello');
    a.ws.send(JSON.stringify({ t: 'auth', tok: signToken(signer, TYP.login, 1, { nm: 'Автор', vmax: 4.6 }, { now: NOW, ttl: LIMITS.ttlS }) }));
    b.ws.send(JSON.stringify({ t: 'auth', tok: signToken(signer, TYP.login, 2, { nm: 'Сосед', vmax: 4.6 }, { now: NOW, ttl: LIMITS.ttlS }) }));
    assert.equal((await a.next((m) => m.t === 'auth_ok')).pid, 1);
    assert.equal((await b.next((m) => m.t === 'auth_ok')).pid, 2);
    a.ws.send(encodePos({ x: 0, z: 0, ry: 0, anim: 0 }));
    b.ws.send(encodePos({ x: 10, z: 10, ry: 0, anim: 0 }));
    await new Promise((r) => setTimeout(r, 30));

    const list = [change(40), change(41, { kind: 'building', key: 'b:7', data: { id: 7, type: 'house', x: 1, z: 2, owner: 1 } })];
    a.ws.send(JSON.stringify({ t: 'relay', tok: fanout(1, list) }));
    const got = await b.next((m) => m.t === 'chg');
    assert.deepEqual(got.list.map((c) => c.id), [40, 41]);
    assert.equal(got.list[1].kind, 'building');
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(a.ws.readyState, 1);

    // Повтор того же fanout: сервер молчит (дедуп), нового chg нет.
    a.ws.send(JSON.stringify({ t: 'relay', tok: fanout(1, list) }));
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(rt.hub.stats().chgDup, 2);

    // Токен, подписанный для другого pid, отклоняется.
    a.ws.send(JSON.stringify({ t: 'relay', tok: fanout(2, [change(42)]) }));
    const err = await a.next((m) => m.t === 'err' && m.why === 'relay');
    assert.equal(err.code, ERR.bad_token);
    assert.equal(rt.hub.stats().chgBad, 1);

    // Метрики видны снаружи.
    const text = await (await fetch(`http://127.0.0.1:${port}/metrics`)).text();
    assert.match(text, /wf_changes_in_total 4/);
    assert.match(text, /wf_changes_out_total 2/);

    a.ws.close(); b.ws.close();
  } finally {
    await rt.close();
  }
});
