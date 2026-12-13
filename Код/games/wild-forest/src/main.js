import { STATES, CHAT_POLL_MS, CHAT_POLL_RT_MS, TRADE_POLL_MS, TRADE_POLL_RT_MS } from './config.js';
import { renderBuildId, startAutoUpdate } from './update.js';
import { createQualityController, lowerQuality, shouldSuggestLower, getPreset } from './core/quality.js';
import { createRendererHost, detectWebGL } from './core/renderer.js';
import { createLoop } from './core/loop.js';
import { createFpsMeter } from './core/fps.js';
import { createWorldScene } from './world/scene.js';
import { loadWorldGen } from './world/gen.js';
import { installInput } from './core/input.js';
import { checkTrack } from './shared/formulas.js';
import { tokenPayload } from './shared/rt-proto.js';
import { openSession, createActionQueue, createSync, createChangeFeed, createRtClient, apiCall, applyLightState, startFromState, RT_RENDER_DELAY_MS, RT_LOST_MS, RT_EXTRAPOLATE_MS, RT_EMOTE_MS } from './net/index.js';
import { createLoadingScreen } from './ui/loading.js';
import { createNotice } from './ui/notice.js';
import { createErrorUi } from './ui/errors.js';
import { createSettingsUi } from './ui/settings.js';
import { createBetaNotice } from './ui/beta.js';
import { createDebugPanel, isDebugMode } from './ui/debug.js';
import { createHud } from './ui/hud.js';
import { createNotifyCenter } from './ui/notify-center.js';
import { createInventory } from './ui/inventory.js';
import { createDialog } from './ui/dialog.js';
import { createChopBar } from './ui/chop-bar.js';
import { createChopFlow } from './world/chop-flow.js';
import { logClient } from './net/clientlog.js';
import { createUprootFlow } from './world/uproot-flow.js';
import { createEnergyFlow } from './world/energy-flow.js';
import { createPackFlow } from './world/pack-flow.js';
import { createCrateFlow } from './world/crate-flow.js';
import { createCrateUi } from './ui/crate-ui.js';
import { createBenchUi } from './ui/bench-ui.js';
import { createBenchFlow } from './world/bench-flow.js';
import { createBuildingMenuUi } from './ui/building-menu-ui.js';
import { createBuildFlow, fixedCircles } from './world/build-flow.js';
import { createBuildUi } from './ui/build-ui.js';
import { createGardenUi } from './ui/garden-ui.js';
import { createGardenFlow } from './world/garden-flow.js';
import { applyWorldChanges, createChangeSeen } from './world/world-changes.js';
import { createTutorHint } from './ui/tutor-hint.js';
import { createTutorialFlow } from './world/tutorial-flow.js';
import { createPresence, mergeFrames } from './shared/presence.js';
import { createOthers } from './entities/others.js';
import { createOtherVillages } from './world/other-villages.js';
import { createMapUi } from './ui/map.js';
import { createEmoteUi } from './ui/emote.js';
import { createChatUi } from './ui/chat-ui.js';
import { createPlayerMenu } from './ui/player-menu.js';
import { createTradeUi } from './ui/trade-ui.js';
import { normalizeOffer } from './ui/trade-logic.js';
import { S } from './ui/strings.ru.js';

window.__wfBooted = true;

let state = STATES.LOADING;
const setState = (next) => { state = next; document.documentElement.dataset.wfState = next; };
setState(STATES.LOADING);

const notice = createNotice();
const errors = createErrorUi({ notice, onFatal: () => { setState(STATES.ERROR); loop && loop.stop(); } });
errors.install();

const loading = createLoadingScreen();
const beta = createBetaNotice();
let loop = null;

// Версия билда и автообновление по SHA (ДЛ-02).
const buildEl = document.getElementById('wfBuild');
const statusEl = document.getElementById('wfStatus');
renderBuildId(buildEl, statusEl);
startAutoUpdate(buildEl, statusEl);

