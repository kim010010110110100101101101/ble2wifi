# 示例：自定义温湿度传感器（JSON DeviceProfile）

> [English](README.md) | **简体中文**

> **输出语言**：`npm run serve` / `node simulator/serve-profile.mjs` 默认输出英文；中文输出需使用 `--lang zh-CN` 或设置 `BLE2WIFI_LANG=zh-CN`。示例存储的数据名（如 `Custom Sensor (JSON Example)`）在两种语言下都保持英文。

可以用这个 JSON 示例作为自定义 BLE 协议的起点。示例包含以下行为。

- 1 个自定义服务 `FFE0`、3 个特征（read/notify、write、read）、2901 descriptor；
- 订阅后的周期遥测 stream；写入命令 → 修改 state → 立即通知；
- 每连接 `linkState.connections`；
- `options.mtu = 64` / `maxWriteLength = 64`、广播 `manufacturerData` / `serviceData`。

## 文件

| 文件 | 用途 |
| --- | --- |
| [`device-profile.json`](device-profile.json) | 可直接导入设备库 / 交给 CLI 的 DeviceProfile v3 |
| [`smoke.mjs`](smoke.mjs) | 无依赖的 WS 客户端端到端冒烟（自动启动临时 server，14 checks） |

## 运行

在仓库根目录：

```sh
npm --prefix simulator ci

# 1) 只校验
npm run serve -- --check --profile examples/custom-device/device-profile.json

# 2) 启动（默认 ws://127.0.0.1:8765/ble）
npm run serve -- --profile examples/custom-device/device-profile.json

# 3) 另开终端：自动启动临时 server 并跑 WS 冒烟
npm run example:custom-device
```

默认英文模式下 `--check` 输出：

```text
OK custom.sensor-demo — Custom Sensor (JSON Example) (1 service / 3 characteristics)
Profile / Pack validation passed (1).
```

中文模式（`--lang zh-CN`、`--lang=zh-CN` 或 `BLE2WIFI_LANG=zh-CN`）下输出中文消息、Profile 名称保持英文：

```text
OK custom.sensor-demo — Custom Sensor (JSON Example)（1 个服务 / 3 个特征）
Profile / Pack 校验通过（1 个）。
```

可复现命令：

```sh
npm run serve -- --check --profile examples/custom-device/device-profile.json --lang zh-CN
BLE2WIFI_LANG=zh-CN npm run serve -- --check --profile examples/custom-device/device-profile.json
```

非法语言值以退出码 2 失败，例如 `--lang fr` 报 `Unsupported language: fr (expected en or zh-CN)`，`BLE2WIFI_LANG=de` 报 `Invalid BLE2WIFI_LANG value: de (expected en or zh-CN)`。

如需使用 Electron，在仓库根目录执行 `npm --prefix electron ci && npm --prefix electron start`。在**设备库**导入 `device-profile.json`，校验并保存，然后在联调台启动**通用设备模拟**。

## 协议速查

### GATT

| 服务/特征 | 属性 | 说明 |
| --- | --- | --- |
| `FFE0` | — | 传感器服务 |
| `FFE0/FFE1` | read, notify | 遥测帧：`01 TT HH SEQ`（TT=temperature，HH=humidity，SEQ=sequence）；含 2901 `Telemetry` descriptor |
| `FFE0/FFE2` | write, writeWithoutResponse | 控制命令，见下表 |
| `FFE0/FFE3` | read | 当前 `[temperature, humidity]` |

### 命令（写 FFE2）

| 写入字节（Hex） | 结果 |
| --- | --- |
| `01 1A` | temperature = 26；FFE1 收到当前遥测通知 |
| `02 41` | humidity = 65；FFE1 收到当前遥测通知 |
| `03` | sequence = 0 |

初始值：temperature=24（0x18）、humidity=55（0x37）、sequence=0。连接时 `linkState.connections` 自增（不暴露为特征，仅演示 per-link state）。订阅 `FFE1` 后每 500ms 收到一条 `01 TT HH SEQ`（`set.sequence` 先自增，再求 value）。

### 广播

- 名称 `Custom-Sensor`，地址 `02:00:00:00:00:A0`，RSSI -52；
- manufacturerData `34 12 A0 B0`（company id `0x1234` + payload `A0 B0`），serviceData `FFE0: 01`，txPower -4；
- 扫描过滤示例：`serviceUuids: ["FFE0"]`，或 `namePrefix: "Custom"` / `manufacturerData: "3412"`。

## 修改成你的协议

1. 改 `id`、`peripheral.deviceId`、`address`、`name`（`deviceId`/`address` 必须唯一）。
2. 把 `gatt.services` 换成你的 service/characteristic UUID 与属性；`value`/`read` 写初始值和动态读值。
3. 按需改 `state`、`linkState`、`behavior.streams`、`behavior.rules`；`match` 用 `hex` 通配、`text` 或 `json`。
4. `npm run serve -- --check --profile <你的文件>` 校验；`npm run serve -- --profile <你的文件>` 运行。
5. 字段/表达式/故障注入/MTU 等完整说明见 [DeviceProfile v3](../../docs/device-profile-v3.zh-CN.md)。

`state` 由设备的所有连接共享，使用 `linkState` 存放每条连接的独立值。十六进制模式 `01 ??` 恰好匹配两个字节，`01 ?? **` 还允许尾随字节。

使用 [iOS SDK](../../ios/README.zh-CN.md) 或 [Android SDK](../../android/README.zh-CN.md) 接入宿主 App。需要自定义 JavaScript 行为时，可参考 [受信任的 Pack 示例](../hooks-pack/README.zh-CN.md)。
