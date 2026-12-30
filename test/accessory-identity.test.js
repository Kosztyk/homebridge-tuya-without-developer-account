'use strict';

const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { TuyaPlatform } = require('../dist/platform');
const Device = require('../dist/cloud/device/TuyaDevice').default;
const Manager = require('../dist/cloud/device/TuyaHADeviceManager').default;
const { PLUGIN_NAME, PLATFORM_NAME } = require('../dist/settings');

let HomebridgeAPI;
before(async () => {
  // Exercise the real Homebridge cache serializer and registration events.
  const entry = path.join(path.dirname(require.resolve('homebridge')), 'api.js');
  ({ HomebridgeAPI } = await import(pathToFileURL(entry).href));
});

function device(id, name, category = 'kg', codes = ['switch_1', 'switch_2']) {
  return new Device({
    id, name, category, uuid: 'serial-' + id, product_id: 'sample', online: true,
    schema: codes.map(code => ({ code, type: 'Boolean', mode: 'rw' })),
    status: codes.map(code => ({ code, value: false })),
  });
}

function setup(t, storage = fs.mkdtempSync(path.join(os.tmpdir(), 'tuya-names-'))) {
  t.after(() => fs.rmSync(storage, { recursive: true, force: true }));
  return async (devices, options = {}, cache = []) => {
    const api = new HomebridgeAPI();
    api.user = { storagePath: () => storage, persistPath: () => storage };
    const log = { info() {}, warn() {}, debug() {}, error(...args) { assert.fail(args.join(' ')); } };
    const platform = new TuyaPlatform(log, { options: { userCode: 'test', ...options } }, api);
    const manager = new Manager({ log });
    manager.devices = devices;
    manager.startMQ = async () => {};
    platform.initQrCloudProject = async () => {
      platform.deviceManager = manager;
      return devices;
    };
    const events = { added: [], removed: [], updated: [], external: [] };
    api.on('registerPlatformAccessories', list => events.added.push(...list));
    api.on('unregisterPlatformAccessories', list => events.removed.push(...list));
    api.on('updatePlatformAccessories', list => events.updated.push(...list));
    api.on('publishExternalAccessories', list => events.external.push(...list));
    const restored = cache.map(record => api.platformAccessory.deserialize(JSON.parse(record)));
    const priorServices = restored.map(a => [...a.services]);
    for (const acc of restored) platform.configureAccessory(acc);
    await platform.initDevices();
    t.after(() => api.emit('shutdown'));
    const snapshot = () => platform.accessoryHandlers.map(h => JSON.stringify(api.platformAccessory.serialize(h.accessory)));
    return { api, hap: api.hap, platform, manager, events, restored, priorServices, snapshot };
  };
}

function checkName(hap, service, name) {
  assert.ok(service);
  assert.equal(service.getCharacteristic(hap.Characteristic.Name).value, name);
  assert.equal(service.getCharacteristic(hap.Characteristic.ConfiguredName).value, name);
  if (service.UUID !== hap.Service.AccessoryInformation.UUID) assert.equal(service.displayName, name);
}

function checkInPlace(state) {
  assert.equal(state.events.added.length, 0);
  assert.equal(state.events.removed.length, 0);
  assert.equal(state.events.external.length, 0);
  for (const [i, acc] of state.restored.entries()) {
    assert.equal(state.platform.getAccessoryHandler(acc.context.deviceID).accessory, acc);
    for (const service of state.priorServices[i]) assert.ok(acc.services.includes(service));
  }
}

test('saving, changing and clearing a channel label preserves UUIDs, services and the other accessory', async t => {
  const boot = setup(t);
  const devices = () => [device('one', 'Kitchen'), device('two', 'Bathroom', 'cz')];
  const initial = await boot(devices(), { homeKitNameReimportToken: 'stale' });
  const { hap } = initial;
  assert.deepEqual(initial.events.added.map(a => a.UUID), ['one', 'two'].map(id => hap.uuid.generate(id)));
  let cache = initial.snapshot();
  for (const label of ['Kitchen Lamp', 'Coffee Maker', 'Coffee Maker', undefined]) {
    const state = await boot(devices(), {
      homeKitNameReimportToken: 'ignored-' + label,
      deviceOverrides: label ? [{ id: 'one', switchNames: { switch_1: label } }] : [],
    }, cache);
    checkInPlace(state);
    const [one, two] = state.restored;
    assert.equal(one.UUID, hap.uuid.generate('one'));
    assert.equal(two.UUID, hap.uuid.generate('two'));
    assert.equal(state.manager.getDevice('one').configChanged, false);
    checkName(hap, one.getServiceById(hap.Service.Switch, 'switch_1'), label || 'Kitchen 1');
    checkName(hap, one.getServiceById(hap.Service.Switch, 'switch_2'), 'Kitchen 2');
    checkName(hap, two.getServiceById(hap.Service.Outlet, 'switch_1'), 'Bathroom 1');
    assert.ok(!state.events.updated.includes(two));
    if (label === 'Kitchen Lamp' || !label) assert.ok(state.events.updated.includes(one));
    cache = state.snapshot();
  }
});

