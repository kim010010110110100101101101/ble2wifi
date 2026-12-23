> **历史记录**：本文是第一轮通用化重构计划与执行记录；第二轮见 [generic-completion-plan.md](generic-completion-plan.zh-CN.md)，第三轮（P0→P1→P2）见 [generic-completion-plan-round3.md](generic-completion-plan-round3.zh-CN.md)。当前验收以 [ACCEPTANCE.md](../protocol/ACCEPTANCE.zh-CN.md) 为准。

# BLE2WiFi 通用蓝牙 Mock 改造实施计划

> [English](refactor-plan.md) | **简体中文**

> **语言说明（当前运行时）**：CLI 工具默认输出英文（`--lang zh-CN` 或 `BLE2WIFI_LANG=zh-CN` 可切换简体中文），内置设备数据名保持英文（如 `Heart Rate Band (Standard GATT)`、`UART Echo (Raw Bytes)`）。Electron 与 iOS Demo 默认英文界面，可在界面内切换简体中文。本文第一轮计数与状态均为 2026-12-19 历史记录。

> **第二轮状态说明（2026-12-19）**：本文件是第一轮计划与第一轮执行记录（simulator 80 / Electron 71 / UI 28 / Swift 6，合计 185）。第二轮已补齐原生 iOS/Android SDK 可选能力映射、跨端通用 fixture 验收、stream once/set、相对算术、onRead effects、应用层长写（≤8192）与 MTU 请求/可见协商；最新计数 **simulator 91 / Electron 71 / UI 28 / Swift 7 = 197**，另有 Android API 35 模拟器通用 smoke 21 checks + 旧 Echo PASS。最新范围/实现以 [generic-completion-plan.md](generic-completion-plan.zh-CN.md)、[device-profile-v3.md](device-profile-v3.zh-CN.md)、[protocol/ACCEPTANCE.md](../protocol/ACCEPTANCE.zh-CN.md) 为准；本文件中“SDK 不发可选 op / maxWriteLength 1–512 / 长写不在范围 / 185 项”等均为第一轮历史状态。
>
> 制定日期：2026-12-19。状态：**第一轮已完成（历史记录）**。
>
> 依据：`docs/ble-mock-generalization.md` 的现状分析与用户确认的范围。
>
> 已确认范围：
> 1. 目标手环/手表 App 均可集成现有 BLE2WiFi SDK/Hook；不实现第三方闭源 App 接管。
> 2. indication 确认、descriptor、MTU/长写、配对/加密、广播厂商数据等是**需要但可选、有默认参数**的 GATT 能力；默认不得改变现有 App/SDK 行为。
> 3. 一次运行只模拟**一台设备**，不做多设备并发；同一台设备的多条 GATT 连接保留。
>
> 基线（执行前已复跑通过）：simulator `node --test` 48/48；electron `npm test` 57/57；electron `npm run test:ui` 25/25。

---

## 1. 目标与范围

### 1.1 目标结果

把项目从“VCI/诊断专用的 WS 模拟器 + 桌面工装管理”改造成**以通用 GATT 外设为核心、旧 VCI/ECU/Thinkcar 作为兼容 Pack 并行保留**的通用蓝牙 Mock：

1. **通用 GATT 运行时**：一个 Profile 可描述任意多个 GATT 服务/特征；支持逐特征的值、读/写/无响应写、通知/指示、订阅/退订、主动定时推送、行为规则、状态与手动注入。
2. **通用设备库**：内置“Heart Rate Band (Standard GATT)”和“UART Echo (Raw Bytes)”两个无代码模板；用户可复制为自定义设备、编辑受校验的 DeviceProfile JSON、保存/删除/导入导出式的复制编辑，并在运行台以“通用设备模拟”模式启动。
3. **干净的内核边界**：新核心（Profile/Value/Behavior/Runtime/Server）不出现 Thinkcar/ECU/ELM327/VCI 业务代码；旧 VCI/ECU/Thinkcar/Echo 迁为 **Legacy Pack**，由统一 driver 接口接入 WS 服务端。旧项目模式、旧 JSON/TXT、旧 UI 的全部既有行为保持不变。
4. **可选 GATT 能力**：Profile 提供带默认值的可选配置与开关（MTU/写入上限、indication 确认、descriptor、广播扩展数据、配对门禁）；默认关闭时与当前 WS v1 + 现有 SDK 完全兼容。新增能力以**可选 WS 操作**提供并由服务端完整测试；本轮不修改 iOS/Android 原生 SDK（需要扩展客户端支持的能力会明确标注）。
5. **可验证交付**：原有 48+57+25 项测试全部继续通过，新增通用运行时、设备库、设备模拟与可选能力的单元/集成/UI 测试；文档与验收记录同步更新。

### 1.2 明确的非目标 / 边界

