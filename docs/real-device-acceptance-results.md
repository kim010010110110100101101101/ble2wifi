# Real Target App / Real-Device Acceptance Measurement Record (2026-12-23)

> **English** | [简体中文](real-device-acceptance-results.zh-CN.md)

> **Historical record and language**: this 2026-12-23 measurement record was captured before English became the default CLI/backend language. The summaries below are English renderings of the recorded results, not a new measurement; raw logs are reproduced as captured (the iOS Demo already emitted English log lines at the time). Current CLIs default to English; pass `--lang zh-CN` or set `BLE2WIFI_LANG=zh-CN` to get Chinese messages. Redaction placeholders were translated into English without changing any redaction.

> Companion manual: [real-device-acceptance.md](real-device-acceptance.md) (entry, steps, 37-case matrix, evidence templates, and boundaries)
> Preflight script: [scripts/real-device-preflight.mjs](../scripts/real-device-preflight.mjs)
> Recorded: 2026-12-23 10:02–10:38 CST (UTC+8); host: macOS 15.7.4 / arm64; current workspace HEAD `958676d` (other parallel tasks had uncommitted changes).
> **Public redaction note**: signer names/emails, Apple Team IDs, certificate IDs, device UDIDs/CoreDevice IDs, profile UUIDs, device names, and LAN IPs in this document have been replaced with placeholders (e.g. `<TEAM_ID>`, `<IPHONE16_UDID>`, `<MAC_LAN_IP>`); raw measurement logs were not committed with the repository, and corresponding content in older Git history versions has also been rewritten and redacted. Acceptance conclusions are unaffected. The original `HEAD`/short commit hashes in this document are records from before the historical rewrite; the hashes have changed after the rewrite.
>
> **This record contains only what was actually executed and observed. Cases that were not run are marked BLOCKED / NOT RUN; Demo, simulator, or previous-round results are not written as real target app passes.**
>
> **Round 4 final regression addendum (lead, 2026-12-23)**: the previous-round automated regression cited when this record was completed was rerun after the Round 4 changes were merged: simulator 191, Electron 79, UI 41, Swift 13, tools 11, check 80 JS; the Android side only reran the Gradle build/POM in this round (emulator smoke not rerun). Real-device conclusions are unchanged: iPhone 16 Demo 4 smoke runs PASS; external real target app / Android real device remain BLOCKED. See [protocol/ACCEPTANCE.md](../protocol/ACCEPTANCE.md).

## 1. Conclusion Summary

### 1.1 One-Sentence Conclusion

**Real-device Demo pre-validation passed (non-real-target app)**: on a physical **iPhone 16 (iOS 27.2.1)**, both the repository's Swift and Objective-C Demos completed real-device signing, installation, and launch, and completed 4 real-device Demo smoke runs over **LAN (`ws://<MAC_LAN_IP>:8765/ble` + Bearer Token)** in this round, all PASS (Swift VCI, ObjC VCI, Swift ELM327 20 exchanges/2 sessions, Swift VCI ECU 14 exchanges/2 sessions).

**Levels that did not pass (stated honestly)**:

- **External real target app acceptance: BLOCKED**. This machine has no external “real target app”, only this project's Demo/Smoke; E-01–E-04 and the target app's §2 entry registration were not executed. Real-device Demo PASS must not be counted as a real target app pass.
- **Android real-device acceptance: BLOCKED**. `adb devices -l` is empty: no Android physical device is online, and no Android emulator was online in this round either; therefore no Android real-device/emulator cases were executed this round. The previous round's (2026-12-22) Android API 35 emulator 41/9/Echo results are cited only as **non-real-device historical evidence**, not as this round's real-device results.
- **iOS real target app acceptance: BLOCKED** (same as the first item); this round's real-device runs only verified repository Demos and only covered the Legacy project paths (VCI / ELM327 / VCI ECU), not the universal-device pair / descriptor / indicate / MTU / long-write / fault-injection optional capability cases on a real device.
- **Real BLE hardware / SMP / real ATT etc.**: outside this Mock acceptance scope (see manual §9); no real-hardware comparison was performed this round.

### 1.2 Completed / Not Completed at a Glance

| Item | Status | Evidence / Notes |
| --- | --- | --- |
| Preflight script and read-only measurements | ✅ Completed | Final rerun generated at 2026-12-23T02:36:50.120Z (duration 7758 ms); an earlier run at 02:21:31.479Z (4437 ms) had the same result — default state `blocked` (ok 17 / warn 1 / fail 1 / skip 0), the only fail is no Android real device; see §3 |
| iOS toolchain, real devices, signing, profiles, simulator availability | ✅ Verified | Xcode 26.3 / Swift 6.2.4 / CocoaPods 1.16.2; iPhone 16 and iPhone 12 connected; 6 valid signing identities; 69 profiles (32 unexpired), 1 wildcard profile matches the Demo Bundle and contains a connected real device UDID; 11 iOS 26.3 simulators available (0 booted) |
| iOS real-device compile feasibility (unsigned, arm64 iphoneos) | ✅ Passed | Both Swift Demo and ObjC Demo `BUILD SUCCEEDED`, arm64 artifacts with embedded `BLE2WiFi.framework`; see §4.1 |
| iOS real-device signed build (iPhone 16) | ✅ Passed (automatic signing) | team `<TEAM_ID>`, identity `Apple Development: <signer> (CERT_ID_5)`, Xcode-managed wildcard profile; both Swift / ObjC Demos built successfully; the raw failure from the manual-mode attempt is recorded; see §4.1–§4.2 |
| iOS real-device installation and Demo runs | ✅ Passed (4 smoke runs) | Swift VCI, ObjC VCI, Swift ELM327 (20/2), Swift VCI ECU (14/2) all PASS on the physical iPhone 16; phone source IP `<PHONE_LAN_IP>` appears in server activity logs; see §4.3 |
| iOS real-device artifact cleanup | ✅ Cleaned | Only uninstalled the `dev.ble2wifi.iosdemo` and `dev.ble2wifi.iosobjcdemo` installed in this round (`App uninstalled`); no user apps deleted; no phone/system settings changed; see §4.5 |
| Android real-device / emulator measurements this round | ⛔ BLOCKED / not executed | No device online; no Android runs this round. SDK 35, JDK 17, and existing APK artifacts available (preflight ok); see §5 |
| External real target app acceptance (iOS/Android) | ⛔ BLOCKED | No external target app in the environment; preflight `target-app` is warn; see §6 |
| Universal optional capabilities on real devices (pair/descriptor/indicate/MTU/long write/fault injection/multi-device) | ⛔ Not executed on real devices | This round's real-device Demo runs only used Legacy VCI/ELM327/ECU scenarios; these capabilities were previously verified only in automated tests/simulators and must not be counted as real-device passes; see §6 |
| Real-device manual UI debugging, recovery after permission denial, foreground/background switching, long soak | ⛔ Not executed | This round used only command-line automated smoke; related manual steps are in manual §3.3, §5 C-04/C-09/E-03/E-04; see §6 |
| Repository automated regression (151 simulator / 75 electron / 37 UI / 13 Swift, etc.) | ↪ Cited from previous round; not rerun this round | Previous round's 2026-12-22 record is in [protocol/ACCEPTANCE.md](../protocol/ACCEPTANCE.md); non-real-device regression background only; see §2.4 |

