# Generic Device Profile v3 and Optional Capabilities

> **English** | [简体中文](device-profile-v3.zh-CN.md)

> Applies to: this round of generic Bluetooth Mock refactoring (2026-12-19). Schema version: `schemaVersion: 3`.
>
> Generic devices are used through the "Device library / Generic device simulation"; legacy VCI / Thinkcar / ECU / ELM327 projects still use v2 project configuration and the "Project protocol simulation" mode, supported natively by Legacy Packs, and are outside the Profile format described in this document.
>
> **New users are advised to start with** [Integrating Your Own BLE Protocol with JSON DeviceProfile](custom-protocol-guide.md) (the Path A 5-minute tutorial) and the runnable example [examples/custom-device](../examples/custom-device/README.md); headless run: `npm run serve -- --profile examples/custom-device/device-profile.json`.

## 1. Minimal Example: Heart Rate Band

```json
{
  "schemaVersion": 3,
  "id": "demo.heart-rate-band",
  "name": "Heart Rate Band (Standard GATT)",
  "description": "180D Heart Rate / 180F Battery / 180A Device Information; periodic notifications after subscribing; write to the control point to change the heart rate.",
  "category": "wearable",
  "peripheral": {
    "deviceId": "2f7a4c2e-8f13-4b3e-9a57-0b6e5c7d8e01",
    "address": "02:00:00:00:00:42",
    "name": "HR-Band",
    "rssi": -46,
    "chunkSize": 20,
    "notificationIntervalMs": 0
  },
  "options": {
    "mtu": null,
    "maxWriteLength": null,
    "indicationAck": false,
    "pairing": "none"
  },
  "gatt": {
    "services": [
      {
        "uuid": "180D",
        "characteristics": [
          { "uuid": "2A37", "properties": ["notify"], "value": "00 48" },
          { "uuid": "2A39", "properties": ["write"], "value": "00 48" }
        ]
      },
      {
        "uuid": "180F",
        "characteristics": [
          {
            "uuid": "2A19",
            "properties": ["read", "notify"],
            "value": "56",
            "read": { "bytes": [{ "u8": "state.battery" }] }
          }
        ]
      },
      {
        "uuid": "180A",
        "characteristics": [
          { "uuid": "2A29", "properties": ["read"], "value": { "text": "BLE2WiFi Demo" } },
          { "uuid": "2A24", "properties": ["read"], "value": { "text": "HR-Band" } }
        ]
      }
    ]
  },
  "state": { "heartRate": 72, "battery": 86 },
  "behavior": {
    "initialState": "start",
    "streams": [
      {
        "id": "heart-rate",
        "characteristic": "180D/2A37",
        "everyMs": 1000,
        "delayMs": 0,
        "start": "subscribe",
        "value": { "bytes": [0, { "u8": "state.heartRate" }] }
      }
    ],
    "rules": [
      {
        "name": "Set heart rate",
        "characteristic": "180D/2A39",
        "match": { "type": "hex", "value": "01 ?? **" },
        "set": { "heartRate": { "u8": "payload", "offset": 1 } },
        "notify": [
          {
            "characteristic": "180D/2A37",
            "value": { "bytes": [0, { "u8": "state.heartRate" }] }
          }
        ]
      }
    ]
  }
}
```

Notes: the `2A37` notification value = standard heart rate measurement Flags (`0x00`, 8-bit BPM) + BPM; `2A19` computes battery level in real time when read; writing `01 <bpm> ...` to `2A39` updates device state and immediately notifies the new heart rate. `everyMs` uses 1000 for demonstration; automated tests can use custom Profiles with 10–40ms.

The example's `name`, `description`, and rule names match the built-in Heart Rate Band pack and are stored English data; neither the UI dictionary nor Chinese CLI mode translates data names.

## 2. Field Definitions

### 2.1 Top Level

| Field | Required | Description |
| --- | --- | --- |
| `schemaVersion` | yes | Must be `3` |
| `id` | yes | Stable identifier, 1–64 chars, `[a-z0-9][a-z0-9._-]*`; built-in IDs cannot be overridden by custom ones |
| `name` | yes | Display name in Device library, 1–64 chars |
| `description` | no | Description, ≤256 chars |
| `category` | no | Category tag, ≤32 chars (e.g. `wearable`, `sensor`, `uart`, `custom`) |
| `peripheral` | yes | Peripheral identity, advertising, and notification chunking configuration, see 2.2 |
| `options` | no | Optional GATT capabilities; defaults apply when omitted, see section 4 |
| `gatt` | yes | Service/characteristic database, see 2.3 |
| `state` | no | Device-level state object, default `{}`; shared by all GATT links of the same device |
| `behavior` | no | Declarative behavior (streams, rules), see section 3 |

### 2.2 peripheral

