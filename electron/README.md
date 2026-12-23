# Electron Workbench

> **English** | [简体中文](README.zh-CN.md)

Requires Node.js 22.12+. Run from the project root:

```sh
cd electron
npm ci
npm start
```

Two simulation modes are available side by side:

- **Generic device simulation (new)**: in the **Device library**, select or customize a `DeviceProfile v3`, then select **Generic device simulation** in the Workbench; it supports standard multi-service GATT, dynamic read values, periodic notifications after subscription, write rules, state injection, and optional GATT extensions. See below and [DeviceProfile v3](../docs/device-profile-v3.md) for details.
- **Project protocol simulation (VCI-compatible)**: continues to use the existing **Mock management**. We recommend importing the [VCI protocol project example](project-vci-example.json), checking **Enable Mock**, and clicking **Save and apply**; then select **Project protocol simulation** in the Workbench and start listening. The default address is `ws://127.0.0.1:8765/ble`.

Legacy project mode maintains the peripheral name, MAC, services, send/receive characteristics, and frame header, length, sequence number, checksum, and frame trailer under **Mock management → Project and protocol settings**. Req / Ans in ordinary rules contain only the payload; the project engine receives and validates the complete request, then automatically wraps the response after a match. It supports strict ordering, state, multiple responses, response delays, no-response commands, and retry/resend. Stop the project listener before saving changes. For the complete format and implementation steps, see [project protocol configuration](../protocol/PROJECTS.md).

**Raw bytes / Echo** uses `FFF1` for sending and receiving and works with the existing Android Echo Demo. Back up projects, protocols, scenarios, and payloads together as JSON.

## Device Library and Generic Device Simulation

The **Device library** on the left provides:

- Built-in templates: **Heart Rate Band (Standard GATT)** (180D heart rate, 180F battery, 180A device information; after subscribing to 2A37, it notifies every 1 s; writing `01 <bpm>` to 2A39 updates the heart rate) and **UART Echo (Raw Bytes)** (FFF0/FFF1 echo). Built-in template names and other built-in data names are stored in English and shown as stored in both UI languages. `Raw Bytes` and `BLE2WiFi Project` are likewise unchanged data names.
- **Copy as custom** / **New template**: creates an independent device under `custom.*` with its own `deviceId`; edit the Profile JSON (services, characteristics, properties, initial/dynamic read values, behavior streams/rules, options); the name/description/MAC/category stay in sync with the JSON in both directions; GATT and behavior summary previews; local and backend validation before saving, so invalid drafts never overwrite saved devices; deletion requires confirmation.
- **Validate JSON** calls the backend `bridge.validateDevice(profile)` (`compileDeviceProfile`) and returns the service/characteristic counts; semantic errors (such as unknown characteristic references) are shown immediately before saving; validation neither saves nor modifies the draft.
- Built-in devices are read-only; the currently running device cannot be saved or deleted, while other devices remain editable; after stopping the listener, it can be saved or deleted.
- Custom devices are saved to `devices.json` in the same directory as `mock-rules.json` (an Isolated Mock Library is isolated in the same way). If loading fails, all custom devices are disabled and built-in templates remain available, with a warning shown in the Device library and Workbench.
- **External Packs and capture import (Round 4)**: **Import Pack** in the Device library toolbar loads a trusted `.mjs` (single-file source; hooks run in the main process; read-only, tagged `Pack`/`hooks N`, valid for the current session only, and not written to `devices.json`); **Import capture** turns `ble2wifi-capture/v1` JSON into an unsaved GATT skeleton draft (including current values; add behavior before saving). See [hooks / Pack](../docs/hooks-and-packs.md) and [capture format](../docs/capture-format.md) for details.
- **Device package exchange and behavior templates (Round 3)**: the device editor toolbar supports **Import JSON** / **Export JSON** (exports the current draft; imports create an unsaved draft with basic validation, and invalid files do not change the draft); the behavior summary shows stream/rule names and supports inserting minimal notification-stream or write-rule templates into `behavior.streams` / `behavior.rules` (characteristics are chosen automatically from the current GATT; append-only without overwriting, and the last inserted entry can be deleted). Full validation is still performed by the backend compile on save.

