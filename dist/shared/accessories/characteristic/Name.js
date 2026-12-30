"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.configureName = configureName;
const util_1 = require("../../util/util");

function toSafeName(name, fallback = 'Tuya Service') {
    const raw = String(name ?? '');
    const asciiFallback = raw
        .replace(/[^A-Za-z0-9 '\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return (0, util_1.sanitizeName)(raw) ?? (asciiFallback || fallback);
}

function getPreserveHomeKitNames(accessory) {
    const globalSetting = accessory?.platform?.options?.preserveHomeKitNames !== false;
    const device = accessory?.device;
    const deviceConfig = device && typeof accessory?.platform?.getDeviceConfig === 'function'
        ? accessory.platform.getDeviceConfig(device)
        : undefined;
    if (typeof deviceConfig?.preserveHomeKitNames === 'boolean') {
        return deviceConfig.preserveHomeKitNames;
    }
    return globalSetting;
}
function getSyncHomebridgeNamesToHomeKit(accessory) {
    return accessory?.platform?.options?.syncHomebridgeNamesToHomeKit !== false;
}
function normalizeNameForCompare(name) {
    return String(name ?? '')
        .toLowerCase()
        .replace(/[_\-]+/g, ' ')
        .replace(/[^\p{L}\p{N}'\s]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}
function getSubtypeSuffix(subtype) {
    const raw = String(subtype ?? '').trim();
    if (!raw) {
        return '';
    }
    const match = raw.match(/(?:switch|control|scene|relay|outlet|plug|usb)[_\s-]*(\d+|usb\d+)$/i);
    return match ? String(match[1]).toLowerCase() : '';
}
function looksLikePluginGeneratedName(candidate, generatedName, accessory, service) {
    const safeCandidate = toSafeName(candidate, '');
    if (!safeCandidate) {
        return true;
    }
    const normalized = normalizeNameForCompare(safeCandidate);
    const generated = normalizeNameForCompare(generatedName);
    const deviceName = normalizeNameForCompare(accessory?.device?.name || accessory?.accessory?.displayName || '');
    const subtype = normalizeNameForCompare(service?.subtype || '');
    const suffix = getSubtypeSuffix(service?.subtype);
    const generatedWithoutDevice = deviceName
        && generated
        && normalized === normalizeNameForCompare(String(generatedName).replace(new RegExp(`^${escapeRegExp(deviceName)}\\s+`, 'i'), ''));
    if (!normalized) {
        return true;
    }
    // Legacy/default placeholders are not real user-facing names. Older builds
    // could accidentally persist "Tuya Service" when probing an empty cached
    // name because toSafeName(..., undefined) activated the default parameter.
    // Treat those placeholders as generated so the real Tuya device/service name
    // repairs them on the next startup.
    if (/^(tuya service|security system)$/.test(normalized)) {
        return true;
    }
    // Raw Tuya DP names and old internal service names must never be preserved as
    // Apple Home names. They are implementation details, not user-facing names.
    if (/^(control|control 2|control 3|mach operate|percent state|percent control|percent control 2|position|open|close|stop)$/.test(normalized)) {
        return true;
    }
    if (/^(switch|outlet|plug|relay|channel|device|control)\s*\d+$/.test(normalized)) {
        return true;
    }
    if (generated && normalized === generated) {
        return true;
    }
    if (subtype && normalized === subtype) {
        return true;
    }
    if (suffix && normalized === suffix) {
        return true;
    }
    if (suffix && normalized === `switch ${suffix}`) {
        return true;
    }
    if (suffix && normalized === `outlet ${suffix}`) {
        return true;
    }
    if (suffix && normalized === `plug ${suffix}`) {
        return true;
    }
    if (suffix && deviceName && normalized === `${deviceName} ${suffix}`) {
        return true;
    }
    if (generatedWithoutDevice) {
        return true;
    }
    return false;
}
function escapeRegExp(value) {
    return String(value ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
function getServiceDisplayName(service) {
    const value = service?.displayName;
    return typeof value === 'string' ? value.trim() : '';
}

/**
 * Configure a HomeKit service name without overwriting user-renamed services.
 *
 * Homebridge and Apple Home can persist service names in different places:
 * Service.displayName, Service.Name, or Service.ConfiguredName. Multi-gang
 * switches/outlets are especially sensitive because Homebridge can show edited
 * names while Apple Home still sees old generated channel names like 1/2/3.
 *
 * Priority:
 *   1. Explicit override supplied by the plugin configuration.
 *   2. Existing non-generated ConfiguredName / Name / displayName.
 *   3. Existing displayName even when ConfiguredName only contains 1/2/3.
 *   4. Plugin-generated default name.
 */
function configureName(accessory, service, name, options = {}) {
    const explicitOverride = typeof options.overrideName === 'string' && options.overrideName.trim()
        ? options.overrideName.trim()
        : undefined;
    const generatedName = toSafeName(name);
    const forcedName = explicitOverride ? toSafeName(explicitOverride, generatedName) : undefined;
    const preserveExisting = options.preserveExisting ?? getPreserveHomeKitNames(accessory);
    const subtypeKey = String(service?.subtype || service?.displayName || generatedName);

    const hadConfiguredName = service.testCharacteristic(accessory.Characteristic.ConfiguredName);
    if (!hadConfiguredName) {
        service.addOptionalCharacteristic(accessory.Characteristic.ConfiguredName);
    }

    const getCurrentValue = (characteristicType) => {
        try {
            if (service.testCharacteristic(characteristicType)) {
                const value = service.getCharacteristic(characteristicType).value;
                return typeof value === 'string' ? value.trim() : '';
            }
        }
        catch (_error) {
            // Ignore malformed cached values and fall back below.
        }
        return '';
    };
    const currentConfiguredName = getCurrentValue(accessory.Characteristic.ConfiguredName);
    const currentName = getCurrentValue(accessory.Characteristic.Name);
    const displayName = getServiceDisplayName(service);
    const contextNames = accessory.accessory.context.homeKitServiceNames && typeof accessory.accessory.context.homeKitServiceNames === 'object'
        ? accessory.accessory.context.homeKitServiceNames
        : {};
    const homebridgeContextNames = accessory.accessory.context.homebridgeServiceNames && typeof accessory.accessory.context.homebridgeServiceNames === 'object'
        ? accessory.accessory.context.homebridgeServiceNames
        : {};
    accessory.accessory.context.homeKitServiceNames = contextNames;
    accessory.accessory.context.homebridgeServiceNames = homebridgeContextNames;

    // Track explicit switch labels separately. Once an override is removed,
    // its last value is no longer evidence of a user rename in Apple Home.
    const context = accessory.accessory.context;
    const switchChannel = /^switch(?:_|$)/.test(service.subtype || '');
    const priorOverride = switchChannel && context.tuyaSwitchOverrides?.[subtypeKey];
    if (switchChannel && forcedName !== priorOverride) {
        if (forcedName) {
            context.tuyaSwitchOverrides ??= {};
            context.tuyaSwitchOverrides[subtypeKey] = forcedName;
        } else if (priorOverride) {
            delete context.tuyaSwitchOverrides[subtypeKey];
            if (contextNames[subtypeKey] === priorOverride) delete contextNames[subtypeKey];
            if (homebridgeContextNames[subtypeKey] === priorOverride) delete homebridgeContextNames[subtypeKey];
        }
        accessory.namesChanged = true;
    }

    let targetName;
    if (forcedName) {
        targetName = forcedName;
    }
    else if (preserveExisting) {
        // Prefer the Homebridge cached service display name. The Accessories page
        // can show a user-edited displayName while the HAP Name/ConfiguredName
        // characteristics still contain stale generated values such as 1/2/3.
        const orderedCandidates = getSyncHomebridgeNamesToHomeKit(accessory)
            ? [displayName, homebridgeContextNames[subtypeKey], contextNames[subtypeKey], currentConfiguredName, currentName]
            : [contextNames[subtypeKey], currentConfiguredName, currentName, displayName];
        for (const candidate of orderedCandidates) {
            const safe = toSafeName(candidate, '');
            if (safe && safe !== priorOverride && !looksLikePluginGeneratedName(safe, generatedName, accessory, service)) {
                targetName = safe;
                break;
            }
        }
        targetName = targetName || generatedName;
    }
    else {
        targetName = generatedName;
    }

    if (targetName && !looksLikePluginGeneratedName(targetName, generatedName, accessory, service)) {
        contextNames[subtypeKey] = targetName;
        homebridgeContextNames[subtypeKey] = targetName;
    }
    // Remember generated suffixes (including numbered USB channels) so a
    // future Tuya rename can update them without rebuilding the services.
    const deviceName = (0, util_1.sanitizeName)(accessory.device?.name);
    const key = service.UUID + ':' + (service.subtype || '');
    if (!forcedName && targetName === generatedName && deviceName && generatedName.startsWith(deviceName + ' ')) {
        context.tuyaNameSuffixes ??= {};
        const suffix = generatedName.slice(deviceName.length);
        if (context.tuyaNameSuffixes[key] !== suffix) accessory.namesChanged = true;
        context.tuyaNameSuffixes[key] = suffix;
    } else if (context.tuyaNameSuffixes?.[key] !== undefined) {
        delete context.tuyaNameSuffixes[key];
        accessory.namesChanged = true;
    }
    if (targetName !== displayName || targetName !== currentName || targetName !== currentConfiguredName) {
        accessory.namesChanged = true;
    }
    // Keep Homebridge's in-memory displayName aligned too. updateCharacteristic()
    // alone does not reliably change the card/service name shown by every UI.
    if (targetName && service.displayName !== targetName) {
        service.displayName = targetName;
    }
    service.updateCharacteristic(accessory.Characteristic.ConfiguredName, targetName);
    service.updateCharacteristic(accessory.Characteristic.Name, targetName);
}//# sourceMappingURL=Name.js.map
