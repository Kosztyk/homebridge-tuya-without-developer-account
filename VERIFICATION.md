# Homebridge certification request · v1.1.10

The [review of 1.1.9](https://github.com/homebridge/plugins/issues/1290#issuecomment-8220296027) confirmed the accessory identity fix and flagged misleading sensor and alarm states.

Run `npm ci` and `node --test test/safety-readings.test.js`. The tests use Homebridge's HAP implementation with simulated Tuya devices. They check both direct reads and pushed status updates for `HapStatusError` with `SERVICE_COMMUNICATION_FAILURE` (-70402), then verify recovery.

- Water, methane and gas sensors accept explicit `alarm` and `normal` values. Both gas fields retain support for the alarm string `"1"`. Only [legacy gas_sensor_state](https://developer.tuya.com/en/docs/iot/s?id=K9gf48qj3ipe7) accepts the reset string `"2"`. A confirmed alarm takes priority over incomplete readings.
- Current and target modes accept only `disarmed`, `arm`, `home` and `sos`. When the mode is missing or unsupported, an explicit `master_state=alarm` or Boolean `sos_state=true` still reports an alarm. The target stays unavailable. The alarm type follows the current state.

## Changes in 1.1.9

The [review of 1.1.8](https://github.com/homebridge/plugins/issues/1290#issuecomment-8218654936) confirmed the previous five fixes and identified one more issue with accessory identity.

- `getHomeKitUUID()` generates new UUIDs from `device.id` alone. On restore, a matching cached `context.deviceID` preserves an older UUID in place. The plugin never regenerates the prior name-dependent UUID.
- The settings UI and server no longer create, change or use name re-import tokens. Channel edits leave other devices and global settings intact.
- Tuya rename events update existing names without rebuilding services. Channel labels are excluded from service cleanup decisions. The [upgrade notes](README.md#v119--rename-devices-without-replacing-accessories) cover separately paired devices.

Run `npm ci`, then `node --test test/accessory-identity.test.js test/settings-backups.test.js`. The tests use Homebridge’s accessory serializer, registration events and temporary settings files to check repeated renames, cache reuse, unchanged services, override removal and real device deletion. The MQTT events and devices are simulated.

## Changes in 1.1.8

The [manual review of 1.1.7](https://github.com/homebridge/plugins/issues/1290#issuecomment-8180132222) identified five issues. The Homebridge team tracks certification in [request #1290](https://github.com/homebridge/plugins/issues/1290).

Run `npm ci` in the source checkout, then `npm test` for the full suite or `node --test` followed by a test path below. The tests simulate Tuya responses and broker events. They do not operate physical devices.

| Review finding | Behaviour in 1.1.8 | Regression test |
| --- | --- | --- |
| Incomplete discovery removes cached devices | Failed or malformed home, device and scene lists abort cleanup. Missing device specifications delay cleanup. A complete inventory can remove obsolete devices. | `test/discovery-recovery.test.js` |
| Startup outage leaves devices without handlers | Cached reads and writes fail with HomeKit communication errors until binding. A single retry timer backs off from 10 seconds to five minutes. | `test/discovery-recovery.test.js` |
| MQTT renewal can stop live updates | Keep the active connection during renewal, retry failed connections and cancel pending work on shutdown. | `test/mqtt-recovery.test.js` |
| Failed writes leave an incorrect state | Wait for a positive Tuya acknowledgement, preserve concurrent device reports and propagate failures to HomeKit, including grouped commands. | `test/command-failures.test.js` |
| Missing lock command API | Migrate the unusable lock control to read-only contacts for motor state and door position. Treat event-only data as unknown. | `test/lock-read-only.test.js` |

## Changes in 1.1.7 following the automated report on 1.1.6

| Finding | Change | Reproduction |
| --- | --- | --- |
| Missing Node.js 26 range | Added Node.js 26 and a CI job alongside 22 and 24 | Run `npm ci` and `npm test` on each version |
| Runtime execution of configuration text | Acorn parses a single formula. The plugin interprets only the operators, conversions and fields documented in the README | Run `node --disallow-code-generation-from-strings --test test/override-expression.test.js` and `node --test test/javascript-overrides.test.js` |
| High-severity dependency | Removed the package chain that installed `tar@7` through the FFmpeg installer. Port allocation uses `pick-port` directly | Run `npm audit --omit=dev` in the project and in a new directory after installing the packed tarball |

The plugin registers `TuyaNoDeveloperAccount`, declares `supports-hap` and uses Homebridge only for development. The optional `tuyapi` package supports local IR hub readings. The icon in `assets/homebridge-icon.png` is documented in [BRANDING.md](BRANDING.md).

Tests use synthetic data for device commands, QR authentication, MQTT, IR and backup handling. A live Tuya account and a physical camera are needed to verify end-to-end operation with real hardware.
