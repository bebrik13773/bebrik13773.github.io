// Клиент realtime-сервера (РТ-04): вход по токену, позиции 5 Гц, кадры соседей, эмодзи и квитанции.
// Сеть, часы и таймеры передаются снаружи, поэтому логика проверяется Node-тестами без браузера.
// Если сервер недоступен, клиент молча ждёт и переподключается; игра всё это время идёт через PHP sync.
import { ANIM, EMO, PROTO, RELAY, decodeCtl, encodeCtl } from '../shared/rt-proto.js';
import { decodeFrame, encodePos } from '../shared/rt-snapshot.js';

/** Паузы переподключения: 1 → 2 → 4 → … → 30 с, сверху случайный разброс. */
export const RT_BACKOFF_MS = Object.freeze([1000, 2000, 4000, 8000, 16000, 30000]);
/** Показ чужого бобра на now − 250 мс: сеть дрожит, а движение остаётся плавным. */
export const RT_RENDER_DELAY_MS = 250;
/** Нет кадров дольше этого — сосед плавно исчезает (PHP-канал успевает подхватить). */
export const RT_LOST_MS = 6000;
/** Экстраполяция при коротком пропуске кадра, не дальше 500 мс. */
export const RT_EXTRAPOLATE_MS = 500;
/** Своя позиция: движение 5 Гц, покой раз в 2 с, сон/диалог раз в 5 с. */
export const RT_POS_MOVE_MS = 200;
export const RT_POS_IDLE_MS = 2000;
export const RT_POS_REST_MS = 5000;
/** Ping для часов и удержания соединения. */
export const RT_PING_MS = 15000;
/** Скрытая вкладка: через минуту соединение закрывается, при возврате открывается сразу. */
export const RT_HIDDEN_MS = 60000;
/** Эмодзи на экране живёт столько же, сколько в PHP-канале. */
export const RT_EMOTE_MS = 6000;

const ANIM_INDEX = new Map(ANIM.map((name, i) => [name, i]));
const EMO_INDEX = new Map(EMO.map((name, i) => [name, i + 1]));

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const median = (arr) => {
    const a = arr.slice().sort((x, y) => x - y);
    return a.length ? a[Math.floor(a.length / 2)] : 0;
};

/** WebSocket отдаёт строку, ArrayBuffer, Uint8Array или Blob; Blob не ждём — binaryType ставим заранее. */
function bytesOf(data) {
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    return null;
}

function animName(index) {
    return ANIM[Number(index)] || 'idle';
}

/**
 * Клиент РТ. Публичный интерфейс:
 *   start() / stop() — держать или отпустить соединение;
 *   setConfig({ token, exp, url, proto }) — новый токен из state/sync, вход или продление на лету;
 *   setHidden(bool) — вкладка скрыта (через минуту закрываемся, при возврате входим сразу);
 *   update({ x, z, ry, anim, speed, rest }) — вызвать из игрового цикла, отправит позицию по расписанию;
 *   sendEmote(name|id) — жест в РТ; false означает «попробуй через sync»;
 *   addReceipt() не нужен: квитанции приходят в onReceipt.
 * onStatus: 'off' | 'connecting' | 'online' | 'outdated'.
 */
