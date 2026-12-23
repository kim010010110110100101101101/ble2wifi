> **Historical record**: This is the second-round plan and execution record from 2026-12-19; it is continued by the [Round 3 plan and record](generic-completion-plan-round3.md) (P0→P1→P2, 2026-12-22). For the current acceptance numbers, see [ACCEPTANCE.md](../protocol/ACCEPTANCE.md).

# Generic project closure (Round 2) implementation plan

> **English** | [简体中文](generic-completion-plan.zh-CN.md)

> **Language note (current runtime)**: CLI tools output English by default (`--lang zh-CN` or `BLE2WIFI_LANG=zh-CN` selects Simplified Chinese); built-in device/example names are stored in English. Electron and the iOS Demo default to English with in-app Chinese switching. All counts and status in this Round 2 record remain historical (2026-12-19).

Date: 2026-12-19. Background: the review concluded that "the generic GATT foundation is in place, but the end-to-end generic goal is still not closed". This round continues to implement P0 (native SDK optional capabilities and end-to-end validation of a generic device) and P1 (declarative behavior/runtime expressiveness), while retaining explicit product boundaries.

## Goals and assignment

| Work package | Content | Owner | File scope (writes) |
| --- | --- | --- | --- |
| R2-A native SDK closure | iOS/Android support for custom descriptor discovery and read/write, automatic indication acknowledgement, parsing of advertising extension fields, automatic pairing retry on the pairing gate, connection returning maxWriteLength, MTU requests, long writes (application layer, ≤8192 B), and end-to-end tests for a generic multi-service device | ios-dev / android-dev | `ios/sdk/**`, `simulator/verify-ios.mjs`; `android/sdk/**`, `android/demo/**` |
| R2-B runtime expressiveness | Streams gain `once` and per-tick `set`; ScalarSpec supports relative arithmetic `add` (with optional `mod` / `min` / `max`); `onRead` hooks return `{ value?, ...effects }`; the runtime exposes `writeLimit`/`mtu`/`requestMtu`; tests and semantic regressions | runtime-dev | `simulator/values.mjs`, `simulator/behavior.mjs`, `simulator/device.mjs`, `simulator/device.test.mjs`, `simulator/device-stream.test.mjs` |
| R2-C protocol and Profile | `maxWriteLength` upper limit 8192; keep CCCD 0x2902 and forbid custom declaration; generic `connect` result gains `maxWriteLength`/`mtu`; new optional WS `mtu.request`; generic write frame limit relaxed according to the profile; cross-SDK fixture | lead | `simulator/profile.mjs`, `simulator/server.mjs`, `simulator/fixtures/generic-sdk-profile.mjs`, related tests, docs |
| R2-D acceptance and docs | Update DeviceProfile, protocol, README, ACCEPTANCE, plan execution record; summarize iOS/Android/JS test counts | lead | docs/README/ACCEPTANCE |

## Interface contract

