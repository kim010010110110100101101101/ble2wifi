# Open-source readiness checklist (2026-12-23)

> **English** | [简体中文](open-source-readiness-plan.zh-CN.md)

> **Language note (current runtime)**: CLI tools and scripts (`serve-profile`, `capture-cli`, `sdk-selfcheck`, `real-device-preflight`, etc.) output English by default; pass `--lang zh-CN` or set `BLE2WIFI_LANG=zh-CN` for Simplified Chinese (built-in data names stay English). Electron and the iOS Demo default to English with in-app Chinese switching. All counts and status below remain the 2026-12-23 historical record.

Based on the previous review's conclusions, implement item by item in the following order:

1. **hooks/Pack loading entry points (Electron + CLI)**
2. **Generic capture import / replay**
3. **SDK gap list and compatibility self-check**
4. **Real target App / hardware acceptance**
5. **LICENSE, CI, formal package publishing, English README**

## 1. hooks/Pack loading entry points

- Pack module contract: ESM default export `{ id?, name?, description?, category?, profile, hooks? }`; `profile.id` is the device ID; `hooks` supports `onConnect/onSubscribe/onWrite/onRead/onDisconnect/onDescriptorRead/onDescriptorWrite`.
- `simulator/pack-loader.mjs`: `loadPackFile(path)` dynamically imports and validates the profile/hooks; error messages include the file path.
- CLI: `serve-profile.mjs` adds repeatable `--pack <file.mjs>`, usable together with `--profile`; with multiple devices each device keeps its own hooks; `--check` validates Packs; output includes the hooks count.
- server: `startSimulator({devices:[{profile,hooks}, ...]})` gives each device independent hooks (does not change the existing `device`/`devices` behavior).
- Electron: the device library loads external Packs (file picker/import); a Pack appears in the device library and can be started, with its hooks effective at runtime; it can be loaded for this session or persisted to the library directory; hooks are not serialized into `devices.json`.
- Tests: pack-loader, CLI `--pack` (including hooks taking effect), Electron bridge/UI entry points.

## 2. Generic capture import / replay

- Define the `ble2wifi-capture/v1` JSON format (`format`, `version`, `name`, `peripheral?`, `steps[]`, each step `{op, fields?, result?, events?}`); does not include real BLE HCI capture parsing (boundary documented).
- `simulator/capture.mjs`: `validateCapture`, `captureToProfile` (generates a compilable DeviceProfile draft from scan/discover/read results: GATT skeleton, properties, values, descriptors), `replayCapture` (replays steps and compares results/events).
- CLI: `simulator/capture-cli.mjs import|replay`; root scripts `npm run capture:import -- ...`, `npm run capture:replay -- ...`; example `examples/custom-device/capture.json`.
- Electron (optional but prioritized): the device library's "Import capture" button turns a capture into a Profile draft; or provide a reusable backend action.
- Tests: capture validation, import-generated profile compiles, example replay passes, invalid captures report errors.

## 3. SDK gap list and compatibility self-check

- `docs/sdk-coverage.md` + `sdk-coverage.json`: iOS/Android supported APIs/callbacks/constants, explicitly unsupported items / local-mock-only items / items without an event source, and Hook scope limits.
- `scripts/sdk-selfcheck.mjs`: scans host App source files (Android Java/Kotlin, iOS Swift/ObjC) and reports supported / unsupported / unknown BLE API usage against the manifest; optional `--json`; supports `--platform`, `--path`; the exit code can indicate whether unsupported items exist.
- Include integration checks (Android `dev.ble2wifi.hook` / `ble2wifi.packages`; iOS Pod/import hints) and docs.
- Tests: fixture scanning (supported/unsupported/unknown), root script `npm run selfcheck:sdk -- ...`; trial run against a Demo App.

## 4. Real target App / hardware acceptance

- `docs/real-device-acceptance.md`: real-device/target-App acceptance matrix, steps, evidence collection, pass criteria, record template; clearly state what the current environment can and cannot do.
- `scripts/real-device-preflight.mjs`: detects adb devices, iOS devices/signing/simulators, build artifacts, ports, etc., and outputs a readiness report.
- The current environment has only an iOS physical device (visible via `xcrun devicectl`) and iOS simulators; there is no Android physical device and no external real target App. If feasible, only perform iOS Demo device/simulator validation; otherwise record blocked truthfully and do not fake a pass.
- Goal: deliver an executable acceptance checklist + preflight tool + environment measurement record; mark real hardware acceptance results truthfully.

## 5. LICENSE, CI, formal package publishing, English README

- `LICENSE` (Apache-2.0), `NOTICE`, `THIRD_PARTY_NOTICES.md`; complete license/repository/description/author metadata in packages/Podspec/Maven.
- `README.en.md` as the English main document; the root README adds a language switcher and open-source sections.
- `.github/workflows/ci.yml`: Node (simulator/electron/check/UI), Swift, Android build; `.github/workflows/release.yml`: tag-triggered build/packaging/Release draft (no actual publishing without credentials).
- Formal packages: `simulator` can `npm pack`; Electron can package; Podspec metadata complete; Android Maven POM metadata complete; provide `scripts/release-check.mjs` validation; generate release artifacts locally and verify their contents.
- No git remote / no registry credentials: cannot actually push / npm publish / Maven Central publish; deliver publishable configuration and local package validation, and state this clearly in the report.

