# Path A integration plan: self-service JSON DeviceProfile onboarding

> **English** | [简体中文](path-a-json-deviceprofile-plan.zh-CN.md)

> **CLI language**: `serve-profile` outputs English by default; pass `--lang zh-CN` or set `BLE2WIFI_LANG=zh-CN` for Simplified Chinese. Built-in example and Profile names (e.g. `Custom Sensor (JSON Example)`) stay as stored English data.

Date: 2026-12-22. Basis: the previous review selected **Path A: JSON DeviceProfile** as the main path for users to onboard their own BLE protocol. The goal is to turn the "write a JSON → validate → start → App/WS integration" chain into an out-of-the-box self-service experience; hooks/Packs remain available as the advanced path.

## Scope

1. **Complete example**: `examples/custom-device/device-profile.json` (custom temperature/humidity sensor: multiple characteristics, dynamic reads, streams, write rules, linkState, descriptors, advertising extensions, MTU) + `examples/custom-device/README.md` + dependency-free WS smoke test `smoke.mjs`.
2. **Headless CLI**: `simulator/serve-profile.mjs`, supporting `--profile` (repeatable = multiple devices), positional arguments, `--host`, `--port 0`, `--token`, `--check`, `--help`; a LAN listener without a token generates and prints one automatically; startup output includes `Endpoint:`/`Device:` lines. Root scripts `npm run serve` / `npm run example:custom-device`.
3. **Full backend validation entry point**: the Electron device library's "Validate JSON" is upgraded from basic frontend validation to calling `bridge.validateDevice(profile)` (`compileDeviceProfile`), returning the service/characteristic counts and showing compilation errors; it neither saves nor changes the draft. `actions`/`preload`/`e2e shim` pass it through.
4. **Onboarding documentation**: add `docs/custom-protocol-guide.md` (use cases, 5-minute steps, Profile authoring, CLI, common pitfalls, App integration links); update entry points/contradictions/anchors in README, DeviceProfile, and Android/iOS docs; add `docs/path-a-json-deviceprofile-plan.md`.
5. **Tests**: `simulator/serve-profile.test.mjs` (argument parsing, --check, single/multi-device WS, LAN token); `electron/e2e/devices.spec.mjs` gains backend semantic validation cases; update native preload assertions; example smoke 14 checks; git commit after full regression.

## CLI contract

```
node simulator/serve-profile.mjs --profile a.json [--profile b.json ...] [--host 127.0.0.1] [--port 8765] [--token T] [--check]
```

- Without `--port`, the default is 8765; `--port 0` picks a random port and prints the actual `Endpoint: ws://<host>:<port>/ble`.
- Without `--host`, the default is 127.0.0.1; a non-loopback host without a token → generate one automatically and print `Bearer token: ...`.
- One profile uses `startSimulator({device})`; multiple profiles use `startSimulator({devices})`.
- Validation failure / unreadable file / invalid JSON → a clear message on stderr, exit 1; argument errors → usage, exit 2; `--check` success prints `OK <id> — <name> (N services / M characteristics)` and `Profile / Pack validation passed (N).` in the current English default; `--lang zh-CN` or `BLE2WIFI_LANG=zh-CN` prints `OK <id> — <name>（N 个服务 / M 个特征）` and `Profile / Pack 校验通过（N 个）。` (the `<name>` data name stays English, e.g. `Custom Sensor (JSON Example)`).

## Example Profile contract

- `custom.sensor-demo`: FFE0/FFE1 read+notify (telemetry `01 TT HH SEQ`, 2901 descriptor), FFE0/FFE2 write+writeWithoutResponse (`01 TT`/`02 HH`/`03`), FFE0/FFE3 read (`TT HH`).
- state: temperature=24, humidity=55, sequence=0; linkState: connections=0.
- stream: telemetry, 500ms, started by subscribe, `set sequence add1 mod256`, value 4 bytes.
- rules: connect counter; writes 01/02 set state + notify FFE1; write 03 resets sequence.
- options: mtu=64, maxWriteLength=64; advertising manufacturerData=3412A0B0, serviceData FFE0:01, txPower=-4.
- The example must pass `compileProfile` and JSON Schema validation (covered by CLI --check and e2e).

## Acceptance (completed 2026-12-22)

- [x] simulator npm test → **151 / 151** (including 5 serve-profile CLI tests)
- [x] electron npm test → **75 / 75**; test:ui → **37 / 37** (project 25 + devices 7 + multi 2 + native Electron 3)
- [x] Swift test:ios → **13 / 13**
- [x] Android build + GenericSmoke **41 checks** + GattStatus **9 checks** + legacy Echo PASS
- [x] `npm run check` (75 JS + ESLint 0 warnings in both packages); `npm run check:tests` (151 + 75)
- [x] `npm run example:custom-device` → **14 checks PASS**
- [x] git commit

## Change list

- `examples/custom-device/{device-profile.json,README.md,smoke.mjs}` (new example, docs, 14-check WS smoke)
- `simulator/serve-profile.mjs` (CLI) + `simulator/serve-profile.test.mjs` (5 tests)
- `simulator/package.json` / root `package.json` (serve / example scripts)
- `electron/bridge.mjs` `validateDevice` + `electron/actions.mjs` + `electron/preload.cjs` + `electron/ui/devices.js` validation button moved to the backend
- `electron/device-bridge.test.mjs` (1 validateDevice test), `electron/e2e/devices.spec.mjs` (1 semantic-validation test), `electron/e2e/electron-native.spec.mjs` (preload assertions)
- `docs/custom-protocol-guide.md` (new tutorial), `docs/path-a-json-deviceprofile-plan.md` (this plan)
- README / DeviceProfile / protocol / ACCEPTANCE / electron / android / ios docs updated; fixed stale wording and the Android anchor (`#generic-gatt`)

## Boundaries (still retained after Path A)

- Real RF/SMP/system pairing/real ATT segmentation are still not simulated; CRC/encryption/complex scripting requires JS hooks/Packs (the Electron device library currently loads only JSON Profiles, not hooks).
- No graphical behavior editor; with multiple devices, manual notification UI is disabled; the device library page's run lock only visually greys out the first device.
- No generic capture import/replay; large files were not split; no TypeScript/JSDoc typecheck; Windows/Linux native e2e not verified.
