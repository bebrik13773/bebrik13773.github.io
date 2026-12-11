// Быстрая доставка изменений мира (РТ-07): клиент-автор присылает fanout из PHP, сервер проверяет
// подпись и поля, дедупит записи по id и отдаёт только свежие. Источник правды остаётся в PHP.
// Модуль только для Node (Buffer), в браузер не копируется.
import { TYP, RELAY, CHG_KINDS, ERR } from './proto.js';
import { verifyToken } from './tokens.js';

const INT = (v) => Number.isInteger(v);
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const CHUNK_MAX = 4000; // с запасом от границы мира (100 км ≈ 3125 чанков)

/** Кольцо последних id: повторный relay (или sync-подтверждение) не рассылается второй раз. */
export function createChangeDedup(limit = RELAY.dedupIds) {
  const seen = new Set();
  const ring = [];
  return {
    add(id) {
      if (seen.has(id)) return false;
      seen.add(id);
      ring.push(id);
      if (ring.length > limit) seen.delete(ring.shift());
      return true;
    },
    has(id) {
      return seen.has(id);
    },
    get size() {
      return seen.size;
    },
  };
}

/** Проверка одной записи fanout: null — всё хорошо, иначе код ошибки. */
function checkChange(c) {
  if (!isObj(c)) return ERR.bad_token;
  if (!INT(c.id) || c.id <= 0) return ERR.bad_token;
  if (!INT(c.cx) || !INT(c.cz) || Math.abs(c.cx) > CHUNK_MAX || Math.abs(c.cz) > CHUNK_MAX) return ERR.bad_token;
  if (typeof c.kind !== 'string' || !CHG_KINDS.includes(c.kind)) return ERR.bad_token;
  if (typeof c.key !== 'string' || c.key.length < 1 || c.key.length > 64) return ERR.bad_token;
  if (!isObj(c.data)) return ERR.bad_token;
  let json;
  try {
    json = JSON.stringify(c.data);
  } catch {
    return ERR.bad_token;
  }
  if (Buffer.byteLength(json) > RELAY.maxDataBytes) return ERR.bad_token;
  if (!INT(c.ts) || c.ts < 0) return ERR.bad_token;
  return null;
}

/**
 * Приёмник relay: один на сервер. accept(tok, pid, now) проверяет подпись typ=evt, k=chg,
 * совпадение pid и записи. Возвращает { ok:true, list, dups } (только новые записи)
 * или { ok:false, error }. Пустой list — все id уже были, рассылать нечего.
 */
export function createRelayGate({ alg, keys, dedup = createChangeDedup(), nowS = () => Math.floor(Date.now() / 1000) } = {}) {
  return {
    dedup,
    accept(tok, pid, now = nowS()) {
      if (!INT(pid) || pid < 0) return { ok: false, error: ERR.bad_token };
      if (typeof tok !== 'string' || tok.length === 0 || tok.length > RELAY.maxTokenLen) {
        return { ok: false, error: ERR.bad_token };
      }
      const r = verifyToken(tok, { alg, keys, typ: TYP.events, now });
      if (!r.ok) return { ok: false, error: r.error };
      const p = r.payload;
      if (p.pid !== pid || p.k !== 'chg') return { ok: false, error: ERR.bad_token };
      if (!Array.isArray(p.chg) || p.chg.length === 0 || p.chg.length > RELAY.maxChanges) {
        return { ok: false, error: ERR.bad_token };
      }
      const all = [];
      for (const c of p.chg) {
        if (checkChange(c) !== null) return { ok: false, error: ERR.bad_token };
        all.push({ id: c.id, cx: c.cx, cz: c.cz, kind: c.kind, key: c.key, data: c.data, ts: c.ts });
      }
      const list = [];
      let dups = 0;
      for (const c of all) {
        if (dedup.add(c.id)) list.push(c);
        else dups += 1;
      }
      return { ok: true, list, dups };
    },
  };
}
