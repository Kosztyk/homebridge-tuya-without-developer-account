"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const util_1 = require("../util/util");
const BaseAccessory_1 = __importDefault(require("./BaseAccessory"));
const Name_1 = require("./characteristic/Name");
const SCHEMA_CODE = [
    {
        NAME: 'control',
        CURRENT_POSITION: ['percent_state'],
        TARGET_POSITION_CONTROL: ['control', 'mach_operate'],
        TARGET_POSITION_PERCENT: ['percent_control', 'position'],
    },
    {
        NAME: 'control_2',
        CURRENT_POSITION: ['percent_state'],
        TARGET_POSITION_CONTROL: ['control_2', 'mach_operate'],
        TARGET_POSITION_PERCENT: ['percent_control_2', 'position'],
    },
];
class WindowCoveringAccessory extends BaseAccessory_1.default {
    requiredSchema() {
        return [SCHEMA_CODE[0].TARGET_POSITION_CONTROL]; //, SCHEMA_CODE[1].TARGET_POSITION_CONTROL];
    }
    configureServices() {
        let amount = 1;
        const schema = this.getSchema('control_2');
        if (schema) {
            amount = 2;
        }
        this.log.warn('Curtain amount:', amount);
        for (let i = 0; i < amount; i++) {
            this.configureCurrentPosition(i);
            this.configurePositionState(i);
            if (this.getSchema(...SCHEMA_CODE[i].TARGET_POSITION_PERCENT)) {
                this.configureTargetPositionPercent(i);
            }
            else {
                this.configureTargetPositionControl(i);
            }
            this.removeLegacyStopSwitch(i);
        }
        this.scheduleStartupMovementReconcile(amount);
    }
    getWindowCoveringOptions(i = 0) {
        const channelName = SCHEMA_CODE[i]?.NAME || 'control';
        const deviceConfig = this.device && typeof this.platform.getDeviceConfig === 'function'
            ? this.platform.getDeviceConfig(this.device)
            : undefined;
        const windowCovering = deviceConfig?.windowCovering;
        const channelConfig = windowCovering && typeof windowCovering === 'object' && windowCovering.channels && typeof windowCovering.channels === 'object'
            ? windowCovering.channels[channelName]
            : undefined;
        const firstBoolean = (...values) => {
            for (const value of values) {
                if (typeof value === 'boolean') {
                    return value;
                }
            }
            return false;
        };
        const firstBooleanDefault = (defaultValue, ...values) => {
            for (const value of values) {
                if (typeof value === 'boolean') {
                    return value;
                }
            }
            return defaultValue;
        };
        const firstNumber = (...values) => {
            for (const value of values) {
                const number = Number(value);
                if (Number.isFinite(number)) {
                    return number;
                }
            }
            return 35;
        };
        const firstOptionalNumber = (...values) => {
            for (const value of values) {
                if (value === undefined || value === null || value === '') {
                    continue;
                }
                const number = Number(value);
                if (Number.isFinite(number)) {
                    return number;
                }
            }
            return undefined;
        };
        return {
            invertPosition: firstBoolean(channelConfig?.invertPosition, windowCovering?.invertPosition, deviceConfig?.invertPosition),
            reverseControl: firstBoolean(channelConfig?.reverseControl, windowCovering?.reverseControl, deviceConfig?.reverseControl, deviceConfig?.reverse),
            settleSeconds: (0, util_1.limit)(firstNumber(channelConfig?.settleSeconds, windowCovering?.settleSeconds, deviceConfig?.settleSeconds), 5, 180),
            trustExternalControlState: firstBooleanDefault(true, channelConfig?.trustExternalControlState, windowCovering?.trustExternalControlState, deviceConfig?.trustExternalControlState),
            externalControlStateMode: channelConfig?.externalControlStateMode || windowCovering?.externalControlStateMode || deviceConfig?.externalControlStateMode || 'normal',
            tapToStop: firstBooleanDefault(true, channelConfig?.tapToStop, windowCovering?.tapToStop, deviceConfig?.tapToStop),
            doubleClickToClose: firstBooleanDefault(true, channelConfig?.doubleClickToClose, windowCovering?.doubleClickToClose, deviceConfig?.doubleClickToClose),
            travelSeconds: (0, util_1.limit)(firstNumber(channelConfig?.travelSeconds, windowCovering?.travelSeconds, deviceConfig?.travelSeconds, channelConfig?.settleSeconds, windowCovering?.settleSeconds, deviceConfig?.settleSeconds), 5, 180),
            estimatePositionOnStop: firstBooleanDefault(true, channelConfig?.estimatePositionOnStop, windowCovering?.estimatePositionOnStop, deviceConfig?.estimatePositionOnStop),
            openPositionThreshold: (0, util_1.limit)(firstOptionalNumber(channelConfig?.openPositionThreshold, windowCovering?.openPositionThreshold, deviceConfig?.openPositionThreshold) ?? 100, 50, 100),
            closedPositionThreshold: (0, util_1.limit)(firstOptionalNumber(channelConfig?.closedPositionThreshold, windowCovering?.closedPositionThreshold, deviceConfig?.closedPositionThreshold) ?? 0, 0, 50),
        };
    }
    toLimitedPosition(value, fallback = 50) {
        const number = Number(value);
        if (!Number.isFinite(number)) {
            return fallback;
        }
        return (0, util_1.limit)(number, 0, 100);
    }
    normalizeHomeKitEndpointPosition(value, i = 0) {
        const position = this.toLimitedPosition(value);
        const options = this.getWindowCoveringOptions(i);
        const openThreshold = this.toLimitedPosition(options.openPositionThreshold, 100);
        const closedThreshold = this.toLimitedPosition(options.closedPositionThreshold, 0);
        if (position >= openThreshold) {
            return 100;
        }
        if (position <= closedThreshold) {
            return 0;
        }
        return position;
    }
    rawPositionToHomeKit(value, i = 0) {
        const position = this.toLimitedPosition(value);
        const converted = this.getWindowCoveringOptions(i).invertPosition ? 100 - position : position;
        return this.normalizeHomeKitEndpointPosition(converted, i);
    }
    homeKitPositionToRaw(value, i = 0) {
        const position = this.toLimitedPosition(value);
        return this.getWindowCoveringOptions(i).invertPosition ? 100 - position : position;
    }
    isControlStopped(value) {
        const lowerValue = String(value ?? '').toLowerCase();
        return lowerValue === 'stop' || lowerValue === 'stopped';
    }
    isControlMoving(value) {
        const lowerValue = String(value ?? '').toLowerCase();
        return lowerValue === 'open' || lowerValue === 'close' || lowerValue === 'zz' || lowerValue === 'fz';
    }
    getServiceForIndex(i) {
        const subtype = SCHEMA_CODE[i].NAME;
        const defaultName = i === 0 ? (this.device?.name || 'Window Covering') : `${this.device?.name || 'Window Covering'} ${i + 1}`;
        const service = this.accessory.getServiceById(this.Service.WindowCovering, subtype) ||
            this.accessory.getService(subtype) ||
            this.accessory.addService(this.Service.WindowCovering, defaultName, subtype);
        // The HomeKit service name must be the user/device name, not the Tuya DP code (control/control_2).
        (0, Name_1.configureName)(this, service, defaultName, { overrideName: defaultName });
        return service;
    }
    getExternalMovementTarget(i) {
        return this.externalMovementTargets?.get(i);
    }
    setExternalMovementTarget(i, targetPosition, options = {}) {
        if (!this.externalMovementTargets) {
            this.externalMovementTargets = new Map();
        }
        if (!this.externalMovementForceFinalStates) {
            this.externalMovementForceFinalStates = new Map();
        }
        if (!this.targetPosition) {
            this.targetPosition = {};
        }
        if (!this.lastMovementDirections) {
            this.lastMovementDirections = new Map();
        }
        const currentPosition = this.getCurrentHomeKitPosition(i);
        const target = this.normalizeHomeKitEndpointPosition(targetPosition, i);
        const direction = this.getDirectionBetween(currentPosition, target);
        if (direction) {
            this.lastMovementDirections.set(i, direction);
        }
        this.externalMovementTargets.set(i, target);
        this.externalMovementForceFinalStates.set(i, !!options.forceFinalState);
        this.targetPosition[i] = target;
        const service = this.getServiceForIndex(i);
        service.updateCharacteristic(this.Characteristic.TargetPosition, target);
        service.updateCharacteristic(this.Characteristic.PositionState, this.getPositionStateValue(i));
    }
    clearExternalMovementTarget(i) {
        this.externalMovementTargets?.delete(i);
        this.externalMovementForceFinalStates?.delete(i);
    }
    shouldForceExternalMovementFinalState(i) {
        return this.externalMovementForceFinalStates?.get(i) === true;
    }
    markHomeKitCommandEchoWindow(i) {
        if (!this.homeKitCommandEchoUntil) {
            this.homeKitCommandEchoUntil = new Map();
        }
        this.homeKitCommandEchoUntil.set(i, Date.now() + 5000);
    }
    isWithinHomeKitCommandEchoWindow(i) {
        return Date.now() < (this.homeKitCommandEchoUntil?.get(i) ?? 0);
    }
    getCurrentHomeKitPosition(i) {
        const currentSchema = this.getSchema(...SCHEMA_CODE[i].CURRENT_POSITION);
        const targetSchema = this.getSchema(...SCHEMA_CODE[i].TARGET_POSITION_PERCENT);
        const targetControlSchema = this.getSchema(...SCHEMA_CODE[i].TARGET_POSITION_CONTROL);
        if (currentSchema) {
            return this.rawPositionToHomeKit(this.getStatus(currentSchema.code)?.value, i);
        }
        if (targetSchema) {
            return this.rawPositionToHomeKit(this.getStatus(targetSchema.code)?.value, i);
        }
        if (targetControlSchema) {
            return this.getControlPosition(this.getStatus(targetControlSchema.code)?.value, i);
        }
        return this.normalizeHomeKitEndpointPosition(this.targetPosition?.[i] ?? 50, i);
    }
    scheduleStartupMovementReconcile(amount = 1) {
        if (this.startupMovementTimer) {
            clearTimeout(this.startupMovementTimer);
        }
        this.startupMovementTimer = setTimeout(() => {
            this.startupMovementTimer = undefined;
            for (let i = 0; i < amount; i++) {
                const controlSchema = this.getSchema(...SCHEMA_CODE[i].TARGET_POSITION_CONTROL);
                const controlStatus = controlSchema ? this.getStatus(controlSchema.code) : undefined;
                if (controlSchema && this.isControlMoving(controlStatus?.value)) {
                    this.setExternalMovementTarget(i, this.getExternalControlPosition(controlStatus?.value, i), { forceFinalState: true });
                    this.scheduleExternalMovementSettle(i, `startup ${controlSchema.code}=${controlStatus?.value}`);
                    continue;
                }
                if (controlSchema && this.isControlStopped(controlStatus?.value)) {
                    this.setLocalStoppedAtCurrentPosition(i);
                    this.updateAllValues();
                    continue;
                }
                if (!this.isCurrentAtTarget(i)) {
                    this.scheduleExternalMovementSettle(i, 'startup position mismatch');
                }
            }
        }, 1500);
    }
    getBaseControlPosition(value, i = 0) {
        const lowerValue = String(value ?? '').toLowerCase();
        if (lowerValue === 'close' || lowerValue === 'fz') {
            return 0;
        }
        if (lowerValue === 'stop' || lowerValue === 'stopped') {
            return this.targetPosition?.[i] ?? 50;
        }
        if (lowerValue === 'open' || lowerValue === 'zz') {
            return 100;
        }
        this.log.warn('Unknown WindowCovering position control value:', value);
        return 50;
    }
    getControlPosition(value, i = 0) {
        const position = this.getBaseControlPosition(value, i);
        if (this.getWindowCoveringOptions(i).reverseControl && position !== 50) {
            return 100 - position;
        }
        return position;
    }
    getExternalControlPosition(value, i = 0) {
        const position = this.getBaseControlPosition(value, i);
        const options = this.getWindowCoveringOptions(i);
        const mode = String(options.externalControlStateMode || 'followReverseControl');
        const shouldReverse = mode === 'reversed' || (mode === 'followReverseControl' && options.reverseControl === true);
        if (shouldReverse && position !== 50) {
            return 100 - position;
        }
        return position;
    }
    getControlCommand(value, i, isOldSchema) {
        const position = this.toLimitedPosition(value);
        const { reverseControl } = this.getWindowCoveringOptions(i);
        if (position === 0) {
            return reverseControl ? (isOldSchema ? 'ZZ' : 'open') : (isOldSchema ? 'FZ' : 'close');
        }
        else if (position === 100) {
            return reverseControl ? (isOldSchema ? 'FZ' : 'close') : (isOldSchema ? 'ZZ' : 'open');
        }
        return isOldSchema ? 'STOP' : 'stop';
    }
    getStopCommandForControlSchema(schema) {
        const range = Array.isArray(schema?.property?.range) ? schema.property.range.map((item) => String(item).toLowerCase()) : [];
        return range.length > 0 && !range.includes('open') ? 'STOP' : 'stop';
    }
    getStatusUpdate(status, code) {
        if (!code || !Array.isArray(status)) {
            return undefined;
        }
        return status.find((item) => item && item.code === code);
    }
    setStatusValue(code, value) {
        if (!this.device || !code) {
            return false;
        }
        const current = this.device.status.find((item) => item.code === code);
        if (current) {
            current.value = value;
        }
        else {
            this.device.status.push({ code, value });
        }
        return true;
    }
    getDirectionBetween(startPosition, targetPosition) {
        const start = this.toLimitedPosition(startPosition);
        const target = this.toLimitedPosition(targetPosition);
        if (target > start + 1) {
            return 1;
        }
        if (target < start - 1) {
            return -1;
        }
        return 0;
    }
    markMovementStart(i, startPosition, targetPosition) {
        this.clearStoppedHold(i);
        if (!this.movementStarts) {
            this.movementStarts = new Map();
        }
        if (!this.lastMovementDirections) {
            this.lastMovementDirections = new Map();
        }
        const start = this.toLimitedPosition(startPosition);
        const target = this.toLimitedPosition(targetPosition);
        this.movementStarts.set(i, {
            startPosition: start,
            targetPosition: target,
            startedAt: Date.now(),
        });
        const direction = this.getDirectionBetween(start, target);
        if (direction) {
            this.lastMovementDirections.set(i, direction);
        }
    }
    clearMovementStart(i) {
        this.movementStarts?.delete(i);
    }
    getActiveHomeKitMovementDirection(i) {
        const movementStart = this.movementStarts?.get(i);
        if (!movementStart) {
            return 0;
        }
        const direction = this.getDirectionBetween(movementStart.startPosition, movementStart.targetPosition);
        return direction === 1 || direction === -1 ? direction : 0;
    }
    getMovementDirectionBeforeStop(i, currentPosition) {
        const movementStart = this.movementStarts?.get(i);
        if (movementStart) {
            const direction = this.getDirectionBetween(movementStart.startPosition, movementStart.targetPosition);
            if (direction) {
                return direction;
            }
        }
        const externalTarget = this.getExternalMovementTarget(i);
        if (externalTarget !== undefined) {
            const direction = this.getDirectionBetween(currentPosition, externalTarget);
            if (direction) {
                return direction;
            }
        }
        const controlSchema = this.getSchema(...SCHEMA_CODE[i].TARGET_POSITION_CONTROL);
        const controlStatus = controlSchema ? this.getStatus(controlSchema.code) : undefined;
        if (controlSchema && this.isControlMoving(controlStatus?.value)) {
            const commandTarget = this.getControlPosition(controlStatus?.value, i);
            const direction = this.getDirectionBetween(currentPosition, commandTarget);
            if (direction) {
                return direction;
            }
        }
        const lastDirection = this.lastMovementDirections?.get(i);
        return lastDirection === 1 || lastDirection === -1 ? lastDirection : 0;
    }
    getResumeDirection(i, currentPosition, requestedTarget) {
        const stoppedDirection = this.lastStoppedDirections?.get(i);
        if (stoppedDirection === 1 || stoppedDirection === -1) {
            return stoppedDirection;
        }
        const requestedDirection = this.getDirectionBetween(currentPosition, requestedTarget);
        if (requestedDirection) {
            return requestedDirection;
        }
        const current = this.normalizeHomeKitEndpointPosition(currentPosition, i);
        if (current <= 0) {
            return 1;
        }
        if (current >= 100) {
            return -1;
        }
        return 1;
    }
    clearPartialResumeTapWindow(i) {
        this.partialResumeTapUntil?.delete(i);
        this.partialResumeDirections?.delete(i);
    }
    armPartialResumeTapWindow(i, direction, now = Date.now()) {
        if (!this.partialResumeTapUntil) {
            this.partialResumeTapUntil = new Map();
        }
        if (!this.partialResumeDirections) {
            this.partialResumeDirections = new Map();
        }
        this.partialResumeDirections.set(i, direction === -1 ? -1 : 1);
        this.partialResumeTapUntil.set(i, now + 650);
    }
    getDoubleTapReverseDirection(i, now = Date.now()) {
        if ((this.partialResumeTapUntil?.get(i) ?? 0) <= now) {
            return 0;
        }
        const direction = this.partialResumeDirections?.get(i);
        if (direction !== 1 && direction !== -1) {
            return 0;
        }
        return -direction;
    }
    isPartialHomeKitPosition(position) {
        const value = this.toLimitedPosition(position);
        return value > 0 && value < 100;
    }
    markStoppedHold(i) {
        if (!this.stoppedHoldUntil) {
            this.stoppedHoldUntil = {};
        }
        this.stoppedHoldUntil[i] = Date.now() + 60000;
    }
    clearStoppedHold(i) {
        if (this.stoppedHoldUntil) {
            this.stoppedHoldUntil[i] = 0;
        }
    }
    isStoppedHoldActive(i) {
        return Number(this.stoppedHoldUntil?.[i] || 0) > Date.now();
    }
    getEstimatedHomeKitPosition(i) {
        const movementStart = this.movementStarts?.get(i);
        if (!movementStart) {
            return this.getCurrentHomeKitPosition(i);
        }
        const options = this.getWindowCoveringOptions(i);
        const travelSeconds = Math.max(1, Number(options.travelSeconds || options.settleSeconds || 35));
        const elapsed = Math.max(0, (Date.now() - movementStart.startedAt) / 1000);
        const progress = (0, util_1.limit)(elapsed / travelSeconds, 0, 1);
        const estimated = movementStart.startPosition + ((movementStart.targetPosition - movementStart.startPosition) * progress);
        return this.toLimitedPosition(Math.round(estimated));
    }
    updateServiceStoppedAt(i, position) {
        const service = this.getServiceForIndex(i);
        const currentPosition = this.toLimitedPosition(position);
        service.updateCharacteristic(this.Characteristic.CurrentPosition, currentPosition);
        service.updateCharacteristic(this.Characteristic.TargetPosition, currentPosition);
        service.updateCharacteristic(this.Characteristic.PositionState, this.Characteristic.PositionState.STOPPED);
    }

