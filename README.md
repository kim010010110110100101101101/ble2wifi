# BLE2WiFi · 通用蓝牙 Mock 联调台

Electron 调试台通过 WebSocket 模拟 BLE 外设。iOS / Android App 接入 BLE2WiFi SDK/Hook 后，可以在没有真实蓝牙硬件的情况下联调扫描、连接、服务/特征发现、读写、订阅通知、主动通知与断开；同一桌面端支持多种设备定义。

当前有两类模拟能力并行：

- **通用设备模拟（新）**：以 `DeviceProfile v3` 描述多服务/多特征外设，内置心率手环、UART Echo，可在“设备库”复制/编辑/保存自定义设备，并在联调台选择“通用设备模拟”运行。支持动态读值、写入规则、周期通知、设备状态手动注入与可选 GATT 扩展；Round 3 新增 GATT 状态码/故障注入、分片长写/MTU、声明式触发器与表达式、linkState、descriptor hooks、scan 过滤、多设备并发与设备包导入导出。
- **VCI / 诊断专用模拟（Legacy Pack，兼容保留）**：原有项目指令体、帧协议字段、ECU / ELM327、Thinkcar 接头与工装规则保留原配置格式、原 Mock 管理界面和原行为，适合继续做 VCI/诊断联调。

## 目录