| Field | Default | Description |
| --- | --- | --- |
| `deviceId` | Stable UUID derived from `id` | iOS SDK's `CBPeripheral.identifier`; custom devices are advised to set it explicitly |
| `address` | None (required) | MAC address (`02:00:00:00:00:42`); input may contain mixed case/whitespace and is normalized to uppercase after compilation; used by the Android SDK. The Device library must keep the identity stable within a run |
| `name` | Same as Profile.name | Advertising name (1–64 chars) |
| `rssi` | `-46` | Scan result RSSI, integer -127..20 |
| `chunkSize` | `20` | Maximum bytes per `notification` WebSocket message (1–512) |
| `notificationIntervalMs` | `0` | Interval between chunks of the same notification (0–60000ms) |
| `manufacturerData` | Not output | Optional extension: hex string; when enabled it appears in `scan.result.manufacturerData` (uppercase Hex without spaces) |
| `serviceData` | Not output | Optional extension: `[{ uuid, hex }]`; when enabled it appears in `scan.result.serviceData` |
| `txPower` | Not output | Optional extension integer; appears in `scan.result.txPower` |
| `appearance` | Not output | Optional extension integer (e.g. `0x0340`); appears in `scan.result.appearance` |
| `advertiseFlags` | Not output (Android side synthesizes `0x06` by default) | Optional extension integer 0–255; appears in `scan.result.advertiseFlags`; used by Android `ScanRecord.getBytes()/getAdvertiseFlags()` |
| `serviceSolicitationUuids` | Not output | Optional extension UUID array (at most 16 entries; 16/32/128-bit input normalized to 128-bit); appears in `scan.result.serviceSolicitationUuids`; used by Android `getServiceSolicitationUuids()/getBytes()` |

When broadcast extension fields are not configured, `scan.result` contains only `scanId, deviceId, address, name, rssi, serviceUuids` (same as existing v1). `scan.start.serviceUuids` filtering: an empty array matches everything; otherwise matching any service UUID is a match. `scan.result` always returns only the one device in the current run.

### 2.3 gatt

Each Service: `{ "uuid": "180D", "characteristics": [ ... ] }`; service/characteristic UUIDs may be 16/32/128-bit representations and are normalized to lowercase 128-bit UUIDs after compilation. Characteristic UUIDs must not repeat within the same service.

Each Characteristic:

| Field | Description |
| --- | --- |
| `uuid` | Characteristic UUID (required) |
| `properties` | Array with elements `read`, `write`, `writeWithoutResponse`, `notify`, `indicate`; at least one; converted to standard BLE bits: read 0x02 / writeNoResponse 0x04 / write 0x08 / notify 0x10 / indicate 0x20 |
| `value` | Initial value, ValueSpec; defaults to empty bytes |
| `read` | Optional ValueSpec; re-evaluated on every read and updates the current value; when absent, read returns the current value (which may have been updated by the initial value, notify effects, or streams) |
| `descriptors` | Optional custom descriptor array: `{ uuid, value?: ValueSpec, readable?: true, writable?: false }`; does not include CCCD 0x2902 (CCCD continues to be synthesized automatically by SDK/bridge subscribe logic). Once declared, `discover` returns `descriptors: [{uuid, readable, writable}]` for the corresponding characteristic, and it can be read/written via optional WS ops (section 5) |

Read/write/subscribe permissions strictly follow properties:
- `read`: the characteristic must have `read`, otherwise error (e.g. `Characteristic is not readable`).
- `write`: `withResponse:true` requires `write`; `withResponse:false` requires `writeWithoutResponse`, otherwise `Unsupported write type` (same wording as existing Legacy error text).
- `subscribe`: the characteristic must have `notify` or `indicate`, otherwise error.
- Unknown service/characteristic: `Unknown characteristic` (same as existing WS semantics).

Current value rules (for understanding reads/notifications/rules):
- When a write succeeds, the written bytes are updated into the written characteristic's current value (even if no rule matched or only an ack was done).
- Rule `notify` and stream ticks update the target characteristic's current value; when the target is not subscribed, only the current value is updated and no event is sent; when subscribed, delivery is queued (chunking, notificationIntervalMs, unsubscribe cleanup see 3.3/3.4).
- `read` always preferentially re-evaluates the characteristic's `read` expression; when there is no `read`, the current value is returned. Thus "notify fixed bytes" does not overwrite a characteristic read value that has a dynamic `read`.

### 2.4 state and Concurrency

- `state` is a device-level JSON object (shared across all GATT connections of that device). Each run uses its own copy of state; reconnecting/a new link on the same device sees the current state of the running instance, not a reset to the Profile initial values; only stopping/restarting the Run returns to the initial state.
- Per-connection independent state: subscription set, started streams, behavior state (`whenState/nextState`), chunking/delay queues.
- Disconnect cleans up that link's streams, timers, and queues; it does not affect other links or device state already read by other links.
- Manual "Apply State" merges the given object into device state (top-level keys overwritten/added; keys not submitted are not deleted); the next stream tick/read uses the new values.

## 3. ValueSpec, Streams, and Rules

### 3.1 ValueSpec (Byte Output)

| Form | Example | Result |
| --- | --- | --- |
| Hex string | `"00 48"` | 2 bytes `00 48` |
| Text | `{ "text": "Demo" }` | UTF-8 bytes |
| Payload echo | `{ "payload": true }` | Complete raw bytes of the current triggering event (write); only allowed in rule `notify.value` (and hooks raw bytes); characteristic `value/read`, stream `value`, and descriptor `value` have no payload, and referencing it is rejected at compile time |
| Byte construction | `{ "bytes": [2, { "u8": "state.heartRate" }] }` | Concatenate bytes item by item |

