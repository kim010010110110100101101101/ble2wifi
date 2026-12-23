# Example: hooks Pack (Checksum)

> **English** | [简体中文](README.zh-CN.md)

This demonstrates the **Path B advanced entry point**: when the declarative DSL of a JSON DeviceProfile cannot express CRC/checksums or arbitrary scripts, load hooks through a trusted local Pack module.

- [`checksum-pack.mjs`](checksum-pack.mjs) — single-file Pack: writing arbitrary bytes to `FFE0/FFE2` makes `onWrite` compute `sum(bytes)` and notify `FFE0/FFE1` with `[first byte, running sum]`; `onRead` returns the latest result from state.
- [`smoke.mjs`](smoke.mjs) — dependency-free WS smoke test: automatically starts `serve-profile --pack` + 6 checks.

```sh
npm run serve -- --check --pack examples/hooks-pack/checksum-pack.mjs
npm run serve -- --pack examples/hooks-pack/checksum-pack.mjs
node examples/hooks-pack/smoke.mjs
```

Electron: `npm start` → Device Library → **Import Pack** → select `checksum-pack.mjs` (single file; do not use relative imports) → it appears read-only with a `Pack` / `hooks 1` badge → start Universal device simulation. The import is valid only for the current session.

> **Security**: Packs execute arbitrary code in the Node main process / CLI with your permissions and have no sandbox; only import files you trust.

For full details, see [hooks / Pack loading entry points](../../docs/hooks-and-packs.md) and [DeviceProfile §3.5](../../docs/device-profile-v3.md#35-js-hooks-trusted-pack-extension-point).