| 目录 | 内容 |
| --- | --- |
| [`ios/sdk/`](ios/sdk) | iOS 桥接库、Podspec、Swift Package 和 SDK 测试 |
| [`ios/demo/`](ios/demo) | Swift 和 Objective-C 两个独立 Demo App，通过同一 Podfile 集成 SDK |
| [`android/sdk/`](android/sdk) | Android Runtime AAR 和 Gradle Hook 插件，可独立构建、发布 |
| [`android/demo/`](android/demo) | 独立 Android App，通过 Maven 坐标接入已发布的插件和 AAR |
| [`electron/`](electron) | PC 联调台、WS 监听、连接管理、设备库、Mock 管理、请求历史与手动注入 |
| [`electron/ui/`](electron/ui) | 联调台/设备库/Mock 管理/历史界面 |
| [`simulator/`](simulator) | 通用 GATT/行为核心、内置设备 Pack、Legacy VCI driver、WS 服务端、`serve-profile.mjs` JSON Profile CLI 与协议测试 |
| [`examples/`](examples/custom-device/README.md) | 可导入的 JSON DeviceProfile 示例（自定义温湿度传感器）与无依赖 WS 冒烟 |
| [`protocol/`](protocol/README.md) | WS 协议 v1 及[可选扩展操作](protocol/README.md#可选扩展操作) |
| [`docs/`](docs) | [用 JSON DeviceProfile 对接自己的协议](docs/custom-protocol-guide.md)、[DeviceProfile v3 配置](docs/device-profile-v3.md)、[Path A 计划](docs/path-a-json-deviceprofile-plan.md)、[通用化分析](docs/ble-mock-generalization.md)、[改造计划与执行记录](docs/refactor-plan.md)、[Round 3 计划与记录](docs/generic-completion-plan-round3.md) |

## 快速开始：通用蓝牙设备

```sh
cd electron
npm ci
npm start
```

1. 打开左侧 **设备库**：内置“心率手环（标准 GATT）”和“UART Echo（原始字节）”，可复制为自定义设备、导入 JSON 或编辑 Profile；**校验 JSON** 会调用后端 `compileProfile` 做完整语义校验并报告服务/特征数，保存时再规范化。格式见 [DeviceProfile v3 与可选能力](docs/device-profile-v3.md)。
2. 回到 **联调台**，模拟模式选择 **通用设备模拟**，选择刚保存的设备；可勾选“多设备模式”并多选多台设备同时启动（默认 `ws://127.0.0.1:8765/ble`）。设备库支持 Profile JSON 导入/导出与行为模板插入（通知流/写规则）。
3. App 或 WS 客户端扫描并连接后，可完成 discover / read / write / subscribe。运行中可在页面：
   - 按已订阅特征手动下发通知（选择“通知特征”，填字节内容）；
   - 编辑“设备状态”JSON 并应用（例如修改 `heartRate` / `battery`），下一次周期通知或动态读值立即使用新状态；
   - 断开 GATT 连接并观察实时流量。
4. 内置心率手环示例：`180D/2A37` 订阅后每 1000ms 通知 `[0x00, heartRate]`；`180D/2A39` 支持写入 `01 <bpm>` 更新心率并立即通知；`180F/2A19` 读取实时电量；`180A/2A29`、`2A24` 为设备信息。自定义设备可用短周期（如 20–50ms）在测试中快速验证。

设备库保存在与 `mock-rules.json` 同目录的 `devices.json`（独立 Mock 库同样隔离）；任一自定义 Profile 非法时全部自定义设备不启用、内置设备仍可用，并在界面显示 warning。

**可选 GATT 能力**（indication 确认、自定义 descriptor、MTU/分片写入上限、配对门禁、广播厂商数据、特征 faults）在 Profile 中全部可省略；默认值等于既有行为。iOS/Android SDK 已映射这些能力：descriptor 经标准发现/读写 API 暴露，indicate 自动确认，遇到 `Link is not paired` 自动 `pair` 后重试一次，广播厂商数据/serviceData/txPower 进入标准扫描回调，写入按已知 MTU 自动分片（`offset`/`final`，≤8192 B 总值），Android `requestMtu` 会更新该 link 分片阈值；GATT 失败可携带 `gattStatus`（Android 回调 status / iOS `BLE2WiFiError.gattStatus`）。Android bond 广播通过 BONDING/BONDED 事件与 Hook receiver 代理近似；真实 SMP/链路加密/系统配对弹窗不模拟。详情见 [DeviceProfile v3](docs/device-profile-v3.md) 与 [可选 WS 扩展操作](protocol/README.md#可选扩展操作)。

## 对接自己的 BLE 协议（JSON DeviceProfile）

不需要写代码的主路径：用 `DeviceProfile v3` JSON 描述你的 service/characteristic、读写、通知、streams/rules、状态与可选能力。完整教程见 **[用 JSON DeviceProfile 对接自己的 BLE 协议](docs/custom-protocol-guide.md)**，可运行示例见 [examples/custom-device](examples/custom-device/README.md)。

```sh
# 校验示例 Profile（JSON 解析 + 完整 compileProfile）
npm run serve -- --check --profile examples/custom-device/device-profile.json

# 启动示例设备（默认 ws://127.0.0.1:8765/ble；可重复 --profile 启动多台）
npm run serve -- --profile examples/custom-device/device-profile.json

# 自动启动临时 server 并用无依赖 WS 客户端验证（14 checks）
npm run example:custom-device
```

示例：`FFE0` 服务 / `FFE1` 遥测 notify / `FFE2` 写命令 / `FFE3` 状态读，包含周期 stream、写规则、linkState、2901 descriptor、广播扩展与 MTU。也可在 Electron 设备库“导入 JSON”后保存、在联调台运行。需要 CRC/加密/复杂脚本时再使用 [JS hooks / Pack](docs/device-profile-v3.md#35-js-hooks受信任-pack-扩展点)（当前需 Node 脚本/自定义 Pack，不在设备库自动加载）。

## 旧 VCI / Thinkcar / ECU 使用方式

旧流程保持不变：在 **Mock 管理 → 规则文件** 导入 [VCI 指令体项目示例](electron/project-vci-example.json)，勾选 **启用 Mock**、**保存并应用**；在联调台的 **模拟模式** 选择 **项目指令体模拟**，选择模拟分组并启动监听。协议与场景配置见[项目协议配置](protocol/PROJECTS.md)。

需要模拟 ECU 时可导入 [VCI 二进制 OBD-II](electron/project-ecu-vci-example.json) 或 [ELM327 文本接头](electron/project-elm327-example.json)；它们继续由 Legacy Pack 按原方式消费，不改写为 v3 Profile。原始字节 / Echo 仍可选 **原始字节 / Echo**，以 `FFF0`/`FFF1` 做最简联调。

## 运行测试

```sh
npm --prefix simulator ci
npm --prefix simulator test                  # 151 项：协议/通用核心/DSL/分片/多设备/Schema/CLI/兼容

npm --prefix electron ci
npm --prefix electron test                   # 75 项：业务存储/设备库/多设备/校验/真实 WS/兼容
npm --prefix electron run test:ui             # 37 项：project 25 + devices 7 + multi 2 + native Electron 3

npm --prefix simulator run test:ios          # macOS/Xcode：Swift SDK 13 项

npm run check                                # node --check 75 + 两包 ESLint
npm run example:custom-device                # Path A 示例 WS 冒烟（14 checks）
npm run check:tests                          # 上面 + 两包 node --test
```

Android Debug Demo 可在 API 24+ 模拟器/真机验证通用 fixture（41 checks + GattStatus 9 checks）与旧 Echo：见 [Android README](android/README.md#generic-gatt)。

结果记录于 2026-12-22（Round 3：P0→P1→P2；随后 Path A JSON DeviceProfile 接入补齐：示例、CLI、后端校验与教程）；详细覆盖与未验收边界见[验收记录](protocol/ACCEPTANCE.md)。修改 `simulator/` 后重新 `npm --prefix electron ci`（或等效同步 `electron/node_modules/ble2wifi-simulator`），再跑桌面与 UI 测试。测试使用随机本机端口与临时配置文件，不覆盖正常桌面数据。

## 真机与局域网

iPhone 真机通过局域网连接时，在 Electron 选择 Mac 的局域网网卡并启动监听，App 使用界面给出的 WebSocket 地址与 Bearer Token；宿主 Info.plist 需声明本地网络权限，见 [iOS 真机联调](ios/README.md#真机与局域网联调)。Android 模拟器或 USB 调试真机可执行 `adb reverse tcp:8765 tcp:8765` 后使用 `ws://127.0.0.1:8765/ble`。

两端 SDK 默认要求 `wss://`；桌面调试服务使用明文 `ws://` 且默认仅监听本机。LAN 模式下 Bearer Token 不提供传输加密，只应在隔离调试网络使用，不要暴露到公网。SDK 模拟的是 BLE Central / GATT Client，不覆盖原生射频、配对/绑定、后台扫描或第三方闭源 App 接管。

## 能力边界

- 一次运行可模拟多台通用设备（联调台“多设备模式”多选；server `devices` 数组；每台支持多条 GATT 连接，上限 16）；单设备/legacy 路径保持。多设备时 UI 手动通知禁用（后端按 link.deviceId 路由可用），设备状态按 deviceId 隔离。
- 只模拟接入 BLE2WiFi SDK/Hook 的 App 所调用的 GATT 行为；不模拟真实射频/HCI、SMP 配对/链路加密、系统配对弹窗、后台 BLE、HID/ANCS/系统服务、音频、真实 GATT prepare/execute 长写分段或真实 ATT MTU 交换。通用设备支持每 link MTU 分片（`offset/final`，≤8192 B 总值，SDK 自动分片；默认仍 512 B，Legacy 仍固定 512 B）；Android bond 广播为 Mock 近似（BONDING/BONDED + receiver 代理），API 35 标准 action 被拒时走私有 action。
- 可选扩展操作（pair/descriptor.*/indication.ack/mtu.request）由通用设备驱动实现并已计入 iOS/Android SDK 映射；默认关闭时保持旧行为。旧 SDK 或自定义 WS 客户端仍可忽略附加字段，编码细节见 [DeviceProfile v3](docs/device-profile-v3.md) 与 [验收记录](protocol/ACCEPTANCE.md)。
- Round 3 边界：真实 SMP/系统配对、真实 ATT MTU/分段、Windows/Linux 原生 e2e、图形化行为编辑器未做（仅行为模板插入）；未拆分 `BridgeBle.java`/`device.mjs`/`bridge.mjs` 大文件、无 TypeScript/JSDoc typecheck；lint 仅 JS/ESM。
