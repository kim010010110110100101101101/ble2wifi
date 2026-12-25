# Changelog

All notable changes to BLE2WiFi are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses semantic versioning.
Dates are in UTC+8 (Asia/Shanghai).

## [Unreleased]

### Added

- **M1 release automation** — `workflow_dispatch` accepts a required `tag` input and rebuilds an
  existing `v*` tag from a clean checkout: `scripts/release-check.mjs --tag` validates the tag and
  manifest versions, the workflow rebuilds the npm tarball, the desktop archive and an Android
  archive that preserves the `maven/dev/ble2wifi/...` layout, writes `SHA256SUMS`, verifies the
  downloaded assets with `scripts/release-assets-verify.mjs`, and creates or refreshes a draft
  GitHub Release. A rerun replaces an existing draft and refuses to touch a published release.
- **CI summary and Android smoke diagnostics** — `ci-summary` aggregates the five required CI jobs
  into one run-summary table and fails unless all are green. The Android emulator job installs
  simulator dependencies (`npm --prefix simulator ci`) before running the fixtures and uploads an
  `android-emulator-diagnostics` artifact on failure (driver summary, per-scenario fixture output
  and logcat, emulator log and adb state). `scripts/android-smoke.mjs` accepts
  `--diagnostics-dir <dir>`.
- **Clean-integration verification** — the README testing table maps each CI job to local commands;
  the Chinese quick start now uses the same commands as the English README, and the release guide
  documents manual tag reruns, release asset contents and `release-assets-verify.mjs`.

## [0.1.1] - 2026-12-23

### Added

- **Open-source release engineering** — Apache-2.0 `LICENSE`, `NOTICE`,
  `THIRD_PARTY_NOTICES.md`, English `README.en.md`, `CONTRIBUTING.md`, `SECURITY.md`, this
  changelog, CI/release GitHub workflows, release metadata for npm/Podspec/Maven and
  `scripts/release-check.mjs` for local release verification.
- **Trusted Pack loading** — `simulator/pack-loader.mjs` loads ESM Pack modules with hooks;
  `serve-profile.mjs --pack <file.mjs>` (repeatable, mixable with `--profile`) validates and
  serves them; the Electron device library can load Packs for use in the workbench.
- **Capture import and replay** — `ble2wifi-capture/v1` transport format with
  `simulator/capture.mjs` (`validateCapture`, `captureToProfile`, `replayCapture`) and
  `simulator/capture-cli.mjs import|replay`; `examples/custom-device/capture.json` demonstrates
  converting captured scan/read traffic into a DeviceProfile draft and replaying it.
- **SDK coverage and compatibility self-check** — `sdk-coverage.json` and `docs/sdk-coverage.md`
  list supported, unsupported/local-only iOS/Android APIs and Hook limits;
  `scripts/sdk-selfcheck.mjs` scans host-app sources and reports `supported` / `unsupported` /
  `unknown` usage with integration hints.