async function boot() {
    loading.step('code');

    if (!detectWebGL()) {
        loading.hide();
        errors.noWebGL();
        return;
    }

    const quality = createQualityController();
    const stage = document.getElementById('wfStage');
    const fps = createFpsMeter();
    let contextTimer = 0;
    let loseExt = null;
    let world = null;

    const host = createRendererHost({
        container: stage,
        onContextLost() {
            if (loop) loop.pause('context');
            notice.show({ text: 'Графика приостановлена, пробуем восстановить…', ttlMs: 0 });
            contextTimer = setTimeout(() => {
                errors.showFatal({
                    heading: 'Графика пропала',
                    message: 'Устройство не вернуло 3D-контекст. Перезагрузи страницу.',
                });
            }, 6000);
        },
        onContextRestored() {
            clearTimeout(contextTimer);
            notice.close();
            host.resize();
            if (loop) loop.resume('context');
        },
    });

    // Сессия с сервером идёт параллельно с загрузкой мира: health → state → join.
    const sessionPromise = openSession();
    let wg = null;
    try {
        wg = await loadWorldGen();
    } catch (error) {
        loading.hide();
        errors.showFatal({
            heading: 'Не загрузился мир',
            message: 'Не удалось загрузить данные леса. Проверь соединение и перезагрузи страницу.',
            technical: error && error.message ? error.message : String(error),
        });
        errors.report('worldgen', error);
        return;
    }

    let prevNetStatus = 'idle';
    const session = await sessionPromise;
    const online = session.mode === 'online';
    const start = online ? startFromState(session.full) : null;

    let chopFlow = null;
    let packFlow = null;
    let uprootFlow = null;
    let crateFlow = null;
    let buildFlow = null;
    let benchFlow = null;
    let gardenFlow = null;
    try {
        host.apply(quality.preset);
        world = createWorldScene({
            wg,
            start,
            onEvent(e) {
                if (e.type === 'playerTap' && e.obj) {
                    const pid = Number(e.obj.pid) || 0;
                    if (pid > 0 && pid !== selfPid) {
                        const distance = Math.hypot(e.obj.x - world.heroPos.x, e.obj.z - world.heroPos.z);
                        playerMenu.open({ pid, name: e.obj.name, distance });
                    }
                }
                if (chopFlow) chopFlow.onWorldEvent(e);
                if (packFlow) packFlow.onWorldEvent(e);
                if (crateFlow) crateFlow.onWorldEvent(e);
                if (buildFlow) buildFlow.onWorldEvent(e);
                if (uprootFlow) uprootFlow.onWorldEvent(e);
                if (e.type === 'blocked') notice.show({ text: 'Не получается пройти: что-то мешает. Попробуй другой путь.', ttlMs: 2200 });
                else if (e.type === 'unreachable') notice.show({ text: 'К этому не подобраться.', ttlMs: 1800 });
                else if (e.type === 'sleepingTap') notice.show({ text: S.energy.sleepingTap, ttlMs: 2200 });
            },
        });
        world.applyQuality(quality.preset);
        world.resize(window.innerWidth, window.innerHeight);
    } catch (error) {
        loading.hide();
        errors.showFatal({
            heading: 'Не удалось запустить 3D',
            message: 'Графика не запустилась на этом устройстве. Можно попробовать перезагрузить или открыть старый кликер.',
            technical: error && error.message ? error.message : String(error),
        });
        errors.report('init', error);
        return;
    }
    loading.step('world');

    // Присутствие (ДЛ-20): чужие бобры и деревни, карта и эмоции. Сеть приносит near, сцена только показывает.
    // РТ-04: живой канал рисуется на now − 250 мс, PHP остаётся запасным (now − 8 с); кадры сливаются по player_id.
    const presence = createPresence();
    const rtPresence = createPresence({
        delayMs: RT_RENDER_DELAY_MS,
        lostMs: RT_LOST_MS,
        fadeInMs: 200,
        fadeOutMs: 1000,
        extrapolateMs: RT_EXTRAPOLATE_MS,
    });
    const rtPlayers = new Map(); // player_id → последняя поза из РТ
    let rt = null;
    const othersLayer = createOthers({ scene: world.scene, groundY: world.groundY, getHero: () => world.heroPos });
    const villageLayer = createOtherVillages({ scene: world.scene, groundY: world.groundY });
    const ownVillage = start && start.spawn
        ? { x: Number(start.spawn.x), z: Number(start.spawn.z), name: (start.village && start.village.name) || S.map.ownVillage }
        : null;
    const mapUi = createMapUi({
        getPos: () => world.heroPos,
        getYaw: () => world.ctl.yaw,
        getVillage: () => ownVillage,
    });
    let pendingEmote = '';
    let lastEmoteAt = 0;
    const emoteUi = createEmoteUi({ onPick: (id) => sendEmote(id) });
    function sendEmote(id) {
        if (!online || !sync) { notice.show({ text: S.emote.offline, ttlMs: 2400 }); return; }
        const at = Date.now();
        if (at - lastEmoteAt < 5000) { notice.show({ text: S.emote.cooldown, ttlMs: 1500 }); return; }
        // Сначала живой канал: пузырь у соседей появляется сразу. Если РТ нет — прежний путь через sync.
        if (rt && rt.sendEmote(id)) { lastEmoteAt = at; return; }
        lastEmoteAt = at;
        pendingEmote = String(id || '');
        sync.flush();
    }

    /** Запомнить позу соседа из РТ; эмоцию храним отдельно, чтобы она не прилипала навсегда. */
    function saveRtPlayer(p) {
        if (!p || !p.pid) return;
        const old = rtPlayers.get(p.pid);
        rtPlayers.set(p.pid, {
            pid: p.pid,
            name: p.name || (old && old.name) || '',
            level: p.level || (old && old.level) || 1,
            x: p.x, z: p.z, ry: p.ry,
            anim: p.anim || (old && old.anim) || 'idle',
            emote: old ? old.emote : '',
            emoteUntil: old ? old.emoteUntil : 0,
        });
    }

    /** Отдать РТ-позы в общий presence в формате near: сцена получает один интерфейс независимо от канала. */
    function feedRt(at) {
        if (!rtPlayers.size) return;
        const rows = [];
        for (const p of rtPlayers.values()) {
            rows.push([p.pid, p.name, p.level, p.x, p.z, p.ry, p.anim, at <= p.emoteUntil ? p.emote : '', 0]);
        }
        rtPresence.applyNear({ ts: Math.floor(at / 1000), players: rows, villages: [] }, at);
    }

    // Единый слой ввода (ДЛ-08): слушает только холст, интерфейс поверх мира тапы не пропускает.
    installInput({
        host: stage,
        isActive: () => state === STATES.PLAYING && !document.documentElement.dataset.wfModal,
        onTap: (tap) => {
            const rect = stage.getBoundingClientRect();
            if (buildFlow && buildFlow.onScreenTap(tap.x - rect.left, tap.y - rect.top)) return; // выбор места постройки (ДЛ-16)
            world.handleTap(tap.x - rect.left, tap.y - rect.top);
        },
        onOrbit: (dYaw, dPitch) => world.orbitCamera(dYaw, dPitch),
        onZoom: (factor) => world.zoomCamera(factor),
        onMoveKeys: (x, z) => world.setMoveInput(x, z),
        onKeyRotate: (d) => world.rotateCamera(d),
    });

    // Интерфейс поверх мира (ДЛ-09): HUD, уведомления, рюкзак, диалоги, настройки.
    const $ = (id) => document.getElementById(id);
    const notifyCenter = createNotifyCenter({
        toastsEl: $('wfToasts'), panelEl: $('wfNotifyPanel'), listEl: $('wfNotes'),
        badgeEl: $('wfBellBadge'), bellEl: $('wfBell'), clearEl: $('wfNotesClear'),
    });
    const notify = (options) => notifyCenter.push(options);
    const dialog = createDialog();
    let tutorialFlow = null;
    const settings = createSettingsUi({
        quality,
        notice,
        onOpenBeta: () => beta.open(),
        onRepeatTutorial: () => { if (tutorialFlow) tutorialFlow.restart(); else notify({ text: S.settings.tutorialLater }); },
        onAutoPickup: () => {},
    });
    let hud = null;
    let energyFlow = null;
    const inventory = createInventory({
        // Вес ноши замедляет бобра по общей с сервером формуле (ДЛ-13).
        onChange: ({ kg, capacity }) => { if (hud) hud.set({ packKg: kg, packCap: capacity }); world.setSpeedMods({ load: kg, capacity }); },
        onDrop: (key, qty) => { if (packFlow) packFlow.dropItem(key, qty); else notify({ text: S.pack.offline }); },
        onEat: (key) => { if (energyFlow) energyFlow.eat(key); else notify({ text: S.energy.offline }); },
    });
    hud = createHud({
        onAction(id) {
            if (id === 'backpack') { settings.close(); notifyCenter.close(); chatUi.close(); inventory.toggle(); }
            else if (id === 'build') { if (buildFlow && online) { settings.close(); notifyCenter.close(); chatUi.close(); inventory.close && inventory.close(); buildFlow.openCatalog(); } else notify({ text: S.build.errors.offline }); }
            else if (id === 'map') { settings.close(); notifyCenter.close(); inventory.close && inventory.close(); emoteUi.close(); chatUi.close(); mapUi.toggle(); }
            else if (id === 'emote') { settings.close(); notifyCenter.close(); inventory.close && inventory.close(); mapUi.close(); chatUi.close(); emoteUi.toggle(); }
            else if (id === 'chat') { settings.close(); notifyCenter.close(); inventory.close && inventory.close(); emoteUi.close(); mapUi.close(); chatUi.toggle(); }
            else if (id === 'helpers') notify({ text: S.hud.soon.helpers });
        },
        onSlot: () => { /* выбор инструмента в руку подключится вместе с рубкой (ДЛ-11) */ },
    });
    hud.onWarn(notify);
    // Быстрые слоты по данным сервера (по умолчанию топор); инструмент в руке выбирает игрок.
    const hotbarKeys = (session.full && Array.isArray(session.full.hotbar) && session.full.hotbar.length ? session.full.hotbar : ['axe']).map(String).filter((k) => S.items[k]);
    hud.setHotbar(hotbarKeys.map((k) => ({ key: k, icon: S.items[k].icon, name: S.items[k].name })));
    $('wfGear').addEventListener('click', () => notifyCenter.close());
    $('wfBell').addEventListener('click', () => settings.close());

    // Общий чат города (ДЛ-22): сообщения идут через PHP, панель опрашивает chat.php, пока открыта,
    // а когда закрыта — новые приходят вместе с sync и только поднимают значок.
    let chatCursor = 0;
    let chatTimer = 0;
    const selfPid = Number(session.full && session.full.player_id) || 0;
    const chatBadge = $('wfChatBadge');
    const chatUi = createChatUi({
        selfPid,
        onSend: (text) => sendChat(text),
        onReport: (id, reason) => reportChat(id, reason),
        onWrite: (pid, name) => openDm(pid, name),
        onOpen: () => { refreshChat(0); startChatPolling(); },
        onClose: () => stopChatPolling(),
        onUnread: (n) => {
            if (!chatBadge) return;
            chatBadge.hidden = n <= 0;
            chatBadge.textContent = n > 99 ? '99+' : String(n);
        },
    });

    function applyChat(block) {
        if (!block) return;
        chatUi.receive(block);
        chatCursor = chatUi.cursor;
    }

    /** Сообщения, пришедшие по realtime (РТ-05): панель сама убирает дубли по id. */
    function applyChatList(list) {
        if (!Array.isArray(list) || list.length === 0) return;
        chatUi.receive({ list });
        chatCursor = chatUi.cursor;
    }

    async function refreshChat(after) {
        if (!online) { chatUi.setStatus(S.chat.offline, true); return; }
        const res = await apiCall('chat', { method: 'GET', query: { after: Math.max(0, Number(after) || 0) } });
        if (!res.ok) { chatUi.setStatus(S.chat.error, true); return; }
        applyChat(res.data);
    }

    async function sendChat(text) {
        if (!online) { chatUi.fail('network'); return; }
        const res = await apiCall('chat', { method: 'POST', body: { text } });
        if (!res.ok) { chatUi.fail(res.error, res.message); return; }
        chatUi.sent(res.data && res.data.message);
        chatCursor = Math.max(chatCursor, Number(res.data && res.data.cursor) || 0);
        // РТ-05: пересылаем подписанное сообщение в realtime; без канала его всё равно привезёт sync.
        if (rt && res.data && typeof res.data.fanout === 'string') rt.sendRelay(res.data.fanout);
    }

    async function reportChat(id, reason) {
        if (!id) return;
        const res = await apiCall('chat', { method: 'POST', body: { report: id, reason } });
        if (!res.ok) { notify({ text: res.message || S.chat.error }); return; }
        notify({ text: S.chat.reported });
    }

    function startChatPolling() {
        stopChatPolling();
        scheduleChatPoll();
    }

    /** С живым realtime опрос реже: сообщения приходят сами, а это только запасной путь. */
    function scheduleChatPoll() {
        stopChatPolling();
        const delay = rt && rt.online ? CHAT_POLL_RT_MS : CHAT_POLL_MS;
        chatTimer = window.setTimeout(async () => {
            chatTimer = 0;
            if (!chatUi.isOpen) return;
            await refreshChat(chatCursor);
            if (chatUi.isOpen) scheduleChatPoll();
        }, delay);
    }

    function stopChatPolling() {
        if (chatTimer) { clearTimeout(chatTimer); chatTimer = 0; }
    }

    /** «Написать» из игры: открываем существующий кликер на переписке (?dm=). */
    function openDm(pid, name) {
        const target = Number(pid) || 0;
        if (!target) return;
        const url = new URL('../../pages/clicker/index.html', location.href);
        url.searchParams.set('dm', String(target));
        if (name) url.searchParams.set('dmname', String(name).slice(0, 60));
        window.location.href = url.toString();
    }

    // Меню игрока и обмен (ДЛ-22). Тап по чужому бобру открывает «Написать» и «Обмен»;
    // окно обмена собирает предложение, а проводит его сервер одной транзакцией.
    const itemMeta = (key) => S.items[key] || { name: key, icon: '📦' };
    const playerMenu = createPlayerMenu({
        onWrite: (pid, name) => openDm(pid, name),
        onTrade: (pid) => startTrade(pid),
    });
    let tradeView = null;
    let tradePending = null;
    let tradeBusy = false;
    let tradeSetTimer = 0;
    let tradePollTimer = 0;
    let tradeWakeTimer = 0;
    let tradeCommitBusy = false;
    let tradeCommitTok = '';
    let tradeDoneNotified = false;
    const tradeUi = createTradeUi({
        meta: itemMeta,
        onOffer: (offer) => queueTradeOffer(offer),
        onReady: () => readyTrade(),
        onCancel: () => cancelTrade(),
        onClose: () => stopTradePolling(),
    });

    function currentPack() {
        return crateFlow && crateFlow.pack ? { ...crateFlow.pack } : {};
    }

    function currentCoins() {
        return hud && hud.values ? Number(hud.values.coins) || 0 : 0;
    }

    function tradeErrorText(res) {
        const map = {
            too_far: S.trade.too_far,
            no_space: S.trade.no_space,
            no_items: S.trade.no_items,
            trade_limit: S.trade.trade_limit,
            no_receipt: S.trade.no_receipt,
            expired: S.trade.expired,
            conflict: S.trade.conflict,
            network: S.trade.error,
            timeout: S.trade.error,
        };
        return map[res && res.error] || (res && res.message) || S.trade.error;
    }

    /** Переслать в realtime подписанный резерв или живое событие обмена (РТ-06). */
    function relayTrade(data) {
        if (!rt || !data) return;
        if (typeof data.reserve === 'string' && data.reserve) rt.sendRelay(data.reserve);
        if (typeof data.fanout === 'string' && data.fanout) rt.sendRelay(data.fanout);
    }

    /** Событие партнёра: обновить окно раньше обычного опроса (не чаще раза в 300 мс). */
    function tradeWake() {
        if (!tradeUi.isOpen || tradeWakeTimer) return;
        tradeWakeTimer = window.setTimeout(() => {
            tradeWakeTimer = 0;
            if (tradeUi.isOpen) tradeGet();
        }, 300);
    }

    /** Приглашение в обмен (РТ-06): партнёр начал сессию — открываем окно без ожидания опроса. */
    async function tradeEvent(tok) {
        const p = tokenPayload(tok);
        const trd = p && p.k === 'trade' && p.trd && typeof p.trd === 'object' ? p.trd : null;
        const me = Number(session.full && session.full.player_id) || 0;
        if (!trd || !Number.isInteger(trd.id) || trd.to !== me || trd.st !== 'open' || tradeUi.isOpen) {
            tradeWake();
            return;
        }
        const res = await apiCall('trade', { method: 'POST', body: { op: 'get', id: trd.id } });
        if (res.ok && res.data.trade && res.data.trade.state === 'open') openTrade(res.data.trade);
    }

    /**
     * Провести обмен по квитанции realtime (РТ-06). Квитанцию выдал РТ, увидев оба резерва;
     * PHP проверит подпись и поля. Повтор безопасен: сервер вернёт done.
     */
    async function commitTrade(tok) {
        if (tradeCommitBusy || !tok || tok === tradeCommitTok) return;
        const p = tokenPayload(tok);
        const d = p && p.k === 'trade' && p.d && typeof p.d === 'object' ? p.d : null;
        const id = d && Number.isInteger(d.tid) ? d.tid : (tradeView ? tradeView.id : 0);
        if (!id) { logClient('rt', 'trade receipt without id'); return; }
        tradeCommitBusy = true;
        tradeCommitTok = tok;
        const res = await apiCall('trade', { method: 'POST', body: { op: 'commit', id, receipt: tok } });
        tradeCommitBusy = false;
        if (res.ok) {
            if (tradeView && tradeView.id === id) {
                tradeView = res.data.trade;
                tradePending = null;
                tradeUi.apply(tradeView, { authoritative: true, packItems: currentPack(), coins: currentCoins() });
            }
            if (res.data.committed) onTradeDone();
            return;
        }
        tradeCommitTok = '';
        if (res.error === 'expired' && tradeView && tradeView.id === id) {
            const view = res.extra && res.extra.trade ? res.extra.trade : tradeView;
            tradeView = view;
            stopTradePolling();
            tradeUi.apply(view, { authoritative: true, packItems: currentPack(), coins: currentCoins() });
            notify({ text: S.trade.expired });
            return;
        }
        if (res.error !== 'no_receipt') tradeWake();
    }

    async function startTrade(pid) {
        if (!online) { notify({ text: S.trade.offline }); return; }
        const res = await apiCall('trade', { method: 'POST', body: { op: 'start', player: Number(pid) || 0 } });
        if (!res.ok) { notify({ text: tradeErrorText(res) }); return; }
        relayTrade(res.data);
        openTrade(res.data.trade);
    }

    function openTrade(view) {
        if (!view) return;
        tradeView = view;
        tradePending = null;
        tradeBusy = false;
        tradeDoneNotified = false;
        tradeUi.open(view, currentPack(), currentCoins(), { authoritative: true });
        startTradePolling();
    }

    function queueTradeOffer(offer) {
        tradePending = normalizeOffer(offer);
        if (tradeSetTimer) clearTimeout(tradeSetTimer);
        tradeSetTimer = window.setTimeout(() => { tradeSetTimer = 0; flushTradeSet(); }, 400);
    }

    async function flushTradeSet() {
        if (!tradeView || tradeView.state !== 'open' || tradeBusy || !tradePending) return;
        const offer = tradePending;
        tradePending = null;
        tradeBusy = true;
        const res = await apiCall('trade', { method: 'POST', body: { op: 'set', id: tradeView.id, version: tradeView.version, offer } });
        tradeBusy = false;
        if (res.ok) {
            tradeView = res.data.trade;
            // Если игрок уже поправил предложение ещё раз, не затираем его черновик ответом.
            tradeUi.apply(tradeView, { authoritative: !tradePending, packItems: currentPack(), coins: currentCoins() });
        } else if (res.error === 'conflict' && res.extra && res.extra.trade) {
            tradeView = res.extra.trade;
            tradePending = null;
            tradeUi.apply(tradeView, { authoritative: true, packItems: currentPack(), coins: currentCoins() });
            notify({ text: S.trade.conflict });
        } else {
            tradePending = null;
            tradeUi.setStatus(tradeErrorText(res), 'error');
        }
        relayTrade(res.data);
        if (tradePending) flushTradeSet();
    }

    async function readyTrade() {
        if (!tradeView || tradeView.state !== 'open' || tradeBusy) return;
        if (tradeSetTimer) { clearTimeout(tradeSetTimer); tradeSetTimer = 0; }
        if (tradePending) await flushTradeSet();
        if (!tradeView || tradeView.state !== 'open' || tradeBusy || tradePending) return;
        const res = await apiCall('trade', { method: 'POST', body: { op: 'ready', id: tradeView.id, version: tradeView.version } });
        if (res.ok) {
            tradeView = res.data.trade;
            relayTrade(res.data);
            tradeUi.apply(tradeView, { authoritative: true, packItems: currentPack(), coins: currentCoins() });
            if (res.data.committed) onTradeDone();
        } else if (res.extra && res.extra.trade) {
            tradeView = res.extra.trade;
            tradePending = null;
            tradeUi.apply(tradeView, { authoritative: true, packItems: currentPack(), coins: currentCoins() });
            tradeUi.setStatus(tradeErrorText(res), 'error');
        } else {
            tradeUi.setStatus(tradeErrorText(res), 'error');
        }
    }

    function onTradeDone() {
        if (!tradeDoneNotified) {
            tradeDoneNotified = true;
            notify({ text: S.trade.done });
        }
        stopTradePolling();
        if (sync) sync.flush();
    }

    async function cancelTrade() {
        stopTradePolling();
        if (tradeView && (tradeView.state === 'open' || tradeView.state === 'reserved')) {
            const res = await apiCall('trade', { method: 'POST', body: { op: 'cancel', id: tradeView.id } });
            relayTrade(res && res.ok ? res.data : null);
        }
        tradeUi.close();
        tradeView = null;
        tradePending = null;
        tradeDoneNotified = false;
    }

    async function tradeGet() {
        if (!tradeView || tradeBusy) return;
        const id = tradeView.id;
        const res = await apiCall('trade', { method: 'POST', body: { op: 'get', id } });
        if (!res.ok) {
            if (res.error === 'bad_state') {
                stopTradePolling();
                tradeUi.setStatus(tradeErrorText(res), 'error');
            }
            return;
        }
        const view = res.data.trade;
        tradeView = view;
        relayTrade(res.data);
        if (view.state === 'reserved') {
            // Оба готовы, вещи в резерве: ждём квитанцию realtime, окно больше не редактируется.
            tradePending = null;
            tradeUi.apply(view, { authoritative: true, packItems: currentPack(), coins: currentCoins() });
            return;
        }
        if (view.state !== 'open') {
            stopTradePolling();
            tradePending = null;
            tradeUi.apply(view, { authoritative: true, packItems: currentPack(), coins: currentCoins() });
            if (view.state === 'done') onTradeDone();
            else if (view.state === 'expired') notify({ text: S.trade.expired });
            return;
        }
        if (!tradePending) tradeUi.apply(view, { packItems: currentPack(), coins: currentCoins() });
    }

    /** Опрос окна: с живым realtime реже, события приходят сами; без него каждые 2 с. */
    function startTradePolling() {
        stopTradePolling();
        const delay = () => (rt && rt.status === 'online' ? TRADE_POLL_RT_MS : TRADE_POLL_MS);
        const tick = () => {
            if (!tradeUi.isOpen) { tradePollTimer = 0; return; }
            if (!tradeBusy) tradeGet();
            tradePollTimer = window.setTimeout(tick, delay());
        };
        tradePollTimer = window.setTimeout(tick, TRADE_POLL_MS);
    }

    function stopTradePolling() {
        if (tradePollTimer) { clearTimeout(tradePollTimer); tradePollTimer = 0; }
    }

    // Цели для тапа по чужим бобрам: держим в сцене только тех, кто рядом (до 45 м).
    const playerTargets = new Map();
    function syncPlayerTargets() {
        const seen = new Set();
        const hero = world.heroPos;
        for (const p of othersLayer.list()) {
            const dist = Math.hypot(p.x - hero.x, p.z - hero.z);
            if (dist > 45) continue;
            const id = 'player:' + p.id;
            seen.add(id);
            world.addTarget({
                id, kind: 'player', pid: p.id, name: p.name,
                x: p.x, y: world.groundY(p.x, p.z), z: p.z,
                h: 1.6, r: 0.45, pickR: 1.15, reach: 1.4,
            });
        }
        for (const id of [...playerTargets.keys()]) {
            if (seen.has(id)) continue;
            world.removeTarget(id);
            playerTargets.delete(id);
        }
        for (const p of othersLayer.list()) {
            const id = 'player:' + p.id;
            if (seen.has(id)) playerTargets.set(id, p);
        }
    }

    // Рубка (ДЛ-11): шкала над деревом, действие chop_done, разбор ответа сервера.
    let lastEnergy = session.full && session.full.state ? Number(session.full.state.energy) : null;
    let axeLevel = session.full && session.full.upgrades ? Number(session.full.upgrades.axe) || 1 : 1;
    chopFlow = createChopFlow({
        world, wg, bar: createChopBar(), notify, text: S.chop,
        getQueue: () => queue, getSync: () => sync,
        getAxeLevel: () => axeLevel,
        getEnergy: () => (online ? lastEnergy : null),
        onFelled: () => { if (tutorialFlow) tutorialFlow.event('felled'); },
    });

    // Выкорчёвывание пней (#64): тап по пню с киркой в руке, шкала ударов, действие uproot.
    uprootFlow = createUprootFlow({
        world, bar: createChopBar(), notify, text: S.uproot,
        getQueue: () => queue, getSync: () => sync,
        hasPickaxe: () => hotbarKeys[hud.selected] === 'pickaxe',
        getEnergy: () => (online ? lastEnergy : null),
    });

    // Рюкзак (ДЛ-13): подбор тапом и автоподбор брёвен, бросание груза.
    packFlow = createPackFlow({
        world, notify, text: S.pack,
        names: Object.fromEntries(Object.keys(S.items).map((k) => [k, S.items[k].name.toLowerCase()])),
        getQueue: () => queue, getSync: () => sync,
        getInventory: () => inventory, getCapacity: () => (hud ? hud.values.packCap : 40),
        isAuto: () => settings.autoPickup(), isSleeping: () => (energyFlow ? energyFlow.sleeping : false),
    });

    // Ящик-тайник и скупщик на поляне (ДЛ-14): сдать, взять, продать брёвна и рыбу.
    crateFlow = createCrateFlow({
        world, dialog, inventory, notify, text: S.crate, buyerText: S.buyer,
        crateUi: createCrateUi({ onMove: (m) => crateFlow.move(m) }),
        names: Object.fromEntries(Object.keys(S.items).map((k) => [k, S.items[k].name])),
        getQueue: () => queue, getSync: () => sync,
        isSleeping: () => (energyFlow ? energyFlow.sleeping : false),
    });
    if (start && start.village && start.village.buyer) crateFlow.setPrices(start.village.buyer.prices);

    // Верстак (ДЛ-18): улучшения бобра за монеты и ресурсы, уровни и снаряжение от сервера.
    benchFlow = createBenchFlow({
        world, ui: createBenchUi({ onBuy: (id, to) => benchFlow.buy(id, to) }), notify, text: S.bench,
        icons: Object.fromEntries(Object.keys(S.items).map((k) => [k, S.items[k].icon || ''])),
        getQueue: () => queue, getSync: () => sync,
        getHave: () => { const have = {}; for (const src of [crateFlow.pack, crateFlow.box, ...Object.values(buildFlow ? buildFlow.stores : {})]) for (const [k, n] of Object.entries(src || {})) have[k] = (have[k] || 0) + (Number(n) || 0); return have; },
        getCoins: () => (hud ? hud.values.coins : 0),
        isSleeping: () => (energyFlow ? energyFlow.sleeping : false),
        slots: 6,
        onChange: (v) => {
            axeLevel = v.levels.axe || 1;
            world.setSpeedMods({ boots: Boolean(v.gear.boots) });
            world.beaver.setGear(v.beaverGear);
            const keys = v.hotbar.filter((k) => S.items[k]);
            hud.setHotbar(keys.map((k) => ({ key: k, icon: S.items[k].icon, name: S.items[k].name })));
            hotbarKeys.length = 0; hotbarKeys.push(...keys);
        },
    });
    if (session.full) benchFlow.init(session.full);

    // Постройки (ДЛ-16): каталог, призрак на земле, чертёж, стройка тапами, отмена и снос.
    const buildText = { ...S.build, itemIcons: Object.fromEntries(Object.keys(S.items).map((k) => [k, S.items[k].icon || ''])) };
    buildFlow = createBuildFlow({
        onBench: () => benchFlow.open(),
        onGarden: (b) => gardenFlow.open(b),
        world, dialog, notify, text: { ...buildText, menu: S.menu, store: S.store }, inventory,
        menuUi: createBuildingMenuUi({ onAction: (act, id) => buildFlow.onMenuAction(act, id), onUpgrade: (id) => buildFlow.startUpgrade(id), onDemolish: (id) => buildFlow.askDemolish(id) }),
        storeUi: createCrateUi({ id: 'wfStore', title: S.store.title, icon: '🏚️', onMove: (m) => buildFlow.moveStore(m) }),
        getPack: () => crateFlow.pack, getEnergyMax: () => (hud && hud.values ? hud.values.energyMax || null : null),
        buildUi: createBuildUi({
            onPick: (type) => buildFlow.pick(type),
            onRotate: (d) => buildFlow.rotate(d),
            onConfirm: () => buildFlow.confirm(),
            onCancelPlace: () => buildFlow.cancelPlacement(),
            onCancelBuild: (id) => buildFlow.askCancel(id),
            onDemolish: (id) => buildFlow.askDemolish(id),
        }),
        names: Object.fromEntries(Object.keys(S.items).map((k) => [k, S.items[k].name])),
        village: start && start.spawn ? start.spawn : (start ? { x: start.x, z: start.z } : null),
        fixed: fixedCircles(start),
        getQueue: () => queue, getSync: () => sync,
        getHave: () => { const have = {}; for (const src of [crateFlow.pack, crateFlow.box, ...Object.values(buildFlow ? buildFlow.stores : {})]) for (const [k, n] of Object.entries(src || {})) have[k] = (have[k] || 0) + (Number(n) || 0); return have; },
        getCoins: () => (hud ? hud.values.coins : 0),
        getEnergy: () => (online ? lastEnergy : null),
        isSleeping: () => (energyFlow ? energyFlow.sleeping : false),
    });
    if (start) buildFlow.init({ catalog: start.catalog, rules: start.buildRules, buildings: start.buildings, level: start.level, upgrades: start.buildUpgrades });

    // Сад (ДЛ-19): посадка, полив, рост по серверному времени и рубка выросшего дерева.
    gardenFlow = createGardenFlow({
        world, notify, text: S.garden,
        ui: createGardenUi({
            onPlant: (slot, item) => gardenFlow.plant(slot, item), onWater: (id) => gardenFlow.water(id), onClear: (id) => gardenFlow.clear(id),
            onChopStart: (id) => gardenFlow.chopStart(id), onChopTap: () => gardenFlow.chopTap(), onChopStop: () => gardenFlow.chopStop(),
        }),
        getQueue: () => queue, getSync: () => sync,
        getPack: () => crateFlow.pack, getBuilding: (id) => world.buildings.get(id),
        isSleeping: () => (energyFlow ? energyFlow.sleeping : false),
    });
    if (start && start.saplings) gardenFlow.setSaplings(start.saplings);

    // Энергия, сон и еда (ДЛ-12): сервер присылает sleeping, бобёр ложится; еда уходит действием eat.
    energyFlow = createEnergyFlow({
        world, notify, text: S.energy,
        getQueue: () => queue, getSync: () => sync,
        onEatLocal: (key) => inventory.remove(key, 1),
    });
    if (session.full && session.full.state) energyFlow.onState(session.full.state);

    // Наставник Седой Дуб (ДЛ-15): обучение по шагам, шаг хранится на сервере (tutorial_step).
    tutorialFlow = createTutorialFlow({
        world, dialog, hint: createTutorHint(), text: S.tutorial,
        getQueue: () => queue,
        getPack: () => crateFlow.pack, getBox: () => crateFlow.box,
        getSpots: () => ({ crate: start && start.village ? start.village.crate : null, buyer: start && start.village ? start.village.buyer : null }),
        // без поля tutorial_step в ответе (старые сервера и тестовые заглушки) обучение считается пройденным
        startStep: online && session.full && session.full.tutorial_step !== undefined ? Number(session.full.tutorial_step) || 0 : 12,
        size: () => { const r = stage.getBoundingClientRect(); return { w: r.width, h: r.height }; },
    });

    // Смена качества: пересоздание рендерера при смене сглаживания, остальное на лету.
    quality.subscribe((next) => {
        const preset = getPreset(next);
        host.apply(preset);
        world.applyQuality(preset);
        villageLayer.refresh(); // высоты чужих деревень зависят от сетки рельефа
        world.resize(window.innerWidth, window.innerHeight);
        fps.cancelProbe(); // человек сам выбрал качество, автоподсказка не нужна
    });

    function onResize() {
        host.resize();
        world.resize(window.innerWidth, window.innerHeight);
    }
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);

    // Автоподсказка: первые секунды мало кадров.
    function suggestLower(avgFps) {
        if (!shouldSuggestLower(avgFps, quality.current)) return false;
        const next = lowerQuality(quality.current);
        notice.show({
            text: `Мало кадров в секунду (${Math.round(avgFps)}). Перейти на качество «${getPreset(next).label}»?`,
            actions: [
                { label: 'Перейти', onClick: () => quality.set(next) },
                { label: 'Нет', ghost: true },
            ],
        });
        return true;
    }

    const debug = isDebugMode() ? createDebugPanel() : null;

    loop = createLoop({
        update: (dt) => {
            world.update(dt);
            // Своя позиция в РТ (РТ-04): 5 Гц в движении, реже в покое, во сне и в диалоге. Клиент сам решает, когда слать.
            if (rt) rt.update({ x: world.heroPos.x, z: world.heroPos.z, ry: world.ctl.yaw, anim: world.beaver.state, speed: world.ctl.moveSpeed, rest: dialog.isOpen });
            // Чужие бобры: РТ-кадры (now − 250 мс) важнее, PHP-near (now − 8 с) — запасной; деревни только из PHP.
            const at = Date.now();
            const phpFrame = presence.advance(at);
            const nearFrame = mergeFrames(rtPresence.advance(at), phpFrame);
            othersLayer.update(nearFrame, dt);
            syncPlayerTargets();
            villageLayer.set(phpFrame.villages);
            if (chopFlow) chopFlow.update(); if (packFlow) packFlow.update(); if (uprootFlow) uprootFlow.update(); if (buildFlow) buildFlow.update(); if (tutorialFlow) tutorialFlow.update();
        },
        render: (alpha, now) => {
            world.render(host.renderer, alpha);
            fps.tick(now);
            hud.tick(Date.now());
            const avg = fps.probe(now);
            if (avg !== null) suggestLower(avg);
            if (debug) {
                debug.update(now, { fps: fps.fps, info: host.info(), quality: quality.current, state, trees: world.treeCount, chunks: world.chunks });
            }
        },
        getTargetFps: () => quality.preset.targetFps,
    });

    if (debug) {
        // Хуки для автотестов и отладки (только при ?debug=1).
        window.__wf = {
            get state() { return state; },
            get quality() { return quality.current; },
            setQuality: (q) => quality.set(q),
            info: () => host.info(),
            fps: () => fps.fps,
            frames: () => loop.frames,
            suggestLower,
            loopRunning: () => loop.running && !loop.paused,
            // getExtension на потерянном контексте возвращает null, поэтому расширение запоминаем заранее
            loseContext() {
                loseExt = host.renderer.getContext().getExtension('WEBGL_lose_context');
                if (loseExt) loseExt.loseContext();
                return Boolean(loseExt);
            },
            restoreContext() {
                if (loseExt) loseExt.restoreContext();
                return Boolean(loseExt);
            },
            // мир (ДЛ-06)
            teleport: (x, z) => world.teleport(x, z),
            heroPos: () => world.heroPos,
            setTarget: (x, z) => world.setTarget(x, z),
            moveInput: (x, z) => world.setMoveInput(x, z),
            world: () => ({ loaded: world.chunks.loaded, pending: world.chunks.pending, trees: world.treeCount, stumps: world.chunks.stumpCount }),
            fell: (id) => world.chunks.fell(id),
            clearing: (x, z, r) => world.chunks.addClearing(x, z, r),
            chunkTrees: (cx, cz) => { const c = world.chunks.chunk(cx, cz); return c ? [...c.data.trees.keys()] : null; },
            pumpAll: () => { let n = 0; while (world.chunks.pending > 0 && n < 400) { world.chunks.pump(1000); n += 1; } return world.chunks.loaded; },
            groundY: (x, z) => world.groundY(x, z),
            beaver: () => world.beaver.info(),
            // присутствие (ДЛ-20)
            others: () => othersLayer.info(),
            nearInfo: () => presence.info(Date.now(), world.heroPos),
            rtInfo: () => (rt ? { ...rt.info, known: rtPlayers.size, presence: rtPresence.info(Date.now(), world.heroPos) } : null),
            rtEmote: (id) => (rt ? rt.sendEmote(id) : false),
            villagesInfo: () => villageLayer.info(),
            mapInfo: () => mapUi.info(),
            emote: (id) => sendEmote(id),
            beaverState: (name, opts) => world.setBeaverState(name, opts),
            beaverGear: (gear) => world.beaver.setGear(gear),
            beaverSkin: (skin) => world.beaver.setSkin(skin),
            beaverSwing: () => { world.setBeaverState('chop', { auto: false }); world.beaver.swing(); },
            biomeAt: (x, z) => wg.biomeAt(x, z),
            // управление и камера (ДЛ-08)
            tap: (px, py) => world.handleTap(px, py),
            pickAt: (px, py) => { const o = world.pickAt(px, py); return o ? { id: o.id, kind: o.kind, x: o.x, z: o.z } : null; },
            camera: () => ({ yaw: world.rig.yaw, pitch: world.rig.pitch, dist: world.rig.dist, goalDist: world.rig.goal.dist, goalPitch: world.rig.goal.pitch, goalYaw: world.rig.goal.yaw, y: world.camera.position.y }),
            orbit: (dYaw, dPitch) => world.orbitCamera(dYaw, dPitch),
            zoom: (f) => world.zoomCamera(f),
            snapCamera: () => world.rig.snap(),
            hero: () => ({ mode: world.ctl.mode, obj: world.ctl.obj ? world.ctl.obj.id : null, speed: world.ctl.moveSpeed, partial: world.ctl.partial, path: world.ctl.path.length, yaw: world.ctl.yaw }),
            workHits: () => world.workHits,
            speedLimit: () => world.speedLimit,
            setSpeedMods: (m) => world.setSpeedMods(m),
            track: () => world.track.peek(),
            trackOk: () => checkTrack(world.track.peek(), () => world.speedLimit).ok,
            treeScreen: (id) => {
                const parsed = id.split(':').map(Number);
                const c = world.chunks.chunk(parsed[0], parsed[1]);
                const rec = c && c.data.obs[parsed[2]];
                if (!rec) return null;
                world.camera.updateMatrixWorld();
                const sp = world.projectToScreen(rec.x, rec.y + rec.h * 0.4, rec.z);
                return sp ? { ...sp, x: rec.x, z: rec.z, r: rec.r } : null;
            },
            nearTrees: (range) => { const out = []; world.chunks.forEachInRange(world.ctl.x, world.ctl.z, range, (o) => { if (o.kind === 1) out.push({ id: o.id, x: o.x, z: o.z, r: o.r }); }); return out; },
            blockedAt: (x, z, r) => world.chunks.blockedAt(x, z, r),
            walkable: (x, z) => world.walk.walkable(x, z),
            findPath: (x, z) => { const r = world.nav.findPath(world.ctl.x, world.ctl.z, x, z); return r && { complete: r.complete, points: r.points }; },
            viewSize: () => { const r = stage.getBoundingClientRect(); return { w: r.width, h: r.height }; },
            ui: { hud, inventory, dialog, notify, notifyCenter, settings },
            pondInfo: () => world.pondInfo(),
            chop: () => ({ active: chopFlow.chop.active, hits: chopFlow.chop.hits, frac: chopFlow.chop.frac, need: chopFlow.chop.info && chopFlow.chop.info.need, pending: [...chopFlow.pending.keys()] }),
            drops: () => world.drops.list(),
            pack: () => ({ pending: [...packFlow.pending.keys()], throwing: packFlow.throwing, speed: world.speedLimit }),
            pickup: (id) => packFlow.pickup(id),
            dropItem: (key, qty) => packFlow.dropItem(key, qty),
            energy: () => ({ sleeping: energyFlow.sleeping, value: lastEnergy }),
            eat: (key) => energyFlow.eat(key),
            stalls: () => world.scene.getObjectByName('village-stalls') ? world.scene.getObjectByName('village-stalls').children.length : 0,
            crate: () => ({ pack: crateFlow.pack, box: crateFlow.box, buyerLeft: crateFlow.buyerLeft }),
            crateMove: (from, item, qty) => crateFlow.move({ from, item, qty }),
            sellAll: () => crateFlow.sell(Object.keys(crateFlow.pack).map((item) => ({ item, qty: crateFlow.pack[item] }))),
            tutorial: () => ({ step: tutorialFlow.step, done: tutorialFlow.done, waiting: tutorialFlow.waiting, target: tutorialFlow.target }),
            tutorialEvent: (e) => tutorialFlow.event(e),
            tutorialSkip: () => tutorialFlow.skip(),
            tutorialRestart: () => tutorialFlow.restart(),
            beaverStateName: () => world.beaver.state,
            net: { session, get sync() { return sync; }, get rt() { return rt; }, get queue() { return queue; } },
            throwError: (message) => setTimeout(() => { throw new Error(message || 'тестовая ошибка'); }, 0),
        };
    }

    // Шаг «сервер» (ДЛ-10): сессия уже открыта; недоступность не фатальна, играем без сохранения.
    let sync = null;
    let queue = null;
    let changeFeed = null;
    let changeCtx = null; // { chunks, buildings, playerId, seen }: общий для sync и РТ (РТ-07)

    /** Индикатор связи в HUD (РТ-04): 🟢 живой канал, 🟡 только PHP, 🔴 нет связи. */
    function updateNet() {
        if (!hud) return;
        const rtOn = Boolean(rt && rt.status === 'online');
        const phpOn = Boolean(sync && sync.status === 'online');
        hud.setNet(rtOn ? 'rt' : phpOn ? 'php' : 'off');
    }

    /**
     * Подключить realtime-клиент по блоку из state/sync. Повторный вызов с новым токеном
     * продлевает вход на том же соединении; при обрыве клиент переподключится сам.
     */
    function attachRt(block) {
        if (!block || !block.url || !block.token) return;
        if (rt) { rt.setConfig(block); return; }
        rt = createRtClient({
            url: block.url,
            token: block.token,
            exp: block.exp,
            isHidden: () => document.hidden,
            onStatus(st) {
                updateNet();
                if (st === 'online') logClient('rt', 'online');
                else if (st === 'outdated') { notice.show({ text: S.net.rtOutdated, ttlMs: 0 }); logClient('rt', 'outdated'); }
            },
            onEnter(p) { saveRtPlayer(p); feedRt(Date.now()); },
            onLeave(p) { rtPlayers.delete(p.pid); feedRt(Date.now()); },
            onFrame(frame) { for (const p of frame.players) saveRtPlayer(p); feedRt(Date.now()); },
            onEmote(p) {
                const rec = rtPlayers.get(p.pid);
                if (!rec) return;
                rec.emote = p.emote;
                rec.emoteUntil = Date.now() + RT_EMOTE_MS;
                feedRt(Date.now());
            },
            onCorrect(p) { world.teleport(p.x, p.z); notify({ text: S.net.corrected }); },
            onReceipt(tok) { if (sync) sync.addReceipt(tok); },
            onWorldChange(list) { if (changeCtx) applyWorldChanges(list, changeCtx); },
            onChat(list) { applyChatList(list); },
            onTrade(msg) {
                if (msg && msg.rcp) commitTrade(msg.rcp);
                else if (msg && msg.evt) tradeEvent(msg.evt);
            },
            onError(code, why) {
                logClient('rt', `error: ${code}${why ? ' ' + why : ''}`);
                // Токен протух или не подошёл: просим sync выдать свежий (он придёт полем rt).
                if (code === 'bad_token' || code === 'expired') { if (sync) sync.flush(); }
            },
        });
        rt.start();
        updateNet();
    }

    if (online) {
        loading.step('server', 'done');
        applyLightState(session.full.state, { hud, inventory, crate: crateFlow, build: buildFlow });
        queue = createActionQueue(session.full.last_a || 0);
        changeFeed = createChangeFeed({ cursor: start ? start.changesCursor : 0 });
        const playerId = Number(session.full.player_id) || 0;
        changeCtx = { chunks: world.chunks, buildings: world.buildings, playerId, seen: createChangeSeen() };
        sync = createSync({
            call: apiCall,
            queue,
            getPos: () => ({
                x: Math.round(world.heroPos.x * 100) / 100,
                z: Math.round(world.heroPos.z * 100) / 100,
                ry: Math.round(world.ctl.yaw * 100) / 100,
                anim: world.beaver.state,
            }),
            getEmote: () => { const e = pendingEmote; pendingEmote = ''; return e; },
            getRt: () => rt,
            getChanges: () => changeFeed.request(world.chunks.loadedBounds()),
            getChat: () => chatCursor,
            isHidden: () => document.hidden,
            onState: (st) => { lastEnergy = Number(st.energy); applyLightState(st, { hud, inventory, crate: crateFlow, build: buildFlow }); energyFlow.onState(st); },
            onSaplings: (list) => gardenFlow.setSaplings(list),
            onNear: (near, at) => { presence.applyNear(near, at); mapUi.learn(presence.villages, at); },
            onChat: (block) => applyChat(block),
            onChanges: (block) => {
                const { list, boxList } = changeFeed.apply(block);
                applyWorldChanges(list, changeCtx);
                applyWorldChanges(boxList, changeCtx);
            },
            onResults: (results) => { gardenFlow.onResults(results); chopFlow.onResults(results); energyFlow.onResults(results); packFlow.onResults(results); uprootFlow.onResults(results); crateFlow.onResults(results); buildFlow.onResults(results); benchFlow.onResults(results); tutorialFlow.onResults(results); },
            onCorrect: (p) => { world.teleport(p.x, p.z); notify({ text: S.net.corrected }); },
            onRt: (block) => attachRt(block),
            onFanout: (tok) => { if (rt) rt.sendRelay(tok); },
            onRcp: (list) => {
                const bad = list.filter((r) => !r || r.ok !== true);
                if (bad.length) logClient('rt', `receipts rejected: ${bad.map((r) => (r && r.error) || '?').join(',')}`);
            },
            onStatus: (st, why) => {
                if (st === 'offline') { notify({ text: why ? S.net.offlineWhy(why) : S.net.offline }); logClient('sync', `offline: ${why ? why.error + ' ' + why.status + ' ' + why.message : '?'}`); }
                else if (st === 'online' && prevNetStatus === 'offline') notify({ text: S.net.online });
                else if (st === 'outdated') notice.show({ text: S.net.outdated, ttlMs: 0 });
                else if (st === 'unauthorized') notice.show({ text: S.net.unauthorized, ttlMs: 0 });
                prevNetStatus = st;
                updateNet();
            },
        });
        // Начальный токен пришёл с state; дальше sync будет присылать свежий, когда останется меньше 3 минут.
        if (start && start.rt) attachRt(start.rt);
        document.addEventListener('visibilitychange', () => {
            if (rt) rt.setHidden(document.hidden);
            if (!document.hidden && sync.running) sync.flush();
        });
        sync.start(3000);
        const villageName = session.full.village && session.full.village.name;
        if (session.full.created) setTimeout(() => notify({ text: villageName ? S.net.welcomeNamed(villageName) : S.net.welcome }), 1500);
        // Обучение стартует чуть позже приветствия; пройденное или пропущенное не повторяется.
        setTimeout(() => { if (tutorialFlow && !tutorialFlow.done) tutorialFlow.start(); }, 2600);
    } else {
        loading.step('server', 'warn', S.net[session.reason] || S.net.error);
        setTimeout(() => notify({ text: S.net[session.reason] || S.net.error }), 1500);
    }

    setState(STATES.PLAYING);
    loop.start();
    // Первый кадр уже нарисован циклом; убираем экран загрузки чуть позже, чтобы не мигало.
    setTimeout(() => {
        loading.hide();
        settings.show();
        hud.show();
        beta.showIfDue();
    }, online ? 150 : 600);
}

boot().catch((error) => {
    errors.report('boot', error);
    errors.showFatal({
        heading: 'Не удалось запустить игру',
        message: 'Игра не смогла стартовать. Перезагрузи страницу.',
        technical: error && error.message ? error.message : String(error),
    });
    loading.hide();
});