### 1.3 Permitted Conclusion Wording (Recommended)

> 2026-12-23: BLE2WiFi **real-device Demo pre-validation** completed on iPhone 16 (iOS 27.2.1, UDID `<IPHONE16_UDID>`): Swift/ObjC Demos compiled for real-device arm64, automatically signed (team `<TEAM_ID>`), installed, and connected successfully over LAN (Bearer Token); Swift VCI, ObjC VCI, Swift ELM327, and Swift VCI ECU four Demo smoke runs PASS. Test apps were uninstalled after testing. **This result is not real target app acceptance, nor does it cover real BLE radio/SMP/ATT.** Android real device (no device), external real target app (no host build), universal optional capabilities on iOS real devices, and manual/permission/soak cases remain BLOCKED or NOT RUN; the real target app acceptance conclusion is **BLOCKED**.

## 2. Measured Environment Facts

### 2.1 Host and Toolchain (2026-12-23 10:02–10:22 CST)

| Item | Measured value |
| --- | --- |
| Operating system | macOS 15.7.4 (Darwin 24.6.0, arm64, Apple Silicon) |
| Working directory / HEAD | `<HOME>/Desktop/ble2wifi`; HEAD `958676d` (uncommitted changes from other parallel tasks coexisted; this task wrote only 3 deliverable files) |
| Node / npm | v22.12.0 (requirement ≥22.12.0) / npm 11.4.2 |
| Git | 2.49.0 |
| Xcode / Swift / CocoaPods | Xcode 26.3 (Build 17C529) / Swift 6.2.4 / CocoaPods 1.16.2 |
| Java | default `java` 22.0.1; JDK 17 also detected: `<HOME>/Library/Java/JavaVirtualMachines/ms-17.0.15/Contents/Home` (Android builds need JDK 17) |
| adb | 1.0.41 (Version 37.0.0-14910828), `/opt/homebrew/bin/adb` (PATH) |
| Android SDK | `<HOME>/Library/Android/sdk` (default path, `ANDROID_HOME` not set); platforms: `android-35`; build-tools: `35.0.0`; platform-tools present |
| Port 8765 | Free at preflight time; listened on by a temporary Node process during this round's temporary LAN service (test window only), stopped after testing with release confirmed |
| LAN | Mac Wi-Fi IP `<MAC_LAN_IP>` (mask 255.255.254.0, i.e. /23); phone source IP `<PHONE_LAN_IP>`; system firewall reading `Firewall is disabled. (State = 0)` (read-only observation, not modified) |

### 2.2 iOS Real Devices and Signing Availability

**Devices (`xcrun devicectl list devices` / preflight JSON)**

| Name | Model | OS | Connection/state | UDID (device) | CoreDevice identifier | Use in this round |
| --- | --- | --- | --- | --- | --- | --- |
| `iPhone16` | iPhone 16 (iPhone17,3) | iOS 27.2.1 (24B156) | connected / wired; paired; Developer Mode enabled; booted | `<IPHONE16_UDID>` | `<IPHONE16_COREDEVICE_ID>` | **Target device for this round's real-device Demo runs** |
| `<redacted device name>` | iPhone 12 (iPhone13,2) | iOS 18.3.2 | connected / wired; paired; Developer Mode enabled | `<IPHONE12_UDID>` | `<IPHONE12_COREDEVICE_ID>` | Unused (visible only in preflight) |
| `iPhone` | iPhone 15 | iOS 26.3.1 | unavailable | `<IPHONE15_UDID>` | `<IPHONE15_COREDEVICE_ID>` | Unused |
| `<redacted device name>` | iPhone 14 | iOS 26.5 | unavailable | `<IPHONE14_UDID>` | `<IPHONE14_COREDEVICE_ID>` | Unused |

- 4 CoreDevice records total: **2 connected (iPhone 16, iPhone 12)**, 2 unavailable; the task description's “2 connected iPhones” matches the measurements (names/models per this table).
- Queried iPhone 16 lock state before running: `passcodeRequired: false`, `unlockedSinceBoot: true` (`xcrun devicectl device info lockState`). No device-lock or “Trust This Computer” prompt blocked this round.
- Before installation, `xcrun devicectl device info apps --filter "bundleIdentifier CONTAINS 'ble2wifi'"` was queried and showed no installed ble2wifi apps.

**Signing identities (`security find-identity -v -p codesigning`)**: 6 valid identities:

1. Apple Development: <redacted email> (CERT_ID_1)
2. Apple Development: <signer> (CERT_ID_2)
3. Apple Development: <signer> (CERT_ID_3)
4. Apple Development: <signer> (CERT_ID_4)
5. Apple Development: <signer> (CERT_ID_5)
6. Apple Development: <signer> (CERT_ID_6)

**Profiles**: preflight scanned 69 `.mobileprovision` files (after deduplicating Xcode UserData and MobileDevice directories; 69 readable, 32 unexpired). Among them, **1** unexpired profile matches the Demo Bundle ID `dev.ble2wifi.iosdemo` and contains a connected real device UDID:

- Name `iOS Team Provisioning Profile: *` (wildcard, `application-identifier = <TEAM_ID>.*`), Team `<TEAM_ID>`, expires `2027-12-16T03:47:33Z`, UUID `<PROVISIONING_PROFILE_UUID>`; contains UDIDs of both connected real devices, iPhone 16 and iPhone 12 (plus other historical device UDIDs).
- The identity actually used for signing was the 5th, `Apple Development: <signer> (CERT_ID_5)`; its certificate Subject OU is `<TEAM_ID>`, matching the wildcard profile's team.
- No dedicated profiles explicitly matching `dev.ble2wifi.iosdemo`/`dev.ble2wifi.iosobjcdemo` were found; both are covered by this wildcard profile (automatic signing succeeded in the actual run).