- `DeviceProfile v3 options.maxWriteLength`: `null` or 1–8192; the default remains 512. `options.mtu` remains 23–517; when `maxWriteLength` is not explicit, the effective limit is still `min(512, mtu-3)` (default behavior unchanged). With explicit `maxWriteLength > 512`, application-layer long writes are allowed (a single WS `write` carries the full value, not real BLE prepare-write fragmentation; padding/validation is handled by Profile rules).
- Custom descriptors must not use UUID `0x2902` (CCCD is synthesized by the SDK/bridge subscription logic).
- Generic WS `connect` success results additionally carry `{ maxWriteLength, mtu }` (`mtu` comes from `options.mtu`, null when absent); Legacy results stay unchanged. Old clients ignore the extra fields.
- Optional WS `mtu.request`: `{ connectionId, mtu }` (integer 23–517) → `{ mtu: granted, maxWriteLength }`; `granted = min(requested, options.mtu ?? 517)`; the Legacy driver returns unsupported. Only the negotiated visible value changes; it does not change the Profile's effective write limit; actual writes remain bounded by `maxWriteLength`/default 512.
- Generic `write`'s WS-layer `validValue` uses `max(512, writeLimit)`; values below the configured limit but above 512 are still rejected by the runtime with `Value exceeds write limit (N bytes)`, preserving the existing error semantics.
- Streams: `once?: true` stops scheduling after the first tick; `set?: { key: ScalarSpec }` is evaluated at tick time based on the pre-tick state first; once all succeed they are committed, then `value` is evaluated from the new state and notified. If any evaluation fails, that tick's set/value/notification is not committed and `behavior.error` is recorded. Both `set` and `once` appear in the normalized profile (omitted when default).
- ScalarSpec relative value: `{ "add": <integer>, "mod"?: <positive integer>, "min"?: <integer>, "max"?: <integer> }`. Reads the target key's current value (must be an integer), result = current + add; if `mod` is configured then result = ((result % mod) + mod) % mod; otherwise if `min`/`max` is configured, clamp (requires min ≤ max; min/max and mod cannot be configured together). Only allowed in contexts with a known target key such as rule `set` or stream `set`; other `evaluateScalar` calls must supply `current` or report a clear error. Rule multi-key set all evaluate from the pre-write state, keeping the existing atomic semantics.
- `onRead` hooks: the return value may still be Buffer/Uint8Array/string/integer array (same as the old value); an object `{ value?: bytes, set?, notify?, startStreams?, stopStreams?, disconnect? }` is also supported, and its effects run through the existing atomic application path; if `value` is omitted the read value falls back to the declarative `read` spec/current value. `notify` can be used for read-triggered notifications; if effect validation fails, `behavior.error` is recorded with no partial state/notification, and the read falls back to the declarative read value (consistent with other onRead hooks that throw).
- SDK behavior:
  * Custom descriptors are discovered with their characteristic; iOS adds `CBDescriptor` mapping plus read/write/callbacks; Android maps `descriptors` from discovery to `BluetoothGattDescriptor` and implements `readDescriptor`/`writeDescriptor` with callbacks (CCCD is still synthesized and handled by the subscription logic).
  * Indication: after the SDK receives a notification event with `ackRequired` + `notificationId`, it delivers the value to the App first, then automatically sends `indication.ack`; the App can use `indicationAck:true` without changes.
  * Pairing: the first time the SDK encounters `Link is not paired`, it automatically sends `pair` and retries the original operation once (simulating the OS pairing handshake); the raw WS pairing-gate semantics remain unchanged.
  * Advertising: the iOS advertisement dictionary gains the standard manufacturerData/serviceData/txPower keys; Android ScanRecord maps manufacturerData/serviceData/txPower (the first two bytes of manufacturerData are the little-endian company id per Android rules and the rest is data; fewer than two bytes exposes no company data); appearance has no standard system API and continues to be provided only in WS `scan.result`.
  * MTU/write limit: the SDK reads `maxWriteLength` from the `connect` result (default 512); iOS `maximumWriteValueLength(for:)` returns that value and Android write validation uses it; Android `requestMtu` maps to `mtu.request` and invokes `onMtuChanged`; iOS has no public requestMtu API and does not fake one.
- Cross-SDK fixture: `simulator/fixtures/generic-sdk-profile.mjs` — 3 services, pairing required, indicationAck true, descriptors 2901/2903, indicate-only heart-rate stream (120ms), advertising extensions, maxWriteLength 1024/mtu 517, a 700-byte write rule that reads the last byte into FFF3 and notifies FFF1. Both iOS and Android generic acceptance target this fixture.

## Explicitly out of scope this round

- Real BLE RF/SMP pairing, link encryption, system pairing dialogs/bond broadcasts; SDK automatic pairing is a Mock handshake simulation, not a replacement for real OS security flows.
- GATT status codes/fault injection fields; full simulation of Android system bond broadcasts `ACTION_BOND_STATE_CHANGED` (automatic retry keeps ordinary GATT flows usable).
- Real GATT prepare/execute long-write segmentation: "long write" this round means a Mock application-layer single value >512 (≤8192); it does not change the default 512 behavior and does not simulate ATT-layer segmentation protocols.
- Multi-device concurrency, graphical behavior orchestration, arbitrary expression/time/random/crypto DSLs; complex protocols still use trusted Pack hooks.
- Old v2 VCI/Thinkcar/ECU/ELM327 migration or behavior changes.

## Acceptance

- JS: full `simulator` test suite passes (including new streams/arithmetic/onRead/descriptor/MTU/long-write/WS tests).
- Swift: `npm --prefix simulator run test:ios` passes (old Echo/VCI/ECU + new generic fixture SDK integration).
- Android: SDK/Demo build passes; if a simulator is available, run the generic-fixture end-to-end smoke and record the result.
- Electron: `npm --prefix electron test` and `npm --prefix electron run test:ui` regressions pass (change business logic as little as possible; only adapt to new fields/docs).
- Docs: DeviceProfile, protocol README, README, ACCEPTANCE, and this plan's execution record are updated in sync; the final report distinguishes achieved items from remaining boundaries.

## Execution record (Round 2 completed 2026-12-19)

**Status: R2-A/R2-B/R2-C/R2-D all complete; shared tasks task-5 (runtime-dev), task-6 (ios-dev), task-7 (android-dev) and lead integration are all complete.**

