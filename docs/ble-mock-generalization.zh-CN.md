# BLE2WiFi 通用蓝牙 Mock 改造分析

> [English](ble-mock-generalization.md) | **简体中文**

> **语言说明（当前运行时）**：CLI 工具默认输出英文（`--lang zh-CN` 或 `BLE2WIFI_LANG=zh-CN` 可切换简体中文），内置设备/示例数据名保持英文（如 `Heart Rate Band (Standard GATT)`、`UART Echo (Raw Bytes)`、`Custom Sensor (JSON Example)`）。Electron 与 iOS Demo 默认英文界面，可在界面内切换简体中文。下文计数、状态与结论均为 2026-12-19 历史记录。

> 分析日期：2026-12-19。范围：当前仓库的 iOS / Android 桥接 SDK、WS 协议、模拟器与 Electron 联调台；本次只做分析与方案，不修改业务代码。
>
> 基线验证：本次在本地复跑 `simulator` 的 `node --test` 48/48 通过、`electron` 的 `npm test` 57/57 通过。Swift SDK 与 Playwright UI 测试本次未复跑，历史结果见 `protocol/ACCEPTANCE.md`。
>
> **已确认范围（2026-12-19 追加）**：① 目标手环/手表 App 均可集成现有 BLE2WiFi SDK/Hook；② indication 确认、descriptor、MTU/长写、配对/加密、广播厂商数据等 GATT 增强属于“需要但可选的参数”，未配置时必须有默认值；③ 一次运行只模拟一台设备，不做多设备并发。本报告已按此收敛，见 2.5、2.6 和第 5 节。
>
> **实施范围修订（以 `docs/refactor-plan.md` 为准）**：最终采用“Legacy Pack 原生保留 + 新通用设备库”并行落地。v2 VCI/Thinkcar/ECU 配置**不转换**为 v3 Profile，旧项目模式与旧 Mock 管理 UI 原样保留，通过 Legacy driver 接入统一 WS 服务；新设备使用 v3 DeviceProfile，在新增的“设备库 / 通用设备模拟”中管理。可选能力按“默认值 = 现状 + 可选 WS 扩展”实现，本轮不修改手机 SDK（默认关闭时现行 SDK 直接兼容）。

## 结论摘要

1. **当前项目不是“通用蓝牙 Mock”，而是“BLE GATT 透传桥 + VCI/诊断协议模拟器”。** 真正通用的资产是 WS v1 协议、手机端 GATT 代理 SDK、可配置的帧编解码引擎、规则/场景匹配器和桌面历史记录；而外设拓扑被固定为“单外设、单服务、写入特征 + 通知特征”，设备行为固定在 `project.mjs`、`thinkcar.mjs`、`ecu.mjs` 中。
2. **通用化不是再加几个 UUID 字段，而是拆开三层：GATT 外设模型、可选的帧协议编解码、可插拔的设备行为。** 当前三者被揉在 `project` / `compileProject` 里；建议以通用 GATT 运行时为核心，让 VCI、Thinkcar、OBD/ELM327 降级为内置 `Pack`，而不是留在核心里的 `if`。
3. **核心链路不变：App ↔ 手机 SDK ↔ WS v1 ↔ Mock Core。** 对常见手环/手表的基础 GATT 交互（多服务、独立读值、订阅后周期通知、写入控制点），可以在 **不改 iOS/Android SDK、不改 WS v1** 的前提下完成；indication 确认、descriptor、MTU/长写、配对/加密、广播厂商数据等作为 **可选能力**，默认值沿用当前行为，只有目标 App 真正使用且默认值不够时才扩展 WS/SDK（见 2.6）。
4. **推荐“绞杀者”式分阶段改造，而不是重写或直接替换。** 先把现有行为固化为回归基线 → 抽出通用核心与 driver 接口（保留旧 `compileProject` 门面）→ 用 Heart Rate Band (Standard GATT) 示例打通通用 GATT 与行为 → 把 VCI/ECU/Thinkcar/Echo 迁为 Legacy Pack（旧配置/旧 UI 原样保留）→ 新增设备库与通用设备运行模式，并按需补可选 GATT 能力。一次运行只服务一台设备，不做多设备并发。
5. **GitHub 上没有一个能直接替换本项目的成熟开源方案，但有几类高价值参考。** 最接近的是应用层 BLE Mock（CoreBluetoothMock、BLEmulator、ble-faker）和完整协议栈（Bumble）；Mockoon/WireMock 可借鉴配置、状态场景与故障注入的产品形态。详见第 4 节。

---

## 1. 当前项目分析

### 1.1 真实数据流

```text
iPhone / Android App
  │ 调用被桥接的 CoreBluetooth / Android BluetoothGatt API
  ▼
BLE2WiFi 手机 SDK（Central 代理，不解析业务协议，只透传 GATT 字节）
  │ WS /ble：scan.start / connect / discover / read / write / subscribe
  ▼
Electron 主进程 bridge.mjs  或  独立 simulator/server.mjs
  │ 选中一个 Project（外设 + 协议 + 场景 + 规则 + 可选 ECU/Thinkcar）
  ▼
project.mjs: createProjectSession（每个 GATT link 一个）
  ├─ protocol.mjs：按字段定义进行分帧、长度/序号/校验/转义、流式重组
  ├─ scenario.mjs + mock.mjs：对重组后的“指令体”做规则/顺序匹配
  ├─ thinkcar.mjs / ecu.mjs / elm327.mjs：硬编码动态处理器
  ├─ 响应重新封装 → 分片队列 → notification 事件
  └─ activity 事件 → Electron 历史/流量面板
```

两条运行路径共用 `simulator/server.mjs`：独立 CLI 只提供 Echo；Electron 通过 `electron/bridge.mjs` 注入编译后的 `project`，并负责 Mock 库、导入导出、监听和请求历史。这层复用本身是合理的。

### 1.2 已经通用、应保留的资产

| 资产 | 现状与位置 | 判断 |
| --- | --- | --- |
| WS v1 协议 | `protocol/README.md:14-20`：scan/connect/discover/read/write/subscribe、结果先于事件、Base64、64 KiB 限制、Bearer、Origin 拒绝 | 通用、稳定，应作为外部契约冻结 |
| 手机端桥接 | `ios/sdk/Sources/BLE2WiFi/{Central,Peripheral,Socket}.swift`、`android/sdk/runtime/.../BridgeBle.java`、`BridgeSocket.java` | 本质是通用 GATT Client 代理，源码无 VCI/Thinkcar 依赖；多 link、数组化 services、按特征读写/订阅已具备 |
| 帧编解码引擎 | `simulator/protocol.mjs`：有序字段、长度、uint/计数器、XOR/SUM/CRC8/16/32、转义、流式分帧、粘包/噪声恢复；有独立标准向量与 72 组边界测试 | 通用且质量高，建议原样抽成 Codec；但它解决的是“帧”，不是所有 BLE 数据格式 |
| 规则与场景 | `simulator/scenario.mjs`、`simulator/mock.mjs`：文本/Hex/JSON、通配、严格顺序、状态、延迟、多响应、无响应、重试；TXT 工装导入 | 对“请求-应答型指令表”通用，是通用行为引擎的一种内置实现 |
| Echo / 原始字节 | `server.mjs` 的 echo 模式、Hex 规则、手动通知 | 可保留为一个简单内置设备/行为模板 |
| 桌面端基础设施 | 单实例、原子写盘、导入导出、草稿/应用、请求历史、搜索、LAN Token、Xcode 联调文件 | 工程化程度高，问题在信息架构与领域模型，不在这些基础设施 |