**Simulators**: `xcrun simctl list devices available` shows 11 available iOS 26.3 simulators (iPhone 17e, iPhone Air, BLE2WiFi WS Test, several iPads, etc.), 0 Booted at preflight time. The repository's `ios/demo/DerivedData` contains previous-round Swift/ObjC simulator build artifacts (both visible to preflight). No simulators were booted and no simulator cases were rerun this round; simulator results do not count as real-device results.

### 2.3 Android Availability

- `adb devices -l` shows only the header, **no device/emulator at all** (`adb devices -l` is empty). Preflight therefore reports the only fail: `android-device`.
- Android SDK 35 / build-tools 35.0.0 / JDK 17 paths exist; existing artifacts:
  - `android/demo/build/outputs/apk/debug/ble2wifi-android-demo-debug.apk`: 1.35 MB (1,413,357 B), mtime `2026-12-22T11:48:42.507Z` (previous-round build, not rebuilt this round);
  - `android/sdk/build/demo-maven` exists;
  - repository `simulator/fixtures/serve-generic-sdk.mjs` and `android/demo/p0-gatt-status-fixture.mjs` exist.
- Conclusion: **neither Android real devices nor emulators were run this round**; related cases are BLOCKED/NOT RUN, see §5.

### 2.4 Previous-Round Non-Real-Device Evidence (Cited, Not Executed in This Round)

The following comes from the 2026-12-22 record in [protocol/ACCEPTANCE.md](../protocol/ACCEPTANCE.md) (not rerun this round; background for repository automated regression/simulators only, **all non-real-device, non-real-target-app**):

- Simulator core/protocol/DSL/multi-device/Schema/CLI/Legacy: 151/151 pass; Electron business/WS/multi-device: 75/75; Playwright UI: 37/37; Swift SDK integration (Echo 6 + P0 3 + P1 3 + universal 1): 13/13; total 276 items passed.
- Android API 35 emulator (arm64): `GenericSmokeActivity` **41 checks PASS**, `GattStatusSmokeActivity` **9 checks PASS**, legacy Echo (`IntegrationActivity`) **PASS**; this verified the Debug Demo path after Hook bytecode rewriting, **not a real device**.
- This round only reran preflight; the above suites were not rerun. Reproduction commands for the previous round's record are in manual §10.2.

## 3. Preflight Measurement Summary

### 3.1 Final Preflight Commands and Results

Execution time: final rerun at 2026-12-23T02:36:50.120Z (local CST 10:36:50), duration 7758 ms; an earlier retest at 02:21:31.479Z (duration 4437 ms) had exactly the same result (also blocked, ok 17 / warn 1 / fail 1 / skip 0). Both preflights ran after the iOS real-device testing finished, temporary services were stopped, and test apps were uninstalled; `preflight-final.json` etc. in the temporary directory are the final rerun outputs.

| Command | Exit code | Result summary |
| --- | --- | --- |
| `node scripts/real-device-preflight.mjs --json` (default diagnostic mode, target=all, strict=no) | **0** | `status=blocked`; counts `ok 17 / warn 1 / fail 1 / skip 0`; 19 checks; all 10 tools available; all 20 artifacts exist; 4 iOS devices detected (2 connected); 69 profiles (32 unexpired, 1 matches Demo); 11 simulators; port 8765 free |
| `node scripts/real-device-preflight.mjs --target ios --strict --json` | **0** | `status=ready`; counts `ok 13 / warn 1 / fail 0 / skip 0`; the only warn is `target-app` (external real target app not declared); no blockers |
| `node scripts/real-device-preflight.mjs --target all --strict --json` | **1** | Blocker: `android-device` (no online Android physical device); the rest same as default mode |
| `node scripts/real-device-preflight.mjs --target android --strict --json` | **1** | Blocker: `android-device`; other Android toolchain checks (adb/SDK/JDK/APK) are ok |
| `node scripts/real-device-preflight.mjs` (human-readable) | 0 | Outputs toolchain, Android, iOS real devices/signing/profiles, simulators, port, artifacts, conclusions, and next steps; same source as JSON |

**Only fail (blocker)**

- `android-device`: no online Android physical device found (`adb devices -l` empty); real-device acceptance requires a physical device with `state=device`; emulator results can only serve as non-real-device evidence.

**Only warn**

- `target-app`: no external real target app declared (requires `--target-app --bundle-id <host Bundle ID>`, i.e. the host Bundle ID); preflight currently runs against the repository Demo/example subject and cannot serve as real target app acceptance evidence. This warn does not block `--strict`.

**Toolchain checks (all ok)**: node v22.12.0; npm 11.4.2; git 2.49.0; java default 22.0.1 and JDK 17 path detected; adb 1.0.41 (PATH); xcodebuild Xcode 26.3 Build 17C529; xcrun available; swift 6.2.4; pod 1.16.2; security available.

**Artifact checks (20/20 exist)**: simulator/node_modules, electron/node_modules, universal fixture service and Profiles, Swift SDK integration scripts, example Profiles, VCI/ELM327/ECU example projects, Android GATT fixture, Gradle project, iOS Podfile/workspace/Pods Manifest, Android Maven, Android Debug APK (1.35 MB), iOS Swift/ObjC simulator .app (previous-round artifacts), Swift SDK .build, electron/out (optional). The detailed list and timestamps can be obtained by rerunning `--json`; these artifacts were not modified this round (iOS real-device builds used a separate DerivedData under `/tmp`).

### 3.2 Preflight Script Robustness / Boundary Verification

| Scenario | Result |
| --- | --- |
| Missing external tools (`env -i PATH=/nonexistent HOME=$HOME node scripts/real-device-preflight.mjs --json`) | Exit code 0, no crash, no stderr; counts `ok 8 / warn 4 / fail 7 / skip 0`; npm/xcodebuild/xcrun/swift/pod/security etc. marked unavailable; adb can still be found via the Android SDK default path fallback; `port` records lsof unavailable and decides using only loopback connectivity; `ios-profiles` warns that it cannot decode |
| Port occupied (after a temporary TCP listener on 127.0.0.1:18765, run `--port 18765 --json`) | `port.inUse=true`, `port.ipv4=true`, lsof captures 1 listener; the `port` check is fail; script does not crash |
| Invalid argument (`--bogus`) | Exit code 2 + usage |
| `--target-app` without `--bundle-id` (still the Demo default) | Exit code 2 + parameter error explanation |
| `--target-app --bundle-id com.example.target --target ios --strict` | Exit code 0; counts ok 14 / warn 0 / fail 0; `target-app` ok only means “external target declared” (preflight does not verify installation/integration); because a team wildcard profile exists, `ios-profiles` returns ok via wildcard matching (actual hint `iOS Team Provisioning Profile: *` contains the connected device); this does not mean the `com.example.target` app really exists or has been accepted |
| `--target ios --strict` | Exit code 0 (see §3.1) |

