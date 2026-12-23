# Electron 联调台

> [English](README.md) | **简体中文**

需要 Node.js 22.12+。从项目根目录运行：

```sh
cd electron
npm ci
npm start
```

两种模拟模式并行：

- **通用设备模拟（新）**：在 **设备库** 选择或自定义 `DeviceProfile v3`，在联调台选择 **通用设备模拟**；支持标准 GATT 多服务、动态读值、订阅后周期通知、写入规则、状态注入和可选 GATT 扩展。详见下文及 [DeviceProfile v3](../docs/device-profile-v3.zh-CN.md)。
- **项目指令体模拟（VCI 兼容）**：继续使用原有 **Mock 管理**。推荐导入 [VCI 指令体项目示例](project-vci-example.json)，勾选 **启用 Mock**，再点击 **保存并应用**；在联调台选择 **项目指令体模拟** 并启动监听。默认地址为 `ws://127.0.0.1:8765/ble`。

旧项目模式在 **Mock 管理 → 项目与协议设置** 维护外设名称、MAC、服务和收发特征，以及帧头、长度、序号、校验和帧尾。普通规则的 Req / Ans 仅填写指令体；项目引擎接收完整请求并校验，匹配后自动封装响应。支持严格顺序、状态、多响应、响应延迟、无响应指令及重试重发。先停止项目监听再保存更改。完整格式与实施步骤见[项目协议配置](../protocol/PROJECTS.zh-CN.md)。

**原始字节 / Echo** 使用 `FFF1` 收发，适用于现有 Android Echo Demo。项目、协议、场景和指令体使用 JSON 一起备份。

## 设备库与通用设备模拟

左侧 **设备库** 提供：

- 内置模板：**Heart Rate Band (Standard GATT)**（180D 心率、180F 电量、180A 设备信息；订阅 2A37 后每 1s 通知；写 2A39 的 `01 <bpm>` 更新心率）与 **UART Echo (Raw Bytes)**（FFF0/FFF1 回显）。内置模板名与其他内置数据名以英文存储，两种界面语言下都按存储名显示；`Raw Bytes`、`BLE2WiFi Project` 同样是保持原样的数据名。
- **复制为自定义** / **新建空白模板**：生成 `custom.*` 的独立设备与 `deviceId`；编辑 Profile JSON（服务、特征、properties、初始/动态读值、行为 streams/rules、options）；名称/说明/MAC/分类与 JSON 双向同步；GATT 与行为摘要预览；保存前本地与后端双重校验，非法草稿不会覆盖已保存设备；删除需确认。
- **校验 JSON** 调用后端 `bridge.validateDevice(profile)`（`compileDeviceProfile`），返回服务/特征数；语义错误（未知特征引用等）在保存前直接显示；校验不保存、不改草稿。
- 内置设备只读；运行中的当前设备禁止保存或删除，其他设备可继续编辑；停止监听后可保存/删除。
- 自定义设备保存在与 `mock-rules.json` 同目录的 `devices.json`（独立 Mock 库同样隔离）。载入失败时全部自定义设备不启用、内置模板仍可用，并在设备库/联调台显示 warning。
- **外部 Pack 与抓包导入（Round 4）**：设备库工具栏 **导入 Pack** 可加载受信任的 `.mjs`（单文件源码，主进程执行 hooks；只读、`Pack`/`hooks N` 徽标、仅本次会话有效，不写 `devices.json`）；**导入抓包** 把 `ble2wifi-capture/v1` JSON 还原为未保存的 GATT 骨架草稿（含当前值；需补 behavior 再保存）。详见 [hooks / Pack](../docs/hooks-and-packs.zh-CN.md)、[抓包格式](../docs/capture-format.zh-CN.md)。
- **设备包交换与行为模板（Round 3）**：设备编辑器工具栏支持 **导入 JSON** / **导出 JSON**（导出当前草稿，导入为未保存草稿并做基础校验；无效文件不改草稿）；行为摘要显示流/规则名称，支持向 `behavior.streams` / `behavior.rules` 插入最小通知流或写规则模板（按当前 GATT 自动选特征；只追加不覆盖，可删除本次插入的最后一条）。保存时仍由后端 compile 做完整校验。

