'use strict';

const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const DeviceManager = require('../dist/cloud/device/TuyaHADeviceManager').default;
const BaseAccessory = require('../dist/shared/accessories/BaseAccessory').default;
const SecuritySystem = require('../dist/shared/accessories/SecuritySystemAccessory').default;
const Heater = require('../dist/shared/accessories/HeaterAccessory').default;
const { configureLight } = require('../dist/shared/accessories/characteristic/Light');

let hap;
before(async () => { hap = await import('@homebridge/hap-nodejs'); });
const accepted = { success: true, result: true };
const communicationFailure = error => error instanceof hap.HapStatusError && error.hapStatus === -70402;

function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}

function fixture(values, Handler = BaseAccessory) {
    const id = 'command-test';
    const accessory = new hap.Accessory('Test Device', hap.uuid.generate(id));
    accessory.context = { deviceID: id };
    const device = {
        id, uuid: id, product_id: 'sample', name: 'Test Device', online: true,
        schema: Object.keys(values).map(code => ({ code, mode: 'rw' })),
        status: Object.entries(values).map(([code, value]) => ({ code, value })),
    };
    const log = { debug() {}, info() {}, warn() {}, error() {} };
    const manager = new DeviceManager({ log, post: async () => accepted });
    manager.devices = [device];
    const events = [];
    manager.on(DeviceManager.Events.DEVICE_STATUS_UPDATE, (_device, status) => events.push(status));
    const platform = {
        api: { hap }, deviceManager: manager, options: {}, log,
        getDeviceSchemaConfig: () => undefined, getDeviceConfig: () => ({}),
    };
    const handler = new Handler(platform, accessory);
    handler.configureServices();
    return { accessory, device, handler, manager, events, platform };
}

test('rejected, missing and malformed QR acknowledgements never arm the alarm or emit a success update', async () => {
    const { accessory, device, manager, events } = fixture({ master_mode: 'disarmed', sos_state: false }, SecuritySystem);
    const service = accessory.getService(hap.Service.SecuritySystem);
    const target = service.getCharacteristic(hap.Characteristic.SecuritySystemTargetState);
    const current = service.getCharacteristic(hap.Characteristic.SecuritySystemCurrentState);
    const initial = structuredClone(device.status);
    for (const reply of [{ success: false }, { success: true, result: false }, { success: true }, null]) {
        manager.api.post = async () => reply;
        await assert.rejects(target.handleSetRequest(1), status => status === -70402);
        assert.equal(await target.handleGetRequest(), 3);
        assert.equal(await current.handleGetRequest(), 3);
        assert.deepEqual(device.status, initial);
        assert.deepEqual(events, []);
    }
});

test('night arm waits for acknowledgement, and a failed disarm preserves the previous mode', async () => {
    const { accessory, handler, manager } = fixture({ master_mode: 'home', sos_state: false }, SecuritySystem);
    const target = accessory.getService(hap.Service.SecuritySystem).getCharacteristic(hap.Characteristic.SecuritySystemTargetState);
    const started = deferred(), reply = deferred();
    manager.api.post = () => { started.resolve(); return reply.promise; };
    const write = target.handleSetRequest(2);
    await started.promise;
    assert.equal(await target.handleGetRequest(), 0);
    assert.equal(handler.isNightArm, false);
    reply.resolve(accepted);
    await write;
    assert.equal(await target.handleGetRequest(), 2);
    let commands;
    manager.api.post = async (_url, _params, body) => { commands = body.commands; throw new Error('timeout'); };
    await assert.rejects(target.handleSetRequest(3), status => status === -70402);
    assert.deepEqual(commands, [{ code: 'master_mode', value: 'disarmed' }, { code: 'sos_state', value: false }]);
    assert.equal(await target.handleGetRequest(), 2);
});

