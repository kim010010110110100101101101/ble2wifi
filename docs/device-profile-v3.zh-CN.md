# 通用设备 Profile v3 与可选能力

> [English](device-profile-v3.md) | **简体中文**

> 适用版本：本轮通用蓝牙 Mock 改造（2026-12-19）。Schema 版本：`schemaVersion: 3`。
>
> 通用设备通过“设备库 / 通用设备模拟”使用；旧的 VCI / Thinkcar / ECU / ELM327 项目仍使用 v2 项目配置和“项目指令体模拟”模式，由 Legacy Pack 原生支持，不在本文档的 Profile 格式内。
>
> **新用户建议先看** [用 JSON DeviceProfile 对接自己的 BLE 协议](custom-protocol-guide.zh-CN.md)（Path A 5 分钟教程）与可运行示例 [examples/custom-device](../examples/custom-device/README.zh-CN.md)；无头运行：`npm run serve -- --profile examples/custom-device/device-profile.json`。

## 1. 最小示例：心率手环

```json
{
  "schemaVersion": 3,
  "id": "demo.heart-rate-band",
  "name": "Heart Rate Band (Standard GATT)",
  "description": "180D Heart Rate / 180F Battery / 180A Device Information; periodic notifications after subscribing; write to the control point to change the heart rate.",
  "category": "wearable",
  "peripheral": {
    "deviceId": "2f7a4c2e-8f13-4b3e-9a57-0b6e5c7d8e01",
    "address": "02:00:00:00:00:42",
    "name": "HR-Band",
    "rssi": -46,
    "chunkSize": 20,
    "notificationIntervalMs": 0
  },
  "options": {
    "mtu": null,
    "maxWriteLength": null,
    "indicationAck": false,
    "pairing": "none"
  },
  "gatt": {
    "services": [
      {
        "uuid": "180D",
        "characteristics": [
          { "uuid": "2A37", "properties": ["notify"], "value": "00 48" },
          { "uuid": "2A39", "properties": ["write"], "value": "00 48" }
        ]
      },
      {
        "uuid": "180F",
        "characteristics": [
          {
            "uuid": "2A19",
            "properties": ["read", "notify"],
            "value": "56",
            "read": { "bytes": [{ "u8": "state.battery" }] }
          }
        ]
      },
      {
        "uuid": "180A",
        "characteristics": [
          { "uuid": "2A29", "properties": ["read"], "value": { "text": "BLE2WiFi Demo" } },
          { "uuid": "2A24", "properties": ["read"], "value": { "text": "HR-Band" } }
        ]
      }
    ]
  },
  "state": { "heartRate": 72, "battery": 86 },
  "behavior": {
    "initialState": "start",
    "streams": [
      {
        "id": "heart-rate",
        "characteristic": "180D/2A37",
        "everyMs": 1000,
        "delayMs": 0,
        "start": "subscribe",
        "value": { "bytes": [0, { "u8": "state.heartRate" }] }
      }
    ],
    "rules": [
      {
        "name": "Set heart rate",
        "characteristic": "180D/2A39",
        "match": { "type": "hex", "value": "01 ?? **" },
        "set": { "heartRate": { "u8": "payload", "offset": 1 } },
        "notify": [
          {
            "characteristic": "180D/2A37",
            "value": { "bytes": [0, { "u8": "state.heartRate" }] }
          }
        ]
      }
    ]
  }
}
```

说明：`2A37` 的通知值 = 标准心率测量 Flags(`0x00`，8 位 BPM) + BPM；`2A19` 读取时实时计算电量；写入 `2A39` 的 `01 <bpm> ...` 会更新设备状态并立即通知新的心率。`everyMs` 演示用 1000；自动化测试可使用 10–40ms 的自定义 Profile。

示例的 `name`、`description` 与规则名与内置 Heart Rate Band Pack 的存储值一致，属于英文数据名；界面词典与中文 CLI 模式都不会翻译数据名。

## 2. 字段定义

### 2.1 顶层

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `schemaVersion` | 是 | 必须为 `3` |
| `id` | 是 | 稳定标识，1–64 字符，`[a-z0-9][a-z0-9._-]*`；内置 ID 不可被自定义覆盖 |
| `name` | 是 | 设备库显示名，1–64 字符 |
| `description` | 否 | 说明，≤256 字符 |
| `category` | 否 | 分类标签，≤32 字符（如 `wearable`、`sensor`、`uart`、`custom`） |
| `peripheral` | 是 | 外设身份与广播、通知分片配置，见 2.2 |
| `options` | 否 | 可选 GATT 能力，缺省使用默认值，见第 4 节 |
| `gatt` | 是 | 服务/特征数据库，见 2.3 |
| `state` | 否 | 设备级状态对象，默认 `{}`；同一设备的所有 GATT link 共享 |
| `behavior` | 否 | 声明式行为（流、规则），见第 3 节 |

