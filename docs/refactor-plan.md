> **Historical record**: This is the Round 1 generalization refactor plan and execution record; see [generic-completion-plan.md](generic-completion-plan.md) for Round 2 and [generic-completion-plan-round3.md](generic-completion-plan-round3.md) for Round 3 (P0→P1→P2). Current acceptance is governed by [ACCEPTANCE.md](../protocol/ACCEPTANCE.md).

# BLE2WiFi generic Bluetooth Mock refactor implementation plan

> **English** | [简体中文](refactor-plan.zh-CN.md)

> **Language note (current runtime)**: CLI tools output English by default (`--lang zh-CN` or `BLE2WIFI_LANG=zh-CN` selects Simplified Chinese), and built-in device names are stored in English. Electron and the iOS Demo default to English with in-app Chinese switching. All counts and status in this Round 1 record remain historical (2026-12-19).

> **Round 2 status note (2026-12-19)**: This file is the Round 1 plan and Round 1 execution record (simulator 80 / Electron 71 / UI 28 / Swift 6, total 185). Round 2 has completed native iOS/Android SDK optional capability mapping, cross-platform generic fixture acceptance, stream once/set, relative arithmetic, onRead effects, application-layer long writes (≤8192) and MTU request/visibility negotiation; the latest counts are **simulator 91 / Electron 71 / UI 28 / Swift 7 = 197**, plus Android API 35 emulator generic smoke 21 checks + legacy Echo PASS. For the latest scope/implementation, see [generic-completion-plan.md](generic-completion-plan.md), [device-profile-v3.md](device-profile-v3.md), [protocol/ACCEPTANCE.md](../protocol/ACCEPTANCE.md); in this file, "SDK does not send optional ops / maxWriteLength 1–512 / long write out of scope / 185 items" etc. are all Round 1 historical status.
>
> Date prepared: 2026-12-19. Status: **Round 1 complete (historical record)**.
>
> Basis: the current-state analysis in `docs/ble-mock-generalization.md` and the scope confirmed by the user.
>
> Confirmed scope:
> 1. Target band/watch Apps can all integrate the existing BLE2WiFi SDK/Hook; taking over third-party closed-source Apps is not implemented.
> 2. Indication acknowledgement, descriptor, MTU/long write, pairing/encryption, advertising manufacturer data etc. are **needed but optional GATT capabilities with default parameters**; defaults must not change existing App/SDK behavior.
> 3. One run simulates only **one device**, with no multi-device concurrency; multiple GATT connections to the same device are retained.
>
> Baseline (re-run and passed before execution): simulator `node --test` 48/48; electron `npm test` 57/57; electron `npm run test:ui` 25/25.

---

## 1. Goals and scope

### 1.1 Target outcomes

Transform the project from "a VCI/diagnostics-specific WS simulator + desktop tooling manager" into a generic Bluetooth Mock **centered on a generic GATT peripheral, with old VCI/ECU/Thinkcar retained in parallel as compatibility Packs**:

1. **Generic GATT runtime**: one Profile can describe any number of GATT services/characteristics; supports per-characteristic values, read/write/write-without-response, notify/indicate, subscribe/unsubscribe, proactive timed pushes, behavior rules, state and manual injection.
2. **Generic device library**: two no-code built-in templates "Heart Rate Band (Standard GATT)" and "UART Echo (Raw Bytes)"; users can copy them as custom devices, edit validated DeviceProfile JSON, save/delete, and copy/edit for import/export-style flows, and start them in the workbench in "Generic device simulation" mode.
3. **Clean kernel boundary**: the new core (Profile/Value/Behavior/Runtime/Server) contains no Thinkcar/ECU/ELM327/VCI business code; old VCI/ECU/Thinkcar/Echo are migrated to **Legacy Packs**, connected to the WS server through a unified driver interface. All existing behavior of the old project mode, old JSON/TXT and old UI remains unchanged.
4. **Optional GATT capabilities**: the Profile provides optional configuration and switches with defaults (MTU/write limit, indication acknowledgement, descriptor, advertising extension data, pairing gate); when disabled by default it is fully compatible with current WS v1 + existing SDKs. New capabilities are provided as **optional WS operations** and fully tested server-side; this round does not modify the iOS/Android native SDKs (capabilities requiring extended client support will be clearly marked).
5. **Verifiable delivery**: all original 48+57+25 tests continue to pass; new unit/integration/UI tests for the generic runtime, device library, device simulation and optional capabilities; docs and acceptance records updated in sync.

### 1.2 Explicit non-goals / boundaries