### Final verification

| Suite | Result | Notes |
| --- | --- | --- |
| `npm --prefix simulator test` | **91 / 91 passed** | Original 80 + 5 new in device.test + 5 new in device-stream + 1 fixture WS contract; includes CCCD reservation, maxWriteLength 8192, relative scalar, stream once/set, onRead effects, requestMtu |
| `npm --prefix electron test` | **71 / 71 passed** | Old 57 + device library 9 + device bridge 5; regression after syncing the new simulator |
| `npm --prefix electron run test:ui` | **28 / 28 passed** | Old 25 + device library/generic mode 3 |
| `npm --prefix simulator run test:ios` | **7 / 7 passed** | EchoTests 6 + GenericSdkTests 1; verify-ios adds a 4th generic fixture server |
| Android API 35 emulator Debug Demo | **generic smoke 21 checks PASS; old Echo smoke PASS** | AVD `ble2wifi_api35` (system-images;android-35;default;arm64-v8a), real Gradle build + Hook bytecode rewriting + adb run; not counted in the 197 Node/Swift automated tests |

Node/Swift automated tests total **197 passed, 0 failed**.

### Work package outcomes

- **R2-B runtime (runtime-dev)**
  - `values.mjs`: validation/evaluation of relative ScalarSpec `{add, mod?, min?, max?}`; `isRelativeScalar`, `scalarSpecUsesPayload`.
  - `behavior.mjs`: stream `once`, stream `set` (payload references rejected at compile time), `planScalarSet` (rule multi-key based on pre-write state), `planStreamTick` (set before value, atomic on error).
  - `device.mjs`: stream tick applies set/once, onRead effects (atomic prepare/commit path, fallback on failure, read-triggered notifications), `writeLimit/mtu/requestMtu`; MTU requests record `mtu.changed` without changing the write limit.
  - Tests: `device.test.mjs` 15, `device-stream.test.mjs` 13; existing hook/stream/queue regressions preserved.
  - Note: when the onRead object lacks `value` and carries `set`, the declarative read value is evaluated from the state before the effects are committed; set then takes effect and is visible on the next read; this has been documented in DeviceProfile.
- **R2-C protocol/Profile/integration (lead)**
  - `profile.mjs`: maxWriteLength range extended to 1–8192; custom descriptor 0x2902 forbidden; new `MAX_WRITE_LIMIT` export.
  - `server.mjs`: generic connect result `{maxWriteLength, mtu}`; generic write validation on the wire uses `max(512, writeLimit)`; optional op `mtu.request` (Legacy returns unsupported); existing Legacy notify validation order unchanged.
  - `simulator/fixtures/generic-sdk-profile.mjs`: 3 services/5 characteristics/pairing gate/custom descriptors 2901+2903/indicationAck/advertising extensions/maxWriteLength 1024/mtu 517/700B write rule; `serve-generic-sdk.mjs` launcher.
  - `device-server.test.mjs` gains WS contract tests for the full fixture (8 tests total); `server.test.mjs` covers legacy rejection of `mtu.request`.
- **R2-A iOS (ios-dev)**
  - `Peripheral.swift`: `CBDescriptor`, characteristic descriptors, `discoverDescriptors(for:)`, descriptor read/write reloads and delegate callbacks; notify auto `indication.ack`; on first `Link is not paired`, auto `pair` + retry the original operation once; reads connect `maxWriteLength/mtu`; `maximumWriteValueLength(for:)` returns the server value.
  - `Central.swift`: scan advertising manufacturerData/serviceData/txPower standard advertisement keys; connect passes maxWriteLength/mtu; unified pair-retry helper.
  - `GenericSdkTests.swift` + `verify-ios.mjs`: generic fixture end-to-end 1 test (advertising, 3-service discovery, auto-paired read, descriptor 2901 read/write and 2903 read, 2 indications auto-acked, maxWriteLength 1024, 700B long write and FFF3 read-back, disconnect); old 6 tests pass.
