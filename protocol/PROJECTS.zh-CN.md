# 指令体项目与协议配置（Legacy VCI / ECU）

> [English](PROJECTS.md) | **简体中文**

> 范围：本文档描述 `version: 2` 的旧项目/工装配置与 Legacy Pack 行为，包括 VCI、Thinkcar、ECU 与 ELM327。它们保留原格式与旧“项目指令体模拟”界面，未转换为通用 v3 Profile。
>
> 通用手环/手表/其他蓝牙设备（多服务/多特征、周期通知、声明式规则、设备库）请使用 [DeviceProfile v3](../docs/device-profile-v3.zh-CN.md) 与联调台的“通用设备模拟”模式。

主链路：GATT 写入分片 → 按连接重组和校验 → 请求指令体 → 场景匹配 → 响应指令体 → 动态封装 → GATT 通知分片。

手机 App 的业务代码产生真实请求完整帧。iOS / Android SDK 透传原始 GATT 字节，PC 模拟器负责外设侧的协议编解码。WS 请求 ID 与应用协议中的计数器互相独立。

## 具体实施步骤

1. **协议编解码**：`simulator/protocol.mjs` 使用有序字段定义 Header / Body / End，支持长度、大小端、请求字段映射、计数器、校验、转义及流式分帧。`protocol.test.mjs` 使用标准 CRC 校验值和完整报文验证结果。
2. **连接与场景**：`simulator/scenario.mjs` 管理规则、严格顺序、状态和循环；`simulator/project.mjs` 为每个 GATT 连接创建独立解码器、计数器和通知队列。编码成功后才推进步骤，断开清理缓存与定时任务。
3. **配置与文本**：`electron/mock-text.mjs` 编译版本 2 配置。Req / Ans 表示指令体，JSON 保存项目、协议和场景；工装文本保留原文，新项目保留重复请求及不同响应。
4. **桌面设置**由 `electron/ui/project.js` 提供协议预置和字段表单，`mock.js` 编辑指令体、状态和延迟，`app.js` 选择项目指令体模拟或原始字节 / Echo。
5. **诊断与测试**：历史独立保存完整协议帧及拆分字段。`electron/project.test.mjs` 验证真实 WS 收发、实时序号、长帧、重试、连接隔离、JSON 备份和断开取消通知。Swift SDK 测试另验证原生 BLE API 的完整帧透传。
6. **接入实际项目**：根据协议说明和真实报文确定字段边界，导入实际 Req / Ans，再运行指定 App 的完整业务流程。仓库示例是合成 VCI smoke 流量，实际项目需单独验收。

复现验证：在 `simulator/` 和 `electron/` 分别执行 `npm test`；桌面界面执行 `npm run test:ui`；macOS 另在 `simulator/` 执行 `npm run test:ios`，自动启动两个临时服务验证原始 Echo 和完整 VCI 帧。需求覆盖、已修复问题与实际验收边界见[测试与验收](ACCEPTANCE.zh-CN.md)。

## 运行 VCI 指令体示例

1. 在 Electron **Mock 管理 → 规则文件** 打开 `electron/project-vci-example.json`，点击 **应用到草稿**。
2. 勾选 **启用 Mock**，点击 **保存并应用**。示例只保存 Req / Ans 有效载荷，长度、序号、消息类型和校验独立生成。
3. 在联调台选择 **项目指令体模拟** 并启动监听。
4. 按 `ios/demo/README.md` 运行 Swift 或 Objective-C Demo。App 发送 `ios/demo/vci-smoke.txt` 第一行完整帧，收到第二行对应的完整响应。

两个 VCI 模板明确区分 Body 边界：

| 模板 | Header | Body | End |
| --- | --- | --- | --- |
| `vciBody`（示例项目） | 同步与方向 4 字节、长度 2 字节、序号 1 字节、消息类型 1 字节、子命令 1 字节 | 偏移 9 至校验之前的有效载荷 | 1 字节 XOR |
| `vci`（消息类型包含在指令体中） | 同步与方向 4 字节、长度 2 字节、序号 1 字节 | 偏移 7 开始，含消息类型及子命令 | 1 字节 XOR |