### 1.3 面向手环、手表时的具体瓶颈

#### 1) GATT 模型不存在：只有“单外设 + 单服务 + 两通道”
- `server.mjs:22-29` 从一个 `project` 直接构造函数表：一个 service，写入特征（写属性 4/8/12）和通知特征（属性固定 18 = read + notify）；写与通知同 UUID 时才合并。
- 一次监听只启动一台外设；`scan.start` 只会在过滤命中时发一条 `scan.result`（`server.mjs:129-137`）；`connect` 只识别这一个 deviceId/address（`:143-158`）。
- `discover` 返回静态构造的同一份服务表（`server.mjs:166-174`）。没有独立特征值、读权限与读回调；`read` 返回的是 `link.value`——最近一次写入或通知分片的最后一个分片（`:151-154, :171, :191-193`），不是“当前读值”。
- 订阅只是 link 上的一个布尔值（`server.mjs:148`、`:173-175`），无法表达“心率特征已订阅、控制点未订阅”；响应只能走固定的 `rx` 特征。
- `projectDevice()` 未配置时每次启动随机生成 deviceId（`project.mjs:196-198`），地址固定 `02:00:00:00:00:01`、RSSI 固定 -42；对手环/手表常见的稳定身份与重连识别不够用（多设备发现不在本次范围，但身份仍应稳定）。

**手环/手表的现实需求通常是：** 多个标准或自定义服务（如 180D 心率、180F 电量、180A 设备信息、FFF0 透传、6E400001 Nordic UART、自定义控制点）；每个特征有独立的读、写、通知/指示；读值是计算出来的；订阅后由设备定时推送；写控制点会改状态或触发通知。当前模型无法表达这些。

#### 2) 行为模型是“收到请求 → 查表 → 回包”，缺设备主动行为
- `createProjectMatcher` 固定优先级 Thinkcar → 普通规则 → ECU（`project.mjs:53-77`）；普通规则只能对“解码后的指令体”做精确/通配/JSON 字段匹配，响应只能从静态 Body 列表、请求字段映射和计数器中产生。
- 没有 `connect / subscribe / timer / disconnect` 等生命周期钩子；没有状态变量、表达式、回显请求、运算或用户自定义逻辑。
- 主动通知只有两个来源：应答后的分片发送，或用户在桌面端手动点“通知”（`bridge.mjs:216-229`）。没有“每隔 1 秒上报心率”“订阅时先推当前电量”“写入后延迟推送”等常见设备行为。
- 动态逻辑只能写成代码并接入核心：Thinkcar 的 Audi 参数/密钥写死在 `thinkcar.mjs:4-15`，AES 在 `thinkcar-aes.mjs`；ECU/ELM327 的服务、PID、AT 指令集写死在 `ecu.mjs`、`elm327.mjs`。新增一种接头或设备协议，需要同时改引擎、编译入口、server、bridge、UI 与测试。

#### 3) “设备 = 项目 = 一级规则分组”的多重身份
- 桌面端没有独立 Project 实体。v2 配置是 `{version, project, protocol, scenario, ecu, groups}`，顶层 mock 分组通过 `projectSettings` 覆盖并绑定项目（`electron/mock-text.mjs` 中的 `compileDesktopMock` / `projectSettingsConfig` / `compileGroupSettings`）；只有存在 scoped 分组时才出现“项目选择”（`bridge.mjs:16-29`）。
- 于是“规则库”“设备配置”“协议配置”“运行场景”混在一个 Mock 管理页中；VCI/Thinkcar 的标签、默认 UUID、提示文案、协议表单映射（`electron/ui/project.js:34-38`）占据主路径。
- 甚至 VCI 的语义泄漏到了通用层：`bridge.mjs:83-88` 按 `55aaf0f8 / 211802` 前缀特判并生成 License 缺失日志；`bridge.mjs:31-32` 把 ECU/Thinkcar 字段塞进项目摘要。
- 结果是：加一个普通手环设备，也要先理解“VCI 项目/协议/工装分组”的模型；而真正的设备定义、运行配置、规则列表无法独立复用。

#### 4) 协议与设备强绑定
- 一个项目只有一个 `codec`；未显式给协议时按 ECU 格式自动选 ELM327 或 raw（`project.mjs:36`）；ELM327 额外强制帧尾和重试策略（`:39-45`）；Thinkcar 强制 7 字节 VCI 头并要求 Body 上限（`thinkcar.mjs:26-32`）。
- 问题不在于“帧引擎不通用”，而在于“所有设备都必须经过同一条带帧协议管线”的假设。标准 GATT 心率/电量服务没有统一帧头；它们的“协议”是 GATT 特征值格式。通用模型应允许设备不配置帧编解码，直接由行为层解释原始字节；VCI/UART 类设备再选择性地挂 Codec。

#### 5) 能力边界与目标 App 前提
- 当前架构只模拟 **App 所调用的 GATT Client API**：App 必须集成 BLE2WiFi SDK，或由 iOS/Android Hook 把原生调用导到这条 WS 链路。它不能拦截未集成的第三方 App，也不模拟系统级蓝牙服务。
- 不覆盖真实射频/HCI、扫描时序与 PHY、连接参数协商、配对/绑定/加密、后台运行、系统级 HID/ANCS/AMS/通知镜像、音频、OTA 安全流程等。手环/手表若依赖厂商 SDK、系统配对或加密链路，需要先确认其 BLE 交互是否能由本 SDK 代理；否则这是另一个层面的问题，不是“通用化”能顺带解决的。
- 现有 WS v1 对 descriptors 基本只合成 CCCD 0x2902（Android 侧 `BridgeBle.java:475-483`）；indication 与 notification 在桥接层都归为通知事件，没有 indication 确认语义；写入上限 512 字节，没有 MTU 协商/长写。对多数自定义手环协议够用，但对完整 GATT 语义不够。

### 1.4 三个方案的选择

| 方案 | 做法 | 优点 | 问题 | 结论 |
| --- | --- | --- | --- | --- |
| A. 在现有 project.json 上扩展 | 给 project 增加 `services[]`、`characteristics[]`、`onTick` 等字段，在 `server.mjs` / `project.mjs` 中继续加分支 | 短期做一个 demo 最快 | 行为仍然写死在代码；配置、UI、测试继续膨胀；第二种设备出现后再改一次 | 只适合临时验证，不建议作为目标架构 |
| B. 通用 GATT 运行时 + 可插拔设备行为 + 旧项目兼容层 | 抽 `DeviceProfile / GattRuntime / BehaviorRuntime / Codec`；VCI/ECU/Thinkcar 变 Pack；旧 v2 项目自动适配 | 真正通用；保留现有 SDK、WS 协议、协议引擎与测试资产；可渐进迁移 | 需要认真拆分与迁移，短期工作量大于 A | **推荐** |
| C. 直接采用开源项目 | 用 Bumble / ble-faker / CoreBluetoothMock 等替代 | 少写一部分模拟器 | 没有项目同时适配现有 WS + 双端 SDK + 桌面工作台；多数要求改 App 引用方式或运行在真射频/HCI；会丢掉现有协议引擎与联调台资产 | 只作参考，不作核心 |

---

## 2. 目标架构

### 2.1 分层与依赖方向