- No simultaneous multi-device simulation, device pool or multi-port orchestration; one run, one device.
- No real RF/HCI, SMP pairing encryption, system pairing dialogs, HID/ANCS/system services, audio, background BLE, OTA security flows.
- Do not intercept third-party Apps not integrated with BLE2WiFi SDK/Hook.
- Do not rewrite the existing Mock management (VCI tooling/rules/protocol/Thinkcar) UI and data processing chain; they remain the Legacy Pack's dedicated configuration and run path, to avoid breaking existing assets and 25 UI tests.
- Do not forcibly convert v2 project JSON/tooling to v3 DeviceProfile; v2 configurations continue to be consumed natively by Legacy Packs (old project mode), and v3 DeviceProfile is only for the new generic device library and device mode.
- This round does not modify the iOS/Android SDKs: the generic default path directly reuses the existing WS v1 and SDKs; indication ack, custom descriptor and pairing gate are optional extension operations that existing SDKs do not call and that are disabled by default; add SDK mapping later if needed.
- No graphical behavior orchestration/node graph; device library editing is mainly validated JSON text, with GATT preview, template copy, error hints, save/delete. Ordinary bands/sensors can be expressed with no-code rules and streams; complex old dynamic protocols continue to be carried by Legacy Pack JS logic. The new generic runtime also provides a trusted-Pack JS hook interface (registered by code only; no UI script upload).

### 1.3 Key architecture decisions

1. **Two parallel drivers, one unified WS server.** `server.mjs` is responsible only for WS authentication, message routing, connections/sessions and activity recording; all business capability is delegated to the driver:
   - `createDeviceRuntime(compiled, hostOptions)`: the new generic GATT/behavior driver.
   - `createLegacyDriver({ project, matchWrite, ... })`: wraps the existing `project.mjs` / `thinkcar.mjs` / `ecu.mjs` / `elm327.mjs` and Echo/raw-rule logic as the old Pack.
   - Both expose the same driver interface to the server, so the server no longer imports any VCI/Thinkcar/ECU file.
2. **DeviceProfile v3 + declarative behavior**: static identity/advertising/GATT/state/streams/rules are all serializable JSON; the validator fills defaults; the device library persists custom Profiles. Complex logic is carried by trusted Pack JS hooks or the Legacy Driver.
3. **Legacy data and UI frozen**: v2 Mock configuration, project mode, Echo mode, and existing DOM ids/navigation/flows all stay usable; add a "Device library" nav and "Generic device simulation" mode without changing old page semantics. VCI/Thinkcar-related bridge log decoration in old code moves into the Legacy Pack module.
4. **Optional capabilities default to current behavior**: without optional fields, `discover` / `scan.result` / notification event structures, read/write limits, error messages and v1 behavior are all unchanged; new fields/operations appear only when enabled.
5. **Tests first and regression gates**: add/change tests at each stage first; the original 130 tests (48+57+25) must pass at the end of every stage; finally run the full verification.

---

## 2. Target structure

```text
simulator/
  profile.mjs             # Generic DeviceProfile v3 validation/normalization/defaults; wireUuid
  values.mjs              # ValueSpec / ScalarSpec evaluation (bytes/text/payload/state/u8/u16le/ascii...)
  scheduler.mjs           # after/every/cancel + injectable clock; timer cleanup
  behavior.mjs            # declarative streams/rules compilation and matching (reuses mock.mjs Hex/JSON matching tools)
  device.mjs              # compileDevice + createDeviceRuntime (GATT database, link, subscriptions, notification queue, behavior execution, optional capabilities, hooks)
  packs.mjs               # built-in generic Pack registry (list/get/compile)
  packs/
    demo-heart-rate-band.mjs  # heart-rate band: 180D/180F/180A, periodic heart-rate notifications after subscribe + control-point writes change state
    demo-uart-echo.mjs        # FFF0/FFF1 raw-byte Echo (declarative rules)
    legacy-vci.mjs            # Legacy/ECHO driver adapter (reuses project/session/protocol/thinkcar/ecu/elm327)
  server.mjs              # WS service + generic driver dispatch (including optional extension ops)
  project.mjs / protocol.mjs / mock.mjs / scenario.mjs / thinkcar*.mjs / ecu.mjs / elm327.mjs
                          # kept as Legacy Pack-internal dependencies (referenced by legacy-vci.mjs; the new core does not reference them)
  device.test.mjs / device-stream.test.mjs / ...
  architecture.test.mjs   # dependency boundary checks
electron/
  device-storage.mjs      # custom device library persistence (devices.json, isolated from the Mock library)
  bridge.mjs              # adds device run mode, device library CRUD, state updates, notification targets; Legacy path preserved
  actions.mjs / preload.cjs / main.mjs
  ui/devices.js           # new "Device library" page (template copy, JSON editing, validation, GATT preview, save/delete)
  ui/index.html / app.js / styles.css
  e2e/server.mjs / e2e/devices.spec.mjs
docs/
  device-profile-v3.md    # Profile/behavior/optional capabilities/extension WS operation docs
  refactor-plan.md        # this file
protocol/ACCEPTANCE.md / README.md / electron/README.md / README.md updated
```

---

## 3. Interface contracts

### 3.1 Driver interface (server ↔ runtime/legacy pack)

