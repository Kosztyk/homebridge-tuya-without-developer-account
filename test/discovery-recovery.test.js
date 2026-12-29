'use strict';

const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const { TuyaPlatform } = require('../dist/platform');
const Api = require('../dist/cloud/api/TuyaHACloudAPI').default;
const Manager = require('../dist/cloud/device/TuyaHADeviceManager').default;

let hap;
before(async () => { hap = await import('@homebridge/hap-nodejs'); });
const log = { info() {}, debug() {}, warn() {}, error() {} };
const ok = result => ({ success: true, result });
const refused = { success: false, code: 1106, msg: 'do not log vendor text' };
const isUnavailable = status => status === hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE;

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tuya-start-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const state = { fail: '', starts: 0, stops: 0, commands: 0, registered: [], removed: [], timers: new Set() };
  const api = Object.assign(new EventEmitter(), {
    hap, user: { storagePath: () => root, persistPath: () => root },
    platformAccessory: class extends hap.Accessory { context = {}; },
    registerPlatformAccessories: (_plugin, _platform, items) => state.registered.push(...items),
    unregisterPlatformAccessories: (_plugin, _platform, items) => state.removed.push(...items),
    updatePlatformAccessories() {},
  });
  const platform = new TuyaPlatform(log, { options: { userCode: 'test' } }, api);
  t.after(() => api.emit('shutdown'));
  const load = (id, subtype) => {
    const acc = new api.platformAccessory('Test ' + id, hap.uuid.generate(id));
    acc.context.deviceID = id;
    const service = acc.addService(hap.Service.Switch, 'Kitchen', subtype);
    const on = service.getCharacteristic(hap.Characteristic.On);
    on.updateValue(true);
    platform.configureAccessory(acc);
    return { acc, on };
  };
  const a = load('one', 'switch_1');
  const b = load('two', 'switch_1');
  const scene = load('scene1');
  const obsolete = load('obsolete');
  const cache = [...platform.cachedAccessories];
  t.mock.method(platform, 'readAuthData', async () => state.fail === 'auth' ? undefined : {
    userCode: 'test', endpoint: 'https://example.invalid', terminalId: 'test',
    tokenInfo: { access_token: 'a', refresh_token: 'b', uid: 'uid' },
  });
  t.mock.method(Manager.prototype, 'startMQ', async () => { state.starts++; });
  t.mock.method(Manager.prototype, 'stopMQ', () => { state.stops++; });
  t.mock.method(Api.prototype, 'get', async (url, opts) => {
    if (url.endsWith('/homes')) {
      if (state.fail === 'network') throw new Error('offline');
      if (state.fail === 'home') return refused;
      if (state.fail === 'empty homes') return ok([]);
      return ok([{ ownerId: 'one' }, { ownerId: 'two' }]);
    }
    const home = opts?.homeId;
    if (url.endsWith('/devices')) {
      if (home === 'two' && state.fail === 'device') return refused;
      if (home === 'two' && state.fail === 'malformed') return ok(null);
      if (state.fail === 'empty inventory') return ok([]);
      if (state.motion && home === 'two') return ok([{ id: home, name: home, category: 'zd', status: { shock_state: 'idle' } }]);
      return ok([{ id: home, name: home, category: 'kg', product_id: 'plug', status: { switch_1: false } }]);
    }
    if (url.endsWith('/scenes')) {
      if (home === 'two' && state.fail === 'scene') return refused;
      if (home === 'two' && state.fail === 'scene malformed') return ok([{}]);
      return ok(home === 'one' && state.fail !== 'empty inventory' ? [{ scene_id: 'scene1', name: 'Evening' }] : []);
    }
    assert.ok(url.endsWith('/specifications'));
    if (state.fail === 'schema' && url.includes('/two/')) return refused;
    if (state.motion && url.includes('/two/')) return ok({ status: [{ code: 'shock_state', type: 'Enum', values: '{}' }] });
    const prop = { code: 'switch_1', type: 'Boolean', values: '{}' };
    return ok({ status: [prop], functions: [prop] });
  });
  t.mock.method(Api.prototype, 'post', async () => { state.commands++; return ok(true); });
  const realTimeout = global.setTimeout;
  const realClear = global.clearTimeout;
  t.mock.method(global, 'setTimeout', (callback, delay, ...args) => {
    if (![10000, 20000, 40000, 80000, 160000, 300000].includes(delay)) return realTimeout(callback, delay, ...args);
    const timer = { callback, delay, unref() {} };
    state.timers.add(timer);
    return timer;
  });
  t.mock.method(global, 'clearTimeout', timer => {
    if (!state.timers.delete(timer)) realClear(timer);
  });
  const retry = async () => {
    assert.equal(state.timers.size, 1);
    const [timer] = state.timers;
    state.timers.delete(timer);
    await timer.callback();
    return timer.delay;
  };
  const launch = () => api.listeners('didFinishLaunching')[0]();
  return { api, platform, state, a, b, scene, obsolete, cache, launch, retry, root };
}