```text
┌─────────────────────────────────────────────────────────────┐
│ Electron 工作台（仅操作与编排）                              │
│ 设备库 Profiles │ 行为/规则 Behaviors │ 试触发 │ 运行台 │ 历史 │
└───────────────┬─────────────────────────────────────────────┘
                │ 选择一台设备 / 试触发 / 启动 Run（不可变快照）
┌───────────────▼─────────────────────────────────────────────┐
│ Mock Core（simulator 内通用部分）                            │
│  Wire（WS v1 服务、鉴权、连接/会话）                         │
│  PeripheralRuntime（一次 Run 一台设备；每 link 一个上下文）   │
│       ├─ GattDatabase（多服务/多特征/属性/描述符）            │
│       ├─ Value & Subscription（逐特征当前值/订阅）             │
│       ├─ BehaviorRuntime（触发 → 效果，事务提交）              │
│       ├─ Scheduler（延迟、周期、取消、虚拟时钟）               │
│       └─ Trace/History（GATT 操作、行为、状态变化）            │
│  Codec（可选）：frame-layout / 后续 payload 编解码            │
└───────────────▲─────────────────────────────────────────────┘
                │ 只依赖 Core 公开契约
┌───────────────┴─────────────────────────────────────────────┐
│ Packs（设备包 / 模板）                                        │
│  legacy-vci（VCI 帧 + 规则表 + Thinkcar 动态行为）            │
│  obd-ecu（VCI / ELM327 + OBD ECU）                           │
│  demo-heart-rate（180D/180F/180A + 定时通知）                │
│  demo-uart（FFF0 透传 / UART 帧）                             │
└─────────────────────────────────────────────────────────────┘
```

关键约束：

- **Core 不 import 任何 Pack，也不出现 `thinkcar / ecu / elm327 / vci` 等业务名词。** 用测试或依赖检查守住这条线。
- **GATT 是一等公民，Codec 是可选插件。** 每个 GATT 值始终是原始字节；`frame-layout` 只服务需要分帧、长度、校验的 VCI/UART 设备；标准 GATT 服务直接用行为层解释字节。
- **行为只返回“效果”，不直接写 socket 或操作定时器。** 由运行时统一做校验、排队、延迟、背压、取消和追踪；状态提交与响应准备保持原子性，延续现有 `prepare/commit` 的可靠语义。
- **Profile 是数据，行为是代码或规则。** 静态 GATT 拓扑、初始值、广告信息放 JSON；简单设备用规则表，复杂设备用行为模块；包可导入/导出。

### 2.2 核心领域模型

#### DeviceProfile（建议 schemaVersion: 3）

- `identity`：稳定 `deviceId`（UUID）、`address`（大写 MAC，Android 依赖）、可选 `rssi`、广播名。
- `advertise`：name、serviceUuids、rssi；后续可扩 manufacturerData/serviceData。
- `services[]`：`uuid`、`characteristics[]`；特征包含 `uuid`、标准属性位/别名（read/write/writeWithoutResponse/notify/indicate）、初始值、可选 `behavior` 绑定、读写权限。
- `state`：设备级初始状态；链路级状态另由 link 管理。
- `behaviors[]`：规则集或行为模块引用；可选 `codecs[]` 与帧绑定。

#### 运行时对象

- **PeripheralRuntime**：代表一次 Run 中唯一被模拟的逻辑设备（不是一次连接）。持有 GattDatabase、设备级状态、行为注册表；为每个 WS link 创建 LinkContext。已确认一次运行只模拟一台设备，因此一次 Run 只创建一个 PeripheralRuntime，不建多设备池。
- **LinkContext**：保存各特征当前订阅、按特征/按链路的通知队列、定时器与取消句柄、链路级状态；断开时自动清理本链路定时器。
- **BehaviorContext / Effects**：行为只产出 `respond / notify / indicate / setState / schedule / cancel / disconnect / log` 等效果。写响应必须先 ack 再产生通知，保持现有“result 先于 event”契约。
- **Scheduler**：统一支持 `after`、`every`、取消、分片间隔；可注入虚拟时钟/种子，便于测试延迟、周期、随机值。当前 `setTimeout/Date.now` 散在各处，通用侧必须收敛。
- **Run**：一次监听的不可变快照（设备、配置、随机种子/时钟模式等）；历史绑定 runId。现有历史以 listener 为单位，是雏形。

#### 触发与效果（概念接口，不是最终 API）

| 触发 | 典型用途 | 行为可返回 |
| --- | --- | --- |
| `connect` | 初始化链路/设备状态，延迟准备 | setState、schedule（不可在未订阅时发通知） |
| `read(characteristic)` | 计算电量、当前心率、设备信息 | 字节响应 |
| `write(characteristic, bytes)` | 解析控制点、改状态、触发回包/通知 | ack/error、setState、notify、schedule、disconnect |
| `subscribe / unsubscribe` | 启动/停止周期推送，首帧快照 | schedule、cancel、notify |
| `timer` | 心率变化、计步、电量下降、随机漂移 | setState、notify、schedule |
| `disconnect` | 清理链路状态 | runtime 自动取消本链路任务 |
| `manual`（UI/CLI） | 测试注入：发通知、改状态、模拟断链 | 同 effects |

状态作用域必须显式：`device` 状态跨连接共享（如真实设备的电量），`link` 状态仅本连接有效（如当前订阅）。VCI 的计数器/场景/Thinkcar 随机数当前是每连接独立，迁移时保持为 link 作用域；手环的设备级采样可放 device 作用域。通知在未订阅时的语义默认丢弃（但读值仍可取当前状态），通过规则可显式延迟到订阅后发送。

### 2.3 一个“通用手环”长什么样（示意）

`profiles/demo-hr-band/device.json`：

```json
{
  "schemaVersion": 3,
  "id": "demo.hr-band",
  "name": "HR Band",
  "identity": { "deviceId": "0b7a4f8e-…-…", "address": "02:00:00:00:00:42", "rssi": -46 },
  "advertise": { "name": "HR-Band", "serviceUuids": ["180D", "180F", "180A"] },
  "state": { "heartRate": 72, "battery": 86 },
  "services": [
    { "uuid": "180D", "characteristics": [
      { "uuid": "2A37", "properties": ["notify"], "initial": "00 48" },
      { "uuid": "2A39", "properties": ["write"], "behavior": "controlPoint" }
    ]},
    { "uuid": "180F", "characteristics": [
      { "uuid": "2A19", "properties": ["read", "notify"], "value": "{{ u8(state.battery) }}" }
    ]},
    { "uuid": "180A", "characteristics": [
      { "uuid": "2A29", "properties": ["read"], "value": "DemoMed" }
    ]}
  ],
  "behaviorModules": ["behaviors/band.mjs"]
}
```

`behaviors/band.mjs`（示意）：

```js
export default {
  onSubscribe({ characteristic, state, link }) {
    if (characteristic !== '180D/2A37') return;
    return link.every(1000, () => ({
      notify: { characteristic: '180D/2A37', value: encodeHeartRate(state.heartRate) },
    }));
  },
  onWrite({ characteristic, bytes, state }) {
    if (characteristic !== '180D/2A39') return;
    state.heartRate = bytes[0];
    return { ack: true };
  },
};
```

这样在 App 侧看到的就是普通 BLE 外设：发现 3 个服务、读 180A/180F、订阅 2A37 后每秒收到心率通知、写 2A39 改变心率；不需要任何 VCI/协议配置。需要周期推送、状态计算、手动注入的设备都不必改核心代码。复杂加密/动态协议则用行为模块，例如 Thinkcar 可保留自己的密码学与状态机，只把“返回哪些效果”接入统一运行时。

### 2.4 Codec 的定位

