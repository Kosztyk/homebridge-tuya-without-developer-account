'use strict';

const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const AccessoryFactory = require('../dist/shared/accessories/AccessoryFactory').default;

let hap;
before(async () => { hap = await import('@homebridge/hap-nodejs'); });

async function fixture(category, values) {
    const { Accessory, Service, Characteristic, uuid } = hap;
    const id = 'safety-test';
    const accessory = new Accessory('Test Sensor', uuid.generate(id));
    accessory.context = { deviceID: id };
    const device = {
        id, uuid: id, category, product_id: 'sample', name: 'Test Sensor', online: true,
        schema: Object.keys(values).map(code => ({ code, mode: code === 'master_mode' ? 'rw' : 'ro' })),
        status: Object.entries(values).map(([code, value]) => ({ code, value })),
    };
    const platform = {
        api: { hap }, Service, Characteristic, options: {},
        getDeviceSchemaConfig: () => undefined, getDeviceConfig: () => ({}),
        deviceManager: { getDevice: () => device },
        log: { info() {}, warn() {}, debug() {} },
    };
    const handler = AccessoryFactory.createAccessory(platform, accessory, device);
    const refresh = () => handler.onDeviceStatusUpdate(device.status);
    await refresh();
    const panel = accessory.getService(Service.SecuritySystem);
    return {
        device, handler, refresh,
        leak: accessory.getService(Service.LeakSensor)?.getCharacteristic(Characteristic.LeakDetected),
        current: panel?.getCharacteristic(Characteristic.SecuritySystemCurrentState),
        target: panel?.getCharacteristic(Characteristic.SecuritySystemTargetState),
        alarm: panel?.getCharacteristic(Characteristic.SecuritySystemAlarmType),
    };
}

// Check both the pushed HAP status and a subsequent direct read from Apple Home.
async function unavailable(...characteristics) {
    const failure = hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE;
    for (const characteristic of characteristics) {
        assert.equal(characteristic.statusCode, failure);
        assert.throws(() => characteristic.getHandler(),
            error => error instanceof hap.HapStatusError && error.hapStatus === failure);
        await assert.rejects(characteristic.handleGetRequest(), status => status === failure);
    }
}

async function reading(characteristic, expected) {
    assert.equal(characteristic.statusCode, 0);
    assert.equal(characteristic.value, expected);
    assert.equal(await characteristic.handleGetRequest(), expected);
}

for (const [category, code] of [
    ['sj', 'watersensor_state'], ['jwbj', 'ch4_sensor_state'],
    ['rqbj', 'gas_sensor_status'], ['rqbj', 'gas_sensor_state'],
]) {
    test(code + ' requires an explicit reading and recovers after missing or invalid data', async () => {
        const { LEAK_DETECTED, LEAK_NOT_DETECTED } = hap.Characteristic.LeakDetected;
        const { device, refresh, leak } = await fixture(category, { [code]: 'alarm' });
        await reading(leak, LEAK_DETECTED);
        for (const value of [undefined, null, false, 0, '0', 1, 2, '', 'unknown', ['normal']]) {
            device.status[0].value = value;
            await refresh();
            await unavailable(leak);
        }
        device.status = [];
        await refresh();
        await unavailable(leak);
        device.status.push({ code, value: 'normal' });
        device.online = false;
        await refresh();
        await unavailable(leak);
        device.online = true;
        await refresh();
        await reading(leak, LEAK_NOT_DETECTED);
        device.schema[0].mode = 'wo';
        await refresh();
        await unavailable(leak);
    });
}

test('legacy gas reset is specific to gas_sensor_state', async () => {
    const { LEAK_DETECTED, LEAK_NOT_DETECTED } = hap.Characteristic.LeakDetected;
    for (const code of ['gas_sensor_state', 'gas_sensor_status']) {
        const { device, refresh, leak } = await fixture('rqbj', { [code]: '1' });
        await reading(leak, LEAK_DETECTED);
        device.status[0].value = '2';
        await refresh();
        if (code === 'gas_sensor_state') await reading(leak, LEAK_NOT_DETECTED);
        else await unavailable(leak);
    }
});

