// Присутствие игроков (ДЛ-20): разбор блока near, история позиций и показ чужого бобра с задержкой.
// Чистая логика без Three.js и DOM: её проверяют Node-тесты, а браузер получает готовые кадры.
import { ANIM, EMO } from './rt-proto.js';

/** Показываем чужое состояние на server_ts − 8 с: так резкие рывки сети не видны. */
export const PRESENCE_DELAY_MS = 8000;
/** Сколько ждём без новых пакетов, прежде чем убрать бобра (2–3 обычных sync). */
export const PRESENCE_LOST_MS = 20000;
export const PRESENCE_FADE_IN_MS = 600;
export const PRESENCE_FADE_OUT_MS = 1500;
/** Эмодзи живёт в мире не дольше этого времени после своей записи. */
export const PRESENCE_EMOTE_MS = 6000;
/** Экстраполяция при пропуске пакета: не дальше 3 с, иначе бобёр «улетает». */
export const PRESENCE_EXTRAPOLATE_MS = 3000;
/** История позиций на игрока, мс. */
export const PRESENCE_HISTORY_MS = 30000;
const MAX_SAMPLES = 8;

const ANIMS = new Set(ANIM);
const EMOTES = new Set(EMO);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const angleLerp = (a, b, t) => {
    let d = (b - a) % (Math.PI * 2);
    if (d > Math.PI) d -= Math.PI * 2;
    if (d < -Math.PI) d += Math.PI * 2;
    return a + d * t;
};

function animName(v) {
    return typeof v === 'string' && ANIMS.has(v) ? v : 'idle';
}

function emoteName(v) {
    return typeof v === 'string' && EMOTES.has(v) ? v : '';
}

function playerRow(row) {
    if (!Array.isArray(row) || row.length < 9) return null;
    const id = Number(row[0]);
    const x = num(Number(row[3]));
    const z = num(Number(row[4]));
    const ry = num(Number(row[5]));
    const age = num(Number(row[8]));
    if (!Number.isInteger(id) || id <= 0 || x === null || z === null || ry === null || age === null) return null;
    return {
        id,
        name: String(row[1] || '').slice(0, 48),
        level: Math.max(1, Math.trunc(Number(row[2])) || 1),
        x, z, ry,
        anim: animName(row[6]),
        emote: emoteName(row[7]),
        ageMs: Math.max(0, age * 1000),
    };
}

function buildingRow(row) {
    if (!Array.isArray(row) || row.length < 5) return null;
    const dx = num(Number(row[1]));
    const dz = num(Number(row[2]));
    if (dx === null || dz === null) return null;
    return {
        type: String(row[0] || 'house').slice(0, 24),
        dx, dz,
        rot: Math.trunc(Number(row[3])) || 0,
        level: Math.max(1, Math.trunc(Number(row[4])) || 1),
    };
}

function villageRow(row) {
    if (!Array.isArray(row) || row.length < 6) return null;
    const id = Number(row[0]);
    const x = num(Number(row[3]));
    const z = num(Number(row[4]));
    if (!Number.isInteger(id) || id <= 0 || x === null || z === null) return null;
    const buildings = Array.isArray(row[5]) ? row[5].map(buildingRow).filter(Boolean).slice(0, 16) : [];
    return {
        id,
        name: String(row[1] || '').slice(0, 48),
        level: Math.max(1, Math.trunc(Number(row[2])) || 1),
        x, z,
        buildings,
    };
}

/** Блок near с сервера → проверенные объекты. Неизвестное и битое молча пропускается. */
export function decodeNear(payload) {
    const out = { ts: 0, players: [], villages: [] };
    if (!payload || typeof payload !== 'object') return out;
    out.ts = Math.max(0, Math.trunc(Number(payload.ts)) || 0);
    if (Array.isArray(payload.players)) {
        for (const row of payload.players) {
            const p = playerRow(row);
            if (p) out.players.push(p);
        }
    }
    if (Array.isArray(payload.villages)) {
        for (const row of payload.villages) {
            const v = villageRow(row);
            if (v) out.villages.push(v);
        }
    }
    return out;
}

/** Расстояние между точками мира в метрах. */
export function distanceM(a, b) {
    if (!a || !b) return Infinity;
    return Math.hypot(Number(a.x) - Number(b.x), Number(a.z) - Number(b.z));
}

