# Real Target App / Real-Device Acceptance Manual

> **English** | [简体中文](real-device-acceptance.zh-CN.md)

> Applies to: BLE2WiFi workspace as of 2026-12-23 (protocol v1 + DeviceProfile v3 + Round 3 + Path A).
> Companion materials:
> - Actual test record: [real-device-acceptance-results.md](real-device-acceptance-results.md) (projects, blockers, and evidence summary measured on this machine on 2026-12-23)
> - Preflight script: [scripts/real-device-preflight.mjs](../scripts/real-device-preflight.mjs)
> - Automated tests and capability boundaries: [protocol/ACCEPTANCE.md](../protocol/ACCEPTANCE.md)
> - Platform integration: [iOS SDK and integration Demo](../ios/README.md), [iOS Demo debugging](../ios/demo/README.md), [Android SDK and integration Demo](../android/README.md)
> - Protocol and device definitions: [WebSocket protocol v1](../protocol/README.md), [DeviceProfile v3](device-profile-v3.md), [JSON DeviceProfile tutorial](custom-protocol-guide.md)

## 1. Scope, Terminology, and Acceptance Principles

### 1.1 What This Manual Covers

This manual is for moving BLE2WiFi from “repository automated tests / simulator runs” to acceptance with a **real target app + physical devices**. It provides:

1. Entry requirements for the target app and physical devices (§2);
2. iOS real-device integration, build, LAN listening, Demo run, and log troubleshooting (§3);
3. Android real-device/emulator integration, Gradle Hook, `adb reverse`, Demo run, and log troubleshooting (§4);
4. The 37-case acceptance matrix (§5);
5. Evidence collection commands, pass criteria, record templates, and known boundaries (§6–§9).

**This manual does not claim any result in advance.** The actual execution status, blockers, and evidence summary for the current environment on 2026-12-23 are recorded only in [real-device-acceptance-results.md](real-device-acceptance-results.md).

### 1.2 Terminology and Evidence Hierarchy

| Term | Meaning | What it can prove / cannot prove |
| --- | --- | --- |
| Automated tests / simulator / desktop tests | `npm --prefix simulator test`, Electron Playwright, iOS Simulator, Android Emulator, `swift test` on macOS, etc. | Can prove protocol, runtime, Hook, bridge layer, and build logic; **cannot** prove physical devices, real radio, or the real target app |
| Real-device Demo / Smoke | This repository's `ios/demo` (Swift/ObjC) or `android/demo` (Smoke Activity) running on a **physical phone**, connected to the local debugging service | Can prove signing/installation/launch on a real device, WebSocket + Bearer Token (LAN), full bridge-layer round trips, and the log chain; **still not** a real target app, nor a real BLE peripheral |
| Real target app acceptance | The host app delivered to users (or a build with the same signing, integration method, and business code) executing the §5 cases on physical devices + the target Profile/Pack | Only when every applicable item at this level passes with evidence retained may you claim “real target app acceptance passed” |
| Mock peripheral | GATT peripherals simulated by `simulator/` according to DeviceProfile/Pack/Legacy projects | Not equivalent to a real band, real VCI, real ECU firmware, or a real radio link; protocol conformance of real hardware must be checked separately against real hardware |

### 1.3 Non-Negotiable Principles

- **Never pass off lower-level evidence as a higher level**: simulator/desktop/Android Emulator/Demo results must not be recorded as “real target app passed” or “real device passed”; every PASS must be traceable to the device, build, command/action, and logs/screenshots/request history.
- **Without a real target app, only Demo-level conclusions are allowed**: the repository currently contains only Demo/Smoke apps; if no external host app participates, the highest possible conclusion is “real-device Demo pre-validation (not a real target app)”.
- **Missing prerequisites mean BLOCKED**: if a device is offline, the app is not integrated, the Profile does not match, permissions cannot be confirmed, or no one is available to act on phone permission prompts, record BLOCKED or NOT RUN — do not guess or fill in.
- **Do not modify user device state**: do not change phone system settings, delete user apps, or disable system security mechanisms; install only the test build for this acceptance, and clean up the test apps you installed afterwards (see §8.3).
- **Credentials only on isolated debugging networks**: LAN mode is plaintext `ws://` + Bearer Token; the Token provides no encryption. Do not expose it to the public internet, guest Wi-Fi, or commit it to the repository/evidence bundle; Tokens in evidence must be redacted.
- **State Mock boundaries honestly**: this repository simulates BLE Central/GATT Client behavior and application-layer fragmentation; it does not simulate real radio/HCI, SMP pairing/link encryption, real ATT MTU exchange or GATT prepare/execute, system pairing prompts, or system bond broadcasts. See §9.

---

## 2. Target App and Real-Device Entry

Check each item before starting; if any item is not satisfied, record the corresponding scope as **BLOCKED** and do not claim that scope can pass acceptance.

### 2.1 Target App Entry Registration

Before executing cases, the acceptance record (using the §8 template) must first fill in the table below:

| Field | Requirement | Example / Notes |
| --- | --- | --- |
| Platform | iOS / Android (multiple allowed) | Record separately |
| Host app name and purpose | Real delivered/tested host, not a repository Demo | e.g., “some diagnostic app Debug build” |
| Bundle ID / applicationId | Consistent with signing/profile/Hook package scope | iOS e.g. `com.example.host`; Android e.g. `com.example.host` |
| Version / build number / Git commit | Exact tested build, reproducible | iOS `CFBundleShortVersionString` + `CFBundleVersion`; Android `versionName` + `versionCode` |
| Tested build path and SHA-256 | Actual `.app` or `.apk` file installed on the device | Prevents “tested a different package than submitted” |
| Integration method | iOS: Pod Debug + `BLE2WIFI` condition / ObjC compatibility header / Thinkcar sub-spec; Android: `dev.ble2wifi.hook` + runtime AAR + `ble2wifi.packages` | State which files and config were changed; for acceptance without source changes, see §3/§4 |
| Signing info (iOS) | Team ID, signing identity, Provisioning Profile name/expiry/whether it contains the target device UDID | `codesign -dvvv`, `security cms -D -i embedded.mobileprovision` |
| Build variant | Debug (bridge integrated) or Release (native Bluetooth) | Release does not link/initialize the bridge; do not use Release to accept the Mock link |
| Target Profile / Pack / Legacy project | File path, version/commit, `id`, `name`, service/characteristic counts, whether hooks/Pack are included | DeviceProfile v3 JSON, Pack `.mjs`, Legacy project JSON, or Echo mode |
| Target devices | Platform, model, OS version, UDID/serial, device holder | iOS uses `xcrun devicectl list devices`; Android uses `adb devices -l` |
| Network mode | LAN (Mac LAN IP + Bearer Token) or USB (`adb reverse`) | Record Mac IP, phone source IP (provable from server logs), and whether port 8765 is occupied |
| Operator and device holder | Name/role; permission prompts, unlocking, and trusting the developer must be confirmed by the person on site | The device holder's presence is a prerequisite for manual steps such as the “Local Network” permission |
| Applicable scope | Which cases in the §5 matrix apply / do not apply, and why | For example, legacy VCI/ELM327 regression applies only if the target app still carries diagnostic services |

> **When there is no external real target app**: you may only register the repository's `ios/demo`, `android/demo`, or Smoke Activity as “real-device Demo pre-validation”; do not fill in the “real target app” fields to pretend otherwise, and do not write the conclusion as “real target app acceptance passed”.

### 2.2 Real-Device Entry Checklist

**iOS physical device (`xcrun devicectl list devices` or `xctrace list devices`)**

- [ ] The device is a real iPhone/iPad (`reality: physical`), not a simulator; `connectionProperties.tunnelState = connected`, `pairingState = paired`.
- [ ] Developer Mode is enabled (`developerModeStatus: enabled`) and the device is unlocked (`xcrun devicectl device info lockState` can check `passcodeRequired`).
- [ ] Connected via USB and this computer is trusted; if “Trust This Computer” appears on first connection, the device holder taps Trust.
- [ ] If the first run of a development-signed app prompts “Untrusted Developer”, go to **Settings → General → VPN & Device Management** and trust the corresponding developer certificate (done by the holder on the device; acceptance scripts do not modify system settings).
- [ ] A valid Apple Development signing identity exists (`security find-identity -v -p codesigning` shows at least 1).
- [ ] An unexpired Provisioning Profile matches the target Bundle ID (or wildcard `TeamID.*`) and includes the target device UDID; or Xcode automatic signing is available (logged-in account, internet access).
- [ ] Phone and Mac are on the same Wi-Fi subnet (LAN mode), not on a guest network / AP client isolation; the Mac firewall allows inbound 8765 (turning off the firewall is not required; if a temporary change is needed, the device holder decides).

**Android physical device (`adb devices -l`)**

- [ ] `adb` installed (PATH or `ANDROID_HOME/platform-tools`); `adb devices -l` lists the target device with state `device` (`unauthorized` requires allowing USB debugging on the phone; `offline` requires replugging/restarting adb).
- [ ] Developer options and USB debugging enabled; some vendor ROMs also require allowing “USB installation/debugging (security settings)”.
- [ ] Device unlocked; the USB cable supports data transfer (not charge-only).
- [ ] USB mode uses `adb reverse tcp:8765 tcp:8765`; LAN mode requires phone and Mac on the same subnet, using the Mac LAN IP and Bearer Token, with the Debug manifest allowing cleartext (see §4).
- [ ] Android SDK 35, JDK 17 (`JAVA_HOME`), Gradle Wrapper 8.13 available.

**Common environment**

- [ ] Repository dependencies installed: `simulator/node_modules`, `electron/node_modules`; `ios/demo/Pods` and the workspace exist (or run `pod install`).
- [ ] Port 8765 (or the actual debugging port) is free, or known to be listened on by this debugging service; record `lsof -nP -iTCP:8765 -sTCP:LISTEN`.
- [ ] Current Git commit and working tree state recorded; during acceptance, avoid other builds/other agents concurrently modifying the tested source, Pods, or artifacts.
- [ ] Confirmed the debugging network is an isolated debugging network; the Token is not written into public docs, log screenshots, or commits.

### 2.3 Run Preflight First (Read-Only)

Run in the repository root (Node >= 22.12, no extra dependencies):

```sh
node scripts/real-device-preflight.mjs                              # human-readable diagnostics; always exits 0
node scripts/real-device-preflight.mjs --json                       # machine-readable JSON; outputs only one JSON document
node scripts/real-device-preflight.mjs --strict                     # exit 1 when blockers exist
node scripts/real-device-preflight.mjs --target ios --strict         # evaluate only the iOS gate (other platforms do not participate)
node scripts/real-device-preflight.mjs --target android --strict
node scripts/real-device-preflight.mjs --target-app --bundle-id com.example.host --target ios --strict

# Chinese report: English is the default; add --lang zh-CN or set BLE2WIFI_LANG=zh-CN
node scripts/real-device-preflight.mjs --lang zh-CN
```

> **Output language**: the preflight report (plain text and human-readable JSON text fields) is English by default; pass `--lang zh-CN` or set `BLE2WIFI_LANG=zh-CN` for Simplified Chinese. Statuses, check ids, paths, and counts stay unchanged. Earlier 2026-12-23 measured runs predate this default and are summarized in English in the [measurement record](real-device-acceptance-results.md); the Chinese CLI messages are historical, not a new measurement.

**Parameters and exit codes**

