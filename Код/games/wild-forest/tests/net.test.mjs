import test from 'node:test';
import assert from 'node:assert/strict';
import { createActionQueue } from '../src/net/queue.js';
import { createSync } from '../src/net/sync.js';
import { openSession } from '../src/net/session.js';
import { packToItems, applyLightState, startFromState } from '../src/net/apply-state.js';

test('очередь: номера растут, take повторяет неподтверждённые, ack убирает', () => {
    const q = createActionQueue(5);
    assert.equal(q.push('x'), 6);
    assert.equal(q.push('y'), 7);
    let b = q.take();
    assert.deepEqual(b.map((x) => x.a), [6, 7]);
    q.push('z');
    b = q.take(); // 6 и 7 не подтверждены: уходят снова вместе с 8
    assert.deepEqual(b.map((x) => x.a), [6, 7, 8]);
    q.ack([{ a: 6 }, { a: 7 }]);
    assert.deepEqual(q.take().map((x) => x.a), [8]);
    q.ack([{ a: 8 }]);
    assert.equal(q.size, 0);
    assert.equal(q.lastA, 8);
});

test('очередь: лимит пакета и порядок', () => {
    const q = createActionQueue(0, 3);
    for (let i = 0; i < 5; i += 1) q.push('t');
    assert.deepEqual(q.take().map((x) => x.a), [1, 2, 3]);
    q.ack([{ a: 1 }, { a: 2 }, { a: 3 }]);
    assert.deepEqual(q.take().map((x) => x.a), [4, 5]);
});

function harness(responses, opts = {}) {
    const timers = [];
    const calls = [];
    const events = { state: [], correct: [], status: [], near: [], rt: [], rcp: [] };
    const queue = createActionQueue(0);
    const rt = opts.rt;
    const sync = createSync({
        call: async (name, opts) => { calls.push({ name, body: opts.body }); const r = responses.shift(); return typeof r === 'function' ? r(opts) : r; },
        queue,
        getPos: () => ({ x: 1, z: 2, ry: 0 }),
        getEmote: opts.getEmote,
        getRt: () => (typeof rt === 'function' ? rt() : rt),
        onState: (s) => events.state.push(s),
        onCorrect: (p) => events.correct.push(p),
        onNear: (n, at) => events.near.push({ near: n, at }),
        onRt: (b) => events.rt.push(b),
        onRcp: (l) => events.rcp.push(l),
        onStatus: (s) => events.status.push(s),
        setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
        clearTimer: () => {},
        now: () => 1000,
        ...(opts.sync || {}),
    });
    return { sync, queue, timers, calls, events };
}
const ok = (extra = {}) => ({ ok: true, data: { results: [], state: { energy: 90 }, next_sync_ms: 8000, server_ms: 1500, ...extra } });

test('sync: отправляет позицию, применяет состояние, планирует по next_sync_ms', async () => {
    const h = harness([ok({ next_sync_ms: 15000 })]);
    h.sync.start(3000);
    assert.equal(h.timers[0].ms, 3000);
    await h.sync.flush();
    assert.equal(h.calls[0].name, 'sync');
    assert.deepEqual(h.calls[0].body.pos, { x: 1, z: 2, ry: 0 });
    assert.equal(h.calls[0].body.seq, 1);
    assert.equal(h.events.state[0].energy, 90);
    assert.equal(h.timers.at(-1).ms, 15000);
    assert.equal(h.sync.status, 'online');
    assert.equal(h.sync.offsetMs, 500);
});

test('sync: анимация в позиции, одноразовая эмоция и блок near (ДЛ-20)', async () => {
    const emotes = ['wave', ''];
    const near = { ts: 100, players: [[7, 'Сосед', 3, 4, 5, 0.5, 'walk', 'wave', 2]], villages: [] };
    const h = harness([ok({ near }), ok({ near: null })], { getEmote: () => emotes.shift() });
    h.sync.start();
    await h.sync.flush();
    assert.equal(h.calls[0].body.emote, 'wave');
    assert.deepEqual(h.calls[0].body.pos, { x: 1, z: 2, ry: 0 }); // anim добавляет main.js
    assert.equal(h.events.near.length, 1);
    assert.equal(h.events.near[0].near.players.length, 1);
    await h.sync.flush();
    assert.equal(h.calls[1].body.emote, '');
    assert.equal(h.events.near.length, 1); // near=null не доходит
});

test('sync: correct_pos доходит до клиента, результаты снимают действия с очереди', async () => {
    const h = harness([ok({ correct_pos: { x: 5, z: 6 }, results: [{ a: 1, ok: true }] })]);
    h.queue.push('t');
    h.sync.start();
    await h.sync.flush();
    assert.deepEqual(h.events.correct[0], { x: 5, z: 6 });
    assert.equal(h.queue.size, 0);
});

