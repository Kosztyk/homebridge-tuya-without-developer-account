"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const BaseAccessory_1 = __importDefault(require("./BaseAccessory"));
const { tuyaResponseCode } = require("../util/util");
class SceneAccessory extends BaseAccessory_1.default {
    constructor(platform, accessory) {
        super(platform, accessory);
        const service = this.accessory.getService(this.Service.Switch)
            || this.accessory.addService(this.Service.Switch);
        service.getCharacteristic(this.Characteristic.On)
            .onGet(() => false)
            .onSet(async (value) => {
            if (value === false) {
                return;
            }
            const deviceManager = this.platform.deviceManager;
            const scene = this.device;
            if (!scene || !deviceManager) throw this.commandFailed();
            const res = await deviceManager.executeScene(scene.owner_id, scene.id).catch(() => undefined);
            if (res?.success !== true || res.result === false) {
                this.log.warn('ExecuteScene failed for homeId=%s (code=%s).', scene.owner_id, tuyaResponseCode(res) ?? 'unknown');
                throw this.commandFailed();
            }
            setTimeout(() => {
                service.getCharacteristic(this.Characteristic.On).updateValue(false);
            }, 150);
        });
    }
}
exports.default = SceneAccessory;
//# sourceMappingURL=SceneAccessory.js.map