### 2.2 peripheral

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `deviceId` | 由 `id` 派生的稳定 UUID | iOS SDK 的 `CBPeripheral.identifier`；建议自定义设备显式指定 |
| `address` | 无（必填） | MAC 地址（`02:00:00:00:00:42`）；输入可带大小写/空白，编译后规范化为大写；Android SDK 使用。设备库须保证同一运行中身份稳定 |
| `name` | 同 Profile.name | 广播名（1–64 字符） |
| `rssi` | `-46` | 扫描结果 RSSI，整数 -127..20 |
| `chunkSize` | `20` | 通知每条 WebSocket `notification` 的最大字节数（1–512） |
| `notificationIntervalMs` | `0` | 同一通知分片之间的间隔（0–60000ms） |
| `manufacturerData` | 不输出 | 可选扩展：Hex 字符串，启用后出现在 `scan.result.manufacturerData`（大写无空格 Hex） |
| `serviceData` | 不输出 | 可选扩展：`[{ uuid, hex }]`，启用后出现在 `scan.result.serviceData` |
| `txPower` | 不输出 | 可选扩展整数，出现在 `scan.result.txPower` |
| `appearance` | 不输出 | 可选扩展整数（如 `0x0340`），出现在 `scan.result.appearance` |
| `advertiseFlags` | 不输出（Android 侧默认合成 `0x06`） | 可选扩展整数 0–255，出现在 `scan.result.advertiseFlags`；Android `ScanRecord.getBytes()/getAdvertiseFlags()` 使用 |
| `serviceSolicitationUuids` | 不输出 | 可选扩展 UUID 数组（最多 16 项，16/32/128 位输入规范化为 128 位），出现在 `scan.result.serviceSolicitationUuids`；Android `getServiceSolicitationUuids()/getBytes()` 使用 |

未配置广播扩展字段时，`scan.result` 仅包含 `scanId, deviceId, address, name, rssi, serviceUuids`（与现有 v1 一致）。`scan.start.serviceUuids` 过滤：空数组匹配；否则任一服务 UUID 命中即匹配。`scan.result` 始终只返回当前运行的一台设备。

### 2.3 gatt

每个 Service：`{ "uuid": "180D", "characteristics": [ ... ] }`；服务/特征 UUID 可为 16/32/128 位表示，编译后统一为小写 128 位 UUID。同一服务内特征 UUID 不重复。

每个 Characteristic：

| 字段 | 说明 |
| --- | --- |
| `uuid` | 特征 UUID（必填） |
| `properties` | 数组，元素为 `read`、`write`、`writeWithoutResponse`、`notify`、`indicate`；至少一个；转换为 BLE 标准位：read 0x02 / writeNoResponse 0x04 / write 0x08 / notify 0x10 / indicate 0x20 |
| `value` | 初始值，ValueSpec，缺省空字节 |
| `read` | 可选 ValueSpec；每次 read 重新求值并更新当前值；未配置时 read 返回当前值（可能已被初始值、通知 effect 或 stream 更新） |
| `descriptors` | 可选自定义 descriptor 数组：`{ uuid, value?: ValueSpec, readable?: true, writable?: false }`；不包含 CCCD 0x2902（CCCD 继续由 SDK/桥的 subscribe 逻辑自动合成）。声明后 `discover` 对应特征会带 `descriptors: [{uuid, readable, writable}]`，可用可选 WS op 读写（第 5 节） |

读/写/订阅权限严格按 properties：
- `read`：特征需有 `read`，否则错误（例如 `Characteristic is not readable`）。
- `write`：`withResponse:true` 需 `write`；`withResponse:false` 需 `writeWithoutResponse`，否则 `Unsupported write type`（与 Legacy 现有错误文案一致）。
- `subscribe`：特征需有 `notify` 或 `indicate`，否则错误。
- 未知服务/特征：`Unknown characteristic`（与现有 WS 语义一致）。

当前值规则（供读/通知/规则理解）：
- 写入成功时，会把写入字节更新到被写特征的当前值（即使规则未命中或只做 ack）。
- 规则的 `notify` 与 stream tick 会更新目标特征的当前值；目标未订阅时只更新当前值，不发送事件；目标已订阅时排队发送（分片、notificationIntervalMs、退订清理见 3.3/3.4）。
- `read` 始终优先使用特征的 `read` 表达式重新求值；没有 `read` 时返回当前值。因此“按固定字节通知”不会覆盖带动态 `read` 的特征读值。

### 2.4 state 与并发

- `state` 是设备级 JSON 对象（跨该设备的所有 GATT 连接共享）。每次运行使用自己的状态副本；同一设备重连/新 link 看到的是当前运行中的状态，而不是重置为 Profile 初始值；停止/重新启动 Run 后才回到初始状态。
- 每连接独立的状态：订阅集合、已启动的流、behavior 状态（`whenState/nextState`）、分片/延迟队列。
- 断开清理该 link 的流、定时器、队列；不影响其他 link 或其他 link 已经读取过的设备状态。
- 手动“应用状态”会把传入对象合并进设备状态（顶层键覆盖/新增，不删除未提交的键）；下一次 stream tick / read 使用新值。

## 3. ValueSpec、Streams 与 Rules

### 3.1 ValueSpec（字节输出）

| 形式 | 示例 | 结果 |
| --- | --- | --- |
| Hex 字符串 | `"00 48"` | 2 字节 `00 48` |
| 文本 | `{ "text": "Demo" }` | UTF-8 字节 |
| 负载回显 | `{ "payload": true }` | 当前触发事件（write）的完整原始字节；只允许用于规则 `notify.value`（及 hooks 原始 bytes）；特征 `value/read`、stream `value`、descriptor `value` 没有 payload，编译时拒绝引用 |
| 字节构造 | `{ "bytes": [2, { "u8": "state.heartRate" }] }` | 逐项拼字节 |

