import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../src/three.js';
import { createOtherVillages } from '../src/world/other-villages.js';

function fakeScene() {
    return {
        objects: [],
        add(o) { this.objects.push(o); },
        remove(o) { const i = this.objects.indexOf(o); if (i >= 0) this.objects.splice(i, 1); },
    };
}

const label = (name, level) => {
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial());
    return { sprite, name, level, dispose() { sprite.material.dispose(); } };
};

const village = (id, x, z, n = 2) => ({
    id, name: `Деревня ${id}`, level: 3, x, z,
    buildings: Array.from({ length: n }, (_, i) => ({ type: i % 2 ? 'house' : 'warehouse', dx: i * 2, dz: -i, rot: 90 * (i % 4), level: 1 + (i % 3) })),
});

test('villages: силуэт из InstancedMesh, подписи и повторный set без перестройки', () => {
    const scene = fakeScene();
    const layer = createOtherVillages({ scene, groundY: () => 0, makeLabel: label });
    const list = [village(1, 100, 200, 2), village(2, -50, 40, 1)];
    assert.equal(layer.set(list), true);
    assert.equal(layer.size, 2);
    assert.equal(layer.huts, 3);
    assert.deepEqual(layer.info().ids, [1, 2]);
    // body + roof + две подписи
    assert.equal(scene.objects.length, 4);
    assert.equal(scene.objects.filter((o) => o.isInstancedMesh).length, 2);
    assert.equal(layer.set(list), false); // тот же массив: кадр не менялся
    assert.equal(layer.set([village(1, 100, 200, 2), village(2, -50, 40, 1)]), false); // те же данные
});

test('villages: смена списка пересобирает сцену, clear убирает всё', () => {
    const scene = fakeScene();
    const layer = createOtherVillages({ scene, groundY: () => 0, makeLabel: label });
    layer.set([village(1, 0, 0, 1)]);
    layer.set([village(1, 0, 0, 3)]);
    assert.equal(layer.huts, 3);
    assert.equal(scene.objects.length, 3); // тело, крыша, подпись
    layer.clear();
    assert.equal(layer.size, 0);
    assert.equal(scene.objects.length, 0);
});

test('villages: без подписей (Node) работает, refresh не падает', () => {
    const scene = fakeScene();
    const layer = createOtherVillages({ scene, makeLabel: () => null });
    layer.set([village(7, 10, 20, 2)]);
    assert.equal(layer.huts, 2);
    assert.equal(scene.objects.length, 2); // только инстансы
    assert.doesNotThrow(() => layer.refresh());
    layer.dispose();
    assert.equal(scene.objects.length, 0);
});
