> **历史记录**：本文是 2026-12-19 第二轮计划与执行记录，已由 [Round 3 计划与记录](generic-completion-plan-round3.zh-CN.md)（P0→P1→P2，2026-12-22）接续；当前验收数字以 [ACCEPTANCE.md](../protocol/ACCEPTANCE.zh-CN.md) 为准。

# 通用项目闭环（第二轮）实施计划

> [English](generic-completion-plan.md) | **简体中文**

> **语言说明（当前运行时）**：CLI 工具默认输出英文（`--lang zh-CN` 或 `BLE2WIFI_LANG=zh-CN` 可切换简体中文）；内置设备/示例数据名保持英文。Electron 与 iOS Demo 默认英文界面，可在界面内切换简体中文。本文第二轮计数与状态均为 2026-12-19 历史记录。

日期：2026-12-19。背景：review 判定“通用 GATT 底座已达成，但端到端通用目标仍未闭环”。本轮继续实现 P0（原生 SDK 可选能力与通用设备端到端验证）与 P1（声明式行为/运行时可表达性），并保留明确的产品边界。

## 目标与分工

| 工作包 | 内容 | 负责 | 文件范围（写入） |
| --- | --- | --- | --- |
| R2-A 原生 SDK 闭环 | iOS/Android 支持自定义 descriptor 发现与读写、indication 自动确认、广播扩展字段解析、pairing 门禁自动配对重试、连接返回 maxWriteLength、MTU 请求、长写（应用层，≤8192 B）与通用多服务设备端到端测试 | ios-dev / android-dev | `ios/sdk/**`、`simulator/verify-ios.mjs`；`android/sdk/**`、`android/demo/**` |
| R2-B 运行时表达力 | Streams 增加 `once` 与每 tick `set`；ScalarSpec 支持相对算术 `add`（可配 `mod` / `min` / `max`）；`onRead` hooks 返回 `{ value?, ...effects }`；runtime 暴露 `writeLimit`/`mtu`/`requestMtu`；测试与语义回归 | runtime-dev | `simulator/values.mjs`、`simulator/behavior.mjs`、`simulator/device.mjs`、`simulator/device.test.mjs`、`simulator/device-stream.test.mjs` |
| R2-C 协议与 Profile | `maxWriteLength` 上限 8192；保留 CCCD 0x2902 禁止自定义声明；generic `connect` 结果增加 `maxWriteLength`/`mtu`；新增可选 WS `mtu.request`；generic 写帧上限按 profile 放宽；跨 SDK fixture | lead | `simulator/profile.mjs`、`simulator/server.mjs`、`simulator/fixtures/generic-sdk-profile.mjs`、相关测试、文档 |
| R2-D 验收与文档 | 更新 DeviceProfile、协议、README、ACCEPTANCE、计划执行记录；汇总 iOS/Android/JS 测试计数 | lead | docs/README/ACCEPTANCE |

## 接口契约