`bytes` 成员：
- 整数 `0..255`：直接写入一字节。
- `{ "u8": src, "offset"?: n }`：取 1 字节无符号整数；整数值写为 1 字节。
- `{ "u16le"|"u16be"|"u32le"|"u32be": src, "offset"?: n }`：取对应整数并写入 2/4 字节；输出到字节数组时写相应宽度。
- `{ "ascii": src, "offset"?: n, "length"?: m }`：src 为 `state.*` 时转 ASCII 字符串；src 为 `payload` 时从 offset 取 length 字节（缺省到 payload 末尾）按 ASCII 写入；长度必须足够。
- `src`：`"state.<key>"`（Round 3 支持 `state.a.b` 嵌套）、`"link.<key>"` 或 `"payload"`。`payload` 必须配合 `offset` 读取整数字段（或用 ascii 截取）；越界/类型不符给出明确错误。
- 字节构造中可嵌套 `{ "bytes": [...] }`（可选便利，非必须）。

`state.<key>` 的值须为整数（数值提取）或可转 ASCII 的字符串（ascii）。整数输出宽度不足/溢出时报错（如 `u8` 超出 0..255）。

### 3.2 规则标量（规则 `set` 的值）

- JSON 字面量：数字、字符串、布尔、null、数组/对象（原样写入状态）。
- `{ "u8": "payload", "offset": 1 }` 等整数提取：写入对应整数。
- `{ "ascii": "payload", "offset": 2, "length": 8 }`：写入截取的 ASCII 字符串（去尾部 `\0`）。
- `{ "state": "otherKey" }`：读取当前状态的值复制到目标键。
- `{ "u8": "state.foo" }`：读取状态整数。
- 相对算术：`{ "add": <安全整数>, "mod"?: <正安全整数>, "min"?: <安全整数>, "max"?: <安全整数> }`（Round 3 规范形式为 `{ "$relative": { ... } }`，旧 `add` 仍兼容）。读取**目标键**当前整数值 `current`，计算 `current + add`；配置 `mod` 时对结果取非负模 `((v % mod) + mod) % mod`（不能与 min/max 同用）；否则按可选的 `min`/`max` 夹取（要求 min ≤ max）。目标键缺失/非整数/超出安全整数范围/格式非法时报错。仅可用于已知目标键的规则 `set` 或 stream `set`；其他上下文使用需自行提供 current 或报错。**保留键提示**：对象只要含自有键 `add` 即按相对算术解析；旧 Profile 若需把含 `add` 键的普通 JSON 对象作为字面量写入状态，需避免该键或包装为其他结构。

规则 `set` 的求值顺序：先按 JSON 键顺序求值所有值（读取的是应用前状态，多键相对算术都基于写前状态），若任一项失败则整条规则失败且不修改状态/不发送通知；全部求值成功后一次性写入状态。通知的 `value` 在上述状态写入后求值（因此可以引用新状态）。

### 3.3 Streams（设备主动周期通知）

```json
{
  "id": "heart-rate",
  "characteristic": "180D/2A37",
  "everyMs": 1000,
  "delayMs": 0,
  "start": "subscribe",
  "once": false,
  "set": { "count": { "add": 1, "mod": 256 } },
  "value": { "bytes": [0, { "u8": "state.heartRate" }] }
}
```

- `characteristic` 使用 `"service/char"` 简写（4/8/16/32/128 位 UUID 均可，如 `"180D/2A37"`、`"FFF0/FFF1"`）或 `serviceUuid + characteristicUuid` 两个字段（若同时提供，需一致）。解析后与 GATT 中特征匹配；不存在则编译失败。通知目标必须具有 `notify` 或 `indicate` 属性。
- `start`：
  - `"subscribe"`（默认）：当某 link 订阅该特征时启动该 link 的流；退订时停止并清理。订阅后先等待 `delayMs` 再发送第一帧，之后每 `everyMs` 发送一次。`delayMs:0` 表示在 subscribe 结果发出后的下一个事件循环发送。
  - `"connect"`：link 建立时启动；只有目标特征被订阅时才发送通知（未订阅期间定时器可以运行但不投递），退订不停止、断链停止。
  - `"manual"`：不自动启动；由规则的 `startStreams` 启动，`stopStreams` 或断链停止。
- 同一 link 同一 stream id 已运行时不重复启动；规则 `startStreams` 对已运行流为幂等；`stopStreams` 对未运行流无操作。
- `once: true`（可选）：该流只发送首个 tick 后自动停止，不再调度下一次；缺省/ false 为周期流。normalized profile 中仅在 true 时输出 `once`。
- `set`（可选）：每 tick 先基于 **tick 前状态** 求值全部 ScalarSpec（支持 3.2 的相对算术），全部成功后提交状态（记录 `state.change` 活动），再以**新状态**求值 `value` 并更新目标特征当前值/通知；任一 `set` 或 `value` 求值失败时本 tick 的 set、value 更新、通知均不生效，记录 `behavior.error` 并停止该流（与 tick 求值失败的既有清理一致）。normalized profile 中空 set 省略。
- 每次 tick 按以上顺序求值并更新目标特征当前值，再按 `chunkSize`/`notificationIntervalMs` 排队发送事件（未订阅则只更新当前值，不发送事件）。一个 link 的多个流/通知按触发顺序 FIFO 排队；队列上限沿用 1 MiB/连接（超限记 `behavior.error`，不影响服务端）。
- 退订（subscribe 启动的流）、link 断开、driver.close 清理相关定时器和待发队列；延迟通知的待发定时器也在退订时取消；重复 start 不会泄漏定时器。

