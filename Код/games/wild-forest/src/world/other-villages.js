import * as THREE from '../three.js';
import { createNameLabel } from './labels.js';

// Чужие деревни на горизонте (ДЛ-20): упрощённый силуэт из домиков-примитивов.
// Все постройки всех деревень — две InstancedMesh (стены и крыши), поэтому дальние деревни дешёвы.
const BODY_W = 2.7;
const BODY_H = 2.0;
const BODY_D = 2.3;
const ROOF_H = 1.25;
const ROOF_R = 1.85;

const ROOF_COLORS = Object.freeze({
    house: 0xb8442f,
    warehouse: 0x7a4a2a,
    market: 0xd9c58f,
    workshop: 0x5c4a3a,
    garden: 0x4f9d3a,
    default: 0x7a4a2a,
});

const sig = (list) => JSON.stringify((list || []).map((v) => [v.id, v.name, v.level, v.x, v.z, (v.buildings || []).map((b) => [b.type, b.dx, b.dz, b.rot, b.level])]));
const clampLevel = (n) => Math.max(1, Math.min(3, Math.trunc(Number(n)) || 1));

export function createOtherVillages({ scene, groundY = () => 0, makeLabel = createNameLabel } = {}) {
    let current = [];
    let lastSig = '';
    let lastList = null;
    let bodyMesh = null;
    let roofMesh = null;
    let labels = [];
    const bodyMat = new THREE.MeshLambertMaterial({ color: 0xb08a5a });
    const roofMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();

    function clear() {
        if (bodyMesh) { scene.remove(bodyMesh); bodyMesh.geometry.dispose(); if (bodyMesh.dispose) bodyMesh.dispose(); bodyMesh = null; }
        if (roofMesh) { scene.remove(roofMesh); roofMesh.geometry.dispose(); if (roofMesh.dispose) roofMesh.dispose(); roofMesh = null; }
        for (const label of labels) {
            if (label.sprite) scene.remove(label.sprite);
            if (label.dispose) label.dispose();
        }
        labels = [];
        current = [];
    }

    function place(mesh, i, x, y, z, rotY, sx, sy, sz, tint) {
        dummy.position.set(x, y, z);
        dummy.rotation.set(0, rotY, 0);
        dummy.scale.set(sx, sy, sz);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        if (tint !== undefined) mesh.setColorAt(i, color.setHex(tint));
    }

    function build(list) {
        clear();
        current = list.slice();
        let total = 0;
        for (const v of list) total += (v.buildings || []).length;
        if (total > 0) {
            bodyMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), bodyMat, total);
            roofMesh = new THREE.InstancedMesh(new THREE.ConeGeometry(1, 1, 4).rotateY(Math.PI / 4), roofMat, total);
            bodyMesh.name = 'other-village-huts';
            roofMesh.name = 'other-village-roofs';
            bodyMesh.frustumCulled = false;
            roofMesh.frustumCulled = false;
            let i = 0;
            for (const v of list) {
                for (const b of (v.buildings || [])) {
                    const level = clampLevel(b.level);
                    const gy = groundY(v.x + b.dx, v.z + b.dz);
                    const rot = -((Number(b.rot) || 0) * Math.PI) / 180;
                    const h = BODY_H + (level - 1) * 0.35;
                    place(bodyMesh, i, v.x + b.dx, gy + h / 2 + 0.05, v.z + b.dz, rot, BODY_W, h, BODY_D);
                    place(roofMesh, i, v.x + b.dx, gy + h + ROOF_H / 2, v.z + b.dz, rot, ROOF_R, ROOF_H + (level - 1) * 0.15, ROOF_R, ROOF_COLORS[b.type] || ROOF_COLORS.default);
                    i += 1;
                }
            }
            bodyMesh.instanceMatrix.needsUpdate = true;
            roofMesh.instanceMatrix.needsUpdate = true;
            if (roofMesh.instanceColor) roofMesh.instanceColor.needsUpdate = true;
            scene.add(bodyMesh);
            scene.add(roofMesh);
        }
        for (const v of list) {
            const label = makeLabel(v.name, v.level, { sub: `деревня · уровень ${v.level}`, worldWidth: 4.8, width: 360 });
            if (!label) continue;
            if (label.sprite) {
                label.sprite.position.set(v.x, groundY(v.x, v.z) + 5.4, v.z);
                scene.add(label.sprite);
            }
            labels.push(label);
        }
    }

    return {
        /** list — деревни из presence (уже с постройками в смещениях от центра). */
        set(list) {
            if (list === lastList) return false;
            lastList = list;
            const next = (Array.isArray(list) ? list : []).filter((v) => v && Number.isFinite(Number(v.x)) && Number.isFinite(Number(v.z)));
            const nextSig = sig(next);
            if (nextSig === lastSig) return false;
            lastSig = nextSig;
            build(next);
            return true;
        },
        /** После смены качества рельефа высоты домов надо пересчитать. */
        refresh() {
            if (!current.length) return;
            const keep = current;
            lastSig = '';
            build(keep);
        },
        clear() { lastSig = ''; clear(); },
        get size() { return current.length; },
        get huts() { return current.reduce((n, v) => n + (v.buildings || []).length, 0); },
        info() {
            const huts = current.reduce((n, v) => n + (v.buildings || []).length, 0);
            return { villages: current.length, huts, labels: labels.length, ids: current.map((v) => v.id) };
        },
        update() {},
        dispose() { clear(); bodyMat.dispose(); roofMat.dispose(); },
    };
}
