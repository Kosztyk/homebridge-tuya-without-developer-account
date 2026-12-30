"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const BaseAccessory_1 = __importDefault(require("./BaseAccessory"));
const SCHEMA_CODE = {
    LEAK: ['gas_sensor_status', 'gas_sensor_state', 'ch4_sensor_state', 'watersensor_state'],
};
class LeakSensor extends BaseAccessory_1.default {
    requiredSchema() {
        return [SCHEMA_CODE.LEAK];
    }
    configureServices() {
        const { LEAK_NOT_DETECTED, LEAK_DETECTED } = this.Characteristic.LeakDetected;
        const { HapStatusError, HAPStatus } = this.platform.api.hap;
        const service = this.accessory.getService(this.Service.LeakSensor)
            || this.accessory.addService(this.Service.LeakSensor);
        service.getCharacteristic(this.Characteristic.LeakDetected).onGet(() => {
            if (this.device?.online !== true) {
                throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
            }
            // An alarm on any channel takes priority. To clear a combined
            // sensor, every readable channel must explicitly report a reset.
            let hasReading = false;
            let unknown = false;
            for (const code of SCHEMA_CODE.LEAK) {
                const schema = this.getSchema(code);
                if (!schema || schema.mode === 'wo') continue;
                const value = this.getStatus(schema.code)?.value;
                const gas = code === 'gas_sensor_status' || code === 'gas_sensor_state';
                if (value === 'alarm' || (gas && value === '1')) return LEAK_DETECTED;
                // Tuya's legacy gas_sensor_state uses '1' for alarm and '2' for reset.
                if (value === 'normal' || (code === 'gas_sensor_state' && value === '2')) {
                    hasReading = true;
                } else {
                    unknown = true;
                }
            }
            if (hasReading && !unknown) return LEAK_NOT_DETECTED;
            throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
        });
    }
}
exports.default = LeakSensor;
//# sourceMappingURL=LeakSensorAccessory.js.map
