# BLE2WiFi protocol v1

> **English** | [简体中文](README.zh-CN.md)

The phone is a WebSocket client. The Electron main process and the standalone
simulator serve the same protocol on `/ble`. One socket can carry one active scan
and multiple GATT links. Electron LAN listeners require `Authorization: Bearer <token>`
in the WebSocket upgrade; browser-origin requests are not accepted.
Use text JSON messages (64 KiB max); bytes are standard padded Base64. To run JSON DeviceProfile files headlessly, use `npm run serve -- --profile <file.json>` (`simulator/serve-profile.mjs`, repeatable for multiple devices, `--check` to validate only); see [docs/custom-protocol-guide.md](../docs/custom-protocol-guide.md). UUIDs are
lowercase canonical 128-bit UUIDs on the wire; Bluetooth SIG short UUIDs expand
into the Bluetooth base UUID. Addresses are synthetic uppercase MAC strings, not
radio identities. The fixture advertises service `FFF0` and characteristic `FFF1`.
The VCI project examples use that same service, with writes on `FFF2`,
notifications on `FFF1`, and a notification fragment size of 20 bytes.

> **CLI language**: `simulator/serve-profile.mjs`, `simulator/capture-cli.mjs`,
> `scripts/real-device-preflight.mjs`, `scripts/sdk-selfcheck.mjs` and `scripts/check.mjs`
> output English by default. The CLIs accept `--lang en|zh-CN` (or `--lang=zh-CN`) and honor
> `BLE2WIFI_LANG=zh-CN`; `scripts/check.mjs` honors `BLE2WIFI_LANG`. Unsupported values are
> rejected with an `Unsupported language` or `Invalid BLE2WIFI_LANG value` error (for example,
> `serve-profile.mjs --lang fr` exits with code 2). Protocol and data names (fixtures, example
> profiles, projects and built-in devices) stay as declared/stored and are not translated.

Two kinds of server-side devices share this same v1 protocol:

- **Legacy project / Echo** (unchanged): one advertised service, write/notification
  channels, configurable frame layout, rule/scenario engine and optional ECU/Thinkcar
  behaviors. Project codecs reassemble and validate complete frames, match their
  bodies and encode responses; mobile SDKs never add or remove application framing.
  See [body-only project configuration](PROJECTS.md).
- **Generic device** (v3 DeviceProfile, see [docs/device-profile-v3.md](../docs/device-profile-v3.md)):
  one simulated peripheral with multiple GATT services/characteristics, per-characteristic
  current values, dynamic reads, notifications/indications, subscriptions, declarative
  streams/rules and optional trusted-pack hooks. A server can now host multiple generic
  devices via `startSimulator({devices:[...]})`; `scan.result` is emitted per matching
  device and `connect` routes by `deviceId` or `address`. Single-device and legacy
  behavior is unchanged. `scan.start.serviceUuids` matches when any advertised
  service UUID matches; empty matches all.

The WebSocket `value` always contains original GATT bytes. A GATT write stays within
512 bytes while a complete application frame can span multiple writes. The default
generic-device behavior is identical to the existing v1 shapes: `discover` returns
`services[].characteristics[].{uuid,properties}`, `scan.result` returns only
`scanId, deviceId, address, name, rssi, serviceUuids`, and `notification` events have
no extra fields. Optional capability fields/ops below only appear when explicitly
enabled or declared in the Profile.

Every client operation has `{"v":1,"kind":"request","id":"<unique>","op":"..."}`.
The response is `{"v":1,"kind":"result","id":"<same>","ok":true}` (plus result
fields), or `ok:false` with a string `error`. Send the success result before
related events. Unsolicited messages use `{"v":1,"kind":"event","event":"..."}`.