在联调台把 **模拟模式** 选为 **通用设备模拟**，选择一台设备后启动监听（勾选 **多设备模式** 可多选设备同时启动）：

- 运行摘要显示设备名、地址、服务数/特征数；单设备时扫描只返回该设备。多设备时摘要列出 N 台设备名称/地址，扫描返回每台匹配的 `scan.result`；设备状态面板出现“目标设备”选择，按 deviceId 只编辑/应用该台状态，其他设备不受影响。多设备时手动通知表单禁用（后端仍按 link.deviceId 路由），设备库页对非首台运行设备仅由后端锁拦截（按钮外观未全部置灰）。
- 导入/导出与模板按钮在设备库页；多设备状态由 `activeDevices` / `deviceStates` / `multiDevice` snapshot 字段驱动，单设备旧字段 `activeDevice`/`deviceState` 仍保留首台兼容。
- 手动通知区域出现 **通知特征** 下拉：只列出支持 notify/indicate 的特征，已订阅的优先可选；通知会按 Profile 的 `chunkSize`/`notificationIntervalMs` 分片发送。未订阅特征不能注入。
- **设备状态** 区域显示运行中设备状态 JSON（如心率手环的 `{"heartRate":72,"battery":86}`）；编辑后点击 **应用状态**，状态按顶层键合并；下一次 stream tick 或动态 `read` 使用新状态。停止监听后运行状态清空，下次启动回到 Profile 初始 `state`。
- 通用设备行为、可选项与扩展 WS op 见 [DeviceProfile v3](../docs/device-profile-v3.zh-CN.md) 与 [协议](../protocol/README.zh-CN.md#可选扩展操作)。iOS/Android SDK 已映射 pair 自动重试、indication 自动确认、自定义 descriptor、广播扩展字段、connect 写上限与 Android requestMtu；默认关闭可选能力时旧 SDK 仍完全兼容。`appearance` 仅 WS `scan.result` 暴露，真实 SMP/系统配对/bond 广播不模拟。

完整 Profile 示例、ValueSpec、streams/rules 与 JS hooks（受信任 Pack 扩展点）见 [DeviceProfile v3](../docs/device-profile-v3.zh-CN.md)。**Path A 新用户入口**：先看 [用 JSON DeviceProfile 对接自己的 BLE 协议](../docs/custom-protocol-guide.zh-CN.md) 与可导入示例 [examples/custom-device](../examples/custom-device/README.zh-CN.md)（也可 `npm run serve -- --profile examples/custom-device/device-profile.json` 无头启动）。

## 连接原生 Demo

| 运行位置 | 原生 Demo 的连接方式 |
| --- | --- |
| macOS 上的 iOS 模拟器 | 使用 `ws://127.0.0.1:8765/ble`，Token 留空。Swift 和 Objective-C 都使用 Debug Scheme。 |
| 局域网中的 iPhone | 在 Electron 选择 Mac 的局域网网卡后启动监听，使用 Electron 显示的 WebSocket 地址和本次监听的 Bearer Token。宿主 Info.plist 需声明本地网络权限（ATS 例外通常不需要），见 [iOS 真机联调](../ios/README.zh-CN.md#真机与局域网联调)。 |
| Android 模拟器或 USB 调试真机 | 执行 `adb reverse tcp:8765 tcp:8765`，使用 `ws://127.0.0.1:8765/ble`，Token 留空。 |

在 iOS Demo 的 VCI 自动测试页填写请求与期望响应，再点击 **运行 VCI 测试**（英文界面为 **Run VCI test**）。Demo 界面默认英文，可通过导航栏 **语言** 按钮切换，详见 [界面语言](../ios/demo/README.zh-CN.md#界面语言)。测试步骤见 [iOS Demo 联调说明](../ios/demo/README.zh-CN.md)。

## Mock 规则

在左侧打开 **Mock 管理**，点击 **新建分组** 设置匹配方式和响应格式，再点击 **添加 Mock 文本** 填写规则名称、请求指令体和响应指令体。组内规则继承分组设置。分组和组内规则都可以调整顺序。打开 **规则文件** 可导入或导出指令体 TXT / 项目 JSON。点击 **保存并应用** 将配置保存在本机。**试匹配** 从当前草稿的初始状态或首个步骤开始，显示 Header / Body / End 和完整帧。联调台选择项目模式后使用这些指令体规则。

开发启动和打包版共用系统应用数据目录下的 `BLE2WiFi/mock-rules.json`（macOS 为 `~/Library/Application Support/BLE2WiFi/mock-rules.json`）。每个库只运行一个实例。正常运行 `npm start` 会打开正式库。如果启动时传入 `--user-data-dir` 指向其他目录，独立窗口只读写该目录，并始终显示「独立 Mock 库」和「打开正式库」。测试结束后通过该按钮回到原有分组。

分组左侧的箭头可独立展开或收起目录。选中任意分组后可新建子分组，最多 8 级（含一级分组）。所有后代继承一级分组的匹配方式和响应格式，工装文本也共用一个回包文件。匹配时先检查一级分组的普通规则，再按目录顺序检查子分组，最后检查当前工装文本。删除分组会移除整个分支，保存前可以撤销。含子分组的配置使用 JSON 备份。

右键点击分组可添加子分组、添加或导入 Mock 文本、重命名和删除；右键点击文本可修改、移动或删除。删除需确认，保存前可以撤销。把文本拖到分组上可移动，拖到同类文本的上半部或下半部可调整顺序。普通规则跨一级分组移动时，匹配方式和使用到的响应编码须一致；工装 TXT 可移入 Hex 分组或空分组。同一母分组内移动当前工装文本不会改变回包文件。目录改动在 **保存并应用** 后生效。

客户端默认不加载示例分组。需要测试下列指令时，可通过 **规则文件** 手动导入 [示例规则](mock-examples.json)：

| App 写入 | Mock 返回 |
| --- | --- |
| `GET_STATUS` | `{"online":true,"battery":86}` |
| `{"cmd":"info","role":"admin"}` | `{"device":"BLE2WiFi","mode":"admin"}` |
| `{"cmd":"info"}` | `{"device":"BLE2WiFi","mode":"guest"}` |
| Hex `AA 01` | Hex `AA 81 00` |

分组的匹配方式可选 UTF-8 文本、Hex 字节或 JSON 字段。JSON 匹配要求指定的顶层字段全部等值，允许额外字段，嵌套值整体比较。响应格式可选 UTF-8 文本或 Hex 字节。多帧响应可以按位置配置格式，超出设置范围的帧沿用最后一种格式。UTF-8 响应原样返回，包括其中的 JSON 文本。原始模式每个载荷限制为 1–512 字节；项目模式按请求 / 响应协议各自计算指令体上限，完整帧最高 65536 字节，支持空 Body。JSON 备份保存全部项目设置；导出 TXT 仅交换指令体，重新导入时使用当前项目协议。

### 工装文本

可以直接载入 [分组 TXT 示例](mock-examples.txt)。每个分组由 `Group`、`Match` 和 `Response` 开头，后面可以添加多条规则。每条规则有一条 `Req` 和一条或多条 `Ans`，`Name` 可选。`TEXT` 的值使用带双引号的 JSON 字符串，支持 `\r\n` 等转义。`HEX` 填写十六进制字节，`JSON` 请求填写 JSON 对象。可以用 `#` 或 `;` 开头写整行注释。

```text
[COMMAND]
Group: "二进制指令"
Match: HEX
Response: HEX

Name: "二进制两帧响应"
Req: AA 10
Ans: AA 11
Ans: AA 12 00

Name: "查询版本"
Req: AA 20
Ans: AA 21 01
```

JSON 使用 `groups` 数组，每个一级分组包含 `name`、`matchType`、`responseTypes` 和 `rules`。子分组放在 `children` 数组，不单独配置匹配和响应格式。组内规则含 `name`、`request` 和 `responses`，可附加 `when`、`nextState`、`delayMs` 或 `noResponse`。每套最多 512 个分组和 512 条普通规则，每条最多 16 条响应。版本 2 JSON 同时保存 `project`、`protocol`、`scenario`。旧版平铺 TXT 和 JSON 仍可导入。

Hex 请求默认按指令体精确匹配，忽略十六进制大小写和排版空白。可在「请求指令体」或 TXT 的 `Req:` 中使用 `??` 忽略指定的一个字节，使用末尾 `**` 接受零个或多个尾部字节。例如 `08 FC 00 03 22 F1 90 ?? ?? ?? ??` 保留 CAN 地址、服务和 DID，只放开四个填充字节；`2E F1 90 **` 匹配固定前缀后的变长数据。通配请求至少保留一个固定字节，响应 `Ans:` 必须是实际字节。多条规则仍按列表顺序取首个命中，建议把具体规则放在范围更大的规则前面。普通规则和当前工装 TXT 均支持此语法，UTF-8 文本规则保持精确匹配。

VCI 项目先重组 BLE 分片、校验完整帧，再匹配指令体。`55 AA F0 F8` 请求头与 `55 AA F8 F0` 响应头由协议配置；长度按实际内容计算，序号随请求变化，XOR 随内容变化，均不应复制到 `Req:` 中。命令号、CAN 地址、服务、DID 和有效载荷长度用于区分业务，不能仅因多次记录不同就全部忽略。只在确认是无效填充或测试中允许变化的字段时使用通配。License 数据、随机数和功能密文之间存在关联，需由 Thinkcar 动态处理器计算回复。

含 `[BASIC SETTING]` 的工装文件按完整文本保存，支持 UTF-8、带 BOM 的 UTF-16 和 GB18030。分组内可用 **导入工装 TXT** 多选文件，或用 **导入工装目录** 递归读取 `.txt` 并保留相对路径。左侧每项对应一个文件，默认只读，点击 **修改** 后才可编辑；普通规则同样如此。每个一级分组可以设置一份回包文本，点击 **保存并应用** 后生效。「当前」标记正在监听的项目所用的唯一回包文本，停止监听后隐藏。修改保存在本机 Mock 配置中。含工装文本的分组用 JSON 备份。

未版本化的旧配置只提取唯一静态 Hex 响应。版本 2 指令体项目保留当前文件 `[COMMAND]` 的顺序及重复请求；无法解析的动态指令会提示错误，需补充对应业务语义。

### DPU 复位与 CAN 工装回包

[DPU 与 CAN 工装示例](project-dpu-can-example.json)包含 `25 05` 复位测试规则和 `CAN_Double.txt` 的 6 组 Req/Ans。在 **Mock 管理 → 规则文件** 导入 JSON，启用 Mock 并保存，在联调台启动 **项目指令体模拟**。客户端订阅 `FFF1` 后向 `FFF2` 写入完整帧。在 Mock 的「试匹配」中选 Hex 并输入 `25 05`，可查看完整请求 `55 AA F0 F8 00 03 00 25 05 2B` 和测试回包 `55 AA F8 F0 00 04 00 65 05 00 6C`。

要在已有 `CAN_Double.txt` 的分组中配置同样的交互，打开该一级分组的「项目与协议设置」，选择 **VCI · 消息类型包含在指令体中**。将 `25 05` → `65 05 00` 添加为分组内的 Hex 普通规则，继续使用当前工装文本。原工装里同一 `Req` 存在多个 `Ans` 时，可以用普通规则指定本次测试的应答，普通规则优先于工装文本。`65 05 00` 是测试应答。如果 App 在 CAN 数据前发送 `27 01` 或 `62 07` 等接头字段，需按实际收发记录配置完整的 VCI 指令体，包括这些字段。

### Thinkcar 诊断 App

[Thinkcar 虚拟接头示例](project-thinkcar-example.json)包含 Tcar 和 WeiXin 两个分组。导入并启用后，在「联调台」选择一个分组，以「项目指令体模拟」启动监听。两个分组提供 `21 03` 接头识别、`21 05` 版本、`24 07` 模式确认、`24 05` 测试随机数、`25 05` 复位和 CAN 工装应答。

示例的广播名与 `21 03` 应答序列号分别为 `989150000123` 和 `979860000123`。使用实际测试接头时，把所选分组的外设名称和 `21 03` 应答中的序列号一起改成 App 所选接头的序列号。示例数据用于联调，车型和接头专有命令以对应会话的 Req/Ans 为准。[iOS Pod 接入](../ios/README.zh-CN.md#thinkcar-诊断-app-自动接入)

在一级分组的 **项目与协议设置 → Thinkcar 接头模拟** 选择 **Diag2 / Diag3 · Audi V29.00**，可模拟 `21 18 02 02` License、`21 17` 诊断文件、`60 28` 随机数与功能校验，以及车型 DLicense。配置使用 `project.thinkcarMode`（`off`、`diag2`、`df51`）和 `project.thinkcarLicenseScenario`（`pass`、`challenge`），默认关闭。DF51 对应原生 `CBluetooth` 改写 `21 17` 后的回包布局。直接通过场景用于本地诊断联调，04 场景等待 App 重新获取不同的 License，App 的网络申请过程仍会执行。

处理器优先处理这些接头命令，序列号使用当前外设名称。每个 GATT 连接独立保存随机数和校验状态，复位后重新交换随机数。普通车辆命令使用组内规则及当前工装文本。功能加密按 Audi V29.00 源码的两轮 AES 和功能参数计算，其他车型或版本需要配置对应参数后再接入。

进入菜单后的 `27 01 60 27` 为 `GetDBSCarType()` 接头类型查询，模拟回复指令体 `67 01 00 0A`，沿用录制会话中的类型 `0A`。它与 `27 01 60 21` 的下位机软件类型 `07` 不同；完整帧的序号和 XOR 由当前请求自动生成。

后续 `27 01 60 01` 通信线路设置，以及与 `60 02` 波特率、`60 03` 时间参数组合的设置，按完整记录解析后回复 `67 01 FF 00`。未知或不完整的设置继续交给组内规则处理。

`27 01 61 05 FF 01 …` 是 `OneToOne_SendDataToEcuGetAnswer()` 包装的 CAN 控制器初始化。处理器解析内层 `55 AA` 的长度、命令和 XOR，支持通信线路、波特率、过滤 ID 与监听模式设置。参数可以变化，合法设置返回 `67 01 00 01 05 55 AA 01 00 01`；其中内层 `55 AA 01 00 01` 是原生 `SetCanIOLine()` 要检查的成功回复。普通工装里的 `08 …` CAN 请求与这种控制器命令属于不同格式，仅增加尾部通配不会生成正确的初始化回复。

## 请求历史

联调台每次成功 **启动监听** 会立即生成一条 **请求历史**，置顶显示为「进行中」。连接事件、BLE 请求与响应、Mock 事件和通知会实时追加，**停止监听** 后同一条记录显示为「已结束」。标题显示启动时间和关联的 Mock 名称。左侧可以搜索文本名、载荷、Mock 规则名称和会话 ID，进行中的记录始终置顶。

详情直接显示每条消息的时间、方向和内容，可以统一切换 Hex 或原始 JSON。通过 **在本条记录中搜索** 查找操作名、会话 ID、载荷或 JSON 内容。结果会自动翻页并高亮，可用 **上一个**、**下一个** 或 Shift+Enter、Enter 跳转。

请求历史保存在本机的 `userData/ble-history.json`，重启后可查看最近 1,000 条记录。旧版本保存的单次交互也可以查看。原始帧预览最多保留 2,048 个字符，合法 BLE 载荷单独完整保存。**请求历史** 页的清空按钮会删除已结束的历史记录。联调台的清空按钮只清理实时消息流。

## 手动下发与断开

- 要验证 PC 主动通知，先订阅模拟外设的通知特征，再选择该 GATT 连接。通用设备模式选择“通知特征”后填写原始通知字节（Hex/UTF-8）；项目模式填写响应指令体，引擎封装后分片通知（沿用请求字段时需先完成一次有效请求）；原始字节 / Echo 模式直接填写通知字节。
- 选择连接后使用 **断开 GATT 连接**，会发出协议的 `disconnected` 事件。**停止监听** 会关闭所有 WS 会话。
- 点击消息的操作名可查看 JSON（超长帧仅显示前 2048 字符）。记录保留在内存，最近 250 条；不会记录握手 Token。

联调台默认选择本机接口。选择局域网接口时，Electron 只绑定选中的地址。同一次 BLE2WiFi 运行中，停止后在同一地址和端口重新监听会沿用 Bearer Token。退出应用或切换监听地址、端口后，下次局域网监听会生成新 Token。

macOS 正式库会向本地 Xcode Debug 联调提供本次监听的地址和凭据。使用 `thinkcar_ediag` 的 **EasyDiag Mock** Scheme 时，先启动监听，再点 Xcode **Run**。详见 [Thinkcar 诊断 App 自动接入](../ios/README.zh-CN.md#thinkcar-诊断-app-自动接入)。

消息流中的 `tcp.open` 表示服务器收到 TCP 连接，`socket.open` 表示 WebSocket 会话建立。`ws.rejected` 记录握手被拒绝的 HTTP 状态及原因，`http.rejected` 记录无效 HTTP 请求。这些事件同时保存在请求历史中。

## 界面语言

渲染进程从 `ui/i18n.js` 加载英文/简体中文词典。首次启动（无本地偏好）默认**英文**（`<html lang="en">`），标题栏始终显示 **English / 简体中文** 切换按钮。切换立即作用于静态文案、标题、ARIA 标签、placeholder 以及动态生成的规则/设备/历史内容，并更新文档语言与标题；选择保存在 `localStorage` 的 `ble2wifi.ui.language`，刷新页面或重启 Electron 后恢复。原生窗口标题跟随渲染进程本地化的 `document.title`。

Electron 主进程（后端）、IPC 诊断与原生对话框同样默认**英文**。启动时以及每次切换界面语言时，渲染进程调用 preload 桥的 `setLanguage`（`window.bleBridge.setLanguage`），让后端语言跟随界面：之后的错误、warning 字段和原生对话框（如未保存更改提示）使用所选语言，已显示的设备库 warning 在切换后也会重新本地化。选择由渲染进程保存在 `ble2wifi.ui.language`，下次启动再次同步给后端。Mock 内容、设备 Profile、用户输入、内置设备/Profile 名称与协议字段属于数据，不由任一词典改写；CLI 工具默认英文，需要中文输出时使用 `--lang zh-CN` 或 `BLE2WIFI_LANG=zh-CN`。

Playwright 覆盖位于 `e2e/i18n.spec.mjs`（首次英文默认、即时切换、刷新后持久化、动态 Mock/设备内容、后端错误同步）、`e2e/native-language.spec.mjs`（全新原生 Electron 配置以英文启动、随界面切换后端诊断、已显示的设备库 warning 重新本地化）及 `e2e/electron-native.spec.mjs` 中的原生 Electron 重启保持测试。既有 UI 套件在启动前显式选择中文，继续覆盖中文翻译与原断言；后端 IPC 语言边界的单测在 `i18n.test.mjs`，`test-locale.mjs` 让旧测试套件默认在中文模式下运行。

## 自测与打包

```sh
npm test
npm run test:ui
npm run package
```

`npm run package` 将当前平台的可运行目录放在 `out/`，不是签名安装包。Windows、macOS 和 Linux 建议在对应平台打包、签名和验收。修改共享 `simulator/` 源码后，在 `electron/` 重新执行 `npm ci`，刷新本地依赖副本。

2026-12-23 实测（Electron）：`npm test` **89 项通过**（含 `i18n.test.mjs` 的英文默认与 IPC 语言边界覆盖）；`npm run test:ui` **50 项 Playwright 通过**（project 25 + devices 11 + multi-device 2 + native Electron 5 + 浏览器 i18n 5 + native-language 2）。`test:ui` 使用 Playwright，macOS 默认选用已安装的 Chrome；其他环境先执行 `npx playwright install chromium`。`e2e/electron-native.spec.mjs` 与 `e2e/native-language.spec.mjs` 通过 Playwright `_electron` 启动真实 Electron 窗口，验证 preload/IPC 源校验、隔离 user-data-dir、文件对话框、英文默认启动与语言切换（需 electron 运行时可执行 postinstall 下载；仅 macOS 实测）。`npm run lint` 为 ESLint；根目录 `npm run check` 同时检查两包。跨包完整验证矩阵（simulator、tools、SDK 集成、Android smoke、发布检查）与当前边界见[测试与验收](../protocol/ACCEPTANCE.zh-CN.md)。
