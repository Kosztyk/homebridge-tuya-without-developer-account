"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const BaseAccessory_1 = __importDefault(require("./BaseAccessory"));
const Name_1 = require("./characteristic/Name");
const SCHEMA_CODE = {
    MASTER_MODE: ['master_mode'],
    MASTER_STATE: ['master_state'],
    SOS_STATE: ['sos_state'],
    TAMPER_ALARM: ['temper_alarm', 'tamper_alarm'],
    ALARM_SOUND: ['switch_alarm_sound'],
    MUFFLING: ['muffling'],
    ALARM_CALL: ['switch_alarm_call'],
    ALARM_SMS: ['switch_alarm_sms'],
    ALARM_PROPEL: ['switch_alarm_propel'],
    LOW_BATTERY_ALERT: ['switch_low_battery'],
    MODE_DELAY_SOUND: ['switch_mode_dl_sound'],
};
class SecuritySystemAccessory extends BaseAccessory_1.default {
    constructor() {
        super(...arguments);
        this.isNightArm = false;
    }
    requiredSchema() {
        // Some Tuya alarm panels expose master_mode + master_state, but not sos_state.
        return [SCHEMA_CODE.MASTER_MODE];
    }
    getAlarmConfig() {
        const config = this.device ? this.platform.getDeviceConfig(this.device) : undefined;
        const alarm = (config && typeof config.alarm === 'object') ? config.alarm : {};
        return {
            exposeAlarmSoundSwitch: !!alarm.exposeAlarmSoundSwitch,
            exposeMufflingSwitch: !!alarm.exposeMufflingSwitch,
            exposeNotificationSwitches: !!alarm.exposeNotificationSwitches,
        };
    }
    configureServices() {
        // SecuritySystem must remain the accessory's primary HomeKit service.
        // Alarm panels can also expose optional Switch services (siren/mute/push),
        // and without an explicit primary service HomeKit may present the accessory
        // as a generic control rather than as an alarm/security system.
        const service = this.accessory.getService(this.Service.SecuritySystem)
            || this.accessory.addService(this.Service.SecuritySystem, this.device.name);
        if (typeof service.setPrimaryService === 'function') {
            service.setPrimaryService(true);
        }
        (0, Name_1.configureName)(this, service, this.device.name);
        this.configureCurrentState(service);
        this.configureTargetState(service);
        this.configureAlarmType(service);
        this.configureTamper(service);
        this.configureExtraSwitches();
    }
    mapTuyaModeToHomeKit(value, current = true) {
        const Current = this.Characteristic.SecuritySystemCurrentState;
        const Target = this.Characteristic.SecuritySystemTargetState;
        const map = current ? {
            disarmed: Current.DISARMED,
            arm: Current.AWAY_ARM,
            home: this.isNightArm ? Current.NIGHT_ARM : Current.STAY_ARM,
            sos: Current.ALARM_TRIGGERED,
        } : {
            disarmed: Target.DISARM,
            arm: Target.AWAY_ARM,
            home: this.isNightArm ? Target.NIGHT_ARM : Target.STAY_ARM,
            sos: Target.AWAY_ARM,
        };
        if (typeof value !== 'string' || !Object.hasOwn(map, value)) {
            const { HapStatusError, HAPStatus } = this.platform.api.hap;
            throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
        }
        return map[value];
    }
    mapHomeKitTargetToTuya(value) {
        const Target = this.Characteristic.SecuritySystemTargetState;
        switch (value) {
            case Target.DISARM:
                return 'disarmed';
            case Target.STAY_ARM:
            case Target.NIGHT_ARM:
                return 'home';
            case Target.AWAY_ARM:
            default:
                return 'arm';
        }
    }
    readPanelValue(codes) {
        const schema = this.getSchema(...codes);
        if (!schema || schema.mode === 'wo') return undefined;
        return this.getStatus(schema.code)?.value;
    }
    readPanelState(current) {
        const { HapStatusError, HAPStatus } = this.platform.api.hap;
        if (this.device?.online !== true) {
            throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
        }
        const mode = this.readPanelValue(SCHEMA_CODE.MASTER_MODE);
        if (current && mode !== 'sos') {
            // These signals are optional. A confirmed alarm takes priority
            // over a missing mode or an invalid value on another channel.
            const state = this.readPanelValue(SCHEMA_CODE.MASTER_STATE);
            const sos = this.readPanelValue(SCHEMA_CODE.SOS_STATE);
            if (state === 'alarm' || sos === true) {
                return this.Characteristic.SecuritySystemCurrentState.ALARM_TRIGGERED;
            }
            if ((state !== undefined && state !== 'normal') || (sos !== undefined && sos !== false)) {
                throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
            }
        }
        return this.mapTuyaModeToHomeKit(mode, current);
    }
    configureCurrentState(service) {
        service.getCharacteristic(this.Characteristic.SecuritySystemCurrentState)
            .onGet(() => this.readPanelState(true));
    }
    configureTargetState(service) {
        const masterModeSchema = this.getSchema(...SCHEMA_CODE.MASTER_MODE);
        service.getCharacteristic(this.Characteristic.SecuritySystemTargetState)
            .onGet(() => this.readPanelState(false))
            .onSet(async (value) => {
            const night = value === this.Characteristic.SecuritySystemTargetState.NIGHT_ARM;
            const commands = [{ code: masterModeSchema.code, value: this.mapHomeKitTargetToTuya(value) }];
            const sosStateSchema = this.getSchema(...SCHEMA_CODE.SOS_STATE);
            if (sosStateSchema && value === this.Characteristic.SecuritySystemTargetState.DISARM) {
                commands.push({ code: sosStateSchema.code, value: false });
            }
            // Keep each arm/disarm transition intact. Tuya shares "home" for
            // stay and night modes, so only change our hint after acceptance.
            await this.sendCommands(commands);
            if (this.isNightArm !== night) {
                this.isNightArm = night;
                await this.updateAllValues();
            }
        });
    }
    configureAlarmType(service) {
        const AlarmType = this.Characteristic.SecuritySystemAlarmType;
        if (!AlarmType) {
            return;
        }
        if (!service.testCharacteristic(AlarmType)) {
            service.addOptionalCharacteristic(AlarmType);
        }
        service.getCharacteristic(AlarmType).onGet(() => {
            const state = this.readPanelState(true);
            return state === this.Characteristic.SecuritySystemCurrentState.ALARM_TRIGGERED
                ? AlarmType.UNKNOWN : AlarmType.NO_ALARM;
        });
    }
    configureTamper(service) {
        const schema = this.getSchema(...SCHEMA_CODE.TAMPER_ALARM);
        if (!schema) {
            return;
        }
        if (!service.testCharacteristic(this.Characteristic.StatusTampered)) {
            service.addOptionalCharacteristic(this.Characteristic.StatusTampered);
        }
        const { TAMPERED, NOT_TAMPERED } = this.Characteristic.StatusTampered;
        service.getCharacteristic(this.Characteristic.StatusTampered)
            .onGet(() => {
            this.checkOnlineStatus();
            return this.getStatus(schema.code)?.value ? TAMPERED : NOT_TAMPERED;
        });
    }
    configureExtraSwitches() {
        const config = this.getAlarmConfig();
        if (config.exposeAlarmSoundSwitch) {
            this.configureBooleanSwitch(this.getSchema(...SCHEMA_CODE.ALARM_SOUND), `${this.device.name} Alarm Sound`, 'switch_alarm_sound');
        }
        if (config.exposeMufflingSwitch) {
            this.configureBooleanSwitch(this.getSchema(...SCHEMA_CODE.MUFFLING), `${this.device.name} Mute`, 'muffling');
        }
        if (config.exposeNotificationSwitches) {
            this.configureBooleanSwitch(this.getSchema(...SCHEMA_CODE.ALARM_CALL), `${this.device.name} Alarm Call`, 'switch_alarm_call');
            this.configureBooleanSwitch(this.getSchema(...SCHEMA_CODE.ALARM_SMS), `${this.device.name} Alarm SMS`, 'switch_alarm_sms');
            this.configureBooleanSwitch(this.getSchema(...SCHEMA_CODE.ALARM_PROPEL), `${this.device.name} App Push`, 'switch_alarm_propel');
            this.configureBooleanSwitch(this.getSchema(...SCHEMA_CODE.LOW_BATTERY_ALERT), `${this.device.name} Low Battery Alert`, 'switch_low_battery');
            this.configureBooleanSwitch(this.getSchema(...SCHEMA_CODE.MODE_DELAY_SOUND), `${this.device.name} Mode Delay Sound`, 'switch_mode_dl_sound');
        }
    }
    configureBooleanSwitch(schema, name, subtype) {
        if (!schema) {
            return;
        }
        const service = this.accessory.getServiceById(this.Service.Switch, subtype)
            || this.accessory.addService(this.Service.Switch, name, subtype);
        (0, Name_1.configureName)(this, service, name);
        service.getCharacteristic(this.Characteristic.On)
            .onGet(() => {
            this.checkOnlineStatus();
            return !!(this.getStatus(schema.code)?.value ?? false);
        })
            .onSet(async (value) => {
            await this.sendCommands([{ code: schema.code, value: !!value }], true);
        });
    }
}
exports.default = SecuritySystemAccessory;
//# sourceMappingURL=SecuritySystemAccessory.js.map
