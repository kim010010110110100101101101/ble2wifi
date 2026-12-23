# BLE2WiFi 协议 v1

> [English](README.md) | **简体中文**

手机端是 WebSocket 客户端。Electron 主进程与独立模拟器在 `/ble` 上提供同一协议。单个 socket 可承载一个活动扫描与多条 GATT 连接。Electron 局域网监听要求在 WebSocket 升级请求中携带 `Authorization: Bearer <token>`；不接受浏览器来源的请求。
使用文本 JSON 消息（最大 64 KiB）；字节为标准带填充 Base64。无头运行 JSON DeviceProfile 文件可使用 `npm run serve -- --profile <file.json>`（`simulator/serve-profile.mjs`，可重复指定以模拟多设备，`--check` 仅校验）；见 [docs/custom-protocol-guide.zh-CN.md](../docs/custom-protocol-guide.zh-CN.md)。UUID 在链路上使用小写规范 128 位形式；Bluetooth SIG 短 UUID 会展开为 Bluetooth 基础 UUID。地址是合成的大写 MAC 字符串，不是无线电身份。fixture 广播服务 `FFF0` 与特征 `FFF1`。VCI 项目示例使用同一服务，写入在 `FFF2`、通知在 `FFF1`，通知分片大小为 20 字节。

> **CLI 输出语言**：`simulator/serve-profile.mjs`、`simulator/capture-cli.mjs`、`scripts/real-device-preflight.mjs`、`scripts/sdk-selfcheck.mjs` 与 `scripts/check.mjs` 默认输出英文。CLI 支持 `--lang en|zh-CN`（或 `--lang=zh-CN`），并识别 `BLE2WIFI_LANG=zh-CN`；`scripts/check.mjs` 识别 `BLE2WIFI_LANG`。非法语言值会被拒绝并报 `Unsupported language` 或 `Invalid BLE2WIFI_LANG value` 错误（例如 `serve-profile.mjs --lang fr` 退出码为 2）。协议与数据名称（fixture、示例 Profile、项目与内置设备）按声明/存储原样保留，不做翻译。

两类服务端设备共用同一 v1 协议：

- **Legacy 项目 / Echo**（行为不变）：一个广播服务、写入/通知通道、可配置帧布局、规则/场景引擎以及可选 ECU/Thinkcar 行为。项目编解码器重组并校验完整帧，匹配其指令体并编码响应；移动端 SDK 从不增删应用层成帧。见[仅指令体项目配置](PROJECTS.zh-CN.md)。
- **通用设备**（v3 DeviceProfile，见 [docs/device-profile-v3.zh-CN.md](../docs/device-profile-v3.zh-CN.md)）：一台模拟外设，支持多个 GATT 服务/特征、按特征的当前值、动态读值、通知/指示、订阅、声明式 streams/rules 以及可选受信任 Pack hooks。服务器现在可通过 `startSimulator({devices:[...]})` 承载多台通用设备；`scan.result` 按匹配设备逐台发出，`connect` 按 `deviceId` 或 `address` 路由。单设备与 legacy 行为不变。`scan.start.serviceUuids` 在任意广播服务 UUID 匹配时即命中；空数组匹配全部。

WebSocket `value` 始终是原始 GATT 字节。单次 GATT 写入不超过 512 字节，而完整应用帧可以跨多次写入。默认通用设备行为与现有 v1 形状一致：`discover` 返回 `services[].characteristics[].{uuid,properties}`，`scan.result` 仅返回 `scanId, deviceId, address, name, rssi, serviceUuids`，`notification` 事件没有额外字段。下文可选能力字段/操作仅在显式启用或 Profile 中声明时出现。

每个客户端操作形如 `{"v":1,"kind":"request","id":"<unique>","op":"..."}`。响应为 `{"v":1,"kind":"result","id":"<same>","ok":true}`（另加结果字段），或 `ok:false` 加字符串 `error`。先发送成功结果再发送相关事件。主动消息使用 `{"v":1,"kind":"event","event":"..."}`。

