import { S } from './strings.ru.js';

// Чистая логика окна обмена (ДЛ-22): предложение стороны, количества, монеты и подписи состояния.
// Сеть и серверные проверки — в main.js; здесь только то, что можно проверить Node-тестами.

export const TRADE_MAX_ITEMS = 8;
export const TRADE_MAX_ITEM_QTY = 500;
export const TRADE_MAX_COINS = 100000;

/** Предложение из ответа сервера или своё: { items: {key: qty}, coins }. */
export function normalizeOffer(raw) {
    const items = {};
    const src = raw && raw.items && typeof raw.items === 'object' ? raw.items : {};
    for (const [key, qty] of Object.entries(src)) {
        const q = Math.max(0, Math.floor(Number(qty) || 0));
        if (key && q > 0) items[String(key)] = q;
    }
    const coins = Math.max(0, Math.min(TRADE_MAX_COINS, Math.floor(Number(raw && raw.coins) || 0)));
    return { items, coins };
}

/** Количество предмета в предложении. */
export function offerQty(offer, key) {
    return Math.max(0, Math.floor(Number(offer && offer.items ? offer.items[key] : 0) || 0));
}

/** Новое предложение с количеством предмета (0 убирает). Лишние предметы не добавляются. */
export function setOfferQty(offer, key, qty, have, { maxItems = TRADE_MAX_ITEMS, maxQty = TRADE_MAX_ITEM_QTY } = {}) {
    const next = normalizeOffer(offer);
    const name = String(key || '');
    if (!name) return next;
    const limit = Math.min(Math.max(0, Math.floor(Number(have) || 0)), maxQty);
    const q = Math.max(0, Math.min(limit, Math.floor(Number(qty) || 0)));
    const exists = Object.prototype.hasOwnProperty.call(next.items, name);
    if (q <= 0) {
        delete next.items[name];
    } else if (exists || Object.keys(next.items).length < maxItems) {
        next.items[name] = q;
    }
    return next;
}

/** +1 к предмету (для быстрого добавления из рюкзака). */
export function addOfferItem(offer, key, have, limits) {
    return setOfferQty(offer, key, offerQty(offer, key) + 1, have, limits);
}

/** Монеты предложения, не больше баланса и серверного лимита. */
export function setOfferCoins(offer, coins, balance, { maxCoins = TRADE_MAX_COINS } = {}) {
    const next = normalizeOffer(offer);
    const limit = Math.min(Math.max(0, Math.floor(Number(balance) || 0)), maxCoins);
    next.coins = Math.max(0, Math.min(limit, Math.floor(Number(coins) || 0)));
    return next;
}

/** Стабильная строка предложения: сравниваем перед отправкой, чтобы не дёргать сервер зря. */
export function offerKey(offer) {
    const norm = normalizeOffer(offer);
    const items = Object.keys(norm.items).sort().map((k) => `${k}:${norm.items[k]}`).join(',');
    return `${items}|${norm.coins}`;
}

/** Список выложенных предметов: [{ key, qty }]. */
export function offerList(offer) {
    const norm = normalizeOffer(offer);
    return Object.keys(norm.items).sort().map((key) => ({ key, qty: norm.items[key] }));
}

/** Подпись состояния обмена для окна. */
export function tradeStatus(trade) {
    if (!trade) return { kind: 'wait', text: '' };
    const state = String(trade.state || '');
    if (state === 'done') return { kind: 'done', text: S.trade.done };
    if (state === 'reserved') return { kind: 'ready', text: S.trade.reserved };
    if (state === 'cancelled') return { kind: 'closed', text: S.trade.cancelled };
    if (state === 'expired') return { kind: 'closed', text: S.trade.expired };
    const meReady = Boolean(trade.me && trade.me.ready);
    const themReady = Boolean(trade.them && trade.them.ready);
    if (meReady && themReady) return { kind: 'ready', text: S.trade.bothReady };
    if (meReady) return { kind: 'wait', text: S.trade.waiting(trade.them ? trade.them.name : '') };
    if (themReady) return { kind: 'theirs', text: S.trade.readyTheirs(trade.them ? trade.them.name : '') };
    return { kind: 'open', text: S.trade.hint };
}