- 不做多设备同时模拟、设备池、多端口编排；一次 Run 一台设备。
- 不实现真实射频/HCI、SMP 配对加密、系统配对弹窗、HID/ANCS/系统服务、音频、后台 BLE、OTA 安全流程。
- 不拦截未接入 BLE2WiFi SDK/Hook 的第三方 App。
- 不重写现有 Mock 管理（VCI 工装/规则/协议/Thinkcar）UI 与数据处理链；它们保留为 Legacy Pack 的专属配置与运行路径，避免破坏既有资产与 25 项 UI 测试。
- 不把 v2 项目 JSON/工装强行转换为 v3 DeviceProfile；v2 配置继续由 Legacy Pack 原生消费（旧项目模式），v3 DeviceProfile 只用于新的通用设备库与设备模式。
- 本轮不修改 iOS/Android SDK：通用默认路径直接复用现有 WS v1 与 SDK；indication ack、自定义 descriptor、pairing 门禁属于可选扩展操作，现有 SDK 不会调用，默认关闭；需要时后续再补 SDK 映射。
- 不做图形化行为编排/节点图；设备库编辑以受校验的 JSON 文本为主，提供 GATT 预览、模板复制、错误提示、保存/删除。普通手环/传感器可用无代码规则与流表达；复杂的旧动态协议继续由 Legacy Pack 的 JS 逻辑承载。新通用运行时同时提供受信任 Pack 的 JS 钩子接口（仅代码注册，不开放 UI 上传脚本）。

### 1.3 关键架构决策

1. **并行双 Driver，统一 WS 服务端**。`server.mjs` 只负责 WS 鉴权、消息路由、连接/会话、活动记录；业务能力全部委托给 driver：
   - `createDeviceRuntime(compiled, hostOptions)`：新的通用 GATT/行为 driver。
   - `createLegacyDriver({ project, matchWrite, ... })`：把现有 `project.mjs` / `thinkcar.mjs` / `ecu.mjs` / `elm327.mjs` 与 Echo/原始规则逻辑封装为旧 Pack。
   - 两者对服务端暴露同一 driver 接口，因此服务端不再 import 任何 VCI/Thinkcar/ECU 文件。
2. **DeviceProfile v3 + 声明式行为**：静态身份/广播/GATT/状态/streams/rules 都是可序列化 JSON；验证器填充默认值；设备库持久化自定义 Profile。复杂逻辑通过受信任 Pack 的 JS hooks 或 Legacy Driver 承载。
3. **旧数据与旧 UI 冻结**：v2 Mock 配置、项目模式、Echo 模式、现有 DOM id/导航/流程全部保持可用；新增“设备库”导航与“通用设备模拟”模式，不改旧页面语义。旧代码中与 VCI/Thinkcar 相关的 bridge 日志装饰移入 Legacy Pack 模块。
4. **可选能力默认等于现状**：未配置可选字段时，`discover` / `scan.result` / 通知事件结构、读写上限、错误消息、v1 行为均不变；新增字段/操作仅在启用时出现。
5. **测试先行与回归闸门**：每个阶段先补/改测试，旧 130 项测试（48+57+25）在每个阶段结束必须通过；最后统一全量验证。

---

## 2. 目标结构

```text
simulator/
  profile.mjs             # 通用 DeviceProfile v3 校验/规范化/默认值；wireUuid
  values.mjs              # ValueSpec / ScalarSpec 求值（bytes/text/payload/state/u8/u16le/ascii...）
  scheduler.mjs           # after/every/cancel + 可注入时钟；timer 清理
  behavior.mjs            # 声明式 streams/rules 编译与匹配（复用 mock.mjs 的 Hex/JSON 匹配工具）
  device.mjs              # compileDevice + createDeviceRuntime（GATT 数据库、link、订阅、通知队列、行为执行、可选能力、hooks）
  packs.mjs               # 内置通用 Pack 注册表（list/get/compile）
  packs/
    demo-heart-rate-band.mjs  # 心率手环：180D/180F/180A，订阅后周期心率通知 + 控制点写入改状态
    demo-uart-echo.mjs        # FFF0/FFF1 原始字节 Echo（声明式规则）
    legacy-vci.mjs            # Legacy/ECHO driver 适配（复用 project/session/protocol/thinkcar/ecu/elm327）
  server.mjs              # WS 服务 + 通用 driver 调度（含可选扩展 op）
  project.mjs / protocol.mjs / mock.mjs / scenario.mjs / thinkcar*.mjs / ecu.mjs / elm327.mjs
                          # 保留为 Legacy Pack 内部依赖（由 legacy-vci.mjs 引用；新核心不引用）
  device.test.mjs / device-stream.test.mjs / ...
  architecture.test.mjs   # 依赖边界检查
electron/
  device-storage.mjs      # 自定义设备库持久化（devices.json，独立 Mock 库隔离）
  bridge.mjs              # 增加 device 运行模式、设备库 CRUD、状态更新、通知目标；Legacy 路径保持
  actions.mjs / preload.cjs / main.mjs
  ui/devices.js           # 新增“设备库”页面（模板复制、JSON 编辑、校验、GATT 预览、保存/删除）
  ui/index.html / app.js / styles.css
  e2e/server.mjs / e2e/devices.spec.mjs
docs/
  device-profile-v3.md    # Profile/行为/可选能力/扩展 WS 操作说明
  refactor-plan.md        # 本文件
protocol/ACCEPTANCE.md / README.md / electron/README.md / README.md 更新
```