export function createRtClient({
    url = '',
    token = '',
    exp = 0,
    WebSocketImpl = typeof WebSocket !== 'undefined' ? WebSocket : null,
    now = () => Date.now(),
    setTimer = setTimeout,
    clearTimer = clearTimeout,
    random = Math.random,
    isHidden = () => false,
    onStatus = () => {},
    onAuth = () => {},
    onEnter = () => {},
    onLeave = () => {},
    onFrame = () => {},
    onEmote = () => {},
    onCorrect = () => {},
    onReceipt = () => {},
    onWorldChange = () => {},
    onChat = () => {},
    onTrade = () => {},
    onError = () => {},
    backoff = RT_BACKOFF_MS,
    jitter = 0.3,
    pingMs = RT_PING_MS,
    hiddenMs = RT_HIDDEN_MS,
    posMoveMs = RT_POS_MOVE_MS,
    posIdleMs = RT_POS_IDLE_MS,
    posRestMs = RT_POS_REST_MS,
} = {}) {
    let cfg = {
        url: String(url || ''),
        token: String(token || ''),
        exp: Math.max(0, Math.trunc(Number(exp)) || 0),
        proto: PROTO,
    };
    let ws = null;
    let want = false;          // соединение нужно (start вызван и stop не было)
    let stopped = false;       // протокол не тот: до перезагрузки не подключаемся
    let authed = false;
    let status = 'off';
    let attempt = 0;           // сколько неудач подряд
    let lastError = null;      // { code, why, at }
    let info = null;           // последний auth_ok
    let reconnectTimer = 0;
    let pingTimer = 0;
    let hiddenTimer = 0;
    let lastSentAt = 0;
    let lastRxAt = 0;
    let sentToken = '';
    let pingSeq = 0;
    let pings = [];            // { c, at } последние ping
    let offsetSamples = [];    // измеренные смещения часов, мс
    let offset = 0;            // серверное время минус клиентское, мс (медиана)
    let frames = 0;
    const known = new Map();   // id РТ → { X, Z, A, N } для дельт кадров
    const players = new Map(); // id РТ → { rid, pid, name, ... }

    function setStatus(next) {
        if (next === status) return;
        status = next;
        onStatus(next, { ...publicInfo() });
    }

    function publicInfo() {
        return {
            status,
            pid: info ? Number(info.pid) || 0 : 0,
            id: info ? Number(info.id) || 0 : 0,
            exp: info && Number(info.exp) ? Number(info.exp) : cfg.exp,
            offsetMs: offset,
            players: players.size,
            frames,
            lastRxAt,
            lastError: lastError ? { ...lastError } : null,
            attempt,
        };
    }

    function sendCtl(msg) {
        if (!ws || ws.readyState !== 1) return false;
        try { ws.send(encodeCtl(msg)); return true; } catch (e) { return false; }
    }

    function sendBinary(bytes) {
        if (!ws || ws.readyState !== 1) return false;
        try { ws.send(bytes); return true; } catch (e) { return false; }
    }

    function clearPing() {
        if (pingTimer) { clearTimer(pingTimer); pingTimer = 0; }
    }

    function stopPing() {
        clearPing();
        pings = [];
    }

    function schedulePing() {
        clearPing();
        if (!want || !authed) return;
        pingTimer = setTimer(() => {
            pingTimer = 0;
            if (!authed) return;
            sendPing();
            schedulePing();
        }, pingMs);
    }

    function sendPing() {
        pingSeq = (pingSeq + 1) & 0xffff;
        const at = now();
        pings.push({ c: pingSeq, at });
        while (pings.length > 5) pings.shift();
        sendCtl({ t: 'ping', c: pingSeq });
    }

    function closeSocket() {
        const sock = ws;
        ws = null;
        authed = false;
        stopPing();
        players.clear();
        known.clear();
        if (sock) {
            try { sock.onopen = null; sock.onmessage = null; sock.onclose = null; sock.onerror = null; } catch (e) { /* чужой объект */ }
            try { sock.close(1000, 'bye'); } catch (e) { /* уже закрыт */ }
        }
    }

    function scheduleReconnect() {
        if (!want || stopped) return;
        if (isHidden()) { setStatus('off'); return; } // в фоне не тратим батарею; разбудит setHidden(false)
        const base = backoff[Math.min(attempt, backoff.length - 1)] || backoff[backoff.length - 1] || 1000;
        attempt = Math.min(attempt + 1, backoff.length - 1);
        const factor = 1 - jitter + random() * jitter * 2;
        const delay = Math.max(250, Math.round(base * factor));
        clearTimer(reconnectTimer);
        reconnectTimer = setTimer(() => { reconnectTimer = 0; connectNow(); }, delay);
    }

    function connectNow() {
        if (!want || stopped || ws) return;
        if (isHidden()) { setStatus('off'); return; }
        if (!cfg.url || !cfg.token || !WebSocketImpl) { setStatus('off'); return; }
        const sock = new WebSocketImpl(cfg.url);
        ws = sock;
        try { sock.binaryType = 'arraybuffer'; } catch (e) { /* не все реализации разрешают */ }
        setStatus('connecting');
        sock.onopen = () => {
            if (ws !== sock || !want) { try { sock.close(); } catch (e) { /* ignore */ } return; }
            sentToken = cfg.token;
            sendCtl({ t: 'auth', tok: cfg.token });
        };
        sock.onmessage = (event) => {
            if (ws !== sock) return;
            handleData(event && event.data);
        };
        sock.onerror = () => { /* причина придёт в close; here только чтобы не шумело */ };
        sock.onclose = (event) => {
            if (ws !== sock) return;
            ws = null;
            authed = false;
            stopPing();
            players.clear();
            known.clear();
            const code = Number(event && event.code) || 0;
            const reason = String((event && event.reason) || '');
            // 4002: этот же игрок вошёл с другого устройства. Не отбираем соединение обратно,
            // иначе два телефона будут бесконечно выкидывать друг друга; PHP-канал продолжает работать.
            if (code === 4002 || (lastError && lastError.why === 'replaced')) {
                want = false;
                setStatus('off');
                return;
            }
            setStatus('off');
            if (want) scheduleReconnect();
            if (reason && !lastError) lastError = { code: code ? String(code) : 'closed', why: reason, at: now() };
        };
    }

    function handleData(data) {
        if (typeof data === 'string') {
            const msg = decodeCtl(data);
            if (msg) handleCtl(msg);
            return;
        }
        const bytes = bytesOf(data);
        if (!bytes) return;
        lastRxAt = now();
        const frame = decodeFrame(bytes, known);
        if (!frame) return; // битый или чужой кадр молча пропускаем
        frames += 1;
        for (const item of frame.items) {
            const p = players.get(item.id);
            if (!p) continue;
            p.x = item.X / 10;
            p.z = item.Z / 10;
            p.ry = (item.A / 256) * Math.PI * 2;
            p.anim = animName(item.N);
        }
        onFrame({
            full: frame.full,
            tick: frame.tick,
            items: frame.items.map((it) => {
                const p = players.get(it.id);
                return p ? snapshotPlayer(p) : null;
            }).filter(Boolean),
            players: [...players.values()].map(snapshotPlayer),
        });
    }

    function snapshotPlayer(p) {
        return {
            rid: p.rid, pid: p.pid, name: p.name, village: p.village, level: p.level, skin: p.skin,
            x: p.x, z: p.z, ry: p.ry, anim: p.anim, emote: p.emote,
        };
    }

    function handleCtl(m) {
        lastRxAt = now();
        switch (m.t) {
            case 'hello': {
                const proto = Number(m.proto);
                if (Number.isFinite(proto) && proto !== PROTO) {
                    stopped = true;
                    want = false;
                    setStatus('outdated');
                    closeSocket();
                }
                return;
            }
            case 'auth_ok': {
                info = {
                    pid: Number(m.pid) || 0, exp: Number(m.exp) || 0, kid: String(m.kid || ''),
                    id: Number(m.id) || 0, server_ts: Number(m.server_ts) || 0,
                    tick_ms: Number(m.tick_ms) || 200, full_ms: Number(m.full_ms) || 2000,
                    max_n: Number(m.max_n) || 20, cp_s: Number(m.cp_s) || 10,
                };
                authed = true;
                attempt = 0;
                lastError = null;
                lastSentAt = 0; // первую позицию отправим сразу
                if (info.server_ts && players.size === 0) offset = info.server_ts - now();
                setStatus('online');
                sendPing();
                schedulePing();
                onAuth({ ...info, offsetMs: offset });
                return;
            }
            case 'enter': {
                const rid = Number(m.id) || 0;
                const pid = Number(m.pid) || 0;
                if (!rid || !pid) return;
                const p = {
                    rid, pid,
                    name: String(m.nm || '').slice(0, 48),
                    village: String(m.vn || '').slice(0, 48),
                    level: clamp(Math.trunc(Number(m.lv)) || 1, 1, 50),
                    skin: String(m.sk || '').slice(0, 32),
                    x: (Number(m.x) || 0) / 10,
                    z: (Number(m.z) || 0) / 10,
                    ry: (Number(m.a) || 0) / 256 * Math.PI * 2,
                    anim: animName(m.an),
                    emote: '',
                };
                players.set(rid, p);
                known.set(rid, { X: Math.trunc(Number(m.x) || 0), Z: Math.trunc(Number(m.z) || 0), A: Number(m.a) || 0, N: Number(m.an) || 0 });
                onEnter(snapshotPlayer(p));
                return;
            }
            case 'leave': {
                const rid = Number(m.id) || 0;
                const p = players.get(rid);
                if (p) {
                    players.delete(rid);
                    known.delete(rid);
                    onLeave({ rid, pid: p.pid });
                }
                return;
            }
            case 'emo': {
                const rid = Number(m.id) || 0;
                const p = players.get(rid);
                const name = EMO[(Number(m.e) || 0) - 1];
                if (!p || !name) return;
                p.emote = name;
                onEmote({ rid, pid: p.pid, emote: name });
                return;
            }
            case 'correct': {
                const x = num(Number(m.x));
                const z = num(Number(m.z));
                if (x !== null && z !== null) onCorrect({ x, z });
                return;
            }
            case 'rcp': {
                if (typeof m.tok === 'string' && m.tok) onReceipt(m.tok);
                return;
            }
            case 'chg': {
                // Быстрая доставка изменений мира (РТ-07): сервер уже проверил подпись и поля.
                if (Array.isArray(m.list) && m.list.length) onWorldChange(m.list);
                return;
            }
            case 'chat': {
                // Быстрая доставка чата (РТ-05): сервер уже проверил подпись и поля сообщений.
                if (Array.isArray(m.list) && m.list.length) onChat(m.list);
                return;
            }
            case 'trade': {
                // Обмен (РТ-06): сервер уже проверил подпись. rcp — квитанция для commit в PHP,
                // evt — живое событие второго участника (повод обновить окно раньше опроса).
                if (typeof m.rcp === 'string' && m.rcp) onTrade({ rcp: m.rcp });
                else if (typeof m.evt === 'string' && m.evt) onTrade({ evt: m.evt });
                return;
            }
            case 'pong': {
                const c = Number(m.c);
                const at = pings.find((p) => p.c === c);
                const serverTs = Number(m.server_ts);
                if (at && Number.isFinite(serverTs)) {
                    const rtt = Math.max(0, now() - at.at);
                    pings = pings.filter((p) => p !== at);
                    offsetSamples.push(serverTs - (at.at + rtt / 2));
                    while (offsetSamples.length > 5) offsetSamples.shift();
                    offset = median(offsetSamples);
                }
                return;
            }
            case 'err': {
                lastError = { code: String(m.code || 'error'), why: m.why ? String(m.why) : '', at: now() };
                onError(lastError.code, lastError.why, { ...lastError });
                if (lastError.code === 'outdated') {
                    stopped = true;
                    want = false;
                    setStatus('outdated');
                    closeSocket();
                }
                return;
            }
            default:
                return;
        }
    }

    function intervalFor(pos) {
        const anim = String((pos && pos.anim) || 'idle');
        const speed = Math.abs(Number(pos && pos.speed) || 0);
        if (speed > 0.15 || anim === 'walk' || anim === 'run') return posMoveMs;
        if ((pos && pos.rest) || anim === 'sleep') return posRestMs;
        return posIdleMs;
    }

    return {
        start() {
            if (want) return;
            want = true;
            stopped = false;
            attempt = 0;
            connectNow();
        },
        stop() {
            want = false;
            stopped = false;
            clearTimer(reconnectTimer);
            reconnectTimer = 0;
            clearTimer(hiddenTimer);
            hiddenTimer = 0;
            closeSocket();
            setStatus('off');
        },
        /** Новый токен из state/sync: вход на лету или немедленное подключение, если связи не было. */
        setConfig(block) {
            if (!block || typeof block !== 'object') return false;
            const nextUrl = String(block.url || cfg.url || '');
            const nextToken = String(block.token || '');
            const nextExp = Math.max(0, Math.trunc(Number(block.exp)) || 0);
            const nextProto = Number(block.proto);
            if (Number.isFinite(nextProto) && nextProto !== PROTO) {
                stopped = true;
                want = false;
                setStatus('outdated');
                closeSocket();
                return false;
            }
            const changed = nextUrl !== cfg.url || nextToken !== cfg.token;
            cfg = { url: nextUrl, token: nextToken, exp: nextExp || cfg.exp, proto: PROTO };
            if (!cfg.token || !cfg.url) return changed;
            if (!ws) {
                if (want) {
                    clearTimer(reconnectTimer);
                    reconnectTimer = 0;
                    attempt = 0;
                    connectNow();
                }
            } else if (authed && changed && cfg.token !== sentToken) {
                sentToken = cfg.token;
                sendCtl({ t: 'auth', tok: cfg.token });
            }
            return changed;
        },
        /** Вкладка скрыта: через минуту закрываемся; вернулись — подключаемся сразу. */
        setHidden(hidden) {
            clearTimer(hiddenTimer);
            hiddenTimer = 0;
            if (hidden) {
                if (ws && hiddenMs > 0) {
                    hiddenTimer = setTimer(() => {
                        hiddenTimer = 0;
                        if (!isHidden()) return;
                        closeSocket();
                        setStatus('off');
                    }, hiddenMs);
                }
                return;
            }
            if (!want) return;
            if (!ws && !stopped) {
                attempt = 0;
                connectNow();
                return;
            }
            if (authed) sendPing(); // вернулись — сразу проверяем часы и живость
        },
        /**
         * Позиция героя из игрового цикла. Отправляет не чаще положенного: 5 Гц в движении,
         * раз в 2 с в покое, раз в 5 с во сне или диалоге. Возвращает true, если байты ушли.
         */
        update(pos) {
            if (!authed || !ws || !pos) return false;
            const x = num(Number(pos.x));
            const z = num(Number(pos.z));
            if (x === null || z === null) return false;
            const at = now();
            if (at - lastSentAt < intervalFor(pos)) return false;
            const ry = num(Number(pos.ry)) || 0;
            const anim = ANIM_INDEX.get(String(pos.anim || 'idle')) || 0;
            const bytes = encodePos({ x, z, ry, anim });
            if (!sendBinary(bytes)) return false;
            lastSentAt = at;
            return true;
        },
        /** Жест в РТ (имя из EMO или номер 1..6). false — канал занят, отправляй через sync. */
        sendEmote(nameOrId) {
            if (!authed || !ws) return false;
            const e = typeof nameOrId === 'number' ? Math.trunc(nameOrId) : EMO_INDEX.get(String(nameOrId || ''));
            if (!e || e < 1 || e > EMO.length) return false;
            return sendCtl({ t: 'emo', e });
        },
        /** Подписанный fanout из sync (РТ-07). false — канал занят: изменения придут обычным sync. */
        sendRelay(tok) {
            if (!authed || !ws) return false;
            if (typeof tok !== 'string' || tok === '' || tok.length > RELAY.maxTokenLen) return false;
            return sendCtl({ t: 'relay', tok });
        },
        get status() { return status; },
        get online() { return status === 'online'; },
        get exp() { return (info && Number(info.exp)) || cfg.exp || 0; },
        get offsetMs() { return offset; },
        get info() { return publicInfo(); },
        get config() { return { ...cfg }; },
        get players() { return [...players.values()].map(snapshotPlayer); },
    };
}
