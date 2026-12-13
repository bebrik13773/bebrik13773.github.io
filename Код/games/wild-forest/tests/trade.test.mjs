import test from 'node:test';
import assert from 'node:assert/strict';
import {
    normalizeOffer, offerQty, setOfferQty, addOfferItem, setOfferCoins, offerKey, offerList, tradeStatus,
    TRADE_MAX_ITEMS, TRADE_MAX_ITEM_QTY,
} from '../src/ui/trade-logic.js';

test('обмен: предложение приводится к безопасному виду', () => {
    assert.deepEqual(normalizeOffer(null), { items: {}, coins: 0 });
    assert.deepEqual(normalizeOffer({ items: { log: 3, ore: 0, plank: -2, '': 5 }, coins: -4 }), { items: { log: 3 }, coins: 0 });
    assert.equal(normalizeOffer({ coins: 999999 }).coins, 100000);
    assert.equal(normalizeOffer({ items: { log: 2.9 } }).items.log, 2);
});

test('обмен: количество предмета зажимается по рюкзаку и лимиту', () => {
    const offer = { items: {}, coins: 0 };
    assert.equal(offerQty(setOfferQty(offer, 'log', 5, 10), 'log'), 5);
    assert.equal(offerQty(setOfferQty(offer, 'log', 99, 10), 'log'), 10);
    assert.equal(offerQty(setOfferQty(offer, 'log', 999, 1000), 'log'), TRADE_MAX_ITEM_QTY);
    assert.equal(offerQty(setOfferQty(offer, 'log', 0, 10), 'log'), 0);
    assert.equal(offerQty(addOfferItem(offer, 'log', 2), 'log'), 1);
    assert.equal(offerQty(addOfferItem({ items: { log: 2 } }, 'log', 2), 'log'), 2);
});

test('обмен: число разных предметов ограничено', () => {
    let offer = { items: {}, coins: 0 };
    for (let i = 0; i < TRADE_MAX_ITEMS + 3; i += 1) offer = addOfferItem(offer, 'item' + i, 9);
    assert.equal(Object.keys(offer.items).length, TRADE_MAX_ITEMS);
    offer = setOfferQty(offer, 'item0', 3, 9);
    assert.equal(offer.items.item0, 3);
    assert.equal(Object.keys(offer.items).length, TRADE_MAX_ITEMS);
    offer = setOfferQty(offer, 'item0', 0, 9);
    assert.equal(Object.prototype.hasOwnProperty.call(offer.items, 'item0'), false);
    assert.equal(Object.keys(offer.items).length, TRADE_MAX_ITEMS - 1);
});

test('обмен: монеты не больше баланса и лимита', () => {
    assert.equal(setOfferCoins({ items: {}, coins: 0 }, 50, 30).coins, 30);
    assert.equal(setOfferCoins({ items: {}, coins: 0 }, 500000, 1000000).coins, 100000);
    assert.equal(setOfferCoins({ items: {}, coins: 0 }, -10, 100).coins, 0);
});

test('обмен: ключ предложения стабилен и порядок не важен', () => {
    assert.equal(offerKey({ items: { ore: 2, log: 3 }, coins: 5 }), offerKey({ items: { log: 3, ore: 2 }, coins: '5' }));
    assert.equal(offerKey({ items: { log: 0 }, coins: 0 }), '|0');
    assert.deepEqual(offerList({ items: { ore: 2, log: 3 } }), [{ key: 'log', qty: 3 }, { key: 'ore', qty: 2 }]);
});

test('обмен: подписи состояния', () => {
    assert.equal(tradeStatus(null).kind, 'wait');
    assert.equal(tradeStatus({ state: 'done' }).kind, 'done');
    assert.equal(tradeStatus({ state: 'cancelled' }).kind, 'closed');
    assert.equal(tradeStatus({ state: 'expired' }).kind, 'closed');
    assert.equal(tradeStatus({ state: 'reserved' }).kind, 'ready');
    assert.equal(tradeStatus({ state: 'open', me: { ready: true }, them: { ready: true, name: 'Лес' } }).kind, 'ready');
    assert.equal(tradeStatus({ state: 'open', me: { ready: true }, them: { ready: false, name: 'Лес' } }).kind, 'wait');
    assert.equal(tradeStatus({ state: 'open', me: { ready: false }, them: { ready: true, name: 'Лес' } }).kind, 'theirs');
    assert.equal(tradeStatus({ state: 'open', me: {}, them: {} }).kind, 'open');
});