test('scene refusal and transport failure reject the trigger and leave the switch off', async () => {
    const Scene = require('../dist/shared/accessories/SceneAccessory').default;
    const { accessory, manager } = fixture({}, Scene);
    const trigger = accessory.getService(hap.Service.Switch).getCharacteristic(hap.Characteristic.On);
    for (const reply of [{ success: false }, { success: true, result: false }, undefined]) {
        manager.api.post = async () => {
            if (!reply) throw new Error('timed out');
            return reply;
        };
        await assert.rejects(trigger.handleSetRequest(true), status => status === -70402);
        assert.equal(await trigger.handleGetRequest(), false);
    }
});

test('heater stays active while a debounced power-off is pending and after a transport failure', async () => {
    const { accessory, handler, manager, events } = fixture({ switch: true, work_state: 'heating' }, Heater);
    const service = accessory.getService(hap.Service.HeaterCooler);
    assert.equal(service.getCharacteristic(hap.Characteristic.TargetHeaterCoolerState).value, hap.Characteristic.TargetHeaterCoolerState.HEAT);
    const active = service.getCharacteristic(hap.Characteristic.Active);
    const state = service.getCharacteristic(hap.Characteristic.CurrentHeaterCoolerState);
    await handler.updateAllValues();
    const started = deferred(), reply = deferred();
    manager.api.post = async () => { started.resolve(); await reply.promise; throw new Error('timeout'); };
    let settled = false;
    const write = active.handleSetRequest(0).finally(() => { settled = true; });
    await started.promise;
    assert.equal(settled, false);
    assert.equal(await active.handleGetRequest(), 1);
    assert.equal(await state.handleGetRequest(), hap.Characteristic.CurrentHeaterCoolerState.HEATING);
    reply.resolve();
    await assert.rejects(write, status => status === -70402);
    assert.equal(await active.handleGetRequest(), 1);
    assert.deepEqual(events, []);
    manager.api.post = async () => accepted;
    await active.handleSetRequest(0);
    assert.equal(await active.handleGetRequest(), 0);
    assert.deepEqual(events, [[{ code: 'switch', value: false }]]);
});

test('all debounced callers see failure and a separate in-flight batch is retained', async () => {
    const { handler, manager, device } = fixture({ temp_set: 20 });
    const started = deferred(), reply = deferred();
    const sent = [];
    manager.api.post = async (_url, _params, { commands }) => {
        sent.push(commands);
        started.resolve();
        return sent.length === 1 ? reply.promise : accepted;
    };
    const write = value => handler.sendCommands([{ code: 'temp_set', value }], true);
    const first = assert.rejects(write(21), communicationFailure);
    const second = assert.rejects(write(22), communicationFailure);
    await started.promise;
    assert.deepEqual(sent, [[{ code: 'temp_set', value: 22 }]]);
    const third = write(23);
    handler.flushCommands();
    assert.equal(device.status[0].value, 20);
    reply.resolve({ success: false });
    await Promise.all([first, second, third]);
    assert.deepEqual(sent[1], [{ code: 'temp_set', value: 23 }]);
    assert.equal(device.status[0].value, 23);
    assert.equal(handler.pendingWrites.size, 0);
});

test('a late command acknowledgement cannot overwrite a fresh status report, even a repeated one', async () => {
    const { handler, manager, device, events } = fixture({ switch: true });
    manager.api.post = async () => {
        manager.onDeviceReport(device.id, [{ code: 'switch', value: true }]);
        return accepted;
    };
    await assert.rejects(handler.sendCommands([{ code: 'switch', value: false }]), communicationFailure);
    assert.equal(device.status[0].value, true);
    assert.deepEqual(events, [[{ code: 'switch', value: true }]]);
});

test('offline, absent and expired commands are rejected before dispatch', async () => {
    const { handler, manager, device } = fixture({ switch: true });
    let count = 0;
    manager.api.post = async () => { count++; return accepted; };
    const commands = [{ code: 'switch', value: false }];
    await assert.rejects(handler.enqueueCommands(commands, Date.now() - 3000), communicationFailure);
    device.online = false;
    await assert.rejects(handler.sendCommands(commands, true), communicationFailure);
    manager.devices = [];
    await assert.rejects(handler.sendCommands(commands), communicationFailure);
    assert.equal(count, 0);
    assert.equal(device.status[0].value, true);
});

