import test from 'node:test';
import assert from 'node:assert/strict';
import { apiCall } from '../src/net/api.js';

function fakeFetch(seen, payload = { ok: true, data: { done: true } }) {
    return async (url, init) => {
        seen.push({ url, init });
        return { status: 200, json: async () => payload };
    };
}

test('api: параметры запроса собираются из объекта и строки', async () => {
    const seen = [];
    const res = await apiCall('chat', { query: { after: 5, empty: '', skip: null }, fetchImpl: fakeFetch(seen) });
    assert.equal(res.ok, true);
    assert.equal(res.data.done, true);
    assert.ok(seen[0].url.endsWith('chat.php?after=5'), seen[0].url);

    await apiCall('chat', { query: '?after=0&limit=60', fetchImpl: fakeFetch(seen) });
    assert.ok(seen[1].url.endsWith('chat.php?after=0&limit=60'), seen[1].url);

    await apiCall('trade', { method: 'POST', body: { op: 'get', id: 1 }, fetchImpl: fakeFetch(seen) });
    assert.equal(seen[2].url.includes('?'), false);
    assert.equal(seen[2].init.headers['Content-Type'], 'application/json');
    assert.equal(seen[2].init.body, JSON.stringify({ op: 'get', id: 1 }));
});

test('api: ошибка сервера и битый ответ не бросают исключение', async () => {
    const seen = [];
    const fail = await apiCall('chat', { fetchImpl: fakeFetch(seen, { ok: false, error: 'forbidden', message: 'Нельзя' }) });
    assert.deepEqual({ ok: fail.ok, error: fail.error, message: fail.message }, { ok: false, error: 'forbidden', message: 'Нельзя' });

    const bad = await apiCall('chat', { fetchImpl: async () => ({ status: 500, json: async () => { throw new Error('no json'); } }) });
    assert.equal(bad.ok, false);
    assert.equal(bad.error, 'bad_response');
    assert.equal(bad.status, 500);
});