| Parameter | Purpose |
| --- | --- |
| `--json` | Outputs only JSON (schemaVersion = 1), containing `summary/tools/android/ios/port/artifacts/checks/nextSteps` |
| `--strict` | Exit code 1 when any `fail` blocker exists; otherwise 0. Default diagnostic mode always exits 0 |
| `--target all\|ios\|android` | Select the acceptance platform (default `all`); checks for unselected platforms do not count toward blocking |
| `--port <n>` | Debugging port to probe (default 8765) |
| `--bundle-id <id>` | Bundle ID matched against iOS profiles (default `dev.ble2wifi.iosdemo`, i.e. the Swift Demo) |
| `--target-app` | Declares the subject is an external real target app, which requires a non-Demo `--bundle-id`; without this declaration, preflight emits a `target-app` warning reminding that a Demo must not be treated as the target app |
| `--lang <en\|zh-CN>` | Output language, default `en` (also `BLE2WIFI_LANG`); localizes report text and human-readable JSON messages |
| `-h, --help` | Help |

- Exit code `2` indicates invalid arguments; missing tools, no connected device, etc. do not crash the script — they are recorded as `available: false`, `fail/skip`, and it continues.
- **`--strict` `fail` items**: Node version below 22.12 / npm missing; port occupied; when `target` includes android: adb unavailable, no online Android physical device, Android SDK missing, java missing; when `target` includes ios: non-macOS host, xcodebuild/xcrun missing, 0 valid signing identities, no connected iOS real device; acceptance support files missing.
- **`warn` only (does not block strict)**: `--target-app` not declared; profile does not match / does not contain the connected device; CocoaPods missing; no available simulator; missing Demo simulator `.app`, Android Debug APK, or `node_modules`.
- Preflight only answers “does the environment have the conditions to execute”; it is **not acceptance pass**. It does not install apps, does not execute cases, and cannot automatically detect whether an external target app is integrated. For the current measured preflight output, see [real-device-acceptance-results.md](real-device-acceptance-results.md#3-preflight-measurement-summary).
- Note: team wildcard profiles (e.g., `TeamID.*`) can match any `--bundle-id`, so an `ok` for `ios-profiles` only means “signing material can be used for this Bundle ID (if the app exists)” — **it does not prove the target app exists, is installed, or is integrated**; a `target-app` `ok` also only means it was declared.

---

## 3. iOS Real-Device Integration and Demo Steps

### 3.1 Host App Integration Points (Real-Device Compatibility)

**CocoaPods / Pod and ObjC compatibility**

1. The host uses `use_frameworks!` (as `ios/demo/Podfile` does); add the following to the app target in the host `Podfile`:

   ```ruby
   pod 'BLE2WiFi', :path => '../ble2wifi/ios/sdk', :configurations => ['Debug']
   ```

   Fill in the path relative to the host `Podfile`'s location; in `ios/demo`, run `pod install` and use the generated `BLE2WiFiDemo.xcworkspace`. The repository already contains `ios/demo/Pods` and `Podfile.lock`; reinstall after initial setup or dependency changes.

2. **Swift host**: add `BLE2WIFI` to Debug `SWIFT_ACTIVE_COMPILATION_CONDITIONS` and conditionally import the BLE types in files that use them:

   ```swift
   #if BLE2WIFI
   import BLE2WiFi
   #else
   import CoreBluetooth
   #endif
   ```

   Call the following before creating `CBCentralManager` (the Demo uses this signature; `allowInsecure: true` is only for local debugging `ws://`):

   ```swift
   try BLE2WiFiConfiguration.configure(endpoint: url, bearerToken: bearer, allowInsecure: true)
   ```

   You can also call `BLE2WiFiConfiguration.configure(url: URL, ...)` first; `BLE2WiFiConfiguration` also provides the `endpoint` string entry point.

3. **Objective-C host**: the `BLE2WiFi` Pod exposes the ObjC compatibility classes from `BLE2WiFi-Swift.h` (`BLE2WiFiCentralManager`, etc.) and `BLE2WiFiBridge`. In Debug, the host adds `BLE2WIFI=1` to `GCC_PREPROCESSOR_DEFINITIONS`, imports a compatibility header like [BLEMode.h](../ios/demo/BLE2WiFiObjCDemo/BLEMode.h) (`@import CoreBluetooth;` + `#import <BLE2WiFi/BLE2WiFi-Swift.h>` and type macro mappings) in the source files that need the switched implementation, then calls:

   ```objc
   NSError *error = nil;
   [BLE2WiFiBridge configureWithEndpoint:endpoint bearerToken:bearer allowInsecure:YES error:&error];
   ```

   Only BLE calls in source files that import the compatibility header are replaced; Objective-C files that do not import the compatibility header and precompiled/closed-source SDKs are not switched automatically.

4. **Thinkcar host**: use `pod 'BLE2WiFi/Thinkcar', ...`; before creating `NTBluetoothManager`, call `BLE2WiFiInstallThinkcarMock(NSURL, token, allowInsecure)`, or use `ios/sdk/scripts/prepare-xcode-listener.sh` + `BLE2WIFI_MODE=mock` / `BLE2WIFI_AUTO_CONFIG=1` / `BLE2WIFI_ALLOW_INSECURE=1` to automatically read the desktop listener credentials. This path only takes effect for an explicitly integrated Thinkcar diagnostic host; the repository Demo does not cover real Thinkcar business logic; see [ios/README.md](../ios/README.md#thinkcar-diagnostic-app-auto-integration) for details.

**Host Info.plist and system permissions**

- **Must** add the local network usage description (CocoaPods cannot add it for the host; the Demo's [Info.plist](../ios/demo/Info.plist) already includes it):

  ```xml
  <key>NSLocalNetworkUsageDescription</key>
  <string>Connect to the BLE2WiFi desktop simulator on the local network.</string>
  ```

  On iOS 14+, the first LAN access prompts for “Local Network” permission; if it is mistakenly denied, re-enable it under **Settings → Privacy & Security → Local Network**. If the description is missing, no prompt appears and connections are silently refused (appearing as “never connects”). **Measured note**: on 2026-12-23, after first installing the Demo on an iPhone 16 (iOS 27.2.1), the LAN connection completed directly without any blocking prompt observed; this cannot be generalized to infer that other devices/OS versions do not need the permission — acceptance must still be prepared for the device holder to handle the permission prompt.
- If the host itself also uses native CoreBluetooth (e.g., Release or non-integrated modules), keep `NSBluetoothAlwaysUsageDescription`; the Demo's Info.plist already has it.
- **ATS note**: `ws://` WebSocket requests are not subject to ATS; existing verification (including the iOS 26.3 simulator) shows that direct connections to LAN IPs work. The Demo's Info.plist still keeps a local-network exception in `NSAppTransportSecurity` as a safeguard; only if the host's own other cleartext HTTP requests report `-1022` does it need additional ATS exceptions. Do not treat ATS as a blocker for BLE2WiFi `ws://`, but do not remove the host's existing ATS security settings either.
- Release builds do **not** link/initialize the bridge and use system CoreBluetooth; only Debug builds connect to the Mock link. Acceptance must confirm the tested build is Debug (or the host's own mock switch is on).

**Real-device signing and project settings**

- The repository's `ios/demo` project does not hard-code `DEVELOPMENT_TEAM`. Real-device builds must specify a signing team explicitly, or the device holder selects a team in Xcode.
- Automatic signing (measured feasible on 2026-12-23):

  ```sh
  xcodebuild -workspace ios/demo/BLE2WiFiDemo.xcworkspace -scheme BLE2WiFiDemo \
    -configuration Debug -destination 'platform=iOS,id=<device UDID>' \
    -derivedDataPath /tmp/ble2wifi-dd \
    DEVELOPMENT_TEAM=<TeamID> CODE_SIGN_STYLE=Automatic -allowProvisioningUpdates build
  ```

- Manual signing requires a **manually managed** profile that includes the target device UDID; assigning an Xcode-managed `iOS Team Provisioning Profile` to `CODE_SIGN_STYLE=Manual` fails (see §3.4 for the original measured error).
- The host app signs the same way: prefer automatic signing, or select a Team + a Profile containing the real-device UDID in Xcode. Before acceptance, confirm with `security find-identity -v -p codesigning` and preflight.

### 3.2 Start the Debugging Service (LAN)

Real devices cannot use the Mac's `127.0.0.1`. Start a listener in any of the following ways:

| Method | Start | Notes |
| --- | --- | --- |
| Electron workbench (recommended for manual debugging) | `cd electron && npm ci && npm start`; import/enable a project or select a universal device; choose the **Mac's LAN interface** in the workbench and start listening | The UI shows `ws://<Mac LAN IP>:8765/ble` and the Bearer Token for this listener; within the same run, re-listening on the same address/port reuses the Token; exiting or switching address/port generates a new Token |
| JSON DeviceProfile headless service | `node simulator/serve-profile.mjs --profile <file.json> --host 0.0.0.0 --port 8765 --token <token>` | Suitable for a universal-device JSON Profile; for non-loopback addresses, omitting `--token` auto-generates and prints one; repeat `--profile` to start multiple devices |
| Custom Node startup (used for the actual real-device measurements this time) | `startSimulator({ host: '0.0.0.0', port: 8765, bearerToken, project: {...} })` | Suitable for temporarily exposing Legacy VCI/ELM327/ECU projects to the LAN; keep temporary scripts and Tokens in `/tmp` or the evidence directory and do not commit them; project configuration can be assembled with `compileProject` + `compileMock` (see [simulator/verify-ios.mjs](../simulator/verify-ios.mjs)) |

Notes:

- `simulator/fixtures/serve-generic-sdk.mjs` binds only to `127.0.0.1` by default and does not accept a Bearer Token, so it **cannot be used directly for real-device LAN**; for real devices use Electron universal-device mode or `serve-profile.mjs`/a custom startup.
- View the Mac's LAN IP: `ipconfig getifaddr en0` (Wi-Fi; wired may be `en1`/`en5`; trust Electron's display or `ifconfig`). In this measured run, the Mac IP was `<MAC_LAN_IP>` and the phone source IP was `<PHONE_LAN_IP>` (represented as placeholders in public docs) (same `/23` subnet).
- The Mac firewall must allow inbound TCP 8765 (in this measured run the firewall was off; no firewall settings were modified). Guest Wi-Fi, AP client isolation, VPN/proxy, and different VLANs will all prevent the phone from reaching the Mac.
- Remember: `ws://` + Token is only for isolated debugging networks; do not write the Token into public docs/screenshots.

### 3.3 Running the Demo

**Option A: Xcode manual debugging (demo/manual cases)**

1. `cd ios/demo && pod install && open BLE2WiFiDemo.xcworkspace`.
2. Choose a scheme (Swift: `BLE2WiFiDemo`, Bundle ID `dev.ble2wifi.iosdemo`; ObjC: `BLE2WiFiObjCDemo`, Bundle ID `dev.ble2wifi.iosobjcdemo`) and a connected physical iPhone, confirm the signing team, build Debug, and Run.
3. On the app's **Devices** page, enter the `ws://<Mac IP>:8765/ble` and Bearer Token shown by Electron → **Search Bluetooth** → select `BLE2WiFi ...` to connect; on the **Send/Receive** page, **Discover services and characteristics** → select a characteristic to read/subscribe/write; view records such as `tcblesend:` / `tcble rcomm:` on the **Log** tab. The Demo UI is English by default; the navigation-bar **Language** button offers **English / 简体中文 / Follow System**, applies the choice in place, and persists it in `BLE2WiFi.demo.language` (see [ios/demo/README.md](../ios/demo/README.md)). The app can also pre-fill via the environment variables `BLE2WIFI_DEMO_URL`, `BLE2WIFI_DEMO_TOKEN`, `BLE2WIFI_DEMO_PAYLOAD`, `BLE2WIFI_DEMO_EXPECTED` (injected on a real device via Xcode Scheme → Run → Arguments → Environment Variables, or the `DEVICECTL_CHILD_` approach in §3.3 Option B).
4. On first run you may encounter: a local network permission prompt (tap Allow), trusting the developer certificate, and device unlock; all of these must be confirmed by the device holder on the phone and cannot be forged by the command line.
5. Manual debugging cases and expectations are in §5; for VCI/ELM327 scenarios, first import the corresponding example project in Electron and start it, or use the automated smoke in §3.3 Option B.

**Option B: command-line automated smoke (reproducible on real devices; the approach used for this measured run)**

Demo auto-mode launch arguments:

| Argument | Scenario | Server project | Expected PASS log |
| --- | --- | --- | --- |
| `--vci-smoke` (or `--smoke`) | One round trip with self-filled VCI request/expected Hex (supported by both Swift/ObjC) | `electron/project-vci-example.json` (or the target VCI project) | `BLE2WiFiDemo: PASS: VCI notification matched` / `BLE2WiFiObjCDemo: PASS: VCI notification matched` |
| `--elm327-smoke` | Built-in ELM327 text diagnostic scenario (2 GATT sessions, 20 exchanges) | `electron/project-elm327-example.json` | `BLE2WiFiDemo: PASS: ELM327 diagnostics (20 exchanges, 2 sessions)` |
| `--vci-ecu-smoke` | Built-in VCI ECU diagnostic scenario (2 GATT sessions, 14 exchanges, sequence wrap/retry/fault-code retention) | `electron/project-ecu-vci-example.json` | `BLE2WiFiDemo: PASS: VCI ECU diagnostics (14 exchanges, 2 sessions)` |

`--vci-smoke` takes its request/expected values from lines 1/2 (Hex) of [ios/demo/vci-smoke.txt](../ios/demo/vci-smoke.txt); `--elm327-smoke` / `--vci-ecu-smoke` read scenarios from the app-bundled [mobile-diagnostics.json](../protocol/fixtures/mobile-diagnostics.json). Both Swift and ObjC Demos support `--vci-smoke`; the built-in ELM327/VCI ECU scenarios are implemented only in Swift Demo's `DemoApp.swift`.

Build the real-device `.app` (Swift as an example; see §3.1 for signing):

```sh
cd ios/demo
xcodebuild -workspace BLE2WiFiDemo.xcworkspace -scheme BLE2WiFiDemo \
  -configuration Debug -destination 'platform=iOS,id=<device UDID>' \
  -derivedDataPath /tmp/ble2wifi-dd \
  DEVELOPMENT_TEAM=<TeamID> CODE_SIGN_STYLE=Automatic -allowProvisioningUpdates build
APP=/tmp/ble2wifi-dd/Build/Products/Debug-iphoneos/BLE2WiFiDemo.app
codesign -dvvv "$APP" 2>&1 | grep -E 'Identifier|TeamIdentifier|Authority'
xcrun devicectl device install app --device <CoreDevice ID or UDID> "$APP"
```

Launch automated smoke: inject environment variables into the app with the `DEVICECTL_CHILD_` prefix (`devicectl process launch --help` states that `DEVICECTL_CHILD_`-prefixed variables in the caller environment become app environment variables; alternatively use `--environment-variables '<JSON>'` to override all at once):

```sh
# Terminal A: start the LAN debugging service with a Bearer Token on the Mac first (choose the project per scenario)
# Terminal B: after building and installing the Demo, run from the repository root
TOKEN='<current listener Bearer Token>'
MAC_IP='<Mac LAN IP>'
LOG=evidence/ios-vci-smoke.log

DEVICECTL_CHILD_BLE2WIFI_DEMO_URL="ws://$MAC_IP:8765/ble" \
DEVICECTL_CHILD_BLE2WIFI_DEMO_TOKEN="$TOKEN" \
DEVICECTL_CHILD_BLE2WIFI_DEMO_PAYLOAD="$(sed -n '1p' ios/demo/vci-smoke.txt)" \
DEVICECTL_CHILD_BLE2WIFI_DEMO_EXPECTED="$(sed -n '2p' ios/demo/vci-smoke.txt)" \
xcrun devicectl device process launch --console --terminate-existing \
  --device <CoreDevice ID or UDID> dev.ble2wifi.iosdemo --vci-smoke > "$LOG" 2>&1 &
LAUNCH_PID=$!
# Wait at most 40 seconds; stop waiting as soon as PASS/FAIL appears
for i in $(seq 1 80); do grep -qE 'BLE2WiFiDemo: (PASS|FAIL):' "$LOG" && break; sleep 0.5; done
grep -E 'BLE2WiFiDemo: (PASS|FAIL):' "$LOG"
# The Demo does not exit after PASS; terminate the test process using the PID in the log (not an acceptance failure)
APP_PID=$(sed -nE 's/.*BLE2WiFiDemo\[([0-9]+):.*/\1/p' "$LOG" | head -1)
[ -n "$APP_PID" ] && xcrun devicectl device process terminate --device <CoreDevice ID or UDID> --pid "$APP_PID"
wait $LAUNCH_PID
```

- The ObjC Demo changes the bundle to `dev.ble2wifi.iosobjcdemo` and the log prefix to `BLE2WiFiObjCDemo:`; `--elm327-smoke` / `--vci-ecu-smoke` only need `URL` and `TOKEN` set (no payload/expected) and pair with the ELM327 / VCI ECU project's LAN service respectively.
- **Exit-code meaning**: `devicectl process launch --console` waits for the app to exit; when the test process is terminated with SIGTERM (signal 15), the console may return non-zero (measured as 1), and under a `timeout` wrapper it returns 124. **The pass criterion is the `PASS:` / `FAIL:` line in the log and the server request record, not the wrapper's exit code**; however, the record must honestly state “the test script terminated the process (signal 15), not an app crash”.
- If the app prints `FAIL:` or no PASS appears before the timeout, keep the full log and record the failure details; do not keep only the excerpt before PASS.
- On simulators (not real devices), use the `SIMCTL_CHILD_` prefix with `xcrun simctl launch --terminate-running-process booted <bundle> --vci-smoke`; for logs use `xcrun simctl spawn booted log show --last 1m --style compact --predicate 'eventMessage CONTAINS "BLE2WiFiDemo:"'`. Simulator evidence must be labeled “non-real-device”; the repository has `npm --prefix simulator run test:ios` (Swift SDK 13 items, macOS) and `npm --prefix simulator run test:ios:simulator -- <UDID>` (iOS Simulator Demo scenarios) as supplements.

### 3.4 Log Collection and Common iOS Failures

**Collection**

- `--console` logs include both `NSLog` `BLE2WiFiDemo:` lines and SDK diagnostic lines (`[BLE2WiFi][WS ...]`, `[BLE2WiFi][CENTRAL ...]`); measured examples:
  - `[BLE2WiFi][WS ...] opening ws://... auth=present pid=... bundle=dev.ble2wifi.iosdemo`
  - `[BLE2WiFi][WS ...] transport local=<phone IP>:<port> remote=<Mac IP>:8765 protocol=http/1.1 ... HTTP=101`
  - `BLE2WiFiDemo: Subscribed` / `Write FFF2 · 69 B / 4 fragments` / `Notification matched FFF1 · 78 B` / `PASS: VCI notification matched`
- Real-device installation: `xcrun devicectl device install app --device <id> <path.app> > evidence/ios-install.log 2>&1`; confirm `App installed` and `bundleID`.
- Signing: `codesign -dvvv <app> 2>&1 | grep -E 'Identifier|TeamIdentifier|Authority'`; `security cms -D -i <app>/embedded.mobileprovision | plutil -extract Name raw -o - -` (you can also check `TeamIdentifier.0`, `ExpirationDate`, `Entitlements.application-identifier`).
- Device environment: `xcrun devicectl device info details --device <id>` (model, OS, Developer Mode, connection method); `xcrun devicectl device info lockState --device <id>` (locked or not).
- Server evidence: Electron request history (in-progress/finished records) or the headless service's `onActivity` logs; confirm that the source IP is the phone (not the Mac's own probe).

**Common failures and handling**

| Symptom / Error | Common cause | Handling |
| --- | --- | --- |
| `Signing for "BLE2WiFiDemo" requires a development team` | Team not set in the project | Pass `DEVELOPMENT_TEAM=<TeamID>`, or select a Team in Xcode |
| `Provisioning profile "..." is Xcode managed, but signing settings require a manually managed profile` | Assigning an Xcode-managed wildcard Profile to `CODE_SIGN_STYLE=Manual` | Switch to `CODE_SIGN_STYLE=Automatic -allowProvisioningUpdates` (the measured solution) or use a manually created profile |
| `No profiles for '...' were found` / installation fails saying the device is not in the Profile | The Profile does not include this real device's UDID, or the Bundle ID does not match | Add the device to the developer account/profile and regenerate; or refresh automatic signing; check `--bundle-id` |
| `App terminated due to signal 15` / wrapper exit 124 | The test script actively terminated the app after seeing PASS, or `timeout` expired | Check the preceding `PASS:` line; treat as failure only if the log has no PASS; record how it was terminated |
| App exits immediately on launch / prompts “Untrusted Developer” | Developer certificate not trusted, Developer Mode/signing issue | Device holder trusts it under Settings → General → VPN & Device Management; confirm Developer Mode is enabled; reinstall the signed package |
| `-1009` / never connects / URLSession waits | No local network permission, different subnet, guest network/AP isolation, firewall blocking, wrong computer IP | Check `NSLocalNetworkUsageDescription` in Info.plist; enable Settings → Privacy & Security → Local Network; verify the LAN address shown by Electron / the phone's Wi-Fi IP; ensure the firewall allows 8765 |
| HTTP `401` | Token is empty/expired/copied incorrectly | Use the Token shown by the current listener; the Token changes after switching address/port or restarting the desktop app |
| HTTP `404` | Path is not `/ble` | Use `ws://<Mac IP>:8765/ble` (the Demo appends `/ble` automatically, but the host must confirm) |
| HTTP `403` | Request carries a browser `Origin` | BLE2WiFi is not a browser client; check whether the host/proxy injects an Origin |
| `Central not ready (...)` or immediate failure | `configure` not called first, invalid URL/Token, Release/non-linked bridge | Use a Debug build; call configure first; check `auth=present` and `ready ... HTTP=101` in the logs |
| `FAIL: Test timed out` | Phone not connected to the service, permission not allowed, service not started/wrong port | Check whether the server's `tcp.open` has the phone source IP; check `-1009`/401/404; check the listening port |
| Simulator passes but the real device fails | Simulators do not enforce iOS Local Network permission; the simulator uses `127.0.0.1`; real devices need LAN + Token | For real devices, use the LAN address + Token per §3.2; do not use the `SIMCTL_CHILD_` flow as a substitute for real-device testing |

---

## 4. Android Real Devices and Emulators

### 4.1 Build Environment and Artifacts

- Requires JDK 17 (README requirement; the local default `java` may be 22 — use `/usr/libexec/java_home -v 17` to locate JDK 17 and set `JAVA_HOME`), Android SDK 35 (`ANDROID_HOME`/`ANDROID_SDK_ROOT` or the default `~/Library/Android/sdk`), `adb`, and Gradle Wrapper 8.13.
- To build the Debug Demo, first publish the local Maven artifacts and then build the APK:

  ```sh
  cd android
  ./gradlew -p sdk publish
  ./gradlew -p demo assembleDebug
  ls -l demo/build/outputs/apk/debug/ble2wifi-android-demo-debug.apk
  ```

- Preflight probes SDK/platforms/build-tools, JDK 17, `adb`, and the APK artifact; a missing APK is only a warning and can be rebuilt on site.

### 4.2 Host App Integration (Gradle Hook)

1. Add the SDK local/published Maven repository to `pluginManagement.repositories` and `dependencyResolutionManagement.repositories` in the host `settings.gradle` (see [android/demo/settings.gradle](../android/demo/settings.gradle)).
2. Apply the plugin in the app module and integrate the Debug runtime:

   ```groovy
   plugins {
       id 'dev.ble2wifi.hook' version '0.1.1'
   }
   dependencies {
       debugImplementation 'dev.ble2wifi:runtime:0.1.1'
   }
   ```

3. Use `ble2wifi.packages=com.example.app.ble` in `gradle.properties` to specify the package scope (comma-separated for multiple packages); the scope must cover callers and callback classes that use BLE types, otherwise they will not be rewritten by the Hook.
4. Call `BridgeBle.configure(url, null, allowInsecure)` on the main thread in Debug startup code before scanning (pass `allowInsecure=true` for plaintext LAN; Token per the actual listener).
5. The Debug manifest allows cleartext (Debug only; Release stays disallowed):

   ```xml
   <application android:usesCleartextTraffic="true" ... />
   ```

   A safer option is to use a network security config only for the Debug variant.
6. Starting with Android 17 (API 37), apps with targetSdk ≥ 37 are disallowed from LAN access by default; the Runtime AAR already declares `ACCESS_LOCAL_NETWORK`, but the host still needs to request the runtime permission before connecting to LAN `ws://` (required only on API 37+):

   ```java
   if (Build.VERSION.SDK_INT >= 37 &&
       checkSelfPermission("android.permission.ACCESS_LOCAL_NETWORK") != PackageManager.PERMISSION_GRANTED) {
       requestPermissions(new String[] { "android.permission.ACCESS_LOCAL_NETWORK" }, REQUEST_LOCAL_NETWORK);
   }
   ```

7. **Hook boundaries**: only `BluetoothAdapter.getDefaultAdapter()` and `getSystemService(BluetoothManager.class)` are handled; string-form `getSystemService`, reflection, and calls in precompiled dependencies are not. Only Debug is integrated; Release neither initializes the bridge nor rewrites bytecode. After a WS disconnect, call `configure` again before scanning/connecting. See [android/README.md](../android/README.md#host-app-integration) for details.

> Before target app acceptance, confirm the Hook actually takes effect: real-device smoke passes, or inspect the Debug APK bytecode/runtime logs. JVM unit tests alone cannot prove the Hook takes effect on a real device.

### 4.3 USB Real-Device Run (`adb reverse`)

```sh
adb devices -l                          # confirm the target device shows state=device
adb reverse tcp:8765 tcp:8765           # when the debugging service listens on 127.0.0.1:8765
adb install -r android/demo/build/outputs/apk/debug/ble2wifi-android-demo-debug.apk
adb shell am start -n dev.ble2wifi.demo/.IntegrationActivity
```

- On the **Run BLE test** page: leaving Expected response empty = echo as-is (shows `PASS: BLE echo matched` on success); after enabling a Mock example in Electron you can enter `GET_STATUS` with expected `{"online":true,"battery":86}` (shows `PASS: BLE response matched` on success).
- Start the Electron workbench and select **Raw bytes / Echo** or an enabled Mock project; the phone only accesses `ws://127.0.0.1:8765/ble`, forwarded to the computer via `adb reverse`.
- **LAN mode** (without `adb reverse`): ensure the Debug manifest allows cleartext, and specify the LAN address and Token in the Demo UI or via `--es url ws://<Mac IP>:8765/ble --es token <Token>`; the phone and Mac must be on the same subnet, and vendor power-saving policies must not kill the foreground app during testing.
- Automated smoke `am start` arguments: `--ez smoke true` triggers automatic execution; `--es url <address>` (address), `--es token <Token>`, `--es payload <write value>` (write value), `--es expected <expected value>` (expected value).

### 4.4 Demo / Smoke Commands (USB Real Device; Emulators Use the Same Commands but Are Labeled Non-Real-Device)

**1) Legacy Echo regression (`IntegrationActivity`)**

```sh
node simulator/server.mjs &            # or Electron Raw bytes / Echo; default 8765
adb reverse tcp:8765 tcp:8765
adb shell am force-stop dev.ble2wifi.demo
adb shell am start -n dev.ble2wifi.demo/.IntegrationActivity --ez smoke true
adb logcat -d -s BLE2WiFiDemo:I
# Expected: PASS: BLE echo matched
```

**2) Generic SDK capability smoke (`GenericSmokeActivity`, 41 checks)**

```sh
node simulator/fixtures/serve-generic-sdk.mjs   # 127.0.0.1:8765; restart before each run to restore the one-shot 2A19 read fault and initial state
adb reverse tcp:8765 tcp:8765
adb shell am force-stop dev.ble2wifi.demo
adb shell am start -n dev.ble2wifi.demo/.GenericSmokeActivity --ez smoke true --es url ws://127.0.0.1:8765/ble
adb logcat -d -s BLE2WiFiDemo:I
# Expected: PASS: Android generic SDK smoke (41 checks)
```

Covers: advertising extensions, 3 services/5 characteristics, descriptors 2901/2903 and CCCD, automatic pairing and bond broadcasts, auto indication.ack, 2A19 one-time 0x02 read fault→retry, `requestMtu(517)` and 700 B fragmentation as 514+186, `requestMtu(100)` followed by 97×7+21 fragmentation, two consecutive fragmented writes serialized FIFO, the new API surface, and disconnect. If an old fixture is reused, the first 2A19 read may already succeed and descriptor values may have been altered by previous writes; to reproduce the fixed 41 checks, restart the fixture.

**3) GATT status-code smoke (`GattStatusSmokeActivity`, 9 checks; standalone scripted fixture on 8766)**

