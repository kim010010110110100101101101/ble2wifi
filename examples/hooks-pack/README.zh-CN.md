# 示例：hooks Pack（校验和）

> [English](README.md) | **简体中文**

演示 **Path B 高级入口**：当 JSON DeviceProfile 的声明式 DSL 无法表达 CRC/校验和/任意脚本时，用受信任的本地 Pack 模块加载 hooks。

- [`checksum-pack.mjs`](checksum-pack.mjs) — 单文件 Pack：`FFE0/FFE2` 写任意字节 → `onWrite` 计算 `sum(bytes)` 并通知 `FFE0/FFE1` `[首字节, 累加和]`；`onRead` 从 state 返回最近结果。
- [`smoke.mjs`](smoke.mjs) — 无依赖 WS 冒烟：自动 `serve-profile --pack` + 6 checks。

```sh
npm run serve -- --check --pack examples/hooks-pack/checksum-pack.mjs
npm run serve -- --pack examples/hooks-pack/checksum-pack.mjs
node examples/hooks-pack/smoke.mjs
```

Electron：`npm start` → 设备库 → **导入 Pack** → 选择 `checksum-pack.mjs`（单文件，勿使用相对 import）→ 只读出现 `Pack` / `hooks 1` 徽标 → 通用设备模拟启动。导入仅在本次会话有效。

> **安全**：Pack 会在 Node 主进程/CLI 中以你的权限执行任意代码，没有沙箱；只导入可信文件。

完整说明见 [hooks / Pack 加载入口](../../docs/hooks-and-packs.zh-CN.md) 与 [DeviceProfile §3.5](../../docs/device-profile-v3.zh-CN.md#35-js-hooks受信任-pack-扩展点)。