`bytes` members:
- Integer `0..255`: writes one byte directly.
- `{ "u8": src, "offset"?: n }`: takes a 1-byte unsigned integer; integer values are written as 1 byte.
- `{ "u16le"|"u16be"|"u32le"|"u32be": src, "offset"?: n }`: takes the corresponding integer and writes 2/4 bytes; writes the corresponding width when outputting to a byte array.
- `{ "ascii": src, "offset"?: n, "length"?: m }`: when src is `state.*`, converts to an ASCII string; when src is `payload`, takes `length` bytes from `offset` (defaults to the end of payload) and writes them as ASCII; length must be sufficient.
- `src`: `"state.<key>"` (Round 3 supports `state.a.b` nesting), `"link.<key>"`, or `"payload"`. `payload` must be paired with `offset` to read integer fields (or sliced with ascii); out-of-bounds/type mismatches give clear errors.
- `{ "bytes": [...] }` may be nested inside byte construction (optional convenience, not required).

`state.<key>` values must be integers (numeric extraction) or strings convertible to ASCII (ascii). Insufficient width/overflow for integer output reports an error (e.g. `u8` outside 0..255).

### 3.2 Rule Scalars (Values of Rule `set`)

- JSON literals: numbers, strings, booleans, null, arrays/objects (written to state as-is).
- Integer extraction such as `{ "u8": "payload", "offset": 1 }`: writes the corresponding integer.
- `{ "ascii": "payload", "offset": 2, "length": 8 }`: writes the sliced ASCII string (strips trailing `\0`).
- `{ "state": "otherKey" }`: reads the current state value and copies it to the target key.
- `{ "u8": "state.foo" }`: reads a state integer.
- Relative arithmetic: `{ "add": <safe integer>, "mod"?: <positive safe integer>, "min"?: <safe integer>, "max"?: <safe integer> }` (Round 3 canonical form is `{ "$relative": { ... } }`; legacy `add` is still compatible). Reads the **target key's** current integer value `current` and computes `current + add`; when `mod` is configured, takes non-negative modulo of the result `((v % mod) + mod) % mod` (cannot be combined with min/max); otherwise clamps by optional `min`/`max` (requires min ≤ max). Missing target key/non-integer/out of safe integer range/invalid format reports an error. Only usable in rule `set` or stream `set` with a known target key; other contexts require providing current or report an error. **Reserved-key note**: an object is parsed as relative arithmetic whenever it has its own `add` key; legacy Profiles that need to write an ordinary JSON object containing an `add` key as a literal to state must avoid that key or wrap it in another structure.

Evaluation order of rule `set`: first evaluate all values in JSON key order (reading pre-application state; multi-key relative arithmetic is based on the pre-write state); if any item fails, the entire rule fails and state is not modified and no notifications are sent; after all evaluations succeed, state is written at once. The notification `value` is evaluated after the above state write (so it can reference the new state).

### 3.3 Streams (Device-Initiated Periodic Notifications)

```json
{
  "id": "heart-rate",
  "characteristic": "180D/2A37",
  "everyMs": 1000,
  "delayMs": 0,
  "start": "subscribe",
  "once": false,
  "set": { "count": { "add": 1, "mod": 256 } },
  "value": { "bytes": [0, { "u8": "state.heartRate" }] }
}
```

- `characteristic` uses the `"service/char"` shorthand (4/8/16/32/128-bit UUIDs all work, e.g. `"180D/2A37"`, `"FFF0/FFF1"`) or the two fields `serviceUuid + characteristicUuid` (if both are provided, they must agree). After parsing it is matched against a characteristic in GATT; if none exists, compilation fails. The notification target must have the `notify` or `indicate` property.
- `start`:
  - `"subscribe"` (default): starts the stream for a link when that link subscribes to the characteristic; stops and cleans up on unsubscribe. After subscribing, waits `delayMs` before sending the first frame, then sends once every `everyMs`. `delayMs:0` means sending in the next event loop after the subscribe result is emitted.
  - `"connect"`: starts when the link is established; only sends notifications when the target characteristic is subscribed (the timer may run while unsubscribed but does not deliver); unsubscribe does not stop it; disconnect stops it.
  - `"manual"`: does not start automatically; started by rule `startStreams`, stopped by `stopStreams` or disconnect.
- If the same stream id is already running on the same link, it is not started again; rule `startStreams` is idempotent for already-running streams; `stopStreams` is a no-op for streams not running.
- `once: true` (optional): the stream automatically stops after sending its first tick and no longer schedules the next one; default/false is a periodic stream. The normalized profile outputs `once` only when true.
- `set` (optional): before each tick, first evaluate all ScalarSpecs based on the **pre-tick state** (supporting 3.2 relative arithmetic); after all succeed, commit state (recording a `state.change` activity), then evaluate `value` with the **new state** and update the target characteristic's current value/notify; if any `set` or `value` evaluation fails, this tick's set, value update, and notification all take no effect, a `behavior.error` is recorded, and the stream stops (consistent with the existing cleanup on tick evaluation failure). An empty set is omitted in the normalized profile.
- Each tick is evaluated in the above order and updates the target characteristic's current value, then queues events for sending per `chunkSize`/`notificationIntervalMs` (when not subscribed, only the current value is updated and no event is sent). Multiple streams/notifications of one link are queued FIFO in trigger order; the queue limit remains 1 MiB per connection (exceeding it records `behavior.error` and does not affect the server).
- Unsubscribe (for subscribe-started streams), link disconnect, and driver.close clean up related timers and pending queues; pending timers for delayed notifications are also cancelled on unsubscribe; repeated start does not leak timers.