function insertSample(samples, sample, receivedAt, historyMs) {
    // Один и тот же пакет может прийти дважды: точку с тем же временем заменяем.
    let at = samples.length;
    while (at > 0 && samples[at - 1].t > sample.t) at -= 1;
    if (at > 0 && Math.abs(samples[at - 1].t - sample.t) < 20) samples[at - 1] = sample;
    else samples.splice(at, 0, sample);
    while (samples.length > MAX_SAMPLES) samples.shift();
    const oldest = receivedAt - Math.max(5000, historyMs);
    while (samples.length > 1 && samples[0].t < oldest) samples.shift();
}

function sampleAt(samples, renderT, extrapolateMs) {
    if (!samples.length) return null;
    if (samples.length === 1 || renderT <= samples[0].t) {
        const s = samples[0];
        return { x: s.x, z: s.z, ry: s.ry, anim: s.anim, emote: s.emote, speed: 0, t: s.t };
    }
    let i = 0;
    while (i + 1 < samples.length && samples[i + 1].t <= renderT) i += 1;
    const a = samples[i];
    const b = samples[i + 1];
    if (b) {
        const dt = Math.max(1, b.t - a.t);
        const k = clamp((renderT - a.t) / dt, 0, 1);
        return {
            x: a.x + (b.x - a.x) * k,
            z: a.z + (b.z - a.z) * k,
            ry: angleLerp(a.ry, b.ry, k),
            anim: b.anim,
            emote: b.emote,
            speed: Math.hypot(b.x - a.x, b.z - a.z) / (dt / 1000),
            t: renderT,
        };
    }
    // Последняя точка позади: двигаем по скорости последнего отрезка, но не дольше 3 с.
    const prev = samples[i - 1];
    const dt = Math.max(1, a.t - prev.t);
    const extra = clamp(renderT - a.t, 0, extrapolateMs) / 1000;
    const vx = (a.x - prev.x) / (dt / 1000);
    const vz = (a.z - prev.z) / (dt / 1000);
    return { x: a.x + vx * extra, z: a.z + vz * extra, ry: a.ry, anim: a.anim, emote: a.emote, speed: Math.hypot(vx, vz), t: a.t };
}

/**
 * Состояние присутствия: applyNear() принимает пакет, advance(now) отдаёт кадр для сцены.
 * options — для тестов: задержка, потеря, плавность и время жизни эмоции.
 */
export function createPresence({
    delayMs = PRESENCE_DELAY_MS,
    lostMs = PRESENCE_LOST_MS,
    fadeInMs = PRESENCE_FADE_IN_MS,
    fadeOutMs = PRESENCE_FADE_OUT_MS,
    emoteMs = PRESENCE_EMOTE_MS,
    extrapolateMs = PRESENCE_EXTRAPOLATE_MS,
    historyMs = PRESENCE_HISTORY_MS,
} = {}) {
    const players = new Map(); // id → { samples, firstSeenAt, lastSeenAt, name, level }
    let villages = [];
    let packets = 0;
    let lastPacketAt = 0;

    function applyNear(payload, receivedAt = Date.now()) {
        const near = decodeNear(payload);
        packets += 1;
        lastPacketAt = receivedAt;
        for (const p of near.players) {
            let entry = players.get(p.id);
            if (!entry) {
                entry = { samples: [], firstSeenAt: receivedAt, lastSeenAt: receivedAt, name: p.name, level: p.level };
                players.set(p.id, entry);
            }
            entry.lastSeenAt = receivedAt;
            entry.name = p.name || entry.name;
            entry.level = p.level;
            insertSample(entry.samples, {
                t: receivedAt - p.ageMs,
                x: p.x, z: p.z, ry: p.ry,
                anim: p.anim, emote: p.emote,
            }, receivedAt, historyMs);
        }
        villages = near.villages;
        return { players: near.players.length, villages: near.villages.length, ts: near.ts };
    }

    function advance(now = Date.now()) {
        const renderT = now - delayMs;
        const shown = [];
        for (const [id, entry] of players) {
            const ageMs = now - entry.lastSeenAt;
            if (ageMs >= lostMs) {
                players.delete(id);
                continue;
            }
            const fadeIn = fadeInMs > 0 ? clamp((now - entry.firstSeenAt) / fadeInMs, 0, 1) : 1;
            const fadeLeft = lostMs - ageMs;
            const fadeOut = fadeOutMs > 0 && fadeLeft < fadeOutMs ? clamp(fadeLeft / fadeOutMs, 0, 1) : 1;
            const alpha = Math.min(fadeIn, fadeOut);
            const pose = sampleAt(entry.samples, renderT, extrapolateMs);
            if (!pose) continue;
            const emote = pose.emote && renderT - pose.t <= emoteMs ? pose.emote : '';
            shown.push({
                id,
                name: entry.name,
                level: entry.level,
                x: pose.x, z: pose.z, ry: pose.ry,
                anim: pose.anim,
                emote,
                alpha,
                ageMs,
                speed: Math.min(8, Math.max(0, pose.speed || 0)),
            });
        }
        shown.sort((a, b) => a.id - b.id);
        return { renderT, players: shown, villages, counts: { known: players.size, visible: shown.length } };
    }

    return {
        applyNear,
        advance,
        reset() { players.clear(); villages = []; packets = 0; lastPacketAt = 0; },
        get villages() { return villages; },
        get packets() { return packets; },
        get lastPacketAt() { return lastPacketAt; },
        info(now = Date.now(), hero = null) {
            let nearest = null;
            let nearestId = 0;
            for (const [id, entry] of players) {
                const last = entry.samples[entry.samples.length - 1];
                if (!last) continue;
                const age = now - entry.lastSeenAt;
                if (age >= lostMs) continue;
                const d = hero ? distanceM(last, hero) : Math.hypot(last.x, last.z);
                if (nearest === null || d < nearest) { nearest = d; nearestId = id; }
            }
            return { known: players.size, villages: villages.length, packets, lastPacketAt, nearestId, nearest };
        },
    };
}