- 保留现有 `protocol.mjs` 的有序字段模型作为 `codec/frame-layout`，把 VCI / ELM327 预置移到 Pack；校验算法、流式解码器、边界测试全部复用。
- 规则表支持“原始字节”或“Codec 解码后的 Body”两种视图：VCI 规则继续匹配 Body；无帧协议设备直接匹配原始 GATT 值；行为模块拿到原始 bytes，可调用内置字段编解码辅助函数（u8/u16le/ASCII/校验等）。
- 未来按需增加 payload 视图（JSON、TLV、Protobuf 等），不要为“通用”而先造一套大而全的 DSL。

### 2.5 WS v1 与手机端：哪些不用改，哪些以后再说

**MVP 可以不改手机端、不改 WS v1：**

- 现有 `discover` 本身就是 `services[].characteristics[].{uuid, properties}`；读写/订阅请求带 serviceUuid + characteristicUuid；`notification` 也带两者。两端 SDK 已按 UUID 维护多服务和多特征；只是当前模拟器只返回一个服务。
- 服务端需要从“一个 `rx` + 一个 `subscribed` 布尔”改成“逐特征的值、属性、订阅”；这是核心改造，不是协议改造。订阅用现有 `subscribe` 携带的 service/characteristic 即可表达。
- 读值：服务端在收到 `read` 时调用行为/计算当前值，而不是返回 `link.value`；对旧项目保留“read 回退到最后通知分片”的兼容行为。
- **一次运行一台设备已确认**：`scan.result` 始终只对应本次运行的那一台外设，不实现多设备并发扫描、设备池或“同时模拟手表+手环”。同一台设备的多个 GATT link（当前上限 16）保留，用于多连接隔离、断线重连与自动化测试；Run 切换设备时先停止当前监听，不做同端口热切换。

**不要为了通用化把设备业务塞进 SDK：** 手机端仍应是薄 GATT Client 代理；它不需要知道心率、VCI、Thinkcar。

**可选 GATT 能力已确认“需要，但可选项、有默认参数”，不作为第一个通用 MVP 的前置条件。** 具体默认值与扩展方式见 2.6。总体原则：新能力用可选 op/event 追加，或在建连时做 capability 协商；旧客户端忽略未知 event、对 v≠1 直接拒绝，所以不要改 v1 必填字段含义；先审计目标 App 实际调用哪些 API，再决定启用与实现顺序。

**必须先修的协议外细节：** Profile 必须提供稳定可复用的 deviceId 与 address（不要每次启动随机 deviceId）；这是 App 重连、缓存、自动化脚本和桌面端识别设备的基础。

### 2.6 可选 GATT 能力与默认值（已确认：需要，但可选项）

确认口径：这些能力需要纳入通用模型，但不是每次模拟都必须启用；Profile 不配置这些字段时使用默认值，行为与当前版本一致，不要求旧 App/SDK 改动。**首个通用 MVP（Phase 2）只做基础 GATT；可选能力在 Phase 4 按目标 App 实际用到的 GATT API 逐项实现与验收**，但 Profile 从第一版起预留可选配置块，避免以后推翻 schema。

设计约束：

- 默认值集中定义在 Profile 的可选 `options`（或 `capabilities`）中，不散落进行为脚本；校验器为每个缺省字段填充默认值，并在界面/文档可见。
- **未启用可选能力时，必须与现有 WS v1 行为等价**：现有字段名、事件顺序、Base64、属性位、UUID、写入上限与错误字符串都不变；旧项目迁移后也自动使用默认值。
- 需要新 WS op/event 或 SDK 映射的能力，单独作为可选扩展；建连时能力探测/协商，旧客户端未启用时仍走 v1。不要把所有设备都推到一个强制的新协议版本。
- 每项能力都要有“默认关闭”与“启用后”的测试；不得因默认值漂移导致旧 App 回归。

| 能力 | 默认值 / 不配置时的行为（保持现状） | 启用后的模型与语义 | 对 WS / SDK 的影响 |
| --- | --- | --- | --- |
| **Indication 与确认** | 仅支持 `notify`；SDK 将通知/指示统一当作值更新回调，没有确认语义 | Profile 可声明 `indicate` 属性，行为可发 indication；若 App 仅需值回调，现有 `notification` 事件可承载；若 App 需要确认/流量控制（如 `peripheralIsReady`、indication ack），状态机需记录待确认项 | 仅值回调时可不改；需要确认语义时增加可选 WS ack/event，并在 iOS/Android SDK 映射 |
| **Descriptor** | 仅自动合成 CCCD `0x2902`（当前 Android 行为；不暴露任意 descriptor） | Profile 可声明特征的自定义 descriptor（UUID、值、读/写权限）；行为可响应 descriptor 读写 | 需要可选 WS descriptor 读/写 op 并在两端 SDK 暴露；CCCD 写入继续映射为现有订阅逻辑。仅当 App 真实访问自定义 descriptor 时实现 |
| **MTU / 长写** | 不协商 MTU；单次 GATT 写入上限沿用 512 字节，SDK `maximumWriteValueLength` 为 512，通知按 Profile 的 `chunkSize` 分片 | Profile 可设 `mtu` / `maxWriteLength`；服务端按配置校验写入并分片通知；行为仍只看到完整 GATT 值。若 App 调用 `requestMtu`、读取最大写入长度或执行长写，SDK 返回协商值并映射长写 | 简单 ≤512 B 写入无需改；`requestMtu`/长写需要可选 WS op 与双端 SDK 实现；默认值必须与当前 512/无协商一致 |
| **广播扩展数据** | `scan.result` 只有 name、address、deviceId、rssi、serviceUuids；`scan.start` 仅按 service UUID 过滤（与当前相同） | Profile 可声明 manufacturerData、serviceData、txPower、appearance 等；`scan.result` 追加这些字段；必要时扩展扫描过滤条件 | 当前两端 ScanRecord 只解析 name/serviceUuids（iOS 侧还从字段组装 advertisement），需要同时扩展 WS 结果与 SDK 解析；默认关闭时保持旧结构 |
| **配对 / 加密** | `pairing: none`：不要求绑定或加密，不检查安全状态 | 仅模拟 **App 可观察** 的绑定/加密状态（例如“已绑定才能写控制点”、拒绝未加密请求的行为）；真实 SMP、链路加密、Passkey/系统配对弹窗不通过 WS 模拟 | 若 App 依赖真实链路加密/系统配对 UI，可能无法仅靠 WS 完成，需要在 SDK/原生 Hook 层评估或改用真实设备；纯业务层状态才适合作为可选 Profile 配置 |
| **错误注入与 GATT 状态码** | 无注入、正常 ack；错误仅现有 `{ok:false, error:"..."}` 字符串 | **本轮未实现**，留作后续可选；若实现，Profile/行为可声明延迟、指定 GATT 错误码、失败断链等故障 | 后续需新增可选字段/op 并把状态码映射到 CoreBluetooth/Android 回调；现有字符串 error 路径保留兼容 |