- **R2-A Android (android-dev)**
  - `BridgeBle.java`: descriptor parsing/read/write/callbacks (including API33 4-argument `onDescriptorRead` and legacy 3-argument delegation), CCCD compatibility; notify auto `indication.ack`; ScanRecord advertising extensions (manufacturer company-id rules, serviceData, txPower; Mock-only extensions appearance/raw); connect maxWriteLength and write validation; `requestMtu` → `mtu.request` + `onMtuChanged`; minimal Mock for `createBond`/`getBondState`; `closing` prevents callbacks after disconnect.
  - `BridgeSocket.java`: `Reply.fail(String error)` passes errors through (preserving the old single-argument functional interface), supporting exact recognition of `Link is not paired`.
  - `GenericSmokeActivity.java` (Debug-only) + manifest: real emulator API35 smoke 21 checks: advertising extensions, 3 services/5 characteristics, 2901/2903 and CCCD read/write, automatic pair (getBondState=BOND_BONDED), indications #1/#2 auto-acked, requestMtu 517, 700B long write→notification FFF1=07 and FFF3=CD, disconnect, API33 descriptor callback delegation probe. Old IntegrationActivity Echo smoke still PASS.
  - Negative proxy tests: when pairing fails or the retry again returns Link is not paired, retry only once, no loop, callback once.
  - Build: JDK 17.0.15 + ANDROID_HOME: `./gradlew -p sdk publish`, `./gradlew -p demo assembleDebug` succeeded.
- **R2-D docs (lead)**
  - Updated `docs/device-profile-v3.md` (once/set/relative arithmetic/onRead effects/maxWriteLength 8192/MTU/long write/SDK mapping/2902 reservation), `protocol/README.md` (connect extras, mtu.request, SDK auto pair/ack/descriptor/advertising/long write), `protocol/ACCEPTANCE.md`, root README, electron README, android README and this plan.

### Deviations from the plan / notes

- When `onRead` has no `value` but has `set`, the read order is "first evaluate the declarative read value from the current state, then commit effects", avoiding returning an undetermined new value for this read; the docs state this explicitly.
- Android's `appearance`/`getRawManufacturerData` are Mock-only ScanRecord extensions (no standard methods in android.jar; the smoke verifies them by reflection); iOS has no standard appearance key and does not expose it; WS `scan.result` always includes appearance.
- Android `createBond`/`getBondState` are business-layer Mocks and do not emit an `ACTION_BOND_STATE_CHANGED` broadcast; ordinary GATT flows are transparently usable through automatic pair retries.
- Long write is an application-layer single value ≤8192 (one WS write + SDK limit); it is not real ATT prepare/execute segmentation, and there is no real MTU exchange.
- The fixture's descriptor/state persists inside the server process; when running smoke repeatedly, 2901 toggles between Level!/Level?; the smoke is compatible with that; restart the fixture server when a pristine state is needed.
- Running Android validation temporarily created an AVD, background fixture server and emulator; cleanup removed the background processes (see the final report).

### Follow-up fixes after independent review

Before the Round 2 delivery, a read-only reviewer reviewed runtime/profile/server, the iOS/Android SDKs and the docs and found no blocking issues; the confirmed boundary issues were all fixed and regressed:

- **Android disconnect race**: added `ended || closing` guards (plus `connected`, required for the bonded state) to the `Gatt.connect` callback and `bond()` pair callback, preventing a CONNECTED callback or an old pair response after an immediate close/disconnect following connectGatt from overwriting the reconnected bond state; after the fix, rebuilt SDK/Demo and re-ran `GenericSmokeActivity` on a fresh API35 AVD → 21 checks PASS (the old Echo smoke had also passed before).
- **iOS descriptor discovery semantics**: `CBCharacteristic.descriptors` is initially nil and is populated only after `discoverDescriptors(for:)`, matching the standard CoreBluetooth flow; GenericSdkTests adds an assertion that it must be nil before discovery and re-ran 7/7 passed.
- **Relative scalar numeric safety**: `add/mod/min/max/current` now use `Number.isSafeInteger` validation and report an error when the result exceeds the safe-integer range; key fragments of the existing error message are preserved for compatibility with old assertions, and out-of-range regressions were added; simulator 91/91 passed.
- **Reserved-key docs**: docs clarify that any object containing the own key `add` is parsed as relative arithmetic; ordinary literals in old Profiles should avoid that key.
- **Android bond callback race**: folded into the `ended/connected/closing` guards above.

### Remaining boundaries (not claimed complete)

- Real BLE RF/HCI, SMP pairing/link encryption/system pairing UI, Android system bond broadcasts.
- GATT error-code/latency fault-injection fields; real ATT MTU negotiation and GATT segmented long writes.
- Multi-device concurrency (one device per run, 16 links).
- Arbitrary expression/time/random/crypto declarative DSLs; declarative rules triggered by read/connect/subscribe/disconnect are still mainly trusted Pack hooks (this round strengthened onRead effects).
- Graphical behavior editor, device file import/export, record/replay/CLI.
- End-to-end acceptance of real target bands/watches and third-party closed-source Apps; Electron native IPC/file dialogs; multiple Android versions/vendor ROMs; default compatibility of the new optional capabilities on old SDK clients is guaranteed by "ignore extra fields/disabled by default", but no per-version matrix of old binaries was tested.
