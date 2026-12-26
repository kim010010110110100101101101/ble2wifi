# BLE2WiFi · BLE Peripheral Simulator & Workbench

**English** | [简体中文](README.zh-CN.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md)

BLE2WiFi lets you develop and test BLE/GATT app code without real hardware. An Electron desktop
workbench (or a headless Node.js CLI) exposes simulated BLE peripherals over WebSocket; iOS and
Android apps connect to them through the bundled SDK/Hook, which redirect CoreBluetooth / Android
BLE calls to the simulator. A native WS client can also use the [protocol v1](protocol/README.md)
directly.

## Interface and documentation language

- **Desktop UI**: English is the default on first launch. Use the **English / 简体中文** selector in the top bar to switch the whole workbench instantly; the choice is saved in `localStorage` under `ble2wifi.ui.language` and restored at the next launch, without restarting the listener.
- **CLI and backend diagnostics**: Simulator CLIs (`serve-profile.mjs`, `capture-cli.mjs`), the Electron backend/native dialogs, `scripts/check.mjs`, `scripts/real-device-preflight.mjs` and `scripts/sdk-selfcheck.mjs` default to English. Pass `--lang zh-CN` (or `--lang=zh-CN`) to a CLI, or set `BLE2WIFI_LANG=zh-CN`, for Chinese diagnostics. Switching the desktop UI language also switches the Electron backend diagnostics/dialogs through the preload `setLanguage` IPC. Built-in device/profile/rule names are English proper data names and are not machine-translated.
- **iOS Demo**: The Swift/ObjC demos default to English and choose Chinese when the system prefers `zh-*`; the navigation-bar **Language / 语言** button selects English, 简体中文 or Follow System and persists the choice under `BLE2WiFi.demo.language`.
- **Documentation**: English files at the normal paths are the primary version. Every guide has a Chinese translation alongside it (`*.zh-CN.md`) with a language switcher at the top; the Chinese README is [README.zh-CN.md](README.zh-CN.md). The old `README.en.md` URL redirects to this page.

## Features

- **Universal BLE peripheral simulation** — describe services, characteristics, values, periodic
  notifications, write rules, per-link state, GATT faults, MTU/chunked writes, descriptors, scan
  filters and broadcast extensions with a `DeviceProfile v3` JSON document. Run several devices at
  once.
- **Path A: JSON-only onboarding** — validate and launch a device from the CLI, or import the same
  JSON into the desktop device library, without writing code. See the
  [custom protocol guide](examples/custom-device/README.md).
- **Desktop workbench** — device library (built-in templates, copy/edit, JSON import/export,
  session-scoped trusted Pack import), manual notifications, state injection, mock rules, request
  history and live traffic in an Electron UI. See the [Electron guide](electron/README.md).
- **iOS SDK** — Core Bluetooth-compatible Swift API plus an Objective-C compatibility layer.
  Supports discovery, read/write, notify/indicate, descriptors, pairing, MTU-aware chunked writes
  and GATT status codes. CocoaPods and Swift Package layouts. See the [iOS guide](ios/README.md).
- **Android SDK** — Runtime AAR plus a Gradle hook plugin (`dev.ble2wifi.hook`) that rewrites
  Android BLE calls in selected packages to the simulator. See the [Android guide](android/README.md).
- **Legacy VCI / diagnostic packs** — project-protocol modes and pack types for Thinkcar, ECU
  and ELM327 scenarios remain available alongside the universal device mode.
- **Headless CLI and trusted Packs** — run Profiles and trusted ESM Pack modules with JS hooks from
  `serve-profile.mjs`; import recorded sessions as Profile drafts or replay them with
  `capture-cli.mjs`; an example WS smoke client needs no dependencies.

## Quick start

Requirements: Node.js **22.12+** and npm. Building the SDK demos additionally needs Xcode
(iOS) or JDK 17 + Android SDK 35 (Android).