### 3.4 Rules（写入触发的规则）

```json
{
  "name": "Set heart rate",
  "whenState": "ready",
  "nextState": "ready",
  "on": "write",
  "characteristic": "180D/2A39",
  "match": { "type": "hex", "value": "01 ?? **" },
  "set": { "heartRate": { "u8": "payload", "offset": 1 } },
  "delayMs": 0,
  "notify": [
    { "characteristic": "180D/2A37", "value": { "bytes": [0, { "u8": "state.heartRate" }] } }
  ],
  "startStreams": [],
  "stopStreams": [],
  "disconnect": false
}
```

- `on` 缺省为 `"write"`；Round 3 已扩展为 `write/read/subscribe/connect/disconnect`，语义与约束见 §8.2。write 规则必须给 `characteristic`（必须是 supports write/writeWithoutResponse 的特征；不要求与规则目标相同）。
- `match`：
  - 省略或 `{ "type": "any" }`：匹配任意非空/空载荷（写入载荷不超过写上限即可；空载荷也允许）。
  - `{ "type": "hex", "value": "..." }`：复用现有 `compileHexMatch` —— 完整字节精确匹配、`??` 忽略指定字节、末尾 `**` 允许任意尾部；至少保留一个固定字节，响应/匹配均不区分 Hex 大小写与空白。
  - `{ "type": "text", "value": "GET_STATUS" }`：按 UTF-8 编码后完整字节精确匹配。
  - `{ "type": "json", "value": { ... } }`：将完整 payload 解析为 JSON 对象并匹配所有列出的顶层字段（等值、深层比较；允许额外字段）；非对象/非法 JSON 不匹配；空对象非法。语义与现有 Mock JSON 规则一致。
- 规则按数组顺序匹配，第一条 `whenState` 满足（未配置即任意）且 `match` 命中的规则执行，其余规则不执行。未命中：写操作仍正常 ack（除非 driver 层校验失败），不产生通知/状态变化，并记录 `behavior.miss` 活动（含触发特征与 payload 长度）；命中的规则记录 `behavior.hit`，行为执行失败记录 `behavior.error`（均可在流量/历史中看到）。Legacy 模式继续记录 `mock.hit`/`mock.miss`/`protocol.*`。全局活动顺序保持 result 先于相关通知事件。
- `set`：见 3.2；成功后同一条规则的 `notify` 才生效；状态更新对后续 link/读取可见。
- `notify`：单个对象或数组；目标特征必须有 `notify` 或 `indicate`；`delayMs` 可覆盖规则级延迟（规则 `delayMs` 与通知 `delayMs` 相加）；延迟由调度器管理，断链后取消；延迟期间后续规则/通知不阻塞。
- `startStreams` / `stopStreams`：规则命中后按顺序作用于当前 link；`disconnect:true` 在该规则即时效果与零延迟通知排队后、下一事件循环请求服务端断开当前 link（记 `disconnected` 事件；为可选能力，默认 false）。若该规则还带未到期的延迟通知/延迟分片，它们会随 link 清理被取消（不会在断开后补发）。
- 无 `notify` 且无 `set` 的规则是合法的“静默/仅状态/仅流控制”规则。
- Round 3 已支持条件 `if`、时间 `now`、随机 `random`、`whenState` 等（见 §8.4）；循环、加密、任意脚本仍请使用 Legacy Pack 或受信任 Pack 的 JS hooks（仅代码注册，不开放 UI 脚本上传）。

### 3.5 JS hooks（受信任 Pack 扩展点）

Pack 模块可在编译或创建运行时提供 hooks；除代码注册外，现可通过 CLI `--pack` 或 Electron 设备库“导入 Pack”加载本地受信任 Pack（见 [hooks / Pack 加载入口](hooks-and-packs.zh-CN.md)）。设备库不提供在线代码编辑/脚本上传；Pack 会在主进程/CLI 中执行任意 Node 代码，只导入可信文件：

```js
createDeviceRuntime(compiled, {
  hooks: {
    onConnect({ connectionId, state }) {},
    onSubscribe({ connectionId, characteristic, enabled, state }) {},
    onWrite({ connectionId, characteristic, characteristicKey, bytes, state }) {
      // characteristic 为显示简写（标准 16-bit 如 '180D/2A37'，自定义 128-bit 为完整 uuid/uuid）；
      // characteristicKey 始终是规范化 128 位 key。可返回 effects；value 可为 Buffer/Uint8Array/字符串。
      return { set: { heartRate: bytes[1] }, notify: [{ characteristic: '180D/2A37', value: Buffer.from([0, bytes[1]]) }] };
    },
    onRead({ connectionId, characteristic, state }) {
      // 可返回字节值（Buffer/Uint8Array/数组/字符串），或 { value?, set?, notify?, startStreams?, stopStreams?, disconnect? }；
      // value 缺省时回退声明式 read/当前值；effects 与 onWrite 使用同一原子应用路径，可读触发通知。
      return {
        value: Buffer.from([7]),
        notify: [{ characteristic: '180D/2A37', value: Buffer.from([0, 7]) }],
      };
    },
    onDisconnect({ connectionId, state }) {}
  }
});
```

hooks 先于声明式 rules 执行；hooks 返回 effects 后仍会执行命中的声明式规则（如同时存在）。hooks 抛错按行为错误记录，不崩溃服务端。