`linkToken` is a globally unique link token generated by the driver (to avoid conflicts when different WS sessions use the same `connectionId`); the server maintains the `connectionId ↔ linkToken ↔ peer` mapping.

```js
driver.peripheral                // { deviceId, address, name, rssi, serviceUuids, [optional advertising fields] }
driver.matchesScan(filters)      // boolean; filters are the scan.start serviceUuids (may be empty)
driver.connect({ deviceId, address }) -> linkToken   // throws Error('Unknown device') on no match
driver.disconnect(linkToken)     // cleans up link state/timers without emitting events
driver.linkInfo(linkToken)       // -> { subscribed: boolean, [subscriptions], value: base64String }
driver.discover(linkToken)       // -> services[] (JSON-serializable; v1 shape)
driver.read(linkToken, { serviceUuid, characteristicUuid }) -> { value: base64String }
driver.prepareWrite(linkToken, { serviceUuid, characteristicUuid, bytes: Buffer, withResponse, requestId }) -> transaction
driver.commitWrite(transaction)  // called after the server sends the ok result; triggers behavior/notifications internally
driver.prepareSubscribe(linkToken, { serviceUuid, characteristicUuid, enabled }) -> transaction
driver.commitSubscribe(transaction)
driver.notifyManual(linkToken, { value: base64String, target? }) // manual injection; throws when subscriptions/capabilities are not satisfied
driver.close()                   // cleans up all links, timers, queues
// Optional extensions (generic driver only; the server calls them after capability checks):
driver.readDescriptor(linkToken, { serviceUuid, characteristicUuid, descriptorUuid }) -> { value: base64String }
driver.writeDescriptor(linkToken, { serviceUuid, characteristicUuid, descriptorUuid, value: base64String })
driver.pair(linkToken)           // marks as paired when pairing=required
driver.ackIndication(linkToken, { serviceUuid, characteristicUuid })
driver.stateSnapshot() -> object // device state (for snapshots/UI)
driver.setState(nextState)       // manually update device state (merge/replace per contract: the passed object replaces top-level keys; validate as a plain object first)
```

The server injects callbacks into the driver: `emitNotification({ linkToken, serviceUuid, characteristicUuid, value, ...extras })`, `emitDisconnected({ linkToken })`, `onActivity({ action, frame, requestId?, connectionId? })`. Notification events are always sent by the server and record `sessionId` on the corresponding WebSocket session; `result` must precede `event`s triggered by the same operation.

**Legacy driver**'s `peripheral`, `discover`, `read`, error messages, `linkInfo`, `mock.hit/miss` activity names/order must match the current behavior; `createProjectSession` continues to produce response fragments and output them via the driver's emit callback, keeping `link.subscribed` and `link.value` semantics.

### 3.2 DeviceProfile v3 (full fields in docs/device-profile-v3.md)

Top level:
- `schemaVersion: 3` (required)
- `id`: stable identifier (`[a-z0-9][a-z0-9._-]{1,63}`; custom devices should use the `custom.` prefix; must not conflict with built-ins)
- `name` (1–64 chars; device library display name), `description` (optional ≤256), `category` (optional ≤32)
- `peripheral`: `deviceId` (stable UUID, deterministically generated from id if omitted), `address` (required uppercase MAC), `name` (advertised name 1–64), `rssi` (default -46), `chunkSize` (1–512, default 20), `notificationIntervalMs` (0–60000, default 0); optional advertising extensions: `manufacturerData` (Hex string), `serviceData` (`[{uuid,hex}]`), `txPower`, `appearance`.
- `options` (all optional with defaults): `mtu` (default null, unnegotiated; if set 23–517, write limit = min(512, mtu-3)), `maxWriteLength` (default null, 1–512, explicitly overrides the write limit), `indicationAck` (default false), `pairing` (`'none'` default | `'required'`).
- `gatt.services[]`: `{ uuid, characteristics: [{ uuid, properties, value, read?, descriptors? }] }`
  - `properties`: array, elements `read | write | writeWithoutResponse | notify | indicate`; converted to standard bitmask (2/8/4/16/32).
  - `value`: initial value (ValueSpec, default empty bytes).
  - `read`: optional ValueSpec; re-evaluated on read and updates the current value; if omitted returns the current value (which can be updated by notifications/write behavior).
  - `descriptors`: optional array `{ uuid, value, readable=true, writable=false }` (custom descriptors; CCCD 0x2902 is handled by the bridge/client and not listed here; not declared by default).
- `state`: device-level state object (default `{}`); shared across connections; referenced by streams/reads/rules.
- `behavior`: optional `{ initialState: 'start', streams: [], rules: [] }`.

