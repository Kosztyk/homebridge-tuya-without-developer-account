"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
/* eslint-disable max-len */
const events_1 = __importDefault(require("events"));
const Logger_1 = require("../../shared/util/Logger");
const { tuyaResponseCode } = require("../../shared/util/util");
const TuyaDevice_1 = __importStar(require("./TuyaDevice"));
const TuyaHASharingMQ_1 = __importDefault(require("../api/TuyaHASharingMQ"));
var Events;
(function (Events) {
    Events["DEVICE_ADD"] = "DEVICE_ADD";
    Events["DEVICE_INFO_UPDATE"] = "DEVICE_INFO_UPDATE";
    Events["DEVICE_STATUS_UPDATE"] = "DEVICE_STATUS_UPDATE";
    Events["DEVICE_DELETE"] = "DEVICE_DELETE";
})(Events || (Events = {}));
// Empty lists are valid, but an error or missing result is never evidence
// that the user removed a device. Reject before publishing any partial list.
function requireList(response, kind) {
    if (response?.success !== true || !Array.isArray(response.result)) {
        const code = tuyaResponseCode(response) ?? 'unknown';
        throw new Error(`Tuya ${kind} list unavailable (code=${code}).`);
    }
    return response.result;
}
function requireId(id, kind) {
    if ((typeof id !== 'string' && !Number.isSafeInteger(id)) || !String(id).trim()) {
        throw new Error(`Invalid entry in Tuya ${kind} list.`);
    }
    return String(id).trim();
}
class TuyaHADeviceManager extends events_1.default {
    static { this.Events = Events; }
    constructor(api, debug = false) {
        super();
        this.api = api;
        this.debug = debug;
        this.ownerIDs = [];
        this.devices = [];
        this.missingSchemas = new Set();
        const baseLog = this.api.log.log || this.api.log;
        this.log = new Logger_1.PrefixLogger(baseLog, TuyaHADeviceManager.name, debug);
    }
    createVirtualDevice(baseDevice, uuid) {
        const cloneDevice = new TuyaDevice_1.default(baseDevice);
        const uniqueId = uuid || Date.now().toString(36) + Math.random().toString(36).substring(2);
        cloneDevice.id = `${uniqueId}`;
        cloneDevice.uuid = `${uniqueId}`;
        cloneDevice.name = 'Virtual Device';
        cloneDevice.product_id = `${uniqueId}`;
        cloneDevice.product_name = 'virtual product';
        cloneDevice.sub = true;
        cloneDevice.ip = '';
        cloneDevice.parent_id = baseDevice.id;
        cloneDevice.remote_keys = undefined;
        return cloneDevice;
    }
    getDevice(deviceID) {
        return Array.from(this.devices).find(device => device.id === deviceID);
    }
    async getHomeList() {
        const res = await this.api.get('/v1.0/m/life/users/homes');
        const result = requireList(res, 'home').map(home => ({
            home_id: requireId(home?.ownerId ?? home?.home_id ?? home?.id, 'home'),
            name: home.name,
        }));
        return { ...res, result };
    }
    async getHomeDeviceList(homeID) {
        return this.api.get('/v1.0/m/life/ha/home/devices', { homeId: homeID });
    }
    async updateDevices(homeIDList) {
        const devices = [];
        for (const homeID of homeIDList) {
            const res = await this.getHomeDeviceList(String(homeID));
            for (const rawDevice of requireList(res, 'device')) {
                const id = requireId(rawDevice?.id || rawDevice?.devId || rawDevice?.device_id, 'device');
                const device = await this.convertHADevice({ ...rawDevice, id }, String(homeID));
                devices.push(device);
            }
        }
        this.devices = devices;
        return devices;
    }
    async updateDevice(deviceID) {
        const devices = await this.queryDevicesByIds([deviceID]);
        const device = devices[0];
        if (!device) {
            return null;
        }
        const oldDevice = this.getDevice(deviceID);
        if (oldDevice) {
            this.devices.splice(this.devices.indexOf(oldDevice), 1);
        }
        this.devices.push(device);
        return device;
    }
    async queryDevicesByIds(ids) {
        const res = await this.api.get('/v1.0/m/life/ha/devices/detail', { devIds: ids.join(',') });
        if (!res.success || !Array.isArray(res.result)) {
            return [];
        }
        return Promise.all(res.result.map(raw => this.convertHADevice(raw, raw.owner_id || raw.ownerId || '')));
    }
    async convertHADevice(rawDevice, homeID) {
        const status = Array.isArray(rawDevice.status)
            ? rawDevice.status.filter(item => item && item.code !== undefined).map(item => ({ code: item.code, value: item.value }))
            : Object.entries(rawDevice.status || {}).map(([code, value]) => ({ code, value }));
        const device = new TuyaDevice_1.default({
            id: rawDevice.id || rawDevice.devId || rawDevice.device_id,
            uuid: rawDevice.uuid || rawDevice.id || rawDevice.devId || rawDevice.device_id,
            name: rawDevice.name || rawDevice.product_name || rawDevice.productName || rawDevice.id,
            online: rawDevice.online !== undefined ? rawDevice.online : true,
            owner_id: String(rawDevice.owner_id || rawDevice.ownerId || homeID),
            product_id: rawDevice.product_id || rawDevice.productId || rawDevice.productKey || '',
            product_name: rawDevice.product_name || rawDevice.productName || rawDevice.name || '',
            model: rawDevice.model,
            icon: rawDevice.icon || '',
            category: rawDevice.category || rawDevice.categoryCode || rawDevice.productCategory || '',
            schema: [],
            status,
            ip: rawDevice.ip || '',
            lat: rawDevice.lat || '',
            lon: rawDevice.lon || '',
            time_zone: rawDevice.time_zone || rawDevice.timeZone || '',
            create_time: rawDevice.create_time || rawDevice.createTime || 0,
            active_time: rawDevice.active_time || rawDevice.activeTime || 0,
            update_time: rawDevice.update_time || rawDevice.updateTime || 0,
            sub: rawDevice.sub || false,
            parent_id: rawDevice.parent_id || rawDevice.parentId,
            remote_keys: rawDevice.remote_keys,
        });
        device.schema = await this.getDeviceSchema(device.id);
        return device;
    }
    async retryMissingSchemas() {
        for (const id of [...this.missingSchemas]) {
            const device = this.getDevice(id);
            if (!device) {
                this.missingSchemas.delete(id);
                continue;
            }
            device.schema = await this.getDeviceSchema(id);
        }
    }
    async getDeviceSchema(deviceID) {
        let res;
        try {
            res = await this.api.get(`/v1.1/m/life/${deviceID}/specifications`);
        }
        catch {
            // Treat a transport error like a refused specification request.
        }
        if (res?.success !== true || !res.result || typeof res.result !== 'object' || Array.isArray(res.result)) {
            this.missingSchemas.add(deviceID);
            this.log.warn('Get HA QR device specification failed for devId=%s (code=%s).', deviceID, tuyaResponseCode(res) ?? 'unknown');
            return [];
        }
        this.missingSchemas.delete(deviceID);
        const result = res.result;
        const status = Array.isArray(result.status) ? result.status : [];
        const functions = Array.isArray(result.functions) ? result.functions : [];
        const schemas = new Map();
        for (const { code, type, values } of [...status, ...functions]) {
            if (!code || schemas.has(code)) {
                continue;
            }
            const read = status.find(schema => schema.code === code) !== undefined;
            const write = functions.find(schema => schema.code === code) !== undefined;
            let mode = TuyaDevice_1.TuyaDeviceSchemaMode.UNKNOWN;
            if (read && write) {
                mode = TuyaDevice_1.TuyaDeviceSchemaMode.READ_WRITE;
            }
            else if (read && !write) {
                mode = TuyaDevice_1.TuyaDeviceSchemaMode.READ_ONLY;
            }
            else if (!read && write) {
                mode = TuyaDevice_1.TuyaDeviceSchemaMode.WRITE_ONLY;
            }
            let property;
            try {
                property = typeof values === 'string' ? JSON.parse(values) : values;
                schemas.set(code, { code, mode, type, property });
            }
            catch {
                // Ignore invalid schema data, matching the original plugin behavior.
            }
        }
        return Array.from(schemas.values()).sort((a, b) => a.code > b.code ? 1 : -1);
    }
    async getDeviceDetails(deviceID) {
        const res = await this.api.get('/v1.0/m/life/ha/devices/detail', { devIds: deviceID });
        if (res.success && Array.isArray(res.result)) {
            res.result = res.result[0];
        }
        return res;
    }
    async getInfraredRemotes(_infraredID) {
        return { success: true, result: [] };
    }
    async getInfraredKeys(_infraredID, _remoteID) {
        return { success: true, result: [] };
    }
    async getInfraredACStatus(_infraredID, _remoteID) {
        return { success: true, result: {} };
    }
    async getInfraredDIYKeys(_infraredID, _remoteID) {
        return { success: true, result: [] };
    }
    async updateInfraredRemotes(_allDevices) {
        return;
    }
    async sendCommands(deviceID, commands) {
        const device = this.getDevice(deviceID);
        const deviceName = device?.name || deviceID;
        const commandStr = commands.map(c => `${c.code}=${c.value}`).join(', ');
        this.log.info(`[${deviceName}] Sending command (Tuya HA QR cloud): ${commandStr}`);
        const before = new Map(device?.status.map(status => [status.code, status]));
        const res = await this.api.post(`/v1.1/m/thing/${deviceID}/commands`, null, { commands });
        // The QR command endpoint returns a boolean result. The request
        // envelope can be successful even when the command itself failed.
        if (res?.success !== true || res.result !== true) {
            this.log.warn('Send HA QR command failed for devId=%s (code=%s).', deviceID, tuyaResponseCode(res) ?? 'unknown');
            return false;
        }
        const target = this.getDevice(deviceID);
        if (target !== device || target?.online === false) return false;
        if (!target) return true;
        // Preserve live reports received during the POST, even repeated
        // values. A conflicting report makes the entire batch uncertain.
        const applied = [];
        for (const command of commands) {
            const current = target.status.find(item => item.code === command.code);
            if (current === before.get(command.code)) applied.push(command);
            else if (current?.value !== command.value) return false;
        }
        for (const command of applied) {
            const index = target.status.findIndex(item => item.code === command.code);
            if (index >= 0) target.status[index] = { ...target.status[index], value: command.value };
            else target.status.push({ ...command });
        }
        if (applied.length) this.emit(Events.DEVICE_STATUS_UPDATE, target, applied);
        return true;
    }
    async getSceneList(homeID) {
        const res = await this.api.get('/v1.0/m/scene/ha/home/scenes', { homeId: homeID });
        const scenes = [];
        for (const scene of requireList(res, 'scene')) {
            const id = requireId(scene?.scene_id || scene?.sceneId, 'scene');
            if (scene.enabled === false) {
                continue;
            }
            scenes.push(new TuyaDevice_1.default({
                id,
                uuid: id,
                name: scene.name,
                owner_id: String(homeID),
                product_id: 'scene',
                product_name: 'scene',
                category: 'scene',
                schema: [],
                status: [],
                online: true,
            }));
        }
        return scenes;
    }
    async executeScene(homeID, sceneID) {
        return this.api.post('/v1.0/m/scene/ha/trigger', null, { homeId: homeID, sceneId: sceneID });
    }
    async getCurrentWeather(_lat, _lon) {
        return undefined;
    }
    async startMQ(ownerIDs) {
        this.ownerIDs = ownerIDs.map(String);
        this.mq = new TuyaHASharingMQ_1.default(this.api, this.ownerIDs, this.devices, this.log, this.debug);
        this.mq.addMessageListener(this.onMQTTMessage.bind(this));
        await this.mq.start();
    }
    stopMQ() {
        this.mq?.stop();
    }
    onMQTTMessage(message) {
        try {
            const protocol = message.protocol || 0;
            const data = message.data || {};
            if (protocol === 4) {
                this.onDeviceReport(data.devId, data.status || []);
            }
            else if (protocol === 20 && data.bizData?.devId) {
                this.onDeviceOther(data.bizData.devId, data.bizCode, data).catch(() => {
                    this.log.warn('Tuya HA MQTT device update failed.');
                });
            }
        }
        catch {
            this.log.warn('Tuya HA MQTT processing error.');
        }
    }
    mapRawDPStatus(device, dpId, rawValue) {
        // Some Tuya Device Sharing MQTT reports contain a proprietary DP as a
        // numeric key only, without the usual `code` / `value` pair. Live
        // traces for ceiling-fan PID atfenlerda169ygw prove raw DP103 is the
        // static RGB light's effective state. Values such as mode_10 mean an
        // RGB effect is active, while `off` means the RGB LEDs are off. Do NOT
        // map it to colour_switch: on this firmware colour_switch=true starts
        // the rainbow/effect mode, while colour_switch=false is used as the
        // schema-backed OFF command.
        if (device?.product_id === 'atfenlerda169ygw' && String(dpId) === '103') {
            let value;
            if (typeof rawValue === 'boolean') {
                value = rawValue;
            }
            else if (typeof rawValue === 'number' && (rawValue === 0 || rawValue === 1)) {
                value = rawValue === 1;
            }
            else if (typeof rawValue === 'string') {
                const normalized = rawValue.trim().toLowerCase();
                if (['on', 'true', '1'].includes(normalized) || /^mode_[0-9]+$/.test(normalized)) {
                    value = true;
                }
                else if (['off', 'false', '0'].includes(normalized)) {
                    value = false;
                }
            }
            if (value !== undefined) {
                return { code: 'rgb_light_power', value };
            }
        }
        return undefined;
    }
    normalizeReportedStatus(device, status) {
        const normalized = [];
        for (const item of (Array.isArray(status) ? status : [])) {
            if (!item || typeof item !== 'object') {
                continue;
            }
            if (item.code !== undefined && item.value !== undefined) {
                normalized.push({ code: item.code, value: item.value });
                continue;
            }
            // Raw Device Sharing reports may look like {"103":"off"}.
            // Do not duplicate the numeric raw representation when Tuya has
            // already supplied a normal code/value pair in the same item.
            for (const [key, rawValue] of Object.entries(item)) {
                if (!/^\d+$/.test(key)) {
                    continue;
                }
                const mapped = this.mapRawDPStatus(device, key, rawValue);
                if (mapped) {
                    this.log.debug('Mapped raw Tuya DP %s=%o to %s=%o for %s', key, rawValue, mapped.code, mapped.value, device.name || device.id);
                    normalized.push(mapped);
                }
                else {
                    this.log.debug('Ignoring unmapped raw Tuya DP %s=%o for %s', key, rawValue, device.name || device.id);
                }
            }
        }
        return normalized;
    }
    onDeviceReport(deviceID, status) {
        const device = this.getDevice(deviceID);
        if (!device) {
            return;
        }
        const updated = [];
        for (const item of this.normalizeReportedStatus(device, status)) {
            // New object identity distinguishes live reports from the
            // snapshot taken by a pending command, including repeated values.
            const index = device.status.findIndex(s => s.code === item.code);
            if (index >= 0) device.status[index] = { ...device.status[index], value: item.value };
            else device.status.push({ code: item.code, value: item.value });
            updated.push({ code: item.code, value: item.value });
        }
        if (updated.length > 0) {
            this.emit(Events.DEVICE_STATUS_UPDATE, device, updated);
        }
    }
    async onDeviceOther(deviceID, bizCode, data) {
        let device = this.getDevice(deviceID);
        if (bizCode === 'delete') {
            this.devices = this.devices.filter(item => item.id !== deviceID);
            this.mq?.unSubscribeDevice(deviceID, device?.['support_local'] || false);
            this.emit(Events.DEVICE_DELETE, deviceID);
            return;
        }
        if (bizCode === 'bindUser') {
            const newDevice = await this.updateDevice(deviceID);
            if (newDevice) {
                this.mq?.subscribeDevice(newDevice.id, newDevice['support_local'] || false);
                this.emit(Events.DEVICE_ADD, newDevice);
            }
            return;
        }
        if (!device) {
            return;
        }
        if (bizCode === 'online') {
            device.online = true;
        }
        else if (bizCode === 'offline') {
            device.online = false;
        }
        else if (bizCode === 'nameUpdate') {
            device.name = data.bizData?.name || device.name;
        }
        this.emit(Events.DEVICE_INFO_UPDATE, device, [], bizCode);
    }
}
exports.default = TuyaHADeviceManager;
//# sourceMappingURL=TuyaHADeviceManager.js.map
