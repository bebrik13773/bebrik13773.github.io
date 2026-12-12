import { S } from './strings.ru.js';
import { mergeChat, chatCursor, cleanChatText, chatUnread, chatClock, chatCounter, CHAT_MAX_LEN } from './chat-logic.js';

// Панель общего чата города (ДЛ-22). Только показывает сообщения и сообщает о действиях игрока;
// текст проверяет сервер (фильтр, мут, лимиты), а панель не даёт отправить пустое и следит за длиной.
export function createChatUi({
    selfPid = 0,
    maxLen = CHAT_MAX_LEN,
    onSend = () => {},
    onReport = () => {},
    onWrite = () => {},
    onOpen = () => {},
    onClose = () => {},
    onUnread = () => {},
    onRefresh = () => {},
} = {}) {
    const panel = document.createElement('section');
    panel.className = 'wf-chat';
    panel.id = 'wfChat';
    panel.setAttribute('aria-hidden', 'true');
    panel.innerHTML = [
        '<div class="wf-chat-box" role="dialog" aria-modal="true" aria-label="' + S.chat.title + '">',
        '<div class="wf-chat-head">',
        '<b>💬 ' + S.chat.title + '</b>',
        '<span class="wf-chat-status" data-role="status"></span>',
        '<button type="button" class="wf-iconbtn" data-role="close" aria-label="' + S.chat.close + '">✕</button>',
        '</div>',
        '<div class="wf-chat-log" data-role="log" aria-live="polite"></div>',
        '<div class="wf-chat-pick" data-role="pick" hidden></div>',
        '<form class="wf-chat-form" data-role="form">',
        '<textarea data-role="input" rows="1" maxlength="' + maxLen + '" placeholder="' + S.chat.placeholder + '" aria-label="' + S.chat.placeholder + '"></textarea>',
        '<span class="wf-chat-count" data-role="count">0/' + maxLen + '</span>',
        '<button type="submit" class="wf-btn" data-role="send">' + S.chat.send + '</button>',
        '</form>',
        '</div>',
    ].join('');
    document.body.appendChild(panel);

    const log = panel.querySelector('[data-role="log"]');
    const pick = panel.querySelector('[data-role="pick"]');
    const form = panel.querySelector('[data-role="form"]');
    const input = panel.querySelector('[data-role="input"]');
    const count = panel.querySelector('[data-role="count"]');
    const sendBtn = panel.querySelector('[data-role="send"]');
    const statusEl = panel.querySelector('[data-role="status"]');

    let messages = [];
    let cursor = 0;
    let seenCursor = 0;
    let open = false;
    let sending = false;
    let pickedId = 0;

    function paintBadge() {
        onUnread(chatUnread(messages, seenCursor, selfPid));
    }

    function nearBottom() {
        return log.scrollHeight - log.scrollTop - log.clientHeight < 48;
    }

    function paint() {
        const stick = !open || nearBottom();
        log.textContent = '';
        if (!messages.length) {
            const empty = document.createElement('p');
            empty.className = 'wf-chat-empty';
            empty.textContent = S.chat.empty;
            log.appendChild(empty);
        }
        for (const msg of messages) {
            const row = document.createElement('div');
            row.className = 'wf-chat-msg';
            row.dataset.id = String(msg.id);
            if (msg.pid === Number(selfPid)) row.classList.add('is-own');
            if (msg.id === pickedId) row.classList.add('is-picked');

            const meta = document.createElement('div');
            meta.className = 'wf-chat-meta';
            const who = document.createElement('button');
            who.type = 'button';
            who.className = 'wf-chat-name';
            who.dataset.role = 'name';
            who.dataset.pid = String(msg.pid);
            who.dataset.name = msg.name;
            who.textContent = msg.pid === Number(selfPid) ? S.chat.you : msg.name;
            if (msg.pid !== Number(selfPid) && msg.pid > 0) who.title = S.chat.write;
            const time = document.createElement('time');
            time.textContent = chatClock(msg.ts);
            meta.appendChild(who);
            meta.appendChild(time);

            const text = document.createElement('div');
            text.className = 'wf-chat-text';
            text.textContent = msg.text;

            row.appendChild(meta);
            row.appendChild(text);
            log.appendChild(row);
        }
        if (stick) log.scrollTop = log.scrollHeight;
        paintBadge();
    }

    function clearPick() {
        pickedId = 0;
        pick.hidden = true;
        pick.textContent = '';
        panel.querySelectorAll('.wf-chat-msg.is-picked').forEach((el) => el.classList.remove('is-picked'));
    }

    function button(label, role, cls) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = cls || 'wf-btn is-ghost';
        b.dataset.role = role;
        b.textContent = label;
        return b;
    }

    /** Действия над чужим сообщением: написать автору или пожаловаться. */
    function showPick(msg) {
        pickedId = msg.id;
        pick.hidden = false;
        pick.textContent = '';
        const name = document.createElement('span');
        name.className = 'wf-chat-pick-name';
        name.textContent = msg.name;
        pick.appendChild(name);
        pick.appendChild(button(S.chat.write, 'write'));
        pick.appendChild(button(S.chat.report, 'report'));
        pick.appendChild(button(S.chat.cancel, 'cancel', 'wf-btn is-ghost'));
        panel.querySelectorAll('.wf-chat-msg').forEach((el) => el.classList.toggle('is-picked', Number(el.dataset.id) === msg.id));
    }

    /** Жалоба: причина необязательна, пустая уйдёт как «без причины». */
    function showReport(msg) {
        pickedId = msg.id;
        pick.hidden = false;
        pick.textContent = '';
        const label = document.createElement('span');
        label.className = 'wf-chat-pick-name';
        label.textContent = S.chat.reportAbout(msg.name);
        const reason = document.createElement('input');
        reason.type = 'text';
        reason.maxLength = 300;
        reason.placeholder = S.chat.reportPlaceholder;
        reason.className = 'wf-chat-reason';
        reason.dataset.role = 'reason';
        pick.appendChild(label);
        pick.appendChild(reason);
        pick.appendChild(button(S.chat.reportSend, 'report-send'));
        pick.appendChild(button(S.chat.cancel, 'cancel', 'wf-btn is-ghost'));
        reason.focus();
    }

    function setStatus(text, isError) {
        statusEl.textContent = text || '';
        statusEl.classList.toggle('is-error', Boolean(isError));
    }

    function setSending(value) {
        sending = Boolean(value);
        sendBtn.disabled = sending;
        sendBtn.textContent = sending ? S.chat.sending : S.chat.send;
    }

    function markSeen() {
        seenCursor = cursor;
        paintBadge();
    }

    function receive(block, { markRead = false } = {}) {
        if (!block || !Array.isArray(block.list)) return;
        const before = messages.length;
        messages = mergeChat(messages, block.list);
        cursor = chatCursor(messages, Math.max(cursor, Number(block.cursor) || 0));
        if (open || markRead || before === 0) seenCursor = cursor;
        paint();
    }

    function sent(message) {
        if (message) {
            messages = mergeChat(messages, [message]);
            cursor = chatCursor(messages, cursor);
            seenCursor = cursor;
        }
        setSending(false);
        setStatus('');
        if (message) paint();
    }

    function fail(error, text) {
        setSending(false);
        const map = {
            too_fast: S.chat.tooFast,
            rate_limited: S.chat.tooFast,
            forbidden: S.chat.muted,
            unauthorized: S.net.unauthorized,
            network: S.chat.error,
        };
        setStatus(map[error] || text || S.chat.error, true);
    }

    function openPanel() {
        if (open) return;
        open = true;
        panel.classList.add('is-open');
        panel.setAttribute('aria-hidden', 'false');
        document.documentElement.dataset.wfModal = 'chat';
        markSeen();
        paint();
        if (onOpen) onOpen();
        input.focus();
    }

    function close() {
        if (!open) return;
        open = false;
        clearPick();
        setStatus('');
        panel.classList.remove('is-open');
        panel.setAttribute('aria-hidden', 'true');
        if (document.documentElement.dataset.wfModal === 'chat') delete document.documentElement.dataset.wfModal;
        if (onClose) onClose();
    }

    panel.addEventListener('click', (event) => {
        if (event.target === panel || event.target.closest('[data-role="close"]')) { close(); return; }

        const nameBtn = event.target.closest('[data-role="name"]');
        if (nameBtn) {
            const pid = Number(nameBtn.dataset.pid) || 0;
            if (pid > 0 && pid !== Number(selfPid)) onWrite(pid, nameBtn.dataset.name || '');
            return;
        }

        const row = event.target.closest('.wf-chat-msg');
        if (row) {
            const msg = messages.find((m) => m.id === Number(row.dataset.id));
            if (!msg || msg.pid === Number(selfPid) || msg.pid <= 0) return;
            if (pickedId === msg.id) { clearPick(); return; }
            showPick(msg);
            return;
        }

        if (event.target.closest('[data-role="cancel"]')) { clearPick(); return; }
        if (event.target.closest('[data-role="write"]')) {
            const msg = messages.find((m) => m.id === pickedId);
            clearPick();
            if (msg) onWrite(msg.pid, msg.name);
            return;
        }
        if (event.target.closest('[data-role="report"]')) {
            const msg = messages.find((m) => m.id === pickedId);
            if (msg) showReport(msg);
            return;
        }
        if (event.target.closest('[data-role="report-send"]')) {
            const reason = panel.querySelector('[data-role="reason"]');
            const id = pickedId;
            clearPick();
            onReport(id, reason ? reason.value.slice(0, 300) : '');
        }
    });

    form.addEventListener('submit', (event) => {
        event.preventDefault();
        if (sending) return;
        const r = cleanChatText(input.value, maxLen);
        if (!r.ok) {
            setStatus(S.chat.emptyInput, true);
            input.focus();
            return;
        }
        if (r.trimmed) input.value = r.text;
        setSending(true);
        setStatus('');
        onSend(r.text);
    });

    input.addEventListener('input', () => {
        count.textContent = chatCounter(input.value, maxLen);
    });
    input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
            event.preventDefault();
            form.dispatchEvent(new Event('submit', { cancelable: true }));
        }
    });

    return {
        open: openPanel,
        close,
        toggle() { if (open) close(); else openPanel(); },
        receive,
        sent,
        fail,
        setStatus,
        markSeen,
        refresh() { if (onRefresh) onRefresh(); },
        get isOpen() { return open; },
        get unread() { return chatUnread(messages, seenCursor, selfPid); },
        get cursor() { return cursor; },
        get list() { return messages.slice(); },
        dispose() { close(); panel.remove(); },
    };
}
