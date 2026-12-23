> **Follow-up**: For Path A (self-service JSON DeviceProfile onboarding) examples, CLI, backend validation and tutorial, see [path-a-json-deviceprofile-plan.md](path-a-json-deviceprofile-plan.md); for the latest test numbers see [ACCEPTANCE.md](../protocol/ACCEPTANCE.md).

# Round 3 generalization code-hardening plan (P0 → P1 → P2)

> **English** | [简体中文](generic-completion-plan-round3.zh-CN.md)

> **Language note (current runtime)**: CLI tools output English by default (`--lang zh-CN` or `BLE2WIFI_LANG=zh-CN` selects Simplified Chinese); built-in device/example names are stored in English. Electron and the iOS Demo default to English with in-app Chinese switching. All counts and status below remain the 2026-12-22 record.

> Basis: 2026-12-22 code-level open-source generalization review. Per the user's position, Thinkcar/EasyDiag are treated as simulated client-side code, so there is no brand/license cleanup; non-code items such as LICENSE, README, package metadata, CI and git history are out of scope this round.
> Order: complete and verify P0 first, then P1, and finally P2.

## Scope and acceptance

### P0 — Code gaps a target App will hit immediately on integration
1. **Complete the native standard API surface** (Android/iOS): commonly used standard methods/callbacks/constants missing after Hook rewriting.
2. **Complete pairing/bond state callbacks**: Android `createBond()` `ACTION_BOND_STATE_CHANGED` broadcasts and BONDING state; iOS explicit pair/state callbacks.
3. **GATT status codes and error injection**: error results gain optional `gattStatus`; Profile characteristic-level `faults` (read/write/subscribe/descriptorRead/descriptorWrite, supporting one-shot/persistent); write rules optional `fail`; Android/iOS SDKs map status codes.

### P1 — Generic capability completion
4. **Real MTU / long-write semantics**: per-link MTU state; `requestMtu` changes effective segmentation; `write` supports `offset`/`final` chunking; SDK automatically segments/reassembles when above MTU; boundary tests above 8192.
5. **Declarative DSL**: rule triggers `write/read/subscribe/connect/disconnect`; conditional/time/random expressions; signed/float/bitfield types; nested state paths.
6. **Per-connection state**: optional `linkState` initial values, `link.<key>` sources and targets, isolated from device `state`.
7. **Descriptor dynamic behavior**: descriptor `read` ValueSpec + `onDescriptorRead/onDescriptorWrite` hooks.
8. **Scan filtering and advertising completeness**: manufacturerData/namePrefix/serviceData filtering, scan failure/stop events, etc.
9. **Native generic automated tests**: Android instrumentation/unit tests + iOS negative XCTest + fixture boundaries.
10. **Schema/type safety**: DeviceProfile JSON Schema; explicit `$add`/`$relative` markers for relative arithmetic, compatible with the old `add`.
11. **Hooks/extension points**: descriptor, MTU, error responses, per-link context helpers.

### P2 — Productization / maintainability
12. **Multi-device concurrency**: server driver registry, scanning multiple devices, connect by deviceId, bridge/UI multi-device state isolation.
13. **UI behavior orchestration and device pack exchange**: Profile import/export, validation localization; rule/stream visualization or wizard.
14. **Code maintainability/static checks**: split BridgeBle/runtime modules, lint/typecheck, deduplication.
15. **Native desktop e2e and cross-platform**: Electron native IPC/file dialog e2e, Windows/Linux compatibility.

## P0 contract (land first)

- `simulator/gatt-error.mjs`: `GattError(status, message)` (`gattStatus` property) + common ATT status constants.
- WS failure result: `{kind:"result", id, ok:false, error, gattStatus?}`; old fields/old error text preserved. Generic device invalid value uses 0x0D; unpaired 0x05; unreadable 0x02; not writable 0x03; unknown attribute 0x0A; invalid offset 0x07; write over limit 0x0D.
- Profile characteristic-level `faults`: `{read|write|subscribe|descriptorRead|descriptorWrite: status(1..255) | {status, times?, message?}}`; omitting `times` = persistent, counted per link.
- Write rule `fail`: `{status, message?}`, write rules only; rejects with `gattStatus` before the write reply; mutually exclusive with set/notify and other effects.
- Android/iOS SDK: failure callbacks receive gattStatus (Android callback status; iOS `BLE2WiFiError.gattStatus`).