```sh
git clone https://github.com/kim010010110110100101101101/ble2wifi.git
cd ble2wifi

# Desktop workbench (installs the local simulator into electron/node_modules)
npm --prefix simulator ci
npm --prefix electron ci
npm --prefix electron start

# Headless: validate and serve the example JSON DeviceProfile
npm run serve -- --check --profile examples/custom-device/device-profile.json
npm run serve -- --profile examples/custom-device/device-profile.json

# Dependency-free WS smoke test of that example (starts a temporary server)
npm run example:custom-device
```

The default endpoint is `ws://127.0.0.1:8765/ble`. In the workbench, open **Device Library** to
edit or import a device, then pick **Universal device simulation** in the Live workbench and
start listening. For a LAN or device-farm setup, pass `--host 0.0.0.0`; the CLI generates a Bearer
token and prints it when the listen address is not loopback.

## Path A: JSON DeviceProfile and CLI

A profile describes the peripheral (name, address, RSSI), its GATT tree, state and behavior:

```json
{
  "schemaVersion": 3,
  "id": "custom.my-device",
  "name": "My Device",
  "peripheral": { "deviceId": "11111111-2222-4333-8444-555555555555", "address": "02:00:00:00:00:B1", "name": "My-Device" },
  "gatt": {
    "services": [{
      "uuid": "FFE0",
      "characteristics": [
        { "uuid": "FFE1", "properties": ["read", "notify"], "value": "00" },
        { "uuid": "FFE2", "properties": ["write"], "value": "00" }
      ]
    }]
  },
  "state": { "level": 0 },
  "behavior": { "streams": [], "rules": [] }
}
```

The runnable [custom-device example](examples/custom-device/README.md) adds periodic telemetry,
write-triggered state updates, a 2901 descriptor, broadcast data and a 64-byte MTU. Start from it,
replace the UUIDs and values, then validate with `--check`.

### CLI reference

```sh
node simulator/serve-profile.mjs --profile <file.json> [--profile <file.json> ...]
node simulator/serve-profile.mjs --pack <file.mjs> [--pack <file.mjs> ...]
node simulator/serve-profile.mjs --profile <file.json> --pack <file.mjs>
node simulator/serve-profile.mjs --check --profile <file.json>
```

| Option | Meaning |
| --- | --- |
| `--profile <file>` | JSON DeviceProfile; repeatable for multiple devices (positional files also work) |
| `--pack <file.mjs>` | Trusted Pack module (ESM default export `{ profile, hooks }`); repeatable, may be mixed with `--profile` |
| `--host <address>` | Listen address, default `127.0.0.1`; non-loopback listeners require a token |
| `--port <number>` | Listen port, default `8765`; `0` picks a free port |
| `--token <token>` | Bearer token; auto-generated and printed for non-loopback listens when omitted |
| `--check` | Parse and fully compile Profiles/Packs without starting a server |
| `--help`, `-h` | Show usage |

Installed from npm, the CLI is `ble2wifi-serve-profile`; the package also ships `ble2wifi-capture`.
For the language reference (ValueSpec expressions, streams/rules, `linkState`, faults, descriptors,
MTU and hooks) see [DeviceProfile v3](docs/device-profile-v3.md) and the
[JSON Schema](simulator/device-profile-v3.schema.json); Pack details are in
[Hooks and Packs](examples/hooks-pack/README.md). Packs execute local JavaScript with full Node.js
privileges: only load files you trust. Protocols needing CRC, encryption or arbitrary state
machines should use Packs instead of the JSON DSL.

### Capture import and replay

Recorded `ble2wifi-capture/v1` sessions (a transcription of WS v1 traffic, not HCI/btsnoop) can
be replayed or turned into a DeviceProfile draft:

```sh
npm run capture:import -- --capture examples/custom-device/capture.json --out /tmp/capture-profile.json
npm run capture:replay -- --capture examples/custom-device/capture.json --profile examples/custom-device/device-profile.json
```

The same CLI is `node simulator/capture-cli.mjs import|replay`, or `ble2wifi-capture` after npm install;
see the [capture format and CLI guide](docs/capture-format.md) for schema, matching rules and limits.

## Connecting apps

### iOS (CocoaPods)

