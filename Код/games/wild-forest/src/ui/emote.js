import { EMO } from '../shared/rt-proto.js';
import { S } from './strings.ru.js';

// Выбор эмоции (ДЛ-20): шесть жестов без текста, поэтому модерация не нужна.
// Окно маленькое, над хотбаром; выбор сразу уходит в ближайший sync и живёт несколько секунд.
const ICONS = Object.freeze({ wave: '👋', axe: '🪓', heart: '❤️', fire: '🔥', shake: '🙅', laugh: '😄' });

export function createEmoteUi({ onPick = () => {}, onOpen = () => {}, onClose = () => {} } = {}) {
    const panel = document.createElement('section');
    panel.className = 'wf-emote';
    panel.id = 'wfEmote';
    panel.setAttribute('aria-hidden', 'true');
    panel.innerHTML = [
        '<div class="wf-emote-box" role="dialog" aria-modal="true" aria-label="' + S.emote.title + '">',
        '<div class="wf-emote-head"><b>' + S.emote.title + '</b><button type="button" class="wf-iconbtn" data-role="close" aria-label="' + S.map.close + '">✕</button></div>',
        '<div class="wf-emote-list">',
        ...EMO.map((id) => '<button type="button" class="wf-emote-btn" data-emote="' + id + '" aria-label="' + (S.emote.names[id] || id) + '"><span aria-hidden="true">' + (ICONS[id] || '🙂') + '</span><small>' + (S.emote.names[id] || id) + '</small></button>'),
        '</div>',
        '</div>',
    ].join('');
    document.body.appendChild(panel);
    let open = false;

    function close() {
        if (!open) return;
        open = false;
        panel.classList.remove('is-open');
        panel.setAttribute('aria-hidden', 'true');
        if (document.documentElement.dataset.wfModal === 'emote') delete document.documentElement.dataset.wfModal;
        onClose();
    }

    function openPanel() {
        if (open) return;
        open = true;
        panel.classList.add('is-open');
        panel.setAttribute('aria-hidden', 'false');
        document.documentElement.dataset.wfModal = 'emote';
        onOpen();
    }

    panel.addEventListener('click', (event) => {
        if (event.target === panel || event.target.closest('[data-role="close"]')) { close(); return; }
        const btn = event.target.closest('button[data-emote]');
        if (!btn) return;
        const id = btn.dataset.emote;
        close();
        onPick(id);
    });

    return {
        open: openPanel,
        close,
        toggle() { if (open) close(); else openPanel(); },
        get isOpen() { return open; },
        dispose() { close(); panel.remove(); },
    };
}