- `DeviceProfile v3 options.maxWriteLength`：`null` 或 1–8192；默认仍 512。`options.mtu` 仍 23–517；未显式 `maxWriteLength` 时有效上限仍 `min(512, mtu-3)`（默认行为不变）。显式 `maxWriteLength > 512` 时允许应用层长写（WS 单次 write 传完整值，不是真实 BLE prepare-write 分片；padding/校验由 Profile 规则处理）。
- 自定义 descriptor 禁止 UUID `0x2902`（CCCD 由 SDK/桥的订阅逻辑合成）。
- Generic WS `connect` 成功结果附加 `{ maxWriteLength, mtu }`（`mtu` 来自 `options.mtu`，缺省 null）；Legacy 结果保持原样。旧客户端忽略附加字段。
- 可选 WS `mtu.request`：`{ connectionId, mtu }`（23–517 整数）→ `{ mtu: granted, maxWriteLength }`；`granted = min(requested, options.mtu ?? 517)`；Legacy 驱动返回 unsupported。仅协商可见值，不改变 Profile 的有效写上限；实际写入仍受 `maxWriteLength`/默认 512 约束。
- Generic `write` 的 WS 层 `validValue` 使用 `max(512, writeLimit)`；低于配置上限但超过限制的值仍由 runtime 的 `Value exceeds write limit (N bytes)` 拒绝，保持既有错误语义。
- Streams：`once?: true` 首次 tick 后不再调度下一次；`set?: { key: ScalarSpec }` 在 tick 时先基于 tick 前状态求值，全部成功后提交，再以新状态求值 `value` 并通知。任一求值失败则不提交本 tick 的 set/value/通知并记录 `behavior.error`。`set` 与 `once` 均出现在 normalized profile 中（缺省省略）。
- ScalarSpec 相对值：`{ "add": <integer>, "mod"?: <positive integer>, "min"?: <integer>, "max"?: <integer> }`。读取目标键当前值（必须为整数），result = current + add；若配置 `mod` 则 result = ((result % mod) + mod) % mod；否则若配置 `min`/`max` 则夹取（要求 min ≤ max；min/max 与 mod 不能同时配置）。仅允许用于规则 `set`、stream `set` 这类已知目标键的上下文；其他 `evaluateScalar` 调用必须提供 `current` 或报明确错误。规则多键 set 均基于写前状态求值，保持现有原子语义。
- `onRead` hooks：返回值仍可为 Buffer/Uint8Array/字符串/整数数组（等同原 value）；也支持对象 `{ value?: bytes, set?, notify?, startStreams?, stopStreams?, disconnect? }`，effects 通过现有原子应用路径执行；若 `value` 缺省则读值回退到声明式 `read` spec/当前值。`notify` 可用于读触发通知；effects 校验失败记录 `behavior.error` 且不产生部分状态/通知，读操作回退到声明式读值（与其它 onRead hook 抛错一致）。
- SDK 行为：
  * 自定义 descriptor 随 characteristic 发现；iOS 增加 `CBDescriptor` 映射与读/写/回调；Android 将 discover 中的 `descriptors` 映射为 `BluetoothGattDescriptor` 并实现 `readDescriptor`/`writeDescriptor` 和回调（CCCD 仍合成并由订阅逻辑处理）。
  * Indication：SDK 收到带 `ackRequired` + `notificationId` 的 notification 事件后，先向 App 交付值，再自动发送 `indication.ack`；App 无需改动即可使用 `indicationAck:true`。
  * Pairing：SDK 首次遇到 `Link is not paired` 时自动发送 `pair` 并重试原操作一次（模拟系统配对握手）；原始 WS 的未配对门禁语义保持不变。
  * Advertising：iOS advertisement dictionary 增加 manufacturerData/serviceData/txPower 标准键；Android ScanRecord 映射 manufacturerData/serviceData/txPower（manufacturerData 前两字节按 Android 规则作为 little-endian company id，其余为数据；不足两字节时不暴露 company 数据）；appearance 无标准系统 API，继续只在 WS `scan.result` 提供。
  * MTU/写上限：SDK 从 `connect` 结果读取 `maxWriteLength`（缺省 512）；iOS `maximumWriteValueLength(for:)` 返回该值，Android 写校验使用该值；Android `requestMtu` 映射 `mtu.request` 并回调 `onMtuChanged`；iOS 无公开 requestMtu API，不伪造。
- 跨 SDK fixture：`simulator/fixtures/generic-sdk-profile.mjs` — 3 服务、pairing required、indicationAck true、descriptor 2901/2903、indicate-only 心率流（120ms）、广播扩展、maxWriteLength 1024/mtu 517、700 字节写规则读取末字节到 FFF3 并通知 FFF1。iOS/Android 通用验收都针对该 fixture。

## 明确不在本轮

- 真实 BLE 射频/SMP 配对、链路加密、系统配对弹窗/绑定广播；SDK 自动配对是 Mock 握手模拟，不替代真实系统安全流程。
- GATT 状态码/故障注入字段；Android 系统绑定广播 `ACTION_BOND_STATE_CHANGED` 的完整模拟（自动重试保证普通 GATT 流程可用）。
- 真实 GATT prepare/execute 长写分片：本轮“长写”指 Mock 应用层单值 >512（≤8192）；不改变默认 512 行为，不模拟 ATT 层分片协议。
- 多设备并发、图形化行为编排、任意表达式/时间/随机/加密 DSL；复杂协议仍用受信任 Pack hooks。
- 旧 v2 VCI/Thinkcar/ECU/ELM327 迁移或行为变更。

## 验收

- JS：`simulator` 全量测试通过（含新增 streams/arithmetic/onRead/descriptor/MTU/long-write/WS 测试）。
- Swift：`npm --prefix simulator run test:ios` 通过（旧 Echo/VCI/ECU + 新通用 fixture SDK 集成）。
- Android：SDK/Demo 构建通过；如模拟器可用则运行通用 fixture 端到端 smoke 并记录结果。
- Electron：`npm --prefix electron test` 与 `npm --prefix electron run test:ui` 回归通过（尽量不改业务逻辑，仅适配新增字段/文档）。
- 文档：DeviceProfile、protocol README、README、ACCEPTANCE、本计划执行记录同步；最终报告区分已达成与仍保留边界。

## 执行记录（2026-12-19 第二轮完成）

**状态：R2-A/R2-B/R2-C/R2-D 全部完成；共享任务 task-5（runtime-dev）、task-6（ios-dev）、task-7（android-dev）与 lead 集成均完成。**

### 最终验证

