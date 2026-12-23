# Integrating Your Own BLE Protocol with a JSON DeviceProfile (Path A)

> **English** | [简体中文](custom-protocol-guide.zh-CN.md)

> **CLI language**: `serve-profile` and `capture-cli` output English by default; pass `--lang zh-CN` or set `BLE2WIFI_LANG=zh-CN` for Simplified Chinese. Built-in example and Profile names stay as stored English data.

> Goal: with no code changes and no JavaScript, describe your BLE peripheral in a single `DeviceProfile v3` JSON document, run it in BLE2WiFi, and let your app integrate through the SDK/Hook or a native WebSocket client.
> If you need CRC/encryption/arbitrary script logic, go straight to [JS hooks / Pack](#when-you-need-to-write-code); Path A in this guide does not cover those.

## When to Use It

| What your protocol needs | Does Path A cover it? |
| --- | --- |
| Multiple GATT services/characteristics, read/write/writeWithoutResponse, notify/indicate | ✅ |
| Dynamic read values, periodic notifications, state updates and notifications after writes, state machines | ✅ |
| Relative counters (add/mod/min/max), conditionals `if`, `now`, `random`, `bits`, signed/float types | ✅ |
| Per-connection counters/state (`linkState`), dynamic descriptor reads, characteristic fault injection, MTU fragmentation | ✅ |
| Scan advertising extensions, custom scan filters, multiple devices | ✅ |
| CRC/checksums, encryption/decryption, arbitrary binary frame parsing, loops/complex scripts | ❌ Requires JS hooks/Pack (see [hooks / Pack loading entry points](hooks-and-packs.md)) |
| Real BLE radio, SMP/link encryption, real ATT MTU/fragmentation, background BLE, GATT server | ❌ Outside the Mock scope |

## 5-Minute Quick Start

### 0. Prepare

```sh
npm --prefix simulator ci          # needed for the CLI/examples only
npm --prefix electron ci           # needed when using the desktop workbench / device library
```

### 1. Start from the Example Profile

Example file: [examples/custom-device/device-profile.json](../examples/custom-device/device-profile.json) (a temperature/humidity sensor: FFE0 service, 3 characteristics, periodic telemetry, write commands, descriptor).

- **Desktop**: `npm start` → **Device library** → **Import JSON** → select `device-profile.json` → click **Validate JSON** (full backend compile validation) → **Save device**.
- **Command line**: validate and launch directly, see below.

```sh
# Validate only (does not start)
npm run serve -- --check --profile examples/custom-device/device-profile.json

# Start one device (default ws://127.0.0.1:8765/ble)
npm run serve -- --profile examples/custom-device/device-profile.json

# Run the example's WS smoke test (starts a temporary server automatically + 14 checks)
npm run example:custom-device
```

With the default English output, `--check` prints:

```text
OK custom.sensor-demo — Custom Sensor (JSON Example) (1 service / 3 characteristics)
Profile / Pack validation passed (1).
```

Pass `--lang zh-CN` or set `BLE2WIFI_LANG=zh-CN` for Simplified Chinese messages; data names stay in English.

The CLI supports repeating `--profile` to start multiple devices at once:

```sh
npm run serve -- --profile a.json --profile b.json --port 8765
```

Listening on a non-loopback address (e.g. `--host 0.0.0.0`) requires a Bearer token; if `--token` is omitted, the CLI generates one and prints it.

### 2. Connect Your App

- iOS: see [iOS SDK manual integration](../ios/README.md#manual-integration-into-other-hosts); include the Pod in the Debug configuration, use the Swift `#if BLE2WIFI` / ObjC compatibility header, and call `BLE2WiFiConfiguration.configure(...)`.
- Android: see [Android host app integration](../android/README.md#host-app-integration); Gradle Hook plugin + runtime, `ble2wifi.packages`, and `BridgeBle.configure(...)`.
- Clients that do not use an SDK: implement WS v1 from [protocol/README.md](../protocol/README.md); for an example, see [examples/custom-device/smoke.mjs](../examples/custom-device/smoke.mjs).

### 3. Observe the Example Protocol Behavior

The example Profile's GATT definition:

| UUID | Properties | Description |
| --- | --- | --- |
| `FFE0` service | — | Custom temperature/humidity sensor service |
| `FFE1` | read, notify | Telemetry frame `01 TT HH SEQ`; pushed every 500ms after subscription; has a 2901 descriptor |
| `FFE2` | write, writeWithoutResponse | Control commands (see table below) |
| `FFE3` | read | Current `[temperature, humidity]` two bytes |

| Command written to `FFE2` | Effect |
| --- | --- |
| `01 1A` | Set temperature=26 and notify the current telemetry frame on FFE1 |
| `02 41` | Set humidity=65 and notify the current telemetry frame on FFE1 |
| `03` | Reset sequence=0 |

Initial `temperature=24` (0x18), `humidity=55` (0x37), `sequence=0`. On connection, `linkState.connections` increments. Full fields: [examples/custom-device/README.md](../examples/custom-device/README.md).

## Writing Your Own Protocol

### 1. List the GATT Table First

Start from your real device's GATT service/characteristic UUIDs and properties (read/write/writeWithoutResponse/notify/indicate):

```json
{
  "schemaVersion": 3,
  "id": "custom.my-device",
  "name": "My Device",
  "peripheral": {
    "deviceId": "11111111-2222-4333-8444-555555555555",
    "address": "02:00:00:00:00:B1",
    "name": "My-Device",
    "rssi": -50,
    "chunkSize": 20
  },
  "gatt": {
    "services": [{
      "uuid": "FFE0",
      "characteristics": [
        { "uuid": "FFE1", "properties": ["read", "notify"], "value": "00" },
        { "uuid": "FFE2", "properties": ["write"], "value": "00" }
      ]
    }]
  },
  "state": { "level": 0 },
  "behavior": { "streams": [], "rules": [] }
}
```

Full fields: see [DeviceProfile v3](device-profile-v3.md) (top level / peripheral / options / gatt / state / linkState / behavior) and [JSON Schema](../simulator/device-profile-v3.schema.json).

### 2. Choose Value Expressions

- Fixed value: `"value": "01 00"` or `{"text":"hello"}`.
- Build bytes from state: `{"bytes": [1, {"u8": "state.level"}]}`.
- Evaluate dynamically on read: add `"read": {"bytes": [...]}` to the characteristic (otherwise it returns the current value).
- Extract fields from the payload on write: `{"u8": "payload", "offset": 1}` (payload is only available in write rule contexts).
- Need to extract bitfields from a real protocol: `{"bits":"payload","offset":1,"bitOffset":2,"width":3}`.
- Signed/float: `i8/i16le/i16be/i32le/i32be/f32le/f32be/f64le/f64be`.

### 3. Choose Behavior Expressions

- **Periodic/subscription notifications**: `behavior.streams[]`, e.g. `{"id":"telemetry","characteristic":"FFE0/FFE1","everyMs":500,"start":"subscribe","set":{"seq":{"add":1,"mod":256}},"value":{"bytes":[1,{"u8":"state.level"},{"u8":"state.seq"}]}}`.
- **Write-triggered state/notifications**: `behavior.rules[]`, e.g. `{"on":"write","characteristic":"FFE0/FFE2","match":{"type":"hex","value":"01 ??"},"set":{"level":{"u8":"payload","offset":1}},"notify":[{"characteristic":"FFE0/FFE1","value":{"bytes":[1,{"u8":"state.level"}]}}]}`.
- **Read/subscribe/connect/disconnect triggers**: `on` supports `read` / `subscribe` / `connect` / `disconnect` (see [DeviceProfile §8.2](device-profile-v3.md#82-rule-triggers-on)).
- **Conditions/time/random**: `whenState`, `if`, `now`, `random` (see [DeviceProfile §8.4](device-profile-v3.md#84-new-scalarspecvaluespec-types-and-expressions)).
- **Per-connection state**: top-level `linkState`; sources/targets use `link.<key>` (for example a connection counter), isolated from device-level `state`.
- **Fault injection**: characteristic `faults: { read: { status: 5, times: 1 } }`, or write rule `fail: { status: 3 }`; see [DeviceProfile §8.1](device-profile-v3.md#81-gatt-status-codes-faults-and-write-rule-fail).

`match` rules: `any`, `hex` (supports `??` and trailing `**`), `text`, `json` (top-level field equality). Write matches use the first hit in array order; `whenState` is checked before matching.

### 4. Common Pitfalls

- **Write length must match `match`**: `01 ??` only matches 2 bytes; to accept arbitrary trailing bytes use `01 ?? **`.
- **state vs linkState**: `state` is device-level and shared across links; per-link values go in `linkState` / `link.*`.
- **`value` vs `read`**: when reading a characteristic, `read` is used if present; otherwise the current `value` is returned (writes/notifications/stream ticks update the current value).
- **MTU fragmentation**: when the Profile configures `options.mtu`, values larger than `mtu-3` must be fragmented by the SDK/client using `offset/final` (the SDK handles this automatically); raw WS clients must fragment themselves, otherwise 0x0D is returned.
- **deviceId / address must be unique**: they must not repeat across multi-device Profiles, otherwise the CLI/server rejects them.
- **Built-in devices are read-only**: copy as custom or import as a draft before editing; import is only a draft, click Save to add it to the library.
- **The example fixture's faults are one-shot/per-link**: restart the server to reset them.

## CLI Reference

```sh
node simulator/serve-profile.mjs --profile <file.json> [--profile <file.json> ...]
node simulator/serve-profile.mjs <file.json> [<file.json> ...]
node simulator/serve-profile.mjs --check --profile <file.json>
```

| Option | Description |
| --- | --- |
| `--profile <file>` | JSON DeviceProfile; repeatable for multiple devices; positional arguments also work |
| `--host <address>` | Defaults to `127.0.0.1`; non-loopback addresses require a token |
| `--port <number>` | Defaults to `8765`; `0` picks a random port |
| `--token <token>` | Bearer token; generated and printed automatically for non-loopback addresses when omitted |
| `--check` | Only parse JSON and run full `compileProfile` validation; do not start |
| `--help`, `-h` | Help |
| `--lang <lang>` | Output language: `en` or `zh-CN` (default `en`; also `BLE2WIFI_LANG`) |

On startup it prints: `Endpoint: ws://.../ble`, `Device: <id> — <name> (N services / M characteristics)  deviceId=... address=...`; in LAN mode it also prints `Bearer token: ...` (auto-generated when omitted; copy it to the client).

## When You Need to Write Code

If your protocol includes CRC/checksums, encryption, arbitrary script state machines, or complex binary frame parsing, Path A's JSON DSL is not enough; switch to **hooks / Pack (Path B)**:

- Write a trusted ESM Pack (`export default { profile, hooks }`) and start it with `npm run serve -- --pack my-pack.mjs`; Electron Device library **Import Pack** can select a single `.mjs` file directly (session-scoped, read-only, hooks take effect).
- Runnable example: [examples/hooks-pack/checksum-pack.mjs](../examples/hooks-pack/checksum-pack.mjs) (checksum hooks, 6-check smoke test); full contract in [hooks / Pack loading entry points](hooks-and-packs.md).
- Alternatively call `compileDevice({profile,hooks})` / `startSimulator({device:{profile,hooks}})` at code level; or keep using Legacy Packs (Thinkcar/ECU/ELM327, see [protocol/PROJECTS.md](../protocol/PROJECTS.md)).
- **Security**: Packs execute arbitrary code in the Node main process/CLI with no sandbox; only load files you trust.

## Related Documentation

- [DeviceProfile v3 full reference](device-profile-v3.md)
- [JSON Schema](../simulator/device-profile-v3.schema.json)
- [WS protocol v1](../protocol/README.md)
- [Example README](../examples/custom-device/README.md)
- [Acceptance record](../protocol/ACCEPTANCE.md)