**ValueSpec**:
- Bytes: Hex string (e.g. `"00 48"`) or `{ text: string }` or `{ bytes: [item...] }` or `{ payload: true }` (current write payload; an error for non-write events).
- `bytes` members: integer 0–255; `{ u8: src, offset? }`, `{ u16le: src, offset? }`, `{ u16be: ... }`, `{ u32le: ... }`, `{ u32be: ... }`; `{ ascii: src, offset?, length? }`; src is `"state.foo"` or `"payload"` (payload requires offset; ascii goes up to length or to the end if omitted).
- Rule `set` scalars: JSON literals such as integers/strings/booleans; numeric extraction such as `{ u8: src, offset? }`; `{ ascii: src, offset?, length? }`; `{ state: "key" }` copies a state value.
- Parse failures, out-of-range values and type mismatches throw clear errors at compile or behavior-execution time; behavior failures produce no partial state/notification (evaluate all effects first, then commit).

**Behavior**:
- `streams[]`: `{ id, characteristic: "service/char", everyMs (1–60000), delayMs (0–60000, default 0), start: "subscribe"|"connect"|"manual" (default "subscribe"), value: ValueSpec }`; scheduled independently per link; the same id does not start twice on one link. Streams started by subscribe stop automatically and are cleaned up when the corresponding characteristic is unsubscribed/the link disconnects; each send updates the target characteristic's current value; when unsubscribed, only the value is updated without sending an event; notifications are sent per the fragmentation configuration.
- `rules[]`: `{ name?, whenState?, nextState?, on?: "write" (default), characteristic: "service/char", match?: MatchSpec, set?: {key: ScalarSpec}, notify?: NotifyEffect|NotifyEffect[], delayMs?: 0–60000, startStreams?: [id], stopStreams?: [id], disconnect?: boolean }`
  - `MatchSpec`: omitted or `{type:"any"}`; `{type:"hex", value:"01 ?? **"}` (reuses `compileHexMatch` syntax); `{type:"text", value:"..."}`; `{type:"json", value:{...}}` (top-level field equality match, reusing existing semantics).
  - Rules run in array order, first match executes; `whenState` matches only when equal to the current link's behaviorState; after a match update behaviorState = `nextState` (if present). Rules without `whenState` match in any state; a rule that matches without notify only acks.
  - `NotifyEffect`: `{ characteristic: "service/char", value: ValueSpec, delayMs?: 0–60000 }`; the target characteristic must exist; is a notify/indicate declaration required to notify? — uniformly require the target characteristic to have notify or indicate before it can queue a send (otherwise the behavior config errors at compile time), but allow updating the current value for an unsubscribed target.
  - After all effects evaluate successfully, apply `set` atomically (write state then compute notification values; notification values may reference the new state; split rules/use hooks if the old state is needed), schedule notifications per `delayMs`; event order stays FIFO, set commits immediately.
- Each rule/stream error is rejected at compile time where possible; runtime errors are recorded as `behavior.error` activity without crashing the server.

**JS hooks (trusted Pack)**: `createDeviceRuntime(compiled, { hooks })`; `hooks` is `{ onConnect?, onDisconnect?, onSubscribe?(e), onRead?(e), onWrite?(e) }`, `e` provides `{ connectionId, characteristic, bytes, state, ... }`; `onRead` may return `Buffer/Uint8Array`/`{value: Buffer}`; `onWrite/onSubscribe` may return ready effects (`{ set, notify:[{characteristic, value: Buffer, delayMs?}], startStreams, stopStreams }`); executed together with declarative rules (hooks first, rules after). No hooks by default.

**Optional WS operations (additive; existing SDKs do not send them)**:
- `pair`: `{ connectionId }` → ok; marks the link as paired (only meaningful with `pairing:'required'`; no call needed when the default is none).
- `descriptor.read`: `{ connectionId, serviceUuid, characteristicUuid, descriptorUuid }` → `{ value }`.
- `descriptor.write`: same as above + `value` → ok.
- `indication.ack`: `{ connectionId, serviceUuid, characteristicUuid, notificationId }` → ok; after `indicationAck` is enabled, each notification event for an indicate-only characteristic carries `notificationId` and `ackRequired:true` and is sent as a single event (not split); the next one is sent only after the matching ack is received (same link/char). By default `indicationAck:false` does not send these extra fields and treats them as ordinary notifications.
- Optional capability trigger conditions: with `pairing:'required'`, read/write/subscribe/descriptor operations on an unpaired link return error `Link is not paired`; default none is unaffected. When the effective `mtu/maxWriteLength` write limit is lower than the default 512, a write above the limit returns error `Value exceeds write limit (N bytes)`; at the default 512, >512 is still returned by the server's original validation as `Invalid value` (preserving old tests). `indicationAck:true` is enabled only for indicate-only characteristics; notify+indicate characteristics are treated as notifications. Configured `manufacturerData/serviceData/txPower/appearance` are added to `scan.result`; they do not appear in results by default.

### 3.3 Desktop backend / UI contract

