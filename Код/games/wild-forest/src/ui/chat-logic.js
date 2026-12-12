// Чистая логика общего чата города (ДЛ-22): слияние сообщений, курсор, непрочитанные и проверка текста.
// Отдельный модуль без DOM, чтобы правила проверялись Node-тестами.

/** Сколько сообщений держим в памяти клиента (старые вытесняются). */
export const CHAT_KEEP = 120;
export const CHAT_MAX_LEN = 300;

/** Привести одну запись сервера к предсказуемому виду. */
export function normalizeChatMessage(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = Number(raw.id);
    if (!Number.isFinite(id) || id <= 0) return null;
    const pid = Number(raw.pid);
    const ts = Number(raw.ts);
    return {
        id,
        pid: Number.isFinite(pid) && pid > 0 ? pid : 0,
        name: String(raw.name || 'Игрок').slice(0, 48),
        text: String(raw.text || '').slice(0, CHAT_MAX_LEN),
        ts: Number.isFinite(ts) && ts > 0 ? ts : 0,
    };
}

/** Слить старое и новое без дублей, по возрастанию id. */
export function mergeChat(prev = [], incoming = [], keep = CHAT_KEEP) {
    const byId = new Map();
    for (const raw of [...prev, ...incoming]) {
        const msg = normalizeChatMessage(raw);
        if (msg) byId.set(msg.id, msg);
    }
    return [...byId.values()].sort((a, b) => a.id - b.id).slice(-Math.max(1, keep));
}

/** Наибольший известный id: его клиент присылает в sync как курсор. */
export function chatCursor(list = [], fallback = 0) {
    let cursor = Math.max(0, Number(fallback) || 0);
    for (const msg of list) {
        const id = Number(msg && msg.id);
        if (Number.isFinite(id) && id > cursor) cursor = id;
    }
    return cursor;
}

/** Очистить текст так же, как сервер: пробелы схлопываются, длина режется. */
export function cleanChatText(text, maxLen = CHAT_MAX_LEN) {
    const max = Math.max(1, Number(maxLen) || CHAT_MAX_LEN);
    const clean = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
    if (clean === '') return { ok: false, error: 'empty', text: '' };
    const out = clean.slice(0, max);
    return { ok: true, text: out, trimmed: clean.length > out.length };
}

/** Сколько сообщений от других пришло после отметки «прочитано». */
export function chatUnread(list = [], seenCursor = 0, selfPid = 0) {
    const seen = Math.max(0, Number(seenCursor) || 0);
    const self = Number(selfPid) || 0;
    let count = 0;
    for (const msg of list) {
        if (Number(msg && msg.id) > seen && Number(msg.pid) !== self) count += 1;
    }
    return count;
}

/** Время сообщения «ЧЧ:ММ» по местным часам (для подписи в списке). */
export function chatClock(ts) {
    const ms = Number(ts) > 0 ? Number(ts) * 1000 : 0;
    if (!ms) return '';
    const d = new Date(ms);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
}

/** Счётчик символов для поля ввода. */
export function chatCounter(text, maxLen = CHAT_MAX_LEN) {
    const n = String(text == null ? '' : text).length;
    return `${Math.min(n, maxLen)}/${maxLen}`;
}
