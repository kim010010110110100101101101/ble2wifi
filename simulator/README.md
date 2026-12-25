# ble2wifi-simulator

Headless BLE GATT peripheral simulator used by the BLE2WiFi Electron workbench, iOS/Android SDK tests and custom WebSocket clients. It exposes the `ble2wifi-serve-profile` and `ble2wifi-capture` CLIs.

## Install

```sh
npm install ble2wifi-simulator
# or from this monorepo:
cd simulator && npm ci
```

Node.js **22.12+** is required.

## CLI

```sh
# Validate / serve a JSON DeviceProfile v3
ble2wifi-serve-profile --check --profile device-profile.json
ble2wifi-serve-profile --profile device-profile.json --port 8765

# Serve one or more trusted Pack modules (with JS hooks)
ble2wifi-serve-profile --pack my-pack.mjs [--pack another-pack.mjs]

# Capture import / replay (ble2wifi-capture/v1)
ble2wifi-capture import --capture session.json --out profile-draft.json
ble2wifi-capture replay --capture session.json --profile device-profile.json
```

`--profile` is repeatable for multiple devices, `--host 0.0.0.0` is supported (a Bearer token is generated when omitted), loopback hosts (`127.0.0.1`, `localhost`, `::1`) need no token, and `--port 0` chooses a free port. Capture replay accepts `--url host:port` without a `ws://` prefix, including hostnames such as `localhost:8765`.

Detailed guides live in the repository:
[custom protocol guide](https://github.com/kim010010110110100101101101/ble2wifi/blob/main/examples/custom-device/README.md),
[hooks / Pack guide](https://github.com/kim010010110110100101101101/ble2wifi/blob/main/examples/hooks-pack/README.md),
[capture format](https://github.com/kim010010110110100101101101/ble2wifi/blob/main/docs/capture-format.md),
[DeviceProfile v3 reference](https://github.com/kim010010110110100101101101/ble2wifi/blob/main/docs/device-profile-v3.md)
and the [WS protocol](https://github.com/kim010010110110100101101101/ble2wifi/blob/main/protocol/README.md).

## Language

Runtime CLI and WebSocket diagnostics default to English. Set `BLE2WIFI_LANG=zh-CN` (or pass `--lang zh-CN`; `--lang` wins over the environment) to get the original Chinese messages; `--lang en` forces English. Help, validation/compile errors, `--check` results, capture import/replay output and WebSocket `result.error` values follow the selected language.

Built-in data names and descriptions (pack/profile names, the example JSON files, generated capture draft descriptions and the schema `description` fields) are English in both languages and are not translated. User-provided profile, capture and GATT payload data is never translated.

## Library entry points

- `server.mjs` — `startSimulator({ host, port, device | devices, bearerToken, ... })`
- `device.mjs` — `compileDevice({ profile, hooks })` and `createDeviceRuntime`
- `pack-loader.mjs` — `loadPackFile`, `loadPackSource`, `normalizePack`
- `capture.mjs` — `validateCapture`, `captureToProfile`, `replayCapture`
- `device-profile-v3.schema.json` — JSON Schema for DeviceProfile v3
- `packs/` — built-in heart-rate and UART Echo packs; `fixtures/` — SDK test fixtures

## Tests

```sh
npm test        # node --test (includes legacy + generic + CLI tests)
npm run lint    # ESLint
```

## License

Apache-2.0. Copyright 2026 BLE2WiFi contributors. The npm tarball bundles [LICENSE](LICENSE), [NOTICE](NOTICE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md); the same files live at the monorepo root.
