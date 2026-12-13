// РТ-06: двухфазный обмен. PHP подписывает резерв каждой стороны, realtime проверяет оба,
// выдаёт по квитанции и пересылает живые события второму участнику. Проводку делает PHP.
import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { createRealtime } from '../server.js';
import { createRelayGate } from '../lib/relay.js';
import { createTradeWitness, cleanOffer, cleanReserve, cleanTradeEvent } from '../lib/trade.js';
import { edKeyPair, signToken, verifyToken } from '../lib/tokens.js';
import { TYP, TRADE, LIMITS, ERR } from '../lib/proto.js';
import { encodePos } from '../lib/snapshot.js';

const NOW = 1_800_000_000;
const php = edKeyPair();
const rt = edKeyPair();
const signer = { alg: 'ed25519', kid: 'p1', key: php.secret };
const keys = new Map([['p1', php.public]]);
const rtSigner = { alg: 'ed25519', kid: 'r1', key: rt.secret };
const rtKeys = new Map([['r1', rt.public]]);

const offer = (items = { log: 3 }, coins = 10) => ({ items, coins });
const reserve = (side, over = {}) => ({
  tid: 9, ver: 2, a: 1, b: 2, side, oa: offer(), ob: offer({ plank: 2 }, 0), exp: NOW + 90, ...over,
});
const resToken = (pid, res, opts = {}) => signToken(signer, TYP.events, pid, { k: 'res', res }, {
  now: NOW, ttl: LIMITS.evtTtlS, ...opts,
});
const event = (pid, over = {}) => ({
  id: 9, to: pid === 1 ? 2 : 1, a: 1, b: 2, ver: 2, st: 'open', ao: 1, bo: 0,
  oa: offer(), ob: offer({ plank: 2 }, 0), ts: NOW, ...over,
});
const eventToken = (pid, trd) => signToken(signer, TYP.events, pid, { k: 'trade', trd }, { now: NOW, ttl: LIMITS.evtTtlS });

test('обмен: предложение, резерв и событие проверяются по полям', () => {
  assert.deepEqual(cleanOffer({ items: { log: 3 }, coins: 10 }), { items: { log: 3 }, coins: 10 });
  assert.equal(cleanOffer({ items: { log: 0 }, coins: 0 }), null);
  assert.equal(cleanOffer({ items: { log: 501 }, coins: 0 }), null);
  assert.equal(cleanOffer({ items: { LOG: 1 }, coins: 0 }), null);
  assert.equal(cleanOffer({ items: {}, coins: -1 }), null);
  assert.equal(cleanOffer({ items: Object.fromEntries(Array.from({ length: TRADE.maxItems + 1 }, (_, i) => [`i${i}`, 1])), coins: 0 }), null);

  assert.equal(cleanReserve(reserve('a'), 1, NOW).side, 'a');
  assert.equal(cleanReserve(reserve('a'), 2, NOW), null, 'чужая сторона');
  assert.equal(cleanReserve(reserve('b'), 1, NOW), null, 'чужая сторона');
  assert.equal(cleanReserve(reserve('a', { exp: NOW }), 1, NOW), null, 'срок вышел');
  assert.equal(cleanReserve(reserve('a', { a: 2, b: 1, side: 'a' }), 1, NOW), null, 'стороны перепутаны');

  assert.equal(cleanTradeEvent(event(1), 1).to, 2);
  assert.equal(cleanTradeEvent(event(1), 2), null, 'чужое событие');
  assert.equal(cleanTradeEvent(event(1, { to: 1 }), 1), null, 'нельзя себе');
  assert.equal(cleanTradeEvent(event(1, { st: 'hacked' }), 1), null);
});

test('relay: подписанный резерв и живое событие обмена принимаются только от участника', () => {
  const gate = createRelayGate({ alg: 'ed25519', keys, nowS: () => NOW });
  const okRes = gate.accept(resToken(1, reserve('a')), 1);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.kind, 'res');
  assert.equal(okRes.res.tid, 9);

  const okEvt = gate.accept(eventToken(1, event(1)), 1);
  assert.equal(okEvt.ok, true);
  assert.equal(okEvt.kind, 'trade');
  assert.equal(okEvt.trd.to, 2);

  const bad = [
    ['резерв от чужого pid', resToken(2, reserve('a')), 1],
    ['событие от чужого pid', eventToken(2, event(2)), 1],
    ['резерв с чужим сроком', resToken(1, reserve('a', { exp: NOW + LIMITS.maxAgeS + 1 })), 1],
    ['событие не участнику', eventToken(1, event(1, { to: 3 })), 1],
  ];
  for (const [name, tok, pid] of bad) {
    const r = gate.accept(tok, pid);
    assert.equal(r.ok, false, name);
    assert.equal(r.error, ERR.bad_token, name);
  }
});

