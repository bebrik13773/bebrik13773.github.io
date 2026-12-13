// РТ-04: клиент realtime-сервера. Настоящий Hub из realtime/lib и поддельный WebSocket, без сети.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRtClient } from '../src/net/rt.js';
import { encodePos, decodePos } from '../src/shared/rt-snapshot.js';
import { encodeCtl } from '../src/shared/rt-proto.js';
import { createMockRt } from './mock-rt-server.mjs';

const flush = async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); };

function make(opts = {}) {
    const clock = { t: 1_000_000 };
    const timers = new Set();
    let seq = 0;
    const setTimer = (fn, ms) => {
        const wait = Math.max(0, Number(ms) || 0);
        const h = { id: ++seq, fn, ms: wait, at: clock.t + wait, canceled: false };
        timers.add(h);
        return h;
    };
    const clearTimer = (h) => { if (h) { h.canceled = true; timers.delete(h); } };
    const active = () => [...timers].filter((h) => !h.canceled).sort((a, b) => a.at - b.at);
    const run = (h) => { timers.delete(h); clock.t = h.at; h.fn(); return h.ms; };
    const mock = createMockRt({ now: () => clock.t + (opts.serverAhead || 0) });
    const events = { status: [], auth: [], enter: [], leave: [], frame: [], emote: [], correct: [], receipt: [], change: [], chat: [], trade: [], error: [] };
    const client = createRtClient({
        url: 'wss://mock/',
        token: 'tok-1',
        exp: 1000,
        WebSocketImpl: mock.WebSocket,
        now: () => clock.t,
        setTimer,
        clearTimer,
        random: () => 0.5,
        isHidden: () => Boolean(opts.hidden && opts.hidden.value),
        onStatus: (s) => events.status.push(s),
        onAuth: (i) => events.auth.push(i),
        onEnter: (p) => events.enter.push(p),
        onLeave: (p) => events.leave.push(p),
        onFrame: (f) => events.frame.push(f),
        onEmote: (p) => events.emote.push(p),
        onCorrect: (p) => events.correct.push(p),
        onReceipt: (t) => events.receipt.push(t),
        onWorldChange: (l) => events.change.push(l),
        onChat: (l) => events.chat.push(l),
        onTrade: (m) => events.trade.push(m),
        onError: (c, w) => events.error.push({ c, w }),
        ...(opts.client || {}),
    });
    return { clock, timers, active, run, mock, client, events };
}

test('РТ-клиент: hello → auth → online, позиция уходит 11 байтами в дециметрах', async () => {
    const h = make();
    h.client.start();
    await flush();
    assert.equal(h.client.status, 'online');
    assert.equal(h.client.info.pid, 1);
    assert.equal(h.mock.authMessages.length, 1);
    assert.deepEqual(h.events.status, ['connecting', 'online']);

    assert.equal(h.client.update({ x: 1.5, z: -2.5, ry: 0.5, anim: 'walk' }), true);
    const sock = [...h.mock.sockets][0];
    const bin = sock.sent.filter((d) => typeof d !== 'string');
    assert.equal(bin.length, 1);
    assert.deepEqual(decodePos(bin[0]), { X: 15, Z: -25, A: 20, N: 1 });
});

test('РТ-клиент: enter, кадры и leave соседа превращаются в метры и анимации', async () => {
    const h = make();
    h.client.start();
    await flush();
    h.client.update({ x: 0, z: 0, ry: 0, anim: 'idle' });

    const neighbor = await h.mock.join(2, { nm: 'Сосед', lv: 5 });
    neighbor.send(encodePos({ x: 10, z: 20, ry: Math.PI / 2, anim: 2 }));
    h.clock.t += 1000;
    h.mock.tick();
    await flush();
    assert.ok(h.events.enter.some((p) => p.pid === 2 && p.name === 'Сосед' && p.level === 5));

    // Сосед сдвинулся на метр: сервер пришлёт дельту к уже известной из enter позиции.
    neighbor.send(encodePos({ x: 11, z: 20, ry: Math.PI / 2, anim: 2 }));
    h.clock.t += 200;
    h.mock.tick();
    await flush();
    const frame = h.events.frame.at(-1);
    assert.ok(frame);
    const mate = frame.players.find((p) => p.pid === 2);
    assert.ok(mate, 'соседа нет в кадре');
    assert.ok(Math.abs(mate.x - 11) < 1e-9 && Math.abs(mate.z - 20) < 1e-9);
    assert.ok(Math.abs(mate.ry - Math.PI / 2) < 1e-9);
    assert.equal(mate.anim, 'run');

    neighbor.close(1000, 'bye');
    h.clock.t += 200;
    h.mock.tick();
    await flush();
    assert.ok(h.events.leave.some((p) => p.pid === 2));
});

