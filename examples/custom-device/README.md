# Example: Custom Temperature and Humidity Sensor (JSON DeviceProfile)

> **English** | [简体中文](README.zh-CN.md)

This is the companion example for [Integrating Your Own BLE Protocol with JSON DeviceProfile](../../docs/custom-protocol-guide.md).
It is declared entirely in JSON, with no JS/hooks, and demonstrates:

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
# 1) 只校验
npm run serve -- --check --profile examples/custom-device/device-profile.json

# 2) 启动（默认 ws://127.0.0.1:8765/ble）
npm run serve -- --profile examples/custom-device/device-profile.json

# 3) 另开终端：自动启动临时 server 并跑 WS 冒烟
npm run example:custom-device
```

You can also use Electron: `npm --prefix electron ci && npm start` → Device Library → **Import JSON** → select `device-profile.json` → **Validate JSON** → **Save Device** → Live workbench → Universal device simulation → Start.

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

If your protocol needs CRC/encryption/complex frame state machines, the JSON DSL is not a good fit: see [JS hooks / Pack](../../docs/device-profile-v3.md#35-js-hooks-trusted-pack-extension-point) (currently requires a Node script/custom Pack, not auto-loaded by the Electron Device Library).