### 3.4 Rules (Write-Triggered Rules)

```json
{
  "name": "Set heart rate",
  "whenState": "ready",
  "nextState": "ready",
  "on": "write",
  "characteristic": "180D/2A39",
  "match": { "type": "hex", "value": "01 ?? **" },
  "set": { "heartRate": { "u8": "payload", "offset": 1 } },
  "delayMs": 0,
  "notify": [
    { "characteristic": "180D/2A37", "value": { "bytes": [0, { "u8": "state.heartRate" }] } }
  ],
  "startStreams": [],
  "stopStreams": [],
  "disconnect": false
}
```

- `on` defaults to `"write"`; Round 3 extends it to `write/read/subscribe/connect/disconnect`, see §8.2 for semantics and constraints. Write rules must provide `characteristic` (must be a characteristic supporting write/writeWithoutResponse; it does not need to be the same as the rule target).
- `match`:
  - Omitted or `{ "type": "any" }`: matches any non-empty/empty payload (the write payload only needs to stay within the write limit; an empty payload is allowed).
  - `{ "type": "hex", "value": "..." }`: reuses existing `compileHexMatch` — exact full-byte match, `??` ignores the specified byte, trailing `**` allows any tail; at least one fixed byte must remain; responses/matching are case-insensitive on Hex and ignore whitespace.
  - `{ "type": "text", "value": "GET_STATUS" }`: UTF-8 encoded and matched exactly on full bytes.
  - `{ "type": "json", "value": { ... } }`: parses the whole payload as a JSON object and matches all listed top-level fields (equality, deep comparison; extra fields allowed); non-object/invalid JSON does not match; an empty object is invalid. Semantics match existing Mock JSON rules.
- Rules are matched in array order; the first rule whose `whenState` is satisfied (any if not configured) and whose `match` hits executes, and later rules do not. On miss: the write still acks normally (unless driver-level validation fails), no notification/state change is produced, and a `behavior.miss` activity is recorded (including the triggering characteristic and payload length); a hit rule records `behavior.hit`, and behavior execution failure records `behavior.error` (all visible in traffic/history). Legacy mode continues to record `mock.hit`/`mock.miss`/`protocol.*`. The global activity order keeps results before related notification events.
- `set`: see 3.2; only after it succeeds does the same rule's `notify` take effect; state updates are visible to subsequent links/reads.
- `notify`: a single object or an array; target characteristic must have `notify` or `indicate`; `delayMs` can override rule-level delay (rule `delayMs` and notification `delayMs` add up); delays are managed by the scheduler and cancelled after disconnect; subsequent rules/notifications are not blocked during the delay.
- `startStreams` / `stopStreams`: applied in order to the current link after the rule hits; `disconnect:true` requests the server to disconnect the current link in the next event loop after the rule's immediate effects and zero-delay notifications are queued (records a `disconnected` event; optional capability, default false). If the rule also has unexpired delayed notifications/delayed chunks, they are cancelled with link cleanup (not sent after disconnect).
- A rule with neither `notify` nor `set` is a legal "silent/state-only/stream-control-only" rule.
- Round 3 supports conditionals `if`, time `now`, random `random`, `whenState`, etc. (see §8.4); for loops, encryption, or arbitrary scripts, keep using Legacy Packs or trusted Pack JS hooks (code registration only; no UI script upload).

### 3.5 JS hooks (Trusted Pack Extension Point)

Pack modules can provide hooks at compile time or runtime creation; in addition to code registration, local trusted Packs can now be loaded via CLI `--pack` or Electron Device library "Import Pack" (see [hooks / Pack loading entry points](hooks-and-packs.md)). The Device library does not provide online code editing/script upload; Packs execute arbitrary Node code in the main process/CLI, so only import trusted files:

```js
createDeviceRuntime(compiled, {
  hooks: {
    onConnect({ connectionId, state }) {},
    onSubscribe({ connectionId, characteristic, enabled, state }) {},
    onWrite({ connectionId, characteristic, characteristicKey, bytes, state }) {
      // characteristic is the display shorthand (standard 16-bit such as '180D/2A37', custom 128-bit as full uuid/uuid);
      // characteristicKey is always the canonical 128-bit key. May return effects; value may be a Buffer/Uint8Array/string.
      return { set: { heartRate: bytes[1] }, notify: [{ characteristic: '180D/2A37', value: Buffer.from([0, bytes[1]]) }] };
    },
    onRead({ connectionId, characteristic, state }) {
      // May return bytes (Buffer/Uint8Array/array/string), or { value?, set?, notify?, startStreams?, stopStreams?, disconnect? };
      // when value is omitted, falls back to the declarative read/current value; effects use the same atomic application path as onWrite and may trigger notifications.
      return {
        value: Buffer.from([7]),
        notify: [{ characteristic: '180D/2A37', value: Buffer.from([0, 7]) }],
      };
    },
    onDisconnect({ connectionId, state }) {}
  }
});
```