Add the pod to a Debug configuration, then opt in through the Swift/Objective-C compatibility layer.
See the [iOS guide](ios/README.md) for the full hooking instructions and LAN permissions.

```ruby
# ios/demo/Podfile
pod 'BLE2WiFi', :path => '../sdk', :configurations => ['Debug']
```

Git-tag install also works: `pod 'BLE2WiFi', :git => 'https://github.com/kim010010110110100101101101/ble2wifi.git', :tag => 'v0.1.1', :configurations => ['Debug']` (root `BLE2WiFi.podspec` symlink; `:podspec => 'ios/sdk/BLE2WiFi.podspec'` also works). Not yet on CocoaPods trunk.

```swift
#if BLE2WIFI
import BLE2WiFi
#else
import CoreBluetooth
#endif

try BLE2WiFiConfiguration.configure(url: URL(string: "ws://127.0.0.1:8765/ble")!)
```

The iOS demo workspace and `npm --prefix simulator run test:ios` show end-to-end usage.
### Android (Gradle hook)

Publish the SDK to a Maven repository (the repo-local demo repo is created by
`./gradlew -p sdk publish`), then apply the hook plugin and runtime in a Debug variant:

```gradle
plugins { id 'dev.ble2wifi.hook' version '0.1.1' }
dependencies { debugImplementation 'dev.ble2wifi:runtime:0.1.1' }
```

Set `ble2wifi.packages=com.example.app.ble` in `gradle.properties` and call
`BridgeBle.configure(url, token, allowInsecure)` on the main thread before using BLE. The
[Android guide](android/README.md) covers repository setup, permitted package scopes, cleartext
and local-network permissions.

### Native WebSocket clients

Implement [protocol v1](protocol/README.md) over `ws://127.0.0.1:8765/ble`;
[examples/custom-device/smoke.mjs](examples/custom-device/smoke.mjs) is a minimal dependency-free
client. The simulator models the BLE Central / GATT Client side: scan, connect, discover, read,
write, subscribe and disconnect.

## Testing

All commands below run from the repository root unless noted. Tests use loopback ports and
temporary data, and do not touch normal desktop data.

| Command | Coverage | Requirements |
| --- | --- | --- |
| `(cd simulator && npm ci && npm run lint && npm test)` | Simulator core, protocol, DSL, schema, CLI, Packs, capture, multi-device, legacy packs + ESLint | Node 22 |
| `(cd electron && npm ci && npm run lint && npm test)` | Desktop backend, device library, Packs, bridge, validation, native WS + ESLint | Node 22 |
| `npm --prefix electron run test:ui` | Playwright: browser UI specs + native Electron IPC spec | Chromium (installed by Playwright); display / `xvfb-run` on Linux |
| `npm --prefix simulator run test:ios` | Swift SDK tests against temporary simulators | macOS + Xcode |
| `npm run check` | `node --check` for both Node packages + root scripts, plus ESLint for both packages | Node 22 |
| `npm run check:tests` | `npm run check` plus both Node unit-test suites | Node 22 |
| `npm run test:pack` | Pack the simulator tarball, install it into a clean temp project and exercise both bins + JS API (6 checks) | Node 22 |
| `npm run example:custom-device` | Dependency-free WS smoke of the example JSON profile | Node 22 |
| `npm run selfcheck:sdk -- --platform all --path ios/demo --path android/demo` | Host-app BLE API coverage scan (`supported` / `unsupported` / `unknown`) + integration hints | Node 22 |
| `node scripts/real-device-preflight.mjs` | Read-only real-device / target-App preflight (`--json`, `--strict`, `--target ios`) | Node 22 |
| `npm run test:tools && npm run example:hooks-pack` | Tooling tests (19: preflight, SDK self-check, i18n and check tests) and hooks/Pack WS smoke (6 checks) | Node 22 |
| `npm run android:test` | Android JVM tests: JUnit 4 + Robolectric + OkHttp MockWebServer (28 tests, incl. 12 transport tests) | JDK 17, Android SDK 35 |
| `npm run android:api-diff` | Hook-remapped `BridgeBle$*` public surface vs android-35 (308/308 covered, 0 missing/0 conflicts) | JDK 17, compiled Android classes |
| `npm run android:smoke -- --avd <new-avd> --create-avd` | Emulator smoke: Generic 41 checks, GattStatus 9 checks, legacy Echo; cleans its temp AVD | Android SDK emulator + image 35 |
| `npm run release:check` | Release readiness: license copies/docs/PII/home paths/tag/workflows + `npm pack` dry-run | Node 22 |
| `./gradlew -p sdk publish && ./gradlew -p demo assembleDebug` (in `android/`) | Android Runtime AAR, hook plugin + Demo APK | JDK 17, Android SDK 35 |