| 操作 | 额外请求字段 | 成功载荷 / 事件 |
| --- | --- | --- |
| `scan.start` | `scanId`、`serviceUuids`（任一匹配；空 = 全部） | `scan.result` 事件，含 `scanId`、`deviceId`（UUID）、`address`、`name`、`rssi`、`serviceUuids`；通用设备还可额外包含已配置的 `manufacturerData`、`serviceData`、`txPower`、`appearance`、`advertiseFlags` 与 `serviceSolicitationUuids` |
| `scan.stop` | `scanId` | 停止该扫描 |
| `connect` | `connectionId`、`deviceId` 或 `address` | 打开连接 |
| `disconnect` | `connectionId` | 关闭连接 |
| `discover` | `connectionId` | `services`: `[{uuid,characteristics:[{uuid,properties}]}]`；声明了自定义 descriptor 的通用特征还包含 `descriptors: [{uuid,readable,writable}]` |
| `read` | `connectionId`、`serviceUuid`、`characteristicUuid` | `value`（Base64） |
| `write` | 同 `read`，另加 `value`、`withResponse`；可选 `offset`（默认 0）与 `final`（默认 true）用于分片长写 | 即使 BLE 无响应写入也会确认该 RPC；仅最终分片应用 hooks/rules |
| `subscribe` | 同 `read`，另加 `enabled` | `notification` 事件含 `connectionId`、`serviceUuid`、`characteristicUuid`、`value`；启用 `indicationAck` 的通用指示还携带 `notificationId`/`ackRequired`（见下文） |

`properties` 使用标准 BLE 特征属性位（read `0x02`、write without response `0x04`、write `0x08`、notify `0x10`、indicate `0x20`）。服务 UUID 在每台外设内必须唯一；特征 UUID 在其服务内必须唯一。新扫描或新连接使用新 ID；来自旧 ID 的迟到消息会被忽略。Socket 关闭会使所有活动扫描与连接失效。没有隐式 GATT 重放或无线电回退。需显式重连并重新发现。远端链路丢失可发送带 `connectionId` 的 `disconnected`。v1 保持 `connect` 接受 `deviceId` 或 `address`，且单个 socket 可保持到同一模拟设备的多条 GATT 连接（最多 16 条）；`connectionId` 值按 WebSocket 会话划分。通用设备还可由写规则（`disconnect:true`）在排队的即时效果之后发出 `disconnected`。

通用设备错误保持 v1 形状 `{ok:false, error:"..."}`，当驱动带有 GATT/ATT 状态时可额外包含可选 `gattStatus`（1–255，见下文 Round 3）；legacy 结果从不添加它。常见消息包括 `Unknown characteristic`、`Characteristic is not readable`、`Unsupported write type`、`Characteristic does not support notifications`、`Value exceeds write limit (N bytes)`、`Link is not paired` 与 `Link is not subscribed`。

## 可选扩展操作

这些操作是**增量且显式启用**的；默认 Profile 仍与现有 v1 客户端兼容。它们仅由通用设备驱动实现；Legacy/Echo 驱动返回不支持操作错误。所有操作沿用相同的 `v:1` 请求/结果/事件成帧，且仍先发送结果再发送相关事件。

随附的 iOS 与 Android SDK 现已为目标 App 映射这些能力：descriptor 通过原生 BLE 风格 API 发现/读写，`indication.ack` 在交付值之后自动发送，`Link is not paired` 失败触发一次自动 `pair` 后重试（相当于 Mock 层的系统配对）。原生 WS 客户端仍可直接调用这些操作。

| 操作 | 额外请求字段 | 成功载荷 | 行为 |
| --- | --- | --- | --- |
| `pair` | `connectionId` | `{}` | 当 Profile 选项 `pairing:"required"` 时将连接标记为已配对；pairing 为 `"none"` 时无效果 |
| `descriptor.read` | `connectionId, serviceUuid, characteristicUuid, descriptorUuid` | `{ value }`（Base64） | 读取声明的自定义 descriptor；未知 → 错误，不可读 → 错误 |
| `descriptor.write` | 同上，另加 `value`（Base64） | `{}` | 写入声明的可写 descriptor；未知/不可写/非法值 → 错误 |
| `indication.ack` | `connectionId, serviceUuid, characteristicUuid, notificationId` | `{}` | 当 Profile 选项 `indicationAck:true` 时确认待处理指示；notificationId 错误/缺失或无待处理指示 → 错误 |
| `mtu.request` | `connectionId, mtu`（整数 23–517） | `{ mtu, maxWriteLength }` | 返回授予的 `min(mtu, options.mtu ?? 517)`；更新该连接的 MTU 进而更新其分片上限；总写上限不变（见 Round 3） |

可选能力语义（默认均保持当前行为）：

