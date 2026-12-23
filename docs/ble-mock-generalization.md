# BLE2WiFi generic Bluetooth Mock refactor analysis

> **English** | [简体中文](ble-mock-generalization.zh-CN.md)

> **Language note (current runtime)**: CLI tools output English by default (`--lang zh-CN` or `BLE2WIFI_LANG=zh-CN` selects Simplified Chinese), and built-in device/example names are stored in English. Electron and the iOS Demo default to English with in-app Chinese switching. All counts, status and conclusions below remain the 2026-12-19 historical record.

> Analysis date: 2026-12-19. Scope: the current repository's iOS / Android bridge SDKs, WS protocol, simulator and Electron integration workbench; this round only produces analysis and a proposal, without modifying business code.
>
> Baseline verification: this round re-ran `simulator`'s `node --test` locally (48/48 passed) and `electron`'s `npm test` (57/57 passed). Swift SDK and Playwright UI tests were not re-run this time; for historical results see `protocol/ACCEPTANCE.md`.
>
> **Confirmed scope (added 2026-12-19)**: ① target band/watch Apps can all integrate the existing BLE2WiFi SDK/Hook; ② GATT enhancements such as indication acknowledgement, descriptors, MTU/long writes, pairing/encryption and advertising manufacturer data are "needed but optional parameters" and must have defaults when not configured; ③ one run simulates only one device, with no multi-device concurrency. This report has been converged accordingly; see 2.5, 2.6 and Section 5.
>
> **Implementation scope revision (governed by `docs/refactor-plan.md`)**: the final approach is to land "Legacy Pack native retention + new generic device library" in parallel. v2 VCI/Thinkcar/ECU configurations are **not converted** to v3 Profiles; the old project mode and old Mock management UI are kept as-is and connected to the unified WS service through the Legacy driver; new devices use v3 DeviceProfile and are managed in the new "Device library / Generic device simulation". Optional capabilities are implemented as "default = current behavior + optional WS extensions"; this round does not modify the mobile SDKs (current SDKs are directly compatible when defaults are off).

## Executive summary

1. **The current project is not a "generic Bluetooth Mock" but a "BLE GATT passthrough bridge + VCI/diagnostic protocol simulator".** The truly generic assets are the WS v1 protocol, the mobile GATT proxy SDKs, the configurable frame codec engine, the rule/scenario matcher and desktop history; the peripheral topology is fixed as "single peripheral, single service, write characteristic + notify characteristic", and device behavior is fixed in `project.mjs`, `thinkcar.mjs`, `ecu.mjs`.
2. **Generalization is not just adding a few UUID fields, but separating three layers: GATT peripheral model, optional frame protocol codec, pluggable device behavior.** Currently all three are mixed into `project` / `compileProject`; the recommendation is to center on a generic GATT runtime and demote VCI, Thinkcar, OBD/ELM327 to built-in `Pack`s instead of `if`s left in the core.
3. **The core chain stays unchanged: App ↔ mobile SDK ↔ WS v1 ↔ Mock Core.** For common band/watch basic GATT interactions (multiple services, independent read values, periodic notifications after subscription, control-point writes), this can be done **without changing the iOS/Android SDKs or WS v1**; indication acknowledgement, descriptors, MTU/long writes, pairing/encryption and advertising manufacturer data are **optional capabilities** whose defaults follow current behavior; only extend WS/SDK when the target App really uses them and the defaults are insufficient (see 2.6).
4. **Recommended: a "strangler" staged refactor rather than a rewrite or direct replacement.** First freeze existing behavior as a regression baseline → extract the generic core and driver interface (keeping the old `compileProject` facade) → demonstrate generic GATT and behavior with the Heart Rate Band (Standard GATT) example → migrate VCI/ECU/Thinkcar/Echo to Legacy Packs (old config/old UI kept as-is) → add the device library and generic device run mode, and add optional GATT capabilities on demand. One run serves only one device; no multi-device concurrency.
5. **There is no mature open-source project on GitHub that can directly replace this project, but there are several categories of high-value references.** The closest are application-layer BLE Mocks (CoreBluetoothMock, BLEmulator, ble-faker) and full protocol stacks (Bumble); Mockoon/WireMock are worth borrowing from for configuration, stateful scenarios and fault-injection product design. See Section 4.

---

## 1. Current project analysis

### 1.1 Real data flow

```text
iPhone / Android App
  │ calls the bridged CoreBluetooth / Android BluetoothGatt APIs
  ▼
BLE2WiFi mobile SDK (Central proxy; does not parse business protocols, only passes GATT bytes through)
  │ WS /ble: scan.start / connect / discover / read / write / subscribe
  ▼
Electron main-process bridge.mjs  or  standalone simulator/server.mjs
  │ selects one Project (peripheral + protocol + scenario + rules + optional ECU/Thinkcar)
  ▼
project.mjs: createProjectSession (one per GATT link)
  ├─ protocol.mjs: framing, length/sequence/checksum/escaping, streaming reassembly from field definitions
  ├─ scenario.mjs + mock.mjs: rule/sequence matching on the reassembled "command body"
  ├─ thinkcar.mjs / ecu.mjs / elm327.mjs: hard-coded dynamic handlers
  ├─ response re-framing → fragment queue → notification events
  └─ activity events → Electron history/traffic panel
```

The two runtime paths share `simulator/server.mjs`: the standalone CLI only provides Echo; Electron injects the compiled `project` through `electron/bridge.mjs`, and is responsible for the Mock library, import/export, listening and request history. This layer of reuse is itself reasonable.

### 1.2 Assets that are already generic and should be kept

| Asset | Current state and location | Assessment |
| --- | --- | --- |
| WS v1 protocol | `protocol/README.md:14-20`: scan/connect/discover/read/write/subscribe, result before event, Base64, 64 KiB limit, Bearer, Origin rejection | Generic and stable; should be frozen as the external contract |
| Mobile bridging | `ios/sdk/Sources/BLE2WiFi/{Central,Peripheral,Socket}.swift`, `android/sdk/runtime/.../BridgeBle.java`, `BridgeSocket.java` | Essentially a generic GATT Client proxy; sources have no VCI/Thinkcar dependencies; multiple links, array-based services, and per-characteristic read/write/subscribe already exist |
| Frame codec engine | `simulator/protocol.mjs`: ordered fields, length, uint/counters, XOR/SUM/CRC8/16/32, escaping, streaming framing, coalesced-packet/noise recovery; independent standard vectors and 72 configuration-group boundary tests | Generic and high quality; recommended to extract as-is into a Codec; but it solves "frames", not all BLE data formats |
| Rules and scenarios | `simulator/scenario.mjs`, `simulator/mock.mjs`: text/Hex/JSON, wildcards, strict order, state, delays, multiple responses, no-response, retries; TXT tooling import | Generic for "request-response command tables"; it is one built-in implementation of a generic behavior engine |
| Echo / raw bytes | `server.mjs` echo mode, Hex rules, manual notification | Can be kept as a simple built-in device/behavior template |
| Desktop infrastructure | single instance, atomic disk writes, import/export, draft/apply, request history, search, LAN token, Xcode integration files | High engineering quality; the problem lies in information architecture and the domain model, not this infrastructure |

