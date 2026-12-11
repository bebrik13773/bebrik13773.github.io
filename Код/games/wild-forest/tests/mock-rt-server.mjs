// Mock realtime-сервера для тестов клиента (РТ-04): настоящий Hub из realtime/lib, но без сети.
// Подменяет WebSocket: клиент думает, что говорит по wss, а сообщения идут в Hub и обратно.
// Общий для тестов РТ-03 и РТ-04: сеть, таймеры и часы снаружи, поэтому всё детерминировано.
import { Hub } from '../../../../realtime/lib/hub.js';
import { PROTO, encodeCtl } from '../../../../realtime/lib/proto.js';
import { decodePos } from '../../../../realtime/lib/snapshot.js';

/** pid из токена: последняя группа цифр, иначе следующий по порядку. */
function tokenPid(token) {
    const m = /(\d+)(?!.*\d)/.exec(String(token || ''));
    return m ? Number(m[1]) : 0;
}

export function createMockRt({ now = () => Date.now(), profiles = {}, receipt = null, hubOpts = {}, relayAccept = null } = {}) {
    const hub = new Hub({
        receipt: receipt || ((fields) => `rcp.${fields.k}.${fields.pid}.${fields.d ? fields.d.x + ',' + fields.d.z : ''}`),
        ...hubOpts,
    });
    const sockets = new Set();
    const authMessages = [];
    const relayMessages = [];
    let autoPid = 100;

    const server = {
        hub,
        sockets,
        authMessages,
        relayMessages,
        profiles,
        get players() { return [...hub.players.values()]; },
        tick() { hub.tick(now()); },
        /** Разослать изменения мира как сервер после проверки relay (РТ-07). */
        pushChanges(list, authorPid = 0) { return hub.broadcastChanges(list, authorPid); },
        /** Подключить клиента как соседа и войти. Возвращает сокет; токен должен содержать pid. */
        async join(pid, profile = {}) {
            const sock = new MockWebSocket('wss://mock/');
            await Promise.resolve();
            profiles[pid] = profile;
            sock.send(encodeCtl({ t: 'auth', tok: `tok-${pid}` }));
            return sock;
        },
        _profile(pid) {
            const p = profiles[pid] || {};
            return { nm: p.nm || `Бобёр ${pid}`, vn: p.vn || 'Тест', lv: p.lv || 3, sk: p.sk || 'default', vmax: p.vmax || 4.6, mu: 0, fl: 0 };
        },
        _message(sock, m) {
            if (!m || typeof m !== 'object') return;
            if (m.t === 'auth') {
                authMessages.push({ tok: m.tok, pid: sock._pid || 0 });
                if (typeof m.tok !== 'string' || !m.tok || m.tok.length > 4096) {
                    sock._sendJson({ t: 'err', code: 'bad_token' });
                    sock.close(4001, 'bad_token');
                    return;
                }
                const pid = sock._pid || tokenPid(m.tok) || autoPid++;
                sock._pid = pid;
                const profile = server._profile(pid);
                if (sock._player) hub.refresh(sock._player, profile);
                else sock._player = hub.join(sock._conn, pid, profile, now());
                sock._sendJson({
                    t: 'auth_ok', pid, exp: Math.floor(now() / 1000) + 600, kid: 'r1',
                    id: sock._player.id, server_ts: now(), tick_ms: 200, full_ms: 2000, max_n: 20, cp_s: hub.cpIntervalMs / 1000,
                });
                return;
            }
            if (m.t === 'ping') {
                sock._sendJson({ t: 'pong', c: m.c === undefined ? null : m.c, server_ts: now() });
                return;
            }
            if (m.t === 'emo' && sock._player) {
                if (hub.onEmoji(sock._player, m.e, now()) === 'rate') sock._sendJson({ t: 'err', code: 'rate', why: 'emo' });
                return;
            }
            if (m.t === 'relay') {
                if (!sock._player) { sock._sendJson({ t: 'err', code: 'bad_token', why: 'relay' }); return; }
                relayMessages.push({ tok: m.tok, pid: sock._pid });
                let list = null;
                if (relayAccept) list = relayAccept(m.tok, sock._pid);
                else {
                    try {
                        const parsed = JSON.parse(m.tok);
                        if (Array.isArray(parsed)) list = parsed;
                    } catch (e) { /* не наш тестовый токен */ }
                }
                if (!Array.isArray(list) || !list.length) { sock._sendJson({ t: 'err', code: 'bad_token', why: 'relay' }); return; }
                hub.broadcastChanges(list, sock._pid);
            }
        },
        _binary(sock, data) {
            if (!sock._player) return;
            const pos = decodePos(data);
            if (pos) hub.onPos(sock._player, pos, now());
        },
    };

    class MockWebSocket {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;

        constructor(url) {
            this.url = String(url || '');
            this.readyState = 0;
            this.binaryType = 'blob';
            this.onopen = null;
            this.onmessage = null;
            this.onclose = null;
            this.onerror = null;
            this.sent = [];
            this._pid = 0;
            this._player = null;
            this._conn = {
                sendJson: (msg) => this._deliver(encodeCtl(msg)),
                sendBin: (bytes) => this._deliver(bytes),
                buffered: () => 0,
                close: (code, reason) => this.close(code, reason),
            };
            sockets.add(this);
            // Настоящий WebSocket открывается асинхронно: клиент успевает повесить обработчики.
            queueMicrotask(() => {
                if (this.readyState !== 0) return;
                this.readyState = 1;
                this._sendJson({ t: 'hello', build: 'mock', server_ts: now(), proto: PROTO, auth: true });
                if (this.onopen) this.onopen({});
            });
        }

        _sendJson(msg) { this._deliver(encodeCtl(msg)); }

        _deliver(data) {
            if (this.readyState !== 1 || typeof this.onmessage !== 'function') return;
            this.onmessage({ data });
        }

        send(data) {
            if (this.readyState !== 1) return;
            this.sent.push(data);
            if (typeof data === 'string') {
                let m = null;
                try { m = JSON.parse(data); } catch (e) { return; }
                server._message(this, m);
            } else {
                server._binary(this, data);
            }
        }

        close(code = 1000, reason = '') {
            if (this.readyState === 3) return;
            this.readyState = 3;
            sockets.delete(this);
            if (this._player) { hub.leave(this._player); this._player = null; }
            if (typeof this.onclose === 'function') this.onclose({ code, reason });
        }
    }

    server.WebSocket = MockWebSocket;
    return server;
}