In the Workbench, set **Simulation mode** to **Generic device simulation**, choose a device, and start listening (enable **Multi-device mode** to select multiple devices and start them together):

- The run summary shows device names, addresses, and service/characteristic counts; in single-device mode, scanning returns only that device. In multi-device mode, the summary lists the names/addresses of N devices, and scanning returns one matching `scan.result` per device; a **Target device** selector appears in the device state panel, letting you edit/apply only that device's state by deviceId without affecting other devices. In multi-device mode, the manual notification form is disabled (the backend still routes by link.deviceId), and on the Device library page only the backend lock blocks non-first running devices (not every button is visually grayed out).
- Import/export and template buttons live on the Device library page; multi-device state is driven by the `activeDevices` / `deviceStates` / `multiDevice` snapshot fields, while the legacy single-device fields `activeDevice`/`deviceState` remain for compatibility with the first device.
- The **Notification characteristic** dropdown appears in the manual notification area: it lists only characteristics that support notify/indicate, prioritizing subscribed ones; notifications are split into fragments according to the Profile's `chunkSize`/`notificationIntervalMs`. Unsubscribed characteristics cannot be injected.
- The **Device state** area shows the running device's state JSON (for example the heart-rate band's `{"heartRate":72,"battery":86}`); after editing, click **Apply state**, and the state is merged by top-level keys; the next stream tick or dynamic `read` uses the new state. Stopping the listener clears the runtime state, and the next start returns to the Profile's initial `state`.
- For generic device behavior, options, and extension WS ops, see [DeviceProfile v3](../docs/device-profile-v3.md) and the [protocol](../protocol/README.md#optional-extension-operations). The iOS/Android SDKs map automatic pair retry, automatic indication acknowledgement, custom descriptors, extended broadcast fields, the connect write limit, and Android requestMtu; legacy SDKs remain fully compatible when optional capabilities are off by default. `appearance` is exposed only in WS `scan.result`; real SMP/system pairing/bond broadcasts are not simulated.

For complete Profile examples, ValueSpec, streams/rules, and JS hooks (the trusted Pack extension point), see [DeviceProfile v3](../docs/device-profile-v3.md). **Path A new-user entry points**: start with [Integrating Your Own BLE Protocol with a JSON DeviceProfile](../docs/custom-protocol-guide.md) and the importable example [examples/custom-device](../examples/custom-device/README.md) (or start headless with `npm run serve -- --profile examples/custom-device/device-profile.json`).

## Connecting Native Demos

| Run location | How the native Demo connects |
| --- | --- |
| iOS Simulator on macOS | Use `ws://127.0.0.1:8765/ble` with the Token left blank. Both Swift and Objective-C use the Debug scheme. |
| iPhone on the LAN | In Electron, select the Mac's LAN network interface and start listening, then use the WebSocket address and the current listener's Bearer Token shown by Electron. The host Info.plist must declare Local Network permission (an ATS exception is usually unnecessary); see [iOS real-device debugging](../ios/README.md#real-device-and-lan-debugging). |
| Android emulator or USB-debugged physical device | Run `adb reverse tcp:8765 tcp:8765` and use `ws://127.0.0.1:8765/ble` with the Token left blank. |

On the iOS Demo's VCI automated test screen, fill in the request and expected response, then tap **Run VCI test**. The Demo UI starts in English and can be switched from its navigation-bar **Language** button; see [Interface Language](../ios/demo/README.md#interface-language). For test steps, see the [iOS Demo integration guide](../ios/demo/README.md).

## Mock Rules

Open **Mock management** on the left, click **New group** to set the match mode and response format, then click **Add mock text** to fill in the rule name, request payload, and response payload. Rules inside a group inherit the group settings. Both groups and rules within a group can be reordered. Open **Rules file** to import or export payload TXT / project JSON. Click **Save and apply** to save the configuration locally. **Try match** starts from the current draft's initial state or first step and displays the Header / Body / End and the complete frame. After selecting project mode in the Workbench, these payload rules are used.

Development and packaged builds share `BLE2WiFi/mock-rules.json` under the system application data directory (on macOS, `~/Library/Application Support/BLE2WiFi/mock-rules.json`). Each library runs only one instance. A normal `npm start` opens the standard library. If `--user-data-dir` is passed at startup to point at another directory, the independent window reads and writes only that directory and always shows **Isolated Mock Library** and **Open Standard Library**. After testing, use that button to return to your original groups.

The arrow to the left of a group expands or collapses its directory independently. After selecting any group, you can create a subgroup, up to 8 levels deep (including root groups). All descendants inherit the root group's match mode and response format, and tooling documents also share one response file. Matching checks the root group's ordinary rules first, then subgroups in directory order, and finally the current tooling text. Deleting a group removes the entire branch; you can undo before saving. Configurations containing subgroups use JSON backups.

Right-click a group to add a subgroup, add or import Mock text, rename it, or delete it; right-click a text entry to modify, move, or delete it. Deletion requires confirmation and can be undone before saving. Drag a text onto a group to move it, or onto the upper or lower half of another text of the same type to reorder. When moving ordinary rules across root groups, the match mode and the response encodings used must be compatible; tooling TXT can be moved into Hex groups or empty groups. Moving the current tooling text within the same parent group does not change the response file. Directory changes take effect after **Save and apply**.

The client does not load the example groups by default. To test the following commands, manually import the [example rules](mock-examples.json) through **Rules file**:

| App write | Mock response |
| --- | --- |
| `GET_STATUS` | `{"online":true,"battery":86}` |
| `{"cmd":"info","role":"admin"}` | `{"device":"BLE2WiFi","mode":"admin"}` |
| `{"cmd":"info"}` | `{"device":"BLE2WiFi","mode":"guest"}` |
| Hex `AA 01` | Hex `AA 81 00` |

A group's match mode can be UTF-8 text, Hex bytes, or JSON fields. JSON matching requires all specified top-level fields to be equal; extra fields are allowed, and nested values are compared as a whole. The response format can be UTF-8 text or Hex bytes. Multi-frame responses can configure formats by position; frames beyond the configured range use the last format. UTF-8 responses are returned verbatim, including any JSON text inside them. Raw mode limits each payload to 1–512 bytes; project mode calculates payload limits separately per request/response protocol, with complete frames up to 65536 bytes and support for empty bodies. JSON backups save all project settings; exporting TXT exchanges only payloads and uses the current project protocol when re-imported.

### Tooling Text

You can load the [group TXT example](mock-examples.txt) directly. Each group starts with `Group`, `Match`, and `Response`, followed by one or more rules. Each rule has one `Req` and one or more `Ans`; `Name` is optional. `TEXT` values are double-quoted JSON strings supporting escapes such as `\r\n`. `HEX` takes hexadecimal bytes, and `JSON` requests take a JSON object. Whole-line comments can start with `#` or `;`.

```text
[COMMAND]
Group: "Binary commands"
Match: HEX
Response: HEX

Name: "Binary two-frame response"
Req: AA 10
Ans: AA 11
Ans: AA 12 00

Name: "Query version"
Req: AA 20
Ans: AA 21 01
```

JSON uses a `groups` array; each root group contains `name`, `matchType`, `responseTypes`, and `rules`. Subgroups go in the `children` array and do not configure match and response formats separately. Rules inside a group contain `name`, `request`, and `responses`, and may add `when`, `nextState`, `delayMs`, or `noResponse`. Each set allows up to 512 groups and 512 ordinary rules, with up to 16 responses per rule. Version 2 JSON also stores `project`, `protocol`, and `scenario`. Legacy flat TXT and JSON can still be imported.

Hex requests match the payload exactly by default, ignoring hex case and formatting whitespace. In the request payload or a TXT `Req:`, you can use `??` to ignore one specified byte, and a trailing `**` to accept zero or more trailing bytes. For example, `08 FC 00 03 22 F1 90 ?? ?? ?? ??` keeps the CAN address, service, and DID while wildcarding four padding bytes; `2E F1 90 **` matches variable-length data after a fixed prefix. A wildcard request must keep at least one fixed byte, and response `Ans:` values must be actual bytes. Multiple rules still return the first match in list order, so put specific rules before broader ones. This syntax is supported by both ordinary rules and the current tooling TXT; UTF-8 text rules remain exact-match.

VCI projects first reassemble BLE fragments and validate the complete frame, then match the payload. The `55 AA F0 F8` request header and `55 AA F8 F0` response header are configured by the protocol; the length is computed from the actual content, the sequence number varies with the request, and XOR varies with the content, so none of these should be copied into `Req:`. The command number, CAN address, service, DID, and payload length distinguish operations and must not all be ignored merely because they differ across recordings. Use wildcards only for fields confirmed to be invalid padding or allowed to vary in testing. License data, random numbers, and function ciphertext are correlated, and replies must be computed by Thinkcar's dynamic handler.

Tooling files containing `[BASIC SETTING]` are saved as complete text and support UTF-8, UTF-16 with BOM, and GB18030. Inside a group, use **Import tooling TXT** to select multiple files, or **Import tooling folder** to recursively read `.txt` files while preserving relative paths. Each item on the left corresponds to a file and is read-only by default; click **Edit** to make it editable, as with ordinary rules. Each root group can set one response text, which takes effect after clicking **Save and apply**. The **Active** marker indicates the single response text used by the currently listening project and is hidden after listening stops. Changes are saved in the local Mock configuration. Groups containing tooling text use JSON backups.

Unversioned legacy configurations only extract the single static Hex response. Version 2 payload projects preserve the order of the current file's `[COMMAND]` sections and duplicate requests; dynamic commands that cannot be parsed report an error and need corresponding business semantics added.

### DPU Reset and CAN Tooling Responses

The [DPU and CAN tooling example](project-dpu-can-example.json) contains `25 05` reset test rules and the 6 Req/Ans pairs from `CAN_Double.txt`. In **Mock management → Rules file**, import the JSON, enable Mock, and save, then start **Project protocol simulation** in the Workbench. After the client subscribes to `FFF1`, it writes complete frames to `FFF2`. In Mock's **Try match**, select Hex and enter `25 05` to view the complete request `55 AA F0 F8 00 03 00 25 05 2B` and the test response `55 AA F8 F0 00 04 00 65 05 00 6C`.

To configure the same interaction in a group that already contains `CAN_Double.txt`, open that root group's **Project and protocol settings** and select **VCI · message type in command body**. Add `25 05` → `65 05 00` as an ordinary Hex rule in the group and keep using the current tooling text. If the original tooling file has multiple `Ans` for the same `Req`, ordinary rules can specify the response for this test, taking precedence over tooling text. `65 05 00` is the test response. If the App sends adapter fields such as `27 01` or `62 07` before CAN data, configure the complete VCI payload from the actual traffic, including those fields.

### Thinkcar Diagnostic App

The [Thinkcar virtual adapter example](project-thinkcar-example.json) contains Tcar and WeiXin groups. After importing and enabling it, select a group in the Workbench and start listening in **Project protocol simulation**. Both groups provide `21 03` adapter identification, `21 05` version, `24 07` mode confirmation, `24 05` test random number, `25 05` reset, and CAN tooling responses.

The example's broadcast name and `21 03` response serial number are `989150000123` and `979860000123`, respectively. When using a real test adapter, change both the selected group's peripheral name and the serial number in the `21 03` response to the serial number of the adapter selected by the App. Example data is for integration debugging; vehicle- and adapter-specific commands follow the Req/Ans of the corresponding session. [iOS Pod integration](../ios/README.md#thinkcar-diagnostic-app-auto-integration)

Under **Project and protocol settings → Thinkcar adapter simulation** for a root group, select **Diag2 / Diag3 · Audi V29.00** to simulate the `21 18 02 02` License, `21 17` diagnostic file, `60 28` random number and function verification, and vehicle DLicense. Configuration uses `project.thinkcarMode` (`off`, `diag2`, `df51`) and `project.thinkcarLicenseScenario` (`pass`, `challenge`), both off by default. DF51 corresponds to the response layout after the native `CBluetooth` rewrites `21 17`. Direct pass scenarios are for local diagnostic debugging; the 04 scenario waits for the App to re-fetch a different License, and the App's network request process still runs.

The handler prioritizes these adapter commands, and the serial number uses the current peripheral name. Each GATT connection independently stores its random number and verification state; after a reset, the random number is exchanged again. Ordinary vehicle commands use the group rules and current tooling text. Function encryption is computed using the two-round AES and function parameters from the Audi V29.00 source; other vehicle models or versions require the corresponding parameters to be configured before integration.

After entering the menu, `27 01 60 27` is the `GetDBSCarType()` adapter-type query; the simulated reply payload is `67 01 00 0A`, reusing type `0A` from the recorded session. It differs from the lower-computer software type `07` of `27 01 60 21`; the sequence number and XOR of the complete frame are generated automatically from the current request.

Subsequent `27 01 60 01` communication-line settings, and settings combined with `60 02` baud rate and `60 03` timing parameters, are parsed from the complete record and answered with `67 01 FF 00`. Unknown or incomplete settings continue to be handled by the group rules.

`27 01 61 05 FF 01 …` is the CAN controller initialization wrapped by `OneToOne_SendDataToEcuGetAnswer()`. The handler parses the inner `55 AA` length, command, and XOR, supporting communication line, baud rate, filter ID, and listen-mode settings. Parameters may vary; a valid setting returns `67 01 00 01 05 55 AA 01 00 01`, where the inner `55 AA 01 00 01` is the success reply that the native `SetCanIOLine()` checks. The `08 …` CAN requests in ordinary tooling and this kind of controller command are different formats; merely adding a trailing wildcard will not generate the correct initialization reply.

## Request History

Each successful **Start listening** in the Workbench immediately creates a **Request history** record pinned at the top as “In progress.” Connection events, BLE requests and responses, Mock events, and notifications are appended in real time; after **Stop listening**, the same record shows “Ended.” The title shows the start time and the associated Mock name. The left side can search by text name, payload, Mock rule name, and session ID; in-progress records always stay pinned to the top.

Details directly show each message's time, direction, and content, and you can toggle the whole view between Hex and raw JSON. Use **Search in this record** to find operation names, session IDs, payloads, or JSON content. Results page and highlight automatically, and you can jump with **Previous**, **Next**, Shift+Enter, or Enter.

Request history is saved locally in `userData/ble-history.json`; after restarting, you can view the most recent 1,000 records. Single interactions saved by older versions can also be viewed. Raw frame previews keep at most 2,048 characters, while valid BLE payloads are saved separately in full. The clear button on the **Request history** page deletes ended history records. The Workbench's clear button only clears the live message stream.

## Manual Notifications and Disconnect

- To verify PC-initiated notifications, first subscribe to a simulated peripheral's notification characteristic, then select the GATT connection. In generic device mode, select **Notification characteristic** and enter raw notification bytes (Hex/UTF-8); in project mode, enter a response payload and the engine wraps and fragments it for notification (reusing request fields requires completing one valid request first); in Raw bytes / Echo mode, enter the notification bytes directly.
- After selecting a connection, use **Disconnect GATT connection** to emit the protocol's `disconnected` event. **Stop listening** closes all WS sessions.
- Click a message's operation name to view the JSON (super-long frames show only the first 2048 characters). Records stay in memory for the most recent 250 entries; the handshake Token is never recorded.

The Workbench selects the local interface by default. When a LAN interface is selected, Electron binds only to the selected address. Within the same BLE2WiFi run, stopping and restarting the listener on the same address and port reuses the Bearer Token. After quitting the app or changing the listen address or port, the next LAN listener generates a new Token.

The official macOS library provides the current listener's address and credentials to local Xcode Debug integration. When using the `thinkcar_ediag` **EasyDiag Mock** scheme, start listening first, then click **Run** in Xcode. See [Thinkcar diagnostic app auto-integration](../ios/README.md#thinkcar-diagnostic-app-auto-integration) for details.

`tcp.open` in the message stream means the server received a TCP connection; `socket.open` means a WebSocket session was established. `ws.rejected` records the HTTP status and reason for a rejected handshake, and `http.rejected` records invalid HTTP requests. These events are also saved in Request history.

## Interface Language

The renderer loads its English/Simplified Chinese catalog from `ui/i18n.js`. A fresh profile with no
stored preference starts in **English** (`<html lang="en">`); the **English / 简体中文** switch in
the masthead is always visible. Switching applies immediately to static labels, titles, ARIA
labels, placeholders and dynamically rendered rule/device/history content, updates the document
language/title, and persists to `localStorage` under `ble2wifi.ui.language`. Reloading the page or
restarting Electron restores the last choice. The native window title follows the renderer's
localized `document.title`.

The Electron main process (backend), IPC diagnostics, and native dialogs also default to **English**.
At startup and on every UI switch, the renderer calls the preload bridge `setLanguage`
(`window.bleBridge.setLanguage`) so the backend language follows the UI: later errors, warning
fields and native dialogs (such as the unsaved-changes prompt) use the selected language, and an
already displayed device-library warning is re-localized when the language changes. The choice is
persisted by the renderer under `ble2wifi.ui.language` and synced to the backend again on the next
boot. Mock content, device profiles, user input, built-in device/profile names, and protocol fields
are data and are not rewritten by either dictionary. CLI tools default to English and accept
`--lang zh-CN` or `BLE2WIFI_LANG=zh-CN` when Chinese output is needed.

Playwright coverage lives in `e2e/i18n.spec.mjs` (fresh English default, immediate switch,
persistence across reload, dynamic Mock/Device content, and backend error synchronization),
`e2e/native-language.spec.mjs` (a fresh native Electron profile boots in English, switches backend
diagnostics with the UI, and re-localizes an already displayed device-library warning), and the
native Electron restart test in `e2e/electron-native.spec.mjs`. Existing UI suites explicitly select
Chinese before booting so their original assertions continue to exercise the Chinese translation;
backend coverage for the IPC language boundary lives in `i18n.test.mjs`, and `test-locale.mjs`
defaults the legacy backend test suites to `zh-CN`.

## Self-Tests and Packaging

```sh
npm test
npm run test:ui
npm run package
```

`npm run package` places a runnable directory for the current platform in `out/`, not a signed installer. For Windows, macOS, and Linux, package, sign, and verify on the corresponding platform. After modifying shared `simulator/` source, run `npm ci` again in `electron/` to refresh the local dependency copy.

Verified for Electron on 2026-12-23: `npm test` passes **89 tests** (including `i18n.test.mjs` coverage for the English default and IPC language boundary) and `npm run test:ui` passes **50 Playwright tests** (25 project + 11 devices + 2 multi-device + 5 native Electron + 5 browser i18n + 2 native-language). `test:ui` uses Playwright and selects the installed Chrome by default on macOS; in other environments run `npx playwright install chromium` first. `e2e/electron-native.spec.mjs` and `e2e/native-language.spec.mjs` launch a real Electron window through Playwright `_electron` and verify preload/IPC source validation, isolated user-data-dir, file dialogs, English-first boot, and language switching (requires the Electron runtime and a working postinstall download; only tested on macOS). `npm run lint` runs ESLint; root `npm run check` checks both packages together. For the full cross-package verification matrix (simulator, tools, SDK integration, Android smoke, release checks) and current boundaries, see [Testing and Acceptance](../protocol/ACCEPTANCE.md).