---

## 3. 接口契约

### 3.1 Driver 接口（server ↔ runtime/legacy pack）

`linkToken` 是 driver 生成的、全局唯一的链路令牌（避免不同 WS 会话使用相同 `connectionId` 时冲突）；服务端维护 `connectionId ↔ linkToken ↔ peer` 映射。

```js
driver.peripheral                // { deviceId, address, name, rssi, serviceUuids, [可选广播字段] }
driver.matchesScan(filters)      // boolean；filters 为 scan.start 的 serviceUuids（可为空）
driver.connect({ deviceId, address }) -> linkToken   // 不匹配时 throw Error('Unknown device')
driver.disconnect(linkToken)     // 清理链路状态/timers，不发送事件
driver.linkInfo(linkToken)       // -> { subscribed: boolean, [subscriptions], value: base64String }
driver.discover(linkToken)       // -> services[]（可 JSON 序列化；v1 形状）
driver.read(linkToken, { serviceUuid, characteristicUuid }) -> { value: base64String }
driver.prepareWrite(linkToken, { serviceUuid, characteristicUuid, bytes: Buffer, withResponse, requestId }) -> transaction
driver.commitWrite(transaction)  // 在服务端发出 ok 结果之后调用；内部触发行为/通知
driver.prepareSubscribe(linkToken, { serviceUuid, characteristicUuid, enabled }) -> transaction
driver.commitSubscribe(transaction)
driver.notifyManual(linkToken, { value: base64String, target? }) // 手动注入；不满足订阅/能力时 throw
driver.close()                   // 清理所有 link、timers、队列
// 可选扩展（仅通用 driver 提供，服务端按能力检查调用）：
driver.readDescriptor(linkToken, { serviceUuid, characteristicUuid, descriptorUuid }) -> { value: base64String }
driver.writeDescriptor(linkToken, { serviceUuid, characteristicUuid, descriptorUuid, value: base64String })
driver.pair(linkToken)           // pairing=required 时标记已配对
driver.ackIndication(linkToken, { serviceUuid, characteristicUuid })
driver.stateSnapshot() -> object // 设备状态（用于快照/UI）
driver.setState(nextState)       // 手动更新设备状态（合并/替换按契约：传入对象替换顶层键，先校验为纯对象）
```

服务端向 driver 注入回调：`emitNotification({ linkToken, serviceUuid, characteristicUuid, value, ...extras })`、`emitDisconnected({ linkToken })`、`onActivity({ action, frame, requestId?, connectionId? })`。通知事件始终由服务端发送并在对应 WebSocket 会话上记录 `sessionId`；`result` 必须先于同一操作触发的 `event`。

**Legacy driver** 的 `peripheral`、`discover`、`read`、错误消息、`linkInfo`、`mock.hit/miss` 活动名称/顺序必须与现在一致；`createProjectSession` 继续产生响应分片并经由 driver 的 emit 回调输出，`link.subscribed`、`link.value` 语义保持一致。

### 3.2 DeviceProfile v3（完整字段见 docs/device-profile-v3.md）

顶层：
- `schemaVersion: 3`（必填）
- `id`：稳定标识（`[a-z0-9][a-z0-9._-]{1,63}`；自定义设备建议 `custom.` 前缀；不得与内置冲突）
- `name`（1–64 字符；设备库显示名）、`description`（可选 ≤256）、`category`（可选 ≤32）
- `peripheral`：`deviceId`（稳定 UUID，缺省由 id 确定性生成）、`address`（必填大写 MAC）、`name`（广播名 1–64）、`rssi`（默认 -46）、`chunkSize`（1–512，默认 20）、`notificationIntervalMs`（0–60000，默认 0）；可选广播扩展：`manufacturerData`（Hex 字符串）、`serviceData`（`[{uuid,hex}]`）、`txPower`、`appearance`。
- `options`（全部可选且有默认值）：`mtu`（默认 null，未协商；若设置 23–517，则写入上限 = min(512, mtu-3)）、`maxWriteLength`（默认 null，1–512，显式覆盖写入上限）、`indicationAck`（默认 false）、`pairing`（`'none'` 默认 | `'required'`）。
- `gatt.services[]`：`{ uuid, characteristics: [{ uuid, properties, value, read?, descriptors? }] }`
  - `properties`：数组，元素为 `read | write | writeWithoutResponse | notify | indicate`；转换为标准位掩码（2/8/4/16/32）。
  - `value`：初始值（ValueSpec，缺省空字节）。
  - `read`：可选 ValueSpec；读取时重新求值并更新当前值；缺省返回当前值（可被通知/写入行为更新）。
  - `descriptors`：可选数组 `{ uuid, value, readable=true, writable=false }`（自定义 descriptor；CCCD 0x2902 由桥/客户端处理，不在此列；默认不声明）。
- `state`：设备级状态对象（默认 `{}`）；跨连接共享；流/读/规则均可引用。
- `behavior`：可选 `{ initialState: 'start', streams: [], rules: [] }`。

