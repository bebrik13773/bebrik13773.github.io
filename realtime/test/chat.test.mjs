// РТ-05: быстрая доставка чата города. Подписанный fanout из PHP проверяется, дедупится
// и рассылается всем на связи; живой путь relay → chat проверяется через WebSocket.
import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { createRealtime } from '../server.js';
import { Hub } from '../lib/hub.js';
import { createRelayGate } from '../lib/relay.js';
import { edKeyPair, signToken } from '../lib/tokens.js';
import { TYP, RELAY, LIMITS, ERR } from '../lib/proto.js';
import { encodePos } from '../lib/snapshot.js';

const NOW = 1_800_000_000;
const php = edKeyPair();
const signer = { alg: 'ed25519', kid: 'p1', key: php.secret };
const keys = new Map([['p1', php.public]]);

const msg = (id, pid = 7, over = {}) => ({
  id, pid, name: 'Деревня', text: `Привет ${id}`, ts: NOW, ...over,
});
const fanout = (pid, list, opts = {}) => signToken(signer, TYP.events, pid, { k: 'chat', chat: list }, {
  now: NOW, ttl: LIMITS.evtTtlS, ...opts,
});

test('чат: подпись, pid, автор и поля сообщений проверяются до рассылки', () => {
  const gate = createRelayGate({ alg: 'ed25519', keys, nowS: () => NOW });
  const ok = gate.accept(fanout(7, [msg(1), msg(2, 7, { text: 'Второе' })]), 7);
  assert.equal(ok.ok, true);
  assert.equal(ok.kind, 'chat');
  assert.deepEqual(ok.list.map((m) => m.id), [1, 2]);
  assert.equal(ok.dups, 0);
  const emoji = gate.accept(fanout(7, [msg(12, 7, { name: '🌲'.repeat(RELAY.maxChatName), text: '😀'.repeat(RELAY.maxChatText) })]), 7);
  assert.equal(emoji.ok, true, 'эмодзи считаются по одному символу, как mb_strlen в PHP');

  const cases = [
    ['чужой pid', fanout(8, [msg(3, 8)]), 7, ERR.bad_token],
    ['автор не отправитель', fanout(7, [msg(4, 8)]), 7, ERR.bad_token],
    ['пустой список', fanout(7, []), 7, ERR.bad_token],
    ['пустой текст', fanout(7, [msg(5, 7, { text: '' })]), 7, ERR.bad_token],
    ['длинный текст', fanout(7, [msg(6, 7, { text: 'a'.repeat(RELAY.maxChatText + 1) })]), 7, ERR.bad_token],
    ['пустое имя', fanout(7, [msg(7, 7, { name: '' })]), 7, ERR.bad_token],
    ['не число id', fanout(7, [msg('x')]), 7, ERR.bad_token],
    ['слишком много сообщений', fanout(7, Array.from({ length: RELAY.maxChat + 1 }, (_, i) => msg(100 + i))), 7, ERR.bad_token],
    ['вид события не chat', signToken(signer, TYP.events, 7, { k: 'chg', chat: [msg(8)] }, { now: NOW, ttl: LIMITS.evtTtlS }), 7, ERR.bad_token],
    ['токен входа вместо события', signToken(signer, TYP.login, 7, { k: 'chat', chat: [msg(9)] }, { now: NOW, ttl: LIMITS.ttlS }), 7, ERR.bad_token],
  ];
  for (const [name, tok, pid, code] of cases) {
    const r = gate.accept(tok, pid, NOW);
    assert.equal(r.ok, false, name);
    assert.equal(r.error, code, name);
  }
  assert.equal(gate.accept(fanout(7, [msg(10)], { now: NOW - 10_000 }), 7, NOW).error, ERR.expired, 'старый токен');
  const stranger = { alg: 'ed25519', kid: 'p1', key: edKeyPair().secret };
  assert.equal(gate.accept(signToken(stranger, TYP.events, 7, { k: 'chat', chat: [msg(11)] }, { now: NOW, ttl: LIMITS.evtTtlS }), 7, NOW).error, ERR.bad_token, 'чужая подпись');
});