```sh
node android/demo/p0-gatt-status-fixture.mjs   # default 127.0.0.1:8766
adb reverse tcp:8766 tcp:8766
adb shell am force-stop dev.ble2wifi.demo
adb shell am start -n dev.ble2wifi.demo/.GattStatusSmokeActivity --ez smoke true --es url ws://127.0.0.1:8766/ble
adb logcat -d -s BLE2WiFiDemo:I
# Expected: PASS: Android GATT status smoke (9 checks)
```

**4) Real-device manual Demo debugging**

The `IntegrationActivity` main screen accepts address/Token/Payload/Expected; `GenericSmokeActivity` and `GattStatusSmokeActivity` are mainly for automated smoke (`--ez smoke true`); you can also pass arguments via `adb shell am start` or trigger directly from the UI. For daily manual debugging, prefer `IntegrationActivity` + Electron Echo/Mock rules, or install the target app's Debug build on the real device (§4.2).

### 4.5 Emulator vs Real-Device Differences

- Emulators and real devices use the same Debug APK and Hook, but emulators cannot verify real-device model/ROM permissions, Bluetooth stack differences, or vendor power-saving/background limits; **emulator results must be labeled “non-real-device”**.
- In the repository's history, the Android API 35 emulator (`emulator-5554`) completed 41 checks + 9 checks + legacy Echo (see [protocol/ACCEPTANCE.md](../protocol/ACCEPTANCE.md)); this can only serve as non-real-device regression evidence.
- Example AVD creation (if a device is missing): `avdmanager create avd -n <name> -k 'system-images;android-35;default;arm64-v8a'`; after boot, `adb devices -l` should show `emulator-5554 device`. Use `adb reverse` for emulators; do not count them toward real-device acceptance.
- The current local preflight shows the Android SDK is complete but `adb devices -l` is empty: no Android real device or emulator is online; see the measurement record for details.