    setLocalStoppedAtCurrentPosition(i, position) {
        const currentSchema = this.getSchema(...SCHEMA_CODE[i].CURRENT_POSITION);
        const targetSchema = this.getSchema(...SCHEMA_CODE[i].TARGET_POSITION_PERCENT);
        const controlSchema = this.getSchema(...SCHEMA_CODE[i].TARGET_POSITION_CONTROL);
        const options = this.getWindowCoveringOptions(i);
        const currentPosition = this.normalizeHomeKitEndpointPosition(position ?? (options.estimatePositionOnStop === false ? this.getCurrentHomeKitPosition(i) : this.getEstimatedHomeKitPosition(i)), i);
        const stoppedDirection = this.getMovementDirectionBeforeStop(i, currentPosition);
        if (stoppedDirection) {
            if (!this.lastStoppedDirections) {
                this.lastStoppedDirections = new Map();
            }
            this.lastStoppedDirections.set(i, stoppedDirection);
        }
        this.clearMovementStart(i);
        this.clearPartialResumeTapWindow(i);
        this.markStoppedHold(i);
        if (!this.targetPosition) {
            this.targetPosition = {};
        }
        this.targetPosition[i] = currentPosition;
        const rawCurrentPosition = this.homeKitPositionToRaw(currentPosition, i);
        if (currentSchema) {
            this.setStatusValue(currentSchema.code, rawCurrentPosition);
        }
        if (targetSchema) {
            this.setStatusValue(targetSchema.code, rawCurrentPosition);
        }
        if (!currentSchema && targetSchema) {
            this.setStatusValue(targetSchema.code, rawCurrentPosition);
        }
        if (controlSchema) {
            this.setStatusValue(controlSchema.code, this.getStopCommandForControlSchema(controlSchema));
        }
        const service = this.getServiceForIndex(i);
        service.updateCharacteristic(this.Characteristic.CurrentPosition, currentPosition);
        service.updateCharacteristic(this.Characteristic.TargetPosition, currentPosition);
        service.updateCharacteristic(this.Characteristic.PositionState, this.Characteristic.PositionState.STOPPED);
        return currentPosition;
    }
    async stopAtCurrentPosition(i, controlSchema, targetSchema, reason = 'tap') {
        const options = this.getWindowCoveringOptions(i);
        const currentPosition = this.normalizeHomeKitEndpointPosition(
            options.estimatePositionOnStop === false ? this.getCurrentHomeKitPosition(i) : this.getEstimatedHomeKitPosition(i), i);
        const commands = [];
        if (controlSchema) {
            commands.push({ code: controlSchema.code, value: this.getStopCommandForControlSchema(controlSchema) });
        }
        else if (targetSchema) {
            commands.push({ code: targetSchema.code, value: this.homeKitPositionToRaw(currentPosition, i) });
        }
        if (commands.length) {
            await this.sendCommands(commands, false);
        }
        this.clearExternalMovementTimer(i);
        this.clearHomeKitMovementTimer(i);
        this.clearExternalMovementTarget(i);
        this.setLocalStoppedAtCurrentPosition(i, currentPosition);
        const stoppedDirection = this.lastStoppedDirections?.get(i);
        if (reason === 'tap-to-stop' && this.getWindowCoveringOptions(i).doubleClickToClose !== false && (stoppedDirection === 1 || stoppedDirection === -1)) {
            // A second fast tile tap after this stop reverses the captured direction.
            this.armPartialResumeTapWindow(i, stoppedDirection);
        }
        await this.updateAllValues();
    }
    shouldStopOnTargetTap(i, targetPosition) {
        const options = this.getWindowCoveringOptions(i);
        if (options.tapToStop === false) {
            return false;
        }
        if (targetPosition > 5 && targetPosition < 95) {
            return false;
        }
        if (this.getActiveHomeKitMovementDirection(i)) {
            return true;
        }
        if (this.getExternalMovementTarget(i) !== undefined) {
            return true;
        }
        return this.getPositionStateValue(i) !== this.Characteristic.PositionState.STOPPED;
    }
    getPositionStateValue(i) {
        const currentSchema = this.getSchema(...SCHEMA_CODE[i].CURRENT_POSITION);
        const targetSchema = this.getSchema(...SCHEMA_CODE[i].TARGET_POSITION_PERCENT);
        const controlSchema = this.getSchema(...SCHEMA_CODE[i].TARGET_POSITION_CONTROL);
        const { DECREASING, INCREASING, STOPPED } = this.Characteristic.PositionState;
        if (this.isStoppedHoldActive(i) && this.targetPosition?.[i] !== undefined) {
            return STOPPED;
        }
        // Keep HomeKit's internally tracked movement authoritative over stale
        // Tuya control=stop values generated by percent-based motors.
        const activeHomeKitDirection = this.getActiveHomeKitMovementDirection(i);
        if (activeHomeKitDirection > 0) {
            return INCREASING;
        }
        if (activeHomeKitDirection < 0) {
            return DECREASING;
        }
        if (controlSchema) {
            const controlStatus = this.getStatus(controlSchema.code);
            if (this.isControlStopped(controlStatus?.value)) {
                return STOPPED;
            }
        }
        const externalTarget = this.getExternalMovementTarget(i);
        if (externalTarget !== undefined) {
            const currentPosition = this.getCurrentHomeKitPosition(i);
            if (Math.abs(externalTarget - currentPosition) > 1) {
                return externalTarget > currentPosition ? INCREASING : DECREASING;
            }
            return STOPPED;
        }
        // Prefer real percentage DPs over command strings. Tuya app commands can
        // be reversed by motor calibration; converted positions are authoritative.
        if (currentSchema && targetSchema) {
            const currentStatus = this.getStatus(currentSchema.code);
            const targetStatus = this.getStatus(targetSchema.code);
            const currentPosition = this.rawPositionToHomeKit(currentStatus?.value, i);
            const targetPosition = this.rawPositionToHomeKit(targetStatus?.value, i);
            if (Math.abs(targetPosition - currentPosition) > 1) {
                return targetPosition > currentPosition ? INCREASING : DECREASING;
            }
        }
        if (controlSchema) {
            const controlStatus = this.getStatus(controlSchema.code);
            if (this.isControlMoving(controlStatus?.value)) {
                const targetFromCommand = this.getExternalMovementTarget(i) !== undefined
                    ? this.getExternalMovementTarget(i)
                    : this.getControlPosition(controlStatus?.value, i);
                const currentPosition = this.getCurrentHomeKitPosition(i);
                if (targetFromCommand > currentPosition) {
                    return INCREASING;
                }
                if (targetFromCommand < currentPosition) {
                    return DECREASING;
                }
                if (targetFromCommand >= 100) {
                    return INCREASING;
                }
                if (targetFromCommand <= 0) {
                    return DECREASING;
                }
            }
        }
        return STOPPED;
    }