- Persistence: the custom device library is saved to `devices.json` in the same directory as `mock-rules.json` (`{ version:1, profiles:[...] }`); the independent Mock library is likewise isolated. Load failures emit a warning and do not enable partially loaded custom devices (built-in devices remain usable).
- New actions/preload:
  - `deviceLibrary()` → `{ devices: [summary+profile...] }` (includes builtin/custom; built-ins first, custom after).
  - `saveDevice(profile)` → `{ id }` (validate and upsert; save failures/invalid input leave no partial state); `deleteDevice(id)` → `{ id }` (built-ins cannot be deleted; for a running current device, deletion is forbidden or saving its changes may be treated as "the run snapshot stays unchanged" — implementation choice: forbid deleting/saving that device during a run and return a clear error).
  - `setDeviceState(state)` → `{ state }` (device run mode only; must be an object; state can be updated by rules while running, and the UI sees the latest value in snapshots).
  - `notify` 5th parameter (optional) `target = { serviceUuid, characteristicUuid }`: in generic device mode it must match the target subscribed characteristic or the single notification characteristic automatically; ignored in legacy mode.
- `bridge.start(host, port, 'device', deviceId)`: starts the generic device (first by default); `snapshot()` adds `devices` (summary), `deviceWarning`, `activeDevice`, `deviceState`; `snapshot.profile === 'device'`; legacy mode fields unchanged. `notify`/`disconnect` semantics follow the driver in device mode; failures return via the existing `{error}`.
- UI:
  - Navigation adds "Device library"; the page has a left device list (built-in/custom groups, status tags) and a right editing area (name/description/address/GATT summary preview, device Profile JSON textarea, save, delete, copy as custom, new blank template; validation error display). Built-ins are read-only, editable after copying; saving refreshes the list and the workbench device dropdown.
  - The workbench "Simulation mode" adds "Generic device simulation" (`device`) + a device dropdown (`device-source`, single select); the running header/summary shows device name, address, service/characteristic counts; the "Simulated peripheral" UUID summary is shown per the first group's service/writable/notifiable characteristics (device mode); legacy mode DOM behavior is preserved.
  - Manual notification: in device mode a "Notification characteristic" selector appears (notify/indicate characteristics only, subscribed preferred/marked); an unsubscribed target is disabled; payload encoding/byte validation reuses the existing logic; submission carries the target. A new "Device state (JSON)" textarea + "Apply state" button (device mode only) shows the running state; after applying, the next stream/read takes effect.
  - Old pages/selectors/flows are unchanged; the existing 25 UI tests must pass. New `e2e/devices.spec.mjs` covers device library CRUD/validation/persistence/copy, device-mode real WS periodic notifications/read/write/manual notification/state and stop cleanup.

---

## 4. Work packages (all must be complete)

### WP0 — Baseline, boundaries and plan (Phase 0)
- [x] Re-ran and recorded the existing test baseline (48 simulator / 57 electron / 25 UI).
- [x] This plan is on disk; updated `docs/ble-mock-generalization.md` where it disagreed with the final implementation scope (legacy v2 retained, single device, optional capability scope).
- [x] Added `simulator/architecture.test.mjs`: verifies that new core modules must not import `project/thinkcar/ecu/elm327/protocol` and other Legacy files or business strings; legacy driver belongs to packs.
- Acceptance: baseline record exists; boundary tests pass after implementation.

### WP1 — Generic Profile / Value / Scheduler / Behavior / Device Runtime (core)
- [x] `simulator/profile.mjs`: v3 Profile compilation, defaults, validation, stable deviceId, GATT topology expansion, scenario/rule reference validation, optional capability defaults/ranges.
- [x] `simulator/values.mjs`: ValueSpec / ScalarSpec compilation and evaluation, error handling.
- [x] `simulator/scheduler.mjs`: delay/periodic/cancel, close cleanup; injectable clock for tests.
- [x] `simulator/behavior.mjs`: streams/rules compilation, matching (Hex wildcard/Text/JSON/any), state, effects computation; first match, state transition, no partial commit.
- [x] `simulator/device.mjs`: `compileDevice`, `createDeviceRuntime` (or equivalent naming) implementing the 3.1/3.2 contracts: multi-service, properties/permissions, dynamic reads, writes, subscriptions, notification fragment queue, periodic streams, rules, manual state updates, link cleanup, atomicity; optional capabilities (mtu/write limit, indication/ack, descriptor, pairing, advertising extensions); hooks.
- [x] `simulator/packs.mjs` + `packs/demo-heart-rate-band.mjs` + `packs/demo-uart-echo.mjs`: declarative Heart Rate Band (Standard GATT), UART Echo (Raw Bytes); stable IDs and identity.
- [x] Unit tests: `device.test.mjs` / `device-stream.test.mjs` (multi-service, properties, read/write/write-without-response, per-characteristic subscribe, fragmentation, streams, unsubscribe/disconnect cleanup, rule state, atomic failure, timing, optional capabilities, hooks, validation errors).
- Acceptance: the unit tests above pass; no Legacy dependencies; `simulator/architecture.test.mjs` passes.