test('failed local and cloud sends retain the last value, a confirmed fallback updates it', async () => {
    const { handler, manager, platform, device } = fixture({ switch: true });
    const local = structuredClone(device);
    platform.localDeviceManager = { getDevice: () => local, sendCommands: async () => false };
    const commands = [{ code: 'switch', value: false }];
    manager.api.post = async () => ({ success: false });
    await assert.rejects(handler.sendCommands(commands), communicationFailure);
    assert.equal(local.status[0].value, true);
    manager.api.post = async () => accepted;
    await handler.sendCommands(commands);
    assert.equal(local.status[0].value, false);
});

test('linked colour writes compose without exposing tentative values through HomeKit', async () => {
    const old = JSON.stringify({ h: 20, s: 10, v: 500 });
    const { handler, accessory, manager } = fixture({ switch: true, colour_data: old });
    const service = accessory.addService(hap.Service.Lightbulb, 'Lamp');
    configureLight(handler, service, { code: 'switch' }, undefined, undefined, { code: 'colour_data' });
    const hue = service.getCharacteristic(hap.Characteristic.Hue);
    const saturation = service.getCharacteristic(hap.Characteristic.Saturation);
    const started = deferred(), reply = deferred();
    manager.api.post = async (_url, _params, { commands }) => { started.resolve(commands); return reply.promise; };
    const write = Promise.all([hue.handleSetRequest(180), saturation.handleSetRequest(50)]);
    const commands = await started.promise;
    assert.equal(commands.length, 1);
    assert.deepEqual(JSON.parse(commands[0].value), { h: 180, s: 500, v: 500 });
    assert.equal(await hue.handleGetRequest(), 20);
    reply.resolve(accepted);
    await write;
    assert.equal(await hue.handleGetRequest(), 180);
});

test('failed blind and curtain commands do not invent movement or a stopped position', async () => {
    const Blinds = require('../dist/shared/accessories/BlindsAccessory').default;
    const Curtains = require('../dist/shared/accessories/WindowCoveringAccessory').default;
    for (const Handler of [Blinds, Curtains]) {
        const { accessory, device, handler, manager } = fixture({ control: 'stop', percent_control: 0, percent_state: 0 }, Handler);
        clearTimeout(handler.startupMovementTimer);
        const service = accessory.getService(hap.Service.WindowCovering);
        const target = service.getCharacteristic(hap.Characteristic.TargetPosition);
        const initial = await target.handleGetRequest();
        manager.api.post = async () => ({ success: false });
        await assert.rejects(target.handleSetRequest(100 - initial), status => status === -70402);
        assert.equal(await target.handleGetRequest(), initial);
        manager.onDeviceReport(device.id, [{ code: 'control', value: 'open' }]);
        const control = handler.getSchema('control');
        const args = Handler === Blinds ? [control] : [0, control];
        await assert.rejects(handler.stopAtCurrentPosition(...args), communicationFailure);
        if (Handler === Blinds) await assert.rejects(handler._resetToIdle(), communicationFailure);
        assert.equal(handler.getStatus('control').value, 'open');
    }
});

test('direct infrared commands send failures back to HomeKit', async () => {
    const Hub = require('../dist/shared/accessories/IRControlHubSubAccessory').default;
    const Generic = require('../dist/shared/accessories/IRGenericAccessory').default;
    for (const Handler of [Hub, Generic]) {
        const { accessory, device, handler, manager } = fixture({}, Handler);
        device.remote_keys = { category_id: 1, remote_index: 1 };
        handler.configureSwitch({ key: 'power', key_name: 'Power' });
        const button = accessory.getService(hap.Service.Switch).getCharacteristic(hap.Characteristic.On);
        manager.sendInfraredCommands = async () => false;
        await assert.rejects(button.handleSetRequest(true), status => status === -70402);
        manager.sendInfraredCommands = async () => { throw new Error('IR transport offline'); };
        await assert.rejects(button.handleSetRequest(true), status => status === -70402);
        assert.equal(await button.handleGetRequest(), false);
    }
});