test('чат: дедуп по id не даёт показать сообщение дважды', () => {
  const gate = createRelayGate({ alg: 'ed25519', keys, nowS: () => NOW });
  const first = gate.accept(fanout(7, [msg(20), msg(21)]), 7, NOW);
  assert.equal(first.ok, true);
  assert.equal(first.list.length, 2);
  const again = gate.accept(fanout(7, [msg(21), msg(22)]), 7, NOW);
  assert.equal(again.ok, true);
  assert.deepEqual(again.list.map((m) => m.id), [22]);
  assert.equal(again.dups, 1);
  // Кольца изменений мира и чата независимы: одинаковые числа не мешают друг другу.
  assert.equal(gate.dedup.size, 0);
});

function fakeConn() {
  const c = { json: [], closed: null, buf: 0 };
  c.sendJson = (m) => c.json.push(m);
  c.sendBin = () => {};
  c.buffered = () => c.buf;
  c.close = (code, why) => { c.closed = [code, why]; };
  return c;
}

test('Hub.broadcastChat: сообщение получают все, включая автора; медленный пропускается', () => {
  const hub = new Hub();
  const a = fakeConn(); const b = fakeConn(); const slow = fakeConn();
  hub.join(a, 1, { nm: 'Автор' }, 0);
  hub.join(b, 2, { nm: 'Слушатель' }, 0);
  hub.join(slow, 3, { nm: 'Медленный' }, 0);
  slow.buf = 1_000_000;

  const list = [msg(30, 1), msg(31, 1)];
  assert.equal(hub.broadcastChat(list), 2);
  for (const c of [a, b]) {
    const got = c.json.filter((m) => m.t === 'chat');
    assert.equal(got.length, 1);
    assert.deepEqual(got[0].list.map((m) => m.id), [30, 31]);
  }
  assert.equal(slow.json.length, 0);
  assert.equal(hub.stats().chatRecords, 4);
  assert.equal(hub.stats().chatOut, 2);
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
  return { ws, next, opened: new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); }) };
}

test('сервер: relay чата доходит всем, повтор не дублируется, чужой pid — ошибка', async () => {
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
    b.ws.send(JSON.stringify({ t: 'auth', tok: signToken(signer, TYP.login, 2, { nm: 'Слушатель', vmax: 4.6 }, { now: NOW, ttl: LIMITS.ttlS }) }));
    assert.equal((await a.next((m) => m.t === 'auth_ok')).pid, 1);
    assert.equal((await b.next((m) => m.t === 'auth_ok')).pid, 2);
    a.ws.send(encodePos({ x: 0, z: 0, ry: 0, anim: 0 }));
    b.ws.send(encodePos({ x: 500, z: 500, ry: 0, anim: 0 }));
    await new Promise((r) => setTimeout(r, 30));

    const list = [msg(40, 1, { name: 'Автор', text: 'Привет, город' })];
    a.ws.send(JSON.stringify({ t: 'relay', tok: fanout(1, list) }));
    for (const client of [a, b]) {
      const got = await client.next((m) => m.t === 'chat');
      assert.deepEqual(got.list.map((m) => m.id), [40]);
      assert.equal(got.list[0].text, 'Привет, город');
    }

    a.ws.send(JSON.stringify({ t: 'relay', tok: fanout(1, list) }));
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(rt.hub.stats().chatDup, 1);

    a.ws.send(JSON.stringify({ t: 'relay', tok: fanout(2, [msg(41, 2)]) }));
    const err = await a.next((m) => m.t === 'err' && m.why === 'relay');
    assert.equal(err.code, ERR.bad_token);

    const text = await (await fetch(`http://127.0.0.1:${port}/metrics`)).text();
    assert.match(text, /wf_chat_in_total 2/);
    assert.match(text, /wf_chat_out_total 2/);
    assert.match(text, /wf_chat_dup_total 1/);

    a.ws.close(); b.ws.close();
  } finally {
    await rt.close();
  }
});