| Op | Extra request fields | Success payload / events |
| --- | --- | --- |
| `scan.start` | `scanId`, `serviceUuids` (any match; empty = all) | `scan.result` events with `scanId`, `deviceId` (UUID), `address`, `name`, `rssi`, `serviceUuids`; generic devices may additionally include configured `manufacturerData`, `serviceData`, `txPower`, `appearance`, `advertiseFlags` and `serviceSolicitationUuids` |
| `scan.stop` | `scanId` | Stops that scan |
| `connect` | `connectionId`, `deviceId` or `address` | Opens the link |
| `disconnect` | `connectionId` | Closes the link |
| `discover` | `connectionId` | `services`: `[{uuid,characteristics:[{uuid,properties}]}]`; generic characteristics with declared custom descriptors also include `descriptors: [{uuid,readable,writable}]` |
| `read` | `connectionId`, `serviceUuid`, `characteristicUuid` | `value` (Base64) |
| `write` | Same as `read`, plus `value`, `withResponse`; optional `offset` (default 0) and `final` (default true) for chunked long writes | Acknowledges the RPC even for BLE write-without-response; only the final chunk applies hooks/rules |
| `subscribe` | Same as `read`, plus `enabled` | `notification` events with `connectionId`, `serviceUuid`, `characteristicUuid`, `value`; generic indication with `indicationAck` also carries `notificationId`/`ackRequired` (see below) |

`properties` uses the standard BLE characteristic property bits (read `0x02`,
write without response `0x04`, write `0x08`, notify `0x10`, indicate `0x20`).
Service UUIDs must be unique per peripheral; characteristic UUIDs must be unique
within their service. A new scan or connection uses a new ID; late messages from
previous IDs are ignored. Socket closure invalidates all live scans and links.
There is no implicit GATT replay or radio fallback. Reconnect and rediscover
explicitly. Remote link loss can be sent as `disconnected` with `connectionId`.
V1 keeps `connect` accepting either `deviceId` or `address`, and a single socket may
hold multiple GATT links to the same simulated device (up to 16); `connectionId`
values are scoped per WebSocket session. Generic devices can also emit
`disconnected` from a write rule (`disconnect:true`) after queued immediate effects.

Generic-device errors keep the v1 shape `{ok:false, error:"..."}` and may additionally
include optional `gattStatus` (1–255) when the driver has a GATT/ATT status (see Round 3
below); legacy results never add it. Common messages include `Unknown characteristic`,
`Characteristic is not readable`, `Unsupported write type`, `Characteristic does not
support notifications`, `Value exceeds write limit (N bytes)`, `Link is not paired` and
`Link is not subscribed`.

<a id="optional-extension-operations"></a>

## Optional extension operations

These operations are **additive and opt-in**; default Profiles remain compatible
with existing v1 clients. They are implemented by the generic-device driver only;
Legacy/Echo drivers return an unsupported-operation error. All use the same
`v:1` request/result/event framing, and result is still sent before related events.

The bundled iOS and Android SDKs now map these capabilities for target Apps:
descriptors are discovered/read/written through the native BLE-style API,
`indication.ack` is sent automatically after delivering the value, and a
`Link is not paired` failure triggers one automatic `pair` + retry (the Mock
equivalent of OS pairing). Raw WS clients can still use the operations directly.

| Op | Extra request fields | Success payload | Behavior |
| --- | --- | --- | --- |
| `pair` | `connectionId` | `{}` | Marks the link as paired when Profile option `pairing:"required"`; no effect when pairing is `"none"` |
| `descriptor.read` | `connectionId, serviceUuid, characteristicUuid, descriptorUuid` | `{ value }` (Base64) | Reads a declared custom descriptor; unknown → error, non-readable → error |
| `descriptor.write` | Same + `value` (Base64) | `{}` | Writes a declared writable descriptor; unknown/non-writable/invalid value → error |
| `indication.ack` | `connectionId, serviceUuid, characteristicUuid, notificationId` | `{}` | Acknowledges a pending indication when Profile option `indicationAck:true`; wrong/missing notificationId or no pending → error |
| `mtu.request` | `connectionId, mtu` (integer 23–517) | `{ mtu, maxWriteLength }` | Returns granted `min(mtu, options.mtu ?? 517)`; updates this link's MTU and therefore its chunk limit; total write limit unchanged (see Round 3) |

Optional capability semantics (all default to current behavior):