**ValueSpec**：
- 字节：Hex 字符串（如 `"00 48"`）或 `{ text: string }` 或 `{ bytes: [item...] }` 或 `{ payload: true }`（当前写入负载；非写入事件为错误）。
- `bytes` 成员：整数 0–255；`{ u8: src, offset? }`、`{ u16le: src, offset? }`、`{ u16be: ... }`、`{ u32le: ... }`、`{ u32be: ... }`；`{ ascii: src, offset?, length? }`；src 为 `"state.foo"` 或 `"payload"`（payload 需 offset；ascii 到 length 或缺省至末尾）。
- 规则 `set` 的标量：整数/字符串/布尔等 JSON 字面量；`{ u8: src, offset? }` 等数值提取；`{ ascii: src, offset?, length? }`；`{ state: "key" }` 复制状态值。
- 解析失败、越界、类型不符在编译或行为执行时抛出明确中文错误；行为失败不产生部分状态/通知（先求值所有 effects，再提交）。

**Behavior**：
- `streams[]`：`{ id, characteristic: "service/char", everyMs (1–60000), delayMs (0–60000, 默认 0), start: "subscribe"|"connect"|"manual" (默认 "subscribe"), value: ValueSpec }`；按 link 独立调度；同 link 同 id 不重复启动。subscribe 启动的流在对应特征退订/链路断开时自动停止并清理；每次发送更新目标特征当前值；未订阅时仅更新值不发送事件；通知按分片配置发送。
- `rules[]`：`{ name?, whenState?, nextState?, on?: "write" (默认), characteristic: "service/char", match?: MatchSpec, set?: {key: ScalarSpec}, notify?: NotifyEffect|NotifyEffect[], delayMs?: 0–60000, startStreams?: [id], stopStreams?: [id], disconnect?: boolean }`
  - `MatchSpec`：缺省或 `{type:"any"}`；`{type:"hex", value:"01 ?? **"}`（复用 `compileHexMatch` 语法）；`{type:"text", value:"..."}`；`{type:"json", value:{...}}`（顶层字段等值匹配，复用现有语义）。
  - 规则按数组顺序，首条命中执行；`whenState` 与当前 link 的 behaviorState 相等才命中；命中后更新 behaviorState = `nextState`（若有）。无 `whenState` 的规则在任意状态可命中；规则命中但不带 notify 时仅 ack。
  - `NotifyEffect`：`{ characteristic: "service/char", value: ValueSpec, delayMs?: 0–60000 }`；目标特征必须存在；不要求声明 notify/indicate 才可通知？——统一要求目标特征有 notify 或 indicate 才可排队发送（否则行为配置在编译时报错），但允许对未订阅目标更新当前值。
  - effects 全部求值成功后原子应用 `set`（先写状态再计算通知值，通知值可引用新状态；若需引用旧状态请拆规则/使用 hooks），按 `delayMs` 调度通知；事件顺序保持 FIFO，set 立即提交。
- 每条规则/流错误在编译阶段尽量拒绝；运行时错误记为 `behavior.error` 活动，不崩溃服务。

**JS hooks（受信任 Pack）**：`createDeviceRuntime(compiled, { hooks })`；`hooks` 为 `{ onConnect?, onDisconnect?, onSubscribe?(e), onRead?(e), onWrite?(e) }`，`e` 提供 `{ connectionId, characteristic, bytes, state, ... }`；`onRead` 可返回 `Buffer/Uint8Array`/`{value: Buffer}`；`onWrite/onSubscribe` 可返回 ready effects（`{ set, notify:[{characteristic, value: Buffer, delayMs?}], startStreams, stopStreams }`）；与声明式规则共同执行（hooks 先、规则后）。默认无 hooks。

**可选 WS 操作（additive；现有 SDK 不发）**：
- `pair`：`{ connectionId }` → ok；将 link 标记为已配对（仅 `pairing:'required'` 有意义；默认 none 时无需调用）。
- `descriptor.read`：`{ connectionId, serviceUuid, characteristicUuid, descriptorUuid }` → `{ value }`。
- `descriptor.write`：同上 + `value` → ok。
- `indication.ack`：`{ connectionId, serviceUuid, characteristicUuid, notificationId }` → ok；启用 `indicationAck` 后，对 indicate-only 特征的每次通知事件附带 `notificationId` 与 `ackRequired:true`，并作为单事件发送（不拆分）；收到对应 ack 后才发下一条（同 link/char）。默认 `indicationAck:false` 不发这些附加字段、按普通通知处理。
- 可选能力触发条件：`pairing:'required'` 时未 pair 的 link 的 read/write/subscribe/descriptor 操作返回 error `Link is not paired`；默认 none 不受影响。`mtu/maxWriteLength` 有效写上限小于默认 512 时，超过上限的 write 返回 error `Value exceeds write limit (N bytes)`，默认 512 时 >512 仍由服务端原有校验返回 `Invalid value`（保持旧测试）。`indicationAck:true` 仅对 indicate-only 特征启用；notify+indicate 特征按通知处理。`manufacturerData/serviceData/txPower/appearance` 配置后加入 `scan.result`；默认不出现在结果中。

### 3.3 Desktop 后端 / UI 契约

