# Example: hooks Pack (Checksum)

> **English** | [简体中文](README.zh-CN.md)

> **CLI language**: `serve-profile` outputs English by default; pass `--lang zh-CN` or set `BLE2WIFI_LANG=zh-CN` for Simplified Chinese. The stored Pack name `Checksum Demo (hooks Pack)` stays in English.

This demonstrates the **Path B advanced entry point**: when the declarative DSL of a JSON DeviceProfile cannot express CRC/checksums or arbitrary scripts, load hooks through a trusted local Pack module.

- [`checksum-pack.mjs`](checksum-pack.mjs) — single-file Pack: writing arbitrary bytes to `FFE0/FFE2` makes `onWrite` compute `sum(bytes)` and notify `FFE0/FFE1` with `[first byte, running sum]`; `onRead` returns the latest result from state.
- [`smoke.mjs`](smoke.mjs) — dependency-free WS smoke test: automatically starts `serve-profile --pack` + 6 checks.

```sh
npm run serve -- --check --pack examples/hooks-pack/checksum-pack.mjs
npm run serve -- --pack examples/hooks-pack/checksum-pack.mjs
node examples/hooks-pack/smoke.mjs
```

Default English `--check` output: `OK custom.checksum-demo — Checksum Demo (hooks Pack) (1 service / 2 characteristics)[hooks: 2]` followed by `Profile / Pack validation passed (1).` With `--lang zh-CN` (or `--lang=zh-CN`) or `BLE2WIFI_LANG=zh-CN`, messages are Chinese and the Pack name stays English:

```sh
npm run serve -- --check --pack examples/hooks-pack/checksum-pack.mjs --lang zh-CN
BLE2WIFI_LANG=zh-CN npm run serve -- --check --pack examples/hooks-pack/checksum-pack.mjs
```

An unsupported language value fails with exit code 2, for example `Unsupported language: fr (expected en or zh-CN)` or `Invalid BLE2WIFI_LANG value: de (expected en or zh-CN)`.

Electron: `npm start` → **Device library** → **Import Pack** → select `checksum-pack.mjs` (single file; do not use relative imports) → it appears read-only with a `Pack` / `hooks N` badge → start **Generic device simulation**. The import is valid only for the current session.

> **Security**: Packs execute arbitrary code in the Node main process / CLI with your permissions and have no sandbox; only import files you trust.

For full details, see [hooks / Pack loading entry points](../../docs/hooks-and-packs.md) and [DeviceProfile §3.5](../../docs/device-profile-v3.md#35-js-hooks-trusted-pack-extension-point).