- hooks 必须为同步函数（运行时不 await 返回值）；async/Promise 返回值会被当作非法 effect 记录 `behavior.error`。
- `onConnect`/`onSubscribe` 的 effect 与 connect 流在 `connect` / `subscribe` 结果发出后的下一事件循环执行（不会抢先于 result）；`onDisconnect` 在链路清理时调用。
- hooks 的 `notify` 支持 `Buffer/Uint8Array/字符串/整数数组`，目标支持 `characteristic: "service/char"` 或 `serviceUuid + characteristicUuid`；`delayMs` 0–60000。
- `onRead` 返回对象时：`value` 可选；其余字段按 effects 处理。effects 校验/应用失败时不产生部分状态/通知，记录 `behavior.error`，读值回退声明式 `read`/当前值（与 hook 抛错时一致）。`onRead` 成功返回的 value 若存在，会更新并作为本次读结果。若未给 `value` 且同时带 `set`，本次声明式读值按 effects 提交前的当前状态计算，`set` 随后生效、下一次读可见。
- 受信任 Pack 通过 `compileDevice({ profile, hooks })` / `startSimulator({ device: { profile, hooks } })`、`simulator/pack-loader.mjs` 的 `loadPackFile`/`loadPackSource`，或 CLI `--pack` / Electron 设备库“导入 Pack”注册；内置演示 Pack 全为声明式、不使用 hooks。外部 Pack 的 Electron 导入为会话级、只读，不写 `devices.json`。

## 4. 可选 GATT 能力（默认值 = 当前行为）

Profile 的 `options` 全部可省略：

| 字段 | 默认 | 取值 / 行为 |
| --- | --- | --- |
| `mtu` | `null` | `null` 或 23–517；设置且未显式给 `maxWriteLength` 时，有效单次写入上限 = `min(512, mtu - 3)`。Generic `connect` 结果会附带该值（null 表示未配置）；Android `requestMtu` 可经可选 `mtu.request` 获得授予值并更新该 link 的 mtu/chunkLimit（总 writeLimit 不变，见 §8.6）；不进行真实 ATT MTU 交换 |
| `maxWriteLength` | `null` | `null` 或 1–8192；作为单次完整值总上限（默认 512）。显式 >512 时可通过单块或 `offset/final` 分片写入 ≤8192 总值（Round 3；见 §8.6）；不是真实 GATT prepare/execute 分段 |
| `indicationAck` | `false` | 仅对 **indicate-only**（有 indicate、无 notify）特征的自动/手动通知启用确认流控：事件带 `notificationId`/`ackRequired:true` 且整值单个事件发送；同一 link 的后续通知在客户端发 `indication.ack`（带对应 notificationId）前暂不发送；退订该特征或通过 `stopStreams` 停止其流会清除对应待确认项并释放其他排队通知。默认关闭时 indication 特征按普通 notification 事件发送、按 `chunkSize` 分片且不带 ack 字段。iOS/Android SDK 已映射自动确认 |
| `pairing` | `"none"` | `"none"`：不检查配对；`"required"`：link 建立后为未配对，read/write/subscribe/descriptor 操作返回错误 `Link is not paired`，直到客户端发可选 WS `pair`。iOS/Android SDK 会在首次遇到该错误时自动发 `pair` 并重试一次（模拟系统配对握手）；只模拟 App 可见门禁，**不模拟真实 SMP/链路加密/系统配对 UI/真实系统 bond 广播**（Android Mock 的 BONDING/BONDED 广播见 §8.1/Android README） |
| `descriptors`（特征级） | 未声明 | 见 2.3；默认无自定义 descriptor，`discover` 不输出 `descriptors` 字段（形状与现有 v1 一致）；自定义 descriptor 禁止声明 CCCD `0x2902`（由 SDK/桥合成）。iOS/Android SDK 现在会解析并读写已声明 descriptor |

补充约束：
- 默认配置下通用设备写入 >512 仍由服务端返回 `Invalid value`（保持既有行为）；配置更小上限时超限返回 `Value exceeds write limit (N bytes)`。配置显式 `maxWriteLength > 512` 时，WS 层允许 `max(512, writeLimit)` 的完整值/分片通过，由 runtime 按配置上限校验；Legacy/Echo 仍固定 512。Round 3 在已知 mtu 时按 chunkLimit 分片，见 §8.6；不是真实 ATT 分段。
- 写入上限校验发生在 base64/属性校验之后、写 ack 之前；不会产生部分状态或通知。
- 配对门禁只作用于通用设备 driver；Legacy 模式不受影响。
- Native SDK 映射（本轮）：iOS/Android 自动处理 pair 重试、indication.ack、descriptor 读写、广播 manufacturerData/serviceData/txPower、connect `maxWriteLength` 与 Android requestMtu；旧 WS 客户端仍可忽略新字段并用默认关闭的配置保持兼容。`appearance` 无标准 ScanRecord API：iOS 未暴露；Android Mock 扩展 `getAppearance()`/`getRawManufacturerData()` 可用（非标准 android.jar 方法）；WS `scan.result` 始终携带该字段。真实系统 bond 广播、SMP/链路加密不模拟。
- “indicate” 属性本身不是可选开关：Broker 按标准属性位下发；indicationAck 只控制是否等待确认。
- Round 3 已实现 GATT 状态码 `gattStatus`、特征 faults 与写规则 fail（见 §8.1）；错误结果仍保留 `ok:false, error:string` 并可附 `gattStatus`。