- 持久化：自定义设备库保存到与 `mock-rules.json` 同目录的 `devices.json`（`{ version:1, profiles:[...] }`）；独立 Mock 库同样隔离。加载失败给出 warning 且不启用部分自定义设备（内置设备仍可用）。
- Actions/preload 新增：
  - `deviceLibrary()` → `{ devices: [summary+profile...] }`（含 builtin/custom；按内置在前、自定义在后）。
  - `saveDevice(profile)` → `{ id }`（校验并 upsert；保存失败/非法不留半成品）；`deleteDevice(id)` → `{ id }`（内置不可删；运行中的当前设备禁止删除或保存其修改可按“运行快照不变”处理——实现选择：运行期间禁止删除/保存该设备，并返回明确错误）。
  - `setDeviceState(state)` → `{ state }`（仅 device 运行模式；需为对象；运行中状态可被规则更新，UI 在快照中看到最新值）。
  - `notify` 第 5 参数（可选）`target = { serviceUuid, characteristicUuid }`：通用设备模式必须为目标订阅特征或单通知特征时自动匹配；旧模式忽略。
- `bridge.start(host, port, 'device', deviceId)`：启动通用设备（缺省第一个）；`snapshot()` 新增 `devices`（摘要）、`deviceWarning`、`activeDevice`、`deviceState`；`snapshot.profile === 'device'`；旧模式字段不变。`notify`/`disconnect` 语义在 device 模式按 driver；失败错误通过现有 `{error}` 返回。
- UI：
  - 导航新增“设备库”；页面含：左侧设备列表（内置/自定义分组、状态标签）；右侧编辑区（名称/说明/地址/GATT 摘要预览、设备 Profile JSON textarea、保存、删除、复制为自定义、新建空白模板；校验错误展示）。内置只读，复制后可编辑；保存后刷新列表与运行台设备下拉。
  - 联调台“模拟模式”新增“通用设备模拟”（`device`）+ 设备下拉（`device-source`，单选）；运行时头部/摘要显示设备名、地址、服务数/特征数；“模拟外设”UUID 摘要按第一组服务/可写/可通知特征展示（设备模式）；保留旧模式 DOM 行为。
  - 手动通知：设备模式下出现“通知特征”选择（仅 notify/indicate 特征，已订阅优先/标注）；未订阅目标禁用；payload 编码/字节校验沿用现有；提交时带 target。新增“设备状态（JSON）”textarea + “应用状态”按钮（仅设备模式），显示运行中状态；应用后下一次流/读生效。
  - 旧页面/选择器/流程不改；现有 25 项 UI 测试必须通过。新增 `e2e/devices.spec.mjs` 覆盖设备库 CRUD/校验/持久化/复制、设备模式真实 WS 周期通知/读/写/手动通知/状态与停止清理。

---

## 4. 工作包（全部完成才算完成）

### WP0 — 基线、边界与计划（Phase 0）
- [x] 复跑并记录现有测试基线（已复跑：48 simulator / 57 electron / 25 UI）。
- [x] 本计划落盘；更新 `docs/ble-mock-generalization.md` 中与最终实现范围不一致处（legacy v2 保留、单设备、可选能力范围）。
- [x] 新增 `simulator/architecture.test.mjs`：核验新核心模块不得 import `project/thinkcar/ecu/elm327/protocol` 等 Legacy 文件或业务字符串；legacy driver 归属 packs。
- 验收：baseline 记录存在；边界测试在实现后通过。

### WP1 — 通用 Profile / Value / Scheduler / Behavior / Device Runtime（核心）
- [x] `simulator/profile.mjs`：v3 Profile 编译、默认值、校验、稳定 deviceId、GATT 拓扑展开、场景/规则引用校验、可选能力默认/范围。
- [x] `simulator/values.mjs`：ValueSpec / ScalarSpec 编译与求值、错误处理。
- [x] `simulator/scheduler.mjs`：延迟/周期/取消、关闭清理；可注入时钟便于测试。
- [x] `simulator/behavior.mjs`：streams/rules 编译、匹配（Hex 通配/Text/JSON/any）、状态、effects 计算；首条命中、状态迁移、无部分提交。
- [x] `simulator/device.mjs`：`compileDevice`、`createDeviceRuntime`（或等价命名）实现第 3.1/3.2 契约：多服务、属性/权限、动态读、写入、订阅、通知分片队列、周期流、规则、手动状态更新、link 清理、原子性；可选能力（mtu/写上限、indication/ack、descriptor、pairing、广播扩展）；hooks。
- [x] `simulator/packs.mjs` + `packs/demo-heart-rate-band.mjs` + `packs/demo-uart-echo.mjs`：声明式 Heart Rate Band (Standard GATT)、UART Echo (Raw Bytes)；稳定 ID 与身份。
- [x] 单测：`device.test.mjs` / `device-stream.test.mjs`（多服务、属性、读/写/无响应写、逐特征订阅、分片、流、退订/断链清理、规则状态、原子失败、定时、可选能力、hooks、验证错误）。
- 验收：上述单测通过；无 Legacy 依赖；`simulator/architecture.test.mjs` 通过。

