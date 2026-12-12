import { S } from './strings.ru.js';

// Меню чужого игрока (ДЛ-22): тап по бобру открывает «Написать» и «Обмен».
// Обмен доступен только рядом (10 м); окончательную проверку всё равно делает сервер.
export const TRADE_RADIUS_M = 10;

export function createPlayerMenu({ onWrite = () => {}, onTrade = () => {} } = {}) {
    const panel = document.createElement('section');
    panel.className = 'wf-player-menu';
    panel.id = 'wfPlayerMenu';
    panel.setAttribute('aria-hidden', 'true');
    panel.innerHTML = [
        '<div class="wf-player-box" role="dialog" aria-modal="true" aria-label="' + S.playerMenu.trade + '">',
        '<div class="wf-player-head"><b data-role="name"></b><button type="button" class="wf-iconbtn" data-role="close" aria-label="' + S.playerMenu.close + '">✕</button></div>',
        '<p class="wf-player-dist" data-role="dist"></p>',
        '<div class="wf-player-actions">',
        '<button type="button" class="wf-btn" data-role="write">💬 ' + S.playerMenu.write + '</button>',
        '<button type="button" class="wf-btn" data-role="trade">🤝 ' + S.playerMenu.trade + '</button>',
        '</div>',
        '</div>',
    ].join('');
    document.body.appendChild(panel);

    const nameEl = panel.querySelector('[data-role="name"]');
    const distEl = panel.querySelector('[data-role="dist"]');
    const tradeBtn = panel.querySelector('[data-role="trade"]');
    let open = false;
    let current = null;

    function close() {
        if (!open) return;
        open = false;
        current = null;
        panel.classList.remove('is-open');
        panel.setAttribute('aria-hidden', 'true');
        if (document.documentElement.dataset.wfModal === 'player') delete document.documentElement.dataset.wfModal;
    }

    function openMenu(player) {
        const p = player || {};
        const pid = Number(p.pid) || 0;
        if (!pid) return;
        const distance = Number(p.distance);
        current = { pid, name: String(p.name || 'Игрок'), distance: Number.isFinite(distance) ? distance : null };
        nameEl.textContent = S.playerMenu.title(current.name);
        const far = current.distance !== null && current.distance > TRADE_RADIUS_M;
        distEl.textContent = current.distance !== null ? (far ? S.playerMenu.far : `${Math.round(current.distance)} м`) : '';
        tradeBtn.disabled = far;
        if (!open) {
            open = true;
            panel.classList.add('is-open');
            panel.setAttribute('aria-hidden', 'false');
            document.documentElement.dataset.wfModal = 'player';
        }
    }

    panel.addEventListener('click', (event) => {
        if (event.target === panel || event.target.closest('[data-role="close"]')) { close(); return; }
        if (event.target.closest('[data-role="write"]')) {
            const p = current;
            close();
            if (p) onWrite(p.pid, p.name);
            return;
        }
        if (event.target.closest('[data-role="trade"]')) {
            const p = current;
            close();
            if (p) onTrade(p.pid, p.name);
        }
    });

    return {
        open: openMenu,
        close,
        get isOpen() { return open; },
        get player() { return current; },
        dispose() { close(); panel.remove(); },
    };
}