test('startup outages and incomplete multi-home inventories preserve every cached accessory until recovery', async t => {
  const { platform, state, a, b, scene, obsolete, cache, launch, retry, root } = fixture(t);
  const oldList = path.join(root, 'TuyaDeviceList.uid.json');
  fs.writeFileSync(oldList, 'last known good');
  await assert.rejects(a.on.handleGetRequest(), isUnavailable);
  await assert.rejects(a.on.handleSetRequest(false), isUnavailable);
  assert.equal(a.on.value, true);
  const delays = [];
  for (const reason of ['network', 'auth', 'home', 'empty homes', 'device', 'malformed', 'scene', 'scene malformed']) {
    state.fail = reason;
    if (!state.timers.size) await Promise.all([launch(), launch()]);
    else delays.push(await retry());
    await launch();
    assert.equal(state.timers.size, 1);
    assert.deepEqual(platform.cachedAccessories, cache);
    assert.deepEqual(state.removed, []);
    assert.deepEqual(state.registered, []);
    assert.equal(state.starts, 0);
    assert.equal(fs.readFileSync(oldList, 'utf8'), 'last known good');
    await assert.rejects(b.on.handleGetRequest(), isUnavailable);
    await assert.rejects(scene.on.handleSetRequest(true), isUnavailable);
    assert.equal(state.commands, 0);
  }
  assert.deepEqual(delays, [10000, 20000, 40000, 80000, 160000, 300000, 300000]);
  state.fail = '';
  await retry();
  assert.equal(platform.initialized, true);
  assert.equal(state.timers.size, 0);
  assert.deepEqual(state.removed, [obsolete.acc]);
  assert.deepEqual(state.registered, []);
  assert.equal(platform.accessoryHandlers.length, 3);
  assert.equal(platform.getAccessoryHandler('one').accessory, a.acc);
  assert.equal(await a.on.handleGetRequest(), false);
  assert.equal(await b.on.handleGetRequest(), false);
  assert.equal(await scene.on.handleGetRequest(), false);
  await a.on.handleSetRequest(true);
  assert.equal(state.commands, 1);
  assert.equal(await a.on.handleGetRequest(), true);
  await launch();
  assert.equal(state.starts, 1);
  assert.equal(platform.deviceManager.listenerCount(Manager.Events.DEVICE_ADD), 1);
});

test('push-only motion sensors recover without a getter and stale switches remain unwritable', async t => {
  const { state, platform, b, launch, retry } = fixture(t);
  state.motion = true;
  const sensor = b.acc.addService(hap.Service.MotionSensor);
  const motion = sensor.getCharacteristic(hap.Characteristic.MotionDetected);
  platform.guardCachedAccessory(b.acc);
  state.fail = 'network';
  await launch();
  await assert.rejects(motion.handleGetRequest(), isUnavailable);
  state.fail = '';
  await retry();
  assert.equal(await motion.handleGetRequest(), false);
  motion.updateValue(true);
  assert.equal(await motion.handleGetRequest(), true);
  await assert.rejects(b.on.handleSetRequest(true), isUnavailable);
  assert.equal(state.commands, 0);
});

test('one missing specification delays cleanup and recovers without duplicate listeners or MQTT sessions', async t => {
  const { state, platform, a, b, launch, retry, obsolete, root } = fixture(t);
  const file = path.join(root, 'TuyaDeviceList.uid.json');
  fs.writeFileSync(file, 'previous inventory');
  state.fail = 'schema';
  await launch();
  assert.deepEqual(state.removed, []);
  assert.equal(await a.on.handleGetRequest(), false);
  await assert.rejects(b.on.handleSetRequest(true), isUnavailable);
  const handler = platform.getAccessoryHandler('one');
  await retry();
  assert.equal(fs.readFileSync(file, 'utf8'), 'previous inventory');
  assert.deepEqual(state.removed, []);
  state.fail = '';
  await retry();
  assert.deepEqual(state.removed, [obsolete.acc]);
  assert.equal(platform.getAccessoryHandler('one'), handler);
  const restored = JSON.parse(fs.readFileSync(file, 'utf8')).find(item => item.id === 'two');
  assert.equal(restored.schema[0].code, 'switch_1');
  assert.equal(await b.on.handleGetRequest(), false);
  assert.equal(state.starts, 1);
  assert.equal(state.timers.size, 0);
});

test('a valid empty inventory remains distinct from failed list requests', async t => {
  const { state, launch, cache } = fixture(t);
  state.fail = 'empty inventory';
  await launch();
  assert.deepEqual(state.removed, cache);
  assert.equal(state.timers.size, 0);
});

test('shutdown cancels pending initialization and ignores late retries', async t => {
  const { state, api, launch } = fixture(t);
  state.fail = 'network';
  await launch();
  const [timer] = state.timers;
  api.emit('shutdown');
  assert.equal(state.timers.size, 0);
  state.fail = '';
  await timer.callback();
  assert.equal(state.starts, 0);
  assert.equal(state.removed.length, 0);
});

test('a failed home lookup cannot replace the last complete manager inventory', async () => {
  const manager = new Manager({ log });
  const previous = manager.devices = [{ id: 'old' }];
  manager.getHomeDeviceList = async id => id === 'first' ? ok([]) : refused;
  await assert.rejects(manager.updateDevices(['first', 'second']), /device list unavailable/);
  assert.equal(manager.devices, previous);
  manager.api.get = async () => ok([{ name: 'invalid' }]);
  await assert.rejects(manager.getHomeList(), /Invalid entry/);
  await assert.rejects(manager.getSceneList('home'), /Invalid entry/);
});

test('command timeouts have a finite deadline and never replay a device command or scene', async t => {
  const api = new Api('test', 'test', 'https://example.invalid', undefined, log);
  let attempts = 0;
  t.mock.method(https, 'request', options => {
    assert.ok(options.signal instanceof AbortSignal);
    const request = new EventEmitter();
    request.write = () => {};
    request.end = () => {
      attempts++;
      request.emit('error', Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }));
    };
    return request;
  });
  for (const url of ['/v1.1/m/thing/one/commands', '/v1.0/m/scene/ha/trigger']) {
    await assert.rejects(api.post(url, null, {}), /ETIMEDOUT/);
  }
  assert.equal(attempts, 2);
  await assert.rejects(api.request('POST', '/v1.1/m/thing/one/commands', null, {}, { deadline: Date.now() - 1 }), /ETIMEDOUT/);
  assert.equal(attempts, 2);
});