### 1.3 Concrete bottlenecks for bands and watches

#### 1) The GATT model does not exist: only "single peripheral + single service + two channels"
- `server.mjs:22-29` builds the characteristic table directly from one `project`: one service, a write characteristic (write properties 4/8/12) and a notify characteristic (properties fixed at 18 = read + notify); write and notify are merged only when they have the same UUID.
- One listener starts only one peripheral; `scan.start` emits only one `scan.result` when the filter matches (`server.mjs:129-137`); `connect` recognizes only this one deviceId/address (`:143-158`).
- `discover` returns the same statically built service table (`server.mjs:166-174`). There are no independent characteristic values, read permissions or read callbacks; `read` returns `link.value` — the last fragment of the most recent write or notification fragment (`:151-154, :171, :191-193`), not the "current read value".
- Subscription is just a boolean on the link (`server.mjs:148`, `:173-175`), which cannot express "heart-rate characteristic subscribed, control point not subscribed"; responses can only go over the fixed `rx` characteristic.
- When `projectDevice()` is not configured, each start generates a random deviceId (`project.mjs:196-198`), the address is fixed at `02:00:00:00:00:01`, and RSSI is fixed at -42; this is insufficient for stable identity and reconnect recognition common to bands/watches (multi-device discovery is out of scope, but identity should still be stable).

**Real-world needs of bands/watches usually are:** multiple standard or custom services (e.g. 180D heart rate, 180F battery, 180A device information, FFF0 passthrough, 6E400001 Nordic UART, custom control points); each characteristic has independent read, write, notify/indicate; read values are computed; after subscription the device pushes periodically; writing a control point changes state or triggers notifications. The current model cannot express these.

#### 2) Behavior model is "receive request → look up table → reply"; lacks device-proactive behavior
- `createProjectMatcher` has fixed priority Thinkcar → ordinary rules → ECU (`project.mjs:53-77`); ordinary rules can only do exact/wildcard/JSON field matching on the "decoded command body", and responses can only be produced from a static Body list, request field mapping and counters.
- There are no lifecycle hooks such as `connect / subscribe / timer / disconnect`; no state variables, expressions, request echoing, arithmetic or user-defined logic.
- Proactive notifications have only two sources: fragmented sending after a reply, or the user manually clicking "Notify" in the desktop UI (`bridge.mjs:216-229`). There is no common device behavior like "report heart rate every second", "push current battery when subscribed", or "push with delay after write".
- Dynamic logic can only be written as code and wired into the core: Thinkcar's Audi parameters/keys are hard-coded in `thinkcar.mjs:4-15`, AES is in `thinkcar-aes.mjs`; ECU/ELM327 services, PIDs and AT command sets are hard-coded in `ecu.mjs`, `elm327.mjs`. Adding one connector or device protocol requires changing the engine, compilation entry, server, bridge, UI and tests at the same time.

#### 3) Multiple identities: "device = project = top-level rule group"
- The desktop has no independent Project entity. The v2 configuration is `{version, project, protocol, scenario, ecu, groups}`, and top-level mock groups override and bind projects through `projectSettings` (`compileDesktopMock` / `projectSettingsConfig` / `compileGroupSettings` in `electron/mock-text.mjs`); the "project selection" appears only when scoped groups exist (`bridge.mjs:16-29`).
- As a result, "rule library", "device configuration", "protocol configuration" and "run scenario" are mixed in one Mock management page; VCI/Thinkcar labels, default UUIDs, hint copy and protocol form mappings (`electron/ui/project.js:34-38`) occupy the main path.
- Even VCI semantics leak into the generic layer: `bridge.mjs:83-88` special-cases the `55aaf0f8 / 211802` prefix and generates a missing-License log; `bridge.mjs:31-32` stuffs ECU/Thinkcar fields into the project summary.
- Consequently, adding an ordinary band device first requires understanding the "VCI project/protocol/tooling group" model; the actual device definition, run configuration and rule list cannot be reused independently.

#### 4) Protocol and device are tightly bound
- One project has only one `codec`; when no protocol is explicitly given, ELM327 or raw is chosen automatically according to ECU format (`project.mjs:36`); ELM327 additionally forces frame tail and retry strategy (`:39-45`); Thinkcar forces a 7-byte VCI header and requires a Body limit (`thinkcar.mjs:26-32`).
- The problem is not "the frame engine is not generic", but the assumption that "all devices must go through the same framed-protocol pipeline". Standard GATT heart-rate/battery services have no common frame header; their "protocol" is the GATT characteristic value format. A generic model should allow devices to omit frame encoding/decoding and let the behavior layer interpret raw bytes directly; VCI/UART-like devices can then attach a Codec optionally.

#### 5) Capability boundaries and target-App prerequisites
- The current architecture only simulates **GATT Client APIs called by the App**: the App must integrate the BLE2WiFi SDK, or iOS/Android Hooks must redirect native calls to this WS link. It cannot intercept non-integrated third-party Apps, nor simulate system-level Bluetooth services.
- Not covered: real RF/HCI, scan timing and PHY, connection parameter negotiation, pairing/bonding/encryption, background execution, system-level HID/ANCS/AMS/notification mirroring, audio, OTA security flows, etc. If a band/watch depends on a vendor SDK, system pairing or encrypted links, first confirm whether its BLE interactions can be proxied by this SDK; otherwise that is a separate problem that "generalization" cannot incidentally solve.
- For descriptors, the existing WS v1 basically only synthesizes CCCD 0x2902 (Android side `BridgeBle.java:475-483`); indication and notification are both notification events in the bridge layer, with no indication acknowledgement semantics; the write limit is 512 bytes with no MTU negotiation/long write. This is enough for most custom band protocols but not for complete GATT semantics.

### 1.4 Choice among three options

| Option | Approach | Pros | Issues | Conclusion |
| --- | --- | --- | --- | --- |
| A. Extend the existing project.json | Add `services[]`, `characteristics[]`, `onTick` etc. to project, keep adding branches in `server.mjs` / `project.mjs` | Fastest for a short-term demo | Behavior remains hard-coded; config, UI and tests keep ballooning; another change is needed when the second device appears | Only suitable for temporary verification; not recommended as the target architecture |
| B. Generic GATT runtime + pluggable device behavior + legacy project compatibility layer | Extract `DeviceProfile / GattRuntime / BehaviorRuntime / Codec`; VCI/ECU/Thinkcar become Packs; old v2 projects adapt automatically | Truly generic; retains the existing SDK, WS protocol, protocol engine and test assets; incremental migration possible | Needs careful splitting and migration; short-term effort is larger than A | **Recommended** |
| C. Adopt an open-source project directly | Replace with Bumble / ble-faker / CoreBluetoothMock, etc. | Less simulator code to write | No project fits the existing WS + both SDKs + desktop workbench at once; most require changing App references or running on real RF/HCI; would lose the existing protocol engine and workbench assets | Reference only, not the core |

---

## 2. Target architecture

### 2.1 Layers and dependency direction

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│ Electron workbench (operations & orchestration only)                         │
│ Device library Profiles │ Behaviors/Rules │ Test trigger │ Run │ History     │
└───────────────┬──────────────────────────────────────────────────────────────┘
                │ Select a device / trigger a test / start a Run (immutable snapshot)