hooks run before declarative rules; after hooks return effects, matched declarative rules still execute (if both exist). A thrown hook error is recorded as a behavior error and does not crash the server.

- hooks must be synchronous functions (the runtime does not await return values); async/Promise return values are treated as invalid effects and logged as `behavior.error`.
- `onConnect`/`onSubscribe` effects and connect streams execute in the next event loop after the `connect` / `subscribe` result is emitted (never before the result); `onDisconnect` is called during link cleanup.
- Hook `notify` supports `Buffer/Uint8Array/string/integer array`; targets support `characteristic: "service/char"` or `serviceUuid + characteristicUuid`; `delayMs` 0–60000.
- When `onRead` returns an object: `value` is optional; other fields are handled as effects. When effects validation/application fails, no partial state/notification is produced, `behavior.error` is recorded, and the read value falls back to the declarative `read`/current value (same as when a hook throws). If the value returned successfully by `onRead` exists, it is updated and used as this read's result. If `value` is not given and `set` is present, the declarative read value for this read is computed from the current state before the effects commit; `set` then takes effect and is visible to the next read.
- Trusted Packs are registered via `compileDevice({ profile, hooks })` / `startSimulator({ device: { profile, hooks } })`, `simulator/pack-loader.mjs`'s `loadPackFile`/`loadPackSource`, or CLI `--pack` / Electron Device library "Import Pack"; built-in demo Packs are all declarative and do not use hooks. External Pack imports in Electron are session-scoped and read-only; they do not write `devices.json`.

## 4. Optional GATT Capabilities (Defaults = Current Behavior)

All `options` in a Profile may be omitted:

| Field | Default | Values / Behavior |
| --- | --- | --- |
| `mtu` | `null` | `null` or 23–517; when set and `maxWriteLength` is not explicitly provided, the effective single-write limit = `min(512, mtu - 3)`. The generic `connect` result includes this value (null means unconfigured); Android `requestMtu` may obtain the granted value via optional `mtu.request` and update that link's mtu/chunkLimit (total writeLimit unchanged, see §8.6); no real ATT MTU exchange is performed |
| `maxWriteLength` | `null` | `null` or 1–8192; total upper limit for a single complete value (default 512). When explicitly >512, a total value ≤8192 can be written in one block or via `offset/final` chunks (Round 3; see §8.6); not real GATT prepare/execute segmentation |
| `indicationAck` | `false` | Enables ack flow control only for **indicate-only** (has indicate, no notify) characteristics' automatic/manual notifications: events carry `notificationId`/`ackRequired:true` and the whole value is sent as a single event; subsequent notifications on the same link are held until the client sends `indication.ack` (with the corresponding notificationId); unsubscribing the characteristic or stopping its stream via `stopStreams` clears the corresponding pending ack and releases other queued notifications. When disabled by default, indicate characteristics are sent as ordinary notification events, chunked by `chunkSize` and without ack fields. iOS/Android SDKs already map automatic acks |
| `pairing` | `"none"` | `"none"`: no pairing check; `"required"`: after link establishment the link is unpaired, and read/write/subscribe/descriptor operations return error `Link is not paired` until the client sends the optional WS `pair`. iOS/Android SDKs automatically send `pair` and retry once upon first encountering this error (simulating the system pairing handshake); only the app-visible gate is simulated — **not real SMP/link encryption/system pairing UI/real system bond advertising** (for Android Mock BONDING/BONDED advertising see §8.1/Android README) |
| `descriptors` (characteristic level) | Not declared | See 2.3; by default there are no custom descriptors and `discover` does not output a `descriptors` field (shape matches existing v1); custom descriptors may not declare CCCD `0x2902` (synthesized by SDK/bridge). iOS/Android SDKs now parse and read/write declared descriptors |

Additional constraints:
- With default configuration, generic device writes >512 still return `Invalid value` from the server (preserving existing behavior); when a smaller limit is configured, exceeding it returns `Value exceeds write limit (N bytes)`. When `maxWriteLength > 512` is explicitly configured, the WS layer allows complete values/chunks up to `max(512, writeLimit)` through, and the runtime validates against the configured limit; Legacy/Echo remain fixed at 512. Round 3 chunks by chunkLimit when mtu is known, see §8.6; not real ATT segmentation.
- Write limit validation occurs after base64/property validation and before the write ack; it does not produce partial state or notifications.
- The pairing gate only applies to the generic device driver; Legacy mode is unaffected.
- Native SDK mapping (this round): iOS/Android automatically handle pair retry, indication.ack, descriptor read/write, broadcast manufacturerData/serviceData/txPower, connect `maxWriteLength`, and Android requestMtu; old WS clients can still ignore new fields and stay compatible with default-off configuration. `appearance` has no standard ScanRecord API: not exposed on iOS; Android Mock extends `getAppearance()`/`getRawManufacturerData()` (non-standard android.jar methods); WS `scan.result` always carries the field. Real system bond advertising, SMP/link encryption are not simulated.
- The "indicate" property itself is not an optional switch: the Broker delivers it per the standard property bit; indicationAck only controls whether to wait for an ack.
- Round 3 implements GATT status code `gattStatus`, characteristic faults, and write rule fail (see §8.1); error results still keep `ok:false, error:string` and may include `gattStatus`.

