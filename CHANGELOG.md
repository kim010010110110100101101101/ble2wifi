# Changelog

All notable changes to BLE2WiFi are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses semantic versioning.
Dates are in UTC+8 (Asia/Shanghai).

## [Unreleased]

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
  performs a read-only readiness check. Measured results (2026-12-23) are recorded in
  `docs/real-device-acceptance-results.md`: iOS device Demo smoke passed on an iPhone 16, while
  Android-device and external target-App acceptance remain blocked (no such hardware/App available).
- **Release packaging** — `ble2wifi-simulator` can be packed for npm with `npm pack` and exposes
  the `ble2wifi-serve-profile` and `ble2wifi-capture` CLIs; the Electron app keeps `private: true`
  and packages with `npm run package`; Android POMs and the CocoaPod publish full metadata.

### Changed

- `simulator/package.json` now publishes only runtime modules, packs, fixtures, schema and the
  CLIs (tests and repo-only verification scripts are excluded).
- Package, Podspec, Gradle POM and workflow metadata use the assumed canonical repository
  `https://github.com/ble2wifi/ble2wifi`; update these URLs if the repository moves.
- Documentation indexes updated for `docs/hooks-and-packs.md`, `docs/capture-format.md`,
  `docs/sdk-coverage.md`, `docs/real-device-acceptance.md` and the open-source readiness plan.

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

[Unreleased]: https://github.com/ble2wifi/ble2wifi/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/ble2wifi/ble2wifi/releases/tag/v0.1.0
