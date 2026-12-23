> **后续**：Path A（JSON DeviceProfile 自助接入）的示例、CLI、后端校验与教程见 [path-a-json-deviceprofile-plan.md](path-a-json-deviceprofile-plan.zh-CN.md)；最新测试数字以 [ACCEPTANCE.md](../protocol/ACCEPTANCE.zh-CN.md) 为准。

# Round 3 通用化代码加固计划（P0 → P1 → P2）

> [English](generic-completion-plan-round3.md) | **简体中文**

> **语言说明（当前运行时）**：CLI 工具默认输出英文（`--lang zh-CN` 或 `BLE2WIFI_LANG=zh-CN` 可切换简体中文）；内置设备/示例数据名保持英文。Electron 与 iOS Demo 默认英文界面，可在界面内切换简体中文。下文计数与状态均为 2026-12-22 历史记录。

> 依据：2026-12-22 代码层开源通用化审查。按用户口径，Thinkcar/EasyDiag 视为模拟使用端代码，不做品牌/授权清理；LICENSE、README、包元数据、CI、git 历史等非代码项不在本轮范围。
> 顺序：先完成并验证 P0，再 P1，最后 P2。

## 范围与验收

### P0 — 目标 App 接入会直接踩到的代码缺口
1. **原生标准 API 面补齐**（Android/iOS）：Hook 后缺失的常用标准方法/回调/常量。
2. **配对/绑定状态完整回调**：Android `createBond()` 的 `ACTION_BOND_STATE_CHANGED` 广播与 BONDING 状态；iOS 显式 pair/状态回调。
3. **GATT 状态码与错误注入**：错误结果增加可选 `gattStatus`；Profile 特征级 `faults`（read/write/subscribe/descriptorRead/descriptorWrite，支持一次性/持续）；写规则可选 `fail`；Android/iOS SDK 映射状态码。

### P1 — 通用能力补全
4. **真实 MTU/长写语义**：每 link MTU 状态；`requestMtu` 改变有效分段；`write` 支持 `offset`/`final` 分片；SDK 超 MTU 自动分片重组；超 8192 边界测试。
5. **声明式 DSL**：规则触发器 `write/read/subscribe/connect/disconnect`；条件/时间/随机表达式；有符号/浮点/位域类型；嵌套 state 路径。
6. **每连接状态**：可选 `linkState` 初值，`link.<key>` 源与目标，与设备 `state` 隔离。
7. **Descriptor 动态行为**：descriptor `read` ValueSpec + `onDescriptorRead/onDescriptorWrite` hooks。
8. **扫描过滤与广播完整度**：manufacturerData/namePrefix/serviceData 过滤、扫描失败/停止事件等。
9. **原生通用自动化测试**：Android instrumentation/单测 + iOS 负向 XCTest + fixture 边界。
10. **Schema/类型安全**：DeviceProfile JSON Schema；相对算术显式 `$add`/`$relative` 标记，兼容旧 `add`。
11. **Hooks/扩展点**：descriptor、MTU、错误响应、per-link 上下文 helper。

### P2 — 产品化/维护性
12. **多设备并发**：server driver registry、scan 多台、connect 按 deviceId、bridge/UI 多设备状态隔离。
13. **UI 行为编排与设备包交换**：Profile 导入/导出、校验定位；规则/流可视化或向导。
14. **代码维护性/静态检查**：拆分 BridgeBle/runtime 模块、lint/typecheck、去重。
15. **原生桌面 e2e 与跨平台**：Electron 原生 IPC/文件对话框 e2e、Windows/Linux 兼容性。

## P0 契约（先落）

- `simulator/gatt-error.mjs`：`GattError(status, message)`（`gattStatus` 属性）+ 常用 ATT 状态常量。
- WS 失败结果：`{kind:"result", id, ok:false, error, gattStatus?}`；旧字段/旧错误文本保持。通用设备无效 value 用 0x0D；未配对 0x05；不可读 0x02；不可写 0x03；未知属性 0x0A；非法 offset 0x07；写超限 0x0D。
- Profile 特征级 `faults`：`{read|write|subscribe|descriptorRead|descriptorWrite: status(1..255) | {status, times?, message?}}`；`times` 省略=持续，每 link 计数。
- 写规则 `fail`：`{status, message?}`，仅 write 规则；先于写应答返回 `gattStatus`；与 set/notify 等效果互斥。
- Android/iOS SDK：失败回调拿到 gattStatus（Android 回调 status；iOS `BLE2WiFiError.gattStatus`）。

