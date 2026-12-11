// Применение изменений общего мира (ДЛ-21) к сцене: пни, поляны, чужие постройки. Без браузера, проверяется в node.
// Все действия идемпотентны: сервер может прислать одну запись дважды (живой поток и снимок), повтор безопасен.
import { parseTreeId } from '../shared/worldgen.js';

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : NaN);

/** Постройка из журнала в формат buildings.upsert; mine считается по owner и моему id. */
export function normalizeWorldBuilding(data, playerId = 0) {
    if (!data || typeof data !== 'object') return null;
    const id = num(data.id);
    const type = String(data.type || '');
    const x = num(data.x);
    const z = num(data.z);
    if (!(id > 0) || !type || !Number.isFinite(x) || !Number.isFinite(z)) return null;
    const owner = Number.isFinite(num(data.owner)) ? num(data.owner) : 0;
    const me = Number(playerId) || 0;
    const level = num(data.level);
    return {
        ...data,
        id,
        type,
        x,
        z,
        rot: Number.isFinite(num(data.rot)) ? num(data.rot) : 0,
        level: Number.isFinite(level) ? Math.max(1, Math.trunc(level)) : 1,
        state: String(data.state || 'ready'),
        progress: Number.isFinite(num(data.progress)) ? num(data.progress) : 0,
        needed: Number.isFinite(num(data.needed)) ? num(data.needed) : 0,
        owner,
        mine: owner > 0 && owner === me,
    };
}

/** Идентификатор записи журнала (0 — нет или мусор: такие не дедупим). */
const changeId = (change) => {
    const id = Number(change && change.id);
    return Number.isSafeInteger(id) && id > 0 ? id : 0;
};

/**
 * Набор уже применённых id (РТ-07): один общий для sync и realtime, чтобы запись, пришедшая
 * по быстрому каналу, не применилась второй раз из потока. Кольцо на 4096 id, память не растёт.
 */
export function createChangeSeen(limit = 4096) {
    const max = Math.max(1, Math.trunc(Number(limit)) || 4096);
    const seen = new Set();
    const ring = [];
    return {
        has(id) {
            return seen.has(Number(id));
        },
        add(id) {
            const n = Number(id);
            if (!Number.isSafeInteger(n) || n <= 0 || seen.has(n)) return false;
            seen.add(n);
            ring.push(n);
            if (ring.length > max) seen.delete(ring.shift());
            return true;
        },
        get size() {
            return seen.size;
        },
    };
}

/**
 * Одна запись журнала. ctx: { chunks, buildings, playerId, seen }.
 * Возвращает true, если изменение применилось (или уже было применено).
 */
export function applyWorldChange(change, { chunks, buildings, playerId = 0 } = {}) {
    if (!change || typeof change !== 'object') return false;
    const kind = String(change.kind || '');
    const key = String(change.key || '');
    const data = change.data && typeof change.data === 'object' ? change.data : {};
    switch (kind) {
        case 'tree_felled':
            if (!chunks || !parseTreeId(key)) return false;
            chunks.fell(key); // незагруженный чанк запомнит id и поставит пень при сборке
            return true;
        case 'stump_uprooted':
            if (!chunks) return false;
            chunks.uproot(key);
            return true;
        case 'clearing': {
            const x = num(data.x);
            const z = num(data.z);
            const r = num(data.r);
            if (!chunks || !Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(r) || r <= 0) return false;
            chunks.addClearing(x, z, r);
            return true;
        }
        case 'building':
        case 'building_ready': {
            const b = normalizeWorldBuilding(data, playerId);
            if (!b || !buildings) return false;
            buildings.upsert(b);
            return true;
        }
        case 'building_removed': {
            const id = num(data.id);
            if (!buildings || !(id > 0)) return false;
            buildings.remove(id);
            return true;
        }
        default:
            return false;
    }
}

/** Пачка записей (живой поток + снимок). Возвращает число применённых. */
export function applyWorldChanges(list, ctx = {}) {
    const seen = ctx && ctx.seen;
    let n = 0;
    for (const c of Array.isArray(list) ? list : []) {
        const id = changeId(c);
        if (seen && id && seen.has(id)) continue;
        if (applyWorldChange(c, ctx)) {
            n += 1;
            if (seen && id) seen.add(id);
        }
    }
    return n;
}