`vciBody` 请求消息类型默认 `0x21`，子命令默认 `0x01`，解码允许不同值。响应消息类型为当前请求加 `0x40`，子命令沿用当前请求。使用 `vci` 时，Req / Ans 直接包含消息类型和子命令。

## 项目配置

JSON 顶层为 `{ "version": 2, "project": {...}, "protocol": {...}, "scenario": {...}, "groups": [...] }`。一次监听使用一个项目，多个项目分别保存为 JSON 后切换导入。

| project 字段 | 说明 |
| --- | --- |
| `name` / `address` | 外设名称和模拟 MAC |
| `serviceUuid` | 服务 UUID，接受 16 / 32 / 128 位表示 |
| `writeCharacteristicUuid` | 写入特征 |
| `notifyCharacteristicUuid` | 通知兼读取特征，可与写入特征相同 |
| `writeProperties` | `4` 无响应写入、`8` 有响应写入、`12` 两种均支持 |
| `chunkSize` | 通知每片 1–512 字节，默认 20 |
| `notificationIntervalMs` | 分片间隔 0–60000 毫秒 |

当前模型提供一个服务及写入、通知两个通道。单次 GATT 写入仍限制为 512 字节；完整帧上限独立配置到 65536 字节，通过多次写入完成。请求与响应分别按自身固定字段开销、长度字段位宽计算 Body 上限，允许一个方向的指令体长于另一个方向上限。每连接待发队列最多 1 MiB。项目监听中需先停止监听再保存更改，以免连接混用两份配置。

## 有序字段

`protocol` 包含 `name`、`maxFrameLength`、`receiveTimeoutMs`、`request`、`response`，可选 `escape`。请求和响应各有一个有序字段数组，必须恰好有一个 `body`。

例如 `AA55 + 长度 + 序号 + 指令体 + XOR + 0D0A`：

```json
[
  { "name": "header", "type": "literal", "hex": "AA 55" },
  { "name": "length", "type": "length", "bytes": 2, "endian": "be", "count": "body", "adjustment": 0 },
  { "name": "sequence", "type": "uint", "bytes": 1, "source": "counter", "initial": 0, "step": 1 },
  { "name": "body", "type": "body" },
  { "name": "checksum", "type": "checksum", "algorithm": "xor8", "from": 0 },
  { "name": "end", "type": "literal", "hex": "0D 0A" }
]
```

响应沿用请求序号时，改为 `{ "name": "sequence", "type": "uint", "bytes": 1, "source": "request" }`。基础表单同时调整两个方向的同类字段中的选定参数；不同布局或额外字段通过高级 JSON 设置。字段关闭再启用会恢复名称、位置及各方向原有参数，切换预置或载入新项目后清除旧字段缓存。

| type | 参数与行为 |
| --- | --- |
| `literal` | `hex` 固定字节，接收时验证完全一致 |
| `body` | 可变长指令体，不包含其他字段 |
| `uint` | `bytes` 为 1 / 2 / 4，`endian` 为 `be` / `le`，默认大端；`value` 为固定值，默认验证，`validate:false` 可仅作为预览默认值 |
| `uint` + `source:"counter"` | 每连接独立，`initial` 初值、`step` 步长，按位宽回绕；请求可设 `validate:true` 验证递增，`allowRepeat:true` 接受上一条完全相同的帧 |
| `uint` + `source:"request"` | 响应引用请求同名整数，或以 `field` 引用其他字段；`add` 加偏移并按位宽回绕 |
| `length` | `bytes` / `endian`；`count` 为 `body`、`frame` 或 `afterLength`（长度字段之后，含校验及结束符）；最终加 `adjustment` |
| `checksum` | 算法、范围、字节序及 CRC 参数 |

长度字段必须在 Body 前。帧边界使用长度字段或最后的固定 `literal` 结束符。没有长度字段时，数据或校验中提前出现结束符会拒绝编码，需添加长度字段或合适的转义规则。字段名称不能使用保留边界名 `frameEnd`。只有 Body 的原始协议将每次 GATT 写入视为一个载荷。固定字段和长度字段位宽也会约束最大 Body，完整帧允许 Body 长度为零。

Header / End 是 Body 前后所有字段的完整字节，不限于固定同步字或结束符。逻辑帧校验通过后才匹配指令体。

### 校验