- **Connect result extras** — Generic-device `connect` success additionally carries
  `{ maxWriteLength, mtu }` (`mtu` is `options.mtu` or null); Legacy and Echo
  results keep their original empty payload shape. Old clients ignore the extra
  fields; mapped SDKs use `maxWriteLength` for their write limit /
  `maximumWriteValueLength`.
- **Pairing gate** — `options.pairing:"required"`: a newly connected link is
  unpaired; `read`, `write`, `subscribe`, `descriptor.*` return
  `Link is not paired` until `pair`. Default `"none"` performs no check. The
  iOS/Android SDKs emulate an OS pairing handshake by automatically sending `pair`
  and retrying the original operation once on that error. This only models
  App-visible business gating; real SMP/link encryption, system pairing dialogs and
  Android system bond broadcasts are not simulated.
- **Write limits / chunked long write (Round 3)** — total value limit is still
  `writeLimit` (default 512; `maxWriteLength` 1–8192; when omitted and `options.mtu`
  is set, `min(512, mtu - 3)`). A link also has an MTU: `options.mtu ?? null`,
  updated by `mtu.request`; the per-chunk limit is
  `link.mtu != null ? min(link.mtu - 3, writeLimit) : writeLimit`. With an MTU set,
  values above the chunk limit must be sent as sequential `write` requests carrying
  `offset` and `final`; the runtime accumulates per link/characteristic, validates
  offsets (0x07 on mismatch) and applies hooks/rules only when the final chunk is
  committed. A single block above the chunk limit returns `Value exceeds MTU payload
  (N bytes)`; the cumulative total above `writeLimit` returns `Value exceeds write
  limit (N bytes)` immediately when a non-final fragment crosses the total limit
  (pending fragments are discarded, so it cannot grow past `writeLimit`). Without
  an MTU the old single-block path applies. iOS/Android
  SDKs split automatically when their known MTU makes a value exceed the chunk limit
  and only call the App callback once at the end. This is application-level
  fragmentation, not real ATT prepare/execute. Legacy/Echo writes remain capped at
  512. The iOS `maximumWriteValueLength(for:)` and Android write-limit check use the
  advertised `maxWriteLength`.
- **MTU visibility and chunking** — `connect` advertises configured MTU; Android
  `requestMtu(n)` maps to `mtu.request` (and `onMtuChanged`), while iOS has no
  public MTU-request API. The grant changes that link's chunk limit (not the total
  write limit); no real ATT MTU exchange occurs.
- **Indications / ack** — Profile characteristics may declare `indicate` (bit
  `0x20`) alongside or instead of `notify`. With default
  `indicationAck:false`, an indicate-only characteristic emits ordinary
  `notification` events without ack fields, chunked by `chunkSize`. With
  `indicationAck:true`, each notification to an indicate-only characteristic is
  sent as one whole-value event with `ackRequired:true` and a
  `notificationId:"ind-N"`; subsequent notifications on that link wait until the
  client sends `indication.ack` with the matching `notificationId`. Mapped SDKs
  deliver the value and automatically send the ack, so existing Apps can consume
  consecutive indications without code changes. Raw WS clients must ack manually.
- **Descriptors** — Characteristics may declare custom descriptors. If none are
  declared (default), `discover` has the original shape and CCCD 0x2902 is
  synthesized by the bridge/SDK; custom descriptors are exposed only when declared
  and use the optional descriptor ops above. Profile compilation rejects custom
  descriptor UUID `0x2902` because CCCD is reserved. Mapped SDKs expose declared
  descriptors through their native descriptor APIs (iOS follows CoreBluetooth lazy
  semantics: `descriptors` stays nil until `discoverDescriptors(for:)`; Android
  exposes them after service discovery) and preserve subscription via CCCD/subscribe.
