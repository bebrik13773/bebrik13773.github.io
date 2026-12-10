import * as THREE from '../three.js';
import { createBeaver } from './beaver.js';
import { createNameLabel, createEmoteLabel } from '../world/labels.js';

// Чужие бобры (ДЛ-20): кадр presence.advance() → группа с моделью, подписью и эмоцией.
// Дальние бобры упрощаются (ДЛ-07), подпись и контур прячутся; плавность прихода/ухода даёт presence.
const EMOJI = Object.freeze({ wave: '👋', axe: '🪓', heart: '❤️', fire: '🔥', shake: '🙅', laugh: '😄' });
const HIGH_DETAIL_M = 35;
const OUTLINE_M = 70;
const LABEL_M = 100;

export function createOthers({
    scene,
    groundY = () => 0,
    makeBeaver = createBeaver,
    makeLabel = createNameLabel,
    makeEmote = createEmoteLabel,
    getHero = () => ({ x: 0, z: 0 }),
    highDetailM = HIGH_DETAIL_M,
    outlineM = OUTLINE_M,
    labelM = LABEL_M,
} = {}) {
    const items = new Map(); // id → { group, beaver, label, emote, emoteAge, name, level, lastFrame }

    function disposeLabel(label) {
        if (!label) return;
        if (label.sprite && label.sprite.parent) label.sprite.parent.remove(label.sprite);
        if (label.dispose) label.dispose();
    }

    function disposeEmote(it) {
        if (it.emote) {
            if (it.emote.sprite && it.emote.sprite.parent) it.emote.sprite.parent.remove(it.emote.sprite);
            if (it.emote.dispose) it.emote.dispose();
        }
        it.emote = null;
        it.emoteName = '';
    }

    function build(it) {
        it.beaver = makeBeaver({ detail: 'low', outline: false });
        it.group = new THREE.Group();
        it.group.name = `other-beaver-${it.id}`;
        it.group.add(it.beaver.group);
        it.label = makeLabel(it.name, it.level);
        if (it.label && it.label.sprite) {
            it.label.sprite.position.set(0, 2.5, 0);
            it.group.add(it.label.sprite);
        }
        scene.add(it.group);
    }

    function refreshLabel(it) {
        // Имя и уровень меняются редко: пересоздаём подпись только при реальной разнице.
        if (!it.label) return;
        if (it.label.name === it.name && it.label.level === it.level) return;
        disposeLabel(it.label);
        it.label = makeLabel(it.name, it.level);
        it.label.name = it.name;
        it.label.level = it.level;
        if (it.label && it.label.sprite) {
            it.label.sprite.position.set(0, 2.5, 0);
            it.group.add(it.label.sprite);
        }
    }

    function updateOne(it, p, dt) {
        const hero = getHero();
        const dist = Math.hypot(p.x - hero.x, p.z - hero.z);
        it.group.position.set(p.x, groundY(p.x, p.z), p.z);
        it.group.rotation.y = p.ry;
        it.group.visible = p.alpha > 0.02;
        it.group.scale.setScalar(0.72 + 0.28 * Math.max(0, Math.min(1, p.alpha)));

        // Дальний бобёр — простая модель без контура: на телефоне это заметная экономия.
        const wantDetail = dist <= highDetailM ? 'high' : 'low';
        if (it.beaver.detail !== wantDetail) it.beaver.setDetail(wantDetail);
        if (typeof it.beaver.setOutlineVisible === 'function') it.beaver.setOutlineVisible(p.alpha > 0.3 && dist <= outlineM);
        if (typeof it.beaver.setState === 'function') it.beaver.setState(p.anim);
        if (typeof it.beaver.setSpeed === 'function') it.beaver.setSpeed(p.speed || (p.anim === 'walk' ? 1.4 : p.anim === 'run' ? 4.2 : 0));
        if (typeof it.beaver.update === 'function' && it.group.visible) it.beaver.update(dt);

        if (it.label) {
            if (it.label.setOpacity) it.label.setOpacity(p.alpha);
            if (it.label.sprite) it.label.sprite.visible = p.alpha > 0.02 && dist <= labelM;
        }

        // Эмоция: сервер присылает её один раз; presence гасит по времени, здесь только показ.
        if (p.emote && EMOJI[p.emote]) {
            if (!it.emote || it.emoteName !== p.emote) {
                disposeEmote(it);
                it.emote = makeEmote(EMOJI[p.emote]);
                it.emoteName = p.emote;
                it.emoteAge = 0;
                if (it.emote && it.emote.sprite) {
                    it.emote.sprite.position.set(0, 3.35, 0);
                    it.group.add(it.emote.sprite);
                }
            }
            it.emoteAge = (it.emoteAge || 0) + dt;
            if (it.emote) {
                if (it.emote.setOpacity) it.emote.setOpacity(p.alpha);
                if (it.emote.sprite) it.emote.sprite.position.y = 3.35 + Math.min(0.18, it.emoteAge * 0.2);
            }
        } else {
            disposeEmote(it);
        }
    }

    return {
        /** Обновить всех чужих по кадру presence.advance(); dt — секунды кадра. */
        update(frame, dt) {
            const list = frame && Array.isArray(frame.players) ? frame.players : [];
            const alive = new Set();
            for (const p of list) {
                alive.add(p.id);
                let it = items.get(p.id);
                if (!it) {
                    it = { id: p.id, name: String(p.name || ''), level: p.level || 1, emote: null, emoteAge: 0, beaver: null, group: null, label: null };
                    items.set(p.id, it);
                    build(it);
                    if (it.label) {
                        it.label.name = it.name;
                        it.label.level = it.level;
                    }
                }
                if (it.name !== p.name || it.level !== p.level) {
                    it.name = String(p.name || '');
                    it.level = p.level || 1;
                    refreshLabel(it);
                }
                updateOne(it, p, dt);
                it.lastFrame = p;
            }
            for (const [id, it] of items) {
                if (alive.has(id)) continue;
                disposeEmote(it);
                disposeLabel(it.label);
                if (it.beaver && it.beaver.dispose) it.beaver.dispose();
                if (it.group) scene.remove(it.group);
                items.delete(id);
            }
        },
        get size() { return items.size; },
        list() {
            return Array.from(items.values(), (it) => ({
                id: it.id, name: it.name, level: it.level,
                x: it.group ? it.group.position.x : 0, z: it.group ? it.group.position.z : 0,
                detail: it.beaver ? it.beaver.detail : null,
                state: it.beaver ? it.beaver.state : null,
                emote: it.emoteName || '',
            }));
        },
        info() {
            const list = this.list();
            return { count: list.length, high: list.filter((it) => it.detail === 'high').length, list };
        },
        dispose() {
            for (const it of items.values()) {
                disposeEmote(it);
                disposeLabel(it.label);
                if (it.beaver && it.beaver.dispose) it.beaver.dispose();
                if (it.group) scene.remove(it.group);
            }
            items.clear();
        },
    };
}