    configureCurrentPosition(i) {
        const currentSchema = this.getSchema(...SCHEMA_CODE[i].CURRENT_POSITION);
        const targetSchema = this.getSchema(...SCHEMA_CODE[i].TARGET_POSITION_PERCENT);
        const targetControlSchema = this.getSchema(...SCHEMA_CODE[i].TARGET_POSITION_CONTROL);
        const service = this.getServiceForIndex(i);
        service.getCharacteristic(this.Characteristic.CurrentPosition)
            .onGet(() => {
            if (this.isStoppedHoldActive(i) && this.targetPosition?.[i] !== undefined) {
                return this.normalizeHomeKitEndpointPosition(this.targetPosition[i], i);
            }
            if (currentSchema) {
                const status = this.getStatus(currentSchema.code);
                return this.rawPositionToHomeKit(status?.value, i);
            }
            else if (targetSchema) {
                const status = this.getStatus(targetSchema.code);
                return this.rawPositionToHomeKit(status?.value, i);
            }
            if (targetControlSchema) {
                const status = this.getStatus(targetControlSchema.code);
                return this.getControlPosition(status?.value, i);
            }
            return 50;
        });
    }
    configurePositionState(i) {
        const service = this.getServiceForIndex(i);
        service.getCharacteristic(this.Characteristic.PositionState)
            .onGet(() => this.getPositionStateValue(i));
    }
    configureTargetPositionPercent(i) {
        const schema = this.getSchema(...SCHEMA_CODE[i].TARGET_POSITION_PERCENT);
        if (!schema) {
            return;
        }
        const service = this.getServiceForIndex(i);
        service.getCharacteristic(this.Characteristic.TargetPosition)
            .onGet(() => {
            const externalTarget = this.getExternalMovementTarget(i);
            if (externalTarget !== undefined) {
                return externalTarget;
            }
            if (this.targetPosition?.[i] !== undefined && this.getPositionStateValue(i) === this.Characteristic.PositionState.STOPPED) {
                return this.normalizeHomeKitEndpointPosition(this.targetPosition[i], i);
            }
            const status = this.getStatus(schema.code);
            return this.rawPositionToHomeKit(status?.value, i);
        })
            .onSet(async (value) => {
            if (!this.targetPosition) {
                this.targetPosition = {};
            }
            let targetPosition = this.toLimitedPosition(value);
            const liveCurrentSchema = this.getSchema(...SCHEMA_CODE[i].CURRENT_POSITION);
            const currentPosition = this.movementStarts?.get(i) && !liveCurrentSchema
                ? this.getEstimatedHomeKitPosition(i)
                : this.getCurrentHomeKitPosition(i);
            const options = this.getWindowCoveringOptions(i);
            const now = Date.now();
            const endpointTap = targetPosition <= 5 || targetPosition >= 95;
            const isPartial = this.isPartialHomeKitPosition(currentPosition);
            const activeHomeKitDirection = this.getActiveHomeKitMovementDirection(i);
            const wasStopped = activeHomeKitDirection === 0
                && this.getExternalMovementTarget(i) === undefined
                && this.getPositionStateValue(i) === this.Characteristic.PositionState.STOPPED;
            let reversedByDoubleTap = false;
            const reverseDirection = options.doubleClickToClose !== false && endpointTap
                ? this.getDoubleTapReverseDirection(i, now)
                : 0;
            if (reverseDirection && (isPartial || activeHomeKitDirection !== 0)) {
                targetPosition = reverseDirection > 0 ? 100 : 0;
                this.clearPartialResumeTapWindow(i);
                reversedByDoubleTap = true;
            }
            else if (this.shouldStopOnTargetTap(i, targetPosition)) {
                    const controlSchema = this.getSchema(...SCHEMA_CODE[i].TARGET_POSITION_CONTROL);
                await this.stopAtCurrentPosition(i, controlSchema, schema, 'tap-to-stop');
                return;
            }
            if (!reversedByDoubleTap && wasStopped && isPartial && endpointTap) {
                const resumeDirection = this.getResumeDirection(i, currentPosition, targetPosition);
                targetPosition = resumeDirection > 0 ? 100 : 0;
                if (options.doubleClickToClose !== false) {
                    this.armPartialResumeTapWindow(i, resumeDirection, now);
                }
                else {
                    this.clearPartialResumeTapWindow(i);
                }
            }
            else if (!reversedByDoubleTap) {
                this.clearPartialResumeTapWindow(i);
            }
            this.markHomeKitCommandEchoWindow(i);
            await this.sendCommands([{ code: schema.code, value: this.homeKitPositionToRaw(targetPosition, i) }], true);
            this.clearStoppedHold(i);
            this.targetPosition[i] = targetPosition;
            this.markMovementStart(i, currentPosition, targetPosition);
            service.updateCharacteristic(this.Characteristic.PositionState, this.getPositionStateValue(i));
            this.clearExternalMovementTarget(i);
            this.clearExternalMovementTimer(i);
            this.clearHomeKitMovementTimer(i);
            this.scheduleHomeKitMovementSettle(i, targetPosition, 'homekit percent target');
        });
    }
    configureTargetPositionControl(i) {
        const schema = this.getSchema(...SCHEMA_CODE[i].TARGET_POSITION_CONTROL);
        if (!schema) {
            return;
        }
        const range = Array.isArray(schema.property?.range) ? schema.property.range.map((item) => String(item).toLowerCase()) : [];
        const isOldSchema = range.length > 0 && !range.includes('open');
        const service = this.getServiceForIndex(i);
        service.getCharacteristic(this.Characteristic.TargetPosition)
            .onGet(() => {
            const externalTarget = this.getExternalMovementTarget(i);
            if (externalTarget !== undefined) {
                return externalTarget;
            }
            if (this.targetPosition?.[i] !== undefined && this.getPositionStateValue(i) === this.Characteristic.PositionState.STOPPED) {
                return this.normalizeHomeKitEndpointPosition(this.targetPosition[i], i);
            }
            const status = this.getStatus(schema.code);
            return this.getControlPosition(status?.value, i);
        })
            .onSet(async (value) => {
            if (!this.targetPosition) {
                this.targetPosition = {};
            }
            let targetPosition = this.toLimitedPosition(value);
            const liveCurrentSchema = this.getSchema(...SCHEMA_CODE[i].CURRENT_POSITION);
            const currentPosition = this.movementStarts?.get(i) && !liveCurrentSchema
                ? this.getEstimatedHomeKitPosition(i)
                : this.getCurrentHomeKitPosition(i);
            const options = this.getWindowCoveringOptions(i);
            const now = Date.now();
            const endpointTap = targetPosition <= 5 || targetPosition >= 95;
            const isPartial = this.isPartialHomeKitPosition(currentPosition);
            const activeHomeKitDirection = this.getActiveHomeKitMovementDirection(i);
            const wasStopped = activeHomeKitDirection === 0
                && this.getExternalMovementTarget(i) === undefined
                && this.getPositionStateValue(i) === this.Characteristic.PositionState.STOPPED;
            let reversedByDoubleTap = false;
            const reverseDirection = options.doubleClickToClose !== false && endpointTap
                ? this.getDoubleTapReverseDirection(i, now)
                : 0;
            if (reverseDirection && (isPartial || activeHomeKitDirection !== 0)) {
                targetPosition = reverseDirection > 0 ? 100 : 0;
                this.clearPartialResumeTapWindow(i);
                reversedByDoubleTap = true;
            }
            else if (this.shouldStopOnTargetTap(i, targetPosition)) {
                await this.stopAtCurrentPosition(i, schema, undefined, 'tap-to-stop');
                return;
            }
            if (!reversedByDoubleTap && wasStopped && isPartial && endpointTap) {
                const resumeDirection = this.getResumeDirection(i, currentPosition, targetPosition);
                targetPosition = resumeDirection > 0 ? 100 : 0;
                if (options.doubleClickToClose !== false) {
                    this.armPartialResumeTapWindow(i, resumeDirection, now);
                }
                else {
                    this.clearPartialResumeTapWindow(i);
                }
            }
            else if (!reversedByDoubleTap) {
                this.clearPartialResumeTapWindow(i);
            }
            this.markHomeKitCommandEchoWindow(i);
            const control = this.getControlCommand(targetPosition, i, isOldSchema);
            await this.sendCommands([{ code: schema.code, value: control }], true);
            this.clearStoppedHold(i);
            this.targetPosition[i] = targetPosition;
            this.markMovementStart(i, currentPosition, targetPosition);
            service.updateCharacteristic(this.Characteristic.PositionState, this.getPositionStateValue(i));
            this.clearExternalMovementTarget(i);
            this.clearExternalMovementTimer(i);
            this.clearHomeKitMovementTimer(i);
            this.scheduleHomeKitMovementSettle(i, targetPosition, 'homekit control target');
        })
            .setProps({
            minStep: 50,
        });
    }
    removeLegacyStopSwitch(i) {
        const knownSubtypes = [`blind_stop_${SCHEMA_CODE[i].NAME}`, 'blind_stop', 'blind_stop_control', 'blind_stop_control_2'];
        for (const subtype of knownSubtypes) {
            const service = this.accessory.getServiceById(this.Service.Switch, subtype);
            if (service) {
                this.accessory.removeService(service);
            }
        }
        for (const service of [...this.accessory.services]) {
            if (service.UUID !== this.Service.Switch.UUID) {
                continue;
            }
            const displayName = String(service.displayName || service.getCharacteristic(this.Characteristic.Name)?.value || '').toLowerCase();
            const subtype = String(service.subtype || '').toLowerCase();
            if (displayName.includes('stop blind') || displayName.includes('stop curtain') || subtype.startsWith('blind_stop')) {
                this.accessory.removeService(service);
            }
        }
    }

