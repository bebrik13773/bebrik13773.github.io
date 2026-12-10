import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../src/three.js';
import { createOthers } from '../src/entities/others.js';

function fakeBeaver() {
    return {
        group: new THREE.Group(),
        detail: 'low',
        state: 'idle',
        speed: 0,
        disposed: false,
        outline: false,
        setDetail(v) { this.detail = v; },
        setOutlineVisible(v) { this.outline = v; },
        setState(v) { this.state = v; },
        setSpeed(v) { this.speed = v; },
        update() { this.updated = true; },
        dispose() { this.disposed = true; },
    };
}

function fakeLabel(name, level) {
    return {
        sprite: new THREE.Sprite(new THREE.SpriteMaterial()),
        name,
        level,
        disposed: false,
        setOpacity(v) { this.opacity = v; },
        dispose() { this.disposed = true; this.sprite.material.dispose(); },
    };
}

function fakeScene() {
    return {
        objects: [],
        add(o) { this.objects.push(o); },
        remove(o) { const i = this.objects.indexOf(o); if (i >= 0) this.objects.splice(i, 1); },
    };
}

const frame = (players) => ({ players, villages: [] });
const player = (extra = {}) => ({
    id: 7, name: 'Сосед', level: 3, x: 12, z: 4, ry: 1, anim: 'walk', emote: 'wave', alpha: 1, speed: 1.5, ageMs: 0, ...extra,
});

test('others: чужой бобёр создаётся, идёт и получает подпись', () => {
    const scene = fakeScene();
    let beaver = null;
    const layer = createOthers({
        scene,
        groundY: (x, z) => (x + z) / 10,
        makeBeaver: () => { beaver = fakeBeaver(); return beaver; },
        makeLabel: fakeLabel,
        getHero: () => ({ x: 0, z: 0 }),
    });
    layer.update(frame([player()]), 0.1);
    assert.equal(layer.size, 1);
    assert.equal(scene.objects.length, 1);
    const info = layer.info();
    assert.equal(info.count, 1);
    assert.equal(info.high, 1);
    assert.equal(info.list[0].state, 'walk');
    assert.equal(info.list[0].emote, 'wave');
    const it = scene.objects[0];
    assert.equal(it.position.x, 12);
    assert.equal(it.position.y, 1.6);
    assert.equal(it.position.z, 4);
    assert.equal(it.rotation.y, 1);
    assert.equal(it.visible, true);
    assert.equal(beaver.speed, 1.5);
    assert.equal(beaver.detail, 'high');
    assert.equal(beaver.outline, true);
});

test('others: дальний бобёр упрощается, тает и убирается без утечек', () => {
    const scene = fakeScene();
    let beaver = null;
    const layer = createOthers({
        scene,
        makeBeaver: () => { beaver = fakeBeaver(); return beaver; },
        makeLabel: fakeLabel,
        getHero: () => ({ x: 0, z: 0 }),
    });
    layer.update(frame([player()]), 0.1);
    layer.update(frame([player({ x: 120, z: 0, alpha: 0.4, emote: '' })]), 0.1);
    assert.equal(beaver.detail, 'low');
    assert.equal(beaver.outline, false);
    assert.equal(layer.list()[0].emote, '');
    assert.ok(scene.objects[0].scale.x < 1);
    layer.update(frame([]), 0.1);
    assert.equal(layer.size, 0);
    assert.equal(scene.objects.length, 0);
    assert.equal(beaver.disposed, true);
});

test('others: без подписи (нет canvas) ничего не падает', () => {
    const scene = fakeScene();
    const layer = createOthers({ scene, makeBeaver: fakeBeaver, makeLabel: () => null });
    layer.update(frame([player({ emote: 'heart' })]), 0.1);
    assert.equal(layer.size, 1);
    layer.update(frame([]), 0.1);
    assert.equal(layer.size, 0);
});