test('РТ-клиент: переподключение 1 → 2 → 4 → 8 → 16 → 30 с и потолок', async () => {
    const h = make();
    h.client.start();
    await flush();
    const waits = [];
    for (let i = 0; i < 7; i += 1) {
        const sock = [...h.mock.sockets][0];
        assert.ok(sock, `нет сокета на шаге ${i}`);
        sock.close(1006, 'drop');
        await flush();
        assert.equal(h.client.status, 'off');
        const timer = h.active()[0];
        assert.ok(timer, `нет таймера на шаге ${i}`);
        waits.push(timer.ms);
        h.run(timer);
    }
    assert.deepEqual(waits, [1000, 2000, 4000, 8000, 16000, 30000, 30000]);
});

test('РТ-клиент: новый токен входит на том же соединении, pid не меняется', async () => {
    const h = make();
    h.client.start();
    await flush();
    const before = h.mock.authMessages.length;
    h.client.setConfig({ url: 'wss://mock/', token: 'tok-1-refresh', exp: 2222, proto: 1 });
    const sock = [...h.mock.sockets][0];
    const auth = sock.sent.map((d) => { try { return JSON.parse(d); } catch (e) { return null; } })
        .filter((m) => m && m.t === 'auth')
        .at(-1);
    assert.equal(auth.tok, 'tok-1-refresh');
    assert.equal(h.mock.authMessages.length, before + 1);
    assert.equal(h.client.info.pid, 1);
    assert.equal(h.client.config.token, 'tok-1-refresh');
    assert.ok(h.client.exp > 0);
});

test('РТ-клиент: скрытая вкладка закрывает соединение через 60 с, возврат входит сразу', async () => {
    const hidden = { value: false };
    const h = make({ hidden });
    h.client.start();
    await flush();
    hidden.value = true;
    h.client.setHidden(true);
    const timer = h.active().find((t) => t.ms === 60000);
    assert.ok(timer, 'нет таймера скрытой вкладки');
    h.run(timer);
    assert.equal(h.client.status, 'off');
    assert.equal(h.mock.sockets.size, 0);

    hidden.value = false;
    h.client.setHidden(false);
    await flush();
    assert.equal(h.client.status, 'online');
});

test('РТ-клиент: позиция 5 Гц в движении, раз в 2 с в покое, раз в 5 с во сне', async () => {
    const h = make();
    h.client.start();
    await flush();
    const sock = [...h.mock.sockets][0];
    const count = () => sock.sent.filter((d) => typeof d !== 'string').length;
    const pos = (anim, speed, rest = false) => ({ x: 0, z: 0, ry: 0, anim, speed, rest });

    assert.equal(h.client.update(pos('walk', 1)), true); // первый сразу
    const base = h.clock.t;
    h.clock.t = base + 199;
    assert.equal(h.client.update(pos('walk', 1)), false);
    h.clock.t = base + 200;
    assert.equal(h.client.update(pos('walk', 1)), true);
    assert.equal(count(), 2);

    h.clock.t = base + 2199;
    assert.equal(h.client.update(pos('idle', 0)), false);
    h.clock.t = base + 2200;
    assert.equal(h.client.update(pos('idle', 0)), true);
    assert.equal(count(), 3);

    h.clock.t = base + 7199;
    assert.equal(h.client.update(pos('idle', 0, true)), false);
    h.clock.t = base + 7200;
    assert.equal(h.client.update(pos('idle', 0, true)), true);
    assert.equal(count(), 4);
});