- **connect 结果附加字段** — 通用设备 `connect` 成功时额外携带 `{ maxWriteLength, mtu }`（`mtu` 为 `options.mtu` 或 null）；Legacy 与 Echo 结果保持原有空载荷形状。旧客户端忽略附加字段；已映射的 SDK 使用 `maxWriteLength` 作为其写上限 / `maximumWriteValueLength`。
- **配对门禁** — `options.pairing:"required"`：新连接处于未配对状态；在 `pair` 之前，`read`、`write`、`subscribe`、`descriptor.*` 返回 `Link is not paired`。默认 `"none"` 不做检查。iOS/Android SDK 遇到该错误会自动发送 `pair` 并重试原操作一次，以模拟系统配对握手。这只模拟 App 可见的业务门禁；真实 SMP/链路加密、系统配对弹窗与 Android 系统 bond 广播不模拟。
- **写上限 / 分片长写（Round 3）** — 总值上限仍为 `writeLimit`（默认 512；`maxWriteLength` 范围 1–8192；省略且设置了 `options.mtu` 时为 `min(512, mtu - 3)`）。连接还有 MTU：`options.mtu ?? null`，可由 `mtu.request` 更新；单分片上限为 `link.mtu != null ? min(link.mtu - 3, writeLimit) : writeLimit`。设置 MTU 后，超过分片上限的值必须按顺序以携带 `offset` 与 `final` 的 `write` 请求发送；运行时按 link/characteristic 累计，校验偏移（不匹配返回 0x07），并仅在最终分片提交时应用 hooks/rules。单块超过分片上限返回 `Value exceeds MTU payload (N bytes)`；累计超过 `writeLimit` 时，只要非最终分片越过总值上限就立即返回 `Value exceeds write limit (N bytes)`（待处理分片被丢弃，因此不会增长到超过 `writeLimit`）。未设置 MTU 时沿用旧的单块路径。iOS/Android SDK 在已知 MTU 使值超过分片上限时自动拆分，并仅在结束时回调 App 一次。这属于应用层分片，不是真实 ATT prepare/execute。Legacy/Echo 写入仍限制为 512。iOS `maximumWriteValueLength(for:)` 与 Android 写上限检查使用广播的 `maxWriteLength`。
- **MTU 可见性与分片** — `connect` 广播已配置的 MTU；Android `requestMtu(n)` 映射为 `mtu.request`（并触发 `onMtuChanged`），而 iOS 没有公开的 MTU 请求 API。授予结果改变该连接的分片上限（不改变总写上限）；不发生真实 ATT MTU 交换。
- **指示 / ack** — Profile 特征可声明 `indicate`（位 `0x20`），与 `notify` 并存或替代之。默认 `indicationAck:false` 时，仅 indicate 的特征发出普通 `notification` 事件，不带 ack 字段，按 `chunkSize` 分片。`indicationAck:true` 时，发往仅 indicate 特征的每条通知都以整值事件发送，携带 `ackRequired:true` 与 `notificationId:"ind-N"`；该连接上的后续通知会等待客户端发送带匹配 `notificationId` 的 `indication.ack`。已映射的 SDK 交付值后自动发送 ack，因此现有 App 无需改代码即可消费连续指示。原生 WS 客户端必须手动 ack。
- **Descriptors** — 特征可声明自定义 descriptor。若未声明（默认），`discover` 保持原形状，CCCD 0x2902 由桥接层/SDK 合成；自定义 descriptor 仅在声明时暴露，并使用上述可选 descriptor 操作。Profile 编译拒绝自定义 descriptor UUID `0x2902`，因为 CCCD 为保留项。已映射的 SDK 通过原生 descriptor API 暴露声明的 descriptor（iOS 遵循 CoreBluetooth 懒加载语义：在 `discoverDescriptors(for:)` 之前 `descriptors` 保持 nil；Android 在服务发现后暴露），并通过 CCCD/subscribe 保持订阅。
- **广播附加字段** — `peripheral.manufacturerData`（Hex）、`serviceData`（`[{uuid,hex}]`）、`txPower`、`appearance`、`advertiseFlags`（0–255）与 `serviceSolicitationUuids`（最多 16 个 UUID，规范化为 128 位）仅在配置后出现在 `scan.result` 中。已映射的 SDK 通过标准 API 暴露前三个字段（iOS 广播键；Android ScanRecord 方法）。Android 将 `manufacturerData` 视为原始 BLE 厂商数据：前两字节为小端 company ID，其余为厂商载荷；iOS 接收完整原始 Data。`appearance` 在 iOS 没有标准扫描记录 API（不暴露）；Android 额外暴露 Mock 专有的 `getAppearance()` / `getRawManufacturerData()` 辅助方法（android.jar 中没有），而 WS `scan.result` 始终携带它。Android 还从结构化字段（`advertiseFlags`、本地名称、服务/solicitation UUID、txPower、appearance、服务数据、厂商数据）合成原始 AD 字节，供 `ScanRecord.getBytes()` 与 `getAdvertisingDataMap()` 使用；未配置 `advertiseFlags` 时使用 `0x06`，以保持现有 Profile 兼容。
- **本轮仍不包含** — 真实 HCI/无线电、SMP 配对/加密、系统配对 UI 与真实 Android 系统 bond 广播（Mock 通过代理 receiver 发出 BONDING/BONDED）、系统 HID/ANCS 服务、真实 ATT MTU 协商、真实 GATT prepare/execute 长写分段、Windows/Linux 原生 e2e。见 [docs/device-profile-v3.zh-CN.md](../docs/device-profile-v3.zh-CN.md)、[docs/generic-completion-plan-round3.zh-CN.md](../docs/generic-completion-plan-round3.zh-CN.md) 与 [ACCEPTANCE.zh-CN.md](ACCEPTANCE.zh-CN.md)。