## 5. Optional Extended WS Operations

All operations use the existing frames: `{"v":1,"kind":"request","id":"...","op":"...",...}`, success returns `{kind:"result", id, ok:true, ...}`, failure is `ok:false, error:string` (Round 3 may include optional `gattStatus`); results precede related events. Old clients ignore unknown event fields; new operations only take effect when the client actively sends them.

| op | Request fields | Success result | Description |
| --- | --- | --- | --- |
| `pair` | `connectionId` | `{}` | Marks the current link as paired when `pairing:"required"`; no effect under other configurations but returns ok |
| `descriptor.read` | `connectionId, serviceUuid, characteristicUuid, descriptorUuid` | `{ value }` | Reads a declared custom descriptor on the characteristic, returning Base64 bytes |
| `descriptor.write` | same as above + `value` (Base64) | `{}` | Writes a writable descriptor (updates the current value if writable; read-only returns an error) |
| `indication.ack` | `connectionId, serviceUuid, characteristicUuid, notificationId` | `{}` | Acknowledges the specified pending indication; `notificationId` is required; missing/mismatched/no pending item returns an error |
| `mtu.request` | `connectionId, mtu` (23–517 integer) | `{ mtu, maxWriteLength }` | Returns granted `min(requested, options.mtu ?? 517)` and the total writeLimit, and updates that link's mtu/chunkLimit (see §8.6); no real ATT MTU exchange (Android `requestMtu` maps to this op) |

Generic `connect` success result includes `{ maxWriteLength, mtu }` (old fields/old client compatible); Legacy still returns an empty result. iOS/Android SDKs read `maxWriteLength` as the write limit/max write length.

Event example when `indicationAck` is enabled (only for indicate-only characteristics):

```json
{"v":1,"kind":"event","event":"notification","connectionId":"link","serviceUuid":"...","characteristicUuid":"...","value":"...","notificationId":"ind-3","ackRequired":true}
```

When disabled by default, `notificationId`/`ackRequired` do not appear, and notifications remain chunked by `chunkSize`.

## 6. Persistence and Loading

- Custom Profiles are saved to `devices.json` in the same directory as `mock-rules.json`: `{ "version": 1, "profiles": [ ... ] }`.
- Each is validated on load; if any custom Profile is invalid or the file is corrupted: **no custom devices are enabled**, built-in devices remain available, and the Live workbench/Device library shows a warning. Saving uses atomic replacement after validation; failure does not change in-memory state.
- The independent Mock library specified by `--user-data-dir` isolates both `devices.json` and `mock-rules.json`.
- Built-in devices are read-only; copying as custom generates a new `custom.*` id and new `deviceId` to avoid identity conflicts with built-ins. Saving/deleting the currently running device is forbidden during a run (returns an error), while other devices can be edited; after stopping, it can be saved/deleted.

## 7. Known Boundaries (Round 2 Update)

- Real radio, HCI, SMP pairing/bonding/encryption, system pairing dialogs/bond advertisements, background BLE, HID/ANCS/system services, audio are out of scope.
- Application-layer long writes >512 bytes (≤8192) are supported for generic devices + iOS/Android SDK, but real GATT prepare/execute segmentation or real ATT MTU exchange is not simulated; default behavior remains a 512 limit, Legacy/Echo remain fixed at 512.
- Optional capabilities are compatible with old WS v1/SDK when disabled by default; iOS/Android SDKs already map pair auto-retry, indication auto-ack, descriptor read/write, manufacturerData/serviceData/txPower, and write limit; appearance is exposed via WS only; system bond advertising is not simulated.
- `pairing:"required"` is only a business gate state; SDK automatic pair retry is a Mock handshake, not real SMP; real link encryption/system dialogs cannot be simulated by WS v1.
- Optional WS extended operations (pair/descriptor.*/indication.ack/mtu.request) are implemented only in the device-mode driver; Legacy/ECHO drivers return unsupported errors and keep old behavior.
- Round 3 adds GATT status codes/faults, multi-device concurrency, declarative triggers/expressions, UI template insertion; still out of scope: real radio/SMP, real ATT segmentation, graphical behavior editor, Device library UI executing uploaded arbitrary JS. For complex encryption/dynamic protocols use Legacy Packs or trusted Pack hooks.

## 8. Round 3 Extensions (P0–P2, 2026-12-22)

> This section describes the latest semantics and covers Round 3 changes not included above; where it conflicts with earlier descriptions, this section prevails.

### 8.1 GATT Status Codes, faults, and Write Rule fail