### WP2 — Server Driver 化 + Legacy Pack 迁移
- [x] `simulator/server.mjs` 改为 driver 调度：WS 帧/鉴权/peer/connectionId/事件顺序/记录保持；`startSimulator({ project })`、`startSimulator({ device })`、无参默认 Echo、导出 `device` 兼容。
- [x] 新 `simulator/packs/legacy-vci.mjs`：`createLegacyDriver`（兼容 `project` 与 Echo/原始规则）、VCI 日志装饰 `decorateLegacyActivity`、Echo `device` 常量；旧 `project.mjs` 等作为其内部依赖，核心/服务端不再直接 import 业务模块。
- [x] 配置/驱动连接：scan 过滤、deviceId/address 连接、discover、read、write ack→runtime.write 顺序、subscribe、手动通知、断开、多会话/同 connectionId 隔离、close 清理。
- [x] 可选 WS op（pair/descriptor/indication.ack）路由到 driver；旧 driver 不支持时返回清晰错误。
- [x] 测试：现有 `server.test.mjs` 全过；新增通用设备 WS 测试（多服务、订阅前不发、订阅后流、分片、读、写控制、手动通知、断链/重连、同 connectionId 跨会话不串、可选能力）。
- 验收：simulator 全量 node --test 通过；`verify-ios.mjs` 的旧 VCI 流程还能启动（若环境可跑 Swift 则跑，否则至少 server 测试）。

### WP3 — Desktop 后端：设备库、设备运行模式与持久化
- [x] `electron/device-storage.mjs`：设备文件定位、原子写、加载/恢复、独立库隔离；加载 warning。
- [x] `bridge.mjs`：设备库（内置 + 自定义）内存/持久化、CRUD、校验、ID 冲突与运行中限制；`start(...,'device',id)`；snapshot 新字段；notify target；setDeviceState；Legacy 日志装饰调用迁移后的 pack 函数；停止/状态清理。
- [x] `actions.mjs` / `preload.cjs` / `main.mjs` / `mock-storage.mjs`：新增 actions/preload 方法、`persistDevices` 接线、主进程启动恢复、warning；不破坏旧 actions 行为与测试。
- [x] `e2e/server.mjs`：支持设备持久化与 reset/restart；shim 自动暴露新 actions。
- [x] 测试：新增 `device-library.test.mjs`（持久化/隔离/校验/拒绝/警告/恢复）、`device-bridge.test.mjs`（真实 WS 设备模式全流程、状态、notify target、运行中限制、快照、停止清理）；现有 Electron node 测试全过。
- 验收：Electron node --test 全过；新设备库/设备桥测试通过。

### WP4 — Electron UI：设备库 + 通用设备运行台
- [x] `index.html`：新增“设备库”导航/页面；联调台新增通用设备模式、设备下拉、通知目标、设备状态区；引入 `devices.js`；保留旧 DOM id/文案/结构。
- [x] `ui/devices.js`：列表、模板复制/新建、JSON 编辑与校验、GATT 摘要预览、保存/删除/复制 ID、未保存提示、错误/反馈；调用 WP3 actions。
- [x] `ui/app.js`：device 模式的启动选择、设备摘要、通知目标/订阅判断、状态展示/应用、切页刷新；确保旧 project/echo 路径完全不变。
- [x] `ui/styles.css`：复用工作台布局，补设备库/设备模式必要样式；不引入页面滚动布局回归。
- [x] `e2e/devices.spec.mjs`：设备库 CRUD/复制/校验/重启持久化；设备模式真实 WS（订阅→周期通知→读→写控制→状态更新→手动通知→断开）；旧 UI 25 项全过。
- 验收：`npm run test:ui` 全过（旧 25 + 新设备测试）。

### WP5 — 可选 GATT 能力、默认值、文档与边界
- [x] 可选能力运行语义与 WP1/WP2 对齐：mtu/maxWriteLength、indicationAck、descriptors、pairing、广播扩展数据；默认关闭时 v1 结果/事件/错误/字节保持不变。
- [x] 测试覆盖默认值不变与各可选能力启用：写上限拒绝、pairing 门禁+pair、descriptor 读写、indication ack 流控、广播字段出现在 scan.result、未启用时字段不出现；SDK 不兼容限制写入文档。
- [x] 文档：`docs/device-profile-v3.md`、`README.md`、`electron/README.md`、`protocol/README.md`（新增可选 op 说明与默认行为）、`protocol/ACCEPTANCE.md`（新覆盖、边界与未验收项）、根 README 通用设备使用示例、保留旧 VCI 说明。
- 验收：所有新能力测试通过；文档与实现/实际测试计数一致；不声称未做的 native 能力。

### WP6 — 全量回归、验收与报告
- [x] 同步 simulator 包到 electron/node_modules（`npm ci` 或等效同步）；`simulator` 全量 `npm test`；`electron` `npm test`；`electron` `npm run test:ui`；`simulator/verify-ios.mjs`（能运行则运行）。
- [x] 检查 `git diff`：不提交无关构建产物；docs 与代码一致；旧测试无删改（除为新合同必要的增量外，不削弱断言）。
- [x] 在 `docs/refactor-plan.md` 勾选完成项并记录测试计数/提交摘要；总结已完成/未覆盖边界。