支持 `xor8`、`sum8`、`sum16`、`crc8`、`crc16`、`crc32`。SUM 取对应位宽低位，XOR 初值为零。

`from` 包含起点，`to` 不包含终点；可填从 0 开始的字节偏移、字段名（起点）或 `frameEnd`。负偏移从逻辑帧末尾计算。默认从 0 至校验字段起点，范围内始终排除该校验字段本身。校验在转义之前计算。

CRC 支持 `polynomial`、`initial`、`xorOut`、`reflectIn`、`reflectOut`，多项式省略最高次项。默认值：

| 算法 | polynomial | initial | xorOut | reflectIn / reflectOut | `123456789` 校验值 |
| --- | --- | --- | --- | --- | --- |
| CRC8 | `0x07` | `0` | `0` | false / false | `F4` |
| CRC16 / CCITT-FALSE | `0x1021` | `0xFFFF` | `0` | false / false | `29B1` |
| CRC32 / ISO-HDLC | `0x04C11DB7` | `0xFFFFFFFF` | `0xFFFFFFFF` | true / true | `CBF43926` |

CRC16 / MODBUS 使用 `polynomial:32773`（`0x8005`）、`initial:65535`、`xorOut:0`、两项反射为 true、`endian:"le"`；标准值为 `4B37`，发送字节为 `37 4B`。JSON 中参数使用十进制数，界面也接受 `0x` 输入。

### 转义

例如 `"escape": { "byte": 125, "xor": 32, "bytes": [125,126,127] }`：指定字节编码为 `7D` 加原字节异或 `20`。第一段固定帧头和最后一段固定结束符不转义，其他内容按规则处理。长度和校验统计逻辑帧。

转义协议须有固定帧头；结束符定界时须转义结束符首字节。其他压缩、加密或不同计算顺序需要对应实现。

## 指令体与场景

`groups` 沿用目录结构和匹配格式，项目模式只匹配解码后的 Body。支持 Hex、UTF-8 精确匹配及 JSON 顶层字段匹配。

- `scenario.mode:"rules"`：按目录寻找符合当前状态的第一条规则。
- `scenario.mode:"sequence"`：只接受当前步骤，允许相同 Req 对应不同 Ans；未命中和校验失败不推进。
- `initialState`：初始状态，默认 `start`。
- `loop`：顺序结束后重启并重置场景状态，连接计数器继续工作。
- `retry:"repeat"`：请求与上一条已命中的完整帧逐字节相同时，重发上次完整响应，步骤和计数器不推进。`advance` 将其视为新请求。无序号协议无法自动区分重试与合法重复指令，需按业务选择。

规则支持 `when`（当前状态）、`nextState`（命中后状态）、`delayMs`（响应延迟 0–60000 毫秒）。`responses` 中每个 Body 单独封装，再按配置分片。`noResponse:true` 配合 `responses:[]` 表示命中但不产生业务响应。

TXT 可在 Req 后添加 `State:`、`NextState:`、`Delay:`、`NoResponse: true`。带 `[BASIC SETTING]` 的工装文本保留原文；版本 2 保留有效命令顺序及重复请求，无法识别的动态标记会阻止编译，避免跳过步骤后误判模拟成功。未版本化旧配置保持原有静态提取行为。

项目、协议和场景随版本 2 JSON 备份，TXT 仅交换指令体。

## ECU 模拟

App 写入接头特征后，项目协议引擎重组并验证请求帧。命中显式 Req / Ans 规则时优先使用该规则。其余请求交给 ECU，生成的诊断响应作为 Body，由接头协议组帧，再按通知分片大小发送。可用显式规则配置目标接头特有的握手和初始化。

| 项目配置 | 请求 Body | 响应输出 |
| --- | --- | --- |
| [VCI 二进制 OBD-II](../electron/project-ecu-vci-example.json) | 原始 OBD-II 字节，例如 Hex `01 0C` | ECU 生成 `41 0C …`，VCI 配置添加长度、当前请求序号和 XOR。支持单 ECU。 |
| [ELM327 文本接头](../electron/project-elm327-example.json) | ASCII 命令，例如 `010C`。App 写入结束符 CR。 | 接头生成文本并附加提示符 `>`。模拟 11 位 CAN、500 kbit/s 的自动格式化显示，可广播或按物理地址访问多个 ECU。 |