- **Real-device acceptance kit** — `docs/real-device-acceptance.md` defines the target-App/device
  matrix, preflight, steps, evidence and record templates, and `scripts/real-device-preflight.mjs`
  performs a read-only readiness check. Four Demo smoke runs passed on an iPhone 16 on 2026-12-23.
  [Acceptance results and scope](protocol/ACCEPTANCE.md#iphone-16-demo)
- **Release packaging** — `ble2wifi-simulator` can be packed for npm with `npm pack` and exposes
  the `ble2wifi-serve-profile` and `ble2wifi-capture` CLIs; the Electron app keeps `private: true`
  and packages with `npm run package`; Android POMs and the CocoaPod publish full metadata.
- **Android automated verification** — 28 JVM tests (JUnit 4, Robolectric 4.14.1, OkHttp
  MockWebServer) cover ScanRecord synthesis/Parcelable, BridgeSocket timeout isolation, GATT
  scan/read/write/chunking/queue/status/pair/CCCD flows and API compatibility; `scripts/android-api-diff.mjs`
  checks all 308 public members across the 9 Hook-remapped android-35 classes (0 missing, 0 conflicts);
  `scripts/android-smoke.mjs` drives fixtures/APK/reverse/logcat and passed GenericSmoke (41 checks),
  GattStatusSmoke (9 checks) and legacy Echo on a temporary API 35 AVD. CI adds JVM/API-audit steps
  and an Android emulator job.
- **Release and hygiene tooling** — `scripts/package-smoke.mjs` installs the packed tarball in a
  clean project and exercises both bins and the JS API; `scripts/release-check.mjs` now verifies
  legal payload copies, community files, stale tags, documentation privacy and local-path leaks;
  `CODE_OF_CONDUCT.md`, `SUPPORT.md`, `RELEASING.md`, issue/PR templates and `CODEOWNERS` added.
- **English-first UI internationalization** — the Electron workbench defaults to English and
  exposes an **English / 简体中文** masthead switch backed by a 566-key catalog in `electron/ui/i18n.js`.
  Switching re-renders static, dynamic, dialog and feedback copy immediately, updates `<html lang>`,
  `document.title` and the native window title, and persists in `localStorage` under
  `ble2wifi.ui.language`; invalid/missing values fall back to English. Playwright covers the fresh
  English default, live switching, reload persistence (5 browser specs) and native language/dialog/
  restart persistence (4 specs): `npm run test:ui` now passes **50 tests**.
- **Runtime CLI/backend internationalization** — simulator CLIs (`serve-profile.mjs`, `capture-cli.mjs`),
  the Electron backend/native dialogs, `scripts/check.mjs`, `scripts/real-device-preflight.mjs` and
  `scripts/sdk-selfcheck.mjs` default to English and switch with `--lang zh-CN` / `BLE2WIFI_LANG=zh-CN`.
  Catalogs cover 622 simulator source phrases + 69 templates, 110 Electron entries + 18 templates and
  528 script entries; translated boundary errors keep codes/status fields. The Electron UI syncs the
  backend through preload `setLanguage` IPC, including already-visible warnings and native dialogs.
  Legacy Chinese assertions keep running through `test-locale.mjs` (`BLE2WIFI_LANG=zh-CN`), while new
  tests spawn clean child processes for the English default and Chinese switch: simulator **207/207**,
  Electron **89/89**, tools **19/19**, static check **105 JS files**, UI **50/50**. Test titles are English.
- **Data names and iOS Demo localization** — built-in device/profile/rule names, protocol preset names
  and all 55 schema descriptions are now English proper data names (not machine-translated from user
  data); examples were updated accordingly. The Swift/ObjC iOS Demo uses a shared embedded
  `DemoLocalization` en/zh-Hans dictionary (109 keys each) with English fallback, system-language
  selection and an in-app **Language / 语言** selector persisted under `BLE2WiFi.demo.language`.
- **Bilingual documentation tree** — `README.md`, `docs/*.md`, `protocol/*.md`, platform READMEs and
  example READMEs are English by default, each with a full `*.zh-CN.md` translation and a language
  switcher at the top (23 English/Chinese pairs; relative links validated). `README.zh-CN.md`
  holds the Chinese overview and the legacy `README.en.md` URL redirects to `README.md`.
- **English code comments** — remaining Chinese comments in simulator, Electron, scripts and examples
  were translated; a source-wide audit found no Chinese comments outside localized UI catalogs and
  user-facing/test string literals.

### Changed

- `simulator/package.json` now publishes only runtime modules, packs, fixtures, schema and the
  CLIs (tests and repo-only verification scripts are excluded).
- Package, Podspec and Gradle POM metadata link to the public GitHub repository.
- Documentation indexes updated for Pack loading, capture format, SDK coverage and physical-device acceptance.
- Contributor, support and release guides describe English-primary docs, matching `.zh-CN.md`
  updates and the UI i18n rules; documentation links, anchors and release checks follow the new
  bilingual layout (release check now 35 checks without a tag, 36 with `--tag v0.1.1`).
- `ble2wifi-simulator` tarballs now include `LICENSE`, `NOTICE` and `THIRD_PARTY_NOTICES.md`;
  the Android runtime AAR bundles the same files under `assets/licenses/` (AGP strips
  `META-INF/LICENSE`/`NOTICE` from `classes.jar`), and the Hook JAR carries them under `META-INF/`.
  Version bumped to `0.1.1`.
- CI now runs root tooling/examples/package smoke, builds both iOS Demos for the Simulator, runs
  Android JVM tests and the Android API audit, and the release workflow checks packaged legal files.
- CocoaPods git-tag install was verified from a clean temp Podfile against the local `v0.1.1`
  tag (`BLE2WiFi (0.1.1)`); CI sets a UTF-8 locale for `pod install` to avoid a Ruby 3.4/
  CocoaPods 1.16 minimal-locale normalization error.

### Fixed

- **Simulator chunked writes**: a non-final fragment that pushes cumulative bytes over
  `writeLimit` is rejected immediately with `0x0D` and pending fragments are discarded, instead of
  accepting over-limit pending bytes until `final` and allowing unbounded buffering.
- **Simulator loopback CLI**: `--host localhost` and `--host ::1` no longer demand a LAN Bearer
  token, and IPv6 endpoints print as valid `ws://[::1]:port/ble` URLs.
- **Capture replay URL**: scheme-less hostnames such as `localhost:8765` and `devbox.local:8765`
  now receive the documented default `ws://` prefix instead of being rejected as unknown schemes.
- **Per-request timeouts**: iOS and Android transport timeouts fail only the overdue request;
  they no longer close the WebSocket or drop unrelated links and queued requests.
- **Android compatibility**: Hook-remapped classes expose the full android-35 public API surface
  (missing `ScanRecord` raw bytes/AD map/constants and Adapter/Device/Gatt members filled in;
  unsupported classic/legacy APIs throw a clear `UnsupportedOperationException`);
  `setCharacteristicNotification` is local-only and CCCD writes drive subscribe idempotently.
- **iOS Objective-C**: the Demo compatibility header now maps `CBDescriptor` to
  `BLE2WiFiDescriptor`, and both Swift and Objective-C Demos build for the iOS Simulator.

### Security

- Redacted personal names, email, Apple Team ID/certificate IDs, device UDIDs, CoreDevice IDs,
  provisioning-profile UUIDs, device names and LAN addresses from the tracked acceptance record;
  added automated Markdown email/signing-identity/UDID and hardcoded home-path checks. See
  [RELEASING.md](RELEASING.md) for the first-push history sanitation procedure.
- Sanitized all prior local Git commits: author/committer identity is now the project
  `BLE2WiFi contributors` identity, old unredacted document blobs in history were rewritten,
  the stale `v0.1.0` tag was removed, and original refs/objects were pruned. The release tag for
  this changelog is `v0.1.1`.
- Bundled Apache-2.0 `LICENSE`/`NOTICE`/third-party notices with npm and Android runtime/hook
  artifacts, and added a clean-install tarball smoke test.

## [0.1.0] - 2026-12-22

### Added

- **Electron workbench** — device library and universal device mode, legacy VCI project mode,
  mock rule management, request history, live traffic, manual notifications and state injection.
- **Generic BLE peripheral simulation** — `DeviceProfile v3` services/characteristics, dynamic
  values and expressions, periodic streams, write rules and triggers, per-link state, GATT status
  faults, descriptors and hooks, MTU-aware chunked writes, scan filters, broadcast extensions and
  multi-device operation.
- **Path A: JSON DeviceProfile onboarding** — `serve-profile.mjs` CLI (`--profile`, `--check`),
  the custom-device example, JSON Schema, device library import/export and the custom-protocol
  guide.
- **iOS SDK and Demo** — Core Bluetooth-compatible Swift API, Objective-C compatibility layer,
  CocoaPods/SwiftPM layouts, optional generic GATT capabilities and the Swift/ObjC Demo apps.
- **Android SDK and Demo** — Runtime AAR and `dev.ble2wifi.hook` Gradle plugin with the generic
  GATT API surface, bond broadcast approximation, GATT status mapping, MTU chunking, Demo app and
  generic smoke fixtures.
- **Verification** — Node simulator/Electron suites, Playwright UI + native Electron tests, Swift
  SDK tests with temporary simulators, Android build and emulator smoke checks, and the
  [acceptance record](protocol/ACCEPTANCE.md).

[0.1.1]: https://github.com/kim010010110110100101101101/ble2wifi/releases/tag/v0.1.1
[0.1.0]: https://github.com/kim010010110110100101101101/ble2wifi/releases/tag/v0.1.0