## P1 契约（已实现）

- 分片 write：`write` 可选 `offset`（默认 0）/`final`（默认 true）；link.mtu 存在时单块 ≤ mtu-3，总长 ≤ writeLimit；规则/hook 只在 final 看到完整 payload。
- `requestMtu` 更新 link.mtu 与后续分段阈值；connect 结果 mtu 仍为 options.mtu ?? null。
- `linkState`、触发器、表达式/类型扩展、descriptor read spec/hooks、scan 过滤在 P1 实现前再固化细节。

## P1 契约（细化）

### 4. MTU / 分片长写
- `write` 请求新增可选 `offset`（整数 ≥0，默认 0）与 `final`（布尔，默认 true）；缺省请求完全等价旧单块写。
- runtime 每 link 维护 `mtu`：初始 `options.mtu ?? null`；`requestMtu` 更新 `link.mtu`，**不改变** `writeLimit`（总长上限）；`chunkLimit = link.mtu != null ? min(link.mtu - 3, writeLimit) : writeLimit`。
- 单块 `bytes.length > chunkLimit` → GattError 0x0D `Value exceeds MTU payload (N bytes)`；累计总长 > writeLimit → 0x0D `Value exceeds write limit (N bytes)`；offset 不等于 pending 的下一 offset → 0x07 `Invalid offset` 并清空 pending；disconnect/close 清空 pending。
- 分片仅在 final 合并后触发 setCurrent、hooks、rules（规则/hook 看到完整 payload）；`faults.write` 只在 offset=0 的首块消费；规则 `fail` 对分片写：`checkWrite` 在 final 块用 pending + 当前块合并后的 payload 判定（中间块跳过）。
- SDK：connect `mtu` 或 requestMtu 结果更新后，若 `data.length > chunkLimit`（`mtu != null ? mtu - 3 : writeLimit`）自动顺序发 `write`（带 offset/final），只在最终块回调 App；`mtu == null` 时保持旧单块路径。iOS 的 `.withoutResponse` 同样顺序分片；Android 两种 writeType 同样。
- 更新旧断言：requestMtu 不再只是“可见”；fixture（mtu 517, writeLimit 1024）700B 写由 SDK 分片（514+186），raw WS 单块 700B 应返回 0x0D；`device.test` 原“requestMtu 不改写上限”测试改为验证 chunkLimit。

### 5. 声明式 DSL
- 规则 `on`: `write`（默认）| `read` | `subscribe` | `connect` | `disconnect`。read/subscribe 需 characteristic；connect/disconnect 禁止 characteristic；`match` 仅 write 允许；非 write 规则拒绝 payload 引用。
- 触发时机：read 在读取值/钩子完成后应用规则（规则 state 变更影响下次读）；subscribe 仅在 enabled=true 时触发；connect 在 link 创建后同步触发（早于 onConnect hook 的 0ms 定时器）；disconnect 在 cleanup 前触发（忽略 disconnect 效果避免递归）。规则效果继续支持 set/notify/startStreams/stopStreams/disconnect/delayMs。
- 数值类型：ValueSpec 字节项与 ScalarSpec 支持 `i8,i16le,i16be,i32le,i32be,f32le,f32be`（+可选 f64le/f64be）；有符号/浮点按 JS number 存取，范围校验；`payload` 仍仅 write 上下文。
- 位域：ScalarSpec 支持 `{ bits: "state.<key>" | "payload", offset?: n, bitOffset?: 0..7, width: 1..32 }`（payload 需 offset；小端字节序取整后右移 & mask）；只做读取提取。
- 条件/时间/随机（ScalarSpec）：
  - `{ if: { state|link: "x", equals|notEquals|gt|gte|lt|lte: <json> }, then: <ScalarSpec>, else: <ScalarSpec> }`（then/else 必填并递归校验；equals 深比较，数值比较只接受有限数字）。
  - `{ now: true, mod?: n, offset?: n }` 使用 scheduler 当前毫秒时间（`clock`），先加 offset 再 mod（mod 为正整数）。
  - `{ random: { min: n, max: n } }` 闭区间整数，使用 runtime 的确定性 PRNG（`options.randomSeed` 或 hostOptions.randomSeed 种子，默认固定；同 seed 可复现）。
