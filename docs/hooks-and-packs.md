# hooks / Pack Loading Entry Points (Electron + CLI)

> **English** | [简体中文](hooks-and-packs.zh-CN.md)

> **Security warning**: A Pack is a trusted local ESM module. The CLI `import`s it directly; Electron writes the source to a temporary `.mjs` file and then `import`s it in the **main process**. It executes arbitrary Node.js code with your user permissions and has no sandbox. Only load Packs you wrote yourself or fully trust; do not import `.mjs` files of unknown origin.

## When Do You Need a Pack

| Requirement | Use JSON DeviceProfile | Use Pack + hooks |
| --- | --- | --- |
| Multiple characteristics, read/write, notify, streams, conditions/state, faults, MTU | ✅ | Also possible |
| CRC/checksums, encryption/decryption, arbitrary frame parsing, complex loops/state machines | ❌ | ✅ |
| Interaction with real time/randomness/external data sources | Partial (`now`/`random`) | ✅ (Node API) |
| One-click editing/saving in Device Library | ✅ | Read-only after import (session-scoped) |

Prefer JSON for ordinary GATT protocols; write a Pack only when the JSON DSL cannot express what you need.

## Pack Module Contract

```js
// my-pack.mjs — ESM，默认导出（或命名导出 `pack`）
export default {
  id: 'custom.my-device',          // 可选，默认 profile.id
  name: '我的设备',                // 可选，默认 profile.name
  description: '...',              // 可选，≤256
  category: 'sensor',              // 可选，≤32
  profile: { schemaVersion: 3, /* DeviceProfile v3 */ },
  hooks: {                        // 可选
    onWrite({ connectionId, characteristic, characteristicKey, bytes, state, linkState }) {
      // return effects: { value?, set?, notify?, startStreams?, stopStreams?, disconnect? }
    },
  },
};
```

- `profile` must pass full validation via `compileDevice({ profile, hooks })` (the same DeviceProfile v3 used by JSON Profiles).
- `hooks` must be a plain object; only these keys are allowed: `onConnect`, `onSubscribe`, `onWrite`, `onRead`, `onDisconnect`, `onDescriptorRead`, `onDescriptorWrite`; values must be functions. Unknown hook names raise an error immediately.
- **hooks must be synchronous functions**: the runtime does not `await` return values; a returned Promise (an `async` function) is treated as an invalid effect and logged as `behavior.error`, and a rejection is left unhandled. If you need asynchronous I/O, prepare data outside hooks or use a synchronous cache.
- Hook event fields and effect semantics match [DeviceProfile §3.5](device-profile-v3.md#35-js-hooks-trusted-pack-extension-point). `onRead` may return `Buffer/Uint8Array/array/string` or effects with `value`; `onWrite` returns effects. hooks run before declarative rules; thrown errors are logged as behavior errors and do not crash the service.
- Returned normalized pack: `{ id, name, description, category, profile, hooks: null|object, sourceFile, external: true }`.

### Example

[examples/hooks-pack/checksum-pack.mjs](../examples/hooks-pack/checksum-pack.mjs) is a single-file example: writing arbitrary bytes to `FFE0/FFE2` makes `onWrite` compute `sum(bytes)` and notify `FFE0/FFE1` with `[first byte, running sum]`; `onRead` returns the latest result from state.

```sh
# 只校验 Pack
npm run serve -- --check --pack examples/hooks-pack/checksum-pack.mjs

# 启动 Pack
npm run serve -- --pack examples/hooks-pack/checksum-pack.mjs

# 冒烟（6 checks，自动启动临时 server）
node examples/hooks-pack/smoke.mjs
```

## CLI

```sh
node simulator/serve-profile.mjs --pack <file.mjs> [--pack ...] [--profile <file.json> ...] [--host ...] [--port ...] [--token ...] [--check]
```

- `--pack` is repeatable and can be mixed with `--profile`; `--check` validates both Profile and Pack (including hook names/types).
- With multiple devices, each device keeps its own hooks; plain JSON Profile devices have no hooks, and devices do not affect one another.
- Installed bin: `ble2wifi-serve-profile --pack ...`; `--check` output appends `[hooks: K]` when hooks>0.
- `--pack` files support normal relative `import`s (Node resolves them relative to the module file's directory).

## Electron Device Library

1. Open **Device Library** → click **Import Pack** → select an `.mjs`/`.js` file (single-file source; do not use relative imports; the source is written to a temporary file and then imported in the main process).
2. On success, the Pack appears in the "Built-in devices" list with a `Pack` / `hooks N` badge; when selected, its JSON is read-only and Save/Delete are disabled.
3. Select that device → Universal device simulation → Start; hooks take effect on connect/read/write/subscribe (verified: `onRead` overrides the read value, `onWrite` updates state and notifies).
4. **Valid for this session only**: the Pack exists only in memory and is not written to `devices.json`; after restarting the app / resetting, it must be imported again. Built-in and custom devices are unaffected.
5. Duplicate `id`, `address`, or `deviceId` values are rejected; invalid hooks/unknown hook names/invalid profiles show an error and leave the Device Library unchanged.

Electron action: `window.bleBridge.importPackSource(source, filename)` → on success `{ state, value: packItem }`, on failure `{ error }`. `packItem` contains `id/name/source:'pack'/builtin:true/external:true/hookCount/hookNames/hasHooks/sourceFile/profile` (functions are not exposed).

## Programmatic Entry Points

```js
import { loadPackFile, loadPackSource, normalizePack } from './simulator/pack-loader.mjs';
import { compileDevice } from './simulator/device.mjs';
import { startSimulator } from './simulator/server.mjs';

const pack = await loadPackFile('./my-pack.mjs');
const compiled = compileDevice({ profile: pack.profile, hooks: pack.hooks });
// 单设备：
const server = startSimulator({ host: '127.0.0.1', port: 0, device: { profile: pack.profile, hooks: pack.hooks } });
// 多设备（每台独立 hooks）：
// startSimulator({ host, port, devices: [{ profile, hooks }, profile2] })
```

`loadPackSource(source, filename)` supports only single-file Packs (there is no relative import context in the temporary directory); for multi-file Packs use `loadPackFile`.

## Relationship to Built-in Packs

- Built-in Packs in `simulator/packs.mjs` (heart-rate band, UART Echo) remain data-only Profiles and do not go through the external Pack list; Electron built-in devices are always read-only.
- External Packs do not modify `simulator/packs.mjs` and are not written to `devices.json`; in deviceLibrary they have `source: 'pack'`, `builtin: true` (and are therefore treated as built-in read-only).
- CLI `--pack` can load Packs from arbitrary paths (including multi-file relative imports); Electron's "Import Pack" only reads the file text and treats it as a single file.

## Current Boundaries

- No graphical hooks editor/script upload, only local Pack import; Packs are never published or uploaded to the network.
- Packs imported by Electron are not persisted; re-import them after a restart.
- hooks run in the Node main process; `onRead`/`onWrite` exceptions are only logged as behavior errors and are not retried automatically; handle complex logic inside hooks.
- hooks do not participate in Legacy VCI/ECU/ELM327 projects; that is the domain of Legacy Packs.