test('older, noncanonical cached UUIDs survive the upgrade, a Tuya app rename, and another restart', async t => {
  const boot = setup(t);
  const api = new HomebridgeAPI();
  const { hap } = api;
  const oldUUID = hap.uuid.generate('previously-paired-identity');
  const old = new api.platformAccessory('Old Hall', oldUUID);
  old.context.deviceID = 'hall';
  old.context.homebridgeServiceNames = { switch_1: 'Old Hall 1', switch_2: 'Desk Lamp' };
  old.addService(hap.Service.Switch, 'Old Hall 1', 'switch_1');
  old.addService(hap.Service.Switch, 'Desk Lamp', 'switch_2');
  api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [old]);
  const cache = [JSON.stringify(api.platformAccessory.serialize(old))];
  const state = await boot([device('hall', 'Entry')], { homeKitNameReimportToken: 'old-token' }, cache);
  checkInPlace(state);
  const [acc] = state.restored;
  assert.equal(acc.UUID, oldUUID);
  assert.equal(acc.displayName, 'Entry');
  checkName(hap, acc.getService(hap.Service.AccessoryInformation), 'Entry');
  checkName(hap, acc.getServiceById(hap.Service.Switch, 'switch_1'), 'Entry 1');
  checkName(hap, acc.getServiceById(hap.Service.Switch, 'switch_2'), 'Desk Lamp');
  const again = await boot([device('hall', 'Front Hall')], {}, state.snapshot());
  checkInPlace(again);
  assert.equal(again.restored[0].UUID, oldUUID);
  checkName(hap, again.restored[0].getServiceById(hap.Service.Switch, 'switch_1'), 'Front Hall 1');
});

test('live Tuya renames update generated labels and keep channel overrides and controls in place', async t => {
  const boot = setup(t);
  const d = device('desk', 'Office', 'cz', ['switch_1', 'switch_2', 'switch_usb1']);
  const state = await boot([d], { syncHomebridgeNamesToHomeKit: false,
    deviceOverrides: [{ id: d.id, switchNames: { switch_2: 'Monitor' } }] });
  const { hap, manager, events } = state;
  const [acc] = events.added;
  const channels = d.schema.map(s => acc.getServiceById(hap.Service.Outlet, s.code));
  const on = channels[0].getCharacteristic(hap.Characteristic.On);
  assert.equal(events.updated.length, 0);
  await manager.onDeviceOther(d.id, 'nameUpdate', { bizData: { name: 'Work Room' } });
  assert.equal(acc.displayName, 'Work Room');
  checkName(hap, acc.getService(hap.Service.AccessoryInformation), 'Work Room');
  checkName(hap, channels[0], 'Work Room 1');
  checkName(hap, channels[1], 'Monitor');
  checkName(hap, channels[2], 'Work Room 3');
  assert.equal(acc.getServiceById(hap.Service.Outlet, 'switch_1').getCharacteristic(hap.Characteristic.On), on);
  assert.equal(await on.handleGetRequest(), false);
  assert.deepEqual(events.updated, [acc]);
  manager.emit(Manager.Events.DEVICE_ADD, d);
  assert.equal(events.added.length, 1);
  assert.equal(events.removed.length, 0);
  assert.equal(acc.UUID, hap.uuid.generate(d.id));
});

test('editing names leaves the cached extra service intact and a real removal still unregisters the device', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tuya-rename-upgrade-'));
  const boot = setup(t, dir);
  const first = await boot([device('lamp', 'Lamp')]);
  const legacyDir = path.join(dir, 'tuya-cloud-configs');
  fs.mkdirSync(legacyDir, { recursive: true });
  fs.writeFileSync(path.join(legacyDir, 'lamp.hash'), 'old-name-dependent-hash');
  const state = await boot([device('lamp', 'Lamp', 'kg', ['switch_1'])],
    { deviceOverrides: [{id: 'lamp', switchNames: { switch_1: 'Sofa Light' }}] }, first.snapshot());
  checkInPlace(state);
  assert.equal(state.manager.getDevice('lamp').configChanged, false);
  await state.manager.onDeviceOther('lamp', 'delete', {});
  assert.deepEqual(state.events.removed, state.restored);
});

test('a channel override keeps an external outlet external with a stable device-only UUID', async t => {
  const boot = setup(t);
  for (const name of ['Patio', 'Garden']) {
    const d = device('external', name, 'cz');
    if (name === 'Garden') d.uuid = d.id; // Tuya also returns the ID as the UUID.
    const state = await boot([d], { homeKitNameReimportToken: name, deviceOverrides: [
      { id: 'sample', unbridged: true, switchNames: { switch_2: 'Porch Fan' } },
      { id: d.id, switchNames: { switch_1: name + ' Lights' } },
    ] });
    assert.equal(state.events.external.length, 1);
    const [acc] = state.events.external;
    assert.equal(acc.UUID, state.hap.uuid.generate(d.id));
    checkName(state.hap, acc.getServiceById(state.hap.Service.Outlet, 'switch_1'), name + ' Lights');
    checkName(state.hap, acc.getServiceById(state.hap.Service.Outlet, 'switch_2'), 'Porch Fan');
    await state.manager.onDeviceOther(d.id, 'nameUpdate', {bizData:{ name: 'Porch' }});
    assert.equal(acc.displayName, 'Porch');
    assert.equal(state.events.updated.length, 0);
    assert.equal(state.events.added.length, 0);
  }
});