- 嵌套 state 路径：`state.a.b` 源、`set` 目标 key 支持点路径；缺字段报错；`stateSnapshot` 返回嵌套结构；`setState` 支持点路径。`link.` 源用于 linkState。

### 6. 每连接 linkState
- Profile 顶层可选 `linkState: {}`（初始值，JSON 对象）。runtime 每 link 独立 clone；`ValueSpec`/`ScalarSpec` 源可写 `link.<key>`（嵌套同样）；规则/stream `set` 的 key 以 `link.` 开头写入 linkState，否则写共享 state；`whenState` 仍为每 link behaviorState。
- runtime `stateSnapshot()` 只返回 device state；新增 `linkStateSnapshot(linkToken)`；`setState` 仅 device state。
- hooks 事件保留 `state`（device）并新增 `linkState`；`state.change` activity keys 区分（保持 key 原名，link 前缀）。
- 冲突规则：device state 顶层 key 不允许以 `link.` 开头（compile 拒绝，避免歧义）。

### 7. Descriptor 动态行为 + 11. hooks
- descriptor 新增可选 `read` ValueSpec（编译时校验；读取时若有 read 用其求值，否则用 descriptor 当前值）；descriptor 初始值仍来自 value。
- hooks 新增 `onDescriptorRead(event)` / `onDescriptorWrite(event)`：event 含 connectionId/linkToken/characteristic/descriptorUuid/state/linkState/value(base64)/bytes(Buffer)；可返回与 onRead 相同 effects 对象（value/set/notify/startStreams/stopStreams/disconnect），DescriptorRead 可用 value 覆盖返回值；onDescriptorWrite 后可 set。原子性复用 prepare/commitHookEffects；错误记录 behavior.error 并回退声明式。
- 可选 `onMtu` hook（event: requested/mtu/maxWriteLength）或 `onError` 明确边界：本轮先做 descriptor hooks；MTU 变更通过 activity 记录。
- hook 事件统一带 `linkState`（P1-6），不破坏旧字段。

### 8. Scan 过滤
- `scan.start` 扩展可选过滤字段（全部 AND；旧 serviceUuids 语义保持）：`namePrefix`（字符串）、`manufacturerData`（Hex 前缀/精确匹配，按完整 manufacturerData 字节）、`serviceData`（数组 {uuid, hex} 精确匹配）、`appearance`? 可选。runtime `matchesScan(filters)` 改为接收整个 filters 对象（向后兼容数组形式调用）；server 传整个 request。
- 可选事件：`scan.stopped` 在 scan.stop 时仅当 `scan.start` 请求了 `emitStopped:true` 才发送（避免破坏旧请求序列）；`scan.failed` 仅在显式过滤非法时返回错误（不做异步失败模拟）。

### 10. Schema/类型与相对算术显式标记
- 新增 `simulator/device-profile-v3.schema.json`（JSON Schema 2020-12，覆盖 profile 结构/主要约束）+ `simulator/schema.test.mjs`（如无验证依赖则用内置轻量校验或 devDependency ajv；不引入运行时依赖）。
- ScalarSpec 相对算术新显式形式 `{ $relative: { add, mod?, min?, max? } }`（规范化为 `$relative`）；旧 `{add,...}` 仍接受并规范化为 `$relative` 或保留兼容；验证 `add` 字面量对象不再误判（仅无 `$relative` 且含 `add` 时兼容）。文档/tests 更新。
## 进度