### WP2 — Server driverization + Legacy Pack migration
- [x] `simulator/server.mjs` changed to driver dispatch: WS framing/auth/peer/connectionId/event order/recording preserved; `startSimulator({ project })`, `startSimulator({ device })`, no-argument default Echo, and `device` export compatibility.
- [x] New `simulator/packs/legacy-vci.mjs`: `createLegacyDriver` (compatible with `project` and Echo/raw rules), VCI log decoration `decorateLegacyActivity`, Echo `device` constant; the old `project.mjs` etc. become its internal dependencies, and the core/server no longer directly import business modules.
- [x] Config/driver wiring: scan filtering, deviceId/address connection, discover, read, write ack→runtime.write order, subscribe, manual notification, disconnect, multi-session/same-connectionId isolation, close cleanup.
- [x] Optional WS ops (pair/descriptor/indication.ack) routed to the driver; old drivers that do not support them return a clear error.
- [x] Tests: existing `server.test.mjs` all pass; new generic device WS tests (multi-service, no send before subscribe, stream after subscribe, fragmentation, read, write control, manual notification, disconnect/reconnect, same connectionId across sessions does not cross, optional capabilities).
- Acceptance: simulator full node --test passes; the old VCI flow of `verify-ios.mjs` can still start (run Swift if the environment allows, otherwise at least server tests).

### WP3 — Desktop backend: device library, device run mode and persistence
- [x] `electron/device-storage.mjs`: device file location, atomic write, load/recovery, independent library isolation; load warnings.
- [x] `bridge.mjs`: device library (built-in + custom) memory/persistence, CRUD, validation, ID conflicts and running restrictions; `start(...,'device',id)`; new snapshot fields; notify target; setDeviceState; Legacy log decoration calls the migrated pack functions; stop/state cleanup.
- [x] `actions.mjs` / `preload.cjs` / `main.mjs` / `mock-storage.mjs`: add actions/preload methods, `persistDevices` wiring, main-process startup recovery, warnings; do not break old actions behavior/tests.
- [x] `e2e/server.mjs`: supports device persistence and reset/restart; shim automatically exposes new actions.
- [x] Tests: new `device-library.test.mjs` (persistence/isolation/validation/rejection/warnings/recovery), `device-bridge.test.mjs` (real WS device mode full flow, state, notify target, running restrictions, snapshot, stop cleanup); existing Electron node tests all pass.
- Acceptance: Electron node --test all pass; new device library/bridge tests pass.

### WP4 — Electron UI: device library + generic device workbench
- [x] `index.html`: add "Device library" nav/page; the workbench adds generic device mode, device dropdown, notification target and device state area; include `devices.js`; keep old DOM ids/text/structure.
- [x] `ui/devices.js`: listing, template copy/new, JSON editing and validation, GATT summary preview, save/delete/copy ID, unsaved-changes prompt, errors/feedback; calls WP3 actions.
- [x] `ui/app.js`: device-mode start selection, device summary, notification target/subscription checks, state display/apply, page-switch refresh; ensure the old project/echo paths are completely unchanged.
- [x] `ui/styles.css`: reuse the workbench layout, add necessary styles for the device library/device mode; no page-scroll layout regressions.
- [x] `e2e/devices.spec.mjs`: device library CRUD/copy/validation/restart persistence; device-mode real WS (subscribe→periodic notification→read→write control→state update→manual notification→disconnect); old UI 25 tests all pass.
- Acceptance: `npm run test:ui` all pass (old 25 + new device tests).

### WP5 — Optional GATT capabilities, defaults, docs and boundaries
- [x] Optional capability runtime semantics aligned with WP1/WP2: mtu/maxWriteLength, indicationAck, descriptors, pairing, advertising extension data; with defaults off, v1 results/events/errors/bytes remain unchanged.
- [x] Test coverage for defaults unchanged and each optional capability enabled: write-limit rejection, pairing gate+pair, descriptor read/write, indication ack flow control, advertising fields in scan.result, fields absent when not enabled; SDK incompatibility limits documented.
- [x] Docs: `docs/device-profile-v3.md`, `README.md`, `electron/README.md`, `protocol/README.md` (new optional op descriptions and default behavior), `protocol/ACCEPTANCE.md` (new coverage, boundaries and unaccepted items), root README generic device usage example, legacy VCI notes kept.
- Acceptance: all new capability tests pass; docs match implementation/actual test counts; do not claim native capabilities not implemented.

### WP6 — Full regression, acceptance and report
- [x] Sync the simulator package to electron/node_modules (`npm ci` or equivalent sync); `simulator` full `npm test`; `electron` `npm test`; `electron` `npm run test:ui`; `simulator/verify-ios.mjs` (run if possible).
- [x] Check `git diff`: do not commit unrelated build artifacts; docs match code; old tests are not deleted or altered (except necessary additions for the new contract; do not weaken assertions).
- [x] Tick completed items in `docs/refactor-plan.md` and record test counts/commit summary; summarize completed/uncovered boundaries.

