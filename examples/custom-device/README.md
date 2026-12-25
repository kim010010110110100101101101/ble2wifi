# Example: Custom Temperature and Humidity Sensor (JSON DeviceProfile)

> **English** | [简体中文](README.zh-CN.md)

> **CLI language**: `npm run serve` / `node simulator/serve-profile.mjs` outputs English by default; pass `--lang zh-CN` or set `BLE2WIFI_LANG=zh-CN` for Simplified Chinese. The stored example name `Custom Sensor (JSON Example)` and other data names stay in English.

Use this JSON example as the starting point for your own BLE protocol. It demonstrates the following behaviors.

- 1 custom service `FFE0`, 3 characteristics (read/notify, write, read), and a 2901 descriptor;
- a periodic telemetry stream after subscription; a write command → state change → immediate notification;
- per-connection `linkState.connections`;
- `options.mtu = 64` / `maxWriteLength = 64`, broadcast `manufacturerData` / `serviceData`.

## Files

| File | Purpose |
| --- | --- |
| [`device-profile.json`](device-profile.json) | DeviceProfile v3 that can be imported directly into Device Library or passed to the CLI |
| [`smoke.mjs`](smoke.mjs) | Dependency-free WS client end-to-end smoke test (starts a temporary server automatically, 14 checks) |

## Running

From the repository root:

```sh
npm --prefix simulator ci

# 1) Validate only
npm run serve -- --check --profile examples/custom-device/device-profile.json

# 2) Start (default ws://127.0.0.1:8765/ble)
npm run serve -- --profile examples/custom-device/device-profile.json

# 3) In another terminal: start a temporary server automatically and run the WS smoke test
npm run example:custom-device
```

Default English `--check` output:

```text
OK custom.sensor-demo — Custom Sensor (JSON Example) (1 service / 3 characteristics)
Profile / Pack validation passed (1).
```

With `--lang zh-CN` (or `--lang=zh-CN`) or `BLE2WIFI_LANG=zh-CN`, messages are translated to Chinese while the profile name stays `Custom Sensor (JSON Example)`; see the [Chinese guide](README.zh-CN.md). For example:

```sh
npm run serve -- --check --profile examples/custom-device/device-profile.json --lang zh-CN
BLE2WIFI_LANG=zh-CN npm run serve -- --check --profile examples/custom-device/device-profile.json
```

An unsupported language value fails with exit code 2, for example `Unsupported language: fr (expected en or zh-CN)` for `--lang fr`, or `Invalid BLE2WIFI_LANG value: de (expected en or zh-CN)` for `BLE2WIFI_LANG=de`.

To use Electron, run `npm --prefix electron ci && npm --prefix electron start` from the root. In **Device library**, import `device-profile.json`, validate and save it, then start **Generic device simulation** in the workbench.

## Protocol Quick Reference

### GATT

| Service / Characteristic | Properties | Description |
| --- | --- | --- |
| `FFE0` | — | Sensor service |
| `FFE0/FFE1` | read, notify | Telemetry frame: `01 TT HH SEQ` (TT=temperature, HH=humidity, SEQ=sequence); includes a 2901 `Telemetry` descriptor |
| `FFE0/FFE2` | write, writeWithoutResponse | Control commands, see the table below |
| `FFE0/FFE3` | read | Current `[temperature, humidity]` |

### Commands (write to FFE2)

| Bytes written (Hex) | Result |
| --- | --- |
| `01 1A` | temperature = 26; FFE1 receives the current telemetry notification |
| `02 41` | humidity = 65; FFE1 receives the current telemetry notification |
| `03` | sequence = 0 |

Initial values: temperature=24 (0x18), humidity=55 (0x37), sequence=0. On connection, `linkState.connections` increments (not exposed as a characteristic; it only demonstrates per-link state). After subscribing to `FFE1`, a `01 TT HH SEQ` frame arrives every 500ms (`set.sequence` increments first, then the value is evaluated).

### Advertising

- Name `Custom-Sensor`, address `02:00:00:00:00:A0`, RSSI -52;
- manufacturerData `34 12 A0 B0` (company id `0x1234` + payload `A0 B0`), serviceData `FFE0: 01`, txPower -4;
- scan filter examples: `serviceUuids: ["FFE0"]`, or `namePrefix: "Custom"` / `manufacturerData: "3412"`.

## Adapting It to Your Protocol

1. Change `id`, `peripheral.deviceId`, `address`, and `name` (`deviceId`/`address` must be unique).
2. Replace `gatt.services` with your service/characteristic UUIDs and properties; use `value`/`read` for initial values and dynamic reads.
3. Adjust `state`, `linkState`, `behavior.streams`, and `behavior.rules` as needed; use `hex` wildcards, `text`, or `json` for `match`.
4. Validate with `npm run serve -- --check --profile <your-file>`; run with `npm run serve -- --profile <your-file>`.
5. For full details on fields/expressions/fault injection/MTU, see [DeviceProfile v3](../../docs/device-profile-v3.md).

`state` is shared by a device's connections. Use `linkState` for per-connection values. A hex pattern such as `01 ??` matches exactly two bytes, and `01 ?? **` also allows trailing bytes.

Connect your host app with the [iOS SDK](../../ios/README.md) or [Android SDK](../../android/README.md). For custom JavaScript behavior, see the [trusted Pack example](../hooks-pack/README.md).
