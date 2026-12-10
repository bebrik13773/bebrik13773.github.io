import test from 'node:test';
import assert from 'node:assert/strict';
import {
    decodeNear, createPresence, createVillageBook, distanceM, mergeFrames,
    PRESENCE_DELAY_MS, PRESENCE_LOST_MS, PRESENCE_FADE_OUT_MS, PRESENCE_EXTRAPOLATE_MS,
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

// РТ-04: кадры двух каналов сливаются по player_id, деревни остаются из PHP.
const frameOf = (players, villages = [], renderT = 0, extra = {}) => ({
    renderT, players, villages, counts: { known: players.length, visible: players.length, ...extra },
});
const shown = (id, x, z) => ({ id, name: `Бобёр ${id}`, level: 3, x, z, ry: 0, anim: 'walk', emote: '', alpha: 1, ageMs: 10, speed: 1 });

test('mergeFrames: свежий РТ-игрок важнее PHP, чужие из PHP добавляются', () => {
    const rt = frameOf([shown(1, 10, 10), shown(2, 20, 20)], [], 1000, { rt: 2 });
    const php = frameOf([shown(1, -10, -10), shown(3, 30, 30)], [{ id: 9, name: 'Деревня', level: 4, x: 100, z: 200, buildings: [] }], 8000, { php: 2 });
    const merged = mergeFrames(rt, php);
    const byId = new Map(merged.players.map((p) => [p.id, p]));
    assert.equal(byId.get(1).x, 10); // позиция РТ, не PHP
    assert.equal(byId.get(3).x, 30); // игрок только из PHP
    assert.deepEqual(merged.players.map((p) => p.id), [1, 2, 3]);
    assert.equal(merged.villages.length, 1); // деревни присылает только PHP
    assert.deepEqual(merged.counts, { known: 3, visible: 3, rt: 2, php: 2 });
});

test('mergeFrames: без РТ берётся PHP, без PHP — РТ, пустые кадры безопасны', () => {
    const php = frameOf([shown(5, 1, 2)], []);
    assert.equal(mergeFrames(null, php), php);
    const rt = frameOf([shown(6, 3, 4)], []);
    const onlyRt = mergeFrames(rt, null);
    assert.deepEqual(onlyRt.players.map((p) => p.id), [6]);
    assert.equal(onlyRt.counts.rt, 1);
    assert.equal(onlyRt.counts.php, 0);
    const empty = mergeFrames(null, null);
    assert.deepEqual(empty.players, []);
    assert.deepEqual(empty.villages, []);
});

test('РТ-интерполяция: показ на 250 мс назад, движение между кадрами плавное', () => {
    const p = createPresence({ delayMs: 250, fadeInMs: 0, fadeOutMs: 0 });
    p.applyNear(near([row(1, 0, 0)], [], 1), 1000);
    p.applyNear(near([row(1, 10, 0)], [], 2), 2000);
    // renderT = 2000 − 250 = 1750, между точками 1000 и 2000: 75 % пути.
    const mid = p.advance(2000).players[0];
    assert.ok(Math.abs(mid.x - 7.5) < 1e-9, `ожидали 7.5, получили ${mid.x}`);
    assert.equal(mid.speed, 8); // скорость в кадре ограничена 8 м/с
    // Ровно через 2 с после второго пакета показываем его точку.
    assert.ok(Math.abs(p.advance(2250).players[0].x - 10) < 1e-9);
});

test('РТ-интерполяция: экстраполяция не дальше 500 мс, затем бобёр пропадает через 6 с', () => {
    const p = createPresence({ delayMs: 250, lostMs: 6000, fadeInMs: 0, fadeOutMs: 0, extrapolateMs: 500 });
    p.applyNear(near([row(1, 0, 0)], [], 1), 1000);
    p.applyNear(near([row(1, 10, 0)], [], 2), 2000);
    // renderT = 2500 − 250 = 2250: 250 мс сверх последней точки (10 м/с) → 12.5.
    assert.ok(Math.abs(p.advance(2500).players[0].x - 12.5) < 1e-9);
    // renderT = 3000 − 250 = 2750: просили 750 мс, но потолок 500 мс → 15, а не 17.5.
    assert.ok(Math.abs(p.advance(3000).players[0].x - 15) < 1e-9);
    assert.equal(PRESENCE_EXTRAPOLATE_MS, 3000); // у PHP-канала запас больше
    // 6 с без пакетов: РТ-бобёр убран, хотя PHP-канал ждал бы 20 с.
    assert.equal(p.advance(8000).players.length, 0);
});
