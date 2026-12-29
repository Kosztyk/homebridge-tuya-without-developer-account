"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const util_1 = require("../util/util");
const Logger_1 = require("../util/Logger");
const util_2 = require("../util/util");
const { applyOverrideExpression } = require("../util/OverrideExpression");
const MANUFACTURER = 'Tuya Inc.';
const SCHEMA_CODE = {
    BATTERY_STATE: ['battery_state'],
    BATTERY_PERCENT: ['battery_percentage', 'residual_electricity', 'wireless_electricity', 'va_battery', 'battery'],
    BATTERY_CHARGING: ['charge_state'],
};
/**
 * Homebridge Accessory Categories Documentation:
 *   https://developers.homebridge.io/#/categories
 * Tuya Standard Instruction Set Documentation:
 *   https://developer.tuya.com/en/docs/iot/standarddescription?id=K9i5ql6waswzq
 */
class BaseAccessory {
    get deviceManager() {
        // Return whichever manager owns this device (local takes priority in hybrid mode)
        const deviceID = this.accessory.context.deviceID;
        if (deviceID && this.platform.localDeviceManager?.getDevice(deviceID)) {
            return this.platform.localDeviceManager;
        }
        return this.platform.deviceManager;
    }
    get deviceSource() {
        // Determine which source this device comes from for override lookup
        const deviceID = this.accessory.context.deviceID;
        if (deviceID && this.platform.localDeviceManager?.getDevice(deviceID)) {
            return 'local';
        }
        if (deviceID && this.platform.deviceManager?.getDevice(deviceID)) {
            return 'cloud';
        }
        return undefined;
    }
    get device() {
        // Try local device manager first (for local-only or hybrid modes)
        const localDevice = this.platform.localDeviceManager?.getDevice(this.accessory.context.deviceID);
        if (localDevice) {
            return localDevice;
        }
        // Fall back to cloud device manager
        return this.platform.deviceManager?.getDevice(this.accessory.context.deviceID);
    }
    get log() {
        if (!this.cachedLog) {
            const deviceName = this.device?.name ?? this.device?.id ?? this.accessory.context.deviceID ?? 'Unknown Device';
            this.cachedLog = new Logger_1.PrefixLogger(this.platform.log, deviceName, this.platform.options.debug && ((this.platform.options.debugLevel ?? '').length > 0
                ? this.platform.options.debugLevel?.includes(this.device?.id ?? '')
                : true));
        }
        return this.cachedLog;
    }
    constructor(platform, accessory) {
        this.platform = platform;
        this.accessory = accessory;
        this.Service = this.platform.api.hap.Service;
        this.Characteristic = this.platform.api.hap.Characteristic;
        this.initialized = false;
        this.sendQueue = new Map();
        this.sendTail = Promise.resolve();
        this.pendingWrites = new Map();
        this.addAccessoryInfoService();
        this.addBatteryService();
    }
    shouldPreserveHomeKitNames() {
        const globalSetting = this.platform?.options?.preserveHomeKitNames !== false;
        const deviceConfig = this.device && typeof this.platform?.getDeviceConfig === 'function'
            ? this.platform.getDeviceConfig(this.device)
            : undefined;
        if (typeof deviceConfig?.preserveHomeKitNames === 'boolean') {
            return deviceConfig.preserveHomeKitNames;
        }
        return globalSetting;
    }
    getPreservedServiceName(service, fallbackName) {
        const fallback = (0, util_1.sanitizeName)(fallbackName) ?? 'Tuya Device';
        const candidates = [];
        for (const characteristicType of [this.Characteristic.ConfiguredName, this.Characteristic.Name]) {
            try {
                if (service.testCharacteristic(characteristicType)) {
                    const value = service.getCharacteristic(characteristicType).value;
                    if (typeof value === 'string' && value.trim()) {
                        candidates.push(value.trim());
                    }
                }
            }
            catch (_error) {
                // Ignore malformed cached characteristics and fall back below.
            }
        }
        if (this.shouldPreserveHomeKitNames()) {
            for (const candidate of candidates) {
                const safe = (0, util_1.sanitizeName)(candidate);
                if (safe) {
                    return safe;
                }
            }
        }
        return fallback;
    }
    addAccessoryInfoService() {
        const service = this.accessory.getService(this.Service.AccessoryInformation)
            || this.accessory.addService(this.Service.AccessoryInformation);
        const defaultName = this.device
            ? ((0, util_1.sanitizeName)(this.device.name) ?? (this.device.id || 'Tuya Device'))
            : ((0, util_1.sanitizeName)(this.accessory.displayName) ?? 'Tuya Device');
        const safeName = this.getPreservedServiceName(service, defaultName);
        service
            .setCharacteristic(this.Characteristic.Manufacturer, MANUFACTURER)
            .setCharacteristic(this.Characteristic.Name, safeName)
            .setCharacteristic(this.Characteristic.ConfiguredName, safeName);
        if (!this.device) {
            return;
        }
        service.setCharacteristic(this.Characteristic.Model, this.device.model || this.device.product_name || this.device.product_id);
        const serialNumber = typeof this.device.uuid === 'string' ? this.device.uuid.trim() : '';
        if (serialNumber.length > 1) {
            service.setCharacteristic(this.Characteristic.SerialNumber, serialNumber);
        }
        else {
            this.log.warn(`Skipping invalid SerialNumber for accessory ${safeName}`);
        }
    }
    addBatteryService() {
        const percentSchema = this.getSchema(...SCHEMA_CODE.BATTERY_PERCENT);
        if (!percentSchema) {
            return;
        }
        const { BATTERY_LEVEL_NORMAL, BATTERY_LEVEL_LOW } = this.Characteristic.StatusLowBattery;
        const service = this.accessory.getService(this.Service.Battery)
            || this.accessory.addService(this.Service.Battery);
        const stateSchema = this.getSchema(...SCHEMA_CODE.BATTERY_STATE);
        if (stateSchema || percentSchema) {
            service.getCharacteristic(this.Characteristic.StatusLowBattery)
                .onGet(() => {
                if (stateSchema) {
                    const status = this.getStatus(stateSchema.code);
                    if (!status) {
                        return BATTERY_LEVEL_NORMAL;
                    }
                    return (status.value === 'low') ? BATTERY_LEVEL_LOW : BATTERY_LEVEL_NORMAL;
                }
                // fallback
                const status = this.getStatus(percentSchema.code);
                if (!status) {
                    return BATTERY_LEVEL_NORMAL;
                }
                return (status.value <= 20) ? BATTERY_LEVEL_LOW : BATTERY_LEVEL_NORMAL;
            });
        }
        const property = percentSchema.property;
        const multiple = Math.pow(10, property ? property.scale : 0);
        service.getCharacteristic(this.Characteristic.BatteryLevel)
            .onGet(() => {
            const status = this.getStatus(percentSchema.code);
            if (!status) {
                return 0;
            }
            return (0, util_1.limit)(status.value / multiple, 0, 100);
        });
        const chargingSchema = this.getSchema(...SCHEMA_CODE.BATTERY_CHARGING);
        if (chargingSchema) {
            const { NOT_CHARGING, CHARGING } = this.Characteristic.ChargingState;
            service.getCharacteristic(this.Characteristic.ChargingState)
                .onGet(() => {
                const status = this.getStatus(chargingSchema.code);
                if (!status) {
                    return NOT_CHARGING;
                }
                return status.value ? CHARGING : NOT_CHARGING;
            });
        }
    }
    configureStatusActive() {
        for (const service of this.accessory.services) {
            if (!service.testCharacteristic(this.Characteristic.StatusActive)) { // silence warning
                service.addOptionalCharacteristic(this.Characteristic.StatusActive);
            }
            service.getCharacteristic(this.Characteristic.StatusActive)
                .onGet(() => this.device?.online ?? true);
        }
    }
    async updateAllValues() {
        for (const service of this.accessory.services) {
            for (const characteristic of service.characteristics) {
                if (characteristic.UUID === this.Characteristic.ProgrammableSwitchEvent.UUID) {
                    continue;
                }
                let newValue = characteristic.value;
                const getHandler = characteristic['getHandler'];
                if (getHandler) {
                    try {
                        newValue = await getHandler();
                    }
                    catch (error) {
                        const { HapStatusError } = this.platform.api.hap;
                        if (!(HapStatusError && error instanceof HapStatusError)) {
                            continue;
                        }
                        newValue = error;
                    }
                }
                if (characteristic.value !== newValue && !(newValue instanceof Error)) {
                    this.log.debug('[%s/%s/%s] Update value: %o => %o', service.constructor.name, service.subtype, characteristic.constructor.name, characteristic.value, newValue);
                }
                characteristic.updateValue(newValue);
            }
        }
    }
    checkOnlineStatus() {
        if (this.device?.online === false) {
            const { HapStatusError, HAPStatus } = this.platform.api.hap;
            throw new HapStatusError(-70402 /* HAPStatus.SERVICE_COMMUNICATION_FAILURE */);
        }
    }
    getSchema(...codes) {
        if (!this.device) {
            return undefined;
        }
        for (const code of codes) {
            const schema = this.device.schema.find(schema => {
                // ignore case
                return schema.code.toLowerCase() === code.toLowerCase();
            });
            if (schema) {
                return schema;
            }
        }
        return undefined;
    }
    getStatus(code) {
        if (!this.device) {
            return undefined;
        }
        return this.device.status.find(status => status.code === code);
    }
    commandFailed() {
        const { HapStatusError } = this.platform.api.hap;
        return new HapStatusError(-70402 /* HAPStatus.SERVICE_COMMUNICATION_FAILURE */);
    }
    async dispatchCommands(commands, queuedAt) {
        const device = this.device;
        const manager = this.deviceManager;
        // Leave the transport time to finish within HomeKit's write window.
        if (!device || !manager || device.online === false || Date.now() - queuedAt > 2000) {
            throw this.commandFailed();
        }
        // Some managers only return an acknowledgement. Do not simulate a
        // successful write until then, or overwrite a newer status report.
        const before = commands.map(({ code }) => {
            const status = device.status.find(item => item.code === code);
            return { status, value: status?.value };
        });
        const send = async (target) => {
            const accepted = await target.sendCommands(device.id, commands);
            if (!accepted) {
                throw this.commandFailed();
            }
        };
        try {
            await send(manager);
        }
        catch {
            const cloud = this.platform.deviceManager;
            if (!cloud || manager !== this.platform.localDeviceManager || manager === cloud ||
                device.online === false || Date.now() - queuedAt > 2000) {
                throw this.commandFailed();
            }
            this.log.warn('Local command failed. Trying the cloud connection.');
            try {
                await send(cloud);
            }
            catch {
                throw this.commandFailed();
            }
        }
        if (this.device !== device || device.online === false) {
            throw this.commandFailed();
        }
        commands.forEach(({ code, value }, i) => {
            const status = before[i].status;
            if (status && status.value === before[i].value && device.status.includes(status)) {
                status.value = value;
            }
        });
    }
    enqueueCommands(commands, queuedAt) {
        // Preserve order across immediate and debounced batches. A rejected
        // batch fails its callers without blocking subsequent commands.
        const operation = this.sendTail.then(() => this.dispatchCommands(commands, queuedAt));
        this.sendTail = operation.catch(() => {});
        return operation;
    }
    flushCommands() {
        const batch = this.pendingBatch;
        if (!batch) return;
        clearTimeout(batch.timer);
        const commands = [...this.sendQueue.values()];
        // Detach before the first await so later writes get a separate batch.
        this.sendQueue.clear();
        this.pendingBatch = undefined;
        batch.resolve(this.enqueueCommands(commands, batch.queuedAt));
    }
    async sendCommands(commands, debounce = false) {
        if (commands.length === 0) return;
        if (!this.device || !this.deviceManager || this.device.online === false ||
            commands.some(command => !command.code || command.value === undefined)) {
            throw this.commandFailed();
        }
        if (!debounce) {
            this.flushCommands();
            return this.enqueueCommands(commands, Date.now());
        }
        for (const command of commands) this.sendQueue.set(command.code, command);
        if (!this.pendingBatch) {
            const batch = { queuedAt: Date.now() };
            // Every caller waits for the same transport result, including
            // writes coalesced into a later value for the same datapoint.
            batch.promise = new Promise(resolve => { batch.resolve = resolve; });
            this.pendingBatch = batch;
        }
        const batch = this.pendingBatch;
        clearTimeout(batch.timer);
        const delay = Math.min(100, Math.max(0, 300 - (Date.now() - batch.queuedAt)));
        batch.timer = setTimeout(() => this.flushCommands(), delay);
        return batch.promise;
    }
    checkRequirements() {
        if (!this.device) {
            return false;
        }
        let result = true;
        for (const codes of this.requiredSchema()) {
            const schema = this.getSchema(...codes);
            if (schema) {
                continue;
            }
            this.log.warn('Product Category: %s', this.device.category);
            this.log.warn('Missing one of the required schema: %s', codes);
            this.log.warn('Please switch device control mode to "DP Instruction", and set `deviceOverrides` manually.');
            this.log.warn('Detail information: https://github.com/homebridge-plugins/homebridge-tuya#faq');
            result = false;
        }
        if (!result) {
            this.log.warn('Existing schema: %o', this.device.schema);
        }
        return result;
    }
    requiredSchema() {
        return [];
    }
    configureServices() {
        //
    }
    async onDeviceInfoUpdate(info) {
        await this.updateAllValues();
    }
    async onDeviceStatusUpdate(status) {
        await this.updateAllValues();
    }
}
// Overriding getSchema, getStatus, sendCommands
class OverridedBaseAccessory extends BaseAccessory {
    canRunJavaScriptOverrides() {
        const options = this.platform?.options;
        return !!options && Object.hasOwn(options, 'allowUnsafeJavaScriptOverrides')
            && options.allowUnsafeJavaScriptOverrides === true;
    }
    applyOverride(source, device, value) {
        if (!this.canRunJavaScriptOverrides()) {
            throw new this.platform.api.hap.HapStatusError(-70402);
        }
        try {
            return applyOverrideExpression(source, device, value);
        } catch (_error) {
            // Parser errors may contain private configuration or device data.
            this.log.warn('Device override expression failed. Check the supported expression syntax and input values.');
            throw new this.platform.api.hap.HapStatusError(-70402);
        }
    }
    getOverridedSchema(code) {
        if (!this.device) {
            return undefined;
        }
        const schemaConfig = this.platform.getDeviceSchemaConfig(this.device, code, this.deviceSource);
        if (!schemaConfig) {
            return undefined;
        }
        const oldSchema = this.device.schema.find(schema => {
            // ignore case
            return schema.code.toLowerCase() === schemaConfig.code.toLowerCase();
        });
        if (!oldSchema) {
            return undefined;
        }
        const schema = {
            code,
            mode: oldSchema.mode,
            type: schemaConfig.type || oldSchema.type,
            property: schemaConfig.property || oldSchema.property,
            _hidden: schemaConfig.hidden,
        };
        if (!(0, util_2.deepEqual)(oldSchema, schema)) {
            this.log.debug('Override schema %o => %o', oldSchema, schema);
        }
        return schema;
    }
    getSchema(...codes) {
        for (const code of codes) {
            const schema = this.getOverridedSchema(code) || super.getSchema(code);
            if (!schema) {
                continue;
            }
            if (schema['_hidden']) {
                return undefined;
            }
            return schema;
        }
        return undefined;
    }
    getOverridedStatus(code) {
        if (!this.device) {
            return undefined;
        }
        const schemaConfig = this.platform.getDeviceSchemaConfig(this.device, code, this.deviceSource);
        if (!schemaConfig) {
            return undefined;
        }
        const oldStatus = super.getStatus(schemaConfig.code);
        if (!oldStatus) {
            return undefined;
        }
        const status = { code: schemaConfig.newCode || schemaConfig.code, value: oldStatus.value };
        if (schemaConfig.onGet && this.canRunJavaScriptOverrides()) {
            status.value = this.applyOverride(schemaConfig.onGet, this.device, oldStatus.value);
        }
        if (!(0, util_2.deepEqual)(oldStatus, status)) {
            this.log.debug('Override status %o => %o', oldStatus, status);
        }
        return status;
    }
    getStatus(code) {
        return this.getOverridedStatus(code) || super.getStatus(code);
    }
    async sendCommands(commands, debounce) {
        if (!this.device) {
            await super.sendCommands(commands, debounce);
            return;
        }
        // Prepare the whole batch before touching caller data, the cache or the send queue.
        // Never send an unconverted value when an onSet expression is disabled or invalid.
        const converted = commands.map(command => {
            const schemaConfig = this.platform.getDeviceSchemaConfig(this.device, command.code, this.deviceSource);
            if (!schemaConfig) {
                return command;
            }
            const value = schemaConfig.onSet
                ? this.applyOverride(schemaConfig.onSet, this.device, command.value)
                : command.value;
            const mapped = { ...command, code: schemaConfig.code, value };
            if (!(0, util_2.deepEqual)(mapped, command)) {
                this.log.debug('Override command %o => %o', command, mapped);
            }
            return mapped;
        });
        // Linked writes (e.g. hue + saturation) can build on a pending value.
        // HomeKit reads still use only the last accepted device status.
        for (const command of commands) this.pendingWrites.set(command.code, command);
        try {
            await super.sendCommands(converted, debounce);
        }
        finally {
            for (const command of commands) {
                if (this.pendingWrites.get(command.code) === command) this.pendingWrites.delete(command.code);
            }
        }
    }
}
exports.default = OverridedBaseAccessory;
//# sourceMappingURL=BaseAccessory.js.map