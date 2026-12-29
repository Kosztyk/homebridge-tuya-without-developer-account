'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const vm = require('node:vm');

function credentials(id = 'first') {
    return { success: true, result: {
        clientId: id, username: 'test', password: 'synthetic-secret',
        url: 'ssl://broker.invalid:8883', expireTime: 300,
        topic: { ownerId: { sub: id + '/{ownerId}' }, devId: { sub: id + '/{devId}' } },
    } };
}

// Use a private clock and broker so tests do not alter global timers or contact Tuya.
function fixture(t) {
    const filename = require.resolve('../dist/cloud/api/TuyaHASharingMQ');
    const realRequire = createRequire(filename);
    const clients = [], requests = [], replies = [], logs = [], timers = new Set();
    const log = (...args) => logs.push(args.join(' '));
    const api = { async post(url) {
        requests.push(url);
        const reply = replies.shift();
        if (reply instanceof Error) throw reply;
        return reply;
    } };
    const mqtt = { connect(url, options) {
        const client = Object.assign(new EventEmitter(), {
            url, options, ended: false, topics: [],
            subscribe(topics) { this.topics.push(...[topics].flat()); },
            end() { this.ended = true; this.emit('close'); this.emit('end'); },
            report(value) { this.emit('message', 'status', Buffer.from(JSON.stringify({ value }))); },
        });
        clients.push(client);
        return client;
    } };
    const exports = {};
    vm.runInNewContext(readFileSync(filename, 'utf8'), {
        exports, require: name => name === 'mqtt' ? mqtt : realRequire(name),
        setTimeout(callback, ms) {
            const timer = { callback, ms };
            timers.add(timer);
            return timer;
        },
        clearTimeout(timer) { timers.delete(timer); },
    });
    const mq = new exports.default(api, ['home'], [{ id: 'leak' }, { id: 'door', support_local: true }],
        { info: log, warn: log, error: log, debug: log });
    t.after(() => {
        mq.stop();
        assert.equal(timers.size, 0);
        assert.doesNotMatch(logs.join(' '), /synthetic-secret/);
    });
    function next() {
        assert.equal(timers.size, 1, 'there must only be one renewal or retry timer');
        return [...timers][0];
    }
    function tick() {
        const timer = next();
        timers.delete(timer);
        return timer.callback();
    }
    return { mq, clients, mqtt, requests, replies, next, tick, timers };
}

test('failed renewal retains the live broker until its replacement connects and resubscribes', async t => {
    const { mq, clients, replies, tick, next } = fixture(t);
    const reports = [];
    mq.addMessageListener(message => reports.push(message.value));
    replies.push(credentials(), { success: false, code: 1106, msg: 'synthetic-secret' },
        new Error('synthetic-secret'), credentials('second'));
    await mq.start();
    const first = clients[0];
    first.emit('connect');
    assert.equal(first.url, 'mqtts://broker.invalid:8883');
    assert.equal(first.options.reconnectPeriod, 0);
    assert.deepEqual(first.topics, ['first/home', 'first/leak/sta', 'first/door/pen']);
    assert.equal(next().ms, 240000);
    await tick();
    assert.equal(next().ms, 5000);
    first.report(1);
    await tick();
    assert.equal(next().ms, 10000);
    first.report(2);
    await tick();
    const second = clients[1];
    assert.equal(first.ended, false);
    assert.equal(mq.config.clientId, 'first');
    first.report(3);
    second.emit('connect');
    assert.equal(first.ended, true);
    assert.equal(mq.client, second);
    assert.deepEqual(second.topics, ['second/home', 'second/leak/sta', 'second/door/pen']);
    first.emit('error', new Error('retired broker'));
    first.report(4);
    second.report(5);
    assert.deepEqual(reports, [1, 2, 3, 5]);
    assert.equal(next().ms, 240000);
    second.emit('error', new Error('synthetic-secret'));
    second.emit('close');
    second.emit('end');
    assert.equal(next().ms, 5000);
});

test('first login retries transport, empty, malformed and synchronous broker failures with capped backoff', async t => {
    const { mq, mqtt, replies, tick, next, clients } = fixture(t);
    replies.push(new Error('synthetic-secret'), null, { success: true, result: {} }, credentials(),
        ...Array(5).fill({ success: false }), credentials());
    await mq.start();
    const connect = mqtt.connect;
    mqtt.connect = () => { throw new Error('synthetic-secret'); };
    for (const delay of [5, 10, 20, 40, 80, 160, 300, 300, 300]) {
        assert.equal(next().ms, delay * 1000);
        if (delay === 40) mqtt.connect = connect;
        await tick();
    }
    assert.equal(clients.length, 1);
    clients[0].emit('connect');
    assert.equal(next().ms, 240000);
    clients[0].emit('close');
    assert.equal(next().ms, 5000);
});

test('shutdown cancels renewal and ignores old pending credentials after a restart', async t => {
    const { mq, clients, replies, requests, timers, tick, next } = fixture(t);
    let resolve;
    replies.push(credentials(), new Promise(done => { resolve = done; }), credentials('restart'));
    await mq.start();
    clients[0].emit('connect');
    const retiredTimer = next();
    const waiting = tick();
    const concurrent = mq.start();
    assert.equal(requests.length, 2);
    mq.stop();
    assert.equal(clients[0].ended, true);
    assert.equal(timers.size, 0);
    await mq.start();
    clients[1].emit('connect');
    resolve(credentials('stale'));
    await Promise.all([waiting, concurrent]);
    await retiredTimer.callback();
    assert.equal(clients.length, 2);
    assert.equal(requests.length, 3);
    assert.equal(mq.config.clientId, 'restart');
    assert.equal(next().ms, 240000);
    mq.stop();
    clients[1].emit('error', new Error('late error'));
    clients[1].emit('close');
    assert.equal(timers.size, 0);
});

test('a disconnect during a slow failed credential request cannot swallow the retry', async t => {
    const { mq, clients, replies, tick, next } = fixture(t);
    let reject;
    replies.push(credentials(), new Promise((_, fail) => { reject = fail; }), credentials('restored'));
    await mq.start();
    clients[0].emit('connect');
    const pending = tick();
    clients[0].emit('close');
    const overlappingRetry = tick();
    reject(new Error('network timeout'));
    await Promise.all([pending, overlappingRetry]);
    assert.ok(next().ms <= 300000);
    await tick();
    assert.equal(clients.length, 2);
    mq.stop();
    assert.ok(clients.every(client => client.ended));
});
