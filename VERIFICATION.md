# Homebridge certification · v1.1.7

The existing [certification request #1290](https://github.com/homebridge/plugins/issues/1290) tracks the Homebridge team's decision. The changes below address the automated report on 1.1.6.

| Finding | Change | Reproduction |
| --- | --- | --- |
| Missing Node.js 26 range | Added Node.js 26 and a CI job alongside 22 and 24 | Run `npm ci` and `npm test` on each version |
| Runtime execution of configuration text | Acorn parses a single formula. The plugin interprets only the operators, conversions and fields documented in the README | Run `node --disallow-code-generation-from-strings --test test/override-expression.test.js` and `node --test test/javascript-overrides.test.js` |
| High-severity dependency | Removed the package chain that installed `tar@7` through the FFmpeg installer. Port allocation uses `pick-port` directly | Run `npm audit --omit=dev` in the project and in a new directory after installing the packed tarball |

The plugin registers `TuyaNoDeveloperAccount`, declares `supports-hap` and uses Homebridge only for development. The optional `tuyapi` package supports local IR hub readings. The icon in `assets/homebridge-icon.png` is documented in [BRANDING.md](BRANDING.md).

Tests use synthetic data for device commands, QR authentication, MQTT, IR and backup handling. A live Tuya account and a physical camera are needed to verify end-to-end operation with real hardware.
