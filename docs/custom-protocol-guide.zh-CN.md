# 用 JSON DeviceProfile 对接自己的 BLE 协议（Path A）

> [English](custom-protocol-guide.md) | **简体中文**

> **输出语言**：`serve-profile` / `capture-cli` 默认英文；中文输出需使用 `--lang zh-CN` 或设置 `BLE2WIFI_LANG=zh-CN`。内置示例与 Profile 名称保持其存储的英文数据名。

> 目标：不改代码、不写 JS，只写一个 `DeviceProfile v3` JSON，就能在 BLE2WiFi 里模拟自己的 BLE 外设，并让 App 通过 SDK/Hook 或原生 WebSocket 客户端联调。
> 如果你需要 CRC/加密/任意脚本逻辑，请直接看 [JS hooks / Pack](#需要写代码的情况)；本文的 Path A 不覆盖这些。

## 适用场景

| 你的协议需要 | Path A 能否覆盖 |
| --- | --- |
| 多个 GATT service / characteristic、read / write / writeWithoutResponse、notify / indicate | ✅ |
| 动态读值、周期通知、写入后改状态并通知、状态机 | ✅ |
| 相对计数（add/mod/min/max）、条件 `if`、`now`、`random`、`bits`、有符号/浮点类型 | ✅ |
| 每个连接独立的计数器/状态（`linkState`）、descriptor 动态读值、特征故障注入、MTU 分片 | ✅ |
| 扫描广播扩展、自定义扫描过滤、多设备 | ✅ |
| CRC/校验和、加解密、任意二进制帧解析、循环/复杂脚本 | ❌ 需要 JS hooks / Pack（见 [hooks / Pack 加载入口](hooks-and-packs.zh-CN.md)） |
| 真实 BLE 射频、SMP/链路加密、真实 ATT MTU/分段、后台 BLE、GATT Server | ❌ 不在 Mock 范围 |

## 5 分钟快速开始

### 0. 准备

```sh
npm --prefix simulator ci          # 只跑 CLI/示例需要
npm --prefix electron ci           # 使用桌面联调台/设备库时需要
```

### 1. 从示例 Profile 开始

示例文件：[examples/custom-device/device-profile.json](../examples/custom-device/device-profile.json)（一个温湿度传感器：FFE0 服务、3 个特征、周期遥测、写命令、descriptor）。

- **桌面端**：`npm start` → 设备库 → **导入 JSON** → 选 `device-profile.json` → 点击 **校验 JSON**（后端完整编译校验）→ **保存设备**。
- **命令行**：直接校验并启动，见下。

```sh
# 只校验（不启动）
npm run serve -- --check --profile examples/custom-device/device-profile.json

# 启动一台设备（默认 ws://127.0.0.1:8765/ble）
npm run serve -- --profile examples/custom-device/device-profile.json

# 运行示例自带的 WS 冒烟（自动启动临时 server + 14 checks）
npm run example:custom-device
```

默认英文模式下 `--check` 输出：

```text
OK custom.sensor-demo — Custom Sensor (JSON Example) (1 service / 3 characteristics)
Profile / Pack validation passed (1).
```

中文模式（`--lang zh-CN` 或 `BLE2WIFI_LANG=zh-CN`）下输出中文消息、数据名仍为英文：

```text
OK custom.sensor-demo — Custom Sensor (JSON Example)（1 个服务 / 3 个特征）
Profile / Pack 校验通过（1 个）。
```

CLI 支持重复 `--profile` 同时启动多台设备：

```sh
npm run serve -- --profile a.json --profile b.json --port 8765
```

监听非回环地址（如 `--host 0.0.0.0`）时必须带 Bearer token；未传 `--token` 时 CLI 会自动生成并打印。

### 2. 连接你的 App

- iOS：见 [iOS SDK 手动接入](../ios/README.zh-CN.md#手动接入其他宿主)；Debug 引入 Pod、Swift `#if BLE2WIFI` / ObjC 兼容头、`BLE2WiFiConfiguration.configure(...)`。
- Android：见 [Android 宿主 App 接入](../android/README.zh-CN.md#宿主-app-接入)；Gradle Hook 插件 + runtime、`ble2wifi.packages`、`BridgeBle.configure(...)`。
- 不使用 SDK 的客户端：直接实现 [protocol/README.md](../protocol/README.zh-CN.md) 的 WS v1；示例见 [examples/custom-device/smoke.mjs](../examples/custom-device/smoke.mjs)。

### 3. 查看示例协议行为

示例 Profile 的 GATT 定义：

| UUID | 属性 | 说明 |
| --- | --- | --- |
| `FFE0` 服务 | — | 自定义温湿度传感器服务 |
| `FFE1` | read, notify | 遥测帧 `01 TT HH SEQ`；订阅后每 500ms 推送；有 2901 descriptor |
| `FFE2` | write, writeWithoutResponse | 控制命令（见下表） |
| `FFE3` | read | 当前 `[temperature, humidity]` 两字节 |

| 写 `FFE2` 的命令 | 效果 |
| --- | --- |
| `01 1A` | 设置 temperature=26，并向 FFE1 通知当前遥测帧 |
| `02 41` | 设置 humidity=65，并向 FFE1 通知当前遥测帧 |
| `03` | 重置 sequence=0 |

初始 `temperature=24`（0x18）、`humidity=55`（0x37）、`sequence=0`。连接时 `linkState.connections` 自增。完整字段见 [examples/custom-device/README.md](../examples/custom-device/README.zh-CN.md)。

## 自己的协议怎么写

### 1. 先列 GATT 表

从你的真实设备 GATT 服务/特征 UUID、属性（read/write/writeWithoutResponse/notify/indicate）出发：

```json
{
  "schemaVersion": 3,
  "id": "custom.my-device",
  "name": "我的设备",
  "peripheral": {
    "deviceId": "11111111-2222-4333-8444-555555555555",
    "address": "02:00:00:00:00:B1",
    "name": "My-Device",
    "rssi": -50,
    "chunkSize": 20
  },
  "gatt": {
    "services": [{
      "uuid": "FFE0",
      "characteristics": [
        { "uuid": "FFE1", "properties": ["read", "notify"], "value": "00" },
        { "uuid": "FFE2", "properties": ["write"], "value": "00" }
      ]
    }]
  },
  "state": { "level": 0 },
  "behavior": { "streams": [], "rules": [] }
}
```

完整字段：见 [DeviceProfile v3](device-profile-v3.zh-CN.md)（顶层 / peripheral / options / gatt / state / linkState / behavior）以及 [JSON Schema](../simulator/device-profile-v3.schema.json)。

### 2. 选值表达方式

- 固定值：`"value": "01 00"` 或 `{"text":"hello"}`。
- 从 state 拼字节：`{"bytes": [1, {"u8": "state.level"}]}`。
- 读取时动态求值：在特征上写 `"read": {"bytes": [...]}`（否则返回当前 value）。
- 写入时从 payload 取字段：`{"u8": "payload", "offset": 1}`（payload 仅 write 规则上下文可用）。
- 需要从真实协议提取位域：`{"bits":"payload","offset":1,"bitOffset":2,"width":3}`。
- 有符号/浮点：`i8/i16le/i16be/i32le/i32be/f32le/f32be/f64le/f64be`。

### 3. 选行为表达方式

- **周期/订阅通知**：`behavior.streams[]`，如 `{"id":"telemetry","characteristic":"FFE0/FFE1","everyMs":500,"start":"subscribe","set":{"seq":{"add":1,"mod":256}},"value":{"bytes":[1,{"u8":"state.level"},{"u8":"state.seq"}]}}`。
- **写入触发状态/通知**：`behavior.rules[]`，如 `{"on":"write","characteristic":"FFE0/FFE2","match":{"type":"hex","value":"01 ??"},"set":{"level":{"u8":"payload","offset":1}},"notify":[{"characteristic":"FFE0/FFE1","value":{"bytes":[1,{"u8":"state.level"}]}}]}`。
- **读/订阅/连接/断开触发**：`on` 支持 `read` / `subscribe` / `connect` / `disconnect`（见 [DeviceProfile §8.2](device-profile-v3.zh-CN.md#82-规则触发器on)）。
- **条件/时间/随机**：`whenState`、`if`、`now`、`random`（见 [DeviceProfile §8.4](device-profile-v3.zh-CN.md#84-scalarspecvaluespec-新类型与表达式)）。
- **每连接状态**：顶层 `linkState`，源/目标用 `link.<key>`（例如连接计数器），与设备级 `state` 隔离。
- **故障注入**：特征 `faults: { read: { status: 5, times: 1 } }`，或写规则 `fail: { status: 3 }`；详见 [DeviceProfile §8.1](device-profile-v3.zh-CN.md#81-gatt-状态码faults-与写规则-fail)。

匹配规则 `match`：`any`、`hex`（支持 `??` 与尾部 `**`）、`text`、`json`（顶层字段等值匹配）。写匹配按数组顺序首条命中；`whenState` 在命中前判断。

### 4. 常见坑

- **写入长度必须匹配 `match`**：`01 ??` 只匹配 2 字节；要接受尾部任意字节用 `01 ?? **`。
- **state 与 linkState**：`state` 是设备级、跨 link 共享；每 link 独立值放 `linkState` / `link.*`。
- **`value` vs `read`**：读特征时若有 `read` 就用它求值，否则返回当前 `value`（写入/通知/流 tick 会更新当前 value）。
- **MTU 分片**：Profile 配了 `options.mtu` 时，大于 `mtu-3` 的值需由 SDK/客户端按 `offset/final` 分片（SDK 自动处理）；原始 WS 客户端需自己分片，否则返回 0x0D。
- **deviceId / address 唯一**：多设备 Profile 之间不能重复，否则 CLI/服务端会拒绝。
- **内置设备只读**：复制为自定义或导入为草稿后再改；导入只是草稿，需点击保存才入库。
- **示例 fixture 的 faults 是一次性/每 link 的**：重启服务端才会重置。

## CLI 参考

```sh
node simulator/serve-profile.mjs --profile <file.json> [--profile <file.json> ...]
node simulator/serve-profile.mjs <file.json> [<file.json> ...]
node simulator/serve-profile.mjs --check --profile <file.json>
```

| 选项 | 说明 |
| --- | --- |
| `--profile <file>` | JSON DeviceProfile；可重复表示多设备；也可用位置参数 |
| `--host <address>` | 默认 `127.0.0.1`；非回环地址需要 token |
| `--port <number>` | 默认 `8765`；`0` 为随机端口 |
| `--token <token>` | Bearer token；非回环且未提供时自动生成并打印 |
| `--check` | 只做 JSON 解析 + `compileProfile` 完整校验，不启动 |
| `--help`, `-h` | 帮助 |
| `--lang <lang>` | 输出语言：`en` 或 `zh-CN`（默认 `en`；也可用 `BLE2WIFI_LANG`） |

启动后（中文模式下）输出：`Endpoint: ws://.../ble`、`Device: <id> — <name>（N 个服务 / M 个特征）  deviceId=... address=...`；LAN 模式还输出 `Bearer token: ...`（未传 `--token` 时自动生成，复制给客户端）。默认英文下设备行是 `Device: <id> — <name> (N services / M characteristics)  deviceId=... address=...`。

## 需要写代码的情况

如果协议包含 CRC/校验和、加密、任意脚本状态机、复杂二进制帧解析，Path A 的 JSON DSL 不够用，改用 **hooks / Pack（Path B）**：

- 写一个受信任的 ESM Pack（`export default { profile, hooks }`），用 `npm run serve -- --pack my-pack.mjs` 启动；Electron 设备库 **导入 Pack** 可直接选择单文件 `.mjs`（会话级、只读、hooks 生效）。
- 可运行示例：[examples/hooks-pack/checksum-pack.mjs](../examples/hooks-pack/checksum-pack.mjs)（校验和 hooks，6-check 冒烟）；完整契约见 [hooks / Pack 加载入口](hooks-and-packs.zh-CN.md)。
- 也可代码级调用 `compileDevice({profile,hooks})` / `startSimulator({device:{profile,hooks}})`；或继续使用 Legacy Pack（Thinkcar/ECU/ELM327，见 [protocol/PROJECTS.md](../protocol/PROJECTS.zh-CN.md)）。
- **安全**：Pack 会在 Node 主进程/CLI 中执行任意代码，没有沙箱；只加载你信任的文件。

## 相关文档

- [DeviceProfile v3 完整参考](device-profile-v3.zh-CN.md)
- [JSON Schema](../simulator/device-profile-v3.schema.json)
- [WS 协议 v1](../protocol/README.zh-CN.md)
- [示例 README](../examples/custom-device/README.zh-CN.md)
- [验收记录](../protocol/ACCEPTANCE.zh-CN.md)
