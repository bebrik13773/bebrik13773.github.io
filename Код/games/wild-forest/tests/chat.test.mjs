import test from 'node:test';
import assert from 'node:assert/strict';
import {
    normalizeChatMessage, mergeChat, chatCursor, cleanChatText, chatUnread, chatClock, chatCounter, CHAT_KEEP, CHAT_MAX_LEN,
} from '../src/ui/chat-logic.js';
import { createActionQueue } from '../src/net/queue.js';
import { createSync } from '../src/net/sync.js';

test('чат: запись сервера приводится к безопасному виду', () => {
    assert.equal(normalizeChatMessage(null), null);
    assert.equal(normalizeChatMessage({ id: 0, text: 'x' }), null);
    assert.deepEqual(normalizeChatMessage({ id: '7', pid: '3', name: 'Дом', text: 'Привет', ts: '100' }), {
        id: 7, pid: 3, name: 'Дом', text: 'Привет', ts: 100,
    });
    assert.equal(normalizeChatMessage({ id: 2, text: 'x'.repeat(400) }).text.length, CHAT_MAX_LEN);
});

test('чат: слияние без дублей и старые вытесняются', () => {
    const first = [{ id: 2, text: 'b' }, { id: 1, text: 'a' }];
    const second = [{ id: 3, text: 'c' }, { id: 2, text: 'b2' }];
    const merged = mergeChat(first, second);
    assert.deepEqual(merged.map((m) => m.id), [1, 2, 3]);
    assert.equal(merged.find((m) => m.id === 2).text, 'b2');
    const many = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, text: String(i) }));
    assert.deepEqual(mergeChat([], many, 3).map((m) => m.id), [8, 9, 10]);
    assert.equal(CHAT_KEEP >= 60, true);
});

test('чат: курсор это наибольший id', () => {
    assert.equal(chatCursor([], 4), 4);
    assert.equal(chatCursor([{ id: 3 }, { id: 9 }, { id: 5 }], 0), 9);
    assert.equal(chatCursor([{ id: 3 }], 40), 40);
});

test('чат: текст чистится и режется по длине', () => {
    assert.deepEqual(cleanChatText('  привет \n  лес  '), { ok: true, text: 'привет лес', trimmed: false });
    assert.equal(cleanChatText('   ').ok, false);
    assert.equal(cleanChatText('', 300).error, 'empty');
    const long = cleanChatText('a'.repeat(10), 5);
    assert.equal(long.text, 'aaaaa');
    assert.equal(long.trimmed, true);
    assert.equal(chatCounter('abc', 300), '3/300');
    assert.equal(chatCounter('abcdef', 3), '3/3');
});

test('чат: непрочитанные считаются без своих сообщений', () => {
    const list = [{ id: 1, pid: 5 }, { id: 2, pid: 7 }, { id: 3, pid: 5 }, { id: 4, pid: 7 }];
    assert.equal(chatUnread(list, 0, 5), 2);
    assert.equal(chatUnread(list, 2, 5), 1);
    assert.equal(chatUnread(list, 4, 5), 0);
});

test('чат: время сообщения в местных часах', () => {
    assert.equal(chatClock(0), '');
    const ts = Math.floor(new Date(2026, 0, 2, 9, 5, 0).getTime() / 1000);
    assert.equal(chatClock(ts), '09:05');
});

function harness() {
    const calls = [];
    const events = { chat: [] };
    const sync = createSync({
        call: async (name, opts) => {
            calls.push({ name, body: opts.body });
            return { ok: true, data: { results: [], state: {}, next_sync_ms: 8000, server_ms: 1500 } };
        },
        queue: createActionQueue(0),
        getPos: () => ({ x: 1, z: 2, ry: 0 }),
        getChat: () => 17,
        onChat: (block) => events.chat.push(block),
        setTimer: () => 1,
        clearTimer: () => {},
        now: () => 1000,
    });
    return { sync, calls, events };
}

test('чат: sync присылает курсор и отдаёт блок чата', async () => {
    const h = harness();
    h.sync.start(0);
    await h.sync.flush();
    assert.equal(h.calls[0].body.chat, 17);

    const chat = { cursor: 19, list: [{ id: 18, pid: 2, name: 'Дом', text: 'Привет', ts: 100 }, { id: 19, pid: 3, name: 'Лес', text: 'Ага', ts: 101 }] };
    const h2 = createSync({
        call: async () => ({ ok: true, data: { results: [], state: {}, next_sync_ms: 8000, server_ms: 1500, chat } }),
        queue: createActionQueue(0),
        getPos: () => ({ x: 1, z: 2, ry: 0 }),
        getChat: () => 17,
        onChat: (block) => h.events.chat.push(block),
        setTimer: () => 1,
        clearTimer: () => {},
        now: () => 1000,
    });
    h2.start(0);
    await h2.flush();
    assert.deepEqual(h.events.chat[0], chat);
});

test('чат: без getChat курсор в sync не уходит', async () => {
    const calls = [];
    const sync = createSync({
        call: async (name, opts) => { calls.push({ name, body: opts.body }); return { ok: true, data: { results: [], state: {}, next_sync_ms: 8000 } }; },
        queue: createActionQueue(0),
        getPos: () => ({ x: 1, z: 2, ry: 0 }),
        setTimer: () => 1,
        clearTimer: () => {},
    });
    sync.start(0);
    await sync.flush();
    assert.equal(Object.prototype.hasOwnProperty.call(calls[0].body, 'chat'), false);
});