## P1 contract (implemented)

- Fragmented write: `write` optional `offset` (default 0) / `final` (default true); when link.mtu exists each chunk is ≤ mtu-3 and the total length is ≤ writeLimit; rules/hooks see the complete payload only at final.
- `requestMtu` updates link.mtu and subsequent segmentation thresholds; the connect result mtu remains `options.mtu ?? null`.
- `linkState`, triggers, expression/type extensions, descriptor read spec/hooks and scan filtering will be finalized in detail before P1 implementation.

## P1 contract (refined)

### 4. MTU / segmented long write
- The `write` request adds optional `offset` (integer ≥0, default 0) and `final` (boolean, default true); when omitted, the request is fully equivalent to the old single-block write.
- runtime maintains `mtu` per link: initially `options.mtu ?? null`; `requestMtu` updates `link.mtu` and **does not change** `writeLimit` (the total-length limit); `chunkLimit = link.mtu != null ? min(link.mtu - 3, writeLimit) : writeLimit`.
- A single chunk `bytes.length > chunkLimit` → GattError 0x0D `Value exceeds MTU payload (N bytes)`; cumulative total > writeLimit → 0x0D `Value exceeds write limit (N bytes)`; offset not equal to pending's next offset → 0x07 `Invalid offset` and clears pending; disconnect/close clears pending.
- Fragmentation triggers setCurrent, hooks and rules only after the final merge (rules/hooks see the full payload); `faults.write` is consumed only on the first chunk at offset=0; for rule `fail` on fragmented writes, `checkWrite` judges the merged pending + current chunk payload at the final chunk (intermediate chunks are skipped).
- SDK: after connect `mtu` or a requestMtu result updates, if `data.length > chunkLimit` (`mtu != null ? mtu - 3 : writeLimit`), it automatically sends `write` sequentially (with offset/final) and calls back the App only for the final chunk; when `mtu == null` the old single-block path is kept. iOS `.withoutResponse` also segments sequentially; Android handles both writeTypes the same way.
- Updated old assertions: requestMtu is no longer merely "visible"; in the fixture (mtu 517, writeLimit 1024) a 700B write is segmented by the SDK (514+186), while a raw WS single block of 700B should return 0x0D; the old "requestMtu does not change the write limit" test in `device.test` is changed to verify chunkLimit.