test('квитанции: только оба резерва одной версии и оба игрока на связи', () => {
  let online = true;
  const w = createTradeWitness({ signer: rtSigner, isOnline: () => online, nowS: () => NOW });
  let r = w.reserve(1, reserve('a'), NOW);
  assert.equal(r.status, 'waiting');
  online = false;
  r = w.reserve(2, reserve('b'), NOW);
  assert.equal(r.status, 'offline');
  online = true;
  r = w.reserve(2, reserve('b'), NOW);
  assert.equal(r.status, 'ready');
  assert.equal(r.receipts.length, 2);
  assert.deepEqual(r.receipts.map((x) => x.pid).sort(), [1, 2]);

  for (const rcp of r.receipts) {
    const v = verifyToken(rcp.tok, { alg: 'ed25519', keys: rtKeys, typ: TYP.receipt, now: NOW });
    assert.equal(v.ok, true);
    assert.equal(v.payload.k, 'trade');
    assert.equal(v.payload.d.tid, 9);
    assert.equal(v.payload.d.ver, 2);
    assert.equal(v.payload.d.side, rcp.pid === 1 ? 'a' : 'b');
  }

  const again = w.reserve(1, reserve('a'), NOW);
  assert.equal(again.status, 'ready');
  assert.equal(again.dup, true);
  assert.deepEqual(again.receipts.map((x) => x.tok), r.receipts.map((x) => x.tok), 'повтор получает те же квитанции');

  w.reserve(1, reserve('a', { ver: 3 }), NOW);
  assert.equal(w.reserve(2, reserve('b', { ver: 3 }), NOW).status, 'ready', 'новая версия снова получает квитанции');
});

test('сервер: резервы обеих сторон → квитанции обоим, живое событие — только партнёру', async () => {
  const rtServer = createRealtime({
    port: 0, host: '127.0.0.1', origins: ['http://localhost'], maxConn: 5, maxPerIp: 10,
    now: () => NOW,
    auth: { alg: 'ed25519', verifyKeys: keys, signer: rtSigner },
  });
  const port = await rtServer.listen();
  const open = (name) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { origin: 'http://localhost' });
    const msgs = [];
    const waiters = [];
    ws.on('message', (d, bin) => {
      if (bin) return;
      const m = JSON.parse(d.toString());
      const i = waiters.findIndex((x) => x.pred(m));
      if (i >= 0) { const x = waiters.splice(i, 1)[0]; clearTimeout(x.timer); x.resolve(m); } else msgs.push(m);
    });
    const next = (pred = () => true, ms = 1500) => {
      const i = msgs.findIndex(pred);
      if (i >= 0) return Promise.resolve(msgs.splice(i, 1)[0]);
      return new Promise((resolve, reject) => {
        const x = { pred, resolve };
        x.timer = setTimeout(() => { const j = waiters.indexOf(x); if (j >= 0) waiters.splice(j, 1); reject(new Error(`нет сообщения ${name}`)); }, ms);
        waiters.push(x);
      });
    };
    return { ws, next, opened: new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); }) };
  };

  try {
    const a = open('a'); const b = open('b');
    await Promise.all([a.opened, b.opened]);
    await a.next((m) => m.t === 'hello');
    await b.next((m) => m.t === 'hello');
    a.ws.send(JSON.stringify({ t: 'auth', tok: signToken(signer, TYP.login, 1, { nm: 'Аня', vmax: 4.6 }, { now: NOW, ttl: LIMITS.ttlS }) }));
    b.ws.send(JSON.stringify({ t: 'auth', tok: signToken(signer, TYP.login, 2, { nm: 'Боря', vmax: 4.6 }, { now: NOW, ttl: LIMITS.ttlS }) }));
    assert.equal((await a.next((m) => m.t === 'auth_ok')).pid, 1);
    assert.equal((await b.next((m) => m.t === 'auth_ok')).pid, 2);
    a.ws.send(encodePos({ x: 0, z: 0, ry: 0, anim: 0 }));
    b.ws.send(encodePos({ x: 300, z: 0, ry: 0, anim: 0 }));
    await new Promise((r) => setTimeout(r, 30));

    a.ws.send(JSON.stringify({ t: 'relay', tok: resToken(1, reserve('a')) }));
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(rtServer.hub.stats().tradeRcp, 0, 'одного резерва мало');

    b.ws.send(JSON.stringify({ t: 'relay', tok: resToken(2, reserve('b')) }));
    const rcpA = await a.next((m) => m.t === 'trade' && m.rcp);
    const rcpB = await b.next((m) => m.t === 'trade' && m.rcp);
    assert.equal(verifyToken(rcpA.rcp, { alg: 'ed25519', keys: rtKeys, typ: TYP.receipt, now: NOW }).ok, true);
    assert.equal(verifyToken(rcpB.rcp, { alg: 'ed25519', keys: rtKeys, typ: TYP.receipt, now: NOW }).ok, true);
    assert.notEqual(rcpA.rcp, rcpB.rcp, 'у каждого своя квитанция');

    const trd = event(1, { ver: 2, st: 'reserved' });
    a.ws.send(JSON.stringify({ t: 'relay', tok: eventToken(1, trd) }));
    const got = await b.next((m) => m.t === 'trade' && m.evt);
    assert.equal(got.evt, eventToken(1, trd), 'партнёр получил подписанное событие');
    await assert.rejects(a.next((m) => m.t === 'trade' && m.evt, 200), /нет сообщения/, 'автор не получает своё событие');

    const text = await (await fetch(`http://127.0.0.1:${port}/metrics`)).text();
    assert.match(text, /wf_trade_reserve_in_total 2/);
    assert.match(text, /wf_trade_receipts_total 2/);
    assert.match(text, /wf_trade_events_in_total 1/);

    a.ws.close(); b.ws.close();
  } finally {
    await rtServer.close();
  }
});