Note: preflight is read-only; it does not install/uninstall apps, modify device/system settings, or write repository files; temporary JSON files go only to the system temporary directory. All the above verifications were executed in this session; a preflight “ready” only means the environment has execution conditions, not acceptance pass.

---

## 4. iOS Real-Device Measurements

### 4.1 Real-Device Build Matrix (2026-12-23 10:12–10:18 CST)

All builds ran in the `ios/demo` workspace with a separate `-derivedDataPath /tmp/ble2wifi-rda/dd-*`; **no SDK/Demo source was changed and no project signing settings were changed** (signing parameters were overridden on the command line). Both Demos used the existing `ios/demo/Pods` and `BLE2WiFiDemo.xcworkspace`.

| # | Scheme / configuration | Destination | Signing parameters | Result | Artifacts and key logs |
| --- | --- | --- | --- | --- | --- |
| 1 | BLE2WiFiDemo Debug | `generic/platform=iOS` | `CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO` | **BUILD SUCCEEDED** (exit 0) | `dd-unsigned-swift/.../Debug-iphoneos/BLE2WiFiDemo.app`, main binary arm64 (iphoneos), contains `Frameworks/BLE2WiFi.framework`; log `ios-unsigned-swift.log` line 1029 `** BUILD SUCCEEDED **`, `SWIFT_EXIT=0` |
| 2 | BLE2WiFiObjCDemo Debug | `generic/platform=iOS` | same as above (unsigned) | **BUILD SUCCEEDED** (exit 0) | `dd-unsigned-objc/.../Debug-iphoneos/BLE2WiFiObjCDemo.app`, main binary arm64, contains `Frameworks/BLE2WiFi.framework`; log `ios-unsigned-objc.log` line 1005 `** BUILD SUCCEEDED **`, `OBJC_EXIT=0` |
| 3 | BLE2WiFiDemo Debug | `platform=iOS,id=<IPHONE16_UDID>` (iPhone 16) | `DEVELOPMENT_TEAM=<TEAM_ID> CODE_SIGN_STYLE=Manual PROVISIONING_PROFILE_SPECIFIER=<PROVISIONING_PROFILE_UUID>` | **BUILD FAILED** (exit 65) | Raw error: `Provisioning profile "iOS Team Provisioning Profile: *" is Xcode managed, but signing settings require a manually managed profile. (in target 'BLE2WiFiDemo' from project 'BLE2WiFiDemo')`; log `ios-signed-swift.log` lines 1034–1035, 1041 |
| 4 | BLE2WiFiDemo Debug | same as above | `DEVELOPMENT_TEAM=<TEAM_ID> CODE_SIGN_STYLE=Automatic -allowProvisioningUpdates` | **BUILD SUCCEEDED** (exit 0) | `dd-signed-swift/.../Debug-iphoneos/BLE2WiFiDemo.app`, signed; log `ios-signed-swift-auto.log` lines 142–143 / 151–152 / 160–161: `Signing Identity: "Apple Development: <signer> (CERT_ID_5)"`, `Provisioning Profile: "iOS Team Provisioning Profile: *"`; line 172 `** BUILD SUCCEEDED **`, line 174 `SIGNED_SWIFT_AUTO_EXIT=0` |
| 5 | BLE2WiFiObjCDemo Debug | same as above | same as above | **BUILD SUCCEEDED** (exit 0) | `dd-signed-objc/.../Debug-iphoneos/BLE2WiFiObjCDemo.app`, signed; log `ios-signed-objc.log` lines 1023–1024 show the same Signing Identity / Provisioning Profile; line 1043 `** BUILD SUCCEEDED **`, line 1045 `SIGNED_OBJC_EXIT=0` |

**Compiler warnings (non-blocking; none caused failure)**: both Demos showed: `warning: All interface orientations must be supported unless the app requires full screen.`, `warning: A launch storyboard or xib must be provided unless the app requires full screen.`, `appintentsmetadataprocessor ... Metadata extraction skipped. No AppIntents.framework dependency found.`; no ObjC/Swift mixed-compilation, Pod module, arm64, or signing-related compile errors occurred. Real-device arm64 compilation feasibility is proven by #1/#2; the signing path is proven by #4/#5; the failure in #3 and the fix via #4 are recorded honestly (corresponding to the manual §3.4 troubleshooting table).