**实际落地（2026-12-19，分两轮）：** 第一轮（[refactor-plan.md](refactor-plan.zh-CN.md)）实现 `mtu/maxWriteLength` 有效写入上限、`indicationAck`、自定义 descriptor（`descriptor.read/write`）、`pairing:"required"`（`pair` op）、广播扩展（`scan.result`）；第二轮（[generic-completion-plan.md](generic-completion-plan.zh-CN.md)）把这些能力映射进 iOS/Android SDK（自动 pair 重试、自动 indication ack、descriptor 读写、广播扩展解析、maxWriteLength、Android `mtu.request`），将 `maxWriteLength` 扩至 1–8192 并支持应用层长写（≤8192，单帧完整值），并扩展声明式可表达性（stream once/set、相对 `add`、onRead effects）。具体字段/流程细节以 [device-profile-v3.md](device-profile-v3.zh-CN.md) 与 [ACCEPTANCE.md](../protocol/ACCEPTANCE.zh-CN.md) 为准。**仍未实现**：GATT 错误码/延迟故障注入、真实 SMP/系统配对弹窗与 Android bond 广播、真实 ATT MTU 协商与 GATT prepare/execute 分段、多设备并发；仍保留 v1 字符串 error。真实 SMP/系统配对在任何情况下都不属于纯 WS Mock 的能力。

**优先级建议：** 先按 2.5 完成基础多服务/动态读/逐特征订阅/周期通知；再根据目标 App 的 API 使用清单，从表中挑 1–2 项真正需要的实现（例如只用到 indication 值回调就先不扩 ack；只用到 ≤512 B 写入就先不做 MTU）。如果目标 App 明确依赖真实配对加密或自定义 descriptor，再评估 SDK 侧改造，不把这些不确定性带入核心重构。

---

## 3. 具体应该怎么改

### 3.1 模块映射（目标目录仅示意）

```text
simulator/
  src/
    wire/        WS v1 帧校验、鉴权、连接管理、op 路由
    core/        DeviceProfile schema/loader、GattDatabase、PeripheralRuntime、LinkContext
    behavior/    规则表编译/匹配、行为模块加载、触发分发、效果执行
    scheduler/   延迟/周期/取消、可注入时钟与随机源
    codec/       现有 protocol.mjs 抽为 frame-layout；payload 辅助函数
    trace/       GATT/行为/协议事件与历史适配
  packs/         legacy-vci、obd-ecu、demo-heart-rate、demo-uart
  server.mjs     仅组合根：创建 registry、绑定 WS
electron/
  bridge.mjs     运行编排：启动 Run、gateway、通知注入、历史；业务特判移出
  mock-text.mjs  v2 兼容导入/导出 + TXT 工装；v3 加载
  ui/            Devices / Runner / Behaviors / History
```

| 当前文件 | 处理方式 | 说明 |
| --- | --- | --- |
| `simulator/server.mjs` | 拆出 `wire/` 与通用设备路由；只保留组合根 | 认证、Origin、64 KiB、result 先于 event 等保持不变；改为 registry 按 deviceId/address 路由，逐 link 逐特征状态 |
| `simulator/project.mjs` | 保留旧 `compileProject` 门面到迁移完成；内部拆成 identity/设备模型、legacy 请求-应答适配器 | 把 `createProjectSession` 包成一个旧式行为后端，先保证 VCI/ECU/Thinkcar 字节不变，再逐块移除 |
| `simulator/protocol.mjs` | 抽为 `codec/frame-layout`；VCI/ELM327 预设与约束移入各自 Pack | 校验算法/流式解码/边界测试随模块移动；`vciBody`、`elm327` 不再属于核心预置 |
| `simulator/mock.mjs` / `scenario.mjs` | 作为行为引擎的“规则表”实现保留；匹配入口接受原始/解码两种视图 | `when/nextState/delayMs/noResponse/retry` 语义保留；新设备也可直接用规则表实现简单请求-应答 |
| `simulator/thinkcar.mjs` / `thinkcar-aes.mjs` | 迁入 `packs/legacy-vci` 行为模块；参数、密钥、状态机随 Pack 走 | 核心不再出现 Thinkcar 常量、优先级或 VCI 头校验；保留黄金向量测试 |
| `simulator/ecu.mjs` / `elm327.mjs` | 迁入 `packs/obd-ecu`，注册为行为 + 可选 Codec | OBD/ELM 仍是内置模板，不是核心引擎分支 |
| Echo 逻辑 / 默认设备 | 变成 `demo-uart`（或 `legacy-echo`）Pack | 旧 Echo 流程应继续可用，作为最简回归用例 |
| `electron/bridge.mjs` | 去掉 VCI/Thinkcar 字段、日志特判与“单 project”假设；改为 Run 管理 + 通用 trace | `mock.miss` 的 License 特判（83-88）移到 Pack 的 trace 装饰或移除；手动通知改为按 service/characteristic 目标 |
| `electron/mock-text.mjs` / `mock-storage.mjs` | 增加 v3 Profile/Pack 加载；保留 v2 导入迁移和 TXT 工装解析 | 先保持存储目录与文件格式兼容，不要同时改产品名/路径；解析失败不启用部分配置 |
| `electron/ui/{index.html,app.js,mock.js,project.js,...}` | 拆信息架构：设备库、行为编辑、运行台、历史；VCI 表单收进 Pack 专属编辑或高级 JSON | 详见 3.4；先做设备列表/GATT 树/运行台最小界面，再搬协议表单 |
| `ios/`、`android/` SDK | MVP 不改；将 VCI 专用 Demo、Thinkcar Swizzle 视为可选集成 | Thinkcar 原生 Hook / Xcode listener 放 `packs/thinkcar` 或独立集成目录，不进核心依赖 |
| 文档/测试 | `protocol/README.md` 冻结 v1；更新 `PROJECTS.md` / `ACCEPTANCE.md`；加 v3 schema、迁移、边界测试 | 不要把新架构写成“全 BLE 模拟”；明确非目标 |

### 3.2 迁移步骤（建议按此顺序落地）

**Phase 0 — 冻结基线（先做，不改行为）**
- 把现有 VCI 典型请求/响应、Thinkcar 黄金交互、ECU/ELM327 追踪固化为回归用例；本次已确认 Node 测试 48 + 57 通过，先把它们作为改造闸门。
- 新增架构边界测试：Core 源码不得引用 `thinkcar/ecu/elm327/vci/THE_SPECIFIC...`；Pack 只能依赖 Core 契约。
- 把 WS v1 作为显式外部契约（已有文档），确认不会在重构中改变 result/event 顺序、Base64、UUID 规范、写 ≤512 等。

**Phase 1 — 只抽接口，不改行为**
- 抽 `codec/frame-layout`、`behavior/rule-table`、`legacy request-response adapter`；新增 `HandlerRegistry`，把 Thinkcar/ECU 以适配器方式挂上。
- `compileProject` 保留为门面，内部拼装成旧行为；`startSimulator({ project })` 旧调用方式继续可用。
- 回归全绿后再进入下一步；此阶段不碰 UI，不删任何分支。

**Phase 2 — 通用核心 + 两款模板（第一版可用切片）**
- 实现 DeviceProfile v3、GattDatabase/PeripheralRuntime、逐特征值与订阅、行为触发/效果/Scheduler，以及稳定的 deviceId/address。
- 让 server 支持“一个运行中的通用设备”以及多服务 discover、动态 read、逐特征 subscribe、订阅/定时通知；旧 project 模式并行保留（通过 feature 分支或内部 legacy adapter）。
- 增加两个模板：`demo-heart-rate`（覆盖标准多服务、读、通知、周期、写入改状态）和 `demo-uart`（覆盖原始字节/帧 Codec、规则表、Echo）。
- 最小运行界面：在“运行台”选择设备/模板并启动，查看服务树与连接，能手动触发通知/改状态。暂时可以继续沿用现有 Mock 管理作为旧模式。
- **验收**：用 WS 测试客户端 + 至少一端真实 SDK/Demo（优先 iOS 模拟器）验证：扫描 → 连接 → 发现 3 服务 → 读 180A/180F → 订阅 2A37 收到周期心率 → 写 2A39 改变心率 → 断开后通知停止/重连恢复；同时旧 VCI 样例结果逐字节不变。此时已经能向团队演示“通用蓝牙 Mock”。