## 5. 可选 WS 扩展操作

所有操作沿用现有帧：`{"v":1,"kind":"request","id":"...","op":"...",...}`，成功返回 `{kind:"result", id, ok:true, ...}`，失败为 `ok:false, error:string`（Round 3 可附可选 `gattStatus`）；结果先于相关事件。旧客户端会忽略未知事件字段；新操作只有客户端主动发送才生效。

| op | 请求字段 | 成功结果 | 说明 |
| --- | --- | --- | --- |
| `pair` | `connectionId` | `{}` | `pairing:"required"` 时标记当前 link 已配对；其他配置下无效果但返回 ok |
| `descriptor.read` | `connectionId, serviceUuid, characteristicUuid, descriptorUuid` | `{ value }` | 读取特征上声明的自定义 descriptor，返回 Base64 字节 |
| `descriptor.write` | 同上 + `value`（Base64） | `{}` | 写入可写 descriptor（可写时更新当前值；不可写返回错误） |
| `indication.ack` | `connectionId, serviceUuid, characteristicUuid, notificationId` | `{}` | 确认指定的待确认 indication；`notificationId` 必填，缺失/不匹配/无待确认项返回错误 |
| `mtu.request` | `connectionId, mtu`（23–517 整数） | `{ mtu, maxWriteLength }` | 返回授予值 `min(requested, options.mtu ?? 517)` 与总 writeLimit，并更新该 link 的 mtu/chunkLimit（见 §8.6）；不进行真实 ATT MTU 交换（Android `requestMtu` 映射此操作） |

Generic `connect` 成功结果附带 `{ maxWriteLength, mtu }`（旧字段/旧客户端兼容）；Legacy 仍为空结果。iOS/Android SDK 读取 `maxWriteLength` 作为写入上限/最大写长度。

`indicationAck` 启用时的事件示例（仅 for indicate-only 特征）：

```json
{"v":1,"kind":"event","event":"notification","connectionId":"link","serviceUuid":"...","characteristicUuid":"...","value":"...","notificationId":"ind-3","ackRequired":true}
```

默认关闭时不出现 `notificationId`/`ackRequired`，通知仍按 `chunkSize` 分片。

## 6. 持久化与加载

- 自定义 Profile 保存到与 `mock-rules.json` 同目录的 `devices.json`：`{ "version": 1, "profiles": [ ... ] }`。
- 载入时逐个校验；任一自定义 Profile 非法或文件损坏：**不启用任何自定义设备**，内置设备仍可用，运行台/设备库显示 warning。保存采用校验后原子替换；失败不改变内存状态。
- `--user-data-dir` 指定的独立 Mock 库同时隔离 `devices.json` 与 `mock-rules.json`。
- 内置设备只读；复制为自定义后生成新的 `custom.*` id 与新的 `deviceId`，避免与内置身份冲突。运行期间禁止保存/删除当前正在运行的设备（返回错误），其他设备可编辑；停止后可保存/删除。

## 7. 已知边界（第二轮更新）

- 真实射频、HCI、SMP 配对/绑定/加密、系统配对弹窗/bond 广播、后台 BLE、HID/ANCS/系统服务、音频不在范围内。
- 应用层长写 >512 字节（≤8192）已支持通用设备 + iOS/Android SDK，但不模拟真实 GATT prepare/execute 分段或真实 ATT MTU 交换；默认行为仍为 512 上限，Legacy/Echo 仍固定 512。
- 可选能力默认关闭时与旧 WS v1/SDK 兼容；iOS/Android SDK 已映射 pair 自动重试、indication 自动 ack、descriptor 读写、manufacturerData/serviceData/txPower 与 write limit；appearance 仅 WS 暴露，系统 bond 广播未模拟。
- `pairing:"required"` 只是业务门禁状态；SDK 自动 pair 重试是 Mock 握手，不是真实 SMP；真实链路加密/系统弹窗无法由 WS v1 模拟。
- 可选 WS 扩展操作（pair/descriptor.*/indication.ack/mtu.request）只在设备模式 driver 实现；Legacy/ECHO driver 返回 unsupported 错误并保持旧行为。
- Round 3 已补 GATT 状态码/faults、多设备并发、声明式触发器/表达式、UI 模板插入；仍不在范围：真实射频/SMP、真实 ATT 分段、图形化行为编辑器、设备库 UI 执行上传的任意 JS。复杂加密/动态协议使用 Legacy Pack 或受信任 Pack hooks。

## 8. Round 3 扩展（P0–P2，2026-12-22）

> 本节为最新语义，覆盖前文未包含的 Round 3 改动；与旧描述冲突时以本节为准。

### 8.1 GATT 状态码、faults 与写规则 fail