### 4.6 Common Android Failures

| Symptom | Cause / Handling |
| --- | --- |
| `adb devices -l` is empty or shows `unauthorized` | Try another data cable/USB port; allow USB debugging on the phone; `adb kill-server && adb start-server`; when `unauthorized`, tap “Allow” on the phone |
| `error: device offline` / `device not found` | Replug, re-authorize, or restart adb; for wireless debugging confirm IP/port |
| Demo cannot connect to `127.0.0.1` | Forgot `adb reverse tcp:8765 tcp:8765`; or changed the service port without syncing the forward and Demo URL |
| LAN connection blocked by the system | Debug manifest does not allow cleartext; API 37+ did not request `ACCESS_LOCAL_NETWORK`; wrong Token/address |
| Smoke FAIL and the first-read fault does not match | Reusing an old `generic-sdk-profile` fixture process has consumed the 2A19 one-time fault or altered descriptor state; restart the fixture and retry |
| `GattStatusSmokeActivity` produces no result | The fixture on port 8766 is not running / 8766 is not reversed; URL is not `ws://127.0.0.1:8766/ble` |
| Gradle build reports a Java version error | The default `java` may be 22; set `JAVA_HOME=$(/usr/libexec/java_home -v 17)` before running `./gradlew` |
| Emulator/old device cannot connect | Requires Android API 24+; confirm normal system networking; multiple real-device ROMs need their model and results recorded |
| Behavior unchanged after modifying the Hook | Host source is not within `ble2wifi.packages`; or strings/reflection/precompiled SDKs are used, which the Hook does not cover; or the build is not Debug |

---

## 5. Acceptance Case Matrix (37 Cases)

### 5.1 Fixtures and Service Conventions

The table below lists the server configurations referenced by the matrix. **All fixtures are Mock peripherals, not real BLE hardware**; group E must use the target app's own Profile/Pack and must not substitute the fixtures below for the target business configuration.

| Code | Source / Startup | Key behavior and expected baseline |
| --- | --- | --- |
| F-VCI | Legacy project `electron/project-vci-example.json`; import and enable in Electron, or ad-hoc LAN/local `startSimulator` | Service FFF0, write FFF2 (writeWithoutResponse), notify FFF1, 20-byte fragmentation; self-filled request/response in [vci-smoke.txt](../ios/demo/vci-smoke.txt) |
| F-ELM | Legacy project `electron/project-elm327-example.json`; same as above | ELM327 text diagnostics, 2 sessions/20 exchanges; includes VIN fragmentation, dual ECU, DTC clearing/retention, reconnect recovery |
| F-ECU | Legacy project `electron/project-ecu-vci-example.json`; same as above | VCI binary ECU diagnostics, 2 sessions/14 exchanges; includes sequence wrap, full-frame retry, permanent fault-code retention |
| F-GEN | `node simulator/fixtures/serve-generic-sdk.mjs` (127.0.0.1:8765, local/emulator only; for real-device LAN use Electron universal device or a custom startup of the same Profile) | 3 services/5 characteristics: FFF0 (FFF1 r/w/writeWithoutResponse/notify + `2901 Level(rw)` + `2903 [02 00](rw)`; FFF2 write/writeWithoutResponse; FFF3 read lastByte), 180D/2A37 indicate + 2901 Heart Rate (read-only), 180F/2A19 read/notify (first read one-time fault 0x02); `pairing:'required'`, `indicationAck:true`, `maxWriteLength:1024`, `mtu:517`; state level=7, battery=86, heartRate=72, lastByte=0; 2A37 indicates every 120 ms; any write to FFF2 → lastByte=payload[699] + FFF1 notification [state.level] |
| F-CUSTOM | `node simulator/serve-profile.mjs --profile examples/custom-device/device-profile.json` or `npm run serve -- --profile examples/custom-device/device-profile.json` | FFE0/FFE1 r/notify + 2901 Telemetry; after subscription notifies every 500 ms with `01 TT HH SEQ`; FFE0/FFE2 write commands (`01 1A` temperature=26, `02 41` humidity=65, `03` sequence reset); FFE3 read [temp,humidity]; advertising manufacturerData `3412A0B0`, serviceData FFE0:01, txPower -4, appearance 0x0340; mtu/maxWriteLength 64; `npm run example:custom-device` ships 14 checks |
| F-STATUS | `node android/demo/p0-gatt-status-fixture.mjs` (default 127.0.0.1:8766) | Dedicated to Android `GattStatusSmokeActivity` (9 checks) and GATT status/fault injection verification |
| F-HR | Electron built-in “Heart-rate band (standard GATT)” | 180D/2A37 notifies [0x00, heartRate] every 1000 ms after subscription; writing 2A39 with [0x01, bpm] updates and notifies immediately; 2A19 reads battery; 180A/2A29, 2A24 device info |
| F-PERM | Any fixture + network/permission operations | Local network allow/deny/restore, wrong Token, wrong path, service stop/restart, firewall/guest network, etc.; requires cooperation from the device holder (see C-09, E-03) |