test('РТ-клиент: эмодзи соседа, квитанция cp и correct доходят до игры', async () => {
    const h = make();
    h.client.start();
    await flush();
    h.client.update({ x: 0, z: 0, ry: 0, anim: 'idle' });
    const neighbor = await h.mock.join(2, { nm: 'Сосед' });
    neighbor.send(encodePos({ x: 10, z: 0, ry: 0, anim: 0 }));
    h.clock.t += 1000;
    h.mock.tick();
    await flush();

    neighbor.send(encodeCtl({ t: 'emo', e: 3 }));
    await flush();
    assert.ok(h.events.emote.some((e) => e.pid === 2 && e.emote === 'heart'));

    h.clock.t += 10000;
    h.mock.tick();
    await flush();
    assert.ok(h.events.receipt.length >= 1);

    const self = h.mock.players.find((p) => p.pid === 1);
    const result = h.mock.hub.onPos(self, { X: 500000, Z: 500000, A: 0, N: 0 }, h.clock.t);
    assert.equal(result, 'corrected');
    await flush();
    assert.ok(h.events.correct.length >= 1);
    assert.ok(Number.isFinite(h.events.correct[0].x) && Number.isFinite(h.events.correct[0].z));
});

test('РТ-клиент: relay уходит в сокет, чужие изменения приходят в onWorldChange', async () => {
    const h = make();
    h.client.start();
    await flush();
    const sock = [...h.mock.sockets][0];
    const list = [{ id: 5, cx: 0, cz: 0, kind: 'tree_felled', key: '0:0:1', data: { x: 1, z: 2 }, ts: 1 }];
    assert.equal(h.client.sendRelay(JSON.stringify(list)), true);
    const sent = JSON.parse(sock.sent.at(-1));
    assert.deepEqual(sent, { t: 'relay', tok: JSON.stringify(list) });
    assert.equal(h.mock.relayMessages.length, 1);

    sock._sendJson({ t: 'chg', list });
    await flush();
    assert.deepEqual(h.events.change, [list]);
    sock._sendJson({ t: 'chg', list: [] }); // пустой список игнорируется
    sock._sendJson({ t: 'chg' });
    await flush();
    assert.equal(h.events.change.length, 1);
    assert.equal(h.client.sendRelay('x'.repeat(4001)), false);
    assert.equal(h.client.sendRelay(''), false);

    sock.close(1000, 'bye');
    await flush();
    assert.equal(h.client.sendRelay('abcdef'), false, 'без канала relay не отправляется');
});

test('РТ-клиент: сообщения чата из realtime приходят в onChat (РТ-05)', async () => {
    const h = make();
    h.client.start();
    await flush();
    const sock = [...h.mock.sockets][0];
    const list = [{ id: 7, pid: 2, name: 'Деревня', text: 'Привет', ts: 1 }];
    sock._sendJson({ t: 'chat', list });
    await flush();
    assert.deepEqual(h.events.chat, [list]);
    sock._sendJson({ t: 'chat', list: [] });
    sock._sendJson({ t: 'chat' });
    await flush();
    assert.equal(h.events.chat.length, 1);
});

test('РТ-клиент: часы сервера по ping (медиана), без токена не подключается', async () => {
    const ahead = make({ serverAhead: 5000 });
    ahead.client.start();
    await flush();
    assert.equal(ahead.client.status, 'online');
    assert.equal(ahead.client.offsetMs, 5000);

    const h = make({ client: { token: '' } });
    h.client.start();
    await flush();
    assert.equal(h.client.status, 'off');
    assert.equal(h.mock.sockets.size, 0);
    h.client.setConfig({ url: 'wss://mock/', token: 'tok-1', exp: 999, proto: 1 });
    await flush();
    assert.equal(h.client.status, 'online');
});

test('РТ-клиент: квитанция и живое событие обмена приходят в onTrade (РТ-06)', async () => {
    const h = make();
    h.client.start();
    await flush();
    const sock = [...h.mock.sockets][0];
    sock._sendJson({ t: 'trade', rcp: 'rcp-token' });
    sock._sendJson({ t: 'trade', evt: 'evt-token' });
    sock._sendJson({ t: 'trade' });
    sock._sendJson({ t: 'trade', rcp: 5 });
    await flush();
    assert.deepEqual(h.events.trade, [{ rcp: 'rcp-token' }, { evt: 'evt-token' }]);
});