- WS 失败结果可带可选 `gattStatus`（1–255）：`{kind:"result",id,ok:false,error,gattStatus}`；旧结果形状/错误文本保持。常见映射：未知特征/描述符 0x0A，不可读 0x02，不可写/不支持订阅 0x03，未配对 0x05，写超限/非法值 0x0D，非法 offset 0x07。
- 特征可选 `faults`：`{ read|write|subscribe|descriptorRead|descriptorWrite: 1..255 | { status, times?, message? } }`；`times` 省略=持续，否则按 link 计数、耗尽后恢复成功；`message` 省略为 `GATT error 0xNN`。faults 命中时在对应操作返回 `gattStatus`，不产生状态/通知副作用；descriptor 级 faults 作用于该特征所有 descriptor。
- 规则可选 `fail: { status, message? }`（仅 `on:"write"`，与 set/notify/startStreams/stopStreams/disconnect/nextState/delayMs 等效果互斥）：匹配的 fail 规则在写应答前返回 `gattStatus`；`whenState` 仍生效。写特征级 faults 在 prepare 阶段（offset=0 首块）消费；fail 规则先于特征 fault。
- Android 回调 `status`、iOS `BLE2WiFiError.gattStatus` 均映射该值（缺省 Android 仍 257 / iOS nil）；`Link is not paired` 自动 pair 重试同时识别文本与 0x05。

- 规则顺序：所有规则（含 fail）都遵循数组顺序的首条命中（`whenState`+`match`）语义；`checkWrite` 只检查首个命中的 write 规则：若它带 `fail` 则在应答前拒绝，否则停止扫描并由 `applyRules` 执行该规则；后续 fail 规则不会越序生效。
- 写校验顺序（Round 3 微调）：server 先调用 `checkWrite`（非法 base64 直接回退；随后 paired/未知特征/写类型校验；超 chunkLimit/writeLimit 的块跳过 fail 判定；final 合并 payload 判定 fail），再执行 server `validValue`（`Invalid value` 0x0D）与 `prepareWrite`（write limit/chunkLimit/offset/faults）。因此合法 base64 但超长且同时未知特征或写类型不符时，可能先得到 0x0A/0x03，而非旧 0x0D；其他旧错误文本/顺序保持不变。

### 8.2 规则触发器（`on`）

- `on` 支持 `write`（默认）、`read`、`subscribe`、`connect`、`disconnect`。read/subscribe 必须给 characteristic；connect/disconnect 禁止 characteristic；`match` 仅 write 允许（其他触发省略或 `{type:"any"}`）；非 write 规则的 set/notify 不得引用 payload。
- 时机：`read` 在本次读值/hook 完成后（规则改状态影响下一次读，不改本次返回值）；`subscribe` 仅 `enabled:true` 且订阅生效/hook 后；`connect` 在 link 创建后同步执行（早于 onConnect 0ms hook）；`disconnect` 在 cleanup 最前执行（忽略 disconnect 效果防递归，notify/startStreams 不泄漏）。
- 所有触发仍支持 `whenState/nextState`、`set`、`notify`（可带 delayMs）、`startStreams`、`stopStreams`、`disconnect`、`delayMs`。

### 8.3 每连接 linkState 与嵌套路径

- 顶层可选 `linkState: { ... }` 初始对象；每个 link 独立 clone，重连重置。源写 `link.<key>`（支持嵌套路径）可读 linkState；规则/stream/hook 的 `set` 目标以 `link.` 开头写 linkState，其余写共享 state。device state 顶层 key 不允许以 `link.` 开头（编译拒绝）。
- `state.a.b` 源、set 目标、`setState` 均支持嵌套点路径；缺少字段/中间段非对象报错；路径拒绝空段与 `__proto__/constructor/prototype`。
- `stateSnapshot()` 只含 device state；`linkStateSnapshot(linkToken)` 返回该 link 状态（断开/不存在返回 `{}`）；hooks 事件保留 `state` 并新增 `linkState`。

### 8.4 ScalarSpec/ValueSpec 新类型与表达式

- 数值 op 扩展：`i8,i16le,i16be,i32le,i32be,f32le,f32be,f64le,f64be`（ValueSpec 字节项与 ScalarSpec；payload/state/link 源；有符号/有限浮点校验；写回时按宽度编码）。
- ScalarSpec 位域：`{ bits: "state.a.b" | "link.x" | "payload", offset?: n, bitOffset?: 0..7, width: 1..32 }`；payload 需 offset；小端字节读取后右移并 mask；只做提取。
- 条件：`{ if: { state|link: "key", equals|notEquals|gt|gte|lt|lte: value }, then: ScalarSpec, else: ScalarSpec }`；then/else 必填，equals 深比较，数值比较需有限数字。
- 时间：`{ now: true, offset?: int, mod?: positive int }`，使用 scheduler 当前毫秒（可注入 clock）；先加 offset 再取模。随机：`{ random: { min, max } }`，闭区间安全整数；使用 runtime 确定性 PRNG（种子优先级 hostOptions.randomSeed > options.randomSeed > 固定默认），同 seed 可复现。
- 相对算术规范形式：`{ $relative: { add, mod?, min?, max? } }`；旧 `{ add, mod?, min?, max? }` 仍兼容。
- `evaluateValue`/`evaluateScalar` 上下文：`{state, linkState, payload, current, now, random}`；只有 write 事件有 payload。

### 8.5 Descriptor 动态行为与 hooks

- descriptor 新增可选 `read` ValueSpec（不含 payload）；读取时用 read spec 求值，否则返回当前 descriptor 值；写入仍更新当前值。
- 新增 hooks `onDescriptorRead(event)` / `onDescriptorWrite(event)`：event 含 connectionId/linkToken/characteristic/descriptorUuid/value(Base64)/bytes(Buffer)/state/linkState；可返回 effects（onDescriptorRead 支持 `value` 覆盖）；与既有 hooks 共用原子校验/提交；错误记录 `behavior.error` 并回退声明式。descriptor faults 在 hook 前消费。
- 既有 hooks 事件新增 `linkState`；onRead/onWrite/onSubscribe/onConnect/onDisconnect 仍保留旧字段。