**Execution conventions**: Each C/E case must record at least one real-device evidence item (log line/screenshot/server activity); A/B/D cases run the corresponding flow on the real target app, and Demo/Smoke results only count as pre-validation. iOS/Android SDK calls follow the app's actual code; “SDK” in the tables refers to the BLE2WiFi bridge library or the Hook-rewritten system APIs.

### 5.2 Group A: Scan, Connect, and Discovery (5 Cases)

| ID | Acceptance point | Fixture/precondition | Actions and observations | Pass criteria / evidence |
| --- | --- | --- | --- | --- |
| A-01 | Scan start, filtering, and stop | F-GEN / F-CUSTOM; app scan entry | Start scanning (empty filter); then filter by service (e.g. `serviceUuids:["180D"]`, non-matching `FFE0`), and optionally by name/manufacturer; observe `scan.result`/the app device list; after stopping, keep observing whether results still arrive | Matching devices are discovered with `scanId/deviceId/address/name/rssi/serviceUuids`; no results for non-matching filters; no stale scan results are delivered after stop; a new scan has an independent scanId; evidence: app screenshots/logs + server `scan.start/scan.result/scan.stop` |
| A-02 | Advertising extension field mapping | F-GEN (or F-CUSTOM) | Scan and read advertising data on the app side: manufacturer data, serviceData, txPower, appearance, name/RSSI | iOS advertisementData manufacturerData/serviceData/txPower match the Profile (iOS not exposing appearance is a known boundary); Android `ScanRecord` `getManufacturerSpecificData()`, `getServiceData()`, `getTxPowerLevel()` and the Mock extension `getAppearance()` match; F-GEN expected manufacturerData `3412A1B2`, serviceData 180F:56 / FFF0:01, txPower -4, appearance 0x0340 |
| A-03 | Connection and peripheral callbacks | F-GEN / target Profile | App initiates the connection; observe connected callbacks, service discovery, connect timeout/retry logic; check whether `maxWriteLength=1024` and `mtu=517` from the connect result affect subsequent writes (B-09/B-10) | App enters connected state and can continue discovery; no crash; two consecutive identical connect requests/duplicate connections are handled per the target app's design; evidence: app logs + server `connect` result + subsequent long-write success |
| A-04 | Service, characteristic, and descriptor discovery | F-GEN (or F-CUSTOM) | Full discover after connecting; enumerate services/characteristics/properties/descriptors; check CCCD synthesis, iOS `discoverIncludedServices`, `retrievePeripherals/retrieveConnectedPeripherals`, and other Round 3 APIs | F-GEN returns 3 services (FFF0/180D/180F), 5 characteristics with correct properties; FFF1 has 2901/2903; 2A37 has 2901; notify/indicate characteristics have CCCD 0x2902; F-CUSTOM returns FFE0/FFE1/FFE2/FFE3 and 2901 Telemetry; empty includedServices (iOS boundary) is not a failure; evidence: app discovery result list/logs |
| A-05 | Connection failure and anomalous link handling | Non-existent deviceId/address, un-listened port, or a link after disconnect | Connect to a wrong address/deviceId; read/write/subscribe before connecting or after disconnecting; observe failure callbacks and error messages | Clear errors/failure callbacks are returned, no crash, never stuck in Connecting; operations on disconnected links are rejected; subsequent rescan/connect recovers normally; evidence: app error logs/dialogs + server request records |

### 5.3 Group B: GATT Data, Subscription, and Optional Capabilities (12 Cases)

| ID | Acceptance point | Fixture/precondition | Actions and observations | Pass criteria / evidence |
| --- | --- | --- | --- | --- |
| B-01 | Initial read and dynamic read values | F-GEN; F-CUSTOM | Read F-GEN's FFF1 and FFF3 after connecting; read F-CUSTOM's FFE3; write state then read the same characteristic again; read built-in HR 2A19 (note F-GEN 2A19 is used in B-02) | F-GEN FFF1=[7], FFF3=[0]; F-CUSTOM FFE3=[0x18,0x37] (24/55); reads after state changes return the latest values; evidence: app logs/UI values + server read records |
| B-02 | One-time read fault and retry | F-GEN (180F/2A19) | First read of 2A19 on a new link; observe the failure error and `gattStatus=2` (ATT 0x02); read again; repeat the first read after disconnect/reconnect | The first read on each link fails with the error carrying status 2 (BLE2WiFiError.gattStatus / Android status), the second read succeeds with [86]; a new link fails first again; app does not crash; evidence: logs/callbacks of both reads + server read records |
| B-03 | Write rules, immediate notification, and read-back | F-GEN; F-CUSTOM | Write 700 B to FFF2 on F-GEN (see B-10; rules only trigger on the final chunk): observe FFF1 notification [7], read FFF3; write FFE2 `01 1A`/`02 41` on F-CUSTOM: observe FFE1 notifications and FFE3 read-back | F-GEN: FFF1 notification [7], FFF3 reads back 0xCD (payload[699]); F-CUSTOM: temperature/humidity update per README (26/65) and FFE1 receives the corresponding telemetry frame; both with-response and without-response writes take effect; evidence: app notifications/read values + server write/notification activity |
| B-04 | Write types and property restrictions | F-GEN | Write FFF2 with withResponse and writeWithoutResponse respectively; attempt writes to read-only FFF3 and indicate-only 2A37; observe SDK callbacks and errors | All supported write types succeed with correct final rules/values; read-only/non-writable characteristics are rejected with a clear error; callback counts match type semantics; evidence: app callback logs + server rejection/write records |
| B-05 | Notify subscription, unsubscribe, and periodic notifications | F-GEN FFF1; F-CUSTOM FFE1; F-HR 2A37; 180F/2A19 | Subscribe to notification characteristics; observe periodic/rule notification content and intervals; observe again after unsubscribing; verify reads/writes while unsubscribed per design | Expected notifications arrive after subscribing (F-GEN rule-triggered once; F-CUSTOM 500 ms, F-HR 1000 ms periodic); after unsubscribing no stale subscription notifications arrive; errors for unsubscribed/unsupported notifications are clear; evidence: timestamped logs/screenshots |
| B-06 | Indicate and automatic indication.ack | F-GEN (180D/2A37, `indicationAck:true`) | Subscribe to 2A37; observe values and `ackRequired`/`notificationId` received by app callbacks; check that the server receives automatic `indication.ack`; continue receiving subsequent indications; verify wrong/duplicate ack rejection via raw WS | App receives complete values ([0x00, 0x48] initial 72, changing with state); the SDK automatically sends the correct ack after delivery; indications do not stall waiting for acknowledgment; ack with wrong/missing/duplicate notificationId returns an error; evidence: app logs + server indication.ack/notification activity |
| B-07 | Descriptor discovery, read, write | F-GEN; F-CUSTOM | After discovery read FFF1/2901, 2903, 2A37/2901; write FFF1/2901 (e.g. `Level!`/`Level?`) then read back; write FFF1/2903; attempt writing 2A37/2901; check CCCD 0x2902 and subscription state | 2901 initial value `Level`, 2903 initial value [0x02,0x00] (after a write, the read-back is authoritative); writable descriptors succeed and read back; read-only 2A37/2901 writes fail; CCCD read/write is consistent with subscription state; errors for unknown/unreadable/non-writable descriptors are clear; evidence: app descriptor callback logs + server activity |
| B-08 | Pairing gate, automatic pair retry, and bond approximation | F-GEN (`pairing:'required'`) | On a new link read/write/subscribe directly; observe on the app SDK whether the first operation automatically pairs and retries successfully; explicitly call `pair()/pair(completion:)`, check `isPaired`/`didCompletePairing`; on Android call `createBond()/getBondState()` and receive bond broadcasts; verify the unpaired error via raw WS | Raw WS returns `Link is not paired` when unpaired; the SDK auto-pairs+retries once and the operation succeeds; the explicit pair callback completes; Android receives BONDING→BONDED broadcasts and updates state; evidence: app logs + server pair records + raw WS error output (application-layer simulation only, not real SMP) |
| B-09 | MTU request and fragmentation threshold | F-GEN (options.mtu=517); Android callbacks; iOS known MTU | Android calls `requestMtu(517)`, `requestMtu(100)`; observe `onMtuChanged` and subsequent write fragment sizes; iOS has no public ATT MTU request API — check the effect of known MTU/maxWriteLength after connect on long writes | Android `requestMtu(517)` → granted 517 (chunkLimit 514), `requestMtu(100)` → granted 100 (chunkLimit 97); when the requested value exceeds the server limit, the granted value is returned per implementation; iOS fragments automatically when MTU is known; evidence: app onMtuChanged logs + server `mtu.request`/write fragment records |
| B-10 | Long write 700 B (Chunked Write) | F-GEN (maxWriteLength=1024, mtu=517) | Write 700 B to FFF2 (last byte 0xCD), withResponse and/or writeWithoutResponse; observe final app callbacks, notifications, read-back, and server fragment requests | Automatically split into 514+186; `offset/final` in order; only the final chunk triggers rules/app callback once; FFF3 reads back 0xCD; FFF1 notification [7]; total length ≤1024; evidence: app callback logs + server write request sequence/activity |
| B-11 | Long write under small MTU and concurrent FIFO | F-GEN (first `requestMtu(100)`) | Write 700 B and observe fragments; initiate two long writes back-to-back without waiting for the first to finish (same/different characteristics); observe completion order and final read-back | 700 B is split into 97×7+21 = 8 chunks; the two long writes serialize FIFO without interleaving, each final callback fires once in order; final state matches the last write; evidence: server offset/final sequence + app callback order logs |
| B-12 | Write limits, offsets, and error mapping | F-GEN; F-STATUS (optional) | Write 1025 B; construct bad offsets (skipped/reversed); single chunk exceeding chunkLimit; read a write-only characteristic, subscribe to a non-notify characteristic, unknown UUID; observe errors and `gattStatus` | 1025 B is rejected (total limit 1024; 0x0D); non-contiguous offsets are rejected (0x07); an oversized single chunk is rejected; errors are exposed via callbacks/SDK Error `gattStatus` and the app does not crash; failures leave no half-committed state; evidence: error logs/callback values + corresponding repository tests or the GATT status smoke 9 checks (if executed) |