- [x] P0（已完成并回归）
  - P0-1 API 面：Android 补 Gatt/Callback/Device/Adapter/Scanner/ScanResult 常用方法与常量；iOS 补 readRSSI/discoverIncludedServices/retrievePeripherals 等及 delegate selector。
  - P0-2 配对：Android Device 实现 Parcelable，createBond 发 BONDING→BONDED/NONE 广播；API35 标准 action 被 protected-broadcast 拒绝时，由 BleVisitor 改写 registerReceiver 并用 app-private action 代理还原标准 action/extras。iOS 新增 pair()/pair(completion:)/isPaired/didCompletePairing，并与自动 pair 重试合并。
  - P0-3 状态/故障：`simulator/gatt-error.mjs`；server 失败结果可选 `gattStatus`；特征 `faults`（read/write/subscribe/descriptorRead/descriptorWrite，times/持续，每 link）；写规则 `fail`；Android/iOS SDK 映射状态。
  - 验证：simulator 102/102；Electron 71/71；UI 28/28；Swift 10/10；Android GenericSmoke 33 checks PASS、GattStatusSmoke 9 checks PASS、旧 Echo PASS；Android build OK。
- [x] P1（已完成并回归）
  - P1-4 MTU/分片：`requestMtu` 更新 per-link mtu；`chunkLimit` 生效；`write` 支持 offset/final 分片、合并 payload、0x07/0x0D；Android/iOS SDK 自动分片（mtu 517→514+186、mtu 100→97×7+21）；iOS 13/13、Android 41 checks（复核修复后最终）。
  - P1-5/6/7/8/11：触发器 write/read/subscribe/connect/disconnect；if/now/random、i8/f32/f64、bits、嵌套 state、$relative；linkState；descriptor read + onDescriptorRead/onDescriptorWrite；scan 扩展过滤 + scan.stopped；hooks 带 linkState。
  - P1-9/10：iOS 负向/P1 XCTest 13；Android 41+9 checks；JSON Schema 2020-12 + ajv 7 tests；simulator 146/146（复核修复后最终）。
  - 验证：simulator 138；Swift 12；Android GenericSmoke 37 + GattStatus 9；UI/Electron 34/71（P1 后待最终再跑）。
- [x] P2（已完成并回归）
  - P2-12 多设备：server `devices` registry + 每 link driver/路由 + `deviceStates()/setState(patch,deviceId)`；bridge `activeDevices/deviceStates/multiDevice`（首台兼容）+ `setDeviceState(state,deviceId)` + 全运行锁；UI 多设备多选、按 deviceId 状态编辑、多设备手动通知禁用；测试 server 5、bridge 8、UI multi 2。
  - P2-13 UI：Profile 导入/导出、行为摘要名称、通知流/写规则模板插入（可删除最后一条模板）；devices e2e 6。
  - P2-14 静态检查：根 `npm run check`/`check:tests`、两包 ESLint 9（73 JS，0 error/0 warning）、`architecture.test.mjs` 4 项；未做大文件拆分/typecheck（列遗留）。
  - P2-15 原生 e2e：`electron/e2e/electron-native.spec.mjs` 3 项（真实 Electron 窗口、preload/IPC 源校验、隔离 user-data-dir、文件对话框）；仅 macOS 实测。

## 独立复核与修复（2026-12-22）

独立只读复核未发现阻断项；确认的 4 项非阻塞问题已修复并回归：

- **fail 规则顺序**：`checkWrite` 改为严格按 rules 顺序首条命中——首个匹配规则带 `fail` 才拒绝，否则交给 `applyRules` 执行首条；后续 fail 不越序。`p0-gatt-runtime.test.mjs` 夹具重排并补“非 fail 在前不拒绝 / fail 在前拒绝”用例；`applyRules` 在绕过 checkWrite 的直接 commit 路径同样尊重首条 fail。
- **hook 嵌套 set 原子性**：`prepareHookEffects` 在 clone 的 state/linkState 上试跑完整 patch 校验嵌套路径可写；失败不改原状态/不 setCurrent/不排队通知；新增 onWrite/onRead/onDescriptorRead/onDescriptorWrite 冲突与正常嵌套测试。
- **SDK 分片并发串行**：Android 加 per-Gatt 写队列（FIFO；分片/单块统一排队，仅最终回调一次；断链清空）；iOS 加 per-peripheral 写队列（withResponse/withoutResponse 均串行）；补并发写回归（Android 41 checks 中两次 700B 不等待连续写；iOS P1 第 3 项并发写与失败后续写）。
- **BleVisitor isContext 优化**：先按方法名/描述符短路，再判断 owner 并缓存；普通 INVOKEVIRTUAL 不再 loadClassData；registerReceiver 代理保持。
- 复核还指出写请求校验顺序变化：已在 DeviceProfile §8.1 文档写明（checkWrite 先于 server validValue 对未知特征/写类型/尺寸的优先级），并新增测试固化。