- WS failure results may carry optional `gattStatus` (1–255): `{kind:"result",id,ok:false,error,gattStatus}`; old result shapes/error text are preserved. Common mappings: unknown characteristic/descriptor 0x0A, not readable 0x02, not writable/unsupported subscribe 0x03, not paired 0x05, write over limit/invalid value 0x0D, invalid offset 0x07.
- Characteristic optional `faults`: `{ read|write|subscribe|descriptorRead|descriptorWrite: 1..255 | { status, times?, message? } }`; `times` omitted = persistent, otherwise counted per link and recovers to success after exhaustion; `message` omitted is `GATT error 0xNN`. When a fault hits, the corresponding operation returns `gattStatus` with no state/notification side effects; descriptor-level faults apply to all descriptors of that characteristic.
- Rule optional `fail: { status, message? }` (only for `on:"write"`, mutually exclusive with set/notify/startStreams/stopStreams/disconnect/nextState/delayMs and other effects): a matching fail rule returns `gattStatus` before the write reply; `whenState` still applies. Characteristic-level write faults are consumed in the prepare phase (first block at offset=0); fail rules take precedence over characteristic faults.
- Android callback `status` and iOS `BLE2WiFiError.gattStatus` both map this value (defaults remain Android 257 / iOS nil); `Link is not paired` automatic pair retry recognizes both text and 0x05.
- Rule order: all rules (including fail) follow the array-order first-hit (`whenState`+`match`) semantics; `checkWrite` only checks the first matching write rule: if it has `fail`, reject before replying; otherwise stop scanning and let `applyRules` execute that rule; later fail rules cannot take effect out of order.
- Write validation order (Round 3 refinement): the server first calls `checkWrite` (invalid base64 falls back immediately; then paired/unknown characteristic/write type checks; blocks exceeding chunkLimit/writeLimit skip fail determination; the final merged payload determines fail), then executes server `validValue` (`Invalid value` 0x0D) and `prepareWrite` (write limit/chunkLimit/offset/faults). Therefore, valid base64 that is too long and also has an unknown characteristic or wrong write type may first get 0x0A/0x03 instead of the old 0x0D; other old error text/order remain unchanged.

### 8.2 Rule Triggers (`on`)

- `on` supports `write` (default), `read`, `subscribe`, `connect`, `disconnect`. read/subscribe must provide characteristic; connect/disconnect forbid characteristic; `match` is allowed only for write (other triggers omit it or use `{type:"any"}`); non-write rules' set/notify must not reference payload.
- Timing: `read` runs after this read value/hook completes (rule state changes affect the next read, not this return value); `subscribe` only when `enabled:true` and after subscription takes effect/hook; `connect` executes synchronously after link creation (earlier than 0ms onConnect hook); `disconnect` executes first in cleanup (ignores disconnect effect to prevent recursion; notify/startStreams do not leak).
- All triggers still support `whenState/nextState`, `set`, `notify` (with optional delayMs), `startStreams`, `stopStreams`, `disconnect`, `delayMs`.

### 8.3 Per-Connection linkState and Nested Paths

- Top-level optional `linkState: { ... }` initial object; cloned independently per link, reset on reconnect. Sources `link.<key>` (nested paths supported) read linkState; rule/stream/hook `set` targets starting with `link.` write linkState, others write shared state. Device state top-level keys may not start with `link.` (compile rejects).
- `state.a.b` sources, set targets, and `setState` all support nested dot paths; missing fields/non-object intermediate segments report errors; paths reject empty segments and `__proto__/constructor/prototype`.
- `stateSnapshot()` only includes device state; `linkStateSnapshot(linkToken)` returns that link's state (`{}` when disconnected/nonexistent); hook events keep `state` and add `linkState`.

### 8.4 New ScalarSpec/ValueSpec Types and Expressions

- Numeric ops extended: `i8,i16le,i16be,i32le,i32be,f32le,f32be,f64le,f64be` (ValueSpec byte items and ScalarSpec; payload/state/link sources; signed/finite float validation; encoded by width on write-back).
- ScalarSpec bitfields: `{ bits: "state.a.b" | "link.x" | "payload", offset?: n, bitOffset?: 0..7, width: 1..32 }`; payload requires offset; little-endian byte read then right-shift and mask; extraction only.
- Conditionals: `{ if: { state|link: "key", equals|notEquals|gt|gte|lt|lte: value }, then: ScalarSpec, else: ScalarSpec }`; then/else required, equals is deep comparison, numeric comparisons require finite numbers.
- Time: `{ now: true, offset?: int, mod?: positive int }`, uses scheduler current milliseconds (clock injectable); add offset first then modulo. Random: `{ random: { min, max } }`, closed interval safe integers; uses runtime deterministic PRNG (seed priority hostOptions.randomSeed > options.randomSeed > fixed default), reproducible with the same seed.
- Canonical relative arithmetic: `{ $relative: { add, mod?, min?, max? } }`; legacy `{ add, mod?, min?, max? }` remains compatible.
- `evaluateValue`/`evaluateScalar` context: `{state, linkState, payload, current, now, random}`; only write events have payload.

### 8.5 Descriptor Dynamic Behavior and hooks

- descriptor optional `read` ValueSpec (no payload); on read, evaluate the read spec, otherwise return the current descriptor value; writes still update the current value.
- New hooks `onDescriptorRead(event)` / `onDescriptorWrite(event)`: event contains connectionId/linkToken/characteristic/descriptorUuid/value(Base64)/bytes(Buffer)/state/linkState; may return effects (`onDescriptorRead` supports a `value` override); shares the same atomic validation/commit as existing hooks; errors record `behavior.error` and fall back to declarative behavior. Descriptor faults are consumed before the hook.
- Existing hook events add `linkState`; onRead/onWrite/onSubscribe/onConnect/onDisconnect keep their old fields.