**Phase 3 — 把存量设备迁成 Legacy Pack，旧配置原样保留**
- VCI/Thinkcar/ECU/ELM327/Echo 的现有引擎作为 **Legacy Pack** 的内部实现，由 `packs/legacy-vci.mjs` 的 driver 适配器接入新的统一 WS 服务端；保留优先级（Thinkcar → 显式规则 → ECU）、每连接独立状态、整帧重试、静默规则遮蔽 ECU 等既有语义。
- **不把 v2 配置转换为 v3 Profile**：`version:2` 项目 JSON、规则分组、TXT 工装与 `projectSettings` 继续由旧项目模式与旧 Mock 管理 UI 原生消费，避免高风险数据迁移；v2 配置在 Legacy Pack 下逐字节保持原行为。
- 服务端与通用核心不再直接 import `thinkcar/ecu/elm327/project`；VCI 日志装饰移入 Legacy Pack，由 bridge 调用。旧 UI 结构与流程保持；新增能力以并列的设备库/通用设备模式提供。
- **验收**：旧 `project-vci-example.json`、`project-dpu-can-example.json`、`project-thinkcar-example.json`、`project-ecu-vci-example.json`、`project-elm327-example.json` 导入后行为/日志/字节结果与基线一致；TXT 工装 round-trip、旧 25 项 UI 测试通过。

**Phase 4 — 通用设备库、设备模式与可选能力**
- 新增**设备库**独立页面（内置模板 + 自定义 Profile JSON 编辑/校验/GATT 预览/保存/删除/复制）与联调台的**通用设备模拟**模式；保留旧 Mock 管理与旧页面。
- **不做多设备并发**：一次运行一台设备，`scan.result` 只返回当前设备；保留同一外设的多 GATT link（上限 16）和链路隔离。切换设备前停止当前 Run；不引入多设备注册表、多端口编排或“同时模拟手表+手环”。
- 按 2.6 的默认值模型实现可选能力：mtu/maxWriteLength（默认 512 写入上限）、indicationAck（默认 false）、自定义 descriptor（默认仅 CCCD）、pairing（默认 none）、广播扩展数据（默认不出现）；需要新 WS 操作的能力以可选 op 提供（pair、descriptor.read/write、indication.ack），默认关闭时不改变 v1 字段/事件/字节。本轮不改手机 SDK；需要扩展客户端的能力在文档中明确标注。
- CLI/headless、录制转 Profile、图形化行为编排不在本轮范围内。

### 3.3 规则表与行为脚本怎么分工

- **优先无代码**：大多数手环/传感器需求（静态读值、写入控制点、订阅后周期通知、简单状态）应能用 Profile + 规则/模板完成，让测试人员可直接编辑或从模板复制。
- **代码作为逃生口**：Thinkcar 这类含随机数、AES、复杂状态机、嵌套协议的逻辑放 JS 行为模块；模块只能拿到受限 Context 并返回 Effects，不能直接访问 Electron、文件系统或 socket。
- **安全边界**：本地内置 Pack 视为可信；导入第三方包时，行为脚本应在 Worker/子进程运行并默认无文件/网络权限，UI 明确提示“该包包含可执行行为”；纯声明式 Profile 不需要执行代码。不要把 Node `vm` 当作安全沙箱。
- **不要先造 DSL 或节点图编辑器**：规则表（现有形态）+ JS 模块先覆盖需求；等发现大量同类行为难以表达，再抽公共模板/小表达式。图形化节点编排不是当前瓶颈。

### 3.4 桌面端信息架构

当前“Mock 管理”同时承担规则库、设备配置、协议表单与运行选择，是通用化最明显的阻力。建议目标导航：

| 页面 | 职责 | 关键内容 |
| --- | --- | --- |
| **联调台（运行台）** | 选择并启动模拟，实时观察/注入 | 模拟模式：VCI 项目（旧）/ 通用设备（新）/ Echo；设备模式单选一台 Profile；Endpoint/Token、连接与会话、按特征手动通知、设备状态 JSON 应用、实时流量 |
| **设备库（新增）** | 管理通用外设定义 | 内置/自定义设备列表；复制为自定义、新建模板；Profile JSON 编辑与校验；GATT/行为摘要预览；保存/删除；自定义设备持久化 |
| **Mock 管理（Legacy 兼容，保留）** | VCI/Thinkcar/ECU 规则与原协议配置 | 现有分组/指令体/工装/项目协议/试匹配全部不变；由 Legacy Pack 消费 |
| **请求历史** | 复盘 | 复用现有历史与搜索；通用设备模式增加行为/状态事件查看 |

设备行为在 Profile JSON 的 `behavior.streams / rules` 中配置；本轮不单设“行为/规则”页面，也不做图形化编排。旧 VCI 协议表单继续作为 Legacy 模式专属编辑；TXT/JSON 工装导入保留；不要求写心率手环的人先理解“指令体项目”。

### 3.5 测试与验收补充

- 通用运行时：多服务 discover、动态 read、逐特征订阅、写 ack/无响应、订阅触发周期通知、退订停止、断链/重连清理定时器、双连接隔离（link vs device 状态）、随机种子/虚拟时钟可复现、队列上限与背压、慢消费者不阻塞控制路径。
- WS v1 端到端：至少一个多服务设备 + 手环模板；`scan.result` 始终只返回当前这一台设备（不做多设备/多条结果测试）；同一设备多 GATT link 的连接隔离/重连按现有能力回归。
- 可选能力：默认关闭时与现有 v1 行为/字节一致；每项启用后在 Phase 4 按 2.6 的语义单独验收，未启用的能力不阻塞基础模板。
- 兼容：现有 48 个 simulator 测试、57 个 Electron 测试、25 项 UI 测试继续全绿；旧样例 JSON 与 TXT 工装由 Legacy Pack 原路径回归。
- 新模板验收：设备库 + 通用设备模式用真实 WS 跑通 Heart Rate Band (Standard GATT)（扫描→连接→发现 3 服务→读 180A/180F→订阅 2A37 收到周期通知→写 2A39 改心率→手动改状态/注入通知→断开停止）；`demo-uart` 走 UART Echo (Raw Bytes)。原生 Demo 的 Swift/Android 实机验收如环境不可用则在验收文档中明确。
- 明确记录仍未覆盖：真实射频/SMP 配对/系统配对/云服务、第三方 App 劫持、未接入 SDK 的 App、可选指示确认/自定义 descriptor/pairing 的 SDK 映射（本轮仅服务端可选 WS 扩展）、Thinkcar 车型专有密钥以外的业务等。

---

## 4. GitHub 参考项目

> 搜索方式：GitHub 仓库搜索 + 读取 README/Architecture，并结合 GitHub API 元数据（查询时间 2026-12-19；star/状态为近似值，会变化）。搜索关键词包括 `BLE mock`、`BLE peripheral simulator`、`GATT simulator`、`Bluetooth mock`、`blemulator` 等。

**总体结论：** 没有发现同时满足“WS/远程桥接 + iOS/Android 现有 SDK + 桌面配置工作台 + 通用设备 Profile”的成熟开源项目。现有项目分布在三个层面，可分别借鉴：