## 最终验证（2026-12-22）

| 项 | 结果 |
| --- | --- |
| simulator | **146 / 146**（含 p1-values 9、p1-runtime 16、schema 7、multi-device 5） |
| Electron node | **74 / 74**（含 device-bridge 8、device-library 9） |
| Playwright UI | **36 / 36**（project 25、devices 6、multi-device 2、native Electron 3） |
| Swift SDK | **13 / 13**（Echo 6、P0 3、P1 3、Generic 1） |
| Android API35 | GenericSmoke **41 checks PASS**；GattStatusSmoke **9 checks PASS**；旧 Echo **PASS**；build OK |
| 静态检查 | `npm run check` 通过：73 JS 语法 + 两包 ESLint 0 warning；`check:tests` 通过 |

Node/Swift/UI 合计 269 项通过；Android 另行验证（不计入 269）。测试后 AVD 已删除、emulator/fixture 已清理。

## 遗留 / 边界（最终）

- 真实射频/HCI、SMP 链路加密、系统配对弹窗/真实 Android 系统 bond 广播、后台 BLE/HID/ANCS/音频不模拟；Android bond 为 Mock 广播 + Hook receiver 代理（仅被插桩包内 registerReceiver；API 35 标准 action 被拒时走私有 action）。
- 真实 ATT MTU 交换与 GATT prepare/execute 分段未实现；当前是应用层 `offset/final` 分片（≤8192 总值，SDK 自动分片）。
- 多设备 UI 手动通知禁用（后端按 link.deviceId 路由仍可用）；设备库页运行锁仅对首台视觉置灰（后端拦截全部运行设备）；Windows/Linux 原生 e2e 未验证。
- 大文件未拆分（BridgeBle.java/device.mjs/bridge.mjs），未做 TypeScript/JSDoc typecheck；ESLint 只覆盖 JS/ESM；图形化行为编辑器未做（仅模板插入/摘要/导入导出）。
- 真实目标手环/第三方闭源 App 实机、多 Android 版本/厂商 ROM 仍待验收。

### P2-12 多设备契约
- server：`startSimulator({devices:[...]})`（generic multi；与 device 互斥）；每 link 记录 driver；scan 按设备逐个发 scan.result；connect 按 deviceId/address 路由；`server.deviceStates()` 返回 `{[deviceId]:state}`；`server.deviceState(deviceId?)`/`setState(patch,deviceId?)` 单设备可省略、多设备必须指定；sessions.links 加 `deviceId`；close 所有 driver；旧 `device`/legacy 行为不变。
- bridge：`start(host,port,"device",selection)` 的 selection 可为 string（旧）或 device id 数组（多设备，任何长度数组走 multi）；snapshot 增 `activeDevices`、`deviceStates`，保留 `activeDevice`/`deviceState` 为首台兼容；`setDeviceState(state, deviceId?)` 多设备必须 deviceId；保存/删除锁检查所有 running 设备；notify 按 link.deviceId 找对应 profile。
- UI：联调台设备选择加“多设备模式”+ 多选 select；启动传数组；状态面板加设备选择（`#device-state-target`）按 deviceId 编辑；多设备时手动通知禁用并提示（文档边界）；单设备路径完全不变。
- 测试：server 多设备 WS 测试（scan 多台、按 deviceId connect、状态隔离、notify 路由、setState 指定 id、旧单设备回归）；bridge/UI e2e（多选启动、状态隔离、停止恢复）；全量回归。