---

## 5. 协作与写入边界

- `core-dev`：WP1 文件（profile/values/scheduler/behavior/device/packs.mjs/两个 demo pack 及核心单测）。不得修改 server/project/electron。
- `server-dev`：WP2 文件（server.mjs、packs/legacy-vci.mjs、server 测试、verify-ios 如需）。只读核心模块并按第 3.1 契约集成。
- `desktop-dev`：WP3 文件（bridge/actions/preload/main/storage/e2e server + 后端测试）。只读核心与 server 接口。
- `ui-dev`：WP4 文件（ui/index.html、ui/app.js、ui/devices.js、ui/styles.css、e2e/devices.spec.mjs）。按第 3.3 契约调用 actions；不修改 bridge/actions。
- Lead：WP0/WP5/WP6 统筹、跨模块修复、最终验收；共享测试/文档冲突时由 Lead 合并。

## 6. 风险与对策

- **旧行为回归**：Legacy driver 逻辑基本平移；先保留旧 server 逻辑对照，再替换；每次跑 48/57 测试；UI 测试每轮跑。
- **接口漂移**：以第 3 节契约为准；core/server/electron 若需调整先改计划/接口并通知；集成阶段由 Lead 修复。
- **定时器 flake**：测试用短周期（10–40ms）或可注入 scheduler；每个测试清理 link/stop；断言用轮询/等待事件，不依赖脆弱 sleep；大周期仅用于演示。
- **可选能力默认漂移**：默认路径保持旧字段形状；可选字段/ops 仅在启用时出现；专门测试“未启用不出现”。
- **旧 UI 测试脆弱**：仅追加 DOM/导航，不改既有 id/文案/流程；新增页面隐藏时不影响布局；e2e 断言页面视口不滚动（旧测试）。
- **可选能力误导**：配对仅 App 可见门禁；indication ack/descriptor/pairing 为 WS 扩展，当前 SDK 不发送；文档明确标注，不把它们宣称为 SDK 已支持。
- **npm 依赖副本**：electron 的 `ble2wifi-simulator` 是复制安装；每轮改 simulator 后同步；最终验证同步干净。
- **范围控制**：不临时加多设备/UI 图形编排/新移动端功能；发现必须的额外改动先写入计划与验收。

## 7. 执行记录（2026-12-19 完成）

**状态：计划全部完成（WP0–WP6），最终验证通过。**

### 最终验证结果

| 套件 | 结果 | 说明 |
| --- | --- | --- |
| `npm --prefix simulator test` | **80 / 80** | 原 Legacy/协议测试 + 架构边界 3 + 通用核心 `device.test.mjs` 10 + `device-stream.test.mjs` 8 + 通用 WS `device-server.test.mjs` 7 + server 扩展 4 |
| `npm --prefix electron test` | **71 / 71** | 原 57 + 设备库 `device-library.test.mjs` 9 + 设备桥 `device-bridge.test.mjs` 5 |
| `npm --prefix electron run test:ui` | **28 / 28** | 原 25（保留原断言，仅 `#listener-profile` option 清单同步新增“通用设备模拟”一行）+ 设备库/通用设备模式 3 |
| `npm --prefix simulator run test:ios` | **6 / 6** | Swift `EchoTests`：Echo、VCI framed、VCI ECU 兼容（旧路径） |

总计 185 项自动测试通过，0 失败。`simulator/verify-ios.mjs` 未修改，旧项目路径继续经 `startSimulator({ project })` 启动。

### 各工作包落地摘要

- **WP0**：基线 48 simulator / 57 electron / 25 UI 已复跑记录；`docs/ble-mock-generalization.md` 增加实施范围修订；新增 `simulator/architecture.test.mjs` 守护核心模块不 import Legacy VCI/Thinkcar/ECU/protocol、server 不直接 import Legacy 业务引擎、Legacy 引擎封装在 packs。
- **WP1**：Lead 直接落盘（core-dev 因进度阻塞主动交接）：
  - `simulator/uuid.mjs`、`scheduler.mjs`、`values.mjs`、`behavior.mjs`、`profile.mjs`、`device.mjs`、`packs.mjs`，内置 `packs/demo-heart-rate-band.mjs`（3 服务 / 5 特征 / 周期心率 / 写控制点）与 `packs/demo-uart-echo.mjs`。
  - 除计划接口外，为通用 Pack hooks 导出支持（onRead/onWrite/onSubscribe/onConnect/onDisconnect）；`compileDevice` 对已编译对象幂等，`compileDeviceProfile`/ `compileProfile` 别名与 `propertyBits` 辅助导出便于桌面/测试。
  - 单测采用可注入 `createManualClock()`，覆盖流时序、分片队列、退订清理、规则状态机/原子失败、hooks 与可选能力。