test('sync: при сбое сети действия остаются, пауза растёт и ограничена', async () => {
    const fail = { ok: false, error: 'network' };
    const h = harness([fail, fail, fail, fail, fail, ok()]);
    h.queue.push('t');
    h.sync.start();
    const waits = [];
    for (let i = 0; i < 5; i += 1) { await h.sync.flush(); waits.push(h.timers.at(-1).ms); }
    assert.deepEqual(waits, [8000, 16000, 30000, 30000, 30000]);
    assert.equal(h.queue.size, 1);
    assert.equal(h.sync.status, 'offline');
    await h.sync.flush();
    assert.equal(h.sync.status, 'online');
    assert.equal(h.calls.at(-1).body.actions.length, 1); // то же действие отправлено повторно
});

test('sync: rate_limited ждёт retry_ms, unauthorized останавливает', async () => {
    const h = harness([{ ok: false, error: 'rate_limited', extra: { retry_ms: 4500 } }, { ok: false, error: 'unauthorized' }]);
    h.sync.start();
    await h.sync.flush();
    assert.equal(h.timers.at(-1).ms, 4500);
    assert.equal(h.sync.running, true);
    await h.sync.flush();
    assert.equal(h.sync.running, false);
    assert.equal(h.sync.status, 'unauthorized');
});

test('sync: при живом РТ шлёт rt_exp и квитанции, PHP реже 20 с (РТ-04)', async () => {
    const fresh = { token: 'fresh', exp: 999, url: 'wss://rt.example/', proto: 1 };
    const h = harness([ok({ next_sync_ms: 8000, rt: fresh, rcp: [{ rid: 'r1', ok: true }] })], { rt: { status: 'online', exp: 12345 } });
    h.sync.addReceipt('token-a');
    h.sync.addReceipt('token-b');
    h.sync.start();
    await h.sync.flush();
    assert.equal(h.calls[0].body.rt_exp, 12345);
    assert.deepEqual(h.calls[0].body.receipts, ['token-a', 'token-b']);
    assert.equal(h.sync.nextMs, 20000); // 8 с от сервера подняты до 20 с
    assert.deepEqual(h.events.rt, [fresh]);
    assert.deepEqual(h.events.rcp[0], [{ rid: 'r1', ok: true }]);
    assert.equal(h.sync.receipts, 0);
});

test('sync: без РТ частота прежняя и rt_exp не отправляется', async () => {
    const h = harness([ok({ next_sync_ms: 8000 })], { rt: { status: 'off', exp: 0 } });
    h.sync.start();
    await h.sync.flush();
    assert.equal(h.calls[0].body.rt_exp, undefined);
    assert.equal(h.sync.nextMs, 8000);
    assert.equal(h.sync.addReceipt(''), false);
    assert.equal(h.sync.addReceipt('x'.repeat(5000)), false);
});

test('sync: квитанции переживают сбой, уходят по 5 и не теряются', async () => {
    const fail = { ok: false, error: 'network' };
    const h = harness([fail, ok({ next_sync_ms: 60000 })], { rt: { status: 'online', exp: 1 } });
    for (let i = 0; i < 7; i += 1) h.sync.addReceipt(`r${i}`);
    h.sync.start();
    await h.sync.flush();
    assert.equal(h.sync.receipts, 7);
    assert.deepEqual(h.calls[0].body.receipts, ['r0', 'r1', 'r2', 'r3', 'r4']);
    await h.sync.flush();
    assert.deepEqual(h.calls[1].body.receipts, ['r0', 'r1', 'r2', 'r3', 'r4']); // повтор после сбоя
    assert.equal(h.sync.receipts, 2);
    assert.equal(h.sync.nextMs, 60000); // фон/простой сервера важнее 20 с
});

const full = { pos: { x: 10, z: -20, ry: 0 }, clearings: [{ x: 10, z: -20, r: 12 }], pond: { x: 30, z: -20, r: 5 }, state: { energy: 100 } };

