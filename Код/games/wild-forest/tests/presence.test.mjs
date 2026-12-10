import test from 'node:test';
import assert from 'node:assert/strict';
import {
    decodeNear, createPresence, createVillageBook, distanceM,
    PRESENCE_DELAY_MS, PRESENCE_LOST_MS, PRESENCE_FADE_OUT_MS,
} from '../src/shared/presence.js';

const near = (players = [], villages = [], ts = 100) => ({ ts, players, villages });
// Явная строка игрока: [id, name, level, x, z, ry, anim, emote, age].
const row = (id, x, z, opts = {}) => [id, `Бобёр ${id}`, 5, x, z, opts.ry ?? 0.5, opts.anim ?? 'walk', opts.emote ?? 'wave', opts.age ?? 0];
const village = (id, x, z) => [id, `Деревня ${id}`, 4, x, z, [['house', 1.5, -2, 90, 2], ['warehouse', -3, 1, 0, 1]]];

test('near: компактные массивы разбираются, битые строки пропускаются', () => {
    const data = decodeNear({
        ts: 77,
        players: [row(1, 10, 20), [2, 'плохой'], null, ['x', 'y', 1, 2, 3, 4, 5, 6, 7]],
        villages: [village(9, 100, 200), ['битая']],
    });
    assert.equal(data.ts, 77);
    assert.equal(data.players.length, 1);
    assert.deepEqual(data.players[0], {
        id: 1, name: 'Бобёр 1', level: 5, x: 10, z: 20, ry: 0.5, anim: 'walk', emote: 'wave', ageMs: 0,
    });
    assert.equal(data.villages.length, 1);
    assert.equal(data.villages[0].buildings.length, 2);
    assert.deepEqual(data.villages[0].buildings[0], { type: 'house', dx: 1.5, dz: -2, rot: 90, level: 2 });
    // Неизвестные анимация и эмоция заменяются на безопасные значения.
    const clean = decodeNear(near([[3, 'Имя', 1, 0, 0, 0, 'hack', 'hack', 0]]));
    assert.equal(clean.players[0].anim, 'idle');
    assert.equal(clean.players[0].emote, '');
});

test('presence: первый пакет показывается без ожидания задержки и плавно появляется', () => {
    const p = createPresence();
    p.applyNear(near([row(1, 10, 20)]), 1000);
    const first = p.advance(1000);
    assert.equal(first.players.length, 1);
    assert.equal(first.players[0].alpha, 0);
    assert.equal(first.players[0].x, 10);
    const shown = p.advance(1600);
    assert.equal(shown.players[0].alpha, 1);
    assert.equal(shown.players[0].name, 'Бобёр 1');
});

test('presence: позиция между пакетами интерполируется на server_ts − 8 с', () => {
    const p = createPresence();
    p.applyNear(near([row(1, 0, 0, { anim: 'walk' })]), 1000);
    p.applyNear(near([row(1, 8, 0, { anim: 'walk' })]), 9000);
    const frame = p.advance(13000); // renderT = 5000, середина между 1000 и 9000
    assert.ok(Math.abs(frame.players[0].x - 4) < 1e-9);
    assert.equal(frame.players[0].anim, 'walk');
    assert.ok(frame.players[0].speed > 0.9 && frame.players[0].speed < 1.1);
});

test('presence: при пропуске пакета позиция экстраполируется не дальше 3 с', () => {
    const p = createPresence();
    p.applyNear(near([row(1, 0, 0)]), 1000);
    p.applyNear(near([row(1, 8, 0)]), 9000);
    const frame = p.advance(22000); // renderT = 14000, на 5 с позже последней точки
    assert.ok(Math.abs(frame.players[0].x - 11) < 1e-9); // 8 + 1 м/с * 3 с
});

test('presence: эмоция живёт 6 секунд, затем пропадает', () => {
    const p = createPresence();
    p.applyNear(near([row(1, 0, 0, { emote: 'wave' })]), 1000);
    assert.equal(p.advance(2000).players[0].emote, 'wave');
    assert.equal(p.advance(16000).players[0].emote, '');
});

test('presence: пропавший игрок тает и убирается через 20 секунд', () => {
    const p = createPresence();
    p.applyNear(near([row(1, 0, 0)]), 1000);
    p.advance(2000);
    const fading = p.advance(1000 + PRESENCE_LOST_MS - PRESENCE_FADE_OUT_MS / 2);
    assert.ok(fading.players[0].alpha > 0.2 && fading.players[0].alpha < 0.9);
    const gone = p.advance(1000 + PRESENCE_LOST_MS + 1);
    assert.equal(gone.players.length, 0);
    assert.equal(gone.counts.known, 0);
});

test('presence: деревни приходят в кадр и заменяются новым пакетом', () => {
    const p = createPresence();
    p.applyNear(near([], [village(9, 100, 200)]), 1000);
    assert.equal(p.advance(1000).villages.length, 1);
    p.applyNear(near([], []), 2000);
    assert.equal(p.advance(2000).villages.length, 0);
});

test('book: чужие деревни запоминаются, обновляются и переживают перезапуск', () => {
    const store = new Map();
    const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
    const book = createVillageBook({ storage, limit: 2 });
    book.learn([{ id: 9, name: 'Соседи', level: 4, x: 100, z: 200 }], 500);
    book.learn([{ id: 10, name: 'Дальние', level: 2, x: -100, z: 50 }], 600);
    assert.equal(book.list().length, 2);
    book.learn([{ id: 9, name: 'Соседи', level: 6, x: 110, z: 210 }], 700);
    assert.equal(book.list()[0].id, 9);
    assert.equal(book.list()[0].level, 6);
    const again = createVillageBook({ storage, limit: 2 });
    assert.equal(again.list().length, 2);
    assert.equal(again.list()[0].name, 'Соседи');
    // Третья деревня вытесняет самую старую, лимит соблюдается.
    again.learn([{ id: 11, name: 'Третьи', level: 1, x: 0, z: 0 }], 800);
    assert.equal(again.list().length, 2);
    assert.equal(again.list().some((v) => v.id === 10), false);
});

test('book: без хранилища и с битым JSON работает пустым', () => {
    const book = createVillageBook();
    book.learn([{ id: 1, name: 'Дом', level: 1, x: 0, z: 0 }], 1);
    assert.equal(book.info().count, 1);
    const bad = { getItem: () => 'не json', setItem: () => { throw new Error('нет места'); } };
    const empty = createVillageBook({ storage: bad });
    assert.equal(empty.list().length, 0);
    assert.doesNotThrow(() => empty.learn([{ id: 2, name: 'Дом', level: 1, x: 0, z: 0 }], 1));
});

test('distanceM считает метры и переживает пустые точки', () => {
    assert.equal(distanceM({ x: 0, z: 0 }, { x: 3, z: 4 }), 5);
    assert.equal(distanceM(null, { x: 0, z: 0 }), Infinity);
    assert.equal(PRESENCE_DELAY_MS, 8000);
});
