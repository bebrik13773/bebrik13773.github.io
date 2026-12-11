import test from 'node:test';
import assert from 'node:assert/strict';
import { createChangeFeed, normalizeChangeBox, sameChangeBox } from '../src/net/changes.js';

test('рамка чанков: целые, порядок краёв, мусор отбрасывается', () => {
    assert.deepEqual(normalizeChangeBox([3.9, -2.1, 1, 0]), [1, -3, 3, 0]);
    assert.deepEqual(normalizeChangeBox([0, 0, 1, 1]), [0, 0, 1, 1]);
    assert.equal(normalizeChangeBox(null), null);
    assert.equal(normalizeChangeBox([0, 0, 1]), null);
    assert.equal(normalizeChangeBox([0, 0, 1, 'x']), null);
    assert.equal(sameChangeBox([0, 0, 1, 1], [0, 0, 1, 1]), true);
    assert.equal(sameChangeBox([0, 0, 1, 1], [0, 0, 2, 1]), false);
});

test('поток: на входе снимок начинается с changes_cursor, живой курсор не отстаёт', () => {
    const feed = createChangeFeed({ cursor: 7 });
    assert.deepEqual(feed.request([0, 0, 2, 2]), { cursor: 7, box: [0, 0, 2, 2], box_cursor: 7 });
    assert.equal(feed.cursor, 7);
    assert.equal(feed.boxCursor, 7);
    assert.equal(feed.box.join(','), '0,0,2,2');
});

test('поток: та же рамка сохраняет снимок, новая рамка начинает снимок с нуля', () => {
    const feed = createChangeFeed({ cursor: 10 });
    feed.request([0, 0, 3, 3]);
    assert.deepEqual(feed.apply({ cursor: 14, box_cursor: 12, list: [{ id: 14 }], box_list: [{ id: 12 }] }), {
        list: [{ id: 14 }], boxList: [{ id: 12 }], more: false, boxMore: false,
    });
    assert.equal(feed.cursor, 14);
    assert.equal(feed.boxCursor, 12);
    assert.deepEqual(feed.request([0, 0, 3, 3]), { cursor: 14, box: [0, 0, 3, 3], box_cursor: 12 });
    assert.deepEqual(feed.request([1, 0, 4, 3]), { cursor: 14, box: [1, 0, 4, 3], box_cursor: 0 });
});

test('поток: курсоры только растут, пустой и битый ответ безопасны', () => {
    const feed = createChangeFeed({ cursor: 5 });
    feed.request([0, 0, 2, 2]);
    feed.apply({ cursor: 9, box_cursor: 8, list: [], box_list: [] });
    feed.apply({ cursor: 3, box_cursor: 1 });
    feed.apply(null);
    assert.equal(feed.cursor, 9);
    assert.equal(feed.boxCursor, 8);
    assert.deepEqual(feed.apply({}), { list: [], boxList: [], more: false, boxMore: false });
    feed.apply({ cursor: 12, box_cursor: 12, list: [{ id: 12 }], box_list: [{ id: 11 }], more: true, box_more: true });
    assert.equal(feed.cursor, 12);
    assert.equal(feed.boxCursor, 12);
});

test('поток: без рамки (мир ещё не готов) шлёт только курсоры', () => {
    const feed = createChangeFeed({ cursor: 3 });
    assert.deepEqual(feed.request(null), { cursor: 3, box_cursor: 3 });
    assert.deepEqual(feed.request([1, 2]), { cursor: 3, box_cursor: 3 });
});
