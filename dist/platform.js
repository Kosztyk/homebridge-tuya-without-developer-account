"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.TuyaPlatform = void 0;

const path = require("path");
const fs = require("fs");
const TuyaHACloudAPI = require("./cloud/api/TuyaHACloudAPI").default;
const TuyaHADeviceManager = require("./cloud/device/TuyaHADeviceManager").default;
const AccessoryFactory = require("./shared/accessories/AccessoryFactory").default;
const { sanitizeName, tuyaResponseCode } = require("./shared/util/util");
const { ConfigHash } = require("./shared/util/ConfigHash");
const { PLUGIN_NAME, PLATFORM_NAME } = require("./settings");
const { normalizeFanSpeedPresets } = require("./shared/accessories/characteristic/FanSpeedPresets");

function safeUserCode(userCode) {
  return String(userCode || "").replace(/[^a-zA-Z0-9_.-]/g, "_");
}

function readPersistedAdaptiveLighting(storagePath) {
  try {
    const file = path.join(storagePath, 'tuya-adaptive-lighting.json');
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return typeof parsed?.enabled === 'boolean' ? parsed.enabled : undefined;
  } catch (_error) {
    return undefined;
  }
}

// Keep logs useful without dumping cloud tokens or full device/status objects.
function describeDevice(device) {
  const name = String(device?.name || device?.id || 'unknown device');
  return JSON.stringify(name);
}

function formatPlatformError(error) {
  // Include the stack when available to identify the failed code path.
  if (error instanceof Error) {
    return error.stack || error.message;
  }
  return String(error);
}

class TuyaPlatform {
  constructor(log, config, api) {
    this.log = log;
    this.config = config || {};
    this.api = api;
    this.Service = this.api.hap.Service;
    this.Characteristic = this.api.hap.Characteristic;
    this.options = this.config.options || {};
    this.cachedAccessories = [];
    this.accessoryHandlers = [];

    if (!this.validate()) {
      return;
    }

    this.log.debug("Finished initializing Tuya QR-only platform");
    this.retryDelay = 10000;
    this.unavailable = () => {
      const { HapStatusError, HAPStatus } = this.api.hap;
      throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    };
    this.api.on('didFinishLaunching', () => this.tryInitDevices());
    this.api.on('shutdown', () => {
      this.stopped = true;
      if (this.retryTimer) clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
      this.deviceManager?.stopMQ();
    });
  }

  async tryInitDevices() {
    if (this.stopped || this.initialized || this.initializing || this.retryTimer) return;
    this.initializing = true;
    try {
      await this.initDevices();
      if (!this.stopped) this.initialized = true;
    } catch (error) {
      // Homebridge does not await event listeners. Own exactly one retry,
      // including when the error comes from a timer rather than initial launch.
      if (this.stopped) return;
      this.log.error(`[Tuya QR] Device initialization failed: ${formatPlatformError(error)}`);
      this.log.error(`[Tuya QR] Initialization did not complete. Keeping cached accessories and retrying in ${this.retryDelay / 1000}s.`);
      this.retryTimer = setTimeout(() => {
        this.retryTimer = undefined;
        return this.tryInitDevices();
      }, this.retryDelay);
      this.retryTimer.unref?.();
      this.retryDelay = Math.min(this.retryDelay * 2, 300000);
    } finally {
      this.initializing = false;
    }
  }

  validate() {
    if (!this.config.options || typeof this.config.options !== "object") {
      this.config.options = {};
      this.options = this.config.options;
    }

    // This fork intentionally supports only Home Assistant-style Tuya QR Cloud Authentication.
    // Old Tuya IoT OpenAPI credentials, local LAN mode, username/password login, and hybrid mode are not accepted.
    this.config.mode = "cloud";
    this.options.projectType = "3";
    this.options.allowUnsafeJavaScriptOverrides = Object.hasOwn(this.options, 'allowUnsafeJavaScriptOverrides')
      && this.options.allowUnsafeJavaScriptOverrides === true;
    const persistedAdaptiveLighting = readPersistedAdaptiveLighting(this.api.user.storagePath());
    if (typeof persistedAdaptiveLighting === 'boolean') {
      if (this.options.enableAdaptiveLighting !== persistedAdaptiveLighting) {
        this.log.warn(`[Tuya QR] Restoring Adaptive Lighting=${persistedAdaptiveLighting} from persistent UI state because config.json contained ${this.options.enableAdaptiveLighting}.`);
      }
      this.options.enableAdaptiveLighting = persistedAdaptiveLighting;
      this.config.options.enableAdaptiveLighting = persistedAdaptiveLighting;
    } else {
      this.options.enableAdaptiveLighting = this.options.enableAdaptiveLighting === true;
    }
    // Preserve names changed by users in Apple Home/Homebridge by default.
    // nameOverride is accepted as a compatibility alias used by some plugins.
    this.options.preserveHomeKitNames = typeof this.options.preserveHomeKitNames === 'boolean'
      ? this.options.preserveHomeKitNames
      : (typeof this.options.nameOverride === 'boolean' ? this.options.nameOverride : true);
    // Push names edited/shown in Homebridge Accessories back into HAP Name/ConfiguredName.
    // This is stronger than preserveHomeKitNames: it makes Homebridge's visible names
    // authoritative for Apple Home for every service, not only multi-gang switches.
    this.options.syncHomebridgeNamesToHomeKit = typeof this.options.syncHomebridgeNamesToHomeKit === 'boolean'
      ? this.options.syncHomebridgeNamesToHomeKit
      : true;
    // Optional one-time HomeKit identity bump. Apple Home can keep old per-service
    // names (for example Bathroom 1/2/3) in the controller cache even after the
    // plugin updates Name/ConfiguredName. Setting this token changes the HAP UUID
    // for Tuya accessories, so Apple Home imports them as fresh accessories using
    // the names currently stored in Homebridge's cached services. Change the token
    // only when you intentionally want a HomeKit re-import/name migration.
    this.options.homeKitNameReimportToken = String(this.options.homeKitNameReimportToken || '').trim();

    if (!this.options.userCode || String(this.options.userCode).trim().length === 0) {
      this.log.error("[Tuya QR] Missing Tuya User Code. Open Homebridge UI → Plugins → Tuya without developer account for Homebridge → Settings, generate/scan the QR code, then save.");
      return false;
    }

    if (this.config.local || this.options.accessId || this.options.accessKey || this.options.username || this.options.password || this.options.countryCode || this.options.endpoint) {
      this.log.warn("[Tuya QR] Ignoring legacy Tuya IoT / local configuration. This plugin only uses QR Cloud Authentication.");
    }

    if (!this.validateDeviceOverrides() || !this.validateSchema()) {
      return false;
    }

    return true;
  }