    clearHomeKitMovementTimer(i) {
        if (!this.homeKitMovementTimers) {
            return;
        }
        const timer = this.homeKitMovementTimers.get(i);
        if (timer) {
            clearTimeout(timer);
            this.homeKitMovementTimers.delete(i);
        }
    }
    scheduleHomeKitMovementSettle(i, targetPosition, reason = 'homekit target') {
        if (!this.homeKitMovementTimers) {
            this.homeKitMovementTimers = new Map();
        }
        this.clearHomeKitMovementTimer(i);
        const delay = this.getWindowCoveringOptions(i).settleSeconds * 1000;
        const timer = setTimeout(async () => {
            this.homeKitMovementTimers?.delete(i);
            try {
                await this.settleHomeKitMovement(i, targetPosition, reason);
            }
            catch (error) {
                this.log.warn('Failed to settle HomeKit window-covering movement: %s', error instanceof Error ? error.message : error);
            }
        }, delay);
        this.homeKitMovementTimers.set(i, timer);
    }
    async settleHomeKitMovement(i, targetPosition, reason = 'homekit target') {
        await this.refreshDeviceFromCloud();
        const target = this.toLimitedPosition(targetPosition ?? this.targetPosition?.[i] ?? this.getEstimatedHomeKitPosition(i));
        const currentSchema = this.getSchema(...SCHEMA_CODE[i].CURRENT_POSITION);
        const targetSchema = this.getSchema(...SCHEMA_CODE[i].TARGET_POSITION_PERCENT);
        const controlSchema = this.getSchema(...SCHEMA_CODE[i].TARGET_POSITION_CONTROL);
        const rawTarget = this.homeKitPositionToRaw(target, i);
        if (currentSchema) {
            this.setStatusValue(currentSchema.code, rawTarget);
        }
        if (targetSchema) {
            this.setStatusValue(targetSchema.code, rawTarget);
        }
        if (controlSchema) {
            const controlStatus = this.getStatus(controlSchema.code);
            if (this.isControlMoving(controlStatus?.value)) {
                this.setStatusValue(controlSchema.code, this.getStopCommandForControlSchema(controlSchema));
            }
        }
        if (!this.targetPosition) {
            this.targetPosition = {};
        }
        this.targetPosition[i] = target;
        this.clearMovementStart(i);
        this.updateServiceStoppedAt(i, target);
        await this.updateAllValues();
    }