---

## 5. Collaboration and write boundaries

- `core-dev`: WP1 files (profile/values/scheduler/behavior/device/packs.mjs/the two demo packs and core unit tests). Must not modify server/project/electron.
- `server-dev`: WP2 files (server.mjs, packs/legacy-vci.mjs, server tests, verify-ios if needed). Read-only access to core modules; integrate per the 3.1 contract.
- `desktop-dev`: WP3 files (bridge/actions/preload/main/storage/e2e server + backend tests). Read-only access to core and server interfaces.
- `ui-dev`: WP4 files (ui/index.html, ui/app.js, ui/devices.js, ui/styles.css, e2e/devices.spec.mjs). Call actions per the 3.3 contract; do not modify bridge/actions.
- Lead: WP0/WP5/WP6 coordination, cross-module fixes, final acceptance; merges when shared tests/docs conflict.

## 6. Risks and mitigations

- **Legacy behavior regression**: the Legacy driver logic is mostly carried over; first keep the old server logic for comparison, then replace; run the 48/57 tests each time; run UI tests every round.
- **Interface drift**: the Section 3 contract is authoritative; if core/server/electron needs adjustment, update the plan/interface first and notify; Lead fixes during integration.
- **Timer flake**: use short periods (10–40ms) or an injectable scheduler in tests; clean up link/stop in every test; assert with polling/event waiting, not fragile sleep; long periods only for demos.
- **Optional capability default drift**: the default path keeps the old field shapes; optional fields/ops appear only when enabled; explicitly test "not present when not enabled".
- **Fragile old UI tests**: only append DOM/navigation, do not change existing ids/text/flows; a hidden new page does not affect layout; new e2e asserts the page viewport does not scroll (old test).
- **Misleading optional capabilities**: pairing is only an App-visible gate; indication ack/descriptor/pairing are WS extensions that the current SDK does not send; docs clearly mark this and do not claim the SDK already supports them.
- **npm dependency copy**: electron's `ble2wifi-simulator` is an installed copy; sync after each simulator change; final verification after a clean sync.
- **Scope control**: do not add multi-device/UI graphical orchestration/new mobile features mid-way; write any necessary additional change into the plan and acceptance first.

## 7. Execution record (completed 2026-12-19)

**Status: plan fully complete (WP0–WP6), final verification passed.**

### Final verification results

| Suite | Result | Notes |
| --- | --- | --- |
| `npm --prefix simulator test` | **80 / 80** | original Legacy/protocol tests + architecture boundaries 3 + generic core `device.test.mjs` 10 + `device-stream.test.mjs` 8 + generic WS `device-server.test.mjs` 7 + server extensions 4 |
| `npm --prefix electron test` | **71 / 71** | original 57 + device library `device-library.test.mjs` 9 + device bridge `device-bridge.test.mjs` 5 |
| `npm --prefix electron run test:ui` | **28 / 28** | original 25 (keeping original assertions, only the `#listener-profile` option list synced with the new "Generic device simulation" entry) + device library/generic device mode 3 |
| `npm --prefix simulator run test:ios` | **6 / 6** | Swift `EchoTests`: Echo, VCI framed, VCI ECU compatibility (legacy path) |

Total 185 automated tests passed, 0 failed. `simulator/verify-ios.mjs` was not modified; the legacy project path continues to start via `startSimulator({ project })`.

### Work package landing summary

- **WP0**: baseline 48 simulator / 57 electron / 25 UI re-run and recorded; `docs/ble-mock-generalization.md` adds the implementation scope revision; new `simulator/architecture.test.mjs` guards that core modules do not import Legacy VCI/Thinkcar/ECU/protocol, the server does not directly import Legacy business engines, and Legacy engines are encapsulated in packs.
- **WP1**: led directly by Lead (core-dev handed over due to a progress blockage):
  - `simulator/uuid.mjs`, `scheduler.mjs`, `values.mjs`, `behavior.mjs`, `profile.mjs`, `device.mjs`, `packs.mjs`, built-in `packs/demo-heart-rate-band.mjs` (3 services / 5 characteristics / periodic heart rate / control-point write) and `packs/demo-uart-echo.mjs`.
  - In addition to the planned interfaces, generic Pack hook support is exported (onRead/onWrite/onSubscribe/onConnect/onDisconnect); `compileDevice` is idempotent on already-compiled objects; `compileDeviceProfile`/`compileProfile` aliases and `propertyBits` helper export for desktop/tests.
  - Unit tests use an injectable `createManualClock()`, covering stream timing, fragment queue, unsubscribe cleanup, rule state machine/atomic failure, hooks and optional capabilities.