- **WP2**：`server.mjs` 改为统一 driver 调度；新增 `packs/legacy-vci.mjs` 平移全部 Legacy 项目 + Echo/原始规则、`decorateLegacyActivity`、Echo 常量；`server.test.mjs` 增加 project driver/扩展 op 拒绝/装饰器用例；新增 `device-server.test.mjs` 7 项真实 WS（多服务、流/分片、同 connectionId 跨会话隔离、断链、pair/descriptor/广播扩展、写上限/indication ack、pack 输入）。
  - 可选 WS op：`pair`、`descriptor.read`、`descriptor.write`、`indication.ack`；Legacy driver 返回 `Unsupported operation: <op> (not supported by this driver)`。
  - 服务端同时保留 `startSimulator({ project })`、`startSimulator({ device })`、无参 Echo 与导出 `device`；项目优先于 device（同时传时）。
- **WP3**：`device-storage.mjs` 原子写/恢复/隔离/告警；`bridge.mjs`、`actions.mjs`、`preload.cjs`、`main.mjs`、`e2e/server.mjs` 完成设备库 CRUD、设备运行模式、snapshot 新字段、target 手动通知、状态合并与 Legacy 日志装饰迁移；`device-library.test.mjs` 9 项 + `device-bridge.test.mjs` 5 项；Lead 另在流量日志补充 `value` 字段并优化通用活动 summary，旧测试不受影响。
- **WP4**：`ui/devices.js`（设备库模板复制/新建/JSON 校验/GATT 与行为摘要/保存/删除/持久化/未保存与运行中限制）；`index.html`、`app.js`、`styles.css` 增量增加设备库页与通用设备模式，旧 DOM/流程保留；`e2e/devices.spec.mjs` 3 项（含真实 WS 心率流/写控/状态/手动通知/清理）。仅按授权修改 `e2e/project.spec.mjs:665` 的 option 期望数组。
- **WP5**：Profile `options` 默认值 = 现状：`mtu:null, maxWriteLength:null, indicationAck:false, pairing:"none"`；默认有效写入上限 512、默认 discover/scan/notification 形状不变；启用时分别实现写入上限、配对门禁（`pair`）、自定义 descriptor 读写、indication 确认流控与广播扩展字段。新增 `docs/device-profile-v3.md`；同步更新根 README、Electron README、协议 README 与 ACCEPTANCE。
  - **未做的可选项**：本轮不实现 GATT 错误码/延迟故障注入字段、真实 SMP/链路加密/系统配对、MTU 协商与 >512 长写；这些不属于用户确认的必选清单，均在文档/验收中标为边界。原生 iOS/Android SDK 未改，不发送可选 op；`indicationAck/pairing/自定义 descriptor` 需扩展客户端。
  - 旧项目 v2 JSON 与 TXT 工装保持原路径、原 UI、原格式，不转换 v3；新通用设备独立使用 v3 与 `devices.json`（偏保守的迁移决策，避免破坏 57 项 Electron + 25 项 UI 与真实工装数据）。
- **WP6**：同步 `simulator/` 到 `electron/node_modules/ble2wifi-simulator`；全量套件通过；`docs/refactor-plan.md` 全项勾选；验收文档记录测试计数与边界。未验证：真实 Electron 原生 IPC/系统对话框、Android Demo 重跑、真实目标 App/手环、原生 SDK 对可选 op 的映射；均已在 `protocol/ACCEPTANCE.md` 明示。

### 独立审查后的收尾修复

交付前安排两名只读审查员复核（核心/服务端、桌面/UI/文档），确认的边界问题均修复并回归：
- 核心：`indicationAck` 的待确认项在退订/停止对应流时清除并恢复队列；退订取消该特征的延迟通知定时器；特征的 value/read、stream value、descriptor value 在编译期拒绝 `payload` 引用且运行时不再传伪空 payload；hooks 返回的 effects 先完整校验/克隆再原子应用；无命中规则的写入也记录 `behavior.miss`；`indication.ack` 必填 notificationId。
- 服务端/桌面：恢复 Legacy `notify` 的“先订阅校验、后值校验”顺序；设备启动中的身份也加入保存/删除锁定；UI 非法 JSON“复制为自定义”不再回退旧 Profile；设备草稿纳入 `beforeunload`/原生关闭确认；前端预检与后端对 id 长度/MAC 大小写规范化对齐，并明确提示仅是基础校验。
- 文档：同步上述语义与最终测试计数；补充通用设备与 Legacy 的边界、可选扩展仅服务端实现。
- 最终自动化：simulator 80/80、electron 71/71、UI 28/28、Swift 6/6（合计 185 项通过）；`device-profile-v3.md`、README、ACCEPTANCE 与执行记录一致。

### 遗留/后续可选项（不影响本轮验收）

1. 若要启用 indicationAck、自定义 descriptor 或 pairing 门禁给真实 App 用，需要把对应可选 op 映射进 iOS/Android SDK（本轮服务端与测试客户端已支持）。
2. 若需要 >512 字节长写/真实 MTU 协商或 GATT 状态码，需协议 v1 兼容扩展 + 双端 SDK 适配。
3. 若后续需要 UI 内嵌行为编排/JS 上传，可在现有 streams/rules JSON 与受信任 Pack hooks 之上扩展；当前保持“声明式优先、受信任代码扩展”的安全边界。
4. 其余后续能力（设备库文件导入导出、多设备并发、CLI/录制回放、CLI headless）不在本轮计划内，建议有实际需求再排期。