- **Advertising extras** — `peripheral.manufacturerData` (Hex), `serviceData`
  (`[{uuid,hex}]`), `txPower`, `appearance`, `advertiseFlags` (0–255) and
  `serviceSolicitationUuids` (max 16 UUIDs, normalized to 128-bit) are emitted in
  `scan.result` only when configured. Mapped SDKs expose the first three through standard APIs
  (iOS advertisement keys; Android ScanRecord methods). For Android,
  `manufacturerData` is treated as raw BLE manufacturer data: the first two bytes
  are the little-endian company ID, the remainder is the company payload; iOS
  receives the full raw Data. `appearance` has no standard scan-record API on
  iOS (not exposed); Android additionally exposes Mock-only `getAppearance()` /
  `getRawManufacturerData()` helpers (not in android.jar), while WS
  `scan.result` always carries it. Android also synthesizes raw AD bytes from the
  structured fields (`advertiseFlags`, local name, service/solicitation UUIDs,
  txPower, appearance, service data, manufacturer data) for `ScanRecord.getBytes()`
  and `getAdvertisingDataMap()`; without configured `advertiseFlags` it uses
  `0x06` so existing profiles stay compatible.
- **Still outside this round** — real HCI/radio, SMP pairing/encryption, system
  pairing UI and real Android system bond broadcasts (Mock emits BONDING/BONDED via
  a proxy receiver), system HID/ANCS services, real ATT MTU negotiation, actual
  GATT prepare/execute long-write segmentation, Windows/Linux native e2e. See
  [docs/device-profile-v3.md](../docs/device-profile-v3.md),
  [docs/generic-completion-plan-round3.md](../docs/generic-completion-plan-round3.md) and
  [ACCEPTANCE.md](ACCEPTANCE.md).

## Round 3 protocol addendum (P0–P2, 2026-12-22)

- **Error results**: `{kind:"result",id,ok:false,error,gattStatus?}`. `gattStatus` is an integer 1–255, carried only by the generic-device driver for semantic errors/injected faults; success results and old error text are unchanged. Common values: 0x0A unknown attribute, 0x02 not readable, 0x03 not writable/unsupported, 0x05 not paired, 0x07 invalid offset, 0x0D invalid value/write over limit.
- **Characteristic faults** (Profile): `faults.read/write/subscribe/descriptorRead/descriptorWrite` is a status or `{status,times?,message?}`; omitting `times` = persistent, counted per link; on a hit the corresponding operation returns gattStatus and produces no state/notification side effects. **Write rule `fail`**: `{status,message?}` (write rules only, mutually exclusive with effects), rejecting before the write reply; `whenState` applies.
- **Fragmented write**: `write` may carry `offset` (default 0) and `final` (default true). Fragments accumulate per link+characteristic; intermediate chunks return only ok; the current value, hooks and rules are updated only after the final merge; a single chunk above chunkLimit → 0x0D `Value exceeds MTU payload (N bytes)`; cumulative above writeLimit → 0x0D `Value exceeds write limit (N bytes)`; non-contiguous offset → 0x07 `Invalid offset` and pending is cleared. `mtu.request` updates link.mtu (chunkLimit changes accordingly), while the total writeLimit stays unchanged.
- **Scan filtering**: `scan.start` adds optional `namePrefix` (≤64), `manufacturerData` (Hex prefix match), `serviceData` (`[{uuid,hex}]` exact), `emitStopped` (boolean). ANDed with `serviceUuids` (any-of within serviceUuids); invalid shapes return `Invalid scan` (no gattStatus). `scan.stop` sends `event:"scan.stopped"` (`{scanId}`) after the reply only when `emitStopped:true` and the scanId matches; old requests get no new event.
- **Multiple devices**: `startSimulator({devices:[...]})` (generic) hosts multiple devices on one server; `scan.start` emits `scan.result` for each matching device (same scanId); `connect` routes by deviceId or address; each link has an independent driver/state; `sessions().links[].deviceId` identifies the device; `server.deviceStates()` returns `{[deviceId]:state}`; `setState(patch, deviceId)` requires an id with multiple devices; single-device/legacy paths keep the old behavior. The bridge snapshot adds `activeDevices`, `deviceStates`, `multiDevice` (retaining `activeDevice`/`deviceState` for first-device compatibility); with multiple devices the UI disables the manual notification form (backend routing by link.deviceId still works).
- **Declarative capabilities beyond GATT status injection** (triggers `on`, `linkState`, descriptor `read`/hooks, new numeric types/`if`/`now`/`random`/`bits`, `$relative`) are described in [docs/device-profile-v3.md](../docs/device-profile-v3.md) §8.