### 8.6 MTU、分片写与 SDK 自动分片

- `requestMtu` 现在更新**该 link** 的 mtu；`writeLimit` 仍是单次完整值的总上限。`chunkLimit = link.mtu != null ? min(link.mtu - 3, writeLimit) : writeLimit`。connect 结果的 `mtu` 仍是 `options.mtu ?? null`；未请求/未配置 mtu 时保持旧单块路径。
- `write` 新增可选 `offset`（默认 0）与 `final`（默认 true）：分片累计，仅 final 合并后触发 setCurrent/hooks/rules（规则/hook 看到完整 payload）；中间块只返回 ok，但每个非 final 片也会校验累计长度：一旦超过 writeLimit 立即返回 0x0D `Value exceeds write limit (N bytes)` 并清 pending，不再等到 final，也不会让 pending 缓冲无限增长。单块超 chunkLimit → 0x0D `Value exceeds MTU payload (N bytes)`；乱序 offset → 0x07 `Invalid offset` 并清 pending；断链/close 清 pending。faults.write 只在 offset=0 消费；fail 规则对分片在 final 以合并 payload 判定。
- iOS/Android SDK 在 `mtu != null` 且值 > chunkLimit 时自动顺序分片（带 offset/final），仅最终成功/失败回调一次 App（withResponse/两种 writeType）；中间块不回调；每块保留 pairing 自动重试与 gattStatus 透传。mtu 未知时不分片。
- SDK 写队列：Android 按 Gatt、iOS 按 peripheral 的 FIFO 串行化写（单块/分片统一排队）；上一写未完成时新 write 入队，不交错 offset；断链清空队列不回调。
- 真实 ATT MTU 交换 / GATT prepare-execute 仍未实现；这是应用层分片语义，默认 Profile 旧行为保持。

### 8.7 扫描过滤与 scan.stopped

- `scan.start` 新增可选过滤（与 `serviceUuids` 为 AND；全部按设备独立匹配）：`namePrefix`（非空≤64）、`manufacturerData`（Hex 前缀匹配）、`serviceData`（`[{uuid,hex}]` 每项精确匹配）、`emitStopped`（布尔，默认 false）。旧 `serviceUuids` any-of 语义保持。
- `scan.stop` 仅在 `emitStopped:true` 且 scanId 匹配时，reply 后发 `event:"scan.stopped"`（`{scanId}`）；旧请求不产生新事件。非法过滤返回 `Invalid scan`（无 gattStatus）。

### 8.8 Schema、lint 与多设备

- 新增 `simulator/device-profile-v3.schema.json`（JSON Schema 2020-12，覆盖 Round 3 字段）与 `simulator/schema.test.mjs`（ajv 7 测试）；`compileProfile` 仍是权威校验器（跨字段约束由它检查）。
- `npm run check`：`node --check` + electron/simulator ESLint（`eslint.config.mjs`）；`npm run check:tests` 再跑两包 node 测试；根 `package.json` 为新增入口。
- 多设备：server 支持 `startSimulator({devices:[...]})`（generic multi），scan 返回多台 `scan.result`、connect 按 deviceId/address 路由、每 link 独立 driver/状态；`server.deviceStates()` / `setState(patch, deviceId)`；bridge snapshot 新增 `activeDevices`/`deviceStates`/`multiDevice`（保留 `activeDevice`/`deviceState` 首台兼容）；UI 联调台增加多设备模式多选、按设备状态编辑，多设备时手动通知表单禁用（后端按 link 路由能力保留）。

### 8.9 JSON DeviceProfile 接入（Path A）

- **教程**：[custom-protocol-guide.md](custom-protocol-guide.zh-CN.md)；**可导入示例**：[examples/custom-device/device-profile.json](../examples/custom-device/device-profile.json) + [README](../examples/custom-device/README.zh-CN.md) + `smoke.mjs`（14 checks）。
- **CLI**：`simulator/serve-profile.mjs` 支持 `--profile`（可重复=多设备）、`--host`、`--port`（0=随机）、`--token`、`--check`、`--lang`、`--help`；根 `npm run serve -- ...`、`npm run example:custom-device`。`--check` 只解析/编译校验；非回环 host 未给 token 会自动生成并打印。默认输出英文；`--lang zh-CN` 或 `BLE2WIFI_LANG=zh-CN` 切中文消息，Profile 名称与数据保持英文。
- **设备库校验**：“校验 JSON”现在调用后端 `bridge.validateDevice(profile)`（`compileDeviceProfile`），返回服务/特征数或完整编译错误；不保存、不改草稿。

### 8.10 仍保留的边界（Round 3 后）

- 真实射频/HCI、SMP/链路加密、系统配对弹窗/Android 系统 bond 广播（Mock 用 BONDING/BONDED 广播与代理 receiver 近似）、真实 ATT MTU 交换、GATT prepare/execute 分段、后台 BLE/HID/ANCS/音频仍不模拟。
- 多设备 UI 手动通知禁用；设备库页运行锁仅视觉锁定首台（后端拦截全部运行设备）；Windows/Linux Electron 原生 e2e 未验证。
- 大文件（BridgeBle.java、device.mjs、bridge.mjs）未拆分；无 TypeScript/JSDoc typecheck；lint 仅 JS/ESM。
