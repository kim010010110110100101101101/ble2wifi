# Tests and acceptance (command-body projects + generic device simulation)

> **English** | [简体中文](ACCEPTANCE.zh-CN.md)

+## M1 installation and release verification: 2026-12-25

M1 of the [development plan](../docs/development-plan.md#m1--installation-and-release) fixed the Android emulator CI job, added a single CI result summary, made the release workflow rerunnable from an existing `v*` tag, and verified clean-environment integration. Commands are in [README.md](../README.md#testing), the [CI jobs table](../README.md#ci-jobs) and [RELEASING.md](../RELEASING.md).

| Verification | Result | Command / evidence |
| --- | --- | --- |
| Android emulator smoke | API 35 arm64 AVD: Generic **41 checks**, GattStatus **9 checks**, legacy Echo **PASS**; `--diagnostics-dir` wrote `summary.json`, per-scenario fixture/logcat, emulator log and adb state | `node scripts/android-smoke.mjs --avd <new-avd> --create-avd --skip-build --diagnostics-dir <dir>` |
| Node, UI, Swift | simulator **207 / 207**, Electron **89 / 89**, Playwright+native Electron **50 / 50**, Swift **13 / 13** | `npm --prefix simulator test`; `npm --prefix electron test`; `npm --prefix electron run test:ui`; `npm --prefix simulator run test:ios` |
| Android build and audit | Android JVM **28 / 28**; Hook API audit **308 / 308**, 0 missing / 0 conflicts | `npm run android:test`; `npm run android:api-diff` |
| Static and release gates | `npm run check`: 106 JS files + ESLint OK; `node scripts/release-check.mjs`: **36 passed / 0 failed**; `npm run test:pack`: 34-file tarball, 6 checks | local runs on the M1 branch |
| Clean CLI setup | clean source copy (269 files) after `npm --prefix simulator ci`: profile `--check` passed, `example:custom-device` **14 checks**, `example:hooks-pack` **6 checks** | temporary clean source directory |
| Clean desktop setup | clean source copy after `npm --prefix electron ci` opened the **BLE2WiFi · Workbench** window from its local `index.html` (title and rendered body checked) | Playwright `_electron` launch with the Electron 45.4.1 runtime |
| CocoaPods Git-tag install | clean temp Podfile with `:git => 'file://<repo>', :tag => 'v0.1.1'` → `Installing BLE2WiFi (0.1.1)`, `Pod installation complete!` | temporary Podfile (CocoaPods 1.16.2) |
| Independent Android host | fresh Gradle project (namespace `com.example.independent`, AGP 8.9.2) resolved `dev.ble2wifi.hook:0.1.1` and `dev.ble2wifi:runtime:0.1.1` from `android/sdk/build/demo-maven`; `assembleDebug` succeeded, `transformDebugClassesWithAsm` ran and the APK contains `Ldev/ble2wifi/BridgeBle$*` references | temporary independent Gradle project |
| Release assets | `SHA256SUMS`, npm tarball, Maven-layout Android archive and Linux desktop archive verified; clean tarball install and both bins/JS API passed | `node scripts/release-assets-verify.mjs release-assets` |

**M1 boundaries**: The GitHub workflow rerun that must show all five jobs green on one commit, the manual `workflow_dispatch` Release run for a tag, and the resulting draft release were **BLOCKED**: this environment had no GitHub push/workflow credentials. Workflow changes were validated by `scripts/release-check.mjs` (YAML parse and structural assertions) and by the local equivalents above. A `v0.1.2` version bump/tag and any publication were not performed. Real-device and external target-App acceptance remain BLOCKED as recorded below.


## Follow-up fix verification: 2026-12-23 Round 5 (item-by-item fixes from the open-source review)

This round addressed module gaps: three confirmed simulator defects, iOS/Android single-request timeout isolation, Android 28 JVM/Robolectric tests and API surface audit, Android emulator smoke automation, license/PII/tag release gates, Simulator CI builds for both iOS Demos, and community/release documentation. Follow-ups on the same day added English-first UI internationalization (with a persisted Simplified Chinese switch), English-primary bilingual documentation and English code comments, then completed runtime internationalization across simulator/Electron/script CLIs and the iOS Demo (English default, Chinese switchable). Reproducible commands are in [README.md](../README.md#testing) and [RELEASING.md](../RELEASING.md).

| Verification | Result | Command / evidence |
| --- | --- | --- |
| Simulator / CLI / protocol / Pack / capture | **207 / 207 passed** (192 legacy + locale bootstrap + 14 new runtime i18n tests; legacy assertions run under `BLE2WIFI_LANG=zh-CN`) | `npm --prefix simulator test` |
| Electron backend | **89 / 89 passed** (79 legacy + 9 runtime i18n/IPC tests + locale bootstrap entry) | `npm --prefix electron test` |
| Playwright UI + native Electron | **50 / 50 passed** (original 41 + 5 browser i18n specs + 4 native language-switch/dialog/persistence specs) | `npm --prefix electron run test:ui` |
| UI i18n + bilingual docs | Fresh profile defaults to English; switch to 简体中文 is immediate and persists across reload/restart; 23 English/Chinese doc pairs with switchers; 568 relative Markdown links resolve; no Chinese comments remain in JS/Swift/ObjC/Java/shell sources | `npm --prefix electron run test:ui`; `node scripts/release-check.mjs` |
| Swift SDK integration | **13 / 13 passed**; Swift Demo and ObjC Demo both `xcodebuild ... -sdk iphonesimulator` succeeded (ObjC headers now map `CBDescriptor`) | `npm --prefix simulator run test:ios`; xcodebuild both schemes |
| Static checks | **105 JS files** `node --check` + ESLint in both packages passed (new root scripts check; i18n modules and language specs included) | `npm run check` |
| Tool tests / examples | tools **19 / 19**; custom-device 14 checks; hooks Pack 6 checks; both default-English examples pass | `npm run test:tools`, `npm run example:*` |
| Runtime internationalization | CLI/backend default English; `--lang zh-CN` / `BLE2WIFI_LANG=zh-CN` switches Chinese; Electron backend diagnostics/dialogs follow the UI language through `setLanguage` IPC; 622 simulator source phrases + 69 templates, 110 Electron catalog entries + 18 templates, 528 script catalog entries; built-in data names/schema descriptions English; iOS Demo English default with 109-key en/zh-Hans dictionary and in-app/system selector; all test titles English | `npm run test:tools`; `npm --prefix simulator test`; `npm --prefix electron test`; `npm --prefix electron run test:ui`; `node ios/demo/verify-localization.mjs`; `node scripts/release-check.mjs` |
| Packaged-install smoke | npm tarball **34 files** (including 3 legal files, i18n catalogs, excluding tests and `test-locale.mjs`); after a clean-directory install both bins + JS API **6 checks PASS** | `npm run test:pack` |
| Android JVM tests | **28 / 28 passed** (JUnit 4 + Robolectric 4.14.1 + OkHttp MockWebServer; re-verified with `--rerun-tasks`) | `npm run android:test` |
| Android API audit | **308 / 308 member coverage, 0 missing / 0 conflicts** (9 Hook-remapped types vs android-35) | `npm run android:api-diff` |
| Android emulator smoke | Temporary API 35 arm64 AVD: Generic **41 checks**, GattStatus **9 checks**, Echo **PASS**; both the `--create-avd` path and the CI `--serial --skip-build` path passed | `npm run android:smoke -- --avd <new-avd> --create-avd`; logs `/tmp/android-smoke-final.log`, `/tmp/android-smoke-serial2.log` |
| iOS Swift tests | **13 / 13 passed** (an 8s timeout fails only the current request; a non-transport disconnect does not close the session) | `npm --prefix simulator run test:ios` |
| Release-readiness check | without a tag: **35 passed / 0 failed**; with `--tag v0.1.1`: **36 passed / 0 failed** | `npm run release:check` / `node scripts/release-check.mjs --tag v0.1.1` |
| CocoaPods git-tag install | A clean temporary project using `:git => 'file://<repo>', :tag => 'v0.1.1'` resolved `BLE2WiFi (0.1.1)` with `pod install` successfully (CocoaPods 1.16.2 / Ruby 3.4 needs a UTF-8 locale) | measured with a temporary Podfile |
| Android artifact legal files | AAR `assets/licenses/{LICENSE,NOTICE,THIRD_PARTY_NOTICES.md}`; Hook JAR `META-INF/{LICENSE,NOTICE,THIRD_PARTY_NOTICES.md}` (checked with `unzip`/`jar tf`) | post-build checks in CI |

**Boundaries that did not change as a result**: external real target App, Android physical device, iOS physical-device generic optional capabilities, Windows native e2e, CI running on real GitHub, and npm/Maven/CocoaPods remote publishing remain BLOCKED / NOT RUN; Android smoke is emulator evidence and cannot replace a physical device. Capture still has no automatic recorder, behavior still has no graphical editor, Electron still has no signed installer. UI chrome, CLI/backend diagnostics, documentation, test titles and source comments are now English-first with Chinese switching/translations; built-in device/profile/rule names and schema descriptions are English proper data names and are not machine-translated. Historical recorded stdout in acceptance evidence keeps its original Chinese where it is a past measurement; sample-code comments and user data are never rewritten. Already-English backend messages remain English in Chinese mode, and `ios/demo/Info.plist` permission descriptions remain English because the demo uses an embedded dictionary rather than `.lproj` resources.

**History and tag handling**: the original 15 local commits were rewritten, with authors/committers unified as `BLE2WiFi contributors <contributors@ble2wifi.invalid>`; old unredacted records were replaced in the history trees, and old refs/original and objects were cleaned up. The expired `v0.1.0` tag was deleted during preparation for `v0.1.1`.

## Latest verification: 2026-12-23 Round 4 (open-source wrap-up)

Round 4 introduced hooks/Pack loading in the CLI and Electron, generic capture import and replay, SDK compatibility self-checks, a physical-device acceptance procedure and release automation. [Development plan](../docs/development-plan.md) · [Release guide](../RELEASING.md)

| Test | Result | Command |
| --- | --- | --- |
| Simulator (new Pack loader/CLI, capture import/replay) | **191 / 191 passed** | `npm --prefix simulator test` |
| Electron node (new Pack bridge/actions, capture UI backend) | **79 / 79 passed** | `npm --prefix electron test` |
| Playwright UI (25 project + 11 devices + 2 multi + 3 native Electron) | **41 / 41 passed** | `npm --prefix electron run test:ui` |
| Swift SDK integration (Echo 6 + P0 3 + P1 3 + generic 1) | **13 / 13 passed** | `npm --prefix simulator run test:ios` |
| Static checks: node --check 80 + ESLint in both packages | **0 error / 0 warning** | `npm run check`; `npm run check:tests` |
| Tool tests (SDK self-check fixtures) | **11 / 11 passed** | `npm run test:tools` |
| Release-readiness check (metadata, LICENSE, English README links, pack dry-run, etc.) | **25 passed / 0 failed** | `npm run release:check` |
| Example smoke | custom-device **14 checks**; hooks Pack **6 checks**; capture replay **8 steps / 8 result / 1 event** | `npm run example:custom-device`; `npm run example:hooks-pack`; `npm run capture:replay -- ...` |
| Android build (POM metadata) | `gradlew -p sdk publish`, `gradlew -p demo assembleDebug` succeeded; this round **did not re-run** Android emulator smoke (previous round 2026-12-22: 41 + 9 + Echo PASS) | see below |
| iOS physical-device Demo pre-verification | **4 Demo smoke runs passed** | [iPhone 16 Demo](#iphone-16-demo) |
| External target App / Android physical device | **BLOCKED / NOT RUN** | [iPhone 16 Demo](#iphone-16-demo) |

Node/Swift/UI automated tests total **324 passed** (191 + 79 + 41 + 13), 0 failed; tool tests 11 and release checks 25 are counted separately. Android this round only verified Gradle builds/POM; the previous round's API 35 emulator 41 checks + GattStatus 9 checks + legacy Echo remain the last measured Android runtime evidence.

### iPhone 16 Demo

On 2026-12-23, the Swift and Objective-C Demos ran on a physical iPhone 16 with iOS 27.2.1 over LAN WebSocket with a Bearer token. Results were checked against the Demo console and simulator activity logs.

| Case | Evidence |
| --- | --- |
| D-02 · VCI command body | Swift and Objective-C each matched the 78-byte notification after a 69-byte write. Both messages used four fragments. |
| D-03 · ELM327 | 20 exchanges across two sessions covered VIN readback, reconnect and DTC retention. |
| D-04 · VCI ECU | 14 exchanges across two sessions covered retry, counter wraparound, readback and reconnect. |

Automatic signing, installation and cleanup succeeded for both Demos. Android hardware and an external host App were unavailable. Generic GATT on physical devices, permission recovery, foreground/background transitions and stability remain open acceptance cases. [Detailed measurements in the v0.1.1 tag](https://github.com/kim010010110110100101101101/ble2wifi/blob/v0.1.1/docs/real-device-acceptance-results.md)

### Round 4 coverage

| Acceptance point | Evidence |
| --- | --- |
| 1. hooks/Pack loading: CLI `--pack`, `--check`, independent hooks per device, symlink bin | `simulator/pack-loader.mjs` + `pack-loader.test.mjs` (5), new cases in `serve-profile.test.mjs`; `examples/hooks-pack` 6 checks; `serve-profile --pack` smoke independent of physical devices |
| 1. hooks/Pack loading: Electron device library import, read-only, session-scoped, hooks effective | `electron/bridge.mjs` `loadExternalPackSource`/`importPackSource`, UI `Import Pack`; device-bridge +3, actions +1, devices e2e +2 (Pack success/failure); `deviceLibrary` source=`pack` |
| 2. Capture import/replay: format validation, captureToProfile, replay, CLI, example, UI import draft | `simulator/capture.mjs`, `capture-cli.mjs`, `capture.test.mjs` (30); `examples/custom-device/capture.json` (8 steps); UI `Import capture` + devices e2e +2 (success/failure) |
| 3. SDK gap list + compatibility self-check | `sdk-coverage.json`, `docs/sdk-coverage.md`, `scripts/sdk-selfcheck.mjs` (126 rules), `sdk-selfcheck.test.mjs` (11); Demo trial run 210 supported / 21 localOnly / 0 unsupported / 0 unknown |
| 4. Real target App/hardware acceptance | [37-case matrix](../docs/real-device-acceptance.md), `scripts/real-device-preflight.mjs` and the [iPhone 16 Demo results](#iphone-16-demo) |
| 5. Open-source release: Apache-2.0, CI, package metadata, English README, local release verification | `LICENSE`/`NOTICE`/`THIRD_PARTY_NOTICES.md`, `README.en.md`, `CONTRIBUTING.md`/`SECURITY.md`/`CHANGELOG.md`, `.github/workflows/{ci,release}.yml`, package/Podspec/Gradle metadata; `npm pack` 28 files verified, Electron package, pod spec lint, Gradle POM, release-check 25 PASS |

### Round 4 boundaries and unverified items

- **Real target App acceptance BLOCKED**: there is no external host App; this round's iPhone 16 only verified the repository Swift/ObjC Demo's Legacy VCI/ELM327/ECU paths (4 smoke PASS), and does not cover generic optional capabilities (pair/descriptor/indicate/MTU/long write/fault injection/multi-device), manual UI, permissions/foreground-background/long-term stability; **Android physical device BLOCKED** (no adb device).
- **Publication status at the time of this acceptance run**: verification was local. See the [repository](https://github.com/kim010010110110100101101101/ble2wifi) for current source and tag status and [RELEASING.md](../RELEASING.md) for registry steps.
- Capture only supports `ble2wifi-capture/v1` WS transcripts, not btsnoop/HCI parsing; Electron external Packs are session-scoped read-only and not persisted, single-file import does not support relative imports; SDK self-check is static scanning (reflection/dynamic calls may be missed).
- The CI workflow passed local validation with PyYAML/actionlint, but has not actually run on GitHub; Windows is unverified; Android emulator was not re-run this round (only Gradle builds).

---

## Round 3 + Path A verification (2026-12-22)

Completed in the code-review P0→P1→P2 order: P0 native standard API surface/pairing and bonding/GATT status and fault injection; P1 fragmented MTU long writes, declarative triggers/expressions/types, linkState, descriptor dynamics, scan filtering, schema/lint; P2 multi-device concurrency, device pack import/export and behavior templates, native Electron e2e. Then **Path A (JSON DeviceProfile)** completed self-service onboarding: importable example + dependency-free WS smoke, `serve-profile` CLI (--check / multi-device / LAN token), full backend validation in the device library, and a 5-minute tutorial.

| Test | Result | Command |
| --- | --- | --- |
| Simulator core, DSL, fragmentation, multi-device, Schema, CLI, legacy compatibility | **151 / 151 passed** | `npm --prefix simulator test` |
| Electron business, device library, multi-device, validateDevice, native e2e | **75 / 75 passed** | `npm --prefix electron test` |
| Playwright UI (25 project + 7 devices + 2 multi-device + 3 native Electron) | **37 / 37 passed** | `npm --prefix electron run test:ui` |
| Swift SDK integration (Echo 6 + P0 3 + P1 3 + generic 1) | **13 / 13 passed** | `npm --prefix simulator run test:ios` |
| Static checks: node --check 75 + ESLint in both packages | **0 error / 0 warning** | `npm run check`; `npm run check:tests` |
| Android API 35 emulator: generic SDK smoke / GATT status smoke / legacy Echo | **41 checks + 9 checks PASS / legacy Echo PASS** | see below (not counted in the 276 Node/Swift/UI total above) |

Node/Swift/UI automated tests total **276 passed, 0 failed** (151 simulator + 75 Electron + 37 UI + 13 Swift). Android was verified on a Debug Demo after real Hook rewriting: generic fixture 41 checks (including 2A19 one-shot 0x02 read fault→retry, bond BONDING/BONDED broadcast, API surface, MTU 517 514+186 fragmentation, requestMtu(100) then 97×7+21 fragmentation), GATT status smoke 9 checks, and legacy Echo PASS.

### Round 3 coverage

| Acceptance point | Evidence |
| --- | --- |
| P0 GATT status codes/faults/write-rule fail/error mapping | `simulator/gatt-error.mjs`, `simulator/p0-gatt-runtime.test.mjs` (6), `device-server.test.mjs` status assertions, Android GattStatusSmoke 9, Swift `GenericSdkP0Tests` |
| P0 native API surface, Android bond broadcasts, iOS explicit pairing | Android 33→41 checks API/bond/2A19 sections; `BleVisitor` registerReceiver proxy fallback; Swift P0 3 items + Demo xcodebuild; iOS/Android docs |
| P1 fragmented long write/MTU | `p1-runtime.test.mjs` 16 items (including concurrency/order/atomicity), `device.test.mjs` 15 items, `device-server.test.mjs` fragmentation/0x07/0x0D, Swift P1 3 items (514+186, 70×10, concurrent-write serialization, 1025→0x0D), Android 41 checks (including concurrent fragmented-write FIFO) |
| P1 DSL: triggers, if/now/random, i8/f32/f64, bits, nested paths, $relative, linkState, descriptor read/hooks, scan filtering | `p1-values.test.mjs` (9), `p1-runtime.test.mjs` (16), `device-server.test.mjs` scan cases, `schema.test.mjs` (7) |
| P1 schema/lint | `simulator/device-profile-v3.schema.json`, `schema.test.mjs` 7; `npm run check` (75 JS, 0 warning), `architecture.test.mjs` 4 items |
| P2 multi-device concurrency | `simulator/multi-device.test.mjs` (5), `electron/device-bridge.test.mjs` (8, including 3 multi), `electron/e2e/multi-device.spec.mjs` (2), UI state isolated by deviceId |
| P2 UI device pack import/export, behavior summary/templates | `electron/e2e/devices.spec.mjs` 7 (including Path A backend semantic validation), UI 37/37 |
| P2 native Electron e2e | `electron/e2e/electron-native.spec.mjs` 3: real window/preload IPC/source checks/file dialog |
| Legacy behavior regression | 151 simulator, 75 Electron, 37 UI, 13 Swift, legacy Echo Android smoke; old single-device/legacy/default Profile paths preserved |

### Path A coverage (JSON DeviceProfile onboarding)

| Acceptance point | Evidence |
| --- | --- |
| Importable example: FFE0/FFE1/FFE2/FFE3, stream, write rules, linkState, descriptor, advertising extensions, MTU | `examples/custom-device/device-profile.json` (`compileProfile` + CLI --check); `npm run example:custom-device` → **14 checks PASS** |
| Headless CLI: --check, single device, multi-device, LAN auto token | `simulator/serve-profile.test.mjs` (5); `npm run serve -- --check ...` |
| Device library "Validate JSON" uses full backend compile | `electron/device-bridge.test.mjs` 1 validateDevice test; `electron/e2e/devices.spec.mjs` item 7 (semantic errors are not saved; compiles after fix) |
| New-user tutorial and doc corrections | [Custom device tutorial](../examples/custom-device/README.md), including updated expression and pairing wording and the Android anchor |

### Round 3 boundaries (still incomplete/unverified)

- Real RF/HCI, SMP link encryption, system pairing dialogs/real Android system bond broadcasts, background BLE/HID/ANCS/audio are still not simulated; Android bond broadcasts are approximated with BONDING/BONDED events + a Hook registerReceiver proxy (when API 35 rejects the standard action as a protected broadcast, an app-private action is used to restore it).
- Real ATT MTU exchange and GATT prepare/execute segmentation are not implemented; the current approach is application-layer `offset/final` fragmentation (single value ≤8192, automatically fragmented by the SDK), and default Profile behavior is preserved.
- In multi-device mode the manual notification UI is disabled (backend routing by link works); the device library page's run lock only blocks non-first devices in the backend and does not grey out all of them; Windows/Linux native e2e is unverified.
- Large files BridgeBle.java/device.mjs/bridge.mjs were not split; no TypeScript/JSDoc typecheck; ESLint covers only JS/ESM; graphical behavior editor not done, only template insertion/import-export/summary.
- Physical-device acceptance of real target bands/third-party closed-source Apps, multiple Android versions/vendor ROMs, and iOS physical devices still await verification.

## Round 2 verification record (2026-12-19)
### Round 2 (original record)

Building on the Round 1 generic GATT foundation, Round 2 completed **native SDK optional capability mapping, cross-platform generic device end-to-end verification, runtime expressiveness and MTU/long writes**; current results:

| Test | Result | Command |
| --- | --- | --- |
| Simulator core, behavior, real WS, Long write/MTU, Legacy compatibility | **91 / 91 passed** | `npm --prefix simulator test` |
| Electron business, device library, persistence, real WS device mode | **71 / 71 passed** | `npm --prefix electron test` |
| Playwright UI (old 25 + device library/generic device mode 3) | **28 / 28 passed** | `npm --prefix electron run test:ui` |
| Swift SDK integration (old Echo/VCI/ECU 6 + generic fixture 1) | **7 / 7 passed** | `npm --prefix simulator run test:ios` |
| Android API 35 emulator generic SDK smoke | **21 checks PASS** | see below (not counted in the 197 Node/Swift total above) |

Node/Swift automated tests total **197 passed, 0 failed**. In addition, the Android Debug Demo actually ran on the API 35 emulator: generic fixture smoke 21 checks PASS and legacy Echo smoke PASS. Notes and boundaries:

- Swift `verify-ios.mjs` now starts a 4th generic fixture server; `GenericSdkTests` uses real BLE-style APIs against a 3-service/5-characteristic device and completes: advertising extensions, multi-service discovery, descriptor 2901/2903 read/write, automatic pairing retry, 2 indications auto-acked, maxWriteLength=1024, 700 B long write and rule read-back. The old 6 Echo/VCI/ECU tests still pass.
- Android `BridgeBle` / `BridgeSocket` now map descriptors, auto ack, auto pair, ScanRecord extensions, maxWriteLength/requestMtu/long writes; `GenericSmokeActivity` passed 21 checks on a real `emulator-5554` (API 35, arm64), and the old `IntegrationActivity` Echo flow still PASSes. Verification went through the Debug Demo's Hook bytecode rewriting path, not pure JVM unit tests; not all Android versions/vendor ROMs are covered.
- Both iOS/Android SDKs only changed the bridge layer; old clients' default Profile behavior is unchanged. `appearance` has no standard scan API (not exposed on iOS; Android provides the Mock-only `getAppearance()` extension), so WS `scan.result` remains authoritative. Real SMP/system pairing dialogs/Android bond broadcasts, real ATT MTU exchange, real GATT prepare/execute segmentation, and GATT error codes/fault injection remain out of scope.
- `test:ui` loads the production page, actions/bridge and a temporary WS service through Playwright; Electron native IPC/file dialogs/packaged artifacts still require real desktop acceptance.
- The generic fixture is a synthetic in-repo device (3 services, heart rate/control point/descriptor/advertising), not equivalent to physical-device acceptance of real target bands/watches; third-party closed-source App takeover and real hardware remain unverified.

### Round 2 coverage

| Acceptance point | Evidence |
| --- | --- |
| DeviceProfile v3 validation/defaults/multi-service multi-characteristic; CCCD 0x2902 reserved; `maxWriteLength` 1–8192; `mtu` 23–517 | `simulator/device.test.mjs` (15 items) |
| Periodic streams/once/set, delayMs, unsubscribe/disconnect cleanup, rule order/state/whenState/nextState, JSON/Hex/Text/any, delays, atomic failure, hooks; `add` relative scalar (mod/min/max), stream set/value atomic failure, onRead effects, unsubscribe cancels delayed notifications, unacked indication releases the queue, ack requires notificationId | `simulator/device-stream.test.mjs` (13 items), `device.test.mjs` |
| Real WS generic capabilities: multi-service/dynamic read/streams/rules, fragmentation/manual notification, cross-session isolation, disconnect cleanup, pairing/descriptor/advertising, write limit/ack, compiled pack; fixture full-capability contract (MTU/long write/descriptor/indicate/advertising) | `simulator/device-server.test.mjs` (8 items, including fixture WS) |
| Optional capabilities end-to-end through real iOS BLE-style APIs: broadcast, auto pair, descriptor read/write, automatic indication ack, write limit 1024, 700 B long write, multi-service | `ios/sdk/Tests/GenericSdkTests.swift` (1 item) + `verify-ios.mjs`, old 6 items pass |
| Android Hook rewrite path end-to-end: ScanRecord extensions, descriptor/CCCD, auto pair/ack, requestMtu 517, 700 B write/notify/read-back, legacy Echo | `android/demo/src/debug/java/dev/ble2wifi/demo/GenericSmokeActivity.java` (API 35 emulator 21 checks), `IntegrationActivity` Echo PASS |
| Legacy behavior regression: Electron 57 old business/WS, UI 25 old assertions, Swift 6 old items, Legacy server tests, architecture boundaries 3 | 71 Electron / 28 UI / 7 Swift / 91 simulator all pass |
| Device library persistence/UI (Round 1) | `electron/device-library.test.mjs` 9, `device-bridge.test.mjs` 5, `e2e/devices.spec.mjs` 3 |
| Reproducible timing: injectable manual clock; stream/rule/queue deterministic; WS short-period/event waiting; fixture heart rate 120ms | `device-stream.test.mjs`, `device-server.test.mjs`, Generic SDK tests |

Default-value verification: when options/descriptor/extended advertising are not configured, `discover`, `scan.result`, notification events, and the default 512 write limit match old test expectations. The new SDKs map the optional operations; old SDKs/custom WS clients can ignore extra fields or keep the original default behavior for compatibility. See [DeviceProfile v3](../docs/device-profile-v3.md) and [protocol](README.md#optional-extension-operations).

## Historical record (Round 1 generalization and Legacy project mode)

Historical verification date: 2026-11-27. The executable tests at that time: **94 passed, 0 failed, 0 skipped**: simulator 36, desktop business and real WebSocket 43, browser UI 12, Swift SDK 3.

These results verified the protocol engine, configuration tools and synthetic in-repo examples. The user-specified project's protocol description, actual Req / Ans and complete request/response packets have not yet been provided, so the primary goal "complete all Bluetooth interactions for the specified project" still awaits actual project acceptance.

On 2026-11-28, after adding ECU configuration, the regression passed 99 tests. Simulator 36, desktop business and WebSocket 46, browser UI 13, Swift SDK 4. The additions covered VCI sequence and XOR, diagnostic retry and fault-code isolation, ELM327 routing by ECU, UI saving, and fragmented VIN notifications in the Swift SDK. The Android SDK was published to the in-repo test Maven directory, and the Debug Demo passed ELM327 voltage queries on an Android API 35 emulator. Android Demo verification used the merged `FFF1` send/receive characteristic, while both project samples default to separate write and notify characteristics.

The Swift Debug Demo completed ELM327 **20 exchanges** and VCI ECU **14 exchanges** on the iOS 26.3 simulator. Each scenario includes two GATT connections performing scan, discover, subscribe, notification comparison, read-back and disconnect. The follow-up confirmed that RPM sampling and simulated fault codes recover after reconnect. Acceptance used the [iOS simulator commands](../ios/demo/README.md#ios-simulator-ecu-diagnostics).

## Requirements and evidence

| Requirement | Reproducible verification | Result and scope |
| --- | --- | --- |
| Req / Ans represent only command bodies; Header / Body / End are separate | `simulator/protocol.test.mjs`, `protocol-boundaries.test.mjs`, `electron/project.test.mjs`, `e2e/project.spec.mjs` | Pass. VCI explicitly verifies Body at offset 9; custom complete packets independently specify expected bytes; preview and history show each segment. |
| The same command body is used by different projects, framed separately | `electron/project-acceptance.test.mjs`, `project.test.mjs` | Pass. The same Body completes real WS send/receive in the VCI / XOR and custom SUM8 / fixed frame-tail projects respectively. |
| Length rules, endianness, counters and request field mapping | `simulator/protocol.test.mjs`, `protocol-boundaries.test.mjs`, `electron/project.test.mjs` | Pass. Covers body / frame / afterLength, length adjustment, width limits, counter wrap-around / negative step / add, retries and request field mapping. |
| Modifiable XOR, SUM and CRC rules | `simulator/protocol.test.mjs`, `protocol-boundaries.test.mjs`, `electron/e2e/project.spec.mjs` | Pass. XOR8, SUM8/16, CRC8/16/32; common CRC variants verified with the `123456789` standard check value; UI verifies defaults and custom parameters. |
| GATT fragmentation, coalesced packets, escaping and boundary recovery | `simulator/protocol-stream.test.mjs`, `protocol-boundaries.test.mjs` | Pass. 72 configuration groups, each with 15 Body lengths, fixed random-seed splits and whole-batch coalescing; escaped length / checksum bytes iterate all split points; also verifies overlapping frame headers, erroneous-frame recovery and timeouts. |
| Long command bodies, empty Body, different request/response limits | `simulator/protocol-boundaries.test.mjs`, `electron/project-acceptance.test.mjs`, `project.test.mjs` | Pass. Empty Body exactly filling the maximum frame, a 65536-byte full frame, 700 bytes in one direction with a 1-byte length field in the other, import/export beyond the old 256 KiB text limit; a single GATT write over 512 bytes is rejected. |
| Multi-step, state, repeated requests, multiple responses, delays and no-response | `simulator/protocol.test.mjs`, `project-session.test.mjs`, `electron/project.test.mjs` | Pass. A miss / validation failure does not advance business steps, loops reset business state, retries resend the original complete response, silent commands change state without consuming a response counter. |
| Per-connection independence and disconnect cleanup | `simulator/project-session.test.mjs`, `electron/project.test.mjs` | Pass. Multiple GATT connections in one WS run independently; reconnection starts from the beginning; disconnect cancels fragmentation and receive timeouts; send queue limit 1 MiB, overflow does not commit business steps. |
| Peripheral, UUID and write properties configurable | `electron/project.test.mjs` | Pass. 16 / 32 / 128-bit UUIDs, custom service / send-receive characteristics, write with and without response, rejection of wrong characteristics and unsupported write modes. The model is limited to one service and send/receive channels. |
| Tester editing and configuration persistence | `electron/actions.test.mjs`, `project-acceptance.test.mjs`, `e2e/project.spec.mjs` | Pass. JSON project backup, TXT command-body exchange, Chinese encoding, actual save actions and restart recovery; invalid drafts / disk-write failures do not replace the current configuration, and cancelling export keeps the file. |
| Editing protocol fields does not break other fields | `electron/e2e/project.spec.mjs` | Pass. Toggling length / counter / checksum preserves names, positions, references and each direction's own parameters; switching presets clears the old cache; importing a protocol-only change also confirms draft replacement; returning to view mode disables the no-response toggle. |
| Diagnosable complete protocol frames | `electron/project.test.mjs`, `history.test.mjs`, `e2e/project.spec.mjs` | Pass. Complete frames and Body are saved, persisted and searchable; protocol errors / business misses / retries are shown; the full Body remains searchable after long JSON preview truncation. |
| SDK passes through complete raw GATT bytes | `simulator/verify-ios.mjs`, `ios/sdk/Tests/EchoTests.swift` | Pass. Swift SDK tests run on macOS and automatically start temporary Echo and VCI project servers, verifying discover, write, fragmented notifications, read and disconnect. iOS physical devices and App UI are not covered. |

The 72 configuration-group tests supplement fragmentation coverage; algorithm correctness is also verified by standard check values and manually supplied complete packets, avoiding reliance only on round-trip results of the same codec.

## Issues exposed and fixed during the 2026-12-19 generalization

- The first generic runtime version read the wrong peripheral field for notification fragmentation (`chunkSize` was undefined), causing empty stream notifications; it now reads the normalized Profile's `chunkSize/notificationIntervalMs`, pinned by first-frame golden bytes and fragmentation-queue tests.
- The shared UUID shorthand regex treated `${BASE_SUFFIX}` as a literal, so `characteristic` received by hooks showed the full UUID; fixed and tested the `FFF0/FFF1` display form.
- Traffic logs did not save a valid `value`, so manual notifications lacked the field in snapshot traffic; added while preserving history/legacy behavior.
- The device manual-notification target was once passed by the UI as an array JSON, inconsistent with the object agreed with the bridge; changed to `{serviceUuid, characteristicUuid}` and covered by UI/backend tests.
- The legacy UI simulation-mode dropdown assertion listed only project/echo; updated to three options with the new "Generic device simulation", leaving other old assertions unchanged.
- Boundary issues found by the independent review were regressed: with `indicationAck` enabled, unsubscribing a pending-ack characteristic/stopping a pending-ack stream did not release other queued notifications; unsubscribing did not cancel delayed notification timers; a `payload` ValueSpec in characteristic/read/stream/descriptor values silently returned empty bytes (now rejected at compile time and no fake payload during evaluation); the Legacy `notify` "not subscribed" validation order regression; hooks returning non-atomic effects; the UI "Copy as custom" fallback overwriting the draft with an old record on invalid JSON, device drafts closing the window without a `beforeunload` prompt, frontend/backend validation/lock races. All fixed with tests or assertions (see `device.test.mjs`, `device-stream.test.mjs`, `server.test.mjs`, `e2e/devices.spec.mjs` and bridge lock logic).

## Issues exposed and fixed by historical tests (Legacy)

- Request and response shared a smaller Body limit, wrongly rejecting a legitimate long packet in the other direction; TXT export could also lose project context and fall back to the 512-byte limit.
- An empty Body exactly filling the maximum frame was rejected; fixed integers and the request initial counter validation did not apply the `add` adjustment consistently.
- Protocols without a length field allowed the terminator to appear early in the data; terminators overlapping the escape marker and reserved field names were not rejected at configuration time.
- After re-enabling a counter it changed position and wrongly altered the message type; the checksum field lost its custom name / reference; CRC form defaults were inconsistent with the engine.
- Importing the same command body under different protocols could overwrite the draft without confirmation; the no-response toggle remained editable when returning to view mode.

## How to run

Install simulator dependencies from the repository root and run tests:

```sh
npm --prefix simulator ci
npm --prefix simulator test
```

After installing desktop dependencies, run the business and UI tests. After shared `simulator/` sources change, re-run `npm ci` to refresh the local copy of `file:../simulator`:

```sh
npm --prefix electron ci
npm --prefix electron test
npm --prefix electron run test:ui
```

UI tests use installed Google Chrome on macOS by default; other environments use Playwright Chromium — run `npx playwright install chromium` in `electron/` first. `BLE2WIFI_TEST_BROWSER=chromium` can be used to select it. Results are written to `electron/test-results/ui-report.json`, with screenshots and traces saved on failure; these outputs are not committed. Tests use random local ports and temporary configuration files and do not overwrite normal desktop configuration.

Run SDK integration tests under a macOS / Xcode toolchain; the script automatically starts and stops temporary services:

```sh
npm --prefix simulator run test:ios
```

For the Android Debug Demo build and generic fixture smoke (`GenericSmokeActivity`, requiring JDK 17, an API 24+ emulator/device and `adb`), see the commands in [Android README](../android/README.md#generic-gatt). The 2026-12-19 re-verification environment was an Android API 35 `arm64-v8a` headless emulator, with fixture `simulator/fixtures/generic-sdk-profile.mjs`.

## Unfinished acceptance and capability boundaries (2026-12-19)

| Item | Current status | Completion condition |
| --- | --- | --- |
| User-specified real Bluetooth project / real band or watch | Awaiting target-project acceptance | This round used built-in heart-rate band, UART Echo and synthetic/custom Profiles; the target App (integrated with BLE2WiFi SDK/Hook) and real device protocol are needed to determine value formats, stream periods, control commands, exceptions and reconnect scenarios, then build the corresponding custom Profile/Pack and run physical-device integration. |
| Electron native runtime / IPC / file dialogs | Unverified | Playwright tests load the real renderer, share production actions/bridge and disk storage, and connect to a temporary WS service through an HTTP test adapter; this cannot prove preload, native IPC, system dialogs or packaged artifacts are correct. Run the actual desktop application through device-library save/start/notify/state flows. |
| Android SDK / Hook / Demo and physical device | Updated in Round 2 and passed the API 35 emulator generic smoke; physical device/multiple ROMs await acceptance | `BridgeBle`/`BridgeSocket` map descriptor/auto-ack/auto-pair/advertising extensions/maxWriteLength/requestMtu; the Debug Demo's Hook-rewritten `GenericSmokeActivity` passed 21 checks and legacy Echo PASS. Not all Android versions/vendor ROMs or real phones are covered. |
| Business scripts, encryption and device-proactive business | Partially supported, enhanced in Round 2 | Declarative support: streams (periodic/once, per-tick set, relative add mod/min/max), rules (write-triggered, text/Hex/JSON/any, state/stream control/disconnect, relative set), dynamic read values and trusted Pack hooks (onRead effects; read/write/connect/subscribe hooks); still not supported: arbitrary expression/condition DSL, time/random/built-in encryption, user-uploaded JS, graphical orchestration. Thinkcar/ECU business encryption continues to be carried by Legacy Packs. |
| Native SDK mapping of optional GATT capabilities | Server and iOS/Android SDKs implemented and tested; some standard boundaries remain | iOS/Android SDKs map `pair` (auto retry), `descriptor.read/write`, `indication.ack` (auto), advertising manufacturerData/serviceData/txPower, connect maxWriteLength, Android `mtu.request` and the long-write limit. Android `appearance`/raw manufacturer are Mock extensions; iOS does not expose appearance; old SDKs ignore new fields and default configurations stay compatible. |
| Wireless/system GATT capabilities | Real underlying capabilities remain out of scope; application-layer long writes supported | Real RF/HCI, SMP pairing/bonding/link encryption, system pairing dialogs/Android bond broadcasts, background BLE, HID/ANCS/system services, audio are not simulated. Generic devices' explicit maxWriteLength supports application-layer single values ≤8192 B and visible MTU requests, but does not do real ATT MTU negotiation or GATT prepare/execute segmentation; Legacy stays fixed at 512. Protocol errors remain string `error`, without GATT status codes/fault injection. |
| One run simulating multiple devices | Not done | One run simulates only one device (`scan.result` has only one); multiple GATT connections to the same device (up to 16) and link isolation are retained. |

Generic devices (v3) and Legacy projects (v2) store data independently: old JSON/TXT tooling continues to be consumed as-is by the old mode and old UI, not converted to v3 Profiles; new devices uniformly use the device library and `devices.json`. Complete flows for specified connectors and release artifacts are accepted per the table above.