- **WP2**: `server.mjs` changed to unified driver dispatch; new `packs/legacy-vci.mjs` carries over all Legacy projects + Echo/raw rules, `decorateLegacyActivity`, Echo constants; `server.test.mjs` adds project driver/extension op rejection/decorator cases; new `device-server.test.mjs` 7 real WS tests (multi-service, stream/fragmentation, same-connectionId cross-session isolation, disconnect, pair/descriptor/advertising extensions, write limit/indication ack, pack input).
  - Optional WS ops: `pair`, `descriptor.read`, `descriptor.write`, `indication.ack`; Legacy driver returns `Unsupported operation: <op> (not supported by this driver)`.
  - The server retains `startSimulator({ project })`, `startSimulator({ device })`, no-argument Echo and the `device` export; project takes precedence over device (when both are passed).
- **WP3**: `device-storage.mjs` atomic write/recovery/isolation/warnings; `bridge.mjs`, `actions.mjs`, `preload.cjs`, `main.mjs`, `e2e/server.mjs` complete device library CRUD, device run mode, new snapshot fields, target manual notification, state merging and Legacy log decoration migration; `device-library.test.mjs` 9 items + `device-bridge.test.mjs` 5 items; Lead additionally adds a `value` field to traffic logs and improves generic activity summaries, without affecting old tests.
- **WP4**: `ui/devices.js` (device library template copy/new/JSON validation/GATT and behavior summary/save/delete/persistence/unsaved and running restrictions); `index.html`, `app.js`, `styles.css` add the device library page and generic device mode incrementally, preserving old DOM/flows; `e2e/devices.spec.mjs` 3 items (including real WS heart-rate stream/control write/state/manual notification/cleanup). Only `e2e/project.spec.mjs:665`'s option expectation array was modified, as authorized.
- **WP5**: Profile `options` defaults = current behavior: `mtu:null, maxWriteLength:null, indicationAck:false, pairing:"none"`; default effective write limit 512, default discover/scan/notification shapes unchanged; when enabled, implements write limit, pairing gate (`pair`), custom descriptor read/write, indication acknowledgement flow control and advertising extension fields. Adds `docs/device-profile-v3.md`; updates root README, Electron README, protocol README and ACCEPTANCE in sync.
  - **Optional items not done**: this round does not implement GATT error-code/latency fault injection fields, real SMP/link encryption/system pairing, MTU negotiation or >512 long writes; these are not in the user-confirmed must-have list and are marked as boundaries in docs/acceptance. Native iOS/Android SDKs unchanged and do not send optional ops; `indicationAck/pairing/custom descriptor` require an extended client.
  - Old project v2 JSON and TXT tooling keep the original path, original UI and original format, with no v3 conversion; new generic devices use v3 and `devices.json` independently (a conservative migration decision, avoiding breaking 57 Electron + 25 UI tests and real tooling data).
- **WP6**: synced `simulator/` to `electron/node_modules/ble2wifi-simulator`; full suites pass; all `docs/refactor-plan.md` items ticked; acceptance docs record test counts and boundaries. Unverified: real Electron native IPC/system dialogs, Android Demo re-run, real target App/bands, native SDK mapping of optional ops; all stated in `protocol/ACCEPTANCE.md`.

### Follow-up fixes after independent review

Before delivery, two read-only reviewers reviewed core/server and desktop/UI/docs respectively; all confirmed boundary issues were fixed and regressed:
- Core: pending acknowledgements for `indicationAck` are cleared when unsubscribing/stopping the corresponding stream, restoring the queue; unsubscribing cancels the characteristic's delayed notification timers; characteristic value/read, stream value and descriptor value reject `payload` references at compile time and no longer pass a fake empty payload at runtime; effects returned by hooks are fully validated/cloned before atomic application; writes with no matching rule now also record `behavior.miss`; `indication.ack` requires notificationId.
- Server/desktop: restore the Legacy `notify` order (subscribe check first, value check after); devices being started are also included in save/delete locking; UI invalid-JSON "Copy as custom" no longer falls back to the old Profile; device drafts are included in `beforeunload`/native close confirmation; frontend pre-checks align with backend on id length/MAC case normalization, with an explicit note that they are only basic validation.
- Docs: synced the semantics and final test counts; added generic device vs Legacy boundaries and optional extensions being server-only.
- Final automation: simulator 80/80, electron 71/71, UI 28/28, Swift 6/6 (total 185 passed); `device-profile-v3.md`, README, ACCEPTANCE and the execution record are consistent.

### Remaining / optional follow-ups (do not affect this round's acceptance)

1. To enable indicationAck, custom descriptors or the pairing gate for real Apps, the corresponding optional ops need to be mapped into the iOS/Android SDKs (this round's server and test clients already support them).
2. For >512-byte long writes/real MTU negotiation or GATT status codes, a v1-compatible protocol extension + both SDKs are needed.
3. If in-UI behavior orchestration/JS upload is needed later, it can be built on the existing streams/rules JSON and trusted Pack hooks; the current security boundary stays "declarative first, trusted code extension".
4. Other follow-ups (device library file import/export, multi-device concurrency, CLI/record-replay, CLI headless) are not in this round's plan; schedule them when there is actual demand.
