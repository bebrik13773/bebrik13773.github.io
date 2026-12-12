// Цикл sync (ДЛ-10): раз в next_sync_ms отправляет позицию и накопленные действия, применяет ответ сервера.
// РТ-04: при живом realtime-канале sync становится медленным (не чаще 20 с) и возит rt_exp и квитанции.
// Зависимости (вызов API, таймер, часы) передаются снаружи, поэтому логика проверяется без браузера.
export function createSync({ call, queue, getPos, getEmote = () => '', getRt = () => null, getChanges = () => null, getChat = () => null, onState, onCorrect, onResults, onSaplings, onNear, onChanges, onChat, onStatus, onRt, onRcp, onFanout, setTimer = setTimeout, clearTimer = clearTimeout, now = () => Date.now(), isHidden = () => false, baseMs = 8000, maxBackoffMs = 30000, rtClampMs = 20000, receiptsMax = 5, receiptsLimit = 20 }) {
    let seq = 0;
    let timer = 0;
    let running = false;
    let busy = false;
    let backoff = 0;
    let nextMs = baseMs;
    let offset = 0;        // серверное время минус клиентское, мс (медиана последних ответов)
    const offsets = [];
    let status = 'idle';
    let lastError = null;  // { error, status, message } последнего неудачного ответа
    const receipts = [];   // квитанции РТ (cp и будущие trade), уходят вместе с sync

    const setStatus = (s) => { if (s !== status) { status = s; if (onStatus) onStatus(s, lastError); } };

    function median(arr) { const a = arr.slice().sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; }

    /** Положить квитанцию РТ в очередь. Старые вытесняются, чтобы память не росла в офлайне. */
    function addReceipt(token) {
        if (typeof token !== 'string' || token === '' || token.length > 4096) return false;
        if (receipts.length >= Math.max(1, receiptsLimit)) receipts.shift();
        receipts.push(token);
        return true;
    }

    async function tick() {
        if (!running || busy) return;
        busy = true;
        seq += 1;
        const pos = getPos();
        const emote = getEmote();
        const actions = queue.take();
        const sentAt = now();
        const rt = getRt && getRt();
        const rtExp = rt && Number(rt.exp) > 0 ? Math.trunc(Number(rt.exp)) : null;
        const receiptsOut = receipts.slice(0, Math.max(1, receiptsMax));
        const body = { seq, client_ts: sentAt, pos, actions, emote: emote || '', background: isHidden() };
        if (rtExp !== null) body.rt_exp = rtExp;
        if (receiptsOut.length) body.receipts = receiptsOut;
        const changes = getChanges && getChanges();
        if (changes) body.changes = changes;
        // Общий чат (ДЛ-22): курсор последнего известного сообщения; сервер вернёт только новые.
        const chat = getChat && getChat();
        if (chat !== null && chat !== undefined && Number.isFinite(Number(chat))) body.chat = Math.max(0, Math.trunc(Number(chat)));
        const res = await call('sync', { method: 'POST', body });
        busy = false;
        if (!running) return;
        if (res.ok) {
            const d = res.data;
            backoff = 0;
            lastError = null;
            queue.ack(d.results || []);
            if (receiptsOut.length) {
                receipts.splice(0, receiptsOut.length); // отправлены и приняты (PHP идемпотентен по rid)
                if (Array.isArray(d.rcp) && onRcp) onRcp(d.rcp);
            }
            if (typeof d.server_ms === 'number') {
                offsets.push(d.server_ms - Math.round((sentAt + now()) / 2));
                if (offsets.length > 7) offsets.shift();
                offset = median(offsets);
            }
            if (d.state && onState) onState(d.state);
            if (d.changes && onChanges) onChanges(d.changes);
            if (Array.isArray(d.saplings) && onSaplings) onSaplings(d.saplings);
            if (d.near && onNear) onNear(d.near, now());
            if (d.chat && onChat) onChat(d.chat);
            if (d.correct_pos && onCorrect) onCorrect(d.correct_pos);
            if (d.results && d.results.length && onResults) onResults(d.results);
            if (d.rt && onRt) onRt(d.rt);
            // РТ-07: подписанный батч изменений этого запроса пересылаем в realtime; без РТ он не нужен,
            // соседи получат те же записи курсором changes.
            if (typeof d.fanout === 'string' && d.fanout && onFanout) onFanout(d.fanout);
            const serverNext = Math.max(2000, Number(d.next_sync_ms) || baseMs);
            // Живой РТ уже возит позиции: PHP нужен реже (в 2,5 раза меньше хитов).
            const rtNow = getRt && getRt();
            nextMs = rtNow && rtNow.status === 'online' ? Math.max(rtClampMs, serverNext) : serverNext;
            setStatus('online');
        } else if (res.error === 'rate_limited') {
            nextMs = Math.max(3000, Number(res.extra && res.extra.retry_ms) || 3000);
        } else if (res.error === 'unauthorized' || res.error === 'forbidden') {
            running = false;
            setStatus(res.error);
            return;
        } else if (res.error === 'outdated') {
            running = false;
            setStatus('outdated');
            return;
        } else {
            // сеть или сервер: действия и квитанции остаются в очереди, повторяем с нарастающей паузой
            lastError = { error: String(res.error || 'unknown'), status: Number(res.status) || 0, message: String(res.message || '') };
            queue.fail();
            backoff = Math.min(maxBackoffMs, backoff ? backoff * 2 : baseMs);
            nextMs = backoff;
            setStatus('offline');
        }
        schedule();
    }

    function schedule() {
        clearTimer(timer);
        if (!running) return;
        timer = setTimer(tick, nextMs);
    }

    return {
        start(firstDelayMs = 3000) { if (running) return; running = true; nextMs = firstDelayMs; schedule(); },
        stop() { running = false; clearTimer(timer); },
        /** Срочная отправка (например, перед закрытием диалога торга). */
        flush() { clearTimer(timer); return tick(); },
        get status() { return status; },
        get lastError() { return lastError; },
        get seq() { return seq; },
        get offsetMs() { return offset; },
        get running() { return running; },
        get nextMs() { return nextMs; },
        get receipts() { return receipts.length; },
        /** Квитанция из РТ (cp/trade): уйдёт ближайшим sync. */
        addReceipt,
    };
}