test('one alarm wins over a normal or missing reading, but one normal cannot clear the device', async () => {
    const { device, refresh, leak } = await fixture('rqbj', {
        gas_sensor_status: 'normal', gas_sensor_state: '1', watersensor_state: 'fault',
    });
    await reading(leak, hap.Characteristic.LeakDetected.LEAK_DETECTED);
    device.status[1].value = '2';
    await refresh();
    await unavailable(leak);
    device.status.pop();
    await refresh();
    await unavailable(leak);
    device.status.push({ code: 'watersensor_state', value: 'normal' });
    await refresh();
    await reading(leak, hap.Characteristic.LeakDetected.LEAK_NOT_DETECTED);
});

test('invalid panel modes never report disarmed or no alarm, and known modes recover', async () => {
    const { device, refresh, current, target, alarm } = await fixture('mal', { master_mode: 'arm' });
    const C = hap.Characteristic.SecuritySystemCurrentState;
    const T = hap.Characteristic.SecuritySystemTargetState;
    const A = hap.Characteristic.SecuritySystemAlarmType;
    for (const value of [undefined, null, false, 0, '', 'work', 'play', 'unknown', 'constructor', '__proto__', ['disarmed']]) {
        device.status[0].value = value;
        await refresh();
        await unavailable(current, target, alarm);
    }
    device.status = [];
    await refresh();
    await unavailable(current, target, alarm);
    for (const [value, state, goal] of [
        ['disarmed', C.DISARMED, T.DISARM], ['arm', C.AWAY_ARM, T.AWAY_ARM],
        ['home', C.STAY_ARM, T.STAY_ARM], ['sos', C.ALARM_TRIGGERED, T.AWAY_ARM],
    ]) {
        device.status = [{ code: 'master_mode', value }];
        await refresh();
        await reading(current, state);
        await reading(target, goal);
        await reading(alarm, value === 'sos' ? A.UNKNOWN : A.NO_ALARM);
    }
    device.online = false;
    await refresh();
    await unavailable(current, target, alarm);
    device.online = true;
    device.schema[0].mode = 'wo';
    await refresh();
    await unavailable(current, target, alarm);
});

test('an independent panel alarm is still reported when the target mode is missing', async () => {
    for (const signal of [{ master_state: 'alarm' }, { sos_state: true }]) {
        const { device, refresh, current, target, alarm } = await fixture('mal', { master_mode: 'arm', ...signal });
        device.status.shift();
        await refresh();
        await reading(current, hap.Characteristic.SecuritySystemCurrentState.ALARM_TRIGGERED);
        await reading(alarm, hap.Characteristic.SecuritySystemAlarmType.UNKNOWN);
        await unavailable(target);
        device.status[0].value = 'false';
        await refresh();
        await unavailable(current, target, alarm);
    }
});

test('malformed alarm signals cannot clear an alarm or conceal a confirmed SOS', async () => {
    const { device, refresh, current, target, alarm } = await fixture('mal', {
        master_mode: 'disarmed', master_state: 'normal', sos_state: true,
    });
    const C = hap.Characteristic.SecuritySystemCurrentState;
    await reading(current, C.ALARM_TRIGGERED);
    for (const [state, sos] of [['normal', 'true'], ['normal', 1], ['fault', false], [null, false]]) {
        device.status[1].value = state;
        device.status[2].value = sos;
        await refresh();
        await unavailable(current, alarm);
        await reading(target, hap.Characteristic.SecuritySystemTargetState.DISARM);
    }
    device.status[0].value = 'sos';
    await refresh();
    await reading(current, C.ALARM_TRIGGERED);
    device.status[0].value = 'disarmed';
    device.status[1].value = 'normal';
    await refresh();
    await reading(current, C.DISARMED);
    await reading(alarm, hap.Characteristic.SecuritySystemAlarmType.NO_ALARM);
});