### 5. Declarative DSL
- Rule `on`: `write` (default) | `read` | `subscribe` | `connect` | `disconnect`. read/subscribe require a characteristic; connect/disconnect forbid a characteristic; `match` is allowed only for write; non-write rules reject payload references.
- Timing: read applies rules after the read value/hook completes (rule state changes affect the next read); subscribe triggers only when enabled=true; connect triggers synchronously after link creation (before the onConnect hook's 0ms timer); disconnect triggers before cleanup (disconnect effects are ignored to avoid recursion). Rule effects continue to support set/notify/startStreams/stopStreams/disconnect/delayMs.
- Numeric types: ValueSpec byte items and ScalarSpec support `i8,i16le,i16be,i32le,i32be,f32le,f32be` (+ optional f64le/f64be); signed/float values are stored and accessed as JS numbers with range validation; `payload` remains write-context only.
- Bitfields: ScalarSpec supports `{ bits: "state.<key>" | "payload", offset?: n, bitOffset?: 0..7, width: 1..32 }` (payload requires offset; little-endian bytes taken as an integer, then right-shifted & masked); extraction only.
- Conditional/time/random (ScalarSpec):
  - `{ if: { state|link: "x", equals|notEquals|gt|gte|lt|lte: <json> }, then: <ScalarSpec>, else: <ScalarSpec> }` (then/else are required and recursively validated; equals is a deep comparison, numeric comparisons accept only finite numbers).
  - `{ now: true, mod?: n, offset?: n }` uses the scheduler's current millisecond time (`clock`), adding offset first and then applying mod (mod is a positive integer).
  - `{ random: { min: n, max: n } }` is an inclusive integer range using the runtime's deterministic PRNG (seeded by `options.randomSeed` or hostOptions.randomSeed, fixed by default; reproducible with the same seed).
- Nested state paths: `state.a.b` sources and `set` target keys support dot paths; missing fields report errors; `stateSnapshot` returns the nested structure; `setState` supports dot paths. `link.` sources are used for linkState.

### 6. Per-connection linkState
- Profile top-level optional `linkState: {}` (initial values, a JSON object). The runtime clones it independently per link; `ValueSpec`/`ScalarSpec` sources may write `link.<key>` (nested likewise); rule/stream `set` keys starting with `link.` write to linkState, otherwise to the shared state; `whenState` remains per-link behaviorState.
- runtime `stateSnapshot()` returns only the device state; new `linkStateSnapshot(linkToken)`; `setState` only affects device state.
- hook events keep `state` (device) and add `linkState`; `state.change` activity keys are distinguished (keeping the original key name, with a link prefix).
- Conflict rule: device state top-level keys may not start with `link.` (rejected at compile time to avoid ambiguity).

### 7. Descriptor dynamic behavior + 11. hooks
- descriptor gains optional `read` ValueSpec (validated at compile time; on read, if `read` exists evaluate it, otherwise use the descriptor's current value); the descriptor initial value still comes from value.
- hooks add `onDescriptorRead(event)` / `onDescriptorWrite(event)`: event has connectionId/linkToken/characteristic/descriptorUuid/state/linkState/value(base64)/bytes(Buffer); may return the same effects object as onRead (value/set/notify/startStreams/stopStreams/disconnect); DescriptorRead can override the return value with `value`; onDescriptorWrite can set afterwards. Atomicity reuses prepare/commitHookEffects; errors record behavior.error and fall back to declarative behavior.
- Optional `onMtu` hook (event: requested/mtu/maxWriteLength) or `onError` to clarify the boundary: descriptor hooks come first this round; MTU changes are recorded through activity.
- Hook events uniformly carry `linkState` (P1-6), without breaking old fields.

### 8. Scan filtering
- `scan.start` gains optional filter fields (all AND; the old serviceUuids semantics are preserved): `namePrefix` (string), `manufacturerData` (Hex prefix/exact match against the full manufacturerData bytes), `serviceData` (array {uuid, hex} exact match), `appearance`? optional. runtime `matchesScan(filters)` is changed to accept the whole filters object (backward-compatible with array-form calls); server passes the whole request.
- Optional events: `scan.stopped` is sent on scan.stop only when the `scan.start` request asked for `emitStopped:true` (avoiding breaking old request sequences); `scan.failed` is returned only when filters are explicitly invalid (no asynchronous failure simulation).

### 10. Schema/types and explicit relative arithmetic markers
- New `simulator/device-profile-v3.schema.json` (JSON Schema 2020-12, covering profile structure/main constraints) + `simulator/schema.test.mjs` (if there is no validation dependency, use a built-in lightweight validator or devDependency ajv; no runtime dependency).
- ScalarSpec relative arithmetic new explicit form `{ $relative: { add, mod?, min?, max? } }` (normalized to `$relative`); the old `{add,...}` remains accepted and normalized to `$relative` or kept compatible; validation no longer misjudges literal objects with `add` (legacy compatibility only when there is no `$relative` and `add` is present). Docs/tests updated.
## Progress

- [x] P0 (completed and regressed)
  - P0-1 API surface: Android adds common methods and constants on Gatt/Callback/Device/Adapter/Scanner/ScanResult; iOS adds readRSSI/discoverIncludedServices/retrievePeripherals etc. and delegate selectors.
  - P0-2 pairing: Android Device implements Parcelable; createBond emits BONDING→BONDED/NONE broadcasts; when API35 rejects the standard action as a protected broadcast, BleVisitor rewrites registerReceiver and uses an app-private action proxy to restore the standard action/extras. iOS adds pair()/pair(completion:)/isPaired/didCompletePairing and merges them with the automatic pair retry.
  - P0-3 status/faults: `simulator/gatt-error.mjs`; server failure result optional `gattStatus`; characteristic `faults` (read/write/subscribe/descriptorRead/descriptorWrite, times/persistent, per link); write rule `fail`; Android/iOS SDK map the status.
  - Verification: simulator 102/102; Electron 71/71; UI 28/28; Swift 10/10; Android GenericSmoke 33 checks PASS, GattStatusSmoke 9 checks PASS, old Echo PASS; Android build OK.
- [x] P1 (completed and regressed)
  - P1-4 MTU/fragmentation: `requestMtu` updates per-link mtu; `chunkLimit` takes effect; `write` supports offset/final chunking, payload merging, 0x07/0x0D; Android/iOS SDKs auto-fragment (mtu 517→514+186, mtu 100→97×7+21); iOS 13/13, Android 41 checks (final after review fixes).
  - P1-5/6/7/8/11: triggers write/read/subscribe/connect/disconnect; if/now/random, i8/f32/f64, bits, nested state, $relative; linkState; descriptor read + onDescriptorRead/onDescriptorWrite; scan extended filters + scan.stopped; hooks carry linkState.
  - P1-9/10: iOS negative/P1 XCTest 13; Android 41+9 checks; JSON Schema 2020-12 + ajv 7 tests; simulator 146/146 (final after review fixes).
  - Verification: simulator 138; Swift 12; Android GenericSmoke 37 + GattStatus 9; UI/Electron 34/71 (final re-run pending after P1).
- [x] P2 (completed and regressed)
  - P2-12 multi-device: server `devices` registry + per-link driver/routing + `deviceStates()/setState(patch,deviceId)`; bridge `activeDevices/deviceStates/multiDevice` (first-device compatibility) + `setDeviceState(state,deviceId)` + all-running lock; UI multi-device multi-select, state editing by deviceId, manual notifications disabled for multiple devices; tests server 5, bridge 8, UI multi 2.
  - P2-13 UI: Profile import/export, behavior summary names, notification stream/write-rule template insertion (the last template can be removed); devices e2e 6.
  - P2-14 static checks: root `npm run check`/`check:tests`, ESLint 9 in both packages (73 JS, 0 error/0 warning), `architecture.test.mjs` 4 tests; no large-file splitting/typecheck (listed as remaining).
  - P2-15 native e2e: `electron/e2e/electron-native.spec.mjs` 3 tests (real Electron window, preload/IPC source checks, isolated user-data-dir, file dialog); measured on macOS only.

## Independent review and fixes (2026-12-22)

An independent read-only review found no blockers; the 4 confirmed non-blocking issues were fixed and regressed:

- **fail rule order**: `checkWrite` now strictly takes the first match in rules order — only if the first matching rule carries `fail` does it reject, otherwise `applyRules` executes the first match; later `fail` entries cannot jump the order. The `p0-gatt-runtime.test.mjs` fixture was reordered and cases added for "non-fail first does not reject / fail first rejects"; `applyRules` also respects the first-match fail on the direct commit path that bypasses checkWrite.
- **hook nested set atomicity**: `prepareHookEffects` trial-applies the full patch validation for nested paths on cloned state/linkState; failure does not change the original state, does not setCurrent and does not queue notifications; new conflict and normal nested tests for onWrite/onRead/onDescriptorRead/onDescriptorWrite.
- **SDK fragmentation concurrency serialization**: Android adds a per-Gatt write queue (FIFO; chunks/single blocks queued uniformly, only the final chunk calls back once; cleared on disconnect); iOS adds a per-peripheral write queue (withResponse/withoutResponse both serialized); concurrent-write regressions added (Android 41 checks: two consecutive 700B writes without awaiting; iOS P1 item 3 concurrent writes and failure followed by write).
- **BleVisitor isContext optimization**: short-circuit by method name/descriptor first, then determine the owner and cache it; ordinary INVOKEVIRTUAL no longer does loadClassData; registerReceiver proxy retained.
- The review also noted a write-request validation-order change: now documented in DeviceProfile §8.1 (checkWrite precedes server validValue for unknown characteristic/write type/size priority), with new tests pinning it down.

## Final verification (2026-12-22)

| Item | Result |
| --- | --- |
| simulator | **146 / 146** (including p1-values 9, p1-runtime 16, schema 7, multi-device 5) |
| Electron node | **74 / 74** (including device-bridge 8, device-library 9) |
| Playwright UI | **36 / 36** (project 25, devices 6, multi-device 2, native Electron 3) |
| Swift SDK | **13 / 13** (Echo 6, P0 3, P1 3, Generic 1) |
| Android API35 | GenericSmoke **41 checks PASS**; GattStatusSmoke **9 checks PASS**; old Echo **PASS**; build OK |
| Static checks | `npm run check` passed: 73 JS syntax + ESLint 0 warnings in both packages; `check:tests` passed |

Node/Swift/UI total 269 passed; Android was verified separately (not counted in 269). After testing, the AVD was deleted and the emulator/fixture were cleaned up.

## Remaining / boundaries (final)

- Real RF/HCI, SMP link encryption, system pairing dialogs/real Android system bond broadcasts, background BLE/HID/ANCS/audio are not simulated; Android bond is a Mock broadcast + Hook receiver proxy (only registerReceiver in the instrumented package; when API 35 rejects the standard action, the private action is used).
- Real ATT MTU exchange and GATT prepare/execute segmentation are not implemented; the current approach is application-layer `offset/final` fragmentation (total value ≤8192, automatically fragmented by the SDK).
- Multi-device UI manual notification is disabled (backend routing by link.deviceId still works); the device library page's run lock only visually greys out the first device (the backend blocks all running devices); Windows/Linux native e2e not verified.
- Large files were not split (BridgeBle.java/device.mjs/bridge.mjs), no TypeScript/JSDoc typecheck; ESLint covers only JS/ESM; graphical behavior editor not done (only template insertion/summary/import-export).
- Real target bands/watches and third-party closed-source App physical-device acceptance, multiple Android versions/vendor ROMs remain to be accepted.

### P2-12 multi-device contract
- server: `startSimulator({devices:[...]})` (generic multi; mutually exclusive with device); each link records its driver; scan emits scan.result per matching device; connect routes by deviceId/address; `server.deviceStates()` returns `{[deviceId]:state}`; `server.deviceState(deviceId?)`/`setState(patch,deviceId?)` may omit the id for a single device but must specify it for multiple; sessions.links adds `deviceId`; close closes all drivers; old `device`/legacy behavior unchanged.
- bridge: `start(host,port,"device",selection)` selection can be a string (legacy) or an array of device ids (multi-device; any-length array takes the multi path); snapshot adds `activeDevices`, `deviceStates`, keeping `activeDevice`/`deviceState` for first-device compatibility; `setDeviceState(state, deviceId?)` requires deviceId with multiple devices; save/delete lock checks all running devices; notify finds the matching profile by link.deviceId.
- UI: the integration workbench device selection adds a "multi-device mode" + multi-select; start passes an array; the state panel adds a device selector (`#device-state-target`) to edit by deviceId; manual notifications are disabled with a hint when multiple devices are active (documented boundary); the single-device path is completely unchanged.
- Tests: server multi-device WS tests (scan multiple devices, connect by deviceId, state isolation, notify routing, setState with explicit id, old single-device regression); bridge/UI e2e (multi-select start, state isolation, stop restore); full regression.