┌───────────────▼──────────────────────────────────────────────────────────────┐
│ Mock Core (generic part inside simulator)                                    │
│   Wire (WS v1 service, auth, connections/sessions)                           │
│   PeripheralRuntime (one device per Run; one context per link)               │
│        ├─ GattDatabase (multi-service/characteristics/descriptors)           │
│        ├─ Value & Subscription (per-characteristic value/subscription)       │
│        ├─ BehaviorRuntime (trigger → effects, transactional commit)          │
│        ├─ Scheduler (delays, periods, cancellation, virtual clock)           │
│        └─ Trace/History (GATT ops, behavior, state changes)                  │
│   Codec (optional): frame-layout / later payload encoding/decoding           │
└───────────────▲──────────────────────────────────────────────────────────────┘
                │ Depends only on Core public contracts
┌───────────────┴──────────────────────────────────────────────────────────────┐
│ Packs (device packs / templates)                                             │
│   legacy-vci (VCI frames + rule table + Thinkcar dynamic behavior)           │
│   obd-ecu (VCI / ELM327 + OBD ECU)                                           │
│   demo-heart-rate (180D/180F/180A + periodic notifications)                  │
│   demo-uart (FFF0 passthrough / UART frames)                                 │
└──────────────────────────────────────────────────────────────────────────────┘
```

Key constraints:

- **The Core does not import any Pack, and contains no business nouns such as `thinkcar / ecu / elm327 / vci`.** Guard this line with tests or dependency checks.
- **GATT is a first-class citizen; Codec is an optional plug-in.** Every GATT value is always raw bytes; `frame-layout` serves only VCI/UART devices that need framing, length and checksum; standard GATT services interpret bytes directly in the behavior layer.
- **Behavior only returns "effects"; it does not directly write to sockets or manipulate timers.** The runtime uniformly handles validation, queueing, delay, backpressure, cancellation and tracing; state commit and response preparation keep atomicity, continuing the existing reliable `prepare/commit` semantics.
- **Profile is data; behavior is code or rules.** Static GATT topology, initial values and advertising information go in JSON; simple devices use rule tables, complex devices use behavior modules; packs can be imported/exported.

### 2.2 Core domain model

#### DeviceProfile (suggested schemaVersion: 3)

- `identity`: stable `deviceId` (UUID), `address` (uppercase MAC, required by Android), optional `rssi`, advertising name.
- `advertise`: name, serviceUuids, rssi; can later be extended with manufacturerData/serviceData.
- `services[]`: `uuid`, `characteristics[]`; a characteristic includes `uuid`, standard property bits/aliases (read/write/writeWithoutResponse/notify/indicate), initial value, optional `behavior` binding, read/write permissions.
- `state`: device-level initial state; link-level state is managed separately by links.
- `behaviors[]`: rule sets or behavior module references; optional `codecs[]` and frame bindings.

#### Runtime objects

- **PeripheralRuntime**: represents the single simulated logical device in one Run (not one connection). Owns GattDatabase, device-level state and the behavior registry; creates a LinkContext for each WS link. It is confirmed that one run simulates only one device, so one Run creates only one PeripheralRuntime and no multi-device pool.
- **LinkContext**: stores each characteristic's current subscription, per-characteristic/per-link notification queues, timers and cancellation handles, and link-level state; on disconnect it automatically cleans up this link's timers.
- **BehaviorContext / Effects**: behavior only produces effects such as `respond / notify / indicate / setState / schedule / cancel / disconnect / log`. A write response must be acked before notifications are produced, preserving the existing "result before event" contract.
- **Scheduler**: uniformly supports `after`, `every`, cancellation and fragment intervals; an injectable virtual clock/seed makes delays, periods and random values testable. Currently `setTimeout/Date.now` are scattered everywhere; the generic side must converge them.
- **Run**: an immutable snapshot of one listening session (device, configuration, random seed/clock mode, etc.); history is bound to runId. The current history is per listener, which is a prototype.

#### Triggers and effects (conceptual interface, not final API)

| Trigger | Typical use | Behavior can return |
| --- | --- | --- |
| `connect` | Initialize link/device state, prepare with delay | setState, schedule (must not notify when unsubscribed) |
| `read(characteristic)` | Compute battery, current heart rate, device information | byte response |
| `write(characteristic, bytes)` | Parse control point, change state, trigger reply/notification | ack/error, setState, notify, schedule, disconnect |
| `subscribe / unsubscribe` | Start/stop periodic pushes, first-frame snapshot | schedule, cancel, notify |
| `timer` | Heart-rate changes, step count, battery drop, random drift | setState, notify, schedule |
| `disconnect` | Clean up link state | runtime automatically cancels this link's tasks |
| `manual` (UI/CLI) | Test injection: send notification, change state, simulate disconnect | same effects |

State scope must be explicit: `device` state is shared across connections (like a real device's battery), while `link` state is valid only for this connection (like the current subscription). VCI counters/scenarios/Thinkcar random numbers are currently independent per connection; keep them as link scope when migrating; band device-level sampling can use device scope. Notifications when unsubscribed are discarded by default (read values can still get the current state); rules can explicitly delay sending until after subscription.

### 2.3 What a "generic band" looks like (illustrative)

`profiles/demo-hr-band/device.json`:

```json
{
  "schemaVersion": 3,
  "id": "demo.hr-band",
  "name": "HR Band",
  "identity": { "deviceId": "0b7a4f8e-…-…", "address": "02:00:00:00:00:42", "rssi": -46 },
  "advertise": { "name": "HR-Band", "serviceUuids": ["180D", "180F", "180A"] },
  "state": { "heartRate": 72, "battery": 86 },
  "services": [
    { "uuid": "180D", "characteristics": [
      { "uuid": "2A37", "properties": ["notify"], "initial": "00 48" },
      { "uuid": "2A39", "properties": ["write"], "behavior": "controlPoint" }
    ]},
    { "uuid": "180F", "characteristics": [
      { "uuid": "2A19", "properties": ["read", "notify"], "value": "{{ u8(state.battery) }}" }
    ]},
    { "uuid": "180A", "characteristics": [
      { "uuid": "2A29", "properties": ["read"], "value": "DemoMed" }
    ]}
  ],
  "behaviorModules": ["behaviors/band.mjs"]
}
```

`behaviors/band.mjs` (illustrative):

```js
export default {
  onSubscribe({ characteristic, state, link }) {
    if (characteristic !== '180D/2A37') return;
    return link.every(1000, () => ({
      notify: { characteristic: '180D/2A37', value: encodeHeartRate(state.heartRate) },
    }));
  },
  onWrite({ characteristic, bytes, state }) {
    if (characteristic !== '180D/2A39') return;
    state.heartRate = bytes[0];
    return { ack: true };
  },
};
```

This way, what the App sees is an ordinary BLE peripheral: 3 services discovered, read 180A/180F, subscribe 2A37 to receive heart-rate notifications every second, write 2A39 to change heart rate; no VCI/protocol configuration is needed. Devices that need periodic pushes, state computation or manual injection do not need core code changes. Complex encryption/dynamic protocols use behavior modules; for example, Thinkcar can keep its own cryptography and state machine and just plug "which effects to return" into the unified runtime.

### 2.4 Positioning of Codec

- Keep the existing `protocol.mjs` ordered-field model as `codec/frame-layout`, and move the VCI / ELM327 presets to Packs; the checksum algorithms, streaming decoders and boundary tests are all reused.
- Rule tables support two views: "raw bytes" or "Codec-decoded Body": VCI rules continue to match Body; devices without a framing protocol match raw GATT values directly; behavior modules receive raw bytes and can call built-in field codec helpers (u8/u16le/ASCII/checksum, etc.).
- Add payload views (JSON, TLV, Protobuf, etc.) later on demand; do not first build a large all-encompassing DSL for "generality".

### 2.5 WS v1 and the mobile side: what need not change, what to address later

**MVP can leave the mobile side and WS v1 unchanged:**

- The existing `discover` is already `services[].characteristics[].{uuid, properties}`; read/write/subscribe requests carry serviceUuid + characteristicUuid; `notification` also carries both. Both SDKs already maintain multiple services and characteristics by UUID; the simulator just currently returns only one service.
- The server needs to move from "one `rx` + one `subscribed` boolean" to "per-characteristic values, properties, subscriptions"; this is a core change, not a protocol change. Subscriptions can be expressed with the existing `subscribe` service/characteristic.
- Read values: when receiving `read`, the server invokes behavior/computes the current value instead of returning `link.value`; for old projects keep the compatibility behavior "read falls back to the last notification fragment".
- **One device per run is confirmed**: `scan.result` always corresponds only to the single peripheral in this run; no multi-device concurrent scanning, device pool or "simultaneously simulate a watch + band". Multiple GATT links to the same device (current limit 16) are retained for multi-connection isolation, reconnect and automated testing; when a Run switches devices, the current listener is stopped first; no same-port hot switching.

**Do not stuff device business into the SDK for generalization:** the mobile side should remain a thin GATT Client proxy; it need not know about heart rate, VCI or Thinkcar.

**Optional GATT capabilities are confirmed as "needed, but optional with default parameters", not a prerequisite for the first generic MVP.** Defaults and the extension approach are in 2.6. General principle: add new capabilities as optional ops/events, or negotiate capability at connect; old clients ignore unknown events and reject v≠1 directly, so do not change the meanings of required v1 fields; first audit which APIs the target App actually calls, then decide enablement and implementation order.

**Non-protocol details that must be fixed first:** the Profile must provide a stable, reusable deviceId and address (not a random deviceId on each start); this is the basis for App reconnection, caching, automation scripts and desktop device recognition.

### 2.6 Optional GATT capabilities and defaults (confirmed: needed, but optional)

Confirmed scope: these capabilities need to be included in the generic model, but not every simulation must enable them; when the Profile does not configure these fields, defaults are used and behavior matches the current version, without requiring old App/SDK changes. **The first generic MVP (Phase 2) does only basic GATT; optional capabilities are implemented and accepted item by item in Phase 4 per the GATT APIs the target App actually uses**, but the Profile reserves optional configuration blocks from the first version so the schema need not be overturned later.

Design constraints:

- Defaults are defined centrally in the Profile's optional `options` (or `capabilities`), not scattered across behavior scripts; the validator fills defaults for each omitted field and makes them visible in the UI/docs.
- **When optional capabilities are not enabled, behavior must be equivalent to the existing WS v1**: existing field names, event order, Base64, property bits, UUIDs, write limits and error strings are unchanged; old projects also automatically use defaults after migration.
- Capabilities that need new WS ops/events or SDK mapping are separate optional extensions; capability detection/negotiation happens at connect, and old clients still use v1 when not enabled. Do not push all devices onto a mandatory new protocol version.
- Each capability must have tests for "off by default" and "after enabling"; default drift must not regress old Apps.

| Capability | Default / behavior when not configured (keeps current state) | Model and semantics after enabling | Impact on WS / SDK |
| --- | --- | --- | --- |
| **Indication and acknowledgement** | Only `notify` is supported; the SDK treats notifications/indications uniformly as value-update callbacks, with no acknowledgement semantics | The Profile can declare the `indicate` property and behavior can send indications; if the App only needs value callbacks, the existing `notification` event can carry it; if the App needs acknowledgement/flow control (e.g. `peripheralIsReady`, indication ack), the state machine must track pending acknowledgements | No change needed for value-only callbacks; when ack semantics are needed, add optional WS ack/event and map them in the iOS/Android SDKs |
| **Descriptor** | Only auto-synthesizes CCCD `0x2902` (current Android behavior; arbitrary descriptors not exposed) | The Profile can declare custom descriptors for characteristics (UUID, value, read/write permissions); behavior can respond to descriptor reads/writes | Needs optional WS descriptor read/write ops exposed in both SDKs; CCCD writes continue to map to the existing subscription logic. Implement only when the App actually accesses custom descriptors |
| **MTU / long write** | No MTU negotiation; the single GATT write limit remains 512 bytes; SDK `maximumWriteValueLength` is 512; notifications are fragmented by the Profile's `chunkSize` | The Profile can set `mtu` / `maxWriteLength`; the server validates writes and fragments notifications per config; behavior still sees only complete GATT values. If the App calls `requestMtu`, reads the maximum write length or performs long writes, the SDK returns the negotiated value and maps long writes | Simple ≤512 B writes need no change; `requestMtu`/long writes need optional WS ops and both SDKs; defaults must match the current 512/no-negotiation behavior |
| **Advertising extension data** | `scan.result` has only name, address, deviceId, rssi, serviceUuids; `scan.start` filters only by service UUID (same as current) | The Profile can declare manufacturerData, serviceData, txPower, appearance, etc.; `scan.result` appends these fields; extend scan filter conditions if necessary | Both ScanRecords currently parse only name/serviceUuids (iOS also assembles the advertisement from fields); need to extend both the WS result and SDK parsing; old structure preserved when disabled by default |
| **Pairing / encryption** | `pairing: none`: no binding or encryption required, no security state check | Simulate only **App-observable** bonding/encryption state (e.g. "must be bonded to write the control point", behavior rejecting unencrypted requests); real SMP, link encryption, Passkey/system pairing dialogs are not simulated through WS | If the App relies on real link encryption/system pairing UI, it may not be achievable through WS alone, and needs evaluation at the SDK/native Hook layer or switching to real devices; only pure business-layer state is suitable as optional Profile configuration |
| **Error injection and GATT status codes** | No injection, normal ack; errors are only the existing `{ok:false, error:"..."}` string | **Not implemented this round**, left as a later option; if implemented, Profile/behavior can declare delays, specific GATT error codes, failure disconnects, etc. | Later need new optional fields/ops and map status codes to CoreBluetooth/Android callbacks; the existing string error path remains compatible |

**Actual implementation (2026-12-19, in two rounds):** Round 1 ([refactor-plan.md](refactor-plan.md)) implemented the effective write limit for `mtu/maxWriteLength`, `indicationAck`, custom descriptors (`descriptor.read/write`), `pairing:"required"` (`pair` op) and advertising extensions (`scan.result`); Round 2 ([generic-completion-plan.md](generic-completion-plan.md)) mapped these capabilities into the iOS/Android SDKs (automatic pair retry, automatic indication ack, descriptor read/write, advertising extension parsing, maxWriteLength, Android `mtu.request`), extended `maxWriteLength` to 1–8192 and supported application-layer long writes (≤8192, one complete value per frame), and extended declarative expressiveness (stream once/set, relative `add`, onRead effects). For concrete field/flow details, refer to [device-profile-v3.md](device-profile-v3.md) and [ACCEPTANCE.md](../protocol/ACCEPTANCE.md). **Still not implemented**: GATT error-code/delay fault injection, real SMP/system pairing dialogs and Android bond broadcasts, real ATT MTU negotiation and GATT prepare/execute segmentation, multi-device concurrency; v1 string errors are still retained. Real SMP/system pairing is in no case a pure-WS Mock capability.

**Priority recommendation:** first complete basic multi-service/dynamic read/per-characteristic subscription/periodic notifications per 2.5; then, based on the target App's API usage list, pick 1–2 items from the table that are really needed (e.g. if it only uses indication value callbacks, do not extend ack yet; if it only uses ≤512 B writes, do not do MTU yet). If the target App clearly depends on real pairing encryption or custom descriptors, then evaluate SDK-side changes; do not drag these uncertainties into the core refactor.
---

## 3. Specific changes to make

### 3.1 Module mapping (target directories are indicative only)

```text
simulator/
  src/
    wire/        WS v1 frame validation, auth, connection management, op routing
    core/        DeviceProfile schema/loader, GattDatabase, PeripheralRuntime, LinkContext
    behavior/    rule-table compile/match, behavior module loading, trigger dispatch, effect execution
    scheduler/   delay/periodic/cancel, injectable clock and random source
    codec/       existing protocol.mjs extracted as frame-layout; payload helpers
    trace/       GATT/behavior/protocol events and history adapters
  packs/         legacy-vci, obd-ecu, demo-heart-rate, demo-uart
  server.mjs     composition root only: create registry, bind WS