## Acceptance (completed 2026-12-23)

- [x] 1 Pack loading: CLI `--pack` (including hooks / multi-device / symlink bin), `pack-loader`, Electron device library Pack import + read-only/session-scoped/hooks effective; `examples/hooks-pack` 6 checks.
- [x] 2 Capture import/replay: `ble2wifi-capture/v1`, `captureToProfile`, `replayCapture`, CLI, example capture, Electron import capture draft; 30 tests.
- [x] 3 SDK coverage/selfcheck: `sdk-coverage.json` + `docs/sdk-coverage.md` + `scripts/sdk-selfcheck.mjs` (126 rules) + 11 tests; Demo 210 supported / 21 localOnly / 0 unsupported / 0 unknown.
- [x] 4 Real device acceptance: 37-case manual + `real-device-preflight.mjs` + measurement record; 4 Demo smoke PASS on iPhone 16; real target App / Android physical device BLOCKED (recorded truthfully, not faked).
- [x] 5 Release readiness: Apache-2.0 LICENSE/NOTICE, README.en, CI/release workflows, package/Podspec/Gradle metadata, release-check 25 PASS, local npm pack/Electron package/pod lint/Gradle build verification; not pushed/published (no remote/credentials).
- [x] Full test run: simulator 191, Electron 79, UI 41, Swift 13 (324 total), tools 11, check 80 JS; Android this round: Gradle build only (emulator smoke not re-run; refer to the previous round's 41+9+Echo).

## Final results summary

- New/updated tests: simulator 151→191 (+40), Electron 75→79 (+4), UI 37→41 (+4), tools +11; all passing.
- Delivered documentation: `docs/hooks-and-packs.md`, `docs/capture-format.md`, `docs/sdk-coverage.md`, `docs/real-device-acceptance.md`, `docs/real-device-acceptance-results.md`, `README.en.md`, `CONTRIBUTING.md`, `SECURITY.md`, `CHANGELOG.md`.
- Still require remote access / credentials / manual action: GitHub remote/push/tag, real GitHub Actions, npm publish, Maven remote, pod trunk push; external real target App and Android physical device acceptance.
- The repository URL is currently assumed to be `https://github.com/ble2wifi/ble2wifi`; replace it consistently if the actual URL differs.

## Independent review fixes (round4-reviewer)

- P1: fixed two stale statements in `docs/capture-format.md` that said "Electron UI does not provide capture import"; added `window.confirm` before Pack import (warning that the main process executes arbitrary Node code); added the root `BLE2WiFi.podspec` symlink and verified `pod install` successfully in a temporary git-tag repository (`scripts/release-check.mjs` adds a root podspec assertion).
- P2: `serve-profile --check` now validates duplicate deviceId/address (+1 test, simulator 191); copying a Pack warns "only the profile is copied, not hooks"; docs state that hooks must be synced; added `simulator/README.md` (inside the npm package); `--check` summary changed to `Profile / Pack 校验通过` (recorded when output was Chinese; current default is `Profile / Pack validation passed (N)`, while `--lang zh-CN` or `BLE2WIFI_LANG=zh-CN` yields `Profile / Pack 校验通过（N 个）。`).
- Left unhandled/kept: `pelican-bicycle.html` is an unrelated untracked file and was not committed; real target App / Android physical device remain BLOCKED; no remote/credentials, so nothing was actually published.

## Round 5 fixes following the open-source review (later on 2026-12-23)

- **Fixed**: simulator fragmented-write cumulative limit and pending cleanup; `--host localhost/::1` and IPv6 endpoints; capture replay omitting the host name in `ws://`; iOS/Android single-request timeout now fails only that request; ObjC `CBDescriptor` mapping and Simulator Demo build; Android 28 JVM tests, 308/308 API surface audit, emulator smoke driver and CI integration; legal files inside npm tarball/AAR/Hook JAR and clean-install smoke tests; release check added tag vs HEAD/tree verification, PII/local-path scan; acceptance docs redacted real names/emails/Team ID/certificate ID/UDID/provisioning-profile UUID/device name/IP; added Code of Conduct, Support, Issue/PR templates, CODEOWNERS, RELEASING guide and CI gates; version raised to `0.1.1`, expired `v0.1.0` tag removed and replaced by `v0.1.1`.
- **Git history/tag handled**: the author/committer of 15 existing commits was rewritten to the project identity; old unredacted records in history were replaced, and old refs/original and objects were cleaned up; the expired `v0.1.0` tag was deleted, and the release fix uses the `v0.1.1` tag (local only, not pushed).
- **Still requires external conditions/follow-ups**: real GitHub repository URL, remote, push, Actions actual runs, npm/Maven/Pod publishing and signing credentials; real target App + Android physical device acceptance; Windows native e2e and installer/English UI/core documentation translation; capture auto-recording, graphical behavior editing, Pack persistence strategy and other product enhancements.