| 套件 | 结果 | 说明 |
| --- | --- | --- |
| `npm --prefix simulator test` | **91 / 91 通过** | 原 80 + device.test 新增 5 + device-stream 新增 5 + fixture WS 契约 1；含 CCCD 保留、maxWriteLength 8192、relative scalar、stream once/set、onRead effects、requestMtu |
| `npm --prefix electron test` | **71 / 71 通过** | 旧 57 + 设备库 9 + 设备桥 5；新 simulator 同步后可回归 |
| `npm --prefix electron run test:ui` | **28 / 28 通过** | 旧 25 + 设备库/通用模式 3 |
| `npm --prefix simulator run test:ios` | **7 / 7 通过** | EchoTests 6 + GenericSdkTests 1；verify-ios 新增第 4 个通用 fixture server |
| Android API 35 emulator Debug Demo | **通用 smoke 21 checks PASS；旧 Echo smoke PASS** | AVD `ble2wifi_api35`（system-images;android-35;default;arm64-v8a），真实 Gradle 构建 + Hook 字节码改写 + adb 运行；未计入 197 项 Node/Swift 自动测试 |

Node/Swift 自动测试合计 **197 项通过，0 失败**。

### 各工作包落地

- **R2-B 运行时（runtime-dev）**
  - `values.mjs`：相对 ScalarSpec `{add, mod?, min?, max?}` 校验/求值；`isRelativeScalar`、`scalarSpecUsesPayload`。
  - `behavior.mjs`：stream `once`、stream `set`（payload 引用编译期拒绝）、`planScalarSet`（规则多键基于写前状态）、`planStreamTick`（先 set 后 value、错误原子）。
  - `device.mjs`：stream tick 应用 set/once、onRead effects（prepare/commit 原子路径、失败回退、读触发通知）、`writeLimit/mtu/requestMtu`；MTU 请求记录 `mtu.changed` 不改写上限。
  - 测试：`device.test.mjs` 15、`device-stream.test.mjs` 13；既有 hook/流/队列回归保持。
  - 说明：onRead 对象缺 `value` 且带 `set` 时，本次声明式读值按 effects 提交前状态求值，set 随后生效、下一次读可见；已写入 DeviceProfile 文档。
- **R2-C 协议/Profile/集成（lead）**
  - `profile.mjs`：maxWriteLength 范围扩至 1–8192；禁止自定义 descriptor 0x2902；新增 `MAX_WRITE_LIMIT` 导出。
  - `server.mjs`：generic connect 结果 `{maxWriteLength, mtu}`；generic write 线缆校验 `max(512, writeLimit)`；可选 op `mtu.request`（Legacy 返回 unsupported）；既有 Legacy notify 校验顺序不变。
  - `simulator/fixtures/generic-sdk-profile.mjs`：3 服务/5 特征/配对门禁/自定义 descriptor 2901+2903/indicationAck/广播扩展/maxWriteLength 1024/mtu 517/700B 写规则；`serve-generic-sdk.mjs` 启动器。
  - `device-server.test.mjs` 新增 fixture 全能力 WS 契约测试（8 项总数）；`server.test.mjs` 覆盖 legacy 拒绝 `mtu.request`。
- **R2-A iOS（ios-dev）**
  - `Peripheral.swift`：`CBDescriptor`、特征 descriptors、`discoverDescriptors(for:)`、descriptor 读/写重载与 delegate 回调；notify 自动 `indication.ack`；首次 `Link is not paired` 自动 `pair`+原操作重试一次；读取 connect `maxWriteLength/mtu`，`maximumWriteValueLength(for:)` 返回服务端值。
  - `Central.swift`：scan 广播 manufacturerData/serviceData/txPower 标准 advertisement keys；connect 传递 maxWriteLength/mtu；统一 pair 重试 helper。
  - `GenericSdkTests.swift` + `verify-ios.mjs`：通用 fixture 端到端 1 项（广播、3 服务 discover、自动配对读、descriptor 2901 读写/2903 读、2 条 indicate 自动 ack、maxWriteLength 1024、700B 长写与 FFF3 读回、断开）；旧 6 项通过。
