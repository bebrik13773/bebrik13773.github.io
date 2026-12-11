// Перенос состояния сервера в интерфейс (ДЛ-10). Чистая логика: объекты hud, inventory, world передаются снаружи.
// Вес одной штуки для панели рюкзака (бревно среднее: сервер считает по размеру дерева, итог веса берёт с сервера).
import { itemKg } from '../shared/formulas.js';
export const ITEM_KG = Object.freeze({ log: 7, plank: 3, ore: 8, ingot: 5, stone: 10, boulder: 10, fish_small: 1, fish_big: 1, fish: 1, seed: 0.1 });
const EDIBLE = new Set(['fish', 'fish_small', 'fish_big']);

/** { key: qty } → список для панели рюкзака. */
export function packToItems(pack) {
    return Object.keys(pack || {}).map((key) => ({ key, qty: pack[key], kg: itemKg(key), edible: EDIBLE.has(key) }));
}

/** Применяет легкое состояние (энергия, монеты, вес, рюкзак, уровень) к HUD и панели рюкзака. */
export function applyLightState(state, { hud, inventory, crate, build }) {
    if (!state) return;
    if (hud) {
        hud.set({
            energy: Number(state.energy), energyMax: Number(state.energy_max) || 100, sleeping: Boolean(state.sleeping),
            coins: Number(state.coins) || 0,
            packKg: Number(state.weight) || 0, packCap: Number(state.capacity) || 40,
        });
    }
    if (inventory) {
        inventory.setCapacity(Number(state.capacity) || 40);
        inventory.setItems(packToItems(state.pack));
    }
    // Ящик-тайник и остаток суточного лимита скупщика (ДЛ-14)
    if (crate && typeof crate.onState === 'function') crate.onState(state);
    // Уровень игрока для доступности построек (ДЛ-16)
    if (build && typeof build.onState === 'function') build.onState(state);
}

/** Начальные данные для сцены из полного состояния: позиция, поляна, пруд. */
export function startFromState(full) {
    if (!full || !full.pos) return null;
    return {
        x: Number(full.pos.x), z: Number(full.pos.z),
        clearings: Array.isArray(full.clearings) ? full.clearings.map((c) => ({ x: Number(c.x), z: Number(c.z), r: Number(c.r) })) : [],
        spawn: full.spawn && Number.isFinite(Number(full.spawn.x)) ? { x: Number(full.spawn.x), z: Number(full.spawn.z) } : null,
        catalog: Array.isArray(full.catalog) ? full.catalog : null,
        buildUpgrades: full.build_upgrades && typeof full.build_upgrades === 'object' ? full.build_upgrades : null,
        buildRules: full.build_rules && typeof full.build_rules === 'object' ? full.build_rules : null,
        buildings: Array.isArray(full.buildings) ? full.buildings : [],
        level: full.state && Number.isFinite(Number(full.state.level)) ? Number(full.state.level) : 1,
        pond: full.pond || null,
        village: normalizeVillage(full.village),
        felled: Array.isArray(full.felled) ? full.felled.map(String) : [],
        uprooted: Array.isArray(full.uprooted) ? full.uprooted.map(String) : [],
        changesCursor: Math.max(0, Math.trunc(Number(full.changes_cursor) || 0)),
        drops: Array.isArray(full.drops) ? full.drops : [],
        saplings: Array.isArray(full.saplings) ? full.saplings : [],
        rt: normalizeRt(full.rt),
    };
}

/** Блок realtime из state/sync: { token, exp, url, proto } или null. */
export function normalizeRt(rt) {
    if (!rt || typeof rt !== 'object') return null;
    const token = typeof rt.token === 'string' ? rt.token : '';
    const url = typeof rt.url === 'string' ? rt.url : '';
    if (!token || !url) return null;
    return {
        token,
        url,
        exp: Math.max(0, Math.trunc(Number(rt.exp)) || 0),
        proto: Math.max(0, Math.trunc(Number(rt.proto)) || 0),
    };
}

/** Места ящика и подводы из ответа сервера: { name, x, z, crate: {x,z}, buyer: {x,z,prices,cap} } или null. */
export function normalizeVillage(v) {
    if (!v || typeof v !== 'object') return null;
    const spot = (p) => (p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.z)) ? { x: Number(p.x), z: Number(p.z) } : null);
    const crate = spot(v.crate);
    const buyerSpot = spot(v.buyer);
    const buyer = buyerSpot ? { ...buyerSpot, prices: { ...((v.buyer && v.buyer.prices) || {}) }, cap: Number(v.buyer && v.buyer.cap) || 0 } : null;
    if (!crate && !buyer) return null;
    return { name: String(v.name || ''), crate, buyer };
}
