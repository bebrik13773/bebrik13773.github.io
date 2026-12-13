import { S } from './strings.ru.js';
import {
    normalizeOffer, offerQty, setOfferQty, setOfferCoins, addOfferItem, offerKey, offerList, tradeStatus,
} from './trade-logic.js';

// Окно обмена (ДЛ-22): две стороны, предметы и монеты, кнопка «Готов».
// Все проверки (наличие, место, лимиты) делает сервер; окно только собирает предложение и показывает ответ.
export function createTradeUi({ onOffer = () => {}, onReady = () => {}, onCancel = () => {}, onClose = () => {}, meta = () => ({}) } = {}) {
    const panel = document.createElement('section');
    panel.className = 'wf-trade';
    panel.id = 'wfTrade';
    panel.setAttribute('aria-hidden', 'true');
    panel.innerHTML = [
        '<div class="wf-trade-box" role="dialog" aria-modal="true" aria-label="' + S.trade.title + '">',
        '<div class="wf-trade-head"><b>🤝 ' + S.trade.title + '</b><span class="wf-trade-time" data-role="time"></span><button type="button" class="wf-iconbtn" data-role="x" aria-label="' + S.trade.close + '">✕</button></div>',
        '<p class="wf-trade-status" data-role="status"></p>',
        '<div class="wf-trade-cols">',
        '<section class="wf-trade-side"><h3 data-role="mine-title">' + S.trade.mine + '</h3><div class="wf-trade-list" data-role="mine"></div><div class="wf-trade-coins" data-role="my-coins"></div></section>',
        '<section class="wf-trade-side"><h3 data-role="theirs-title"></h3><div class="wf-trade-list" data-role="theirs"></div><div class="wf-trade-coins" data-role="their-coins"></div></section>',
        '</div>',
        '<div class="wf-trade-foot"><button type="button" class="wf-btn" data-role="ready">' + S.trade.ready + '</button><button type="button" class="wf-btn is-ghost" data-role="cancel">' + S.trade.cancel + '</button></div>',
        '</div>',
    ].join('');
    document.body.appendChild(panel);

    const $ = (role) => panel.querySelector('[data-role="' + role + '"]');
    const statusEl = $('status');
    const timeEl = $('time');
    const mineEl = $('mine');
    const theirsEl = $('theirs');
    const mineTitle = $('mine-title');
    const theirsTitle = $('theirs-title');
    const myCoinsEl = $('my-coins');
    const theirCoinsEl = $('their-coins');
    const readyBtn = $('ready');
    const cancelBtn = $('cancel');

    let trade = null;
    let pack = {};
    let balance = 0;
    let draft = normalizeOffer(null);
    let lastSentKey = '';
    let open = false;

    function itemMeta(key) {
        const m = meta(key);
        return m && m.name ? m : { name: key, icon: '📦' };
    }

    function paintStatus() {
        const st = tradeStatus(trade);
        statusEl.textContent = st.text || '';
        statusEl.dataset.kind = st.kind;
        if (trade && (trade.state === 'open' || trade.state === 'reserved') && Number(trade.expires_in) > 0) {
            timeEl.textContent = S.trade.timeLeft(trade.expires_in);
            timeEl.hidden = false;
        } else {
            timeEl.hidden = true;
        }
        const canEdit = Boolean(trade && trade.state === 'open');
        const meReady = Boolean(trade && trade.me && trade.me.ready);
        readyBtn.hidden = !canEdit;
        readyBtn.disabled = !canEdit || meReady;
        readyBtn.textContent = meReady ? S.trade.readyMine : S.trade.ready;
        readyBtn.classList.toggle('is-on', meReady);
        cancelBtn.hidden = !(trade && (trade.state === 'open' || trade.state === 'reserved'));
    }

    function paintMine() {
        mineEl.textContent = '';
        const keys = Object.keys(pack).filter((k) => Number(pack[k]) > 0).sort((a, b) => itemMeta(a).name.localeCompare(itemMeta(b).name, 'ru'));
        if (!keys.length) {
            const p = document.createElement('p');
            p.className = 'wf-trade-empty';
            p.textContent = S.trade.packEmpty;
            mineEl.appendChild(p);
        }
        for (const key of keys) {
            const have = Math.max(0, Number(pack[key]) || 0);
            const row = document.createElement('div');
            row.className = 'wf-trade-row';
            const label = document.createElement('span');
            label.className = 'wf-trade-item';
            label.textContent = `${itemMeta(key).icon} ${itemMeta(key).name} · ${have}`;
            const stepper = document.createElement('span');
            stepper.className = 'wf-trade-stepper';
            const minus = document.createElement('button');
            minus.type = 'button';
            minus.dataset.act = 'minus';
            minus.dataset.key = key;
            minus.textContent = '−';
            minus.setAttribute('aria-label', 'Меньше');
            const value = document.createElement('b');
            value.textContent = String(offerQty(draft, key));
            const plus = document.createElement('button');
            plus.type = 'button';
            plus.dataset.act = 'plus';
            plus.dataset.key = key;
            plus.textContent = '+';
            plus.setAttribute('aria-label', 'Больше');
            plus.disabled = offerQty(draft, key) >= have;
            const max = document.createElement('button');
            max.type = 'button';
            max.dataset.act = 'max';
            max.dataset.key = key;
            max.textContent = 'макс';
            max.className = 'wf-trade-max';
            stepper.appendChild(minus);
            stepper.appendChild(value);
            stepper.appendChild(plus);
            stepper.appendChild(max);
            row.appendChild(label);
            row.appendChild(stepper);
            mineEl.appendChild(row);
        }

        myCoinsEl.textContent = '';
        const coinsLabel = document.createElement('span');
        coinsLabel.textContent = '🪙 ' + S.trade.coins;
        const input = document.createElement('input');
        input.type = 'number';
        input.min = '0';
        input.max = String(balance);
        input.inputMode = 'numeric';
        input.value = String(draft.coins);
        input.dataset.role = 'my-coins-input';
        input.disabled = !trade || trade.state !== 'open';
        const all = document.createElement('button');
        all.type = 'button';
        all.className = 'wf-trade-max';
        all.dataset.act = 'coins-max';
        all.textContent = S.trade.all;
        all.disabled = balance <= 0 || !trade || trade.state !== 'open';
        myCoinsEl.appendChild(coinsLabel);
        myCoinsEl.appendChild(input);
        myCoinsEl.appendChild(all);
    }

    function paintTheirs() {
        theirsEl.textContent = '';
        theirsTitle.textContent = trade ? S.trade.theirs(trade.them.name) : '';
        const list = offerList(trade ? trade.them : null);
        if (!list.length) {
            const p = document.createElement('p');
            p.className = 'wf-trade-empty';
            p.textContent = S.trade.emptyTheirs;
            theirsEl.appendChild(p);
        } else {
            for (const row of list) {
                const el = document.createElement('div');
                el.className = 'wf-trade-row';
                el.textContent = `${itemMeta(row.key).icon} ${itemMeta(row.key).name} × ${row.qty}`;
                theirsEl.appendChild(el);
            }
        }
        theirCoinsEl.textContent = `🪙 ${S.trade.coins}: ${trade ? Number(trade.them.coins) || 0 : 0}`;
    }

    function paint() {
        paintStatus();
        paintMine();
        paintTheirs();
        mineTitle.textContent = S.trade.mine;
    }

    function emitOffer() {
        const key = offerKey(draft);
        if (key === lastSentKey) return;
        lastSentKey = key;
        onOffer(normalizeOffer(draft));
    }

    panel.addEventListener('click', (event) => {
        if (event.target === panel || event.target.closest('[data-role="x"]')) {
            if (trade && (trade.state === 'open' || trade.state === 'reserved')) onCancel();
            else { close(); onClose(trade ? trade.state : ''); }
            return;
        }
        if (event.target.closest('[data-role="cancel"]')) { onCancel(); return; }
        if (event.target.closest('[data-role="ready"]')) {
            onReady(Boolean(trade && trade.me && trade.me.ready));
            return;
        }
        const actBtn = event.target.closest('button[data-act]');
        if (!actBtn || !trade || trade.state !== 'open') return;
        const act = actBtn.dataset.act;
        const key = actBtn.dataset.key || '';
        if (act === 'minus') draft = setOfferQty(draft, key, offerQty(draft, key) - 1, Number(pack[key]) || 0);
        else if (act === 'plus') draft = setOfferQty(draft, key, offerQty(draft, key) + 1, Number(pack[key]) || 0);
        else if (act === 'max') draft = setOfferQty(draft, key, Number(pack[key]) || 0, Number(pack[key]) || 0);
        else if (act === 'coins-max') draft = setOfferCoins(draft, balance, balance);
        paintMine();
        emitOffer();
    });

    panel.addEventListener('input', (event) => {
        if (!event.target.matches('[data-role="my-coins-input"]')) return;
        draft = setOfferCoins(draft, event.target.value, balance);
        // Поле не перерисовываем: иначе на каждый ввод терялся бы фокус. Сервер ответит и уточнит сумму.
        emitOffer();
    });

    function openTrade(view, packItems, coins, { authoritative = true } = {}) {
        trade = view;
        pack = { ...(packItems || {}) };
        balance = Math.max(0, Number(coins) || 0);
        if (authoritative) {
            draft = normalizeOffer(view && view.me);
            lastSentKey = offerKey(draft);
        }
        if (!open) {
            open = true;
            panel.classList.add('is-open');
            panel.setAttribute('aria-hidden', 'false');
            document.documentElement.dataset.wfModal = 'trade';
        }
        paint();
    }

    function apply(view, { authoritative = false, packItems = null, coins = null } = {}) {
        if (!view) return;
        const hadFocus = panel.contains(document.activeElement) && document.activeElement.matches('[data-role="my-coins-input"]');
        trade = view;
        if (packItems) pack = { ...packItems };
        if (coins !== null && coins !== undefined) balance = Math.max(0, Number(coins) || 0);
        if (authoritative) {
            draft = normalizeOffer(view.me);
            lastSentKey = offerKey(draft);
        }
        paint();
        if (hadFocus) $('my-coins-input').focus();
    }

    function close() {
        if (!open) return;
        open = false;
        panel.classList.remove('is-open');
        panel.setAttribute('aria-hidden', 'true');
        if (document.documentElement.dataset.wfModal === 'trade') delete document.documentElement.dataset.wfModal;
    }

    return {
        open: openTrade,
        apply,
        close,
        setStatus(text, kind) { statusEl.textContent = text || ''; statusEl.dataset.kind = kind || ''; },
        get isOpen() { return open; },
        get trade() { return trade; },
        dispose() { close(); panel.remove(); },
    };
}