**Signed artifact verification (#4/#5)**

- Swift: `codesign -dvvv` → `Identifier=dev.ble2wifi.iosdemo`, `TeamIdentifier=<TEAM_ID>`, `Authority=Apple Development: <signer> (CERT_ID_5)` / Apple WWDR / Apple Root CA; embedded profile `Name=iOS Team Provisioning Profile: *`, Team `<TEAM_ID>`, expires `2027-12-16T03:47:33Z`, `application-identifier=<TEAM_ID>.*`, contains iPhone 16 UDID; executable is Mach-O arm64.
- ObjC: `codesign -dvvv` → `Identifier=dev.ble2wifi.iosobjcdemo`, `TeamIdentifier=<TEAM_ID>`, same signing identity; executable `Mach-O 64-bit executable arm64`; likewise embeds `BLE2WiFi.framework` and the same wildcard profile.
- Bundled Info.plist (Swift Debug artifact): `CFBundleIdentifier=dev.ble2wifi.iosdemo`, `NSLocalNetworkUsageDescription=Connect to the BLE WebSocket simulator on your development network.`; the bundle also contains `mobile-diagnostics.json` (read by the built-in ELM327/VCI ECU scenarios).
- The manual-signing failure was an unexpected mode mismatch (an Xcode-managed Profile cannot be used with Manual), not an invalid certificate/Profile; switching to automatic signing succeeded on the first attempt, without manually generating or tampering with profiles.

### 4.2 Pre-Install and Pre-Run State

- Device: iPhone 16, iOS 27.2.1 (24B156), UDID `<IPHONE16_UDID>`, CoreDevice ID `<IPHONE16_COREDEVICE_ID>`, USB wired connection (devicectl reports `transportType: wired`), paired, Developer Mode enabled, `lockState: passcodeRequired=false, unlockedSinceBoot=true`.
- Install logs:
  - Swift: `App installed: bundleID: dev.ble2wifi.iosdemo; installationURL: file:///private/var/containers/Bundle/Application/B0B4D9C3-C392-42D0-B60E-EE57FB52210C/BLE2WiFiDemo.app/` (`ios-install.log`, exit 0)
  - ObjC: `App installed: bundleID: dev.ble2wifi.iosobjcdemo; installationURL: file:///private/var/containers/Bundle/Application/E9EBA18D-24AF-42A5-8532-6D53C78BD567/BLE2WiFiObjCDemo.app/` (`ios-install-objc.log`, exit 0)
- Anomaly note: `xcrun devicectl device info apps --json-output ...` still returned 0 apps after installation (both before and after installation), so it was not used as installation evidence; installation evidence instead uses the `App installed` log, the subsequent successful process launch (app log pid/process number), and server activity records from the phone source IP. Before installation, the same command filtered by `ble2wifi` was empty, confirming the device had no prior Demo for this project.
- No phone system settings were modified, the firewall was not disabled, and no user apps were uninstalled; this round only installed and ran the two project Demos.

### 4.3 Real-Device Demo Smoke Results (4 Runs, All PASS)

**Test topology**: on the Mac (`<MAC_LAN_IP>`), a temporary Node script started `startSimulator({host:'0.0.0.0', port:8765, bearerToken:<random 24-character token>, project: <corresponding Legacy project>})` (a random 24-character bearerToken and the corresponding Legacy project) and logged `onActivity` to a temporary log; iPhone 16 was on the same Wi-Fi as the Mac (/23 subnet, phone source IP `<PHONE_LAN_IP>`), connecting via `ws://<MAC_LAN_IP>:8765/ble` + Bearer Token. Before each run the server process was restarted per project with a new random Token generated; Tokens were kept only in temporary files under `/tmp` and deleted at wrap-up, never written into this record. Launch used `xcrun devicectl device process launch --console --terminate-existing --device <IPHONE16_COREDEVICE_ID> <bundle> <args>` (args), with URL/Token/Payload/Expected injected via `DEVICECTL_CHILD_BLE2WIFI_DEMO_*` environment variables.

| # | Time (CST, log time) | Scheme / Bundle | Args | Server project | Result (raw log line) | Process termination |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 10:17:20–10:17:23 | Swift Demo / `dev.ble2wifi.iosdemo` | `--vci-smoke` + URL/TOKEN/PAYLOAD/EXPECTED (vci-smoke.txt lines 1/2) | `electron/project-vci-example.json` | `BLE2WiFiDemo: PASS: VCI notification matched` | outer `timeout 40` expired after PASS; log shows `App terminated due to signal 15`; wrapper exit **124** (not an app failure) |
| 2 | 10:19:24–10:19:27 | ObjC Demo / `dev.ble2wifi.iosobjcdemo` | `--vci-smoke` + same payload/expected | same as above | `BLE2WiFiObjCDemo: PASS: VCI notification matched` | after detecting PASS, `devicectl device process terminate --pid 4884` sent SIGTERM; log `App terminated due to signal 15`; console exit **1** (terminated by signal, not a failure) |
| 3 | 10:20:04–10:20:05 | Swift Demo / `dev.ble2wifi.iosdemo` | `--elm327-smoke` + URL/TOKEN | `electron/project-elm327-example.json` | `BLE2WiFiDemo: PASS: ELM327 diagnostics (20 exchanges, 2 sessions)` | terminate PID 4886 (signal 15); console exit 1 |
| 4 | 10:20:23–10:20:24 | Swift Demo / `dev.ble2wifi.iosdemo` | `--vci-ecu-smoke` + URL/TOKEN | `electron/project-ecu-vci-example.json` | `BLE2WiFiDemo: PASS: VCI ECU diagnostics (14 exchanges, 2 sessions)` | terminate PID 4887 (signal 15); console exit 1 |

> Exit-code note: the wrapper/console exit codes of all four runs (124 or 1) all come from **the test side actively terminating the process with SIGTERM** (the Demo does not exit by itself after PASS); the PASS verdict for each run is based on the `PASS:` line in the log and server activity records. All raw logs are retained (see §7), untruncated and unforged.

**Run 1 — Swift Demo VCI smoke (10:17:20–10:17:23) key logs**

```text
2026-12-23 10:17:20.284 BLE2WiFiDemo[4879:1767438] BLE2WiFiDemo: Waiting for central
2026-12-23 10:17:20.287 BLE2WiFiDemo[4879:1767438] [BLE2WiFi][WS 715C2EBC] opening ws://<MAC_LAN_IP>:8765/ble auth=present pid=4879 bundle=dev.ble2wifi.iosdemo
2026-12-23 10:17:22.989 BLE2WiFiDemo[4879:1767506] [BLE2WiFi][WS 715C2EBC] transport local=<PHONE_LAN_IP>:54684 remote=<MAC_LAN_IP>:8765 protocol=http/1.1 proxy=0 cellular=0 reused=0 HTTP=101
2026-12-23 10:17:22.989 BLE2WiFiDemo[4879:1767438] [BLE2WiFi][WS 715C2EBC] ready ws://<MAC_LAN_IP>:8765/ble HTTP=101
2026-12-23 10:17:23.010 BLE2WiFiDemo[4879:1767438] BLE2WiFiDemo: Found  BLE2WiFi VCI [-42 dBm]
2026-12-23 10:17:23.011 BLE2WiFiDemo[4879:1767438] BLE2WiFiDemo: MAC  02:00:00:00:00:01
2026-12-23 10:17:23.036 BLE2WiFiDemo[4879:1767438] BLE2WiFiDemo: Connected
2026-12-23 10:17:23.048 BLE2WiFiDemo[4879:1767438] BLE2WiFiDemo: Service  FFF0
2026-12-23 10:17:23.051 BLE2WiFiDemo[4879:1767438] BLE2WiFiDemo: Characteristics  FFF2 write / FFF1 notify
2026-12-23 10:17:23.063 BLE2WiFiDemo[4879:1767438] BLE2WiFiDemo: Subscribed
2026-12-23 10:17:23.064 BLE2WiFiDemo[4879:1767438] BLE2WiFiDemo: VCI round trip
2026-12-23 10:17:23.066 BLE2WiFiDemo[4879:1767438] BLE2WiFiDemo: Write  FFF2 · 69 B / 4 fragments
2026-12-23 10:17:23.131 BLE2WiFiDemo[4879:1767438] BLE2WiFiDemo: Notification matched  FFF1 · 78 B
2026-12-23 10:17:23.148 BLE2WiFiDemo[4879:1767438] BLE2WiFiDemo: Disconnected
2026-12-23 10:17:23.150 BLE2WiFiDemo[4879:1767438] BLE2WiFiDemo: PASS: VCI notification matched
```

Server activity (from phone IP `<PHONE_LAN_IP>:54684`): `tcp.open → scan.start → scan.result → scan.stop → connect → discover → subscribe → 4×write → protocol.request → mock.hit → protocol.response → 4×notification → disconnect → socket.close`; the server records 4 write requests (corresponding to 69 B split into 4 fragments) and 4 notifications (corresponding to 78 B split into 4 fragments). (Note: `<MAC_LAN_IP>:62703` at 02:17:09 in the same activity log is a pre-run LAN probe from the Mac itself, not phone traffic.)

**Run 2 — ObjC Demo VCI smoke (10:19:26–27) key logs**

```text
2026-12-23 10:19:27.344 BLE2WiFiObjCDemo[4884:1768760] BLE2WiFiObjCDemo: PASS: VCI notification matched
```

- Server activity: phone source `<PHONE_LAN_IP>:54688`; `tcp.open → scan.start/result → scan.stop → connect → discover → subscribe → 4×write → protocol.request → mock.hit → protocol.response → 4×notification → disconnect → socket.close`; at the end process PID 4884 was terminated (signal 15).
- Proves the Objective-C compatibility header + Pod bridge completed the same VCI round trip on a real iPhone as Swift (69 B/4-fragment write, 78 B/4-fragment notification, PASS).

**Run 3 — Swift Demo ELM327 smoke (10:20:04–05) key logs**

```text
2026-12-23 10:20:05.762 BLE2WiFiDemo[4886:1769328] BLE2WiFiDemo: PASS: ELM327 diagnostics (20 exchanges, 2 sessions)
```

Demo trace shows (excerpt): `Found BLE2WiFi ELM327 [-42 dBm]`, `MAC 02:00:00:00:00:02`, session 1/2: ATZ/ATE0/ATH1/ATRV/0100/010C/ATSH7E0/010C/0902 VIN across fragments/03/04/ATSH7E1/03/0155 + `Read matched FFF1 · 10 B` + `Disconnected`; session 2/2: after reconnecting ATE0/ATH1/ATSH7E0/010C/03 + `Read matched FFF1 · 1 B` + `Disconnected`. Total 20 writes, 2 reads; the server records 20 write requests, 2 read requests, 32 notifications (including VIN 86 B fragmented notifications), 2 sessions; phone source `<PHONE_LAN_IP>:54690`. Process PID 4886 was terminated by terminate with signal 15.

**Run 4 — Swift Demo VCI ECU smoke (10:20:23–24) key logs**

```text
2026-12-23 10:20:24.980 BLE2WiFiDemo[4887:1769556] BLE2WiFiDemo: PASS: VCI ECU diagnostics (14 exchanges, 2 sessions)
```

Demo trace shows (excerpt): `Found BLE2WiFi VCI ECU [-42 dBm]`, `MAC 02:00:00:00:00:01`, 2 GATT sessions; includes `0100 · Supported PIDs`, `010C · Initial RPM`, `03 · Stored DTCs`, after reconnecting `010C · RPM restarts from first sample`, `03 · Stored DTCs restored`, `010D · Response carries wrapped VCI sequence`, `Read matched FFF1 · 13 B`, `Disconnected`. The server records 14 write requests, 2 read requests, 15 notifications, 1 `scenario.retry`, 2 subscription/discovery/connection sessions; phone source `<PHONE_LAN_IP>:54691`. Process PID 4887 was terminated by terminate with signal 15.

**Server activity summary (temporary helper log)**

| Run | Activity event count | Phone source tcp.open | Write requests / read requests / notifications | Other observations |
| --- | --- | --- | --- | --- |
| 1 Swift VCI | 68 (including Mac probe and two VCI runs; the Swift run is one segment) | <PHONE_LAN_IP>:54684 | Swift segment: 4 writes / 0 reads / 4 notifications (plus 1 local probe scan) | protocol.request, mock.hit, protocol.response 1 each; socket.close after disconnect |
| 2 ObjC VCI | same as above (appended) | <PHONE_LAN_IP>:54688 | 4 writes / 0 reads / 4 notifications | Same as above; independent session |
| 3 ELM327 | 165 | <PHONE_LAN_IP>:54690 | 20 writes / 2 reads / 32 notifications | 2× scan/connect/discover/subscribe/disconnect; 2 protocol.request sessions |
| 4 VCI ECU | 118 | <PHONE_LAN_IP>:54691 | 14 writes / 2 reads / 15 notifications | 1 `scenario.retry`; 2 sessions; protocol.request 14 / mock.hit 13 / protocol.response 14 |

### 4.4 Case Coverage Corresponding to Real-Device Results (Counted Only for Actual Execution)

| Manual case | Real-device evidence this round | Result |
| --- | --- | --- |
| D-02 VCI command-body regression (Swift + ObjC) | Run 1, Run 2 (VCI project, 69 B/4-fragment write, 78 B/4-fragment notification, PASS); both on real devices | **Real-device Demo pre-validation PASS (non-real-target app)** |
| D-03 ELM327 regression | Run 3 (20 exchanges / 2 sessions, VIN fragmentation/read-back/reconnect/DTC retention, PASS) | **Real-device Demo pre-validation PASS (non-real-target app)** |
| D-04 VCI ECU regression | Run 4 (14 exchanges / 2 sessions, retry/wrap/read-back/reconnect, PASS) | **Real-device Demo pre-validation PASS (non-real-target app)** |
| D-01 Legacy Echo regression (real device) | This round's real-device runs used only VCI/ELM327/ECU projects and did not rerun D-01 with the Echo service; no Android device | **NOT RUN (real device)**; historical non-real-device evidence in §5 |
| D-05 Default/legacy client compatibility | VCI/ELM327/ECU are Legacy paths and succeeded, showing Legacy behavior is preserved; default 512 B/field shapes/legacy SDK compatibility were not verified item by item on a real device | **Some paths were exercised, but the case was not completed → NOT RUN (not counted as PASS)** |
| D-06 Thinkcar auto-integration | No thinkcar_ediag host build / no real host app | **N/A / BLOCKED** |
| Groups A/B/C | The Demo actually traversed the Legacy scan → connect → discover → subscribe → write (fragmented) → notification → read (ELM327/ECU) → disconnect/reconnect path on a real device, which can serve as link-layer corroboration; but **did not execute on a real device** the universal-device pair/descriptor/indicate/MTU/long write (MTU fragmentation)/fault injection/multi-device/multi-connection/permission denial/foreground-background/multi-device UI cases, and did not execute them on a real target app | **NOT RUN / BLOCKED (not counted as §5 PASS)** |
| E-01–E-04 target app specifics | No external real target app | **BLOCKED** |

> In other words: this round's real-device evidence only covers “repository Swift/ObjC Demo × iPhone 16 × Legacy project's 4 smoke runs”; among the 37 cases in the matrix, only D-02/D-03/D-04 passed at the real-device Demo level; the other 34 are incomplete (D-01/D-05 are real-device NOT RUN, D-06 and group E are BLOCKED, groups A/B/C were not executed on real devices/target app).

### 4.5 Permission, Network, and Cleanup Observations

- Local Network permission: after first installing the Demo on iPhone 16 and launching it via devicectl, the app directly established the LAN WebSocket (HTTP 101, phone IP `<PHONE_LAN_IP>` → Mac IP `<MAC_LAN_IP>:8765`); this round **did not observe** a permission prompt blocking it, nor any wait for a manual “Allow” tap (the Swift first-run log showed `waitsForConnectivity=1`, completing the connection in about 2.7 s). This is only an observation for this device/OS version (iOS 27.2.1) and cannot be generalized to infer that iOS 14+ does not need `NSLocalNetworkUsageDescription` or does not need manual permission handling; the target app/other devices must still declare it per manual §3.1 and have the holder handle prompts/recovery after denial.
- Did not verify denying Local Network permission, switching Wi-Fi/airplane mode, firewall blocking, wrong Token (401), or wrong path (404) on a real device (C-09/E-03 remain NOT RUN).
- At wrap-up, all temporary LAN services were stopped and 8765 was confirmed free; temporary files containing Tokens (`/tmp/ble2wifi-rda/*token*.txt` etc.) were deleted; temporary test scripts and build artifacts exist only under `/tmp/ble2wifi-rda` and were not committed.
- Test app uninstall (only the two installed this round):
  - `xcrun devicectl device uninstall app --device <IPHONE16_COREDEVICE_ID> dev.ble2wifi.iosdemo` → `App uninstalled.` (exit 0)
  - `xcrun devicectl device uninstall app --device <IPHONE16_COREDEVICE_ID> dev.ble2wifi.iosobjcdemo` → `App uninstalled.` (exit 0)
- No phone system settings, Developer Mode, firewall, or Wi-Fi configuration were modified; no user apps were deleted; iPhone 12 was not used; no Android app was installed.

---

## 5. Android Measurement Status (Not Executed in This Round; Recorded Honestly)

- Preflight: `adb devices -l` has no device; `android-device` = fail; `adb`, Android SDK (`android-35` / build-tools `35.0.0`), the JDK 17 path, and the APK artifact are all available (ok); `--target android --strict` exits 1 with the only blocker `android-device`.
- This round **did not** run Android real devices, Android emulators, or Android Gradle builds; there are no Android logs/screenshots/acceptance results. The existing `ble2wifi-android-demo-debug.apk` (1.35 MB, 2026-12-22 19:48 CST) is a previous-round artifact, only confirmed to exist by preflight and not reinstalled/verified.
- Previous-round (2026-12-22, see [protocol/ACCEPTANCE.md](../protocol/ACCEPTANCE.md)) Android API 35 emulator results are cited only as **non-real-device historical evidence**:
  - Universal SDK smoke: `PASS: Android generic SDK smoke (41 checks)` (including 2A19 one-time 0x02 read fault→retry, bond broadcast approximation, auto indication.ack, descriptors 2901/2903, `requestMtu(517)` 700 B 514+186 fragmentation, `requestMtu(100)` followed by 97×7+21, concurrent fragmented-write FIFO, etc.);
  - GATT status smoke: `PASS: Android GATT status smoke (9 checks)`;
  - Legacy Echo: `PASS: BLE echo matched`;
  - The above ran on an API 35 arm64 emulator (`emulator-5554`, non-real-device) and were not re-executed this round.
- Android real-device acceptance unblock condition: connect a physical Android device (enable developer options/USB debugging and allow debugging authorization on the phone) until `adb devices -l` shows `<serial> device`; then run smoke per manual §4.4 and execute the matrix and record it on the target app per §5/§8.

---

## 6. Incomplete Items, Blockers, and Follow-Up Manual Steps

### 6.1 Blocked / Not Executed List

| Item (corresponding manual case) | Status | Blocker / Attempted | Unblock condition / Next steps |
| --- | --- | --- | --- |
| All Android real-device cases (applicable A/B/C/D) | **BLOCKED** | `adb devices -l` is empty; no Android physical device; did not attempt flashing/modifying settings | Connect an Android real device and authorize USB debugging; `adb devices -l` shows `device`; rerun `node scripts/real-device-preflight.mjs --target android --strict` until exit 0; execute per manual §4.4/§5 and record |
| Android real target app acceptance (E-01–E-04) | **BLOCKED** | No Android target app build/integration; no device either | Obtain a host Debug build (Hook integrated, `ble2wifi.packages` covers calling packages), fill in the §2 registration; install on a real device then execute group E |
| External real target app entry registration (manual §2) | **BLOCKED** | The environment only has this repository's Demo/Smoke; preflight `target-app` is warn, indicating no real target app declared | Obtain the real host app (iOS/Android Debug build), target Profile/Pack, signing, and device info; rerun preflight with `--target-app --bundle-id <host Bundle ID>` and archive |
| iOS real target app real-device acceptance (E-01–E-04) | **BLOCKED** | No iOS target app; this round only verified Demos on real devices | Integrate the host app per manual §3.1 (Pod + conditional compilation/compatibility header, Local Network permission, signing team), install on a real device and unlock/handle permissions; execute group E and applicable A/B/C; do not substitute this round's Demo PASS |
| iOS real-device universal optional capabilities/fault injection/multi-device (B-06–B-12, universal parts of C-01–C-10) | **NOT RUN (real device)** | This round's real-device runs only exercised the Legacy VCI/ELM327/ECU Demo; Demo auto mode did not cover universal Profile/fault injection/multi-device/permission failure; automated test and simulator results do not count as real devices | Execute per §5 on the target app or a device-side test entry; prepare F-GEN/F-STATUS/custom faults/multi-device scenarios for real devices (for LAN mode token-requiring startup see §3.2); retain evidence item by item |
| Real-device manual UI debugging, recovery after permission denial, foreground/background, weak network/switching network, long soak (C-04/C-09/E-03/E-04) | **NOT RUN** | This round was command-line automated smoke, without manual UI and permission/network operations; the device holder must be present | The device holder manually performs on iPhone 16: deny/allow Local Network permission, switch background/foreground, switch networks; collect screenshots/recordings and logs per §5; schedule a soak round |
| Legacy Echo real-device regression (D-01) | **NOT RUN (real device)** | This round's real-device runs did not rerun with the Echo service; Android has no device; only the previous-round emulator Echo PASS is cited | iOS: start `node simulator/server.mjs` and run the Demo with self-filled Hex or the target app; Android: after a device is available run `IntegrationActivity --ez smoke true` |
| Per-item compatibility of defaults/legacy clients on iOS real devices (D-05) and Thinkcar (D-06) | **NOT RUN / N/A** | D-05 was only indirectly exercised via Legacy VCI/ELM327/ECU; D-06 has no thinkcar_ediag host | D-05: verify old shapes/512 B item by item per manual; D-06: requires separate acceptance on the Thinkcar host per [ios/README.md](../ios/README.md#thinkcar-diagnostic-app-auto-integration) |
| Real BLE peripherals/real hardware, SMP/system pairing, real ATT MTU/segmentation | **Out of scope / not verified** | Mock boundaries (manual §9); no real target hardware or real protocol configuration in the environment | If real-hardware acceptance is needed, establish a separate real-peripheral/vehicle-ECU comparison plan; do not substitute this Mock result |

### 6.2 Recommended Follow-Up Manual Steps (In Order)

1. **First supply the target app and entry**: obtain the real host app's Debug build and target Profile/Pack; fill in the registration table per manual §2.1; run `node scripts/real-device-preflight.mjs --target-app --bundle-id <host Bundle ID> --target ios --strict` (using the host Bundle ID; similarly for Android), save JSON and logs.
2. **Android real device**: connect the device → allow USB debugging on the phone (and vendor ROM USB installation permission) → confirm `adb devices -l` is `device` → rerun preflight (no fail expected) → build/install the Debug Demo → run Echo, GenericSmoke(41), GattStatusSmoke(9) in order → then execute the §5 cases on the real target app and record.
3. **iOS real target app**: in Xcode choose a logged-in Team or use automatic signing (if you hit an Xcode-managed profile, use Automatic rather than Manual); after installing on the real device, have the device holder unlock it and handle first-run permission prompts/trust prompts; first run the Demo/target app's key paths, then supplement §5's A/B/C universal capabilities, faults and recovery, multi-device, etc., retaining full logs and screenshots.
4. **Cleanup and archive**: at the end of each round, follow manual §8.3 to stop services, release the port, uninstall only the apps installed in this round, redact Tokens/UDIDs, fill in the record, and have the acceptance owner sign off.

---

## 7. In-Session Evidence Files (Uncommitted; Temporary Directory)

The raw evidence from this round is kept in the local temporary directory `/tmp/ble2wifi-rda/` (not a repository deliverable; may be lost after a machine restart; key content is excerpted in this record; Token files were deleted at wrap-up):

| File | Size (approx.) | Content |
| --- | --- | --- |
| `preflight-final.json` / `preflight-ios-strict.json` / `preflight-android-strict.json` / `preflight-all-strict.json` | — | Final preflight JSON (default, iOS strict, Android strict, all strict) |
| `ios-unsigned-swift.log` / `ios-unsigned-objc.log` | 174,695 / 169,821 B | Full unsigned arm64 iphoneos compile logs (including BUILD SUCCEEDED) |
| `ios-signed-swift.log` | 173,584 B | Full manual-signing failure log (raw Provisioning profile error) |
| `ios-signed-swift-auto.log` | 25,269 B | Full automatic-signing success log (Signing Identity / Profile / BUILD SUCCEEDED) |
| `ios-signed-objc.log` | 172,458 B | Full ObjC automatic-signing success log |
| `ios-install.log` / `ios-install-objc.log` | 438 / 446 B | Two `devicectl install app` outputs (App installed + bundleID) |
| `ios-launch-vci.log` | 2,550 B | Full Swift VCI real-device console log (including PASS) |
| `ios-launch-objc-vci.log` | 2,581 B | Full ObjC VCI real-device console log (including PASS) |
| `ios-launch-elm327.log` | 8,883 B | Full Swift ELM327 real-device console log (including full trace and PASS) |
| `ios-launch-vci-ecu.log` | 7,159 B | Full Swift VCI ECU real-device console log (including full trace and PASS) |
| `lan-server-activity.log` / `lan-elm-activity.log` / `lan-ecu-activity.log` | 20,754 / 51,985 / 38,545 B | Three temporary LAN services' `onActivity` JSON-line logs (including phone IP, ops, protocol.request/hit/response, notification, etc.) |
| `serve-vci-lan.mjs` / `serve-project-lan.mjs` | — | Temporary LAN launch scripts for this real-device test (only in `/tmp`, uncommitted; reproducible per manual §3.2) |

Evidence forms not collected (stated honestly): this round's real-device evidence is **command-line console logs + server activity logs**; there are **no real-device screenshots/screen recordings**, nor pcap; if UI-level acceptance evidence is needed, supplement screenshots/recordings during manual debugging per manual §6. Repository deliverables only added/modified: `docs/real-device-acceptance.md`, `docs/real-device-acceptance-results.md`, `scripts/real-device-preflight.mjs`; no SDK/Demo source or other repository files were changed.

---

## 8. Honest Statement and Acceptance Checks

- [x] Preflight script actually ran: default diagnostic, `--json`, `--strict` (all/ios/android), missing-tools environment, occupied port, and invalid arguments were all verified; default and diagnostic modes did not fabricate blockers as passes.
- [x] iOS real-device compile/sign/install/run were all actually executed this round; logs for both the failed attempt (manual signing) and the successful attempt (automatic signing) are retained; no source was modified.
- [x] All 4 real-device Demo PASSes come from raw device console log text, corroborated by server activity logs from the phone source IP; exit codes/signal termination reasons are explained and were not disguised as normal exits.
- [x] Test apps were uninstalled from iPhone 16 (only the two installed by this task); no user apps deleted, no system settings/firewall changed, iPhone 12 not used.
- [x] Did not claim Android real-device pass; did not claim external real target app pass; did not claim iOS real target app pass; did not claim universal optional capabilities were verified on real devices; did not count previous-round simulator/automated tests as this round's real-device results.
- [x] Items not verified on real devices are all marked BLOCKED / NOT RUN; follow-up manual steps are listed.
- [ ] Real target app acceptance: **BLOCKED** (no external target app; no Android real device). When conditions are available, re-execute per the manual and create a separate record; do not reuse this record as target app acceptance results.

**Sign-off**: Executed/recorded by: acceptance-dev (subtask executor), 2026-12-23; acceptance owner/device holder sign-off: pending (this round is automated preflight and real-device Demo pre-validation, not real target app acceptance sign-off).
