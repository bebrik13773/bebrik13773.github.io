import test from 'node:test';
import assert from 'node:assert/strict';
import { applyWorldChange, applyWorldChanges, normalizeWorldBuilding, createChangeSeen } from '../src/world/world-changes.js';

function fakeWorld() {
    const calls = [];
    const buildingsMap = new Map();
    return {
        calls,
        buildingsMap,
        chunks: {
            fell: (id) => { calls.push(['fell', id]); return true; },
            uproot: (id) => { calls.push(['uproot', id]); return true; },
            addClearing: (x, z, r) => { calls.push(['clearing', x, z, r]); return true; },
        },
        buildings: {
            upsert: (b) => { calls.push(['upsert', b]); buildingsMap.set(b.id, b); },
            remove: (id) => { calls.push(['remove', id]); buildingsMap.delete(id); return true; },
        },
    };
}

test('дерево и пень: запись журнала применяется к чанкам, ключ проверяется', () => {
    const w = fakeWorld();
    const ctx = { chunks: w.chunks, buildings: w.buildings, playerId: 5 };
    assert.equal(applyWorldChange({ kind: 'tree_felled', key: '1:2:3', data: {} }, ctx), true);
    assert.deepEqual(w.calls.pop(), ['fell', '1:2:3']);
    assert.equal(applyWorldChange({ kind: 'stump_uprooted', key: '1:2:3', data: {} }, ctx), true);
    assert.deepEqual(w.calls.pop(), ['uproot', '1:2:3']);
    assert.equal(applyWorldChange({ kind: 'tree_felled', key: 'мусор' }, ctx), false);
    assert.equal(applyWorldChange({ kind: 'tree_felled' }, ctx), false);
});

test('поляна: центр и радиус обязательны, идемпотентность на стороне чанков', () => {
    const w = fakeWorld();
    const ctx = { chunks: w.chunks, buildings: w.buildings, playerId: 5 };
    assert.equal(applyWorldChange({ kind: 'clearing', key: 'spawn:1', data: { x: 10, z: -4, r: 12 } }, ctx), true);
    assert.deepEqual(w.calls.pop(), ['clearing', 10, -4, 12]);
    assert.equal(applyWorldChange({ kind: 'clearing', key: 'x', data: { x: 10, z: -4, r: 0 } }, ctx), false);
    assert.equal(applyWorldChange({ kind: 'clearing', key: 'x', data: { x: 'a', z: 1, r: 12 } }, ctx), false);
});

test('постройка: owner и mine считаются по моему id, поля нормализуются', () => {
    const data = { id: 7, type: 'house', x: 100.5, z: -20.2, owner: 42, rot: 90, level: 2, state: 'ready', progress: 10, needed: 10, beds: 2 };
    const b = normalizeWorldBuilding(data, 42);
    assert.equal(b.id, 7);
    assert.equal(b.mine, true);
    assert.equal(b.owner, 42);
    assert.equal(b.level, 2);
    assert.equal(b.beds, 2);
    assert.equal(normalizeWorldBuilding(data, 7).mine, false);
    assert.equal(normalizeWorldBuilding({ id: 0, type: 'house', x: 1, z: 2 }), null);
    assert.equal(normalizeWorldBuilding({ id: 1, type: '', x: 1, z: 2 }), null);
    assert.equal(normalizeWorldBuilding({ id: 1, type: 'house', x: 'x', z: 2 }), null);
});

test('постройка: создание, готовность и снос применяются к списку построек', () => {
    const w = fakeWorld();
    const ctx = { chunks: w.chunks, buildings: w.buildings, playerId: 42 };
    const base = { id: 9, type: 'warehouse', x: 3, z: 4, owner: 42, level: 1, state: 'blueprint', progress: 0, needed: 20 };
    assert.equal(applyWorldChange({ kind: 'building', key: 'b:9', data: base }, ctx), true);
    assert.deepEqual(w.calls.pop()[0], 'upsert');
    assert.equal(w.buildingsMap.get(9).mine, true);
    assert.equal(applyWorldChange({ kind: 'building_ready', key: 'b:9:1', data: { ...base, state: 'ready', progress: 20 } }, ctx), true);
    assert.equal(w.buildingsMap.get(9).state, 'ready');
    assert.equal(applyWorldChange({ kind: 'building_removed', key: 'b:9', data: { id: 9 } }, ctx), true);
    assert.deepEqual(w.calls.pop(), ['remove', 9]);
    assert.equal(w.buildingsMap.has(9), false);
    assert.equal(applyWorldChange({ kind: 'building_removed', key: 'b:9', data: {} }, ctx), false);
});

test('пачка: чужие виды пропускаются, повтор записи безопасен', () => {
    const w = fakeWorld();
    const ctx = { chunks: w.chunks, buildings: w.buildings, playerId: 1 };
    const list = [
        { kind: 'tree_felled', key: '1:2:3', data: {} },
        { kind: 'spawn_cell', key: 'x', data: {} },
        { kind: 'pond', key: 'x', data: {} },
        { kind: 'stump_uprooted', key: '1:2:3', data: {} },
    ];
    assert.equal(applyWorldChanges(list, ctx), 2);
    assert.equal(applyWorldChanges(list, ctx), 2); // повтор без ошибок: чанки идемпотентны
    assert.deepEqual(w.calls.map((c) => c[0]), ['fell', 'uproot', 'fell', 'uproot']);
    assert.equal(applyWorldChanges(null, ctx), 0);
});

test('дедуп по id (РТ-07): общий набор для sync и РТ, ошибка не помечается, кольцо ограничено', () => {
    const w = fakeWorld();
    const seen = createChangeSeen(2);
    const ctx = { chunks: w.chunks, buildings: w.buildings, playerId: 1, seen };
    const a = { id: 7, kind: 'tree_felled', key: '1:2:3', data: {} };
    assert.equal(applyWorldChanges([a], ctx), 1);
    assert.equal(applyWorldChanges([a], ctx), 0, 'та же запись из sync после РТ не применяется');
    assert.equal(seen.size, 1);

    // Битый вид не помечается: если придёт исправленный, он применится.
    const bad = { id: 8, kind: 'building', key: 'b:8', data: {} };
    assert.equal(applyWorldChanges([bad], ctx), 0);
    assert.equal(seen.has(8), false);

    assert.equal(applyWorldChanges([{ id: 9, kind: 'tree_felled', key: '1:2:4' }, { id: 10, kind: 'tree_felled', key: '1:2:5' }], ctx), 2);
    assert.equal(seen.size, 2);
    assert.equal(seen.has(7), false, 'старый id вытеснен кольцом');
    assert.equal(applyWorldChanges([a], ctx), 1);

    // Без id (старые тестовые записи) дедупа нет: применяется всегда.
    assert.equal(applyWorldChanges([{ kind: 'tree_felled', key: '1:2:6' }], ctx), 1);
    assert.equal(applyWorldChanges([{ kind: 'tree_felled', key: '1:2:6' }], ctx), 1);
});
