// Обмен между игроками (РТ-06): проверка подписанных резервов и живых событий, память резервов
// и выдача квитанций. Сервер ничего не решает сам: квитанция появляется только когда PHP подписал
// резерв каждой стороны и оба игрока на связи. Проводку и возврат вещей всё равно делает PHP.
// Модуль только для Node (крипто-подпись), в браузер не копируется.
import { TRADE, ERR, LIMITS } from './proto.js';
import { signReceipt } from './tokens.js';

const INT = (v) => Number.isInteger(v);
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const ITEM_RE = /^[a-z][a-z0-9_]{0,23}$/;

/** Предложение стороны: { items: {ключ: штук}, coins }. null — поля не подходят. */
export function cleanOffer(raw) {
  if (!isObj(raw) || !isObj(raw.items)) return null;
  const keys = Object.keys(raw.items);
  if (keys.length > TRADE.maxItems) return null;
  const items = {};
  for (const key of keys) {
    const qty = raw.items[key];
    if (!ITEM_RE.test(key) || key.length > TRADE.maxKeyLen) return null;
    if (!INT(qty) || qty < 1 || qty > TRADE.maxItemQty) return null;
    items[key] = qty;
  }
  if (!INT(raw.coins) || raw.coins < 0 || raw.coins > TRADE.maxCoins) return null;
  return { items, coins: raw.coins };
}

/** Резерв одной стороны: {tid, ver, a, b, side, oa, ob, exp}. null — поля не подходят. */
export function cleanReserve(raw, pid, now) {
  if (!isObj(raw) || !INT(pid) || pid <= 0) return null;
  const { tid, ver, a, b, side, exp } = raw;
  if (!INT(tid) || tid <= 0 || !INT(ver) || ver < 1) return null;
  if (!INT(a) || a <= 0 || !INT(b) || b <= 0 || a === b) return null;
  if (side !== 'a' && side !== 'b') return null;
  if ((side === 'a' ? a : b) !== pid) return null;
  if (!INT(exp) || exp <= now || exp - now > LIMITS.maxAgeS) return null;
  const oa = cleanOffer(raw.oa);
  const ob = cleanOffer(raw.ob);
  if (!oa || !ob) return null;
  return { tid, ver, a, b, side, oa, ob, exp };
}

/** Живое событие обмена: {id, to, a, b, ver, st, ao, bo, oa, ob, ts}. null — поля не подходят. */
export function cleanTradeEvent(raw, pid) {
  if (!isObj(raw) || !INT(pid) || pid <= 0) return null;
  const { id, to, a, b, ver, st, ao, bo, ts } = raw;
  if (!INT(id) || id <= 0 || !INT(to) || to <= 0) return null;
  if (!INT(a) || a <= 0 || !INT(b) || b <= 0 || a === b) return null;
  if (pid !== a && pid !== b) return null;
  if (to !== (pid === a ? b : a)) return null;
  if (!INT(ver) || ver < 1 || typeof st !== 'string' || !TRADE.states.includes(st)) return null;
  if ((ao !== 0 && ao !== 1) || (bo !== 0 && bo !== 1)) return null;
  if (!INT(ts) || ts < 0) return null;
  const oa = cleanOffer(raw.oa);
  const ob = cleanOffer(raw.ob);
  if (!oa || !ob) return null;
  return { id, to, a, b, ver, st, ao, bo, oa, ob, ts };
}

/** Код ошибки для резерва или null. */
export function checkReserve(raw, pid, now) {
  return cleanReserve(raw, pid, now) === null ? ERR.bad_token : null;
}

/** Код ошибки для живого события или null. */
export function checkTradeEvent(raw, pid) {
  return cleanTradeEvent(raw, pid) === null ? ERR.bad_token : null;
}

const offerJson = (o) => JSON.stringify(o);

/**
 * Память резервов и квитанции. reserve(pid, res, now) кладёт подписанный PHP резерв стороны.
 * Когда обе стороны одной версии на месте и оба игрока на связи, выдаёт по квитанции каждому
 * (подпись РТ, k='trade', d={tid,ver,a,b,side,oa,ob}). Повтор и переподключение получают те же
 * квитанции, пока срок резерва не вышел; память чистится по сроку и размеру.
 */
export function createTradeWitness({ signer = null, isOnline = () => true, nowS = () => Math.floor(Date.now() / 1000), ttlS = TRADE.receiptTtlS, max = TRADE.maxReserves } = {}) {
  const map = new Map(); // `tid:side` → { ...res, pid, at, issuedVer, receipts }

  function purge(now) {
    for (const [key, rec] of map) {
      const exp = Math.min(rec.exp, rec.at + ttlS);
      if (exp <= now) map.delete(key);
    }
    while (map.size > max) {
      let oldestKey = null;
      let oldestAt = Infinity;
      for (const [key, rec] of map) {
        if (rec.at < oldestAt) { oldestAt = rec.at; oldestKey = key; }
      }
      if (!oldestKey) break;
      map.delete(oldestKey);
    }
  }

  function pair(tid, now) {
    const a = map.get(`${tid}:a`);
    const b = map.get(`${tid}:b`);
    if (!a || !b) return { status: 'waiting' };
    if (a.ver !== b.ver || a.a !== b.a || a.b !== b.b || offerJson(a.oa) !== offerJson(b.oa) || offerJson(a.ob) !== offerJson(b.ob)) {
      return { status: 'stale' };
    }
    if (a.issuedVer === a.ver && b.issuedVer === b.ver && a.receipts && b.receipts) {
      return { status: 'ready', receipts: [...a.receipts, ...b.receipts], dup: true };
    }
    if (!signer) return { status: 'no_signer' };
    if (!isOnline(a.pid) || !isOnline(b.pid)) return { status: 'offline' };

    const ttl = Math.min(ttlS, Math.min(a.exp, b.exp) - now);
    if (ttl < 1) return { status: 'expired' };
    const base = { tid, ver: a.ver, a: a.a, b: a.b, oa: a.oa, ob: a.ob };
    const receipts = [];
    try {
      for (const side of [a, b]) {
        const tok = signReceipt(signer, { pid: side.pid, k: 'trade', d: { ...base, side: side.side } }, { now, ttl });
        receipts.push({ pid: side.pid, tok });
      }
    } catch {
      return { status: 'too_big' };
    }
    for (const side of [a, b]) {
      side.issuedVer = side.ver;
      side.receipts = receipts.filter((r) => r.pid === side.pid);
    }
    return { status: 'ready', receipts, dup: false };
  }

  return {
    reserve(pid, raw, now = nowS()) {
      purge(now);
      const res = cleanReserve(raw, pid, now);
      if (!res) return { ok: false, error: ERR.bad_token };
      const key = `${res.tid}:${res.side}`;
      const prev = map.get(key);
      const dup = Boolean(prev && prev.ver === res.ver && offerJson(prev.oa) === offerJson(res.oa) && offerJson(prev.ob) === offerJson(res.ob));
      map.set(key, { ...res, pid, at: now, issuedVer: prev && prev.ver === res.ver ? prev.issuedVer : 0, receipts: prev && prev.ver === res.ver ? prev.receipts : null });
      const r = pair(res.tid, now);
      return { ok: true, ...r, dup: dup || r.dup === true };
    },
    event(pid, raw) {
      const trd = cleanTradeEvent(raw, pid);
      return trd ? { ok: true, trd } : { ok: false, error: ERR.bad_token };
    },
    get size() {
      return map.size;
    },
    clear() {
      map.clear();
    },
  };
}
