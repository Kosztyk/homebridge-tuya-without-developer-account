'use strict';
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const AccessoryFactory = require('../dist/shared/accessories/AccessoryFactory').default;
const LockAccessory = require('../dist/shared/accessories/LockAccessory').default;

// Use the HAP implementation installed by the Homebridge development dependency.
let hap;
before(async () => { hap = await import('@homebridge/hap-nodejs'); });

async function fixture(values, { category = 'ms', legacy = false, writeOnly = [] } = {}) {
    const { Accessory, Service, Characteristic, uuid } = hap;
    const id = 'test-lock';
    const accessory = new Accessory('Front Door', uuid.generate(id));
    accessory.context = { deviceID: id };
    const device = {
        id, uuid: id, category, product_id: 'sample', name: 'Front Door', online: true,
        schema: Object.keys(values).map(code => ({ code, mode: writeOnly.includes(code) ? 'wo' : 'rw' })),
        status: Object.entries(values).map(([code, value]) => ({ code, value })),
    };
    const platform = {
        api: { hap }, Service, Characteristic, options: {},
        getDeviceSchemaConfig: () => undefined,
        deviceManager: { getDevice: () => device },
        log: { info() {}, warn() {}, debug() {} },
    };
    if (legacy) {
        accessory.addService(Service.LockMechanism, 'Old Lock');
        accessory.addService(Service.Battery, 'Battery');
    }
    const handler = AccessoryFactory.createAccessory(platform, accessory, device);
    assert.ok(handler instanceof LockAccessory);
    await handler.updateAllValues();
    const sensor = code => accessory.getServiceById(Service.ContactSensor, code)
        ?.getCharacteristic(Characteristic.ContactSensorState);
    const refresh = async (code, value) => {
        device.status.find(item => item.code === code).value = value;
        await handler.updateAllValues();
    };
    return { accessory, device, handler, sensor, refresh };
}

test('migrating a cached smart lock preserves the accessory and battery and removes the writable target', async () => {
    const { accessory, handler, sensor } = await fixture({ lock_motor_state: false }, { legacy: true });
    handler.configureServices();
    assert.equal(accessory.UUID, hap.uuid.generate('test-lock'));
    assert.ok(accessory.getService(hap.Service.Battery));
    assert.equal(accessory.getService(hap.Service.LockMechanism), undefined);
    assert.equal(accessory.services.filter(s => s.UUID === hap.Service.ContactSensor.UUID).length, 1);
    assert.ok(accessory.services.every(s => !s.testCharacteristic(hap.Characteristic.LockTargetState)));
    const motor = sensor('lock_motor_state');
    assert.equal(motor.props.perms.includes('pw'), false);
    assert.equal(motor.setHandler, undefined);
});

test('motor and door position use distinct read-only contacts, regardless of the last opening event', async () => {
    const { sensor, refresh } = await fixture({
        open_close: true, closed_opened: 'open', lock_motor_state: false,
    }, { category: 'jtmspro' });
    const motor = sensor('lock_motor_state');
    const door = sensor('closed_opened');
    assert.equal(await motor.handleGetRequest(), 0);
    assert.equal(await door.handleGetRequest(), 1);
    assert.equal(door.props.perms.includes('pw'), false);
    await refresh('closed_opened', 'closed');
    await refresh('lock_motor_state', true);
    await refresh('open_close', false);
    assert.equal(door.value, 0);
    assert.equal(motor.value, 1);
    await refresh('closed_opened', 'unknown');
    await assert.rejects(door.handleGetRequest(), status => status === -70402);
    assert.equal(await motor.handleGetRequest(), 1);
});

test('a contact-only device can report closed without claiming a locked motor', async () => {
    const { accessory, sensor } = await fixture({ closed_opened: 'closed' }, { legacy: true });
    assert.equal(sensor('lock_motor_state'), undefined);
    assert.equal(await sensor('closed_opened').handleGetRequest(), 0);
    assert.equal(accessory.getService(hap.Service.LockMechanism), undefined);
});

test('missing schemas, event-only devices and write-only motor values never leave a cached control active', async () => {
    for (const values of [{}, { open_close: false }, { lock_motor_state: false }]) {
        const { accessory, sensor } = await fixture(values, { legacy: true, writeOnly: ['lock_motor_state'] });
        assert.equal(accessory.getService(hap.Service.LockMechanism), undefined);
        await assert.rejects(sensor('lock_motor_state').handleGetRequest(), status => status === -70402);
    }
});

test('unknown, missing and offline motor readings signal No Response until valid data returns', async () => {
    const { device, sensor, refresh, handler } = await fixture({ lock_motor_state: true });
    const motor = sensor('lock_motor_state');
    for (const invalid of [null, 0, 'false', 'unknown', undefined]) {
        await refresh('lock_motor_state', invalid);
        assert.equal(motor.statusCode, -70402);
        await assert.rejects(motor.handleGetRequest(), status => status === -70402);
    }
    device.status = [];
    await assert.rejects(motor.handleGetRequest(), status => status === -70402);
    device.status.push({ code: 'lock_motor_state', value: false });
    device.online = false;
    await handler.updateAllValues();
    assert.equal(motor.statusCode, -70402);
    await assert.rejects(motor.handleGetRequest(), status => status === -70402);
    device.online = true;
    await handler.updateAllValues();
    assert.equal(motor.statusCode, 0);
    assert.equal(await motor.handleGetRequest(), 0);
});