electron/
  bridge.mjs     run orchestration: start Run, gateway, notification injection, history; business special-cases moved out
  mock-text.mjs  v2-compatible import/export + TXT tooling; v3 loading
  ui/            Devices / Runner / Behaviors / History
```

| Current file | Treatment | Notes |
| --- | --- | --- |
| `simulator/server.mjs` | Extract `wire/` and generic device routing; keep only the composition root | auth, Origin, 64 KiB, result before event, etc. stay unchanged; change to registry routing by deviceId/address, per-link per-characteristic state |
| `simulator/project.mjs` | Keep the old `compileProject` facade until migration completes; split internally into identity/device model and a legacy request-response adapter | Wrap `createProjectSession` as an old-style behavior backend; first ensure VCI/ECU/Thinkcar bytes are unchanged, then remove chunk by chunk |
| `simulator/protocol.mjs` | Extract as `codec/frame-layout`; move VCI/ELM327 presets and constraints into their own Packs | checksum algorithms/streaming decode/boundary tests move with the module; `vciBody`, `elm327` are no longer core presets |
| `simulator/mock.mjs` / `scenario.mjs` | Keep as the "rule table" implementation of the behavior engine; the match entry accepts both raw and decoded views | `when/nextState/delayMs/noResponse/retry` semantics preserved; new devices can also use rule tables for simple request-response |
| `simulator/thinkcar.mjs` / `thinkcar-aes.mjs` | Move into the `packs/legacy-vci` behavior module; parameters, keys and state machine move with the Pack | the core no longer contains Thinkcar constants, priority or VCI header validation; golden-vector tests retained |
| `simulator/ecu.mjs` / `elm327.mjs` | Move into `packs/obd-ecu`, registered as behavior + optional Codec | OBD/ELM remain built-in templates, not core engine branches |
| Echo logic / default device | Become the `demo-uart` (or `legacy-echo`) Pack | the old Echo flow should remain usable as the simplest regression case |
| `electron/bridge.mjs` | Remove VCI/Thinkcar fields, log special-cases and the "single project" assumption; change to Run management + generic trace | the `mock.miss` License special-case (83-88) moves to Pack trace decoration or is removed; manual notification changes to service/characteristic targets |
| `electron/mock-text.mjs` / `mock-storage.mjs` | Add v3 Profile/Pack loading; keep v2 import migration and TXT tooling parsing | Keep storage directory and file format compatible first; do not change product name/paths at the same time; parse failures do not enable partial configuration |
| `electron/ui/{index.html,app.js,mock.js,project.js,...}` | Split information architecture: device library, behavior editing, run console, history; VCI forms go into Pack-specific editing or advanced JSON | see 3.4; first build a minimal device list/GATT tree/run console UI, then move protocol forms |
| `ios/`, `android/` SDK | MVP unchanged; treat VCI-specific Demo and Thinkcar Swizzle as optional integration | Thinkcar native Hook / Xcode listener go into `packs/thinkcar` or an independent integration directory, not core dependencies |
| Docs/tests | `protocol/README.md` freezes v1; update `PROJECTS.md` / `ACCEPTANCE.md`; add v3 schema, migration and boundary tests | Do not describe the new architecture as "full BLE simulation"; state non-goals clearly |

### 3.2 Migration steps (recommended order)

**Phase 0 — Freeze the baseline (first, no behavior changes)**
- Freeze existing VCI typical requests/responses, Thinkcar golden interactions, ECU/ELM327 traces as regression cases; this round confirmed Node tests 48 + 57 pass — use them as the refactor gate first.
- Add architecture boundary tests: Core source must not reference `thinkcar/ecu/elm327/vci/THE_SPECIFIC...`; Packs may only depend on Core contracts.
- Treat WS v1 as an explicit external contract (already documented), and confirm refactoring will not change result/event order, Base64, UUID canonicalization, write ≤512, etc.

**Phase 1 — Only extract interfaces, no behavior changes**
- Extract `codec/frame-layout`, `behavior/rule-table`, `legacy request-response adapter`; add `HandlerRegistry` and attach Thinkcar/ECU as adapters.
- Keep `compileProject` as a facade, assembling the old behavior internally; the old `startSimulator({ project })` call remains usable.
- Enter the next step only after full regression is green; this phase does not touch the UI or remove any branches.

**Phase 2 — Generic core + two templates (first usable slice)**
- Implement DeviceProfile v3, GattDatabase/PeripheralRuntime, per-characteristic values and subscriptions, behavior triggers/effects/Scheduler, and stable deviceId/address.
- Make the server support "one running generic device" plus multi-service discover, dynamic read, per-characteristic subscribe, subscription/timed notifications; old project mode stays in parallel (via a feature branch or an internal legacy adapter).
- Add two templates: `demo-heart-rate` (covering standard multi-service, read, notifications, periods, write changing state) and `demo-uart` (covering raw bytes/frame Codec, rule tables, Echo).
- Minimal run UI: in the "Run console", choose a device/template and start, view the service tree and connections, and manually trigger notifications/change state. For now, existing Mock management can continue to serve legacy mode.
- **Acceptance**: using a WS test client + at least one real SDK/Demo (iOS simulator preferred), verify: scan → connect → discover 3 services → read 180A/180F → subscribe 2A37 to receive periodic heart rate → write 2A39 to change heart rate → notifications stop after disconnect/reconnect recovers; at the same time old VCI sample results are byte-for-byte unchanged. At this point the team can already be shown a "generic Bluetooth Mock".

**Phase 3 — Migrate existing devices to Legacy Packs, keeping old configs as-is**
- The existing engines of VCI/Thinkcar/ECU/ELM327/Echo become the internal implementation of **Legacy Packs**, connected to the new unified WS server by the `packs/legacy-vci.mjs` driver adapter; preserve priority (Thinkcar → explicit rules → ECU), per-connection independent state, whole-frame retry, silent rules shadowing ECU, etc.
- **Do not convert v2 configs to v3 Profiles**: `version:2` project JSON, rule groups, TXT tooling and `projectSettings` continue to be natively consumed by old project mode and old Mock management UI, avoiding high-risk data migration; v2 configs keep the original behavior byte-for-byte under Legacy Packs.
- Server and generic core no longer directly import `thinkcar/ecu/elm327/project`; VCI log decoration moves into the Legacy Pack and is called by the bridge. Old UI structure and flows remain; new capabilities are offered via the parallel device library/generic device mode.
- **Acceptance**: after importing the old `project-vci-example.json`, `project-dpu-can-example.json`, `project-thinkcar-example.json`, `project-ecu-vci-example.json`, `project-elm327-example.json`, behavior/log/byte results match the baseline; TXT tooling round-trip and old 25 UI tests pass.

**Phase 4 — Generic device library, device mode and optional capabilities**
- Add an independent **device library** page (built-in templates + custom Profile JSON editing/validation/GATT preview/save/delete/copy) and the workbench's **generic device simulation** mode; keep old Mock management and old pages.
- **No multi-device concurrency**: one device per run, `scan.result` returns only the current device; keep multiple GATT links to the same peripheral (limit 16) and link isolation. Stop the current Run before switching devices; do not introduce a multi-device registry, multi-port orchestration or "simultaneously simulate a watch + band".
- Implement optional capabilities per the 2.6 default model: mtu/maxWriteLength (default 512 write limit), indicationAck (default false), custom descriptors (default CCCD only), pairing (default none), advertising extension data (not present by default); capabilities requiring new WS operations are provided as optional ops (pair, descriptor.read/write, indication.ack), and when off by default do not change v1 fields/events/bytes. This round does not change the mobile SDKs; capabilities requiring client extension are clearly marked in docs.
- CLI/headless, recording-to-Profile, graphical behavior orchestration are out of this round's scope.

### 3.3 Division of labor between rule tables and behavior scripts

- **No-code first**: most band/sensor needs (static reads, control-point writes, periodic notifications after subscription, simple state) should be done with Profile + rules/templates, so testers can edit directly or copy from templates.
- **Code as an escape hatch**: logic such as Thinkcar's random numbers, AES, complex state machines and nested protocols goes into JS behavior modules; modules get only a restricted Context and return Effects, and cannot directly access Electron, the filesystem or sockets.
- **Security boundary**: locally built-in Packs are trusted; when importing third-party packs, behavior scripts should run in a Worker/subprocess with no file/network permissions by default, and the UI must clearly say "this pack contains executable behavior"; pure declarative Profiles need no code execution. Do not use Node `vm` as a security sandbox.
- **Do not build a DSL or node-graph editor first**: rule tables (existing form) + JS modules cover the needs first; once many similar behaviors turn out to be hard to express, extract common templates/small expressions. Graphical node orchestration is not the current bottleneck.

### 3.4 Desktop information architecture

The current "Mock management" simultaneously handles the rule library, device configuration, protocol forms and run selection, and is the most obvious obstacle to generalization. Suggested target navigation:

| Page | Responsibility | Key content |
| --- | --- | --- |
| **Integration workbench (Run console)** | Select and start simulation, observe/inject in real time | Simulation mode: VCI project (legacy) / generic device (new) / Echo; device mode selects one Profile; Endpoint/Token, connections and sessions, per-characteristic manual notification, device state JSON apply, live traffic |
| **Device library (new)** | Manage generic peripheral definitions | Built-in/custom device list; copy as custom, new template; Profile JSON edit and validate; GATT/behavior summary preview; save/delete; custom device persistence |
| **Mock management (Legacy compatible, retained)** | VCI/Thinkcar/ECU rules and original protocol configuration | All existing groups/command bodies/tooling/project protocol/try-match unchanged; consumed by Legacy Packs |
| **Request history** | Review | Reuse existing history and search; generic device mode adds behavior/state event views |

Device behavior is configured in the Profile JSON's `behavior.streams / rules`; this round does not add a separate "Behaviors/Rules" page, nor graphical orchestration. Old VCI protocol forms continue as Legacy-mode-specific editing; TXT/JSON tooling import is retained; anyone writing a heart-rate band is not required to first understand "command-body projects".

### 3.5 Test and acceptance supplements

- Generic runtime: multi-service discover, dynamic read, per-characteristic subscribe, write ack/no-response, subscription-triggered periodic notifications, unsubscribe stop, disconnect/reconnect timer cleanup, dual-connection isolation (link vs device state), reproducible random seed/virtual clock, queue limit and backpressure, slow consumers not blocking control paths.
- WS v1 end-to-end: at least one multi-service device + band template; `scan.result` always returns only the current device (no multi-device/multiple-result tests); multi-GATT-link connection isolation/reconnect on one device is regressed per existing capability.
- Optional capabilities: default off matches existing v1 behavior/bytes; each enabled capability is accepted separately in Phase 4 per 2.6 semantics; capabilities not enabled do not block the base template.
- Compatibility: existing 48 simulator tests, 57 Electron tests and 25 UI tests continue to be all green; old sample JSON and TXT tooling are regressed via Legacy Pack original paths.
- New template acceptance: device library + generic device mode use real WS to run Heart Rate Band (Standard GATT) end-to-end (scan→connect→discover 3 services→read 180A/180F→subscribe 2A37 to receive periodic notifications→write 2A39 to change heart rate→manually change state/inject notification→disconnect stops); `demo-uart` runs UART Echo (Raw Bytes). If a native Demo's Swift/Android physical-device acceptance environment is unavailable, state it clearly in the acceptance doc.
- Explicitly record what is still not covered: real RF/SMP pairing/system pairing/cloud services, third-party App hijacking, Apps not integrated with the SDK, SDK mapping of optional indication ack/custom descriptor/pairing (this round only server-side optional WS extensions), business beyond Thinkcar vehicle-specific keys, etc.

---

## 4. GitHub reference projects

> Search method: GitHub repository search + reading README/Architecture, combined with GitHub API metadata (query time 2026-12-19; stars/status are approximate and change over time). Search keywords included `BLE mock`, `BLE peripheral simulator`, `GATT simulator`, `Bluetooth mock`, `blemulator`, etc.

**Overall conclusion:** no mature open-source project was found that simultaneously satisfies "WS/remote bridging + existing iOS/Android SDKs + desktop configuration workbench + generic device Profiles". Existing projects fall into three layers, each worth borrowing from:

- **Application-layer/API-level BLE Mocks**: Nordic's CoreBluetoothMock / Kotlin-BLE-Library mock, BLEmulator, ble-faker, mock-recorder. They validate the direction of "don't change business code / substitute a simulated peripheral", and provide design references for Profiles/behaviors/test APIs.
- **Full BLE protocol stacks / real-RF peripherals**: Bumble, bleno, GATTacker, Mockle. They have complete GATT models or Profile record/replay capability, but are either too heavy or depend on real HCI/radio, so they cannot directly replace the current WS architecture.
- **Scenario/fault-injection and Mock platforms**: elmulator, Mockoon, WireMock. Their productization ideas — scenario definitions, state, delays/disconnects/garbage data, record/replay and headless execution — are worth borrowing.

### 4.1 Most relevant projects

| Project | Type / status (approx.) | What to borrow | Why it cannot be used directly |
| --- | --- | --- | --- |
| [google/bumble](https://github.com/google/bumble) | Python full-stack BLE/Bluetooth protocol stack; ~605★; Apache-2.0; active | GATT server/client, virtual controller, HCI/Android emulator integration; HCI can go over USB/UART/VHCI/TCP/WebSocket (its WebSocket is an HCI transport, not this project's GATT application-layer WS); `CharacteristicValue(read/write)` callbacks and event-driven architecture are worth referencing, and it could serve as a future real-RF/HCI backend | Not a GATT application-layer Mock; independent Python runtime, high cost to integrate with the existing Node workbench and SDKs; its README describes itself as alpha with breaking changes |
| [nordicsemi/IOS-CoreBluetooth-Mock](https://github.com/nordicsemi/IOS-CoreBluetooth-Mock) | Swift CoreBluetooth API-level Mock; ~291★; BSD-3-Clause; active | `CBMPeripheralSpec`-style declarative simulated peripherals, services/characteristics, latency and error simulation; proves the "run CoreBluetooth logic without RF" test pattern | iOS-only; requires switching to CBM classes/a compatibility layer in the App; no remote WS or desktop console; the README explicitly says L2CAP, prepared write and most advertising data are unsupported |
| [nordicsemi/Kotlin-BLE-Library](https://github.com/nordicsemi/Kotlin-BLE-Library) | Android/JVM BLE client library and its mock module; ~539★; BSD-3-Clause; active (mock labelled beta) | `PeripheralSpec` + `MockPeripheralServer` define GATT, `onWrite` returns success/failure; `PeripheralSpecEventHandler` handles connection/bonding, `simulateValueUpdate` / `simulateDisconnection` simulate device events, and delays can be simulated by connection interval/MTU/PHY. The **Spec → GATT Server → event handler** three-layer split is well worth referencing | Only fits that library's client API; Android/JVM; mock is still beta; no WS or desktop workbench |
| [Polidea/blemulator_flutter](https://github.com/Polidea/blemulator_flutter) | FlutterBleLib underlying simulation; ~79★; last substantive update ~2020, inactive | `SimulatedPeripheral / SimulatedService / SimulatedCharacteristic`, advertising interval, async `onConnectRequest` APIs are useful references for device modeling | Flutter/FlutterBleLib binding; in-process simulation rather than WS; maintenance stalled |
| [dmanto/ble-faker](https://github.com/dmanto/ble-faker) | Node service + RN bridge + browser panel; MIT; very new, ~0★ | The architecture closest to this project: `gatt-profile.json` defines GATT, JS device logic returns actions per event (reducer returns characteristic values/vars/UI fields), the React Native side replaces the BLE client wiring and generates a control panel automatically; a useful reference for "Profile and device logic separation + dashboard" | Only replaces `react-native-ble-plx` (Metro redirection), not applicable to existing iOS/Android native SDKs; very new project with a small ecosystem, not suitable as a production dependency |
| [WebBluetoothCG/ble-test-peripheral-android](https://github.com/WebBluetoothCG/ble-test-peripheral-android) | Android real-RF BLE peripheral App; ~396★; archived (2023) | Standard GATT templates: Battery 180F, Heart Rate 180D, Health Thermometer 1809; useful for standard service/characteristic definitions, manual value/notification changes and Web Bluetooth test flows | Uses Android device real peripheral mode, not a software Mock; Android only; archived |
| [securing/gattacker](https://github.com/securing/gattacker) + [DigitalSecurity/mockle](https://github.com/DigitalSecurity/mockle) | BLE MITM / device impersonation on real HCI; GATTacker ~858★ (mostly inactive after ~2018), Mockle ~28★ (mostly inactive after ~2017) | GATTacker's `.adv/.srv.json` structure, hooks per characteristic/operation (configurable static local response or dynamic forwarding to the original device), forwarding GATT/ATT to another process over WS, dump/replay; Mockle's "record a Profile from a real device then replay" flow. Inspires "capture→generate device template/replay" | Based on bleno/noble and real Bluetooth adapters with old Node dependencies; oriented to security research/MITM, without a deterministic scenario/time model; cannot directly support the iPhone simulator and existing WS SDKs |
| [Polidea/react-native-blemulator](https://github.com/Polidea/react-native-blemulator) / [larsthorup/react-native-ble-plx-mock-recorder](https://github.com/larsthorup/react-native-ble-plx-mock-recorder) | RN-side BLE simulation/record-replay; ~21★ / 15★; the latter was still active in 2024 | Records real sessions and replays them in tests, replacing the client implementation with a mock instead of relying on real devices; a reference for "record first, then generate templates/scenarios" product features | RN ecosystem binding, API-level replacement; not a remote device behavior simulator |
| [qadanm/elmulator](https://github.com/qadanm/elmulator) | Scriptable ELM327/BLE + TCP adapter simulator; MIT; very new, ~2★ | One Scenario engine serves multiple transports (in-process, CoreBluetooth mock, BLE peripheral, TCP); scenario JSON describes replies, fragmentation, delays, hanging, disconnects, garbage data; the strongest methodological reference for "behavior scenarios + fault injection + multi-transport" | Only OBD-II/ELM327, Swift/Python ecosystem; very small; cannot replace a generic GATT model |
| [Mockoon](https://github.com/Mockoon/mockoon) / [WireMock](https://github.com/wiremock/wiremock) | HTTP API Mock platforms; ~8.5k★ / 7.5k★; MIT / Apache-2.0 | Productization features to borrow: matching rules, stateful scenarios, template variables, delays/faults, import/export, record/proxy, CLI/headless, workbench UX; WireMock's stateful scenarios and Mockoon's template/rule editing are especially close to "behavior/rules" design | Not BLE projects; they do not understand GATT/peripherals/connections; cannot directly simulate bands/watches |

Also checked [google/rootcanal](https://github.com/google/rootcanal) (Android virtual HCI controller, one level lower than GATT applications, not a generic programmable peripheral) and [deviceplug/btleplug](https://github.com/deviceplug/btleplug) (Rust host-side BLE client library, not a simulator); neither suits being the core of this project. The archived [noble/bleno](https://github.com/noble/bleno) (~2.1k★, MIT, archived 2021) is a classic reference for the Node real-HCI peripheral API (Service/Characteristic callbacks), but also depends on real RF and has no scenarios/workbench, so it is only a design reference.

### 4.2 Direct implications for this project

1. **Validates the architecture direction:** CoreBluetoothMock/BLEmulator/ble-faker all use "simulated peripheral + services/characteristics + behavior hooks/device logic + control panel/test API" instead of continuing to stack request-response rules; this shows that separating a generic GATT/Behavior layer is the right direction. Nordic's two mock libraries (iOS and Kotlin) especially clearly split **PeripheralSpec (advertising/connection/MTU/PHY) → GATT Server → event handler**, which can serve as a reference for dividing Profile and runtime objects.
2. **Preserves this project's differentiation:** this project proxies GATT to a computer over WS, works across iOS/Android, runs on simulators/real devices without Bluetooth, and has a desktop integration workbench and history; those open-source projects either bind to a platform/framework or require real radio or virtual HCI (e.g. Bumble's WebSocket is an HCI channel, not GATT application-layer WS), so they cannot directly replace it.
3. **There are two behavior styles, which can be mixed:** GATT callbacks (Bumble, bleno, Nordic mock) suit directly responding to read/write/subscribe; JSON+hooks/reducer style (GATTacker's static/dynamic hooks, ble-faker's `(state, event) => effects`) suits declarative Profiles and observable state. Our "rule tables first, JS behavior modules as an escape hatch, uniformly returning Effects" sits between the two and can cover both no-code devices and Thinkcar-like complex state machines.
4. **Treat Scenario as an optional independent layer:** elmulator separates fragmentation, delays, hanging, disconnects, garbage input and expected traces into scenarios; GATTacker provides dump/replay; WireMock binds requests with explicit scenario state. When generalizing, keep the concept "Scenario = timeline/faults/expectations/replay", but for the MVP express it first with behavior modules + Scheduler/effects; do not design a full scenario DSL from the start. Extract the layer once record/replay and CI needs become clear.
5. **Prefer borrowing CoreBluetoothMock/Kotlin mock's Spec ideas and ble-faker's Profile+logic separation rather than introducing their runtimes.** Bumble suits a future "real-RF/HCI backend" or GATT semantics reference; elmulator/Mockoon/WireMock suit referencing scenarios, state, fault injection, import/export and headless execution.
6. **Do not directly introduce a "generic simulator" dependency:** the existing protocol engine, rule scenarios, history and transport security tests are valuable assets; introducing an external framework brings new runtime/language/packaging/security boundaries while still requiring solving the WS bridge and both SDKs ourselves.

---

## 5. Risks, boundaries and suggested questions to confirm

### Main risks and mitigations

| Risk | Mitigation |
| --- | --- |
| Interpreting "generic" as supporting all BLE semantics (pairing, HID, system services, audio, OTA) → scope creep | First define the "application-layer GATT Mock" boundary; follow the APIs the target App actually calls; add WS extensions item by item on demand |
| Old VCI/Thinkcar/ECU regression | Freeze golden cases; keep the old runtime as an adapter first; do not remove old paths until Pack migration is complete and all green; keep v2 import compatibility |
| v2 "top-level group = project" semantics migration is complex | No v2→v3 conversion this round: v2 is natively retained by Legacy Packs and served by the old UI as-is; new generic devices uniformly use v3 DeviceProfile and an independent device library; the two data sets never rewrite each other |
| Imported JS behavior packs execute arbitrary code | Local built-in Packs are trusted; third-party Packs run in a Worker/subprocess with no file/network permissions by default, with an explicit notice on import; declarative Profiles are preferred |
| Periodic notifications/random values make tests unstable | Inject Scheduler, random seed and virtual clock; use deterministic tests for cycles, delays, cancellation and reordering; real-time tests only verify integration behavior |
| State fragmentation (decoder, session counters, scenario, ECU/Thinkcar, queues) bugs during refactor | New behavior uniformly returns Effects + atomic commit; wrap old state machines in adapters first; add contrast tests for failure not advancing, queue overflow and disconnect cancellation |
| Hidden Android/iOS SDK differences | Base scope does not change v1 or the SDKs; fix deviceId+address as a pair; run both Demos; enable optional capabilities one by one per 2.6 and add corresponding dual-SDK tests before announcing support |
| Optional GATT capabilities change default behavior, regressing old Apps or configs | Defaults for each optional field = current behavior, managed centrally; when not configured in a Profile, v1 fields, bytes and event order are unchanged; each capability needs an "off by default" regression case |
| Mistaking "optional pairing/encryption" for simulating real SMP | 2.6 explicitly says only App-visible bonding/encryption state is simulated; real link encryption and system pairing UI need evaluation at the SDK/Hook layer or real devices; do not promise pure WS completion |
| Expecting "any band/watch App can be mocked directly" | State clearly in project docs and sales/testing language: the App must integrate BLE2WiFi SDK/Hook; third-party closed-source Apps, system pairing and vendor cloud dependencies are out of scope |

### Confirmed scope (2026-12-19) and assumptions still in use

**Confirmed:**

1. Target band/watch Apps can all integrate the existing BLE2WiFi SDK/Hook → the WS bridge approach holds; "taking over third-party closed-source Apps" is not a requirement, but the boundary note remains.
2. Indication acknowledgement, descriptors, MTU/long write, pairing/encryption, advertising manufacturer data etc. are "needed but optional, with default parameters" → adopt the defaults + optional config + on-demand extension approach in 2.6; not part of the first generic MVP.
3. One run simulates only one device; simultaneous multi-device simulation is not considered → no multi-device registry, concurrent scanning or multi-port orchestration; keep the multi-GATT-link capability for the same device.

**Not separately confirmed yet; this plan proceeds on these assumptions:**

4. Device logic authors cover both testing and development: rule tables/forms first for testers, JS behavior modules for developers; build the rule table + module skeleton first without betting on a single author form.
5. VCI / Thinkcar / ECU remain compatibility regression gates: migrate them to built-in Packs and accept with byte-for-byte golden cases; generic acceptance starts with the Heart Rate Band (Standard GATT) template.

### Recommended first step

If the refactor is to start now, first do a **demonstrable vertical slice** (no UI rearrangement, no deletion of old logic first; actual duration depends on staffing and familiarity with existing tests):

1. Freeze old cases + add Core/Pack boundary checks;
2. Implement the minimal generic GATT Core: single-device run (keeping multiple GATT links to the same device), multiple services/characteristics, per-characteristic read/write/subscribe, stable deviceId/address, periodic/delay Scheduler;
3. Build a Heart Rate Band (Standard GATT) Profile + behavior module (180D/180F/180A), and run the iOS/Android bridge Demo over existing WS v1;
4. Add a "Select generic device (single select)" entry in the run console; old project mode stays as-is;
5. After verification, migrate VCI/Thinkcar/ECU into Packs per Phase 3, and finally do the information architecture and Phase 4 optional capabilities.

The first slice covers only the 2.6 default path (basic GATT; no indication ack, custom descriptors, MTU negotiation, advertising extensions, etc. enabled); optional capabilities reserve fields in the Profile and are implemented and accepted item by item according to actual target App usage. This validates the value of the "generic Bluetooth Mock" for real band/watch apps as early as possible, without losing a regression baseline when migrating existing VCI behavior.
