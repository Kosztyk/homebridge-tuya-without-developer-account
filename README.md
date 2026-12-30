[![certified-by-homebridge](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/homebridge/plugins/latest/assets/badges/homebridge-tuya-without-developer-account.json&style=flat&logo=homebridge&logoColor=white&label=)](https://github.com/homebridge/plugins/wiki/Certified-by-Homebridge)

## v1.1.10 – Missing sensor readings and alarm modes

Apple Home shows **No Response** when a water, gas or methane detector is offline or its reading is missing or unrecognised. For a combined detector, any confirmed alarm takes priority. All readable channels must report a clear state before HomeKit shows **No Leak**.

An alarm panel reports **Disarmed** only when Tuya reports `disarmed`. A missing or unsupported mode returns **No Response**. If the panel separately reports an alarm or SOS, the current state still shows the alarm.

Valid readings restore the status automatically. Keep your existing pairing and configuration.

## v1.1.9 – Rename devices without replacing accessories

The plugin now updates names on existing accessories. New UUIDs use only the Tuya device ID. If an earlier release assigned a different UUID, the plugin finds the cached accessory by its Tuya ID and keeps that UUID and its services. Saving channel names no longer changes the identity of other devices.

**Before you upgrade**, keep your Homebridge accessory cache. You can leave the old name re-import setting in your configuration. The plugin ignores it. The update cannot restore rooms or automations that were already lost.

**Separately paired accessories.** If you used `unbridged: true` together with the old name re-import setting, you may need to pair that accessory once after the upgrade. Homebridge does not provide the bridged accessory cache for these devices. Record their room and automation assignments first. Future renames keep the same UUID.

### Change a channel name

1. In **HomeKit Names**, click **Load Detected Devices** and choose the switch or outlet.
2. Edit the channels you want to rename. Blank fields leave other channels unchanged.
3. Click **Add / Update Channel Names** and restart Homebridge. Use **Remove Channel Name Overrides** to clear the selected device’s overrides.

If Apple Home keeps a locally assigned name, edit that name in Apple Home. Leave the accessory paired.

## v1.1.8 – Recovery after outages and accurate command status

Update and restart Homebridge. If your QR sign-in is still valid, you can keep your existing settings. The changes address the [manual review of 1.1.7](https://github.com/homebridge/plugins/issues/1290#issuecomment-8180132222).

- **Startup and discovery.** When Tuya fails to return a home, device or scene list, the plugin keeps cached accessories. It retries after 10 seconds, then doubles the delay up to five minutes. Until their handlers are ready, cached accessories return **No Response** for device reads and commands. A successful discovery can still remove devices that are genuinely gone.
- **Sensor updates.** The plugin keeps the working MQTT connection during credential renewal. After a failed renewal or disconnect, it retries automatically, starting at five seconds and backing off to five minutes. Events during an outage can still be missed.
- **Commands.** Standard QR device commands update local status only after Tuya accepts them. A refused command or timeout returns **No Response**. A timeout can mean the reply was lost even if the device acted. Check the device before repeating a command, especially for alarms, heaters and feeders. Cloud acceptance alone cannot verify the physical result.

### Smart locks are read-only

The QR connection does not provide lock or unlock commands. Use the Tuya Smart or Smart Life app to operate the lock. HomeKit shows read-only contact sensors when the lock provides the corresponding data.

| HomeKit sensor | Reading |
| --- | --- |
| Lock Status | The reported motor state (`lock_motor_state`). Open means `true` and Closed means `false`. |
| Door Position | The physical door position (`closed_opened`). A closed door can still be unlocked. |

Offline, missing or unrecognised readings return **No Response**. An opening event alone cannot establish the current lock state. The upgrade keeps the accessory identity and replaces the old lock control with sensors. **Review and recreate any Apple Home automations that used the old lock service.**

### Upgrading from 1.1.6 or earlier

Version 1.1.7 added Node.js 26 support. The privacy fixes for [#20](https://github.com/Kosztyk/homebridge-tuya-without-developer-account/issues/20) and [#22](https://github.com/Kosztyk/homebridge-tuya-without-developer-account/issues/22) are retained.

**If you use custom conversions**, review your [device override expressions](#device-override-expressions) before updating. Arbitrary JavaScript can no longer run, even with the legacy opt-in enabled.

**If you use Tuya cameras**, check that Homebridge can find FFmpeg. The plugin looks for the executable provided by an existing Homebridge installation, including Homebridge UI, then uses `ffmpeg` on the Homebridge service's `PATH`. It no longer installs its own copy. Live streams require SRTP, H.264 (`libx264`) and AAC-ELD (`libfdk_aac`). If you run Homebridge without the UI, make a compatible [Homebridge FFmpeg build](https://github.com/homebridge/ffmpeg-for-homebridge/releases) available to the service. Other devices do not need FFmpeg.

Special thanks to [@mitsos1os](https://github.com/mitsos1os) for reporting security issues #20, #21 and #22.


## 1.0.30

- Fixes HomeKit names for blinds/window coverings so Tuya DP service names like `control` are never exposed as the Apple Home name.
- Keeps Homebridge/explicit channel names authoritative for HomeKit service `Name` and `ConfiguredName`.
- This is a focused naming fix only; no pet-feeder or blind-control behavior changes.


### v1.0.29 override cleanup note

Special override sections are now strictly separated by device type. Pet Feeder overrides only apply to pet-feeder-looking devices, Blind / Window Covering overrides only apply to blind/curtain/shade devices, AC temperature overrides only apply to AC candidates, and channel-name overrides only apply to switch/outlet channels.

Pet Feeder presentation can be set to a Feed Now switch or Valve-style control. Apple Home does not include a native Pet Feeder service, so the plugin cannot make Apple Home render a true pet-feeder tile.

For multi-channel switches and outlets, see [Change a channel name](#change-a-channel-name).


## Homebridge names are authoritative

From v1.0.26, `options.syncHomebridgeNamesToHomeKit` is enabled by default. The plugin pushes the names shown in Homebridge Accessories into HomeKit `Name` and `ConfiguredName` for every service on startup. This is intended to keep Apple Home aligned with Homebridge names for all devices, including multi-gang switches/outlets, fans, lights, blinds, alarms, sensors, and other services.

```json
{
  "options": {
    "syncHomebridgeNamesToHomeKit": true
  }
}
```

<p align="center">
  <img src="./homebridge-ui/public/homebridge-tuya.png" width="96" alt="Tuya without developer account for Homebridge" />
</p>


### Blind / curtain stop behavior

From v1.0.25, the plugin does not expose a separate **Stop Blind** switch. Stop is handled on the native HomeKit Window Covering tile: if the blind/curtain is currently Opening or Closing, tapping the tile again sends the Tuya `stop` / `STOP` command and forces HomeKit to settle at the partial position. This avoids the previous combined Window Covering + Switch presentation, which could confuse Apple Home and Control Center widgets.

For motors that do not report live `percent_state` while moving, use `windowCovering.travelSeconds` to tune the estimated stop position.

# Tuya without developer account for Homebridge

![Tuya plugin icon](assets/homebridge-icon.png)

**Independent community plugin.** TUYA artwork is attributed in [BRANDING.md](BRANDING.md); this project is not endorsed by Tuya or Homebridge.

Current version: **1.1.10**

### Security update (issue #22): bounded, plugin-only settings backups

Starting with 1.1.6, the custom Tuya settings UI keeps **one rolling backup** at `<Homebridge storage path>/tuya-settings-backup.json` (for example, `/var/lib/homebridge/tuya-settings-backup.json`). This snapshot contains the previous Tuya platform block (the first `TuyaNoDeveloperAccount` entry, or `null` if absent), its previous Adaptive Lighting guard state, a format version and timestamp. It excludes other platform/accessory entries, bridge settings and separate QR authentication files. Platform settings, Adaptive Lighting saves/repairs and HomeKit channel name saves/removals use the same file. The previous snapshot is atomically replaced on each backed-up write; on POSIX systems the new file is created with owner-only permissions (`0600`, subject to umask). A backup failure prevents the settings write. The snapshot may still contain private Tuya configuration; do not share it.

**Restoring:** Stop Homebridge and close its settings UI. Inspect the snapshot locally. Replace only the first matching `TuyaNoDeveloperAccount` entry in the `platforms` array of `config.json` with `platformConfig` (or remove the first matching entry if the saved value is `null`). Leave all other configuration unchanged. Restore `adaptiveLightingState` to `tuya-adaptive-lighting.json` in the same storage directory, or remove that guard file if the saved value is `null`. Keep these files private, validate JSON, review any device override expressions before restarting, then restart Homebridge. If the platform is missing and the snapshot has a non-null block, insert that block in `platforms`. Never replace the entire `config.json` with the snapshot. This is a manual rollback, not a full Homebridge backup.

**Existing backups:** Older plugin releases may have left full-config backups alongside `config.json`. They are not removed automatically. Review and delete the following files if you no longer need them; they can contain credentials from unrelated plugins even if those credentials have since been removed. The plugin does not manage Homebridge's own backup system. Interrupted processes may also leave a private `tuya-settings-backup.json.tmp-*` temporary file; remove it only when no settings save is in progress.

For example, list legacy plugin-created backups on Linux (adjust the storage path to your installation):

```sh
find /var/lib/homebridge -maxdepth 1 -type f \
  \( -name 'config.json.bak-tuya-ui-*' -o -name 'config.json.bak-adaptive-lighting-*' \
     -o -name 'config.json.bak-adaptive-repair-*' -o -name 'config.json.bak-homekit-names-*' \) -print
```

After reviewing the list, delete only the files you no longer need. Do not delete the active `config.json` or unrelated Homebridge backups. Deleting files does not revoke credentials or guarantee erasure from external backups.

### Device override expressions

The optional `options.deviceOverrides[].schema[].onGet` and `onSet` fields accept a single conversion formula each. The setting is off by default. In **Advanced**, turn on **Enable device override expressions**, save and restart. For compatibility, the JSON setting remains `options.allowUnsafeJavaScriptOverrides` and requires the Boolean `true`. It applies to all overrides on that platform.

For a datapoint reported in tenths, the following schema entry shows how to read 225 as 22.5 and convert 22.5 back to 225 on write. Replace the code with the actual Tuya datapoint code and check the device's scale before using it.

```json
{
  "code": "temp_set",
  "onGet": "value / 10",
  "onSet": "Math.round(value * 10)"
}
```

- Use `value` for the incoming number, string or boolean. Read-only fields on `device` and `this.device` are `id`, `uuid`, `model`, `category`, `product_id`, `product_name`, `name` and `online`.
- Arithmetic, comparisons, bitwise operations, logical operators, null coalescing and conditional expressions are supported. For example, `value === "open" ? 100 : 0` maps two states to percentages.
- Supported conversions are `Number`, `String`, `Boolean`, `parseInt`, `parseFloat` and the `Math` functions `abs`, `ceil`, `floor`, `max`, `min`, `pow`, `round`, `sign`, `sqrt` and `trunc`.
- Each formula is limited to 512 characters, 128 operations and 32 levels. Results must be finite numbers, booleans or strings of at most 4,096 characters. Statements, assignments, arbitrary method calls, object traversal and access to Homebridge internals are rejected.

**Migration from 1.1.6 and earlier.** Saved formulas are retained. Replace multi-statement scripts with expressions such as `value * 2` or `!value`. While disabled, reads return the raw datapoint and writes requiring conversion are rejected. When enabled, unsupported conversions report a communication error. A failed write conversion cancels the entire batch before any command is queued or sent. Ordinary mappings, names and category overrides work with the setting off.

### Security update (issue #20)

Version 1.1.4 removes authentication request/response payloads and raw vendor error messages from plugin diagnostics, even with API or Homebridge debug enabled. QR authorization and token refresh continue to work normally. If you previously shared v1.1.3 logs, remove or redact them wherever possible and revoke the exposed authorization/session using Tuya or Smart Life account controls where available. Clear authentication and scan again; re-scanning alone is not a guarantee that previously issued tokens are revoked. Never share QR codes, authorization files or credentials. Existing historical logs are not automatically sanitized by this update.


A Homebridge platform plugin for Tuya and Smart Life devices that uses **Home Assistant-style Tuya QR Cloud Authentication**.

This plugin is designed for users who want to add Tuya / Smart Life devices to HomeKit through Homebridge **without creating a Tuya IoT Developer Platform account** and without entering Tuya cloud project credentials.

## What this plugin does

- Adds Tuya / Smart Life devices to Homebridge / HomeKit.
- Uses QR Cloud Authentication modeled after the official Tuya Home Assistant authorization flow.
- Shows the QR code directly inside the Homebridge plugin settings UI.
- Saves the Tuya QR token locally inside the Homebridge storage folder.
- Fetches Tuya homes, devices, scenes, device specifications, and device status through the Tuya mobile cloud API used by the QR flow.
- Starts an MQTT-style status listener for live status updates where supported.

## What this plugin does not require

This plugin does **not** ask for:

- Tuya IoT Developer Platform account
- Tuya cloud project
- Access ID
- Access Secret
- Tuya app username
- Tuya app password
- Country code / data center selection
- Local device keys

## Supported authentication method

Only one connection method is supported:

```text
Tuya QR Cloud Authentication
```

Legacy connection methods were intentionally removed from this fork:

```text
Tuya IoT OpenAPI project credentials: removed
Smart Home username/password cloud login: removed
Local LAN / local-key mode: removed
Hybrid cloud + local mode: removed
```

## Installation from Homebridge UI

After the package is published to npm, users can install it from the Homebridge UI:

1. Open Homebridge UI.
2. Go to **Plugins**.
3. Search for:

```text
homebridge-tuya-without-developer-account
```

4. Click **Install**.
5. Open the plugin **Settings**.
6. Enter your Tuya User Code.
7. Click **Generate QR Code**.
8. Scan the QR code with the Tuya Smart or Smart Life mobile app.
9. Wait for the approval message.
10. Click **Save Configuration**.
11. Restart Homebridge.

## Manual installation

```bash
npm install -g homebridge-tuya-without-developer-account
```

For the official Homebridge Linux service layout:

```bash
export PATH=/opt/homebridge/bin:$PATH
npm install --prefix /var/lib/homebridge homebridge-tuya-without-developer-account
hb-service restart
```

## Configuration

The preferred configuration path is the Homebridge plugin GUI because the QR code is generated before saving.

The saved config block looks like this:

```json
{
  "platform": "TuyaNoDeveloperAccount",
  "name": "Tuya without developer account",
  "mode": "cloud",
  "options": {
    "projectType": "3",
    "userCode": "YOUR_TUYA_USER_CODE"
  }
}
```

The plugin keeps `mode: "cloud"` and `projectType: "3"` internally only for compatibility with the original code structure. No other connection modes are supported.

## Where to find the Tuya User Code

In the Tuya Smart or Smart Life mobile app, find the **User Code** from the account/security area used by Tuya's Home Assistant QR authorization flow.

Typical path:

```text
Tuya Smart / Smart Life app
→ Me
→ Settings
→ Account and Security
→ User Code
```

Tuya app layouts can change, so the exact path may vary by app version and region.

## Token storage

After QR approval, the plugin saves the token in the Homebridge storage folder:

```text
tuya-ha-qr-auth.<USER_CODE>.json
```

For official Linux Homebridge installs this is usually:

```text
/var/lib/homebridge/tuya-ha-qr-auth.<USER_CODE>.json
```

The file contains Tuya QR authentication tokens. Keep it private.

## Re-authentication

From the plugin settings UI:

1. Enter the same User Code.
2. Click **Clear Saved Auth**.
3. Click **Generate QR Code**.
4. Scan the new QR code.
5. Save and restart Homebridge.

Manual reset:

```bash
rm -f /var/lib/homebridge/tuya-ha-qr-auth.*.json
hb-service restart
```

Then open the plugin settings and generate a new QR code.

## Advanced options

### Home whitelist

Optional. Limit device discovery to specific Tuya home IDs.

```json
{
  "options": {
    "userCode": "YOUR_TUYA_USER_CODE",
    "homeWhitelist": ["123456789"]
  }
}
```

### Device overrides

Optional. Use only when a device is discovered with the wrong category or requires schema overrides.

```json
{
  "options": {
    "userCode": "YOUR_TUYA_USER_CODE",
    "deviceOverrides": [
      {
        "id": "DEVICE_ID_OR_GLOBAL",
        "category": "kg",
        "unbridged": false
      }
    ]
  }
}
```

Use `global` as the override ID to apply an override globally.

### Preserve HomeKit names and name multi-gang channels

Version 1.0.14 preserves names that users assign to individual services in Apple Home or the Homebridge Accessories page. This is especially useful for multi-gang switches and outlets that would otherwise return to generated names such as `Brilliant 1` and `Brilliant 2` after a restart.

The setting is enabled by default and is available in the custom plugin UI:

```text
HomeKit Names → Preserve names changed in HomeKit
```

Equivalent configuration:

```json
{
  "options": {
    "userCode": "YOUR_TUYA_USER_CODE",
    "preserveHomeKitNames": true
  }
}
```

You can also assign deterministic names to individual Tuya switch channels. The Homebridge UI can load detected devices and save these channel names automatically. The internal configuration looks like this:

```json
{
  "options": {
    "userCode": "YOUR_TUYA_USER_CODE",
    "deviceOverrides": [
      {
        "id": "YOUR_MULTI_SWITCH_DEVICE_ID",
        "switchNames": {
          "switch_1": "Coffee Machine",
          "switch_2": "Kitchen Lamp",
          "switch_usb1": "USB Ports"
        }
      }
    ]
  }
}
```

Name priority is:

```text
Explicit switchNames override
→ Existing HomeKit ConfiguredName
→ Generated device/channel name
```

Set `deviceOverrides[].preserveHomeKitNames` to `false` for a specific device when you want the plugin to reapply generated names at every restart.

### Pet Feeder custom type override

Version 1.0.18 adds a dedicated custom UI section named **Pet Feeder / Custom Type Overrides**. Use this when Tuya reports a pet feeder with the wrong category, or when the feeder is not auto-detected as `cwwsq`.

Preferred method:

1. Authenticate and let the plugin discover devices at least once.
2. Open **Plugins → Tuya without developer account for Homebridge → Settings**.
3. In **Pet Feeder / Custom Type Overrides**, click **Load Detected Devices**.
4. Select the Tuya device to force as a pet feeder.
5. Set the manual feed amount and whether to expose the Slow Feed switch.
6. Click **Add / Update Pet Feeder Override**.
7. Click **Save Configuration** and restart Homebridge.

Equivalent manual config:

```json
{
  "options": {
    "userCode": "YOUR_TUYA_USER_CODE",
    "deviceOverrides": [
      {
        "id": "YOUR_FEEDER_DEVICE_ID",
        "category": "cwwsq",
        "petFeeder": {
          "manualFeedAmount": 1,
          "exposeSlowFeed": true
        }
      }
    ]
  }
}
```

`category: "cwwsq"` is the Tuya custom type used by the plugin to select the Smart Pet Feeder accessory handler.

### Blind / window-covering calibration fixes

Version 1.0.15 added separate correction options for Tuya blinds, curtains, and window coverings whose calibration does not match HomeKit. Version 1.0.16 also fixes blinds getting stuck as Opening/Closing in Apple Home after commands are triggered from the Tuya app by refreshing and settling the state after external movement.

HomeKit expects:

```text
0   = fully closed
100 = fully open
```

Some Tuya motors report the opposite after calibration, for example `0 = open` and `100 = closed`. In that case, enable `invertPosition`. This changes both the reported state and the commanded target position.

If the position state is correct but dragging open/closed in the Home app moves the motor in the opposite physical direction, enable `reverseControl`. This swaps Tuya `open` and `close` control commands without changing percentage meaning.

Preferred method:

1. Authenticate and let the plugin discover devices at least once.
2. Open **Plugins → Tuya without developer account for Homebridge → Settings**.
3. In **Blind / Window Covering Overrides**, click **Load Detected Devices**.
4. Select the blind or curtain device.
5. Enable:

```text
Invert position 0/100      → fixes wrong open/closed startup state
Reverse open/close commands → fixes wrong movement direction
```

Optional advanced setting if a blind needs more or less time to finish after a Tuya-app command:

```json
{
  "id": "BLIND_DEVICE_ID",
  "windowCovering": {
    "invertPosition": true,
    "reverseControl": false,
    "settleSeconds": 35
  }
}
```

`settleSeconds` defaults to 35 seconds and can be set from 5 to 180 seconds.

6. Click **Add / Update Blind Override**.
7. Click **Save Configuration** and restart Homebridge.

Equivalent manual config:

```json
{
  "options": {
    "userCode": "YOUR_TUYA_USER_CODE",
    "deviceOverrides": [
      {
        "id": "YOUR_BLIND_DEVICE_ID",
        "windowCovering": {
          "invertPosition": true,
          "reverseControl": false
        }
      }
    ]
  }
}
```

For dual-channel curtain devices, advanced per-channel settings are also supported:

```json
{
  "id": "YOUR_CURTAIN_DEVICE_ID",
  "windowCovering": {
    "channels": {
      "control": {
        "invertPosition": true
      },
      "control_2": {
        "reverseControl": true
      }
    }
  }
}
```

### Air conditioner temperature limits

Optional. For Wi-Fi AC units, you can limit the Home app setpoint range and step size. Values are always configured in Celsius. If the iPhone/Home app is set to Fahrenheit, HomeKit converts the values automatically.

The preferred method is the Homebridge plugin settings UI:

1. Authenticate and let the plugin discover devices at least once.
2. Open **Plugins → Tuya without developer account for Homebridge → Settings**.
3. In **Air Conditioner Temperature Overrides**, click **Load Detected Devices**.
4. Select the AC device by name, for example **Bedroom AC**.
5. Enter:

```text
Min Temperature: 17
Max Temperature: 31
Step: 1
```

6. Click **Add / Update AC Override**.
7. Click **Save Configuration** and restart Homebridge.

The UI automatically saves the correct Tuya device ID. Users no longer need to manually find and paste the device ID for this AC override.

The saved config looks like this internally:

```json
{
  "options": {
    "userCode": "YOUR_TUYA_USER_CODE",
    "deviceOverrides": [
      {
        "id": "THE_SELECTED_AC_DEVICE_ID",
        "airConditioner": {
          "minTemperature": 17,
          "maxTemperature": 31,
          "temperatureStep": 1
        }
      }
    ]
  }
}
```

For ACs that support 16 °C minimum, set **Min Temperature** to `16`.

Fahrenheit display examples:

```text
16 °C ≈ 61 °F
17 °C ≈ 63 °F
31 °C ≈ 88 °F
```

HomeKit stores temperature characteristic metadata in Celsius. Do not enter Fahrenheit values in the plugin config.



## IR air conditioners on Tuya QR (v1.1.3)

Tuya Smart / Smart Life infrared AC remotes (category `infrared_ac`) can be exposed as native HomeKit Heater/Cooler accessories using **QR authorization only**. No Tuya Developer project or OpenAPI credential is needed. Unlike normal Wi-Fi ACs, an IR remote generally has no reliable state reported by the QR cloud.

**Commands:** `PowerOn`, `PowerOff`, `M` (mode), `T` (temperature), `F` (fan). Each changed function is transmitted separately through the existing QR endpoint, because combined-function commands can fail with Tuya error `1109`. Powering on with the same selected settings issues only `PowerOn`. Failed writes are reported to HomeKit, with the last accepted state restored.

**Optional LAN state:** Supported thermostat-equipped IR hubs (category `hwktwkq`, including the contributor's NAS-RT01W6) report power, mode, target temperature, fan, room temperature and humidity using local Tuya datapoints. The plugin discovers the matching hub by Tuya device ID and automatically looks up its new IP if DHCP changes. This read-only state path uses `tuyapi` as an **optional dependency**; the Homebridge host needs LAN access to the hub. Without a compatible hub or local connection, IR AC state is optimistic. Standard IR blasters may not provide the data points needed to detect external/physical-remote changes.

Go to **Plugin Settings → IR Air Conditioner (QR Remote)** to select your remote and set its optional hub configuration, or use a per-device override:

```json
{
  "id": "IR_AC_REMOTE_ID",
  "airConditioner": { "minTemperature": 17, "maxTemperature": 30 },
  "irAirConditioner": {
    "localState": true,
    "hubId": "OPTIONAL_IR_HUB_ID",
    "hubIp": "192.168.1.61",
    "hubProtocolVersion": "3.3",
    "dryAndFanModes": false,
    "fanAutoSwitch": true,
    "currentTemperatureDivisor": 10,
    "names": {
      "airConditioner": "Living Room AC",
      "fanSpeed": "Living Room AC Fan",
      "fanAuto": "Living Room Fan Auto",
      "humidity": "Living Room Humidity"
    }
  }
}
```

Only include `hubId` and `hubIp` when needed. `hubDps` can override the hub's datapoint IDs if its firmware differs from the default: `power=1`, `currentTemperature=2`, `targetTemperature=3`, `mode=4`, `fan=5`, `humidity=12`. `currentTemperatureDivisor=10` interprets the raw temperature `254` as `25.4 °C`. Setting `localState=false` completely disables the LAN connection. `dryAndFanModes=false` hides the separate Dry / Fan services and instead exposes an independent manual fan-speed service; the Fan Auto switch is controlled by `fanAutoSwitch`.

**Compatibility:** The new handler applies only to category `infrared_ac`. Normal Tuya Wi-Fi air conditioners and other IR remotes keep their previous code paths. QR authentication, HomeKit identity and other device overrides remain unchanged. If no compatible LAN hub is detected, the AC remains controllable with optimistic state; no dummy humidity sensor is added. If the hub is detected but offline, HomeKit humidity reports unavailable rather than inventing a reading of 0%.

## Adaptive Lighting

### v1.0.44 persistence guard

Adaptive Lighting is now persisted both in `config.json` and in `tuya-adaptive-lighting.json` inside the Homebridge storage directory. The second file is a guard against a stale Homebridge settings buffer rewriting the checkbox to its default value when the modal **Save** button is pressed. On startup, the plugin uses this committed preference as the effective global Adaptive Lighting setting. Opening the settings UI also repairs `options.enableAdaptiveLighting` in `config.json` if a stale UI save changed it.

The HAP-NodeJS Adaptive Lighting controller is configured in automatic mode for eligible lights. HomeKit supplies and persists the transition schedule; the controller then drives the light's ColorTemperature setter periodically while Adaptive Lighting is active.


### v1.0.11 User Code preservation fix

Version 1.0.11 fixes a custom settings UI regression where saving Adaptive Lighting or other configuration-only changes could preserve the auth file but remove `options.userCode` from `config.json`. The UI now preserves the existing User Code and can recover it automatically from saved `tuya-ha-qr-auth.<USER_CODE>.json` files.

### v1.0.9 UI save-state fix

Version 1.0.9 fixes the custom settings UI so changing the Adaptive Lighting checkbox immediately enables **Save Configuration**. If QR authentication is already saved, the UI performs a final auth check during save and no longer blocks normal configuration-only changes.

Version 1.0.8 adds optional HomeKit Adaptive Lighting support. Enable it in the Homebridge plugin settings with **Enable Adaptive Lighting for eligible CCT/RGBCW lights**.

Adaptive Lighting is applied only to Tuya light accessories that expose both:

- Brightness
- A real white color-temperature datapoint, such as `temp_value` or `temp_value_v2`

The plugin automatically skips RGB-only lights, brightness-only dimmers such as DP10 dimmer plugs, outlets, switches, and devices without a real color-temperature datapoint. HomeKit automatic mode may send periodic color-temperature updates while Adaptive Lighting is active.

Advanced per-device override example:

```json
{
  "id": "YOUR_LIGHT_DEVICE_ID",
  "adaptiveLighting": {
    "enabled": true
  }
}
```

Set `enabled` to `false` to disable Adaptive Lighting for one device even when the global option is enabled.

## Troubleshooting

### Plugin starts from cache only and logs `Each device override must include an "id"`

Version 1.0.2 and newer no longer abort startup for empty override rows created by the Homebridge UI. Invalid override entries are skipped with a warning. If you still see old warnings, remove empty rows from the Device Overrides section in the plugin settings and restart Homebridge.


### The QR code does not appear

Make sure you opened the settings for this plugin, not another Tuya plugin. The plugin name should be:

```text
Tuya without developer account for Homebridge
```

Also make sure the package version is `1.0.0` or newer.

### Homebridge starts but no devices are added

Check the Homebridge logs. If you see:

```text
No saved QR authentication found
```

then the configuration was saved before the QR scan was approved. Open the plugin settings again, generate the QR code, scan it, wait for approval, save, and restart Homebridge.

### Authentication expired or invalid

Clear the saved auth from the plugin settings, generate a new QR code, scan it, save, and restart Homebridge.

### Duplicate accessories

Do not run this plugin and another Tuya Homebridge plugin against the same devices at the same time. Disable or remove the other Tuya platform block before using this plugin.

## Package identity

```text
npm package: homebridge-tuya-without-developer-account
Homebridge platform: TuyaNoDeveloperAccount
Display name: Tuya without developer account for Homebridge
```

## Credits

This project is based on the Homebridge Tuya plugin codebase and adapts the Tuya Home Assistant QR authorization model for Homebridge.

## License

MIT


## Token refresh and sign invalid errors

Version 1.0.1 and later persist refreshed Tuya QR tokens back to the Homebridge storage auth file. This prevents repeated startup failures such as:

```text
[Tuya QR] Fetching home list failed. code=-9999999, msg=sign invalid
```

If this still happens after upgrading, open the plugin settings, clear the saved authentication, generate a new QR code, scan it with the Tuya Smart or Smart Life app, save the configuration, and restart Homebridge. Also confirm the Homebridge host clock is synchronized, because Tuya signed requests depend on the current time.

### DP10 Smart Dimmer Plug / `bright_value_v2` dimmers

Version **1.0.5** adds support for DP10-style Tuya dimmer plugs that expose `switch_led` and `bright_value_v2`. These are exposed in HomeKit as Lightbulb accessories with On and Brightness. If the accessory was previously shown as **Not Supported**, remove only that cached accessory in Homebridge UI and restart Homebridge after upgrading.



## Version 1.0.7 device support

This release adds native support for Tuya Smart Pet Feeders and Tuya alarm panels that expose `master_mode`. Pet feeders expose a refined HomeKit Valve-style **Feed Now** control, Quick Feed switch, optional Slow Feed switch, feed-state sensor, and battery when available. Alarm panels are exposed as HomeKit Security System accessories, with optional extra switches controlled through `deviceOverrides[].alarm`.

Aroma diffuser devices whose Tuya QR cloud schema is empty remain visible as unsupported direct devices, but any diffuser scenes returned by Tuya are still exposed separately.

### HomeKit name preservation for multi-gang switches/outlets

Version 1.0.19 improves name preservation for any multi-service switch or outlet device. If Homebridge shows user-edited channel names, such as `Bathroom Ceiling`, `Bathroom Vent`, and `Bathroom Mirror`, but Apple Home still shows generated names such as `1`, `2`, and `3`, restart once after upgrading. The plugin now treats edited Homebridge cached service display names as authoritative and writes them back to HomeKit `Name` and `ConfiguredName`.

For deterministic names, you can still use `deviceOverrides[].switchNames`, for example:

```json
{
  "id": "DEVICE_ID",
  "switchNames": {
    "switch_1": "Bathroom Ceiling",
    "switch_2": "Bathroom Vent",
    "switch_3": "Bathroom Mirror"
  }
}
```

### v1.0.23 Blind tap-to-stop and partial-position settling

The separate **Stop Blind** tile has been removed. Blind/window-covering accessories now use the native HomeKit blind tile more like a normal HomeKit blind control:

- If the blind is fully closed, tapping opens it.
- If the blind is fully open, tapping closes it.
- If the blind is moving, tapping an endpoint command sends Tuya `stop` / `STOP` and immediately sets HomeKit `TargetPosition` to the current position so Apple Home stops showing the endless Opening/Closing spinner.
- If the blind is stopped at a partial position, a normal tap resumes the same direction it was moving before the stop. A very quick second tap reverses that direction: opening → closing or closing → opening. This is best-effort because Apple Home sends TargetPosition writes rather than a dedicated double-tap event.

For Tuya-app-triggered open/close commands, the default external state mapping is now `normal`, meaning Tuya app Open = HomeKit Open. Use `reversed` only if Tuya-app Open still appears as Closing/Closed in Apple Home.

For calibration cases where the motor is physically at its end stop before Tuya reaches an exact percentage, use endpoint thresholds. For example, if the blind is physically fully open when Tuya reports 94%, set `openPositionThreshold` to `94`; HomeKit will expose 94–100 as 100% open. `closedPositionThreshold` does the equivalent at the closed end. These thresholds affect HomeKit-facing position only; full-open/full-close commands are still sent as 100/0.

Recommended configuration for the reported calibrated blind case:

```json
{
  "id": "BLIND_DEVICE_ID",
  "windowCovering": {
    "invertPosition": true,
    "reverseControl": true,
    "trustExternalControlState": true,
    "externalControlStateMode": "normal",
    "tapToStop": true,
    "doubleClickToClose": true,
    "openPositionThreshold": 94,
    "closedPositionThreshold": 0,
    "settleSeconds": 35
  }
}
```

Advanced `externalControlStateMode` values:

- `normal` — default from v1.0.23. Tuya app `open` means HomeKit open.
- `reversed` — Tuya app `open` means HomeKit closed.
- `followReverseControl` — Tuya-app state follows `reverseControl`; kept for unusual motors.


### v1.0.28 special override isolation

Special override sections are isolated by detected device type. Pet Feeder options only apply to devices that look like pet feeders or expose pet-feeder DPs such as `quick_feed`, `manual_feed`, `slow_feed`, or `feed_state`. Blind/window-covering options only apply to blinds, curtains, or shades. AC temperature options only apply to AC-looking devices. Switch channel names only apply to switch/outlet devices with Tuya switch DPs. This prevents old or accidental settings from making blinds appear as pet feeders, pet feeders appear as blinds, or unrelated devices appear in the wrong override table.


## v1.0.36 naming/config cleanup note

The custom Pet Feeder override UI was removed because Apple Home does not provide a native Pet Feeder tile and forcing device categories from the UI could accidentally mix blinds, switches, and feeder settings. Real Tuya pet feeders still work automatically when Tuya reports category `cwwsq`.

For multi-gang switches and outlets, set `deviceOverrides[].switchNames` for the channels you want to rename. The plugin updates the existing services after a restart.


### Optional fan speed presets (v1.1.0)

For a fan with a 0-100% slider, open **Plugins → Tuya without developer account → Settings → Fan Speed Presets**. Load detected fans, choose one, enter `25, 50, 75, 100`, click **Add / Update**, then **Save Configuration** and restart Homebridge. Defaults remain unchanged for all other devices.

Or configure one fan manually under its existing override:

```json
{
  "id": "YOUR_FAN_DEVICE_ID",
  "fan": { "speedPresets": [25, 50, 75, 100] }
}
```

Allowed values: 2–20 strictly ascending integer percentages in the range 1–100, with 100 as the last entry. The plugin rounds requests to the nearest preset (ties round up). Physical Tuya speeds are respected, so on fans with fewer hardware levels a preset may correspond to the nearest available physical speed. Zero continues to represent the HomeKit stop position; the existing fan on/off control remains separate. Native Apple Home still displays a slider rather than dedicated preset buttons. Unevenly spaced presets (e.g. 20, 50, 75, 100) snap in the plugin, but Apple Home cannot be made to visually enforce irregular stops through `minStep` alone.

Hidden IR hubs (category `hidden`) remain usable as LAN state sources for IR AC remotes.
