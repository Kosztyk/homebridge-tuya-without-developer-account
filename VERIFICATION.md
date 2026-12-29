# Homebridge certification request · v1.1.8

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