## Round 3 协议补充（P0–P2，2026-12-22）

- **错误结果**：`{kind:"result",id,ok:false,error,gattStatus?}`。`gattStatus` 为 1–255 整数，仅通用设备 driver 在语义错误/注入故障时携带；成功结果和旧错误文本不变。常见值：0x0A 未知属性、0x02 不可读、0x03 不可写/不支持、0x05 未配对、0x07 非法 offset、0x0D 非法值/写超限。
- **特征 faults**（Profile）：`faults.read/write/subscribe/descriptorRead/descriptorWrite` 为 status 或 `{status,times?,message?}`；`times` 省略=持续，按 link 计数；命中在对应操作返回 gattStatus，不产生状态/通知副作用。**写规则 `fail`**：`{status,message?}`（仅 write 规则、与效果互斥），在写应答前拒绝；`whenState` 生效。
- **分片 write**：`write` 可带 `offset`（默认 0）与 `final`（默认 true）。分片按 link+characteristic 累计；中间块仅返回 ok；final 合并后才更新当前值、hooks、rules；单块超 chunkLimit→0x0D `Value exceeds MTU payload (N bytes)`；累计超 writeLimit→0x0D `Value exceeds write limit (N bytes)`；offset 不连续→0x07 `Invalid offset` 并清 pending。`mtu.request` 更新 link.mtu（chunkLimit 随之改变），总 writeLimit 不变。
- **扫描过滤**：`scan.start` 新增可选 `namePrefix`（≤64）、`manufacturerData`（Hex 前缀匹配）、`serviceData`（`[{uuid,hex}]` 精确）、`emitStopped`（布尔）。与 `serviceUuids` 为 AND（serviceUuids 内部 any-of）；非法形状返回 `Invalid scan`（无 gattStatus）。`scan.stop` 仅在 `emitStopped:true` 且 scanId 匹配时，在 reply 后发 `event:"scan.stopped"`（`{scanId}`）；旧请求无新事件。
- **多设备**：`startSimulator({devices:[...]})`（generic）在同一 server 承载多台；`scan.start` 对每台匹配设备发 `scan.result`（同 scanId）；`connect` 按 deviceId 或 address 路由；每 link 独立 driver/状态；`sessions().links[].deviceId` 标识设备；`server.deviceStates()` 返回 `{[deviceId]:state}`；`setState(patch, deviceId)` 多设备必须指定 id；单设备/legacy 路径保持旧行为。bridge snapshot 新增 `activeDevices`、`deviceStates`、`multiDevice`（保留 `activeDevice`/`deviceState` 首台兼容）；UI 多设备时手动通知表单禁用（后端按 link.deviceId 路由仍可用）。
- **GATT 状态注入以外的声明式能力**（触发器 `on`、`linkState`、descriptor `read`/hooks、新数值类型/`if`/`now`/`random`/`bits`、`$relative`）见 [docs/device-profile-v3.zh-CN.md](../docs/device-profile-v3.zh-CN.md) §8。