### 8.6 MTU, Fragmented Writes, and SDK Auto-Fragmentation

- `requestMtu` now updates **that link's** mtu; `writeLimit` remains the total upper limit for a single complete value. `chunkLimit = link.mtu != null ? min(link.mtu - 3, writeLimit) : writeLimit`. The connect result's `mtu` is still `options.mtu ?? null`; when mtu is not requested/configured, the old single-block path is preserved.
- `write` adds optional `offset` (default 0) and `final` (default true): chunks accumulate; only after the final chunk is merged are setCurrent/hooks/rules triggered (rules/hooks see the complete payload); intermediate blocks only return ok, but each non-final chunk also validates accumulated length: once it exceeds writeLimit, immediately return 0x0D `Value exceeds write limit (N bytes)` and clear pending, no longer waiting for final, and the pending buffer cannot grow without bound. A single block exceeding chunkLimit → 0x0D `Value exceeds MTU payload (N bytes)`; out-of-order offset → 0x07 `Invalid offset` and clear pending; disconnect/close clears pending. faults.write is consumed only at offset=0; fail rules judge fragmented writes on the merged payload at final.
- iOS/Android SDKs automatically fragment sequentially (with offset/final) when `mtu != null` and value > chunkLimit, invoking the app callback only once on final success/failure (withResponse/both writeTypes); intermediate chunks do not callback; each chunk keeps pairing auto-retry and gattStatus passthrough. When mtu is unknown, no fragmentation.
- SDK write queues: Android serializes writes FIFO per Gatt, iOS per peripheral (single-block/fragmented unified queue); while the previous write is unfinished, new writes are queued without interleaving offsets; disconnecting clears the queue without callbacks.
- Real ATT MTU exchange / GATT prepare-execute are still not implemented; this is application-layer fragmentation semantics, and default Profile old behavior is preserved.

### 8.7 Scan Filters and scan.stopped

- `scan.start` adds optional filters (ANDed with `serviceUuids`; all matched independently per device): `namePrefix` (non-empty ≤64), `manufacturerData` (Hex prefix match), `serviceData` (`[{uuid,hex}]` each item exact match), `emitStopped` (boolean, default false). Old `serviceUuids` any-of semantics preserved.
- `scan.stop` sends `event:"scan.stopped"` (`{scanId}`) after the reply only when `emitStopped:true` and scanId matches; old requests produce no new event. Invalid filters return `Invalid scan` (no gattStatus).

### 8.8 Schema, lint, and Multi-Device

- Added `simulator/device-profile-v3.schema.json` (JSON Schema 2020-12, covering Round 3 fields) and `simulator/schema.test.mjs` (ajv 7 tests); `compileProfile` remains the authoritative validator (cross-field constraints are checked by it).
- `npm run check`: `node --check` + electron/simulator ESLint (`eslint.config.mjs`); `npm run check:tests` then runs both packages' node tests; root `package.json` is the new entry point.
- Multi-device: server supports `startSimulator({devices:[...]})` (generic multi), scan returns multiple `scan.result`s, connect routes by deviceId/address, each link has its own driver/state; `server.deviceStates()` / `setState(patch, deviceId)`; bridge snapshot adds `activeDevices`/`deviceStates`/`multiDevice` (preserving `activeDevice`/`deviceState` first-device compatibility); UI Live workbench adds multi-device mode multi-select, per-device state editing, and disables the manual notification form with multiple devices (backend retains per-link routing capability).

### 8.9 JSON DeviceProfile Onboarding (Path A)

- **Tutorial**: [custom-protocol-guide.md](custom-protocol-guide.md); **importable example**: [examples/custom-device/device-profile.json](../examples/custom-device/device-profile.json) + [README](../examples/custom-device/README.md) + `smoke.mjs` (14 checks).
- **CLI**: `simulator/serve-profile.mjs` supports `--profile` (repeatable = multiple devices), `--host`, `--port` (0 = random port), `--token`, `--check`, `--lang`, `--help`; root `npm run serve -- ...`, `npm run example:custom-device`. `--check` only parses/compiles for validation; a non-loopback host without a token auto-generates and prints one. Output is English by default; `--lang zh-CN` or `BLE2WIFI_LANG=zh-CN` selects Chinese messages while Profile names and data stay English.
- **Device library validation**: "Validate JSON" now calls backend `bridge.validateDevice(profile)` (`compileDeviceProfile`), returning service/characteristic counts or full compile errors; it does not save or modify the draft.

### 8.10 Remaining Boundaries (After Round 3)

- Real RF/HCI, SMP/link encryption, system pairing dialogs/Android system bond advertising (Mock approximates with BONDING/BONDED advertising and a proxy receiver), real ATT MTU exchange, GATT prepare/execute segmentation, background BLE/HID/ANCS/audio are still not simulated.
- Multi-device UI manual notifications are disabled; the Device library page run lock only visually locks the first device (the backend intercepts all running devices); Windows/Linux Electron native e2e unverified.
- Large files (BridgeBle.java, device.mjs, bridge.mjs) are not split; no TypeScript/JSDoc typecheck; lint only JS/ESM.
