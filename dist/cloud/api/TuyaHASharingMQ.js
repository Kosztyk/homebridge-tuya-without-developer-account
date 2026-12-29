"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
/* eslint-disable max-len */
const mqtt_1 = __importDefault(require("mqtt"));
const url_1 = require("url");
const util_1 = require("../../shared/util/util");
const Logger_1 = require("../../shared/util/Logger");
const INITIAL_RETRY_SECONDS = 5;
const MAX_RETRY_SECONDS = 300;
class TuyaHASharingMQ {
    constructor(api, ownerIds, devices, log = console, debug = false) {
        this.api = api;
        this.ownerIds = ownerIds;
        this.devices = devices;
        this.log = log;
        this.debug = debug;
        this.messageListeners = new Set();
        this.generation = 0;
        this.retrySeconds = INITIAL_RETRY_SECONDS;
        this.log = new Logger_1.PrefixLogger(log, TuyaHASharingMQ.name, debug);
    }
    async start() {
        try {
            await this.connect();
        }
        catch {
            // connect() scheduled another attempt. The rest of the platform can start.
            this.log.error('Could not initialize the Tuya HA MQTT connection.');
        }
    }
    stop() {
        // Ignore an outstanding credentials request even if start() is called again.
        this.generation++;
        this.connecting = undefined;
        this.clearTimer();
        this.retrySeconds = INITIAL_RETRY_SECONDS;
        const { client, replacement } = this;
        this.client = this.replacement = this.config = undefined;
        replacement?.end(true);
        client?.end(true);
    }
    clearTimer() {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = undefined;
        this.retryScheduled = false;
    }
    schedule(seconds, retry = false) {
        this.clearTimer();
        this.retryScheduled = retry;
        const timer = setTimeout(() => {
            if (this.reconnectTimer !== timer) return;
            this.clearTimer();
            return this.start();
        }, seconds * 1000);
        this.reconnectTimer = timer;
        timer.unref?.();
    }
    retry() {
        if (this.retryScheduled) return;
        this.log.warn('Retrying Tuya HA MQTT in %s seconds.', this.retrySeconds);
        this.schedule(this.retrySeconds, true);
        this.retrySeconds = Math.min(this.retrySeconds * 2, MAX_RETRY_SECONDS);
    }
    addMessageListener(listener) {
        this.messageListeners.add(listener);
    }
    removeMessageListener(listener) {
        this.messageListeners.delete(listener);
    }
    subscribeDevice(deviceId, supportLocal = false) {
        if (!this.client || !this.config) {
            return;
        }
        this.client.subscribe(this.subscribeTopic(deviceId, supportLocal));
    }
    unSubscribeDevice(deviceId, supportLocal = false) {
        if (!this.client || !this.config) {
            return;
        }
        this.client.unsubscribe(this.subscribeTopic(deviceId, supportLocal));
    }
    connect() {
        if (this.connecting) return this.connecting;
        this.clearTimer();
        const generation = this.generation;
        this.connecting = this.refresh(generation).catch(() => {
            if (this.generation !== generation) return;
            this.retry();
            // The vendor response and MQTT errors can contain credentials.
            throw new Error('Could not initialize the Tuya HA MQTT connection.');
        }).finally(() => {
            if (this.generation === generation) this.connecting = undefined;
        });
        return this.connecting;
    }
    async refresh(generation) {
        const res = await this.api.post('/v1.0/m/life/ha/access/config', null, { linkId: `homebridge-tuya-ha.${(0, util_1.generateUUID)()}` });
        if (this.generation !== generation) return;
        const config = res?.result;
        if (!res?.success || !config?.clientId || !config.username || !config.password ||
            (this.ownerIds.length && !config.topic?.ownerId?.sub) ||
            (this.devices.length && !config.topic?.devId?.sub)) {
            this.log.warn('Get Tuya HA MQTT config failed (code=%s).', (0, util_1.tuyaResponseCode)(res) ?? 'unknown');
            this.retry();
            return;
        }
        const url = new url_1.URL(config.url);
        const protocol = url.protocol === 'ssl:' ? 'mqtts' : url.protocol.replace(':', '') || 'mqtt';
        const connectUrl = `${protocol}://${url.host}`;
        this.log.info('Connecting to Tuya HA MQTT.');
        const client = mqtt_1.default.connect(connectUrl, {
            clientId: config.clientId,
            username: config.username,
            password: config.password,
            // One retry loop handles both expired credentials and broker failures.
            reconnectPeriod: 0,
        });
        // Keep receiving sensor reports from the active broker during renewal.
        const superseded = this.replacement;
        if (this.client) {
            this.replacement = client;
        } else {
            this.client = client;
            this.config = config;
        }
        superseded?.end(true);
        const current = () => client === (this.replacement || this.client);
        client.on('connect', () => {
            if (!current()) return;
            try {
                this.onConnect(client, config);
            }
            catch {
                this.log.warn('Could not subscribe to Tuya HA MQTT topics.');
                this.retry();
                return;
            }
            const previous = this.client;
            this.client = client;
            this.config = config;
            this.replacement = undefined;
            this.retrySeconds = INITIAL_RETRY_SECONDS;
            if (previous !== client) previous.end(true);
        });
        client.on('error', () => {
            if (!current()) return;
            this.log.error('Tuya HA MQTT connection error.');
            this.retry();
        });
        const disconnected = () => {
            if (current()) this.retry();
        };
        client.on('close', disconnected);
        client.on('end', disconnected);
        client.on('message', (topic, payload) => {
            if (this.client === client) this.onMessage(topic, payload);
        });
        const ttl = Number(config.expireTime);
        const seconds = Number.isFinite(ttl) && ttl > 0 ? Math.min(ttl, 86400) : 7200;
        this.schedule(Math.max(1, seconds - Math.min(60, seconds / 2)));
    }
    onConnect(client = this.client, config = this.config) {
        if (!client || !config) return;
        this.log.info('Tuya HA MQTT connected');
        for (const ownerId of this.ownerIds) {
            client.subscribe(config.topic.ownerId.sub.replace('{ownerId}', ownerId));
        }
        const topics = this.devices.map(device => this.subscribeTopic(device.id, device.support_local || device.supportLocal || false, config));
        if (topics.length > 0) client.subscribe(topics);
    }
    subscribeTopic(deviceId, supportLocal = false, config = this.config) {
        if (!config) return '';
        let topic = config.topic.devId.sub.replace('{devId}', deviceId);
        topic += supportLocal ? '/pen' : '/sta';
        return topic;
    }
    onMessage(_topic, payload) {
        try {
            const message = JSON.parse(payload.toString('utf8'));
            if (this.log.debugMode) this.log.debug('Tuya HA MQTT message received.');
            for (const listener of this.messageListeners) {
                listener(message);
            }
        }
        catch {
            this.log.warn('Could not process Tuya HA MQTT message.');
        }
    }
}
exports.default = TuyaHASharingMQ;
//# sourceMappingURL=TuyaHASharingMQ.js.map