  validateDeviceOverrides() {
    if (!this.options.deviceOverrides) {
      return true;
    }
    if (!Array.isArray(this.options.deviceOverrides)) {
      this.log.warn('[Tuya QR] Ignoring invalid deviceOverrides value because it is not an array.');
      this.options.deviceOverrides = [];
      return true;
    }

    const validOverrides = [];
    const seenIds = new Set();
    let skippedMissingId = 0;
    let skippedDuplicateId = 0;
    const mergeOverride = (target, source) => {
      for (const [key, value] of Object.entries(source)) {
        if (['id', '__proto__', 'constructor', 'prototype'].includes(key)) {
          continue;
        }
        if (value && typeof value === 'object' && !Array.isArray(value)
          && target[key] && typeof target[key] === 'object' && !Array.isArray(target[key])) {
          mergeOverride(target[key], value);
        } else if (value !== undefined) {
          target[key] = value;
        }
      }
      return target;
    };

    for (const item of this.options.deviceOverrides) {
      if (!item || typeof item !== 'object') {
        skippedMissingId++;
        continue;
      }
      const id = String(item.id || '').trim();
      if (!id) {
        skippedMissingId++;
        continue;
      }
      item.id = id;
      if (item.airConditioner && typeof item.airConditioner === 'object') {
        const normalizedAirConditioner = {};
        const minTemperature = Number(item.airConditioner.minTemperature);
        const maxTemperature = Number(item.airConditioner.maxTemperature);
        const temperatureStep = Number(item.airConditioner.temperatureStep);
        if (Number.isFinite(minTemperature)) {
          normalizedAirConditioner.minTemperature = minTemperature;
        }
        if (Number.isFinite(maxTemperature)) {
          normalizedAirConditioner.maxTemperature = maxTemperature;
        }
        if (Number.isFinite(temperatureStep) && temperatureStep > 0) {
          normalizedAirConditioner.temperatureStep = temperatureStep;
        }
        if (Number.isFinite(normalizedAirConditioner.minTemperature) && Number.isFinite(normalizedAirConditioner.maxTemperature) && normalizedAirConditioner.minTemperature > normalizedAirConditioner.maxTemperature) {
          this.log.warn('[Tuya QR] Air conditioner override for id "%s" has minTemperature greater than maxTemperature. Swapping values.', id);
          const oldMin = normalizedAirConditioner.minTemperature;
          normalizedAirConditioner.minTemperature = normalizedAirConditioner.maxTemperature;
          normalizedAirConditioner.maxTemperature = oldMin;
        }
        if (Object.keys(normalizedAirConditioner).length > 0) {
          item.airConditioner = normalizedAirConditioner;
        } else {
          this.log.warn('[Tuya QR] Ignoring invalid airConditioner override for id "%s" because no numeric temperature values were provided.', id);
          delete item.airConditioner;
        }
      }
      // The custom Pet Feeder override settings were removed. Real Tuya pet
      // feeders are still handled automatically when Tuya reports category cwwsq,
      // but config-level petFeeder options are ignored to avoid mixing device types.
      if (item.petFeeder !== undefined) {
        delete item.petFeeder;
      }
      // Strict, per-device fan presets. An invalid override must not break QR startup.
      if (item.fan !== undefined) {
        const presets = normalizeFanSpeedPresets(item.fan?.speedPresets);
        if (presets) {
          item.fan = { speedPresets: presets };
        } else {
          this.log.warn('[Tuya QR] Ignoring invalid fan.speedPresets override for id "%s". Use 2-20 ascending integer percentages ending at 100 (e.g. 25,50,75,100).', id);
          delete item.fan;
        }
      }
      if (item.alarm && typeof item.alarm === 'object') {
        const normalizedAlarm = {};
        for (const key of ['exposeAlarmSoundSwitch', 'exposeMufflingSwitch', 'exposeNotificationSwitches']) {
          if (typeof item.alarm[key] === 'boolean') {
            normalizedAlarm[key] = item.alarm[key];
          }
        }
        if (Object.keys(normalizedAlarm).length > 0) {
          item.alarm = normalizedAlarm;
        } else {
          delete item.alarm;
        }
      }
      if (item.windowCovering && typeof item.windowCovering === 'object') {
        const normalizedWindowCovering = {};
        for (const key of ['invertPosition', 'reverseControl', 'trustExternalControlState', 'tapToStop', 'doubleClickToClose', 'estimatePositionOnStop']) {
          if (typeof item.windowCovering[key] === 'boolean') {
            normalizedWindowCovering[key] = item.windowCovering[key];
          }
        }
        if (item.windowCovering.externalControlStateMode !== undefined) {
          const mode = String(item.windowCovering.externalControlStateMode || '').trim();
          if (['normal', 'reversed', 'followReverseControl'].includes(mode)) {
            normalizedWindowCovering.externalControlStateMode = mode;
          } else {
            this.log.warn('[Tuya QR] Ignoring invalid windowCovering.externalControlStateMode override for id "%s". Use normal, reversed, or followReverseControl.', id);
          }
        }
        if (item.windowCovering.settleSeconds !== undefined) {
          const settleSeconds = Number(item.windowCovering.settleSeconds);
          if (Number.isFinite(settleSeconds)) {
            normalizedWindowCovering.settleSeconds = Math.max(5, Math.min(180, Math.round(settleSeconds)));
          } else {
            this.log.warn('[Tuya QR] Ignoring invalid windowCovering.settleSeconds override for id "%s". Use a number from 5 to 180.', id);
          }
        }
        if (item.windowCovering.travelSeconds !== undefined) {
          const travelSeconds = Number(item.windowCovering.travelSeconds);
          if (Number.isFinite(travelSeconds)) {
            normalizedWindowCovering.travelSeconds = Math.max(5, Math.min(180, Math.round(travelSeconds)));
          } else {
            this.log.warn('[Tuya QR] Ignoring invalid windowCovering.travelSeconds override for id "%s". Use a number from 5 to 180.', id);
          }
        }
        if (item.windowCovering.openPositionThreshold !== undefined) {
          const openPositionThreshold = Number(item.windowCovering.openPositionThreshold);
          if (Number.isFinite(openPositionThreshold)) {
            normalizedWindowCovering.openPositionThreshold = Math.max(50, Math.min(100, Math.round(openPositionThreshold)));
          } else {
            this.log.warn('[Tuya QR] Ignoring invalid windowCovering.openPositionThreshold override for id "%s". Use a number from 50 to 100.', id);
          }
        }
        if (item.windowCovering.closedPositionThreshold !== undefined) {
          const closedPositionThreshold = Number(item.windowCovering.closedPositionThreshold);
          if (Number.isFinite(closedPositionThreshold)) {
            normalizedWindowCovering.closedPositionThreshold = Math.max(0, Math.min(50, Math.round(closedPositionThreshold)));
          } else {
            this.log.warn('[Tuya QR] Ignoring invalid windowCovering.closedPositionThreshold override for id "%s". Use a number from 0 to 50.', id);
          }
        }
        if (item.windowCovering.channels && typeof item.windowCovering.channels === 'object' && !Array.isArray(item.windowCovering.channels)) {
          const normalizedChannels = {};
          for (const [rawChannel, rawChannelConfig] of Object.entries(item.windowCovering.channels)) {
            const channel = String(rawChannel || '').trim();
            if (!channel || !rawChannelConfig || typeof rawChannelConfig !== 'object' || Array.isArray(rawChannelConfig)) {
              continue;
            }
            const channelConfig = {};
            for (const key of ['invertPosition', 'reverseControl', 'trustExternalControlState', 'tapToStop', 'doubleClickToClose', 'estimatePositionOnStop']) {
              if (typeof rawChannelConfig[key] === 'boolean') {
                channelConfig[key] = rawChannelConfig[key];
              }
            }
            if (rawChannelConfig.externalControlStateMode !== undefined) {
              const mode = String(rawChannelConfig.externalControlStateMode || '').trim();
              if (['normal', 'reversed', 'followReverseControl'].includes(mode)) {
                channelConfig.externalControlStateMode = mode;
              } else {
                this.log.warn('[Tuya QR] Ignoring invalid windowCovering.channels.%s.externalControlStateMode override for id "%s". Use normal, reversed, or followReverseControl.', channel, id);
              }
            }
            if (rawChannelConfig.settleSeconds !== undefined) {
              const settleSeconds = Number(rawChannelConfig.settleSeconds);
              if (Number.isFinite(settleSeconds)) {
                channelConfig.settleSeconds = Math.max(5, Math.min(180, Math.round(settleSeconds)));
              } else {
                this.log.warn('[Tuya QR] Ignoring invalid windowCovering.channels.%s.settleSeconds override for id "%s". Use a number from 5 to 180.', channel, id);
              }
            }
            if (rawChannelConfig.travelSeconds !== undefined) {
              const travelSeconds = Number(rawChannelConfig.travelSeconds);
              if (Number.isFinite(travelSeconds)) {
                channelConfig.travelSeconds = Math.max(5, Math.min(180, Math.round(travelSeconds)));
              } else {
                this.log.warn('[Tuya QR] Ignoring invalid windowCovering.channels.%s.travelSeconds override for id "%s". Use a number from 5 to 180.', channel, id);
              }
            }
            if (rawChannelConfig.openPositionThreshold !== undefined) {
              const openPositionThreshold = Number(rawChannelConfig.openPositionThreshold);
              if (Number.isFinite(openPositionThreshold)) {
                channelConfig.openPositionThreshold = Math.max(50, Math.min(100, Math.round(openPositionThreshold)));
              } else {
                this.log.warn('[Tuya QR] Ignoring invalid windowCovering.channels.%s.openPositionThreshold override for id "%s". Use a number from 50 to 100.', channel, id);
              }
            }
            if (rawChannelConfig.closedPositionThreshold !== undefined) {
              const closedPositionThreshold = Number(rawChannelConfig.closedPositionThreshold);
              if (Number.isFinite(closedPositionThreshold)) {
                channelConfig.closedPositionThreshold = Math.max(0, Math.min(50, Math.round(closedPositionThreshold)));
              } else {
                this.log.warn('[Tuya QR] Ignoring invalid windowCovering.channels.%s.closedPositionThreshold override for id "%s". Use a number from 0 to 50.', channel, id);
              }
            }
            if (Object.keys(channelConfig).length > 0) {
              normalizedChannels[channel] = channelConfig;
            }
          }
          if (Object.keys(normalizedChannels).length > 0) {
            normalizedWindowCovering.channels = normalizedChannels;
          }
        }
        if (Object.keys(normalizedWindowCovering).length > 0) {
          item.windowCovering = normalizedWindowCovering;
        } else {
          delete item.windowCovering;
        }
      }
      if (item.preserveHomeKitNames === undefined && typeof item.nameOverride === 'boolean') {
        item.preserveHomeKitNames = item.nameOverride;
      }
      if (item.preserveHomeKitNames !== undefined && typeof item.preserveHomeKitNames !== 'boolean') {
        this.log.warn('[Tuya QR] Ignoring invalid preserveHomeKitNames override for id "%s". Use true or false.', id);
        delete item.preserveHomeKitNames;
      }
      delete item.nameOverride;
      if (item.switchNames !== undefined) {
        if (!item.switchNames || typeof item.switchNames !== 'object' || Array.isArray(item.switchNames)) {
          this.log.warn('[Tuya QR] Ignoring invalid switchNames override for id "%s" because it is not an object.', id);
          delete item.switchNames;
        } else {
          const normalizedSwitchNames = {};
          for (const [rawCode, rawName] of Object.entries(item.switchNames)) {
            const code = String(rawCode || '').trim();
            const requestedName = String(rawName || '').trim();
            if (!code || !requestedName) {
              continue;
            }
            const fallbackName = requestedName.replace(/[^A-Za-z0-9 '\s]/g, ' ').replace(/\s+/g, ' ').trim();
            const safeName = sanitizeName(requestedName) ?? fallbackName;
            if (!safeName) {
              this.log.warn('[Tuya QR] Ignoring invalid switch name for code "%s" on device id "%s".', code, id);
              continue;
            }
            normalizedSwitchNames[code] = safeName;
          }
          if (Object.keys(normalizedSwitchNames).length > 0) {
            item.switchNames = normalizedSwitchNames;
          } else {
            delete item.switchNames;
          }
        }
      }
      if (item.adaptiveLighting !== undefined) {
        if (typeof item.adaptiveLighting === 'boolean') {
          item.adaptiveLighting = { enabled: item.adaptiveLighting };
        } else if (item.adaptiveLighting && typeof item.adaptiveLighting === 'object' && typeof item.adaptiveLighting.enabled === 'boolean') {
          item.adaptiveLighting = { enabled: item.adaptiveLighting.enabled };
        } else {
          this.log.warn('[Tuya QR] Ignoring invalid adaptiveLighting override for id "%s". Use true/false or { enabled: true/false }.', id);
          delete item.adaptiveLighting;
        }
      }
      if (seenIds.has(id)) {
        skippedDuplicateId++;
        const existing = validOverrides.find(existingItem => existingItem.id === id);
        if (existing) {
          this.log.warn('[Tuya QR] Merging duplicate device override for id "%s" so settings from different UI sections do not override each other.', id);
          mergeOverride(existing, item);
        }
        continue;
      }
      seenIds.add(id);
      validOverrides.push(item);
    }

    if (skippedMissingId > 0) {
      this.log.warn('[Tuya QR] Ignored %d invalid device override(s) without an "id". QR cloud startup will continue.', skippedMissingId);
    }
    if (skippedDuplicateId > 0) {
      this.log.warn('[Tuya QR] Merged %d duplicate device override(s). QR cloud startup will continue.', skippedDuplicateId);
    }

    this.options.deviceOverrides = validOverrides;
    return true;
  }

  validateSchema() {
    if (!this.options.deviceOverrides) {
      return true;
    }
    let hasJavaScriptOverrides = false;
    for (const deviceOverride of this.options.deviceOverrides) {
      if (!deviceOverride.schema) {
        continue;
      }
      if (!Array.isArray(deviceOverride.schema)) {
        this.log.warn('[Tuya QR] Ignoring invalid schema override for device id "%s" because schema is not an array.', deviceOverride.id);
        deviceOverride.schema = undefined;
        continue;
      }
      const validSchema = [];
      const seenCodes = new Set();
      let skippedMissingCode = 0;
      let skippedDuplicateCode = 0;

      for (const item of deviceOverride.schema) {
        if (!item || typeof item !== 'object') {
          skippedMissingCode++;
          continue;
        }
        const code = String(item.code || '').trim();
        if (!code) {
          skippedMissingCode++;
          continue;
        }
        if (seenCodes.has(code)) {
          skippedDuplicateCode++;
          this.log.warn('[Tuya QR] Ignoring duplicate schema override code "%s" for device id "%s". Keeping the first one.', code, deviceOverride.id);
          continue;
        }
        item.code = code;
        seenCodes.add(code);
        if (item.onGet || item.onSet) hasJavaScriptOverrides = true;
        validSchema.push(item);
      }

      if (skippedMissingCode > 0) {
        this.log.warn('[Tuya QR] Ignored %d invalid schema override(s) without a "code" for device id "%s".', skippedMissingCode, deviceOverride.id);
      }
      if (skippedDuplicateCode > 0) {
        this.log.warn('[Tuya QR] Ignored %d duplicate schema override(s) for device id "%s".', skippedDuplicateCode, deviceOverride.id);
      }
      deviceOverride.schema = validSchema;
    }
    if (this.options.allowUnsafeJavaScriptOverrides === true) {
      this.log.warn('[Tuya QR] Device override expressions are enabled. Only supported value conversions can run. Review any legacy onGet and onSet scripts.');
    } else if (hasJavaScriptOverrides) {
      this.log.warn('[Tuya QR] Device override expressions are disabled. Reads use raw values and writes requiring onSet are rejected. Review conversions before enabling them in Advanced settings.');
    }
    return true;
  }

  configureAccessory(accessory) {
    this.log.info("Loading accessory from cache:", accessory.displayName);
    AccessoryFactory.configAccessory(this, accessory);
    this.guardCachedAccessory(accessory);
    this.cachedAccessories.push(accessory);
  }

  guardCachedAccessory(accessory) {
    // HAP otherwise accepts writes to a cached characteristic without a setter.
    // Keep accessory metadata and HomeKit-assigned names usable during outages.
    for (const service of accessory.services || []) {
      if (service.UUID === this.Service.AccessoryInformation.UUID) continue;
      for (const c of service.characteristics || []) {
        if (c.UUID === this.Characteristic.Name.UUID || c.UUID === this.Characteristic.ConfiguredName.UUID) continue;
        if (c.props.perms.includes('pr')) c.onGet(this.unavailable);
        if (c.props.perms.includes('pw')) c.onSet(this.unavailable);
      }
    }
  }

  releaseCachedReads(accessory) {
    // Push-only sensors and static characteristics use updateValue without
    // installing an onGet handler. Leave stale writes blocked until onSet.
    for (const service of accessory.services) {
      for (const c of service.characteristics) {
        if (c.getHandler === this.unavailable) c.removeOnGet();
      }
    }
  }

  getAuthFile(userCode) {
    return path.join(this.api.user.storagePath(), `tuya-ha-qr-auth.${safeUserCode(userCode)}.json`);
  }

  async readAuthData(userCode) {
    const file = this.getAuthFile(userCode);
    try {
      const raw = await fs.promises.readFile(file, "utf8");
      const data = JSON.parse(raw);
      const tokenInfo = data.tokenInfo || {};
      if (!data.userCode || !data.endpoint || !data.terminalId || !(tokenInfo.access_token || tokenInfo.accessToken) || !(tokenInfo.refresh_token || tokenInfo.refreshToken)) {
        this.log.warn("[Tuya QR] Existing auth file is incomplete. Clear authentication in the plugin settings and scan again.");
        return undefined;
      }
      data.tokenInfo = {
        ...tokenInfo,
        access_token: tokenInfo.access_token || tokenInfo.accessToken,
        refresh_token: tokenInfo.refresh_token || tokenInfo.refreshToken,
        expire_time: tokenInfo.expire_time || tokenInfo.expireTime || tokenInfo.expire || 7200,
      };
      return data;
    } catch {
      return undefined;
    }
  }

  async writeAuthData(userCode, data) {
    const file = this.getAuthFile(userCode);
    try {
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.writeFile(file, JSON.stringify(data, null, 2), { mode: 0o600 });
    } catch {
      throw new Error("Could not save Tuya authorization. Check Homebridge storage permissions and free space.");
    }
    this.log.info("[Tuya QR] Saved authorization in Homebridge storage.");
  }

  async saveCompleteInventory() {
    const manager = this.deviceManager;
    if (this.stopped || manager.missingSchemas.size || this.savedInventory === manager) return;
    const dir = this.api.user.persistPath();
    const uid = manager.api.tokenInfo?.uid || "unknown";
    const file = path.join(dir, `TuyaDeviceList.${uid}.json`);
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(file, JSON.stringify(manager.devices, null, 2));
    this.savedInventory = manager;
    this.log.info("Device list saved at %s", file);
  }

  async initDevices() {
    if (this.catalogReady) {
      // A single temporarily unavailable specification should not take the
      // healthy devices offline or start another MQTT session.
      await this.deviceManager.retryMissingSchemas();
      await this.saveCompleteInventory();
      if (!this.stopped) this.restoreAccessories();
      return;
    }
    const devices = await this.initQrCloudProject();
    if (this.stopped) return;
    if (!Array.isArray(devices) || !this.deviceManager) {
      throw new Error('Tuya discovery returned no usable inventory.');
    }

    this.configHash = new ConfigHash(this.api.user.storagePath(), "tuya-cloud-configs");

    for (const device of devices) {
      const deviceConfig = this.getDeviceConfig(device);
      if (deviceConfig?.category) {
        // Keep the Tuya-reported category available for internal discovery even
        // when the user hides a device from HomeKit with category: hidden.
        if (device.category !== deviceConfig.category && !device.original_category) {
          device.original_category = device.category;
        }
        this.log.warn("Override %o category from %o to %o", device.name, device.category, deviceConfig.category);
        device.category = deviceConfig.category;
      }
      if (deviceConfig?.unbridged) {
        this.log.warn("Unbridge %o category %o", device.name, device.category);
        device.unbridged = deviceConfig.unbridged;
      }
      const configToHash = {
        deviceId: device.id,
        customCategory: deviceConfig?.category,
        unbridged: deviceConfig?.unbridged ?? false,
        schemaOverrides: deviceConfig?.schema ? JSON.stringify(deviceConfig.schema) : undefined,
        allowUnsafeJavaScriptOverrides: deviceConfig?.schema?.some(item => item.onGet || item.onSet)
          ? this.options.allowUnsafeJavaScriptOverrides === true : undefined,
        airConditioner: deviceConfig?.airConditioner ? JSON.stringify(deviceConfig.airConditioner) : undefined,
        irAirConditioner: deviceConfig?.irAirConditioner ? JSON.stringify(deviceConfig.irAirConditioner) : undefined,
        alarm: deviceConfig?.alarm ? JSON.stringify(deviceConfig.alarm) : undefined,
        windowCovering: deviceConfig?.windowCovering ? JSON.stringify(deviceConfig.windowCovering) : undefined,
        fan: deviceConfig?.fan ? JSON.stringify(deviceConfig.fan) : undefined,
        globalAdaptiveLighting: !!this.options.enableAdaptiveLighting,
        adaptiveLighting: deviceConfig?.adaptiveLighting ? JSON.stringify(deviceConfig.adaptiveLighting) : undefined,
        globalPreserveHomeKitNames: this.options.preserveHomeKitNames !== false,
        globalSyncHomebridgeNamesToHomeKit: this.options.syncHomebridgeNamesToHomeKit !== false,
        preserveHomeKitNames: typeof deviceConfig?.preserveHomeKitNames === 'boolean' ? deviceConfig.preserveHomeKitNames : undefined,
        switchNames: deviceConfig?.switchNames ? JSON.stringify(deviceConfig.switchNames) : undefined,
      };
      const { changed: configChanged } = this.configHash.hasConfigChanged(device.id, configToHash);
      device.configChanged = configChanged;
      if (configChanged) {
        this.log.info(`[Tuya QR] Device config changed for "${device.name}" (${device.id}), will rebuild services`);
      }
    }

    await this.deviceManager.updateInfraredRemotes(devices);
    this.log.info(`[Tuya QR] Got ${devices.length} device(s) and scene(s).`);

    await this.saveCompleteInventory();
    if (this.stopped) return;

    const manager = this.deviceManager;
    const Events = TuyaHADeviceManager.Events;
    manager.on(Events.DEVICE_ADD, (device) => this.addAccessory(device));
    manager.on(Events.DEVICE_INFO_UPDATE, this.updateAccessoryInfo.bind(this));
    manager.on(Events.DEVICE_STATUS_UPDATE, this.updateAccessoryStatus.bind(this));
    manager.on(Events.DEVICE_DELETE, this.removeAccessory.bind(this));

    // All homes, device lists and scene lists are known before we touch HAP.
    // The MQTT client owns its own reconnect loop after startup.
    this.log.info("[Tuya QR] Starting MQTT connection.");
    await manager.startMQ(manager.ownerIDs);
    this.catalogReady = true;
    if (!this.stopped) this.restoreAccessories();
  }

  restoreAccessories() {
    const manager = this.deviceManager;
    const pending = manager.missingSchemas;
    const bound = new Set(this.accessoryHandlers.map(handler => handler.accessory.context.deviceID));
    for (const device of manager.devices) {
      if (pending.has(device.id) || bound.has(device.id)) continue;
      // Do not migrate a cached HomeKit identity on an incomplete snapshot.
      if (pending.size) {
        const uuid = this.getHomeKitUUID(device);
        const cached = this.findCachedAccessoryForDevice(device, uuid);
        if (cached && cached.UUID !== uuid) continue;
      }
      this.addAccessory(device);
      bound.add(device.id);
    }

    if (pending.size) throw new Error(`Waiting for ${pending.size} device specification(s).`);
    // Only a complete inventory can prove that a cached accessory is gone.
    for (const cachedAccessory of [...this.cachedAccessories]) {
      this.log.warn("Removing unused accessory from cache:", cachedAccessory.displayName);
      this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [cachedAccessory]);
      this.cachedAccessories.splice(this.cachedAccessories.indexOf(cachedAccessory), 1);
    }
  }

  async initQrCloudProject() {
    const userCode = String(this.options.userCode || "").trim();
    const debugLevels = Array.isArray(this.options.debugLevel) ? this.options.debugLevel : [];
    const debugEnabled = this.options.debug === true;
    const apiDebugMode = !!(debugEnabled && (debugLevels.length === 0 || debugLevels.includes("api")));
    const mqttDebugMode = !!(debugEnabled && (debugLevels.length === 0 || debugLevels.includes("mqtt")));

    const authData = await this.readAuthData(userCode);
    if (!authData) {
      throw new Error('No saved QR authentication found. Scan a new QR code and save it in the plugin settings.');
    }

    const api = new TuyaHACloudAPI(userCode, authData.terminalId, authData.endpoint, authData.tokenInfo, this.log, apiDebugMode, async (tokenInfo) => {
      await this.writeAuthData(userCode, {
        ...authData,
        endpoint: api.endpoint,
        tokenInfo,
        savedAt: Date.now(),
        refreshedAt: Date.now(),
      });
    });
    const deviceManager = new TuyaHADeviceManager(api, mqttDebugMode);

    this.log.info("[Tuya QR] Fetching home list.");
    const res = await deviceManager.getHomeList();
    if (res?.success !== true || !Array.isArray(res.result)) {
      throw new Error(`Tuya home list unavailable (code=${tuyaResponseCode(res) ?? 'unknown'}).`);
    }

    const homeIDList = [];
    for (const { home_id, name } of res.result) {
      const homeID = String(home_id);
      this.log.info(`[Tuya QR] Got home_id=${homeID}, name=${name}`);
      if (this.options.homeWhitelist && Array.isArray(this.options.homeWhitelist) && this.options.homeWhitelist.length > 0) {
        const whitelist = this.options.homeWhitelist.map(item => String(item));
        if (whitelist.includes(homeID)) {
          this.log.info(`[Tuya QR] Found home_id=${homeID} in whitelist; including devices from this home.`);
          homeIDList.push(homeID);
        } else {
          this.log.info(`[Tuya QR] Did not find home_id=${homeID} in whitelist; excluding devices from this home.`);
        }
      } else {
        homeIDList.push(homeID);
      }
    }

    if (homeIDList.length === 0) {
      if (this.cachedAccessories.length) throw new Error('No matching Tuya homes. Check the home allowlist and QR account.');
      this.log.warn("[Tuya QR] Home list is empty.");
    }

    this.log.info("[Tuya QR] Fetching device list.");
    deviceManager.ownerIDs = homeIDList.map(homeID => homeID.toString());
    const devices = await deviceManager.updateDevices(homeIDList);

    this.log.info("[Tuya QR] Fetching scene list.");
    for (const homeID of homeIDList) {
      const scenes = await deviceManager.getSceneList(homeID);
      for (const scene of scenes) {
        this.log.info(`[Tuya QR] Got scene_id=${scene.id}, name=${scene.name}`);
      }
      devices.push(...scenes);
    }

    await this.writeAuthData(userCode, {
      ...authData,
      endpoint: api.endpoint,
      tokenInfo: api.exportTokenInfo(),
      savedAt: Date.now(),
    });

    this.deviceManager = deviceManager;
    return devices;
  }

  getDeviceCodes(device) {
    const codes = [];
    for (const source of [device?.schema, device?.status]) {
      if (!Array.isArray(source)) {
        continue;
      }
      for (const item of source) {
        const code = String(item?.code || '').trim().toLowerCase();
        if (code) {
          codes.push(code);
        }
      }
    }
    return Array.from(new Set(codes));
  }

  getDeviceText(device) {
    return [
      device?.name,
      device?.category,
      device?.product_name,
      device?.productName,
      device?.product_id,
      device?.productId,
      device?.model,
    ].filter(Boolean).join(' ').toLowerCase();
  }

  isPetFeederLikeDevice(device) {
    const category = String(device?.category || '').toLowerCase();
    const codes = this.getDeviceCodes(device);
    const text = this.getDeviceText(device);
    return category === 'cwwsq'
      || ['quick_feed', 'manual_feed', 'slow_feed', 'meal_plan', 'feed_state'].some(code => codes.includes(code))
      || ['pet feeder', 'feeder', 'cat feeder', 'dog feeder', 'food dispenser'].some(term => text.includes(term));
  }

  isWindowCoveringLikeDevice(device) {
    const category = String(device?.category || '').toLowerCase();
    const codes = this.getDeviceCodes(device);
    const text = this.getDeviceText(device);
    const hasKnownCategory = ['cl', 'clkg', 'mg', 'mgmt'].includes(category);
    const hasNameHint = ['blind', 'blinds', 'curtain', 'shade', 'shutter', 'window covering', 'roller', 'jaluzea', 'draperie', 'perdea'].some(term => text.includes(term));
    const hasWindowControl = ['control', 'control_2', 'mach_operate'].some(code => codes.includes(code));
    const hasWindowPercent = ['percent_state', 'percent_control', 'percent_control_2', 'position'].some(code => codes.includes(code));
    return hasKnownCategory || hasNameHint || (hasWindowControl && hasWindowPercent);
  }

  isAirConditionerLikeDevice(device) {
    const category = String(device?.category || '').toLowerCase();
    const codes = this.getDeviceCodes(device);
    const text = this.getDeviceText(device);
    const hasCategoryOrName = ['kt', 'ktkzq', 'infrared_ac', 'air_conditioner', 'airconditioner'].includes(category)
      || ['air conditioner', 'airconditioner', 'aircon', 'a/c', 'ac ', ' ac', 'clima', 'climă', 'aer conditionat', 'aer condiționat', 'hvac'].some(term => text.includes(term));
    const hasAcTemperatureTarget = ['temp_set', 'temp_set_f', 'temp_set_c', 'target_temperature', 'temp_current_f'].some(code => codes.includes(code));
    return hasCategoryOrName || hasAcTemperatureTarget;
  }

  isSwitchLikeDevice(device) {
    const category = String(device?.category || '').toLowerCase();
    const codes = this.getDeviceCodes(device);
    return ['dlq', 'kg', 'tdq', 'qjdcz', 'szjqr', 'cz', 'pc', 'wkcz'].includes(category)
      || codes.some(code => /^switch(_\d+|_usb\d+)?$/i.test(code));
  }

  warnOverrideIsolationOnce(id, message) {
    if (!this.overrideIsolationWarnings) {
      this.overrideIsolationWarnings = new Set();
    }
    const key = `${id}:${message}`;
    if (this.overrideIsolationWarnings.has(key)) {
      return;
    }
    this.overrideIsolationWarnings.add(key);
    this.log.warn(message);
  }

  isolateDeviceConfigForDevice(device, config) {
    if (!config) {
      return undefined;
    }
    const scoped = JSON.parse(JSON.stringify(config));
    const id = String(scoped.id || device?.id || '').trim();

    // "global" is only for harmless global/name/schema style options. Never let a
    // global override force every device into Pet Feeder, Blind, AC, or Switch naming.
    if (id === 'global') {
      delete scoped.category;
      delete scoped.petFeeder;
      delete scoped.windowCovering;
      delete scoped.fan;
      delete scoped.airConditioner;
      delete scoped.irAirConditioner;
      delete scoped.switchNames;
      return scoped;
    }

    const category = String(scoped.category || '').toLowerCase();
    const petLike = this.isPetFeederLikeDevice(device);
    const coverLike = this.isWindowCoveringLikeDevice(device);
    const acLike = this.isAirConditionerLikeDevice(device);
    const switchLike = this.isSwitchLikeDevice(device);

    if ((scoped.petFeeder || category === 'cwwsq') && !petLike) {
      this.warnOverrideIsolationOnce(id, `[Tuya QR] Ignoring Pet Feeder override for ${device?.name || id}; the detected Tuya device is not a pet feeder and does not expose pet-feeder DPs.`);
      delete scoped.petFeeder;
      if (category === 'cwwsq') {
        delete scoped.category;
      }
    }

    if (scoped.windowCovering && !coverLike) {
      this.warnOverrideIsolationOnce(id, `[Tuya QR] Ignoring blind/window-covering override for ${device?.name || id}; the detected Tuya device is not a blind/curtain/shade.`);
      delete scoped.windowCovering;
      if (['cl', 'clkg'].includes(category)) {
        delete scoped.category;
      }
    }

    if (scoped.airConditioner && !acLike) {
      this.warnOverrideIsolationOnce(id, `[Tuya QR] Ignoring air-conditioner override for ${device?.name || id}; the detected Tuya device is not an air conditioner.`);
      delete scoped.airConditioner;
      if (['kt', 'ktkzq'].includes(category)) {
        delete scoped.category;
      }
    }

    if (scoped.irAirConditioner && String(device?.category || '').toLowerCase() !== 'infrared_ac') {
      this.warnOverrideIsolationOnce(id, `[Tuya QR] Ignoring IR AC options for ${device?.name || id}; not an infrared_ac remote.`);
      delete scoped.irAirConditioner;
    }

    if (scoped.switchNames && !switchLike) {
      this.warnOverrideIsolationOnce(id, `[Tuya QR] Ignoring switch channel-name override for ${device?.name || id}; the detected Tuya device is not a switch/outlet with Tuya switch DPs.`);
      delete scoped.switchNames;
    }

    // Do not let a category override switch an unrelated device into a special
    // handler. This protects against UI/old-config mistakes such as blinds showing
    // as Pet Feeder or pet feeders showing in blind settings.
    if (category === 'cwwsq' && !petLike) {
      delete scoped.category;
    }
    if (['cl', 'clkg'].includes(category) && !coverLike) {
      delete scoped.category;
    }
    if (['kt', 'ktkzq'].includes(category) && !acLike) {
      delete scoped.category;
    }

    return scoped;
  }

  getDeviceConfig(device) {
    if (!this.options.deviceOverrides) {
      return undefined;
    }
    const matches = this.options.deviceOverrides.filter(config => {
      const idMatch = config.id === device.id || config.id === device.uuid || config.id === device.product_id || config.id === "global";
      return idMatch;
    });
    const config = matches.find(config => config.id === device.id || config.id === device.uuid) ||
      matches.find(config => config.id === device.product_id) ||
      matches.find(config => config.id === "global");
    return this.isolateDeviceConfigForDevice(device, config);
  }

  getDeviceSchemaConfig(device, code) {
    const deviceConfig = this.getDeviceConfig(device);
    if (!deviceConfig || !deviceConfig.schema) {
      return undefined;
    }
    deviceConfig.schema.forEach(item => {
      if (item.oldCode) {
        item.newCode = item.code;
        item.code = item.oldCode;
        item.oldCode = undefined;
      }
    });
    const schemaConfig = deviceConfig.schema.find(item => {
      if (!code) {
        return false;
      }
      const target = code.toString().toLowerCase();
      const legacyCode = item.code?.toString().toLowerCase();
      const migratedCode = item.newCode?.toString().toLowerCase();
      return legacyCode === target || migratedCode === target;
    });
    return schemaConfig;
  }

  getHomeKitUUID(device) {
    const token = String(this.options.homeKitNameReimportToken || '').trim();
    if (!token) {
      return this.api.hap.uuid.generate(device.id);
    }
    // When the explicit re-import token is in use, also include the effective
    // HomeKit naming inputs. This avoids the stale-name case where Apple Home
    // keeps an old accessory identity even after switchNames were corrected.
    const deviceConfig = this.getDeviceConfig(device) || {};
    const namingSeed = JSON.stringify({
      deviceName: device?.name || '',
      switchNames: deviceConfig.switchNames || {},
      category: deviceConfig.category || '',
    });
    return this.api.hap.uuid.generate(`${device.id}:homekit-name-reimport:${token}:${namingSeed}`);
  }

  getLegacyHomeKitUUID(device) {
    return this.api.hap.uuid.generate(device.id);
  }

  findCachedAccessoryForDevice(device, preferredUUID) {
    return this.cachedAccessories.find(accessory => accessory.UUID === preferredUUID)
      || this.cachedAccessories.find(accessory => accessory.context?.deviceID === device.id)
      || this.cachedAccessories.find(accessory => accessory.UUID === this.getLegacyHomeKitUUID(device));
  }

  isGeneratedServiceName(name, device, service) {
    const raw = String(name || '').trim();
    if (!raw) {
      return true;
    }
    const normalized = raw.toLowerCase().replace(/[_-]+/g, ' ').replace(/[^a-z0-9'\s]/g, ' ').replace(/\s+/g, ' ').trim();
    const deviceName = String(device?.name || '').toLowerCase().replace(/[_-]+/g, ' ').replace(/[^a-z0-9'\s]/g, ' ').replace(/\s+/g, ' ').trim();
    const subtype = String(service?.subtype || '').toLowerCase().replace(/[_-]+/g, ' ').replace(/[^a-z0-9'\s]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!normalized) {
      return true;
    }
    if (/^(accessory information|battery|service)$/.test(normalized)) {
      return true;
    }
    if (/^(switch|outlet|plug|relay|channel|device)?\s*\d+$/.test(normalized)) {
      return true;
    }
    if (subtype && normalized === subtype) {
      return true;
    }
    const suffixMatch = String(service?.subtype || '').match(/(?:switch|control|scene|relay|outlet|plug|usb)[_\s-]*(\d+|usb\d+)$/i);
    const suffix = suffixMatch ? String(suffixMatch[1]).toLowerCase() : '';
    if (suffix && (normalized === suffix || normalized === `switch ${suffix}` || normalized === `outlet ${suffix}` || normalized === `plug ${suffix}`)) {
      return true;
    }
    if (deviceName && suffix && normalized === `${deviceName} ${suffix}`) {
      return true;
    }
    return false;
  }

  extractCachedServiceNames(device, cachedAccessory) {
    const names = {};
    if (!cachedAccessory || !Array.isArray(cachedAccessory.services)) {
      return names;
    }
    const skipUUIDs = new Set([this.Service.AccessoryInformation.UUID, this.Service.Battery.UUID]);
    for (const service of cachedAccessory.services) {
      if (!service || skipUUIDs.has(service.UUID)) {
        continue;
      }
      const subtypeKey = String(service.subtype || service.displayName || service.UUID);
      const candidates = [];
      if (typeof service.displayName === 'string') {
        candidates.push(service.displayName);
      }
      for (const characteristicType of [this.Characteristic.ConfiguredName, this.Characteristic.Name]) {
        try {
          if (service.testCharacteristic(characteristicType)) {
            const value = service.getCharacteristic(characteristicType).value;
            if (typeof value === 'string') {
              candidates.push(value);
            }
          }
        } catch {
          // Ignore malformed cached characteristics.
        }
      }
      const selected = candidates
        .map(value => sanitizeName(String(value || '').trim()) ?? String(value || '').trim())
        .find(value => value && !this.isGeneratedServiceName(value, device, service));
      if (selected) {
        names[subtypeKey] = selected;
      }
    }
    return names;
  }

  addAccessory(device) {
    const deviceConfig = this.getDeviceConfig(device);
    if (deviceConfig?.category) {
      if (device.category !== deviceConfig.category && !device.original_category) {
        device.original_category = device.category;
      }
      this.log.warn("Override %o category from %o to %o", device.name, device.category, deviceConfig.category);
      device.category = deviceConfig.category;
    }
    if (deviceConfig?.unbridged) {
      this.log.warn("Unbridge %o category %o", device.name, device.category);
      device.unbridged = deviceConfig.unbridged;
    }
    if (device.category === "hidden") {
      this.log.info("Hide Accessory:", device.name);
      return;
    }
    const uuid = this.getHomeKitUUID(device);
    const existingAccessory = this.cachedAccessories.find(accessory => accessory.UUID === uuid);
    const legacyAccessory = existingAccessory ? undefined : this.findCachedAccessoryForDevice(device, uuid);
    const migratedServiceNames = legacyAccessory ? this.extractCachedServiceNames(device, legacyAccessory) : {};
    if (Object.keys(migratedServiceNames).length > 0) {
      this.log.info(`[Tuya QR] Found ${Object.keys(migratedServiceNames).length} cached Homebridge service name(s) for ${device.name}; will use them for HomeKit re-import.`);
    }
    if (existingAccessory && !device.unbridged) {
      this.log.info("Restoring existing accessory from cache:", existingAccessory.displayName);
      if (!existingAccessory.context || !existingAccessory.context.deviceID) {
        this.log.info("Update accessory context:", existingAccessory.displayName);
        existingAccessory.context.deviceID = device.id;
        this.api.updatePlatformAccessories([existingAccessory]);
      }
      try {
        this.accessoryHandlers.push(AccessoryFactory.createAccessory(this, existingAccessory, device));
      } catch (error) {
        this.guardCachedAccessory(existingAccessory);
        throw error;
      }
      const index = this.cachedAccessories.indexOf(existingAccessory);
      if (index >= 0) {
        this.cachedAccessories.splice(index, 1);
      }
    } else {
      this.log.info("Adding new accessory:", device.name);
      const safeName = sanitizeName(device.name) ?? (device.id || "Tuya Device");
      const accessory = new this.api.platformAccessory(safeName, uuid);
      accessory.context.deviceID = device.id;
      if (Object.keys(migratedServiceNames).length > 0) {
        accessory.context.homebridgeServiceNames = { ...migratedServiceNames };
        accessory.context.homeKitServiceNames = { ...migratedServiceNames };
      }
      const handler = AccessoryFactory.createAccessory(this, accessory, device);
      this.accessoryHandlers.push(handler);
      if (device.unbridged) {
        this.api.publishExternalAccessories(PLUGIN_NAME, [accessory]);
      } else {
        this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
      }
      AccessoryFactory.configAccessory(this, accessory);
      if (legacyAccessory && legacyAccessory.UUID !== accessory.UUID && !device.unbridged) {
        this.log.warn(`[Tuya QR] Removing old cached HomeKit identity for ${device.name} after name re-import.`);
        try {
          this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [legacyAccessory]);
        } catch (error) {
          this.log.debug(`Failed to unregister old HomeKit identity for ${device.name}:`, error);
        }
        const legacyIndex = this.cachedAccessories.indexOf(legacyAccessory);
        if (legacyIndex >= 0) {
          this.cachedAccessories.splice(legacyIndex, 1);
        }
      }
    }
  }

  async updateAccessoryInfo(device, info) {
    try {
      const handler = this.getAccessoryHandler(device?.id);
      if (!handler) {
        return;
      }
      // Device manager emits asynchronously and does not await listeners.
      // Await the handler here so both synchronous exceptions and rejected
      // promises are caught rather than crashing the bridge.
      await handler.onDeviceInfoUpdate(info);
    } catch (error) {
      this.log.error(`[Tuya QR] Device info update failed for ${describeDevice(device)}: ${formatPlatformError(error)}`);
    }
  }

  async updateAccessoryStatus(device, status) {
    try {
      const handler = this.getAccessoryHandler(device?.id);
      if (!handler) {
        return;
      }
      await handler.onDeviceStatusUpdate(status);
    } catch (error) {
      this.log.error(`[Tuya QR] Device status update failed for ${describeDevice(device)}: ${formatPlatformError(error)}`);
    }
  }

  removeAccessory(deviceID) {
    const handler = this.getAccessoryHandler(deviceID);
    if (!handler) {
      return;
    }
    const index = this.accessoryHandlers.indexOf(handler);
    if (index >= 0) {
      this.accessoryHandlers.splice(index, 1);
    }
    this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [handler.accessory]);
    this.log.info("Removing existing accessory from cache:", handler.accessory.displayName);
  }

  getAccessoryHandler(deviceID) {
    return this.accessoryHandlers.find(handler => handler.device?.id === deviceID);
  }
}

exports.TuyaPlatform = TuyaPlatform;
