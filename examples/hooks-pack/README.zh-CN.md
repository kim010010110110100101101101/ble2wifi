# 示例：hooks Pack（校验和）

> [English](README.md) | **简体中文**

> **输出语言**：`serve-profile` 默认输出英文；中文输出需使用 `--lang zh-CN` 或设置 `BLE2WIFI_LANG=zh-CN`。Pack 存储名称 `Checksum Demo (hooks Pack)` 保持英文。

演示 **Path B 高级入口**：当 JSON DeviceProfile 的声明式 DSL 无法表达 CRC/校验和/任意脚本时，用受信任的本地 Pack 模块加载 hooks。

- [`checksum-pack.mjs`](checksum-pack.mjs) — 单文件 Pack：`FFE0/FFE2` 写任意字节 → `onWrite` 计算 `sum(bytes)` 并通知 `FFE0/FFE1` `[首字节, 累加和]`；`onRead` 从 state 返回最近结果。
- [`smoke.mjs`](smoke.mjs) — 无依赖 WS 冒烟：自动 `serve-profile --pack` + 6 checks。

```sh
npm --prefix simulator ci
npm run serve -- --check --pack examples/hooks-pack/checksum-pack.mjs
npm run serve -- --pack examples/hooks-pack/checksum-pack.mjs
node examples/hooks-pack/smoke.mjs
```

默认英文模式下 `--check` 输出：`OK custom.checksum-demo — Checksum Demo (hooks Pack) (1 service / 2 characteristics)[hooks: 2]`，随后是 `Profile / Pack validation passed (1).`；中文模式（`--lang zh-CN`、`--lang=zh-CN` 或 `BLE2WIFI_LANG=zh-CN`）下输出中文消息、Pack 名称保持英文：`OK custom.checksum-demo — Checksum Demo (hooks Pack)（1 个服务 / 2 个特征）[hooks: 2]` / `Profile / Pack 校验通过（1 个）。` 可复现命令：

```sh
npm run serve -- --check --pack examples/hooks-pack/checksum-pack.mjs --lang zh-CN
BLE2WIFI_LANG=zh-CN npm run serve -- --check --pack examples/hooks-pack/checksum-pack.mjs
```

非法语言值以退出码 2 失败，例如 `Unsupported language: fr (expected en or zh-CN)` 或 `Invalid BLE2WIFI_LANG value: de (expected en or zh-CN)`。

如需使用 Electron，在仓库根目录执行 `npm --prefix electron ci && npm --prefix electron start`。在 **设备库 → 导入 Pack** 中选择 `checksum-pack.mjs`，再启动**通用设备模拟**。Pack 仅在本次会话以只读方式显示。

> **安全**：Pack 会在 Node 主进程/CLI 中以你的权限执行任意代码，没有沙箱；只导入可信文件。

## Pack 契约

- ESM 模块通过默认导出或名为 `pack` 的导出提供 Pack。`profile` 为必填项，`hooks`、`id`、`name`、`description` 和 `category` 可选。
- hooks 使用同步函数。运行时在加载时校验 Profile 和 hook 名称，参数与效果见 [DeviceProfile §3.5](../../docs/device-profile-v3.zh-CN.md#35-js-hooks受信任-pack-扩展点)。
- 可重复使用 `--pack` 并与 `--profile` 一起运行多台设备。CLI 和 `loadPackFile` 以 Pack 文件所在目录解析相对导入，Electron 导入和 `loadPackSource` 接收单文件源码。
