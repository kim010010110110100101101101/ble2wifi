# hooks / Pack 加载入口（Electron + CLI）

> [English](hooks-and-packs.md) | **简体中文**

> **输出语言**：`serve-profile` 默认输出英文；中文输出需使用 `--lang zh-CN` 或设置 `BLE2WIFI_LANG=zh-CN`。内置 Pack 名称保持存储的英文数据名。

> **安全警告**：Pack 是受信任的本地 ESM 模块。CLI 会直接 `import` 它，Electron 会把源码写入临时 `.mjs` 后在 **主进程** 中 `import`。它会以你的用户权限执行任意 Node.js 代码，没有沙箱。只加载你自己编写或完全信任的 Pack；不要导入来源不明的 `.mjs`。

## 什么时候需要 Pack

| 需求 | 用 JSON DeviceProfile | 用 Pack + hooks |
| --- | --- | --- |
| 多特征、读写、notify、streams、条件/状态、faults、MTU | ✅ | 也可以 |
| CRC/校验和、加解密、任意帧解析、复杂循环/状态机 | ❌ | ✅ |
| 与真实时间/随机/外部数据源交互 | 部分（`now`/`random`） | ✅（Node API） |
| 一键在设备库编辑/保存 | ✅ | 导入后只读（会话级） |

普通 GATT 协议优先用 JSON；只有 JSON DSL 表达不了时再写 Pack。

## Pack 模块契约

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

- `profile` 必须通过 `compileDevice({ profile, hooks })` 完整校验（与 JSON Profile 同一套 DeviceProfile v3）。
- `hooks` 必须是普通对象，key 仅允许：`onConnect`、`onSubscribe`、`onWrite`、`onRead`、`onDisconnect`、`onDescriptorRead`、`onDescriptorWrite`；值必须是函数。未知 hook 名会直接报错。
- **hooks 必须是同步函数**：运行时不会 `await` 返回值；返回 Promise（`async` 函数）会被当作非法 effect 并记录 `behavior.error`，reject 也无人处理。需要异步 I/O 时请在 hooks 外准备数据/用同步缓存。
- hooks 的事件字段/effect 语义与 [DeviceProfile §3.5](device-profile-v3.zh-CN.md#35-js-hooks受信任-pack-扩展点) 一致。`onRead` 可返回 `Buffer/Uint8Array/数组/字符串` 或带 `value` 的 effects；`onWrite` 返回 effects。hooks 先于声明式 rules 执行；抛错会被记录为 behavior 错误，不会崩服务。
- 返回 normalized pack：`{ id, name, description, category, profile, hooks: null|object, sourceFile, external: true }`。

### 示例

[examples/hooks-pack/checksum-pack.mjs](../examples/hooks-pack/checksum-pack.mjs) 是单文件示例：写 `FFE0/FFE2` 任意字节，`onWrite` 计算 `sum(bytes)` 并通知 `FFE0/FFE1` `[首字节, 累加和]`；`onRead` 从 state 返回最近结果。

```sh
# 只校验 Pack
npm run serve -- --check --pack examples/hooks-pack/checksum-pack.mjs

# 启动 Pack
npm run serve -- --pack examples/hooks-pack/checksum-pack.mjs

# 冒烟（6 checks，自动启动临时 server）
node examples/hooks-pack/smoke.mjs
```

以上示例在默认英文模式下的 `--check` 输出：

```text
OK custom.checksum-demo — Checksum Demo (hooks Pack) (1 service / 2 characteristics)[hooks: 2]
Profile / Pack validation passed (1).
```

中文模式（`--lang zh-CN` 或 `BLE2WIFI_LANG=zh-CN`）下输出中文消息、Pack 名称与数据保持英文：

```text
OK custom.checksum-demo — Checksum Demo (hooks Pack)（1 个服务 / 2 个特征）[hooks: 2]
Profile / Pack 校验通过（1 个）。
```

## CLI

```sh
node simulator/serve-profile.mjs --pack <file.mjs> [--pack ...] [--profile <file.json> ...] [--host ...] [--port ...] [--token ...] [--check]
```

- `--pack` 可重复；可与 `--profile` 混用；`--check` 同时校验 Profile 和 Pack（含 hooks 名/类型）。
- `--lang en|zh-CN`（或环境变量 `BLE2WIFI_LANG`）选择 CLI 消息语言；默认英文。
- 多设备时每个设备保留自己的 hooks；纯 JSON Profile 设备不带 hooks，互不影响。
- 安装后 bin：`ble2wifi-serve-profile --pack ...`；`--check` 输出在 hooks>0 时追加 `[hooks: K]`（纯 JSON Profile 不追加）。
- `--pack` 文件支持正常相对 `import`（Node 按模块文件所在目录解析）。

## Electron 设备库

1. 打开 **设备库** → 点击 **导入 Pack** → 选择 `.mjs`/`.js` 文件（单文件源码，不要使用相对 import；源码会被写入临时文件后在主进程导入）。
2. 成功后 Pack 出现在“内置设备”列表，带 `Pack` / `hooks N` 徽标；选中后 JSON 只读，保存/删除被禁用。
3. 选择该设备 → 通用设备模拟 → 启动；hooks 在连接/读写/订阅时生效（实测 `onRead` 覆盖读值、`onWrite` 改状态并通知）。
4. **仅本次会话有效**：Pack 只存在内存，不写入 `devices.json`；重启应用 / 重置后需重新导入。内置设备与自定义设备不受影响。
5. 重复的 `id`、`address`、`deviceId` 会被拒绝；非法 hooks/未知 hook 名/非法 profile 会显示错误，设备库不变。

Electron 的 action：`window.bleBridge.importPackSource(source, filename)` → 成功 `{ state, value: packItem }`，失败 `{ error }`。`packItem` 含 `id/name/source:'pack'/builtin:true/external:true/hookCount/hookNames/hasHooks/sourceFile/profile`（不暴露函数）。

## 代码级入口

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

`loadPackSource(source, filename)` 仅支持单文件 Pack（临时目录中无相对 import 上下文）；多文件 Pack 请用 `loadPackFile`。

## 与内置 Pack 的关系

- `simulator/packs.mjs` 的内置 Pack（`Heart Rate Band (Standard GATT)`、`UART Echo (Raw Bytes)`）仍是数据型 Profile，不走外部 Pack 列表；Electron 内置设备始终只读。
- 外部 Pack 不修改 `simulator/packs.mjs`，不写入 `devices.json`；deviceLibrary 中 `source: 'pack'`、`builtin: true`（因此按内置只读处理）。
- CLI 的 `--pack` 可加载任意路径 Pack（含多文件相对 import）；Electron 的“导入 Pack”只读文件文本，按单文件处理。

## 当前边界

- 没有图形化 hooks 编辑器/脚本上传，只有本地 Pack 导入；不会把 Pack 发布或上传到网络。
- Electron 导入的 Pack 不持久化；重启后重新导入。
- hooks 运行在 Node 主进程；`onRead`/`onWrite` 抛错只记录 behavior error，不会自动重试；复杂逻辑请在 hooks 内自行处理。
- hooks 不参与 Legacy VCI/ECU/ELM327 项目；那是 Legacy Pack 的领域。