- **应用层/API 级 BLE Mock**：Nordic 的 CoreBluetoothMock / Kotlin-BLE-Library mock、BLEmulator、ble-faker、mock-recorder。它们验证了“不改业务代码/用模拟外设替身”的方向，并给出 Profile/行为/测试 API 的设计。
- **完整 BLE 协议栈/真射频外设**：Bumble、bleno、GATTacker、Mockle。它们有完整 GATT 模型或 Profile 录制/回放能力，但要么太重，要么依赖真实 HCI/radio，不能直接替代当前 WS 架构。
- **场景/故障注入与 Mock 平台**：elmulator、Mockoon、WireMock。可借鉴场景定义、状态、延迟/断链/垃圾数据、录制回放与无头运行的产品化思路。

### 4.1 最相关的项目

| 项目 | 类型 / 状态（约） | 可借鉴的点 | 不能直接用的原因 |
| --- | --- | --- | --- |
| [google/bumble](https://github.com/google/bumble) | Python 全栈 BLE/Bluetooth 协议栈；约 605★；Apache-2.0；活跃 | GATT server/client、虚拟控制器、HCI/Android 模拟器集成；HCI 可走 USB/UART/VHCI/TCP/WebSocket（其 WebSocket 是 HCI 传输，不是本项目的 GATT 应用层 WS）；`CharacteristicValue(read/write)` 回调与事件驱动架构可参考，也可作为未来真射频/HCI 后端 | 不是 GATT 应用层 Mock；Python 独立运行时，接入现有 Node 联调台与 SDK 成本高；README 自述 alpha，会有破坏性变更 |
| [nordicsemi/IOS-CoreBluetooth-Mock](https://github.com/nordicsemi/IOS-CoreBluetooth-Mock) | Swift CoreBluetooth API 级 Mock；约 291★；BSD-3-Clause；活跃 | `CBMPeripheralSpec` 风格的声明式模拟外设、服务/特征、延迟与错误模拟；证明“无需射频即可跑 CoreBluetooth 逻辑”的测试模式 | iOS 专属、需要在 App 里改用 CBM 类/兼容层；不提供远程 WS 或桌面操作台；README 明示不支持 L2CAP、prepared write 与多数广告数据 |
| [nordicsemi/Kotlin-BLE-Library](https://github.com/nordicsemi/Kotlin-BLE-Library) | Android/JVM BLE 客户端库及其 mock 模块；约 539★；BSD-3-Clause；活跃（mock 标注 beta） | `PeripheralSpec` + `MockPeripheralServer` 定义 GATT，`onWrite` 返回成功/失败；`PeripheralSpecEventHandler` 处理连接/绑定，`simulateValueUpdate` / `simulateDisconnection` 模拟设备事件，并可按连接间隔/MTU/PHY 模拟耗时。**Spec → GATT Server → 事件处理器** 三层划分很值得参考 | 只适配该库的 client API；Android/JVM；mock 仍为 beta；不提供 WS 或桌面工作台 |
| [Polidea/blemulator_flutter](https://github.com/Polidea/blemulator_flutter) | FlutterBleLib 下层模拟；约 79★；最后实质更新约 2020、已停更 | `SimulatedPeripheral / SimulatedService / SimulatedCharacteristic`、广告间隔、异步 `onConnectRequest` 等 API 对设备建模有参考价值 | Flutter/FlutterBleLib 绑定；进程内模拟而非 WS；维护停滞 |
| [dmanto/ble-faker](https://github.com/dmanto/ble-faker) | Node 服务 + RN 桥 + 浏览器面板；MIT；很新、约 0★ | 与本项目最接近的架构思路：`gatt-profile.json` 定义 GATT、JS 设备逻辑按事件返回动作（reducer 返回特征值/vars/UI 字段）、由 React Native 侧替换 BLE 客户端接线并自动生成控制面板；可参考“Profile 与 device logic 分离 + 仪表盘”的形态 | 仅替换 `react-native-ble-plx`（Metro 重定向），不适用于现有 iOS/Android 原生 SDK；项目非常新、生态小，不宜作为生产依赖 |
| [WebBluetoothCG/ble-test-peripheral-android](https://github.com/WebBluetoothCG/ble-test-peripheral-android) | Android 真射频 BLE 外设 App；约 396★；已归档（2023） | 标准 GATT 模板：Battery 180F、Heart Rate 180D、Health Thermometer 1809；可借鉴标准服务/特征定义、手动改值/通知和 Web Bluetooth 测试流程 | 使用 Android 设备真实外设模式，不是软件 Mock；只覆盖 Android；已归档 |
| [securing/gattacker](https://github.com/securing/gattacker) + [DigitalSecurity/mockle](https://github.com/DigitalSecurity/mockle) | 真实 HCI 上的 BLE MITM / 设备伪造；GATTacker 约 858★（约 2018 年后基本停更）、Mockle 约 28★（约 2017 后基本停更） | GATTacker 的 `.adv/.srv.json` 结构、按特征/操作定义 hooks（可配 static 本地响应或 dynamic 转发原设备）、用 WS 把 GATT/ATT 转发到另一进程、dump/replay；Mockle 的“从真实设备录制 Profile 再回放”流程。对做“抓包→生成设备模板/回放”有启发 | 基于 bleno/noble 与真实蓝牙适配器，Node 依赖老旧；面向安全研究/MITM，没有确定性场景/时间模型；不能直接支持 iPhone 模拟器与现有 WS SDK |
| [Polidea/react-native-blemulator](https://github.com/Polidea/react-native-blemulator) / [larsthorup/react-native-ble-plx-mock-recorder](https://github.com/larsthorup/react-native-ble-plx-mock-recorder) | RN 侧 BLE 模拟/录制回放；约 21★ / 15★；后者 2024 年仍活跃 | 录制真实会话并在测试中回放、用 mock 替换客户端实现而非依赖真机，对“先录制再生成模板/场景”的产品功能有参考 | RN 生态绑定、API 层替代；不是远程设备行为模拟器 |
| [qadanm/elmulator](https://github.com/qadanm/elmulator) | 可脚本化 ELM327/BLE + TCP 适配器模拟器；MIT；项目很新、约 2★ | 同一 Scenario 引擎服务多传输（进程内、CoreBluetooth mock、BLE 外设、TCP）；场景 JSON 描述回复、分片、延迟、卡住、断链、垃圾数据；对本项目的“行为场景 + 故障注入 + 多传输”最有方法论参考 | 只针对 OBD-II/ELM327，Swift/Python 生态；规模很小；不能替代通用 GATT 模型 |
| [Mockoon](https://github.com/Mockoon/mockoon) / [WireMock](https://github.com/wiremock/wiremock) | HTTP API Mock 平台；约 8.5k★ / 7.5k★；MIT / Apache-2.0 | 可借鉴产品化能力：匹配规则、状态化场景、模板变量、延迟/故障、导入导出、录制/代理、CLI/无头运行、工作台体验；WireMock 的 stateful scenarios 与 Mockoon 的模板/规则编辑尤其接近“行为/规则”设计 | 不是 BLE 项目，不理解 GATT/外设/连接；不能直接模拟手环/手表 |

另核过 [google/rootcanal](https://github.com/google/rootcanal)（Android 虚拟 HCI 控制器，工作层级低于 GATT 应用，不是通用可编程外设）与 [deviceplug/btleplug](https://github.com/deviceplug/btleplug)（Rust Host 端 BLE 客户端库，不是模拟器），均不适合作为本项目的核心。已归档的 [noble/bleno](https://github.com/noble/bleno)（约 2.1k★，MIT，2021 年归档）是 Node 真实 HCI 外设 API 的经典参考（Service/Characteristic 回调），但也依赖真实射频且无场景/工作台，仅作设计参考。

### 4.2 对本项目的直接启发

1. **验证架构方向：** CoreBluetoothMock/BLEmulator/ble-faker 都采用“模拟外设 + 服务/特征 + 行为钩子/设备逻辑 + 控制面板/测试 API”，而不是继续堆请求-应答规则；这说明拆出通用 GATT/Behavior 层是正确方向。Nordic 的两个 mock 库（iOS 与 Kotlin）尤其清晰地拆成 **PeripheralSpec（广播/连接/MTU/PHY）→ GATT Server → 事件处理器**，可作为 Profile 与运行时对象划分的参考。
2. **保留本项目差异化：** 本项目用 WS 把 GATT 代理到电脑，能跨 iOS/Android、可在无蓝牙的模拟器/真机上使用，并有桌面联调台与历史；这些开源项目要么绑定平台/框架，要么要求真实无线电或虚拟 HCI（例如 Bumble 的 WebSocket 是 HCI 通道，而不是 GATT 应用层 WS），不能直接替代。
3. **行为实现有两派，可混合：** GATT 回调式（Bumble、bleno、Nordic mock）适合直接响应读写/订阅；JSON+hooks/reducer 式（GATTacker 的 static/dynamic hooks、ble-faker 的 `(state, event) => effects`）适合声明式 Profile 与可观测状态。我们的“规则表优先、JS 行为模块作逃生口、统一返回 Effects”介于两者之间，可同时覆盖无代码设备与 Thinkcar 类复杂状态机。
4. **把 Scenario 视作可选独立层：** elmulator 把分片、延时、卡住、断连、垃圾输入和期望 trace 独立成场景；GATTacker 提供 dump/replay；WireMock 用显式 scenario state 绑定请求。通用化时建议保留“Scenario = 时间线/故障/期望/回放”这一概念，但 MVP 先用行为模块 + Scheduler/effects 表达，不必一开始就设计完整场景 DSL；等录制回放与 CI 需求明确后再抽层。
5. **优先借鉴 CoreBluetoothMock/Kotlin mock 的 Spec 思路和 ble-faker 的 Profile+logic 分离，而不是引入它们的运行时。** Bumble 适合作为未来“真射频/HCI 后端”或 GATT 语义参考；elmulator/Mockoon/WireMock 适合参考场景、状态、故障注入、导入导出和无头运行。
6. **不要直接引入“通用模拟器”依赖：** 现有协议引擎、规则场景、历史与传输安全测试是宝贵资产；引入外部框架会带来新的运行时/语言/打包/安全边界，却仍需自己解决 WS 桥和双端 SDK。

---

## 5. 风险、边界与建议确认的问题

### 主要风险与应对

| 风险 | 应对 |
| --- | --- |
| 把“通用”理解成支持全部 BLE 语义（配对、HID、系统服务、音频、OTA），范围失控 | 先明确“应用层 GATT Mock”边界；以目标 App 实际调用的 API 为准；WS 扩展按需逐项做 |
| 旧 VCI/Thinkcar/ECU 回归 | 冻结黄金用例；旧运行时先保留为适配器；Pack 迁移完成并全绿前不删旧路径；保持 v2 导入兼容 |
| v2“顶层分组 = 项目”的语义迁移复杂 | 本轮不做 v2→v3 转换：v2 由 Legacy Pack 原生保留、旧 UI 原样服务；新通用设备统一用 v3 DeviceProfile 与独立设备库；两套数据互不改写 |
| 导入的 JS 行为包执行任意代码 | 本地内置 Pack 可信；第三方 Pack 运行在 Worker/子进程中、默认无文件/网络权限，导入时明示；纯声明式 Profile 优先 |
| 周期通知/随机值导致测试不稳定 | 注入 Scheduler、随机种子与虚拟时钟；用确定性测试覆盖周期、延迟、取消、重排；真实时间测试只验证集成行为 |
| 状态分裂（decoder、session counters、scenario、ECU/Thinkcar、队列）在重构中出 bug | 新行为统一返回 Effects + 原子 commit；先用适配器包旧状态机；增加失败不推进、队列溢出、断链取消的对照测试 |
| Android/iOS SDK 的隐藏差异 | 基础范围不改 v1、不改 SDK；把 deviceId+address 固定成对；跑双端 Demo；可选能力按 2.6 逐项启用并补对应双端测试后再宣布支持 |
| 可选 GATT 能力改变默认行为，导致旧 App 或旧配置回归 | 每个可选字段的默认值 = 当前行为并集中管理；Profile 不配置时不改变 v1 字段、字节与事件顺序；每项能力都要有“默认关闭”回归用例 |
| 把“配对/加密可选项”误认为能模拟真实 SMP | 2.6 明确仅模拟 App 可见的绑定/加密状态；真实链路加密与系统配对 UI 需在 SDK/Hook 层评估或使用真实设备，不承诺纯 WS 完成 |
| 期望“任意手环/手表 App 都能直接 mock” | 在项目文档和销售/测试口径中写清：App 必须接入 BLE2WiFi SDK/Hook；第三方闭源 App、系统配对、厂商云依赖不在范围内 |

### 已确认范围（2026-12-19）与仍沿用的假设

**已确认：**

1. 目标手环/手表 App 都能集成现有 BLE2WiFi SDK/Hook → WS 桥方案成立；不将“接管第三方闭源 App”作为需求，但仍保留该边界说明。
2. indication 确认、descriptor、MTU/长写、配对/加密、广播厂商数据等是“需要但可选项、有默认参数” → 采用 2.6 的默认值 + 可选配置 + 按需扩展方案；不进入首个通用 MVP。
3. 一次运行只模拟一台设备，不考虑同时模拟多台 → 不做多设备注册表、并发扫描与多端口编排；保留同一设备的多 GATT link 能力。

**尚未单独确认、本方案先按以下假设推进：**

4. 设备逻辑作者兼顾测试与开发：规则表/表单优先给测试人员，JS 行为模块给开发人员；先做规则表 + 模块骨架，不押注单一作者形态。
5. VCI / Thinkcar / ECU 继续作为兼容性回归门禁：迁为内置 Pack，并以逐字节黄金用例验收；通用验收先用 Heart Rate Band (Standard GATT) 模板。

### 推荐的第一步

如果现在就要启动改造，建议先做一个 **可演示的纵向切片**（不先重排 UI、不先删旧逻辑；具体工期取决于人手与对现有测试的熟悉程度）：

1. 固化旧用例 + 加 Core/Pack 边界检查；
2. 实现最小通用 GATT Core：单设备运行（保留同一设备的多 GATT link）、多服务/特征、逐特征读/写/订阅、稳定 deviceId/address、周期/延迟 Scheduler；
3. 做一个 Heart Rate Band (Standard GATT) Profile + 行为模块（180D/180F/180A），用现有 WS v1 跑通 iOS/Android 桥接 Demo；
4. 在运行台增加“选择通用设备（单选一台）”入口；旧项目模式保持原样；
5. 验证通过后，再按 Phase 3 把 VCI/Thinkcar/ECU 迁成 Pack，最后做信息架构与 Phase 4 可选能力。

首个切片只覆盖 2.6 的默认值路径（基础 GATT；不启用 indication ack、自定义 descriptor、MTU 协商、广播扩展等）；可选能力在 Profile 中预留字段，按目标 App 的实际使用逐项实现和验收。这样能最早验证“通用蓝牙 Mock”对真实手环/手表类 App 的价值，同时不会在迁移存量 VCI 行为时失去可回归的基线。