### 5.4 Group C: Lifecycle, Multi-Device, Faults, and Permissions (10 Cases)

| ID | Acceptance point | Fixture/precondition | Actions and observations | Pass criteria / evidence |
| --- | --- | --- | --- | --- |
| C-01 | Explicit disconnect, reconnect, and state reset | F-GEN (first trigger pair/2A19 fault/subscription/long write); or F-VCI | Actively disconnect; observe disconnect callbacks/state cleanup; rescan/connect; again perform the pairing gate, 2A19 first read, subscription, and write; check whether old notifications leak in | After disconnect no old-link notifications arrive; the new link goes through pairing again, the one-time fault is active again, and subscriptions must be re-established; new connections / old IDs are isolated; evidence: app state logs + server new-link records |
| C-02 | Server-initiated disconnect (rule disconnect) | Custom Profile: write rule containing `disconnect:true` and an immediate notification (see DeviceProfile v3 docs) | Write a command that triggers the rule; observe the immediate notification arriving first and then `disconnected`/the app disconnect callback; check connection cleanup and subsequent reconnect | Immediate effects are delivered first, then the server-initiated disconnect; the app updates to disconnected state without crashing; reconnecting recovers; evidence: log order + server activity |
| C-03 | WebSocket interruption, 401/404, and recovery | F-PERM + F-VCI/F-GEN | Stop/restart the listener while connected (changing Token or address in between); try a wrong Token and wrong path separately; reconfigure and reconnect per the app flow | Interruption is detected promptly (disconnect/error/timeout, never silently hanging); 401/404 and connection refusal produce clear errors; recovery works after reconfiguring the new Token/address; evidence: app logs + server reject/close records |
| C-04 | App foreground/background switching and session rebuild | F-GEN/F-VCI; real target app or Demo | Switch the app to background and back to foreground; rebuild the manager/re-`configure` per SDK conventions then rescan/connect; observe leftover old sessions or crashes | Behavior matches the documented boundaries (the SDK does not support background scanning; rebuild the session after WS disconnect); after returning to foreground and restarting per flow, recovery works; no crash/fake connection; evidence: app logs + foreground/background screen recording/screenshots |
| C-05 | Multiple connections to the same device / multi-link isolation | F-GEN (same device) | Establish two GATT connections to the same device (two managers/SDK sessions or raw WS multi-link); on A perform pair, trigger the 2A19 fault, long write, subscription; check B's pair/fault/buffers/notifications; disconnect A; test the 17th connection (if constructible) | Per-link pair state, fault counters, long-write buffers, and subscriptions are independent; disconnecting A does not affect B; more than 16 links are rejected; evidence: logs of both links + server link activity |
| C-06 | Multi-device concurrency | Two Profiles: F-CUSTOM + another device (or F-GEN); Electron multi-device mode or `serve-profile --profile A --profile B` | Start multiple devices; scanning should discover multiple devices; connect separately by deviceId/address; write/subscribe on A while reading/writing on B; check whether notifications/state are isolated per device; after disconnecting A, B continues | Multiple devices are discovered; routing is correct; writes/notifications/state do not cross-talk; disconnecting one device does not affect others; manual notification being disabled in UI multi-device mode is a known limitation (backend/app still work normally); evidence: app device list/notification logs + server per-deviceId activity |
| C-07 | Persistent/one-time/per-link fault injection | F-GEN (2A19 one-time); F-STATUS; custom Profile with `faults` | Configure faults for read/write/subscribe/descriptor/connect/discover etc. (per Profile support): one-time faults recover afterwards, persistent faults keep failing, per-link counters do not affect each other; after write rule `fail`, check state was not partially modified | Faults return the agreed `gattStatus`; duration/count/link scope are accurate; success once recovery conditions are met; failures do not pollute state; evidence: app error logs + GATT status smoke/activity records |
| C-08 | Rule failure, no match/abnormal frames, and timeout | F-VCI / F-CUSTOM / custom with failing rules | Send unmatched requests, bad checksum/too-long/invalid Hex, no-response commands, or timeouts; then send valid requests; check app errors/timeouts and recovery | Invalid/unmatched requests get the agreed error or timeout indication; no crash; rule failures are atomic (no half state); valid requests still succeed afterwards; evidence: app logs + Electron request history/server activity |
| C-09 | Real-device permission and network recovery matrix | F-PERM + real device; with phone holder cooperation | iOS: deny Local Network permission → connection fails/times out → allow in Settings → retry; switch Wi-Fi/airplane mode and recover; Android: missing cleartext config/API 37 not authorized → fails → retry after fixing; wrong Token/wrong path/unreachable | Failure symptoms match the expected causes (e.g. -1009/401/404/timeout/cleartext block); no crash; recovery succeeds per flow after fixing permission/network; **acceptance scripts never modify system settings**; evidence: screen recordings/screenshots + logs |
| C-10 | Boundary and malformed-input robustness | F-GEN / F-CUSTOM | Empty/oversized/invalid Hex, unknown UUID, MTU 23/517 boundaries, invalid offset/final, duplicate/out-of-order requests, rapid connect/disconnect, >64 KiB frames; try both at the app input layer and at the WS layer | Invalid input is rejected at the app layer or returns an error from the server; the process does not crash/ANR; normal operations remain available afterwards; logs are diagnosable; evidence: error prompts/logs + server error records |

### 5.5 Group D: Legacy Echo / VCI / ELM327 / ECU Regression (6 Cases)

