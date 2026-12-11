// Поток изменений мира (ДЛ-21): курсоры и рамка загруженных чанков. Без браузера, проверяется в node.
// Живой курсор идёт по id вперёд и не сбрасывается. Снимок нужен для чанков, которых раньше не было на экране:
// при смене кольца он начинается с нуля, а на входе в игру — с changes_cursor (полное состояние уже всё отдало).

const int = (v) => (Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : null);
const coord = (v) => (Number.isFinite(Number(v)) ? Math.floor(Number(v)) : null);

/** Рамка чанков [x0, z0, x1, z1] или null. Края приводятся к целым и упорядочиваются. */
export function normalizeChangeBox(box) {
    if (!Array.isArray(box) || box.length !== 4) return null;
    const v = box.map(coord);
    if (v.some((n) => n === null)) return null;
    let [x0, z0, x1, z1] = v;
    if (x0 > x1) [x0, x1] = [x1, x0];
    if (z0 > z1) [z0, z1] = [z1, z0];
    return [x0, z0, x1, z1];
}

export function sameChangeBox(a, b) {
    return Boolean(a && b) && a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
}

/**
 * Курсоры потока. cursor — живой (id > cursor), boxCursor — снимок текущей рамки (id > boxCursor).
 * Если рамка сменилась, снимок начинается с 0; живой курсор остаётся, чтобы не потерять свежие изменения.
 */
export function createChangeFeed({ cursor = 0, boxCursor = null } = {}) {
    let live = Math.max(0, int(cursor) || 0);
    let snap = boxCursor === null || boxCursor === undefined ? live : Math.max(0, int(boxCursor) || 0);
    let box = null;

    return {
        /** Поля для тела sync. */
        request(nextBox) {
            const b = normalizeChangeBox(nextBox);
            if (b) {
                if (!box) box = b;                       // первый запрос: снимок уже пришёл в полном состоянии
                else if (!sameChangeBox(box, b)) { box = b; snap = 0; }
            }
            return box ? { cursor: live, box: box.slice(), box_cursor: snap } : { cursor: live, box_cursor: snap };
        },
        /** Ответ сервера: двигает курсоры и отдаёт два списка записей (живые и снимок рамки). */
        apply(res) {
            const out = { list: [], boxList: [], more: false, boxMore: false };
            if (!res || typeof res !== 'object') return out;
            const nextLive = int(res.cursor);
            if (nextLive !== null && nextLive > live) live = nextLive;
            const nextSnap = int(res.box_cursor);
            if (nextSnap !== null && nextSnap > snap) snap = nextSnap;
            out.list = Array.isArray(res.list) ? res.list : [];
            out.boxList = Array.isArray(res.box_list) ? res.box_list : [];
            out.more = Boolean(res.more);
            out.boxMore = Boolean(res.box_more);
            return out;
        },
        get cursor() { return live; },
        get boxCursor() { return snap; },
        get box() { return box ? box.slice() : null; },
    };
}