test('сессия: онлайн, повторно входит через join, офлайн-причины', async () => {
    const seq = (map) => async (name) => map[name]();
    let r = await openSession(seq({ health: () => ({ ok: true, data: { schema_ok: true } }), state: () => ({ ok: true, data: full }) }));
    assert.equal(r.mode, 'online');

    r = await openSession(seq({
        health: () => ({ ok: true, data: { schema_ok: true } }),
        state: () => ({ ok: false, error: 'bad_state', extra: { need_join: true } }),
        join: () => ({ ok: true, data: { ...full, created: true } }),
    }));
    assert.equal(r.mode, 'online');
    assert.equal(r.full.created, true);

    r = await openSession(seq({ health: () => ({ ok: false, error: 'network' }) }));
    assert.deepEqual([r.mode, r.reason], ['offline', 'server']);
    r = await openSession(seq({ health: () => ({ ok: true, data: { schema_ok: false } }) }));
    assert.equal(r.reason, 'schema');
    r = await openSession(seq({ health: () => ({ ok: true, data: { schema_ok: true } }), state: () => ({ ok: false, error: 'unauthorized' }) }));
    assert.equal(r.reason, 'unauthorized');
    r = await openSession(seq({ health: () => ({ ok: true, data: { schema_ok: true } }), state: () => ({ ok: false, error: 'bad_state', extra: { need_join: true } }), join: () => ({ ok: false, error: 'server_error' }) }));
    assert.equal(r.reason, 'error');
});

test('состояние сервера переносится в HUD, рюкзак и сцену', () => {
    const hud = { got: null, set(p) { this.got = p; } };
    const inv = { cap: 0, items: null, setCapacity(c) { this.cap = c; }, setItems(i) { this.items = i; } };
    applyLightState({ energy: 71.2, energy_max: 110, coins: 340, weight: 18.5, capacity: 50, pack: { log: 4, fish_small: 2 } }, { hud, inventory: inv });
    assert.deepEqual(hud.got, { energy: 71.2, energyMax: 110, sleeping: false, coins: 340, packKg: 18.5, packCap: 50 });
    assert.equal(inv.cap, 50);
    assert.deepEqual(inv.items.map((i) => [i.key, i.qty, i.edible]), [['log', 4, false], ['fish_small', 2, true]]);
    assert.deepEqual(packToItems({}), []);
    const st = startFromState(full);
    assert.deepEqual([st.x, st.z, st.clearings.length, st.pond.r], [10, -20, 1, 5]);
    assert.equal(startFromState(null), null);
});

test('sync (ДЛ-21): отправляет курсоры изменений мира и отдаёт блок onChanges', async () => {
    const bodies = [];
    const blocks = [];
    const queue = createActionQueue(0);
    const sync = createSync({
        call: async (name, o) => {
            bodies.push(o.body);
            return {
                ok: true,
                data: {
                    results: [], state: { energy: 50 }, next_sync_ms: 8000, server_ms: 9000,
                    changes: { cursor: 5, list: [{ id: 5, kind: 'tree_felled', key: '1:2:3', data: {} }], more: false, box: [0, 0, 1, 1], box_cursor: 5, box_list: [], box_more: false },
                },
            };
        },
        queue,
        getPos: () => ({ x: 0, z: 0, ry: 0 }),
        getChanges: () => ({ cursor: 4, box: [0, 0, 1, 1], box_cursor: 0 }),
        onChanges: (b) => blocks.push(b),
        setTimer: () => 1,
        clearTimer: () => {},
        now: () => 1000,
    });
    sync.start();
    await sync.flush();
    assert.deepEqual(bodies[0].changes, { cursor: 4, box: [0, 0, 1, 1], box_cursor: 0 });
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].cursor, 5);
    assert.equal(blocks[0].list[0].kind, 'tree_felled');
});

test('sync (ДЛ-21): без getChanges поле changes не отправляется', async () => {
    const h = harness([ok({})]);
    h.sync.start();
    await h.sync.flush();
    assert.equal('changes' in h.calls[0].body, false);
});

test('sync (РТ-07): fanout отдаётся после блока rt, без него onFanout не зовётся', async () => {
    const got = [];
    const bodies = [];
    const makeSync = (responses) => createSync({
        call: async (name, o) => { bodies.push(o.body); return responses.shift(); },
        queue: createActionQueue(0),
        getPos: () => ({ x: 0, z: 0, ry: 0 }),
        onRt: (b) => got.push(['rt', b.token]),
        onFanout: (t) => got.push(['fanout', t]),
        setTimer: () => 1,
        clearTimer: () => {},
        now: () => 1000,
    });
    const sync = makeSync([
        ok({ rt: { token: 'tok-a', exp: 1100, url: 'wss://x' }, fanout: 'evt.token' }),
        ok({}),
    ]);
    sync.start();
    await sync.flush();
    assert.deepEqual(got, [['rt', 'tok-a'], ['fanout', 'evt.token']]);
    await sync.flush();
    assert.deepEqual(got, [['rt', 'tok-a'], ['fanout', 'evt.token']], 'во втором ответе fanout нет');
});