| ID | Acceptance point | Fixture/precondition | Actions and observations | Pass criteria / evidence |
| --- | --- | --- | --- | --- |
| D-01 | Legacy Echo regression | Echo service (`node simulator/server.mjs` or Electron raw bytes/Echo); Android `IntegrationActivity`; iOS Demo self-filled payload/expected | Android: `IntegrationActivity --ez smoke true`, check logcat; iOS: Echo service + Swift/ObjC Demo with request/expected values or manual send/receive; Electron raw bytes/Echo mode | Android log `PASS: BLE echo matched`; iOS Demo self-filled request matches echo and PASS/manual echo is correct; legacy behavior unchanged; evidence: full logcat + Demo screenshots/logs |
| D-02 | VCI command-body project regression | F-VCI (`electron/project-vci-example.json`) | Run `--vci-smoke` with the Swift and ObjC Demos respectively (LAN or simulator); observe the 69 B / 4 fragments write, 78 B notification, read-back/disconnect and PASS; check protocol frames against Electron request history | Both Demos output `PASS: VCI notification matched` (Swift log prefix `BLE2WiFiDemo:`, ObjC `BLE2WiFiObjCDemo:`); the server shows protocol.request/mock.hit/protocol.response; evidence: full logs + server activity |
| D-03 | ELM327 text diagnostic regression | F-ELM (`electron/project-elm327-example.json`) | Run `--elm327-smoke` with the Swift Demo (LAN/simulator); check ATZ/ATE0/ATH1/ATRV/0100/010C/0902 VIN fragmentation/03/04/dual ECU/0155 read-back, reconnect recovery echo, and DTC retention | Log `PASS: ELM327 diagnostics (20 exchanges, 2 sessions)`; both subscriptions/read-backs/reconnects succeed; evidence: full trace + server activity (20 writes, 2 reads, 32 notifications as the measured baseline) |
| D-04 | VCI ECU diagnostic regression | F-ECU (`electron/project-ecu-vci-example.json`) | Run `--vci-ecu-smoke` with the Swift Demo; observe 2 GATT sessions, sequence wrap, retry (scenario.retry), fault-code retention and read-back | Log `PASS: VCI ECU diagnostics (14 exchanges, 2 sessions)`; read-backs match; state recovers correctly after reconnect; evidence: full trace + server activity (14 writes, 2 reads, 15 notifications, 1 retry as the measured baseline) |
| D-05 | Default behavior and legacy client compatibility | Default Profile (options/descriptor/extended advertising disabled); legacy SDK/custom WS client; Echo/VCI | Run legacy Echo/VCI flows; connect to the default Profile and check scan.result/discover/notification have no extra fields and the default write limit is 512 B; legacy errors carry no gattStatus; check repository automated regression records | Legacy behavior and old field shapes are unchanged; the default 512 B limit applies; optional capabilities produce no extra fields/behavior when disabled; evidence: protocol captures/activity logs + automated regression results in [protocol/ACCEPTANCE.md](../protocol/ACCEPTANCE.md) (labeled non-real-device) |
| D-06 | Thinkcar auto-integration (conditionally applicable) | Host `thinkcar_ediag` EasyDiag Mock + `BLE2WiFi/Thinkcar` Pod/auto-configuration scripts | Configure the Debug host per [ios/README.md](../ios/README.md#thinkcar-diagnostic-app-auto-integration); start the desktop listener then Run from Xcode; verify connector recognition, GATT session, write/notify readiness, and WebSocket recovery/reconnect | Applies only when the acceptance subject is that host: the host genuinely completes the diagnostic simulation flow and retains logs/request history; when no such host build exists, record **N/A / BLOCKED** and do not substitute the Demo |

### 5.6 Group E: Real Target App Specifics (4 Cases; All Applicable Items Must Pass)

| ID | Acceptance point | Fixture/precondition | Actions and observations | Pass criteria / evidence |
| --- | --- | --- | --- | --- |
| E-01 | Target app main business end-to-end | **Target app Debug build + target Profile/Pack** (not the fixtures in this manual); real device; §2 registration complete | Execute along the target app's real user path: scan/select device → connect → discover → read/write → subscribe → receive notifications/indications → read-back/business validation → disconnect; compare item by item against Electron request history/protocol reassembly | All target business steps succeed and business data matches protocol expectations; app UI/logs show no errors; evidence: real-device screen recording/screenshots + app logs + Electron request history/server activity; **only when this item and all applicable items pass may “real target app acceptance passed” be signed** |
| E-02 | Target app error handling and reconnect | Target app + target Profile; C-03/C-07/C-08 scenarios | Reproduce Token changes/listener restart/WS interruption/server faults/timeouts in the target app; reconnect, retry, and prompt per app design; check business-state recovery | The app shows correct errors/reconnect behavior, does not crash or fake success; business recovers after reconnect; evidence: logs/screenshots + server activity |
| E-03 | Target app permissions, networking, and foreground/background | Target app; real device; with phone holder cooperation | First Local Network permission allow/deny/re-allow; switch background/foreground; Wi-Fi switch/airplane-mode recovery; Android cleartext/API 37 permission (if targetSdk≥37); check the host's permission prompt semantics | App behavior under permission/network changes follows design, does not crash, prompts clearly, and continues after recovery; system settings are only changed by the holder; evidence: screenshots + logs |
| E-04 | Target app stability and regression | Target app + target Profile; agreed duration/rounds | Execute core business for multiple rounds/agreed 30-minute soak continuously; interleave disconnect/reconnect and multi-device (if applicable); observe crashes/ANRs/memory/log errors and business consistency; rerun repository automated regression to confirm shared capabilities are intact | No S1/S2 defects; no crash/ANR/obvious leaks; business results consistent across rounds; repository automated regression passes; evidence: test records/performance and log summaries + automated regression results (the automated regression itself is labeled non-real-device) |

> Pass criterion: all applicable A/B/C/D cases plus all E cases pass, each with corresponding evidence, before signing “real target app acceptance passed”. When only Demo/Smoke is completed, the conclusion may only be “real-device Demo pre-validation”, worded per the downgraded wording in §7.

---

## 6. Evidence Collection Commands

Recommended: create a directory `evidence/<date>-<platform>-<target>/` for each acceptance round (evidence is not committed, or is archived after redaction per team policy; Token/UDID/serial are sensitive). For each case keep at least: command/action, raw logs, key screenshots, or server request history.

### 6.1 Common: Commit, Preflight, Server

```sh
mkdir -p evidence/2026-12-23-ios/ios-vci-smoke
git rev-parse HEAD > evidence/2026-12-23-ios/git-commit.txt
git status --short > evidence/2026-12-23-ios/git-status.txt
node scripts/real-device-preflight.mjs --json > evidence/2026-12-23-ios/preflight.json 2> evidence/2026-12-23-ios/preflight.err
node scripts/real-device-preflight.mjs --target-app --bundle-id <host Bundle ID> --target ios --json > evidence/2026-12-23-ios/preflight-target.json
lsof -nP -iTCP:8765 -sTCP:LISTEN > evidence/2026-12-23-ios/port-8765.txt 2>&1 || true
```

- Server: Electron request history (in-progress records, requests/responses, Mock hits, protocol reassembly, notifications) screenshots/copies; the headless service records the startup address/port (Token not written into the public archive) and `onActivity` logs (including source IP, ops, protocol.request/hit/response, notification, socket.close).
- Confirm the source IP: phone-side connections should show the phone's LAN IP (e.g., `<PHONE_LAN_IP>` in this measured run), not the Mac's own IP (Mac probe) or `127.0.0.1`.
- Optional packet capture: `sudo tcpdump -i en0 -s0 -w evidence/2026-12-23-ios/lan-8765.pcap tcp port 8765` (requires admin privileges; the pcap contains the Bearer Token and plaintext data — keep it only on isolated networks and store/delete it securely; normally server activity and app logs suffice).
- Screenshots/recordings: real-device UI is captured by the device's built-in screenshot/recording or an Xcode debug window; for simulators use `xcrun simctl io booted screenshot evidence/sim.png`.

### 6.2 iOS Real-Device Evidence

```sh
# Build
xcodebuild -version | tee evidence/ios/xcode-version.txt
swift --version > evidence/ios/swift-version.txt 2>&1; pod --version > evidence/ios/pod-version.txt
xcodebuild -workspace ios/demo/BLE2WiFiDemo.xcworkspace -scheme BLE2WiFiDemo \
  -configuration Debug -destination 'platform=iOS,id=<device UDID>' \
  -derivedDataPath /tmp/ble2wifi-dd \
  DEVELOPMENT_TEAM=<TeamID> CODE_SIGN_STYLE=Automatic -allowProvisioningUpdates build \
  > evidence/ios/build.log 2>&1; echo "xcodebuild_exit=$?" >> evidence/ios/build.log

# Device and signing
xcrun devicectl list devices --json-output evidence/ios/devices.json
xcrun devicectl device info details --device <CoreDevice ID or UDID> > evidence/ios/device-details.txt 2>&1
xcrun devicectl device info lockState --device <CoreDevice ID or UDID> > evidence/ios/lock-state.txt 2>&1
security find-identity -v -p codesigning > evidence/ios/signing-identities.txt 2>&1

# Artifact signature
APP=/tmp/ble2wifi-dd/Build/Products/Debug-iphoneos/BLE2WiFiDemo.app
codesign -dvvv "$APP" > evidence/ios/codesign.txt 2>&1
security cms -D -i "$APP/embedded.mobileprovision" > evidence/ios/embedded-profile.plist 2>/dev/null
plutil -extract Name raw -o - evidence/ios/embedded-profile.plist > evidence/ios/profile-name.txt
plutil -extract TeamIdentifier.0 raw -o - evidence/ios/embedded-profile.plist > evidence/ios/profile-team.txt
plutil -extract ExpirationDate raw -o - evidence/ios/embedded-profile.plist > evidence/ios/profile-expiry.txt
shasum -a 256 "$APP/<executable>" > evidence/ios/app-sha256.txt

# Install + run (example: VCI smoke; --json-output can write install results to a file)
xcrun devicectl device install app --device <CoreDevice ID or UDID> "$APP" > evidence/ios/install.log 2>&1
# See the launch script in §3.3; logs are redirected to evidence/ios/vci-smoke.log
grep -E 'BLE2WiFiDemo: |\[BLE2WiFi\]\[(WS|CENTRAL)' evidence/ios/vci-smoke.log > evidence/ios/vci-smoke-keylines.txt
grep -E 'PASS:|FAIL:' evidence/ios/vci-smoke.log
```

For other platforms by comparison: real-device installation results are authoritative by `App installed` / `bundleID`; if process exit needs confirmation, record the termination command and PID (see §3.3).

### 6.3 Android Evidence (Shared by Real Devices/Emulators; Emulators Must Be Labeled)

```sh
adb version > evidence/android/adb-version.txt 2>&1
adb devices -l > evidence/android/devices.txt
adb -s <serial> shell getprop ro.product.model > evidence/android/device-model.txt
adb -s <serial> shell getprop ro.build.version.release > evidence/android/os-release.txt
adb -s <serial> shell getprop ro.build.version.sdk > evidence/android/os-sdk.txt
adb -s <serial> shell dumpsys package dev.ble2wifi.demo | grep -E 'versionName|versionCode' > evidence/android/package-version.txt
shasum -a 256 android/demo/build/outputs/apk/debug/ble2wifi-android-demo-debug.apk > evidence/android/apk-sha256.txt
adb reverse --list > evidence/android/reverse-list.txt
# Before each smoke: clear old logs and force-stop
adb logcat -c
adb shell am force-stop dev.ble2wifi.demo
# Launch (example, see §4.4)
adb shell am start -n dev.ble2wifi.demo/.GenericSmokeActivity --ez smoke true --es url ws://127.0.0.1:8765/ble
# Collect
adb logcat -d -v time -s BLE2WiFiDemo:I > evidence/android/generic-smoke.log
grep -E 'PASS:|FAIL:' evidence/android/generic-smoke.log
adb exec-out screencap -p > evidence/android/generic-smoke.png
# Optional screen recording (30 seconds)
adb shell screenrecord --time-limit 30 /sdcard/ble-demo.mp4 && adb pull /sdcard/ble-demo.mp4 evidence/android/
```

- Build logs are saved separately: `(cd android && JAVA_HOME=$(/usr/libexec/java_home -v 17) ./gradlew -p sdk publish -p demo assembleDebug) > evidence/android/build.log 2>&1` (the command may also be split into two steps as actually run).
- Supporting evidence that the Hook takes effect: Debug APK bytecode/runtime logs + smoke passing on a real device; JVM unit tests alone do not count.

### 6.4 Redaction and Evidence Integrity

- Before sharing/committing, remove Token, Authorization headers, personal device UDID/serial, phone numbers/accounts, and other sensitive fields; e.g. `sed -E 's/Bearer [A-Za-z0-9._-]+/Bearer <redacted>/g'`. Treat pcap, embedded profiles, and devicectl JSON as sensitive internal materials.
- Each case's evidence set should answer: **which device (model/OS/UDID), which build (commit/SHA-256/signing), which run (time/operator), what action was performed, and what was observed (logs/screenshots/request history)**.
- If a failed run is followed by a passing rerun, keep both logs and state which run the final verdict adopts; do not keep only the passing excerpt.

---

## 7. Pass Criteria, Defect Severity, and Conclusions

### 7.1 Case Result Definitions

| Result | Definition |
| --- | --- |
| PASS | Under the specified device/target app/Profile/network conditions, all §5 pass criteria are observed and the evidence is complete |
| FAIL | Executed, but errors, timeouts, crashes, data mismatches, or unmet pass criteria occurred; record symptoms and logs |
| BLOCKED | Prerequisites missing (no device/no target app/no permission/no signing/device locked/no one present, etc.), so it cannot be executed; record the concrete blocker and steps attempted |
| NOT RUN | Not yet executed (planned but not done); must not be written as PASS |
| N/A | Confirmed as not applicable to this target app/environment with a recorded reason (e.g., the Thinkcar-specific item for a non-Thinkcar host); must not use N/A to evade core cases |

- “Partially passed / passed by default / should be fine” is not allowed: each case is exactly one of the above; a pass on a Demo or simulator may only be labeled “non-real-device pre-validation” or “Demo pre-validation” and does not count toward the real target app's PASS count.
- The same case is recorded separately for iOS/Android; it is also recorded separately for different target devices and different target app builds.

### 7.2 Defect Severity

| Level | Examples | Impact on acceptance |
| --- | --- | --- |
| S1 Blocker | Target app crash/ANR, unable to connect or send/receive, silent data errors, feature unavailable due to permission or configuration, credential leak | Must not pass; fix and regress |
| S2 Serious | A required capability (e.g., long write/indicate/descriptor/pair/reconnect) is missing or wrong, but a limited workaround exists; obvious compatibility breakage | Must not pass; fix and regress, or obtain a written waiver from the acceptance owner and record the limitation |
| S3 Minor | Copy/log/non-critical prompt issues that do not affect the main flow or data correctness | May pass with known issues, but must be registered and fixed within a deadline |

### 7.3 Conclusion Options and Wording

- **Real target app acceptance passed**: use only when E-01–E-04 and all applicable A/B/C/D items pass on the agreed real device + target app + target Profile, with no open S1/S2, and the evidence is complete. State the platform, device model/OS, target app version/build, Profile version, and date.
- **Partially passed / not passed**: list the FAIL/BLOCKED/NOT RUN case IDs and reasons; do not obscure them with vague wording; unresolved S1/S2 must not be written as “passed”.
- **Real-device Demo pre-validation passed (non-real-target app)**: use only when the repository Demo/Smoke passes on physical devices but an external real target app is missing; must also list the incomplete target-app items (E-01–E-04 and cases depending on the target Profile are BLOCKED/NOT RUN) and explicitly state “cannot serve as real target app acceptance passed”.
- **BLOCKED**: list the blockers (e.g., “no Android physical device”, “no external real target app”, “iOS real target app not built/signed”) and unblock conditions; do not write Demo/Smoke or simulator results as target app passed.

### 7.4 Sign-Off

The acceptance record must be signed/confirmed at least by the **operator** and the **acceptance owner**; when a real host app is involved, the host owner must confirm the tested build and Profile version. Before signing, check item by item: §2 registration complete, evidence reproducible, blockers/defects registered, and conclusion wording consistent with the evidence level.

---

## 8. Record Templates

### 8.1 Acceptance Round Record (Copy to the Issue / Acceptance Record Document)

Copy the template below for each acceptance round; fill in the angle-bracket placeholders and keep the section headings A–H.

```markdown
# <product/project> Real Target App Real-Device Acceptance Record — <YYYY-MM-DD>

## A. Basic Information
- Workspace commit / branch: <commit> (working tree clean: <yes/no/notes>)
- Date / operator / acceptance owner / device holder: <...>
- Preflight command and evidence: <node scripts/real-device-preflight.mjs --json > evidence/.../preflight.json>; summary: <status/counts/blockers>

## B. Target App and Devices (§2)
- Host app / Bundle ID or applicationId / version+build / build SHA-256: <...>
- Integration method and changed files: <iOS Pod/conditional compilation/ObjC compatibility header/Thinkcar; Android Hook/runtime/packages/configure>
- Signing (iOS Team/identity/Profile/expiry/contains device UDID; Android signing): <...>
- Build variant: <Debug/Release>; target Profile/Pack/Legacy project and version: <...>
- Device 1: <platform/model/OS/UDID or serial/holder>; network: <LAN IP/port/USB reverse>
- Device 2 (if any): <...>
- Is it a real target App? <yes (registration rationale) / no (repository Demo/Smoke pre-validation only)>

## C. Preflight Summary (not acceptance passed)
- status / ok / warn / fail / skip: <...>
- Blockers: <...>; warnings: <...>
- Environment changes between preflight and execution: <port/device/signing etc.>

## D. Case Results (§5)
| Case | Platform/Device | Result | Key evidence | Notes |
| --- | --- | --- | --- | --- |
| A-01 | <iOS/Android · device> | <PASS/FAIL/BLOCKED/NOT RUN/N/A> | <log/screenshot path or line> | <...> |
| ... | ... | ... | ... | ... |

Summary: PASS <n> · FAIL <n> · BLOCKED <n> · NOT RUN <n> · N/A <n> (Demo/simulator counted separately, not toward real target App PASS)

## E. Defects and Deviations
| ID | Severity (S1/S2/S3) | Case | Symptom and reproduction | Evidence | Status/Owner |
| --- | --- | --- | --- | --- | --- |
| <...> | <...> | <...> | <...> | <...> | <...> |

## F. Evidence Index
- Preflight JSON / build logs / signing and install logs / run logs / screenshots or recordings / server activity and request history: <path list>

## G. Conclusion and Known Boundaries
- Conclusion: <real target App acceptance passed | partially passed/not passed | real-device Demo pre-validation passed (not real target App) | BLOCKED>
- Incomplete/blocked items: <cases and reasons, unblock conditions>
- Known boundaries confirmed (§9, SMP/real ATT etc.): <...>

## H. Cleanup and Signatures
- Uninstalled only the test Apps installed this round: <bundle/result/time>; no user Apps deleted: <confirmed>
- Debugging services stopped and port 8765 released: <confirmed>; no device system settings modified: <confirmed>
- Operator / acceptance owner / date: <...>
```

### 8.2 Single-Case Record (Minimum Fields)

Use the following minimum fields for a single case (Chinese-language records may translate the field labels as long as every field is present):

```text
Case: <A-01...>    Result: <PASS/FAIL/BLOCKED/NOT RUN/N/A>
Time: <ISO time>    Device: <model / OS / UDID or serial>    Build: <commit + version/build + SHA-256>
Preconditions: <fixture/Profile/Pack, listen address and port, network mode, login/permission state>
Actions: <actual steps/commands/App tap path>
Observations: <actual output/value/callback/screenshot/server record; on failure include error code and original text>
Evidence: <file path, log line number, URL (internal)>
Notes: <terminated by script/manual actions/retry count etc.>
```

### 8.3 Cleanup Checklist (End of Each Round)

- Only uninstall the test apps installed in this round (e.g., iOS `xcrun devicectl device uninstall app --device <id> dev.ble2wifi.iosdemo` and `dev.ble2wifi.iosobjcdemo`; Android `adb uninstall dev.ble2wifi.demo`); **do not delete any user apps** and do not wipe user data.
- Stop all temporary debugging services and confirm the port is released: `lsof -nP -iTCP:8765 -sTCP:LISTEN`.
- Do not modify phone system settings, turn off the firewall, or change Wi-Fi/proxy; if the device holder assisted in adjusting permissions/network, record and restore the original state.
- Delete or redact temporary scripts/logs containing Tokens; do not commit Tokens, personal UDIDs, or pcaps to the repository.

---

## 9. Known Boundaries and Exclusions

The boundaries below are consistent with [protocol/ACCEPTANCE.md](../protocol/ACCEPTANCE.md) and [README.md](../README.md#capability-boundaries); acceptance records must state that these are not pass items for this acceptance:

1. **GATT Client perspective only**: BLE2WiFi simulates the BLE Central/GATT behavior called by the app's integrated SDK/Hook; it does not simulate native radio/HCI/controller, the real advertising physical layer, real RSSI ranging, real firmware/server business logic, HID/ANCS/audio/system services, or background scanning.
2. **SMP/pairing/bonding**: does not simulate real SMP pairing, link encryption, system pairing prompts, or system-level bond; `pairing:'required'`/`pair` is an application-layer gate simulation, and SDK auto pair+retry only resolves the Mock's `Link is not paired` (text or 0x05); Android bond broadcasts are approximated via BONDING/BONDED + Hook receiver proxy, not real system bond broadcasts (when the standard action is rejected as protected-broadcast on API 35+, an app-private action is used and restored).
3. **Real ATT MTU and long writes**: no real ATT MTU exchange or GATT prepare/execute segmentation; fragmentation is application-layer `offset/final` (total per-value limit ≤8192 B, default 512 B); Android `requestMtu` maps to Mock `mtu.request` and updates that link's fragmentation threshold; iOS has no public ATT MTU request API and fragments automatically using connect/known MTU; Legacy is fixed at 512 B.
4. **iOS capability boundaries**: only explicitly integrated CoreBluetooth calls are replaced; ObjC files without the compatibility header, precompiled SDKs/closed-source libraries, and non-integrated native Bluetooth code are not switched; Release does not link the bridge; not the complete CoreBluetooth API; RSSI uses the latest scan value; included services are always empty; `didModifyServices` is declaration-only; appearance is not exposed; background scanning/background connection unsupported; after WS disconnect the manager/session must be rebuilt.
5. **Android capability boundaries**: the Hook only covers `BluetoothAdapter.getDefaultAdapter()` and `getSystemService(BluetoothManager.class)`; string-form `getSystemService`, reflection, and precompiled dependencies are not handled; Debug integration only; `appearance`/raw manufacturer are Mock-specific extensions (android.jar has no standard methods); not all Android versions and vendor ROMs are covered; Android 12+ Bluetooth runtime permissions must be requested by the host; API 37+ LAN permission must be requested by the host (`ACCESS_LOCAL_NETWORK`); background BLE unsupported.
6. **Permission/network environment**: iOS 14+ Local Network privacy permission is decided by the system and user; simulators do not enforce this permission check, and real-device results cannot be replaced by simulators; ATS is not a blocker for BLE2WiFi `ws://` (the host's own cleartext HTTP still needs handling); LAN mode is plaintext `ws://` + Bearer Token, Token is not encrypted, isolated debugging networks only; re-listening on the same address/port reuses the Token, exiting/switching changes it; only the selected LAN interface address is reachable.
7. **Legacy / real hardware**: Echo, VCI command bodies, ELM327, VCI ECU, and Thinkcar examples are all repository synthetic data/example configurations; they are not real vehicle ECUs, real VCI firmware, or user-specified project protocols; Legacy errors remain string `error` and do not send `gattStatus`; Thinkcar auto-integration only verifies explicitly integrated host sub-specs; real-hardware protocol conformance must be checked separately on real devices.
8. **Multi-device/UI boundaries**: one run can simulate multiple universal devices (device library/multiple `--profile` for `serve-profile`/server `devices`); a single socket can carry multiple GATT links (up to 16 per device); in multi-device mode, the manual notification UI is disabled (the backend routes per link and works); the device library run lock only blocks non-first devices at the backend, not all grayed out; Windows/Linux native e2e is unverified; there is no graphical behavior editor.
9. **Real target app integration self-check**: the preflight script cannot identify external target apps and cannot verify whether their business code/signing/permission handling is correct; whether the app has native BLE calls bypassing the SDK, precompiled closed-source libraries, or special lifecycle logic must be jointly confirmed with the host developers. Group E and the §2 registration in this manual cannot be omitted.
10. **Additional limits of the current environment**: no Android physical device, no external real target app; iOS has only completed real-device verification of repository Demos, not target-app real-device verification; see [real-device-acceptance-results.md](real-device-acceptance-results.md) for details. Even if the environment is completed later, this manual requires re-recording per §8; old rounds' results cannot be reused.

---

## 10. Appendix

### 10.1 Fixture and Expected PASS Quick Reference

| Fixture | Startup / Build | Automated verification entry | Expected result |
| --- | --- | --- | --- |
| Echo | `node simulator/server.mjs` or Electron raw bytes/Echo | Android `IntegrationActivity --ez smoke true`; iOS Demo self-filled hex | Android `PASS: BLE echo matched`; iOS manual verification |
| F-VCI | `electron/project-vci-example.json` | Swift/ObjC Demo `--vci-smoke`; repository automated tests | `PASS: VCI notification matched` |
| F-ELM | `electron/project-elm327-example.json` | Swift Demo `--elm327-smoke`; `npm --prefix simulator run test:ios:simulator` | `PASS: ELM327 diagnostics (20 exchanges, 2 sessions)` |
| F-ECU | `electron/project-ecu-vci-example.json` | Swift Demo `--vci-ecu-smoke`; same as above | `PASS: VCI ECU diagnostics (14 exchanges, 2 sessions)` |
| F-GEN | `node simulator/fixtures/serve-generic-sdk.mjs` | Android `GenericSmokeActivity --ez smoke true`; Swift SDK integration | `PASS: Android generic SDK smoke (41 checks)`; Swift generic tests pass |
| F-STATUS | `node android/demo/p0-gatt-status-fixture.mjs` (8766) | Android `GattStatusSmokeActivity --ez smoke true --es url ws://127.0.0.1:8766/ble` | `PASS: Android GATT status smoke (9 checks)` |
| F-CUSTOM | `examples/custom-device/device-profile.json` | `npm run example:custom-device` (14 checks); Electron import/device library | 14 checks PASS; manual/target app per §5 |
| F-HR | Electron built-in Heart Rate Band (Standard GATT) | Generic device simulation page/manual cases | Notifications/write rules/read values match the README |

### 10.2 Repository Automated Regression (Non-Real-Device Evidence; for Regression, Not Real-Device Pass)

The results of the following commands are recorded in [protocol/ACCEPTANCE.md](../protocol/ACCEPTANCE.md) and each package README; they are **not** acceptance evidence for real devices or a real target app:

```sh
npm --prefix simulator test                         # simulator core/protocol/DSL/multi-device/CLI/Schema
npm --prefix electron test                          # Electron business logic/device library/real WS/multi-device
npm --prefix electron run test:ui                   # Playwright UI + native Electron e2e
npm --prefix simulator run test:ios                 # macOS Swift SDK integration (not a real device)
npm --prefix simulator run test:ios:simulator -- <booted simulator UDID>   # iOS Simulator Demo (not a real device)
npm run example:custom-device                       # example Profile WS smoke (14 checks)
npm run check                                       # JS syntax + ESLint
npm run check:tests                                 # the above + node --test
```

CLI output is English by default; pass `--lang zh-CN` or set `BLE2WIFI_LANG=zh-CN` for Chinese messages. Existing test suites that assert Chinese text set `BLE2WIFI_LANG=zh-CN` internally (`scripts/test-locale.mjs`, `simulator/test-locale.mjs`, `electron/test-locale.mjs`).

Android-side automated smoke commands are in §4.4 (same commands for real devices/emulators); results vary with fixture state/device; real-device run results go into the §8 record.

### 10.3 Related Documents

- [Real-device measurement record (2026-12-23)](real-device-acceptance-results.md)
- [Testing and acceptance (automated tests and boundaries)](../protocol/ACCEPTANCE.md)
- [iOS SDK and integration Demo](../ios/README.md) / [iOS Demo debugging](../ios/demo/README.md)
- [Android SDK and integration Demo](../android/README.md)
- [WebSocket protocol v1](../protocol/README.md) / [DeviceProfile v3](device-profile-v3.md) / [Custom protocol tutorial](custom-protocol-guide.md)
- [Preflight script](../scripts/real-device-preflight.mjs)