- **R2-A Android（android-dev）**
  - `BridgeBle.java`：descriptor 解析/读写/回调（含 API33 4 参 `onDescriptorRead` 与旧 3 参委托）、CCCD 兼容；notify 自动 `indication.ack`；ScanRecord 广播扩展（manufacturer company id 规则、serviceData、txPower；自有扩展 appearance/raw）；connect maxWriteLength 与 write 校验；`requestMtu` → `mtu.request` + `onMtuChanged`；`createBond`/`getBondState` 最小 Mock；`closing` 防止断开后回调。
  - `BridgeSocket.java`：`Reply.fail(String error)` 透传错误（保留旧单参函数式接口），支撑 `Link is not paired` 精确识别。
  - `GenericSmokeActivity.java`（Debug-only）+ manifest：真实 emulator API35 smoke 21 checks：广告扩展、3 服务/5 特征、2901/2903 与 CCCD 读写、自动 pair（getBondState=BOND_BONDED）、indication #1/#2 自动 ack、requestMtu 517、700B 长写→通知 FFF1=07 且 FFF3=CD、断开、API33 descriptor 回调委托探针。旧 IntegrationActivity Echo smoke 仍 PASS。
  - 负向代理测试：pair 失败或重试再次返回 Link is not paired 时只重试一次、无循环、回调一次。
  - 构建：JDK 17.0.15 + ANDROID_HOME 下 `./gradlew -p sdk publish`、`./gradlew -p demo assembleDebug` 成功。
- **R2-D 文档（lead）**
  - 更新 `docs/device-profile-v3.md`（once/set/相对算术/onRead effects/maxWriteLength 8192/MTU/long write/SDK 映射/2902 保留）、`protocol/README.md`（connect extras、mtu.request、SDK 自动 pair/ack/descriptor/广播/长写）、`protocol/ACCEPTANCE.md`、根 README、electron README、android README 与本计划。

### 与计划的偏差 / 说明

- `onRead` 无 `value` 且带 `set` 时的读值顺序采用“先按当前状态求声明式读值、再提交 effects”，避免本次读返回未确定的新值；文档已明示。
- Android 的 `appearance`/`getRawManufacturerData` 为 Mock 自有 ScanRecord 扩展（android.jar 无标准方法，smoke 以反射验证）；iOS 无 appearance 标准键，未暴露；WS `scan.result` 始终含 appearance。
- Android `createBond`/`getBondState` 是业务层 Mock，不发出 `ACTION_BOND_STATE_CHANGED` 广播；普通 GATT 流程通过自动 pair 重试透明可用。
- 长写为应用层单值 ≤8192（WS 一次 write + SDK 上限）；不是真实 ATT prepare/execute 分段，也不做真实 MTU 交换。
- fixture 的 descriptor/state 在服务端进程内持续；连续运行 smoke 时 2901 在 Level!/Level? 间切换，smoke 已兼容；需要 pristine 时重启 fixture server。
- 运行 Android 验证临时创建了 AVD、后台 fixture server 与模拟器；收尾已清理后台进程（见最终汇报）。

### 独立复核后的收尾修复

第二轮交付前由只读审查员复核 runtime/profile/server、iOS/Android SDK 与文档，未发现阻断问题；确认的边界问题均已修复并回归：

- **Android 断开竞态**：`Gatt.connect` 回调、`bond()` pair 回调增加 `ended || closing`（以及 bonded 状态所需的 `connected`）守卫，避免 connectGatt 后立即 close/disconnect 仍回调 CONNECTED 或旧 pair 响应覆盖重连后的 bond 状态；修复后重新构建 SDK/Demo 并在新建 API35 AVD 上重跑 `GenericSmokeActivity` → 21 checks PASS（旧 Echo smoke 之前亦 PASS）。
- **iOS descriptor 发现语义**：`CBCharacteristic.descriptors` 初始为 nil，仅在 `discoverDescriptors(for:)` 后填充，符合 CoreBluetooth 标准流程；GenericSdkTests 增加“发现前必须为 nil”断言并重跑 7/7 通过。
- **相对标量数值安全**：`add/mod/min/max/current` 改用 `Number.isSafeInteger` 校验，结果超出安全整数范围时报错；保留既有错误文案关键片段兼容旧断言并新增越界回归；simulator 91/91 通过。
- **保留键文档**：明确对象只要含自有键 `add` 即按相对算术解析，旧 Profile 的普通字面量应避免该键。
- **Android bond 回调竞态**：已并入上面的 `ended/connected/closing` 守卫。

### 仍保留的边界（未宣称完成）

- 真实 BLE 射频/HCI、SMP 配对/链路加密/系统配对 UI、Android 系统 bond 广播。
- GATT 错误码/延迟故障注入字段；真实 ATT MTU 协商与 GATT 分段长写。
- 多设备并发（一次运行一台设备，16 条 link）。
- 任意表达式/时间/随机/加密的声明式 DSL；读/连接/订阅/断开触发的声明式规则仍以受信任 Pack hooks 为主（本轮补强 onRead effects）。
- 图形化行为编辑器、设备文件导入导出、录制回放/CLI。
- 真实目标手环/手表及第三方闭源 App 的端到端验收；Electron 原生 IPC/文件对话框；多 Android 版本/厂商 ROM；新增可选能力在旧 SDK 客户端上的默认兼容由“忽略附加字段/默认关闭”保证，未做旧二进制逐版本矩阵。