/**
 * Слить кадры двух каналов: игроки из primary (РТ, свежие) важнее, деревни берём из fallback (PHP):
 * их присылает только sync. Игроки без пары в primary добавляются из fallback, поэтому при обрыве РТ
 * чужие не пропадают, а продолжают идти медленным путём.
 */
export function mergeFrames(primary, fallback) {
    const a = primary && Array.isArray(primary.players) ? primary : null;
    const b = fallback && Array.isArray(fallback.players) ? fallback : null;
    if (!a) {
        return b || { renderT: 0, players: [], villages: [], counts: { known: 0, visible: 0, rt: 0, php: 0 } };
    }
    if (!b) return { ...a, counts: { ...(a.counts || {}), rt: a.players.length, php: 0 } };
    const seen = new Set(a.players.map((p) => p.id));
    const players = a.players.concat(b.players.filter((p) => !seen.has(p.id)));
    players.sort((x, y) => x.id - y.id);
    return {
        renderT: Math.max(Number(a.renderT) || 0, Number(b.renderT) || 0),
        players,
        villages: Array.isArray(b.villages) ? b.villages : [],
        counts: {
            known: players.length,
            visible: players.length,
            rt: a.players.length,
            php: b.players.length,
        },
    };
}

/**
 * Запомненные чужие деревни для карты: увиденные в near (ближе 500 м) остаются, пока их не вытеснят новые.
 * storage — localStorage или совместимый объект; в тестах можно передать заглушку.
 */
export function createVillageBook({ storage = null, key = 'wf.knownVillages', limit = 60 } = {}) {
    const max = Math.max(1, Math.trunc(limit) || 60);
    let items = [];

    function read() {
        if (!storage) return [];
        try {
            const raw = storage.getItem(key);
            if (!raw) return [];
            const data = JSON.parse(raw);
            if (!Array.isArray(data)) return [];
            return data.map(villageRowFromBook).filter(Boolean);
        } catch (e) { return []; }
    }

    function write() {
        if (!storage) return;
        try { storage.setItem(key, JSON.stringify(items)); } catch (e) { /* хранилище может быть выключено */ }
    }

    function villageRowFromBook(v) {
        if (!v || typeof v !== 'object') return null;
        const id = Number(v.id);
        const x = num(Number(v.x));
        const z = num(Number(v.z));
        if (!Number.isInteger(id) || id <= 0 || x === null || z === null) return null;
        return {
            id,
            name: String(v.name || '').slice(0, 48),
            level: Math.max(1, Math.trunc(Number(v.level)) || 1),
            x, z,
            seenAt: Math.max(0, Math.trunc(Number(v.seenAt)) || 0),
        };
    }

    items = read().sort((a, b) => b.seenAt - a.seenAt).slice(0, max);

    return {
        learn(list, at = Date.now()) {
            if (!Array.isArray(list)) return items;
            for (const v of list) {
                const row = villageRowFromBook({ ...v, seenAt: at });
                if (!row) continue;
                const old = items.find((it) => it.id === row.id);
                if (old) Object.assign(old, row);
                else items.push(row);
            }
            items.sort((a, b) => b.seenAt - a.seenAt);
            items = items.slice(0, max);
            write();
            return items;
        },
        list() { return items.slice(); },
        info() {
            let bytes = 0;
            try { bytes = JSON.stringify(items).length; } catch (e) { bytes = 0; }
            return { count: items.length, bytes };
        },
        clear() { items = []; write(); },
    };
}