    clearExternalMovementTimer(i) {
        if (!this.externalMovementTimers) {
            return;
        }
        const timer = this.externalMovementTimers.get(i);
        if (timer) {
            clearTimeout(timer);
            this.externalMovementTimers.delete(i);
        }
    }
    scheduleExternalMovementSettle(i, reason) {
        if (!this.externalMovementTimers) {
            this.externalMovementTimers = new Map();
        }
        this.clearExternalMovementTimer(i);
        const delay = this.getWindowCoveringOptions(i).settleSeconds * 1000;
        const timer = setTimeout(async () => {
            this.externalMovementTimers?.delete(i);
            try {
                await this.settleExternalMovement(i, reason);
            }
            catch (error) {
                this.log.warn('Failed to settle external window-covering movement: %s', error instanceof Error ? error.message : error);
            }
        }, delay);
        this.externalMovementTimers.set(i, timer);
    }
    isCurrentAtTarget(i) {
        const currentSchema = this.getSchema(...SCHEMA_CODE[i].CURRENT_POSITION);
        const targetSchema = this.getSchema(...SCHEMA_CODE[i].TARGET_POSITION_PERCENT);
        if (!currentSchema || !targetSchema) {
            return true;
        }
        const currentStatus = this.getStatus(currentSchema.code);
        const targetStatus = this.getStatus(targetSchema.code);
        if (!currentStatus || !targetStatus) {
            return true;
        }
        const currentPosition = this.rawPositionToHomeKit(currentStatus.value, i);
        const targetPosition = this.rawPositionToHomeKit(targetStatus.value, i);
        return Math.abs(currentPosition - targetPosition) <= 1;
    }
    async refreshDeviceFromCloud() {
        if (!this.device?.id) {
            return false;
        }
        const manager = this.platform.deviceManager || this.deviceManager;
        if (!manager || typeof manager.updateDevice !== 'function') {
            return false;
        }
        try {
            await manager.updateDevice(this.device.id);
            return true;
        }
        catch (error) {
            this.log.debug('Cloud refresh after external movement failed: %s', error instanceof Error ? error.message : error);
            return false;
        }
    }
    async settleExternalMovement(i, reason) {
        await this.refreshDeviceFromCloud();
        const controlSchema = this.getSchema(...SCHEMA_CODE[i].TARGET_POSITION_CONTROL);
        const targetSchema = this.getSchema(...SCHEMA_CODE[i].TARGET_POSITION_PERCENT);
        const currentSchema = this.getSchema(...SCHEMA_CODE[i].CURRENT_POSITION);
        const externalTarget = this.getExternalMovementTarget(i);
        if (externalTarget !== undefined) {
            // When the movement came from the Tuya app and the user trusts
            // external control state, force the final HomeKit endpoint using the
            // same reverseControl-aware mapping as HomeKit commands. This fixes
            // motors where Tuya's percent DPs remain stale or report the
            // calibrated opposite after app-side open/close commands.
            if (this.shouldForceExternalMovementFinalState(i) || (!targetSchema && !currentSchema)) {
                const rawTarget = this.homeKitPositionToRaw(externalTarget, i);
                if (targetSchema) {
                    this.setStatusValue(targetSchema.code, rawTarget);
                }
                if (currentSchema) {
                    this.setStatusValue(currentSchema.code, rawTarget);
                }
            }
            if (controlSchema) {
                const controlStatus = this.getStatus(controlSchema.code);
                if (this.isControlMoving(controlStatus?.value)) {
                    this.setStatusValue(controlSchema.code, this.getStopCommandForControlSchema(controlSchema));
                }
            }
            this.clearExternalMovementTarget(i);
            this.clearMovementStart(i);
            await this.updateAllValues();
            return;
        }
        if (controlSchema) {
            const controlStatus = this.getStatus(controlSchema.code);
            if (this.isControlStopped(controlStatus?.value)) {
                this.setLocalStoppedAtCurrentPosition(i);
                await this.updateAllValues();
                return;
            }
        }
        if (this.isCurrentAtTarget(i)) {
            if (controlSchema) {
                const controlStatus = this.getStatus(controlSchema.code);
                if (this.isControlMoving(controlStatus?.value)) {
                    this.setStatusValue(controlSchema.code, this.getStopCommandForControlSchema(controlSchema));
                }
            }
            await this.updateAllValues();
            return;
        }
        if (currentSchema && targetSchema) {
            const targetStatus = this.getStatus(targetSchema.code);
            if (targetStatus) {
                this.log.debug('Settling external window-covering movement for %s after %s: %s=%o -> %s=%o', SCHEMA_CODE[i].NAME, reason, currentSchema.code, this.getStatus(currentSchema.code)?.value, currentSchema.code, targetStatus.value);
                this.setStatusValue(currentSchema.code, targetStatus.value);
            }
        }
        if (controlSchema) {
            const controlStatus = this.getStatus(controlSchema.code);
            if (this.isControlMoving(controlStatus?.value)) {
                this.setStatusValue(controlSchema.code, this.getStopCommandForControlSchema(controlSchema));
            }
        }
        await this.updateAllValues();
    }
    async onDeviceStatusUpdate(status) {
        await super.onDeviceStatusUpdate(status);
        for (let i = 0; i < SCHEMA_CODE.length; i++) {
            const currentSchema = this.getSchema(...SCHEMA_CODE[i].CURRENT_POSITION);
            const targetSchema = this.getSchema(...SCHEMA_CODE[i].TARGET_POSITION_PERCENT);
            const controlSchema = this.getSchema(...SCHEMA_CODE[i].TARGET_POSITION_CONTROL);
            if (!currentSchema && !targetSchema && !controlSchema) {
                continue;
            }
            const currentUpdate = currentSchema ? this.getStatusUpdate(status, currentSchema.code) : undefined;
            const targetUpdate = targetSchema ? this.getStatusUpdate(status, targetSchema.code) : undefined;
            const controlUpdate = controlSchema ? this.getStatusUpdate(status, controlSchema.code) : undefined;
            if (controlUpdate && this.isControlStopped(controlUpdate.value)) {
                if (this.getActiveHomeKitMovementDirection(i)) {
                    const hasReliablePositionPair = !!currentSchema && !!targetSchema;
                    if (!hasReliablePositionPair || !this.isCurrentAtTarget(i)) {
                        this.log.debug('Ignoring stale %s=%o while an active HomeKit window-covering movement is still tracked', controlSchema?.code, controlUpdate.value);
                        await this.updateAllValues();
                        continue;
                    }
                }
                this.clearExternalMovementTimer(i);
                this.clearExternalMovementTarget(i);
                this.setLocalStoppedAtCurrentPosition(i);
                await this.updateAllValues();
                continue;
            }
            if (controlUpdate && this.isControlMoving(controlUpdate.value)) {
                const options = this.getWindowCoveringOptions(i);
                const isHomeKitEcho = this.isWithinHomeKitCommandEchoWindow(i);
                if (!isHomeKitEcho && options.trustExternalControlState !== false) {
                    const externalTarget = this.getExternalControlPosition(controlUpdate.value, i);
                    this.setExternalMovementTarget(i, externalTarget, { forceFinalState: true });
                    this.scheduleExternalMovementSettle(i, `${controlSchema?.code}=${controlUpdate.value}`);
                    await this.updateAllValues();
                    continue;
                }
                if (currentSchema || targetSchema) {
                    this.scheduleExternalMovementSettle(i, `${controlSchema?.code}=${controlUpdate.value}`);
                    await this.updateAllValues();
                    continue;
                }
                this.setExternalMovementTarget(i, this.getControlPosition(controlUpdate.value, i));
                this.scheduleExternalMovementSettle(i, `${controlSchema?.code}=${controlUpdate.value}`);
                continue;
            }
            if (this.isCurrentAtTarget(i)) {
                this.clearExternalMovementTimer(i);
                continue;
            }
            if (targetUpdate || currentUpdate) {
                this.scheduleExternalMovementSettle(i, 'position update');
            }
        }
    }
}
exports.default = WindowCoveringAccessory;
//# sourceMappingURL=WindowCoveringAccessory.js.map
