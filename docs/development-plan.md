# BLE2WiFi development plan

> **English** | [简体中文](development-plan.zh-CN.md)

This plan starts from `v0.1.1` (`a5ef759`). The estimate assumes one primary maintainer and covers four milestones over eight weeks. Weeks are relative to kickoff, and target versions and dates depend on acceptance results. Arrange the pilot app, physical devices and signing access early. CI, packaging and the capture prototype can advance while the pilot is being prepared.

## Baseline

- Electron and the CLI share a WebSocket simulator. `DeviceProfile v3` describes GATT, device behavior, notifications and faults. The iOS and Android SDKs integrate with host apps, and a separate driver handles legacy VCI, ELM327 and ECU behavior. [Simulator entry point](../simulator/server.mjs) · [DeviceProfile v3](device-profile-v3.md)
- The baseline rerun passed 207 simulator tests, 89 Electron tests, 19 tooling tests and 36 release checks. The npm tarball installed in a clean directory. At the first GitHub CI review, Node, desktop UI and Android build jobs had passed, Swift was queued and Android emulator smoke had failed. The `v0.1.1` tag was public and the Release workflow had yet to record a run. [First CI run](https://github.com/kim010010110110100101101101/ble2wifi/actions/runs/51757741886) · [Release workflow](https://github.com/kim010010110110100101101101/ble2wifi/actions/workflows/release.yml)
- Four legacy Demo smoke runs passed on an iPhone 16. Physical Android devices, generic Profiles on physical iOS hardware and external host apps are the next acceptance targets. [Physical-device results](../protocol/ACCEPTANCE.md#iphone-16-demo)

## Milestones

| Milestone | Schedule | Target version | Delivery criteria |
| --- | --- | --- | --- |
| M1 · Installation and release | Weeks 1–2 | `v0.1.2` | Full CI passes and public artifacts install and run in clean environments. |
| M2 · Two-platform pilot | Weeks 2–4 | `v0.2.0` | Both mobile platforms complete the same business scenario with documented physical-device evidence. |
| M3 · Capture, replay and multi-device testing | Weeks 4–6 | `v0.3.0` | A pilot failure can replay in CI and multi-device manual notification and state isolation pass acceptance. |
| M4 · Stability and maintenance | Weeks 7–8 | Subsequent release | A repeatable stability baseline, one regression-covered refactor and a device-library recovery path are available. |

### M1 · Installation and release

| Task | Work | Acceptance criteria |
| --- | --- | --- |
| 01 · Fix Android emulator smoke in CI | Run `npm --prefix simulator ci` in the independent job. Collect fixture output, `adb logcat` and emulator status on failure. | A clean runner passes Generic 41 checks, GattStatus 9 checks and Legacy Echo. Failure logs identify dependency setup, emulator boot or app execution. |
| 02 · Complete the first full CI run | Verify the first Swift run and provide a common view of Node, desktop UI, Swift, Android build and Android emulator smoke results. | All five jobs pass on the same commit. Contributors can rerun the relevant commands from the docs. |
| 03 · Complete GitHub Release automation | Support manual runs for existing tags. Check out the selected tag, validate the version, and generate the npm tarball, an Android archive preserving the Maven layout, desktop archives and `SHA256SUMS`. | A selected tag can produce a draft release that maintainers can rerun and verify. Download, checksum and smoke tests pass in clean environments before publication. |
| 04 · Verify clean integration | Verify CLI and desktop setup, CocoaPods installation from a Git tag, and Runtime and Hook resolution from an independent Android project. Align the English and Chinese quick-start commands. | An external user can start a sample device and complete a read, write and notification using public source, artifacts and docs. |

The first PR focuses on task 01. In a clean Git snapshot, the Android fixture failed to start because `ws` was missing (`ERR_MODULE_NOT_FOUND`). Both fixtures started after installing simulator dependencies. A full cloud smoke run will verify the fix. [Android smoke job](../.github/workflows/ci.yml) · [Release guide](../RELEASING.md)

**Status (2026-12-25)**: tasks 01–04 are implemented on `chore/m1-installation-release` and recorded in the [M1 verification record](../protocol/ACCEPTANCE.md#m1-installation-and-release-verification-2026-12-25). The GitHub CI rerun that shows all five jobs on one commit, the `v0.1.2` version bump/tag and the draft release remain open until the branch can be pushed. [CI workflow](../.github/workflows/ci.yml) · [Release workflow](../.github/workflows/release.yml)

### M2 · Two-platform pilot

| Task | Work | Acceptance criteria |
| --- | --- | --- |
| 05 · Select the pilot | Choose a business app with source access and a Debug build. Prepare a physical iPhone, a physical Android device and the target Profile. Run `sdk-selfcheck` to identify the SDK calls the pilot needs. | Record the app build, device and OS, Profile version and expected business result. |
| 06 · Complete the core flow | Use the same Profile for both Debug builds. Verify scan filters, connect, discover, read, write, subscribe, notify, business readback and disconnect. Fix SDK gaps observed in the pilot and add regression coverage. | Each platform completes one full business flow on a physical device. Release builds use system BLE. |
| 07 · Verify recovery and stability | Cover permission recovery, simulator restart, network changes, foreground and background transitions, timeouts and reconnects. Exercise descriptors, indications, long writes and faults where the app uses them. | Both platforms complete a 30-minute run and 10 reconnects with consistent business results and redacted evidence. |
| 08 · Recheck legacy behavior | Rerun VCI, ELM327, ECU and Echo. Reflect pilot findings in the SDK coverage matrix, self-check rules and integration docs. | Generic and legacy regressions pass. Each test result identifies the build and device. |

While the external app is being prepared, run generic GATT scenarios on physical devices with the repository Demo. Record the app build and device for each acceptance result. [Physical-device acceptance matrix](real-device-acceptance.md) · [SDK coverage matrix](sdk-coverage.md)

### M3 · Capture, replay and multi-device testing

| Task | Work | Acceptance criteria |
| --- | --- | --- |
| 09 · Record one session | Capture requests, results and events at the WebSocket protocol boundary and associate them by session and request. Add start, stop, preview and export in Electron, with size limits and redaction. | A full session exports as `ble2wifi-capture/v1`. The UI explains when parallel operations exceed what v1 can express. |
| 10 · Add a replay regression | Reuse validation, the CLI and matching rules. Describe the initial state and report the failing step and differences between expected and actual values. | A pilot issue becomes a repeatable CI regression. Local and CI runs agree, and failures identify the relevant request or event. |
| 11 · Complete multi-device controls | Choose a manual notification target by device, connection and characteristic. Use `activeDevices` to show running devices in the library and disable save and delete on those devices. | With two devices sharing a characteristic UUID, a manual notification reaches only the selected connection. Target options refresh on disconnect and device state stays isolated. |
| 12 · Write the end-to-end guide | Provide an example covering Profile import, app integration, recording, CLI replay and CI setup. Include a redacted capture suitable for public distribution. | A user can reproduce the example failure and add the same replay command to their CI. |

The first recorder uses the v1 single-connection, ordered replay format. Concurrent timing problems observed in the pilot can inform the next format revision. [Capture format](capture-format.md) · [Existing notification routing](../electron/bridge.mjs)

### M4 · Stability and maintenance

| Task | Work | Acceptance criteria |
| --- | --- | --- |
| 13 · Establish a stability baseline | Use fixed scenarios for two devices, repeated reconnects, long writes and frequent notifications. Record response latency, memory, queue length and active connections. | Scenarios are repeatable. Pending requests, subscriptions and timers are cleaned up after disconnect. |
| 14 · Refactor an area that changes frequently | Add contract tests for request timeouts, disconnect cleanup and desktop device state. Extract one frequently changed responsibility from `BridgeBle.java`, `device.mjs` or `bridge.mjs`. | Automated checks cover SDK callbacks, WebSocket frame shape and legacy behavior before and after the refactor. |
| 15 · Improve device-library recovery | Keep atomic writes and add per-entry diagnostics and recovery. Identify invalid Profiles and error paths, and allow export of valid entries. | A test fixture with a damaged entry can be recovered. The original file remains recoverable and other entries can be reimported. |
| 16 · Expand distribution | Prioritize native Windows or macOS startup checks and packaging based on pilot demand. Sequence npm, Maven Central and CocoaPods distribution based on external integration needs. | Every new distribution channel passes a clean installation and launch check and provides traceable versions and artifacts. |

## Acceptance and follow-up priorities

- **Release** requires full CI, agreement between tag and version, and clean-install evidence. Record the commit, workflow and artifact locations.
- **Pilot acceptance** requires physical-device business results, recovery and redacted evidence. Pair each SDK behavior fix with a repeatable regression.
- **Product extensions** follow pilot needs. Prioritize structured forms when users frequently edit notification streams and write rules. Verify `wss://` deployment if cross-network collaboration becomes a requirement. Design explicit trust and reauthorization if repeated Pack imports impede work. [Pack loading contract](../examples/hooks-pack/README.md)

At kickoff, fix the Android smoke dependency, arrange devices for both platforms and prepare the target business Profile in parallel. The first verifiable deliverable is a complete Android smoke pass on GitHub.