Android runtime behavior (generic GATT smoke 41 checks, GATT status smoke 9 checks, legacy Echo) is
exercised by `scripts/android-smoke.mjs` on an Android emulator or device; see
[android/README.md](android/README.md#generic-gatt). A local API 35 AVD run passed all three
scenarios. The first GitHub CI run passed the Node, UI, Swift and Android build jobs; its
`android-emulator` job failed because the fixtures could not load `ws` until the job installed
simulator dependencies. That job now runs `npm --prefix simulator ci` and uploads the
`android-emulator-diagnostics` artifact when it fails.
The iOS simulator smoke and real-device steps are covered in [ios/README.md](ios/README.md),
[protocol/ACCEPTANCE.md](protocol/ACCEPTANCE.md) and the [real-device acceptance guide](docs/real-device-acceptance.md).
CI runs Node/tooling/package smoke, Playwright/Chromium UI, Swift tests, iOS Simulator Demo builds,
Android Gradle/JVM/API-audit steps and an Android emulator smoke job; real hardware is not in CI.
Recorded 2026-12-23: iOS Demo smoke on a physical device passed; Android-device and external target-App acceptance remain blocked — see [results](protocol/ACCEPTANCE.md#iphone-16-demo).

### CI jobs

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs on pushes to `main`, pull requests and
manual dispatch. Five required jobs cover Node, UI, Swift, Android and the Android emulator;
`ci-summary` writes their results into one table in the run summary and fails unless all five
pass. To reproduce a job locally, run the matching commands from the table above:

| Job | Reproduce locally |
| --- | --- |
| `node` | `npm --prefix simulator ci && npm --prefix simulator run lint && npm --prefix simulator test`; `npm --prefix electron ci && npm --prefix electron run lint && npm --prefix electron test`; `npm run check`; `npm run test:tools`; `npm run example:custom-device`; `npm run example:hooks-pack`; `npm run test:pack`; `node scripts/release-check.mjs` |
| `ui` | `npm --prefix simulator ci && npm --prefix electron ci`; `(cd electron && npx playwright install chromium && npm run test:ui)` (prefix with `xvfb-run -a` on Linux without a display) |
| `swift` | `npm --prefix simulator ci`; `cd ios/sdk && xcrun swift build`; `npm --prefix simulator run test:ios`; `cd ios/demo && pod install`; then build both Demo schemes with `xcodebuild ... -sdk iphonesimulator CODE_SIGNING_ALLOWED=NO` as in the workflow |
| `android` | `cd android && ./gradlew --no-daemon -p sdk publish && ./gradlew --no-daemon -p demo assembleDebug && ./gradlew --no-daemon -p sdk :runtime:testReleaseUnitTest`; `node scripts/android-api-diff.mjs` |
| `android-emulator` | `npm --prefix simulator ci`; `node scripts/android-smoke.mjs --serial emulator-5554 --skip-build --diagnostics-dir smoke-diagnostics` on a running API 35 emulator (locally: `npm run android:smoke -- --avd <new-avd> --create-avd`) |

When the Android emulator smoke fails, the `android-emulator-diagnostics` artifact contains the
driver summary (`summary.json`), per-scenario fixture output and logcat, the emulator log and
`adb`/device state. The workflow also snapshots `adb devices`, logcat, `getprop` and
`dumpsys activity` after the emulator runner step.

## Capability boundaries

- BLE2WiFi simulates the app-facing BLE Central / GATT Client APIs wired through the SDK/Hook. It is
  not a radio/controller emulator: RF/HCI, SMP pairing UI, real link encryption, background BLE, HID/ANCS, audio and other system services are out of scope.
- ATT MTU is modelled, not negotiated: writes are split by the SDK using `offset`/`final`; it is not
  real GATT prepare/execute or an ATT MTU exchange. Android `requestMtu` updates the mock chunk
  threshold, and bond broadcasts are approximated through the hook receiver.
- LAN mode uses plain `ws://` with a Bearer token and no transport encryption. Use it only on an
  isolated test network; use `wss://` with a trusted certificate where transport security matters.
  iOS hosts need the local-network permission; Android 9+ debug builds need cleartext traffic
  allowed for `ws://` (Android 17+ also needs `ACCESS_LOCAL_NETWORK`).
- Packs and JS hooks are trusted local code executed with Node.js access; do not load untrusted
  Packs. Pack imports from the desktop device library are read-only and session-scoped; copy a Pack
  device to customise it. Capture import/replay only replays recorded WS sessions, not HCI traffic.
- The desktop app is tested primarily on macOS; native Electron e2e also runs under Xvfb on Linux CI.
  Windows is not validated. Legacy VCI modes keep their formats; the generic path uses `DeviceProfile v3`.

## Documentation

- [README.zh-CN.md](README.zh-CN.md) — complete Chinese README (English is the primary README)
- [DeviceProfile v3 reference](docs/device-profile-v3.md) · [JSON Schema](simulator/device-profile-v3.schema.json) — fields, ValueSpec, streams, rules, hooks, faults, MTU
- [Hooks and Packs](examples/hooks-pack/README.md) — Pack contract, CLI `--pack`, Electron device-library import
- [Capture format and CLI](docs/capture-format.md) — `ble2wifi-capture/v1` import, replay and JS API
- [WebSocket protocol v1](protocol/README.md) — messages and optional extension operations
- [Electron workbench](electron/README.md) — device library, modes, mock rules, packaging
- [iOS SDK and integration](ios/README.md) — CocoaPods, demo, LAN setup, Thinkcar host
- [Android SDK and integration](android/README.md) — Gradle hook, Demo, generic GATT capability list
- [SDK coverage matrix](docs/sdk-coverage.md) — supported/unsupported APIs, gaps and self-check rules (`sdk-coverage.json`, `scripts/sdk-selfcheck.mjs`)
- [Real-device acceptance](docs/real-device-acceptance.md) — matrix, steps and preflight
- [Custom device example](examples/custom-device/README.md) — JSON Profile tutorial and ready-to-import sensor
- [Acceptance record](protocol/ACCEPTANCE.md) — what has been verified and what is still out of scope
- [Development plan](docs/development-plan.md) — release milestones, physical-device acceptance and regression work
- [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Security policy](SECURITY.md)
- [Releasing guide](RELEASING.md) (sanitization, tag/version, registry and signing steps) · [Support](SUPPORT.md) · [Code of Conduct](CODE_OF_CONDUCT.md)

Release metadata and CI live in [`.github/workflows`](.github/workflows); run `node scripts/release-check.mjs` locally.

## Release status

Source and Git tags are available through this GitHub repository. A clean CocoaPods project
verified the `0.1.1` Git-tag installation. Maintainers can rebuild any existing `v*` tag from
**Actions → Release → Run workflow** (tag input); the workflow validates the tag, rebuilds and
verifies every archive, and creates or refreshes a draft release. See
[RELEASING.md](RELEASING.md) for packaging, registry publication and signing.

## License

BLE2WiFi is licensed under the **Apache License, Version 2.0**. Copyright 2026 BLE2WiFi
contributors. See [LICENSE](LICENSE), [NOTICE](NOTICE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
for third-party components (for example ws, Electron, Lucide, Playwright, ESLint, Ajv, OkHttp and
ASM). The iOS SDK has no third-party runtime dependencies.
