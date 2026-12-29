"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const BaseAccessory = require("./BaseAccessory").default;

// Tuya's open_close is an event. It cannot establish the present state of
// the lock. The motor and the physical door are independent readings.
const READINGS = [
    { code: 'lock_motor_state', name: 'Lock Status', open: true, closed: false },
    { code: 'closed_opened', name: 'Door Position', open: 'open', closed: 'closed' },
];

class LockAccessory extends BaseAccessory {
    configureServices() {
        // HomeKit requires a writable target on LockMechanism. Replace that
        // service in place, keeping the accessory UUID and battery service.
        // This must run even when the new schema has no readable lock data.
        for (const service of [...this.accessory.services]) {
            if (service.UUID === this.Service.LockMechanism.UUID) {
                this.accessory.removeService(service);
            }
        }
        let hasSensor = false;
        for (const reading of READINGS) {
            const cached = this.accessory.getServiceById(this.Service.ContactSensor, reading.code);
            if (cached || this.readableSchema(reading.code)) {
                this.configureSensor(reading, cached);
                hasSensor = true;
            }
        }
        if (!hasSensor) {
            // An event-only device has no known current state to display.
            this.configureSensor(READINGS[0]);
            this.log.warn('No readable lock or door position. HomeKit will report No Response.');
        }
    }
    readableSchema(code) {
        const schema = this.getSchema(code);
        return schema?.mode === 'wo' ? undefined : schema;
    }
    configureSensor(reading, cached) {
        const service = cached || this.accessory.addService(this.Service.ContactSensor, reading.name, reading.code);
        const { CONTACT_DETECTED, CONTACT_NOT_DETECTED } = this.Characteristic.ContactSensorState;
        const { HapStatusError, HAPStatus } = this.platform.api.hap;
        service.getCharacteristic(this.Characteristic.ContactSensorState).onGet(() => {
            if (this.device?.online === true) {
                const schema = this.readableSchema(reading.code);
                const value = schema && this.getStatus(schema.code)?.value;
                if (value === reading.open) return CONTACT_NOT_DETECTED;
                if (value === reading.closed) return CONTACT_DETECTED;
            }
            throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
        });
    }
}
exports.default = LockAccessory;