1. 在 **Mock 管理 → 规则文件** 导入样例，勾选 **启用 Mock** 并 **保存并应用**。在联调台选择 **项目指令体模拟** 并启动监听。两个样例使用 `FFF0` 服务、`FFF2` 写入和 `FFF1` 通知。名称和 UUID 可在项目设置中按目标接头修改。
2. 在 **Mock 管理 → 试匹配** 输入 Hex `01 0C`（VCI）或 UTF-8 `ATRV`（ELM327）。预览从新的 ECU 会话取值。ELM327 的试匹配输入仅填指令体，CR 由预览的请求协议添加。
3. 用接入 BLE2WiFi 的 App 查找项目名称，连接后在 `FFF1` 订阅通知，再写入 `FFF2`。VCI 样例可写入 `55 AA F0 F8 00 05 01 21 01 01 0C 21`，应收到 `55 AA F8 F0 00 07 01 61 01 41 0C 0B B8 90`。ELM327 样例可依次写入 `ATZ`、`ATE0`、`ATH1`、`ATSH7E0`、`010C`，每条命令末尾添加单字节 CR（`0D`）。第一次转速响应为 `7E8 04 41 0C 0B B8`，后续查询推进采样。

在 **项目与协议设置 → ECU 模拟** 编辑 JSON。用项目 JSON 备份保存该配置。项目可使用空 `groups` 仅运行 ECU。

| ECU 字段 | 语义 |
| --- | --- |
| `format` | `obd2` 接收二进制诊断 Body，`elm327` 接收文本命令。手动切换到文本格式时同时选择 ELM327 协议预置，并把重复请求设置为新指令。 |
| `ecus` | 一个二进制 ECU，或 1–8 个 ELM327 ECU。ELM327 中 `requestId` / `responseId` 分别表示 11 位 CAN 请求 / 响应地址，例如 `7E0` / `7E8`。 |
| `pids` | 服务 `01` 的 PID 到原始数据 Hex 的映射。单个值固定返回，数组依次循环。PID `01` 和支持位图由引擎生成。 |
| `vin` | 服务 `09 02` 返回的 17 位 VIN。 |
| `dtcs`、`pendingDtcs`、`permanentDtcs` | 服务 `03`、`07`、`0A` 分别读取已存、待定、永久故障码。服务 `04` 清除当前连接的已存及待定码，保留永久码。重新连接恢复配置初始值。 |
| `voltage` | ELM327 的 `ATRV` 读数，默认 12.6 V。 |

ELM327 支持 `ATZ`、`ATWS`、`ATD`、`ATI`、`ATRV`、`ATE`、`ATH`、`ATL`、`ATS`、`ATSP0/6`、`ATDP`、`ATDPN`、`ATSH`、`ATCRA` 和 `ATCAF1`。接头确认常见 `ATAT`、`ATST` 初始化命令，响应时序由模拟器决定。多帧输出模拟接头的 ISO-TP 文本显示。实际 CAN 总线时序、物理蓝牙广播以及目标接头的私有协议属于独立验收范围。

## 诊断与预览

**预览请求与响应封装**将同一示例 Body 在两个方向组帧；**试匹配**从初始状态或首步骤开始，显示实际命中的响应及其完整封装。预览使用新计数器，不改变活动连接。

项目模式下手动通知填写响应 Body。响应有任何字段沿用请求值时，先在该连接完成一次成功命中规则的请求；只有响应全部字段为固定值、长度 / 校验或独立计数器时才无需请求上下文。例如 `vciBody` 即便把序号改为独立计数器，消息类型和子命令仍默认沿用请求。

历史中 `protocol.request` / `protocol.response` 独立保存完整帧、Header / Body / End 及字段。JSON 预览截断后仍能搜索完整 Body。`protocol.error` 为解析、校验、序号或编码错误；`mock.miss` 为指令体或步骤未命中；`scenario.retry` 为响应重发。项目模式未命中不会回显错误输入。

实际项目验收须覆盖握手、初始化、指定业务指令、多响应、重复请求、序号回绕和断开重连。ECU 工装脚本中的加密、变量运算和主动定时消息需根据项目协议实现。
