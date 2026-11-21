# Electron 联调台

需要 Node.js 22.12+。从项目根目录运行：

```sh
cd electron
npm ci
npm start
```

点击 **启动监听**。默认是 `ws://127.0.0.1:8765/ble`。Electron 主进程直接运行共享的 WS 模拟器，不需要另开服务。端口占用时，先关闭旧模拟器，或选择另一个端口并同步修改 Demo 地址。

## 连接原生 Demo

| 运行位置 | 原生 Demo 的连接方式 |
| --- | --- |
| macOS 上的 iOS 模拟器 | 使用 `ws://127.0.0.1:8765/ble`，Token 留空。Swift 和 Objective-C 都使用 Debug Scheme。 |
| Android 模拟器或 USB 调试真机 | 执行 `adb reverse tcp:8765 tcp:8765`，使用 `ws://127.0.0.1:8765/ble`，Token 留空。 |
| 同一隔离 LAN 上的 iOS / Android 真机 | 在桌面端选择电脑的 LAN 接口并启动，复制地址和生成的 Token 填到 Debug Demo。iOS 允许本地网络访问。 |

从 [iOS](../ios/README.md) 或 [Android](../android/README.md) 构建集成 Demo，保持桌面端开启 **未命中时自动回显**，在 Demo 的期望值留空并点击 **Run BLE test**。消息流应显示 `scan.start` / `scan.result`、`connect`、`discover`、`subscribe`、`write`、`notification`、`read`、`disconnect`；Demo 显示 `PASS: BLE echo matched`。

## Mock 规则

在左侧打开 **Mock 管理**，点击 **新建分组** 设置匹配方式和响应格式，再点击 **添加 Mock 文本** 填写规则名称、请求内容和返回值。组内规则继承分组设置。分组和组内规则都可以调整顺序，首条命中生效。打开 **规则文件** 可导入或导出 TXT / JSON。导入会替换草稿，勾选 **启用 Mock** 并点击 **保存并应用** 后生效并保存在本机。**试匹配** 使用当前草稿。

客户端默认不加载示例分组。需要测试下列指令时，可通过 **规则文件** 手动导入 [示例规则](mock-examples.json)：

| App 写入 | Mock 返回 |
| --- | --- |
| `GET_STATUS` | `{"online":true,"battery":86}` |
| `{"cmd":"info","role":"admin"}` | `{"device":"BLE2WiFi","mode":"admin"}` |
| `{"cmd":"info"}` | `{"device":"BLE2WiFi","mode":"guest"}` |
| Hex `AA 01` | Hex `AA 81 00` |

分组的匹配方式可选 UTF-8 文本、Hex 字节或 JSON 字段。JSON 匹配要求指定的顶层字段全部等值，允许额外字段，嵌套值整体比较。响应格式可选 UTF-8 文本或 Hex 字节。多帧响应可以按位置配置格式，超出设置范围的帧沿用最后一种格式。UTF-8 响应原样返回，包括其中的 JSON 文本。每个载荷限制为 1–512 字节。

原生 Demo 可将 `GET_STATUS` 填入 **UTF-8 payload**，将 `{"online":true,"battery":86}` 填入 **Expected response (optional)**。运行后，Electron 显示 `mock.hit` 和规则名称，Demo 的通知和读回均匹配时显示 `PASS: BLE response matched`。Hex 示例可在桌面端试匹配或由自己的 App 发送二进制指令。

命中规则后，`write` 先返回成功确认，然后按规则顺序向已订阅的 App 发送通知。同一连接的后续读请求返回最后一条响应。未命中时，写入值可读，由 **未命中时自动回显** 决定是否发送通知。Mock 默认关闭，只匹配当前模拟外设 `FFF1` 上的写入。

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

JSON 使用 `groups` 数组，每组包含 `name`、`matchType`、`responseTypes` 和 `rules`。组内规则只含 `name`、`request` 和 `responses`。每套最多 512 个分组和 512 条规则，每条最多 16 条响应。旧版平铺 TXT 和 JSON 仍可导入，相邻且配置相同的规则会归在一起，保持原有命中优先级。

含 `[BASIC SETTING]` 的工装文件按完整文本保存，支持 UTF-8、带 BOM 的 UTF-16 和 GB18030。分组内可用 **导入工装 TXT** 多选文件，或用 **导入工装目录** 递归读取 `.txt` 并保留相对路径。左侧每项对应一个文件，默认只读，点击 **修改** 后才可编辑；普通规则同样如此。每组选择一份**当前文本**，点击 **保存并应用** 后用于回包。修改只保存在本机 Mock 配置，不会覆盖导入的源文件。含工装文本的分组用 JSON 备份。

工装回放使用当前文件 `[COMMAND]` 中有唯一静态 Hex 响应的请求。指令控制标记及动态行为保存在原文中，静态回放仅使用能直接识别的请求和响应。

## 请求历史

左侧 **请求历史** 自动收集各会话的 BLE 请求与事件。一次请求的确认、Mock 命中和由该请求触发的通知会显示在同一条详情里。后续读请求、手动通知及连接事件有独立的记录。可以按操作筛选，或搜索请求载荷、Mock 规则名称和会话 ID。点击记录可查看时间、会话、UTF-8、Hex 和原始帧 JSON。

请求历史保存在本机的 `userData/ble-history.json`，重启后可查看最近 1,000 条交互。原始帧预览最多保留 2,048 个字符，合法 BLE 载荷单独完整保存。**请求历史** 页的清空按钮会删除已保存的记录。联调台的清空按钮只清理实时消息流。

## 手动下发与断开

- 要验证 PC 主动发通知，先关闭 Mock 和 **未命中时自动回显**，启动原生 Demo，等待消息流收到 `write`，然后选择已订阅的 GATT 连接。在 Demo 的 15 秒超时前，以 UTF-8 发送相同数据（默认 `BLE2WiFi`），或以 Hex 输入 `42 4c 45 32 57 69 46 69`。手动通知会同时更新该链路的可读值；数据匹配时 Demo 完整回环并显示 `PASS`。
- 选择连接后使用 **断开 GATT 连接**，会发出协议的 `disconnected` 事件。**停止监听** 会关闭所有 WS 会话。
- 点击消息的操作名可查看 JSON（超长帧仅显示前 2048 字符）。记录保留在内存，最近 250 条；不会记录握手 Token。

LAN 模式每次启动生成新的 Bearer Token。`ws://` 不加密，仅用于隔离的调试网络，请勿暴露到公网。桌面端模拟协议外设，不控制电脑的蓝牙无线电。

## 自测与打包

```sh
npm test
npm run package
```

`npm run package` 将当前平台的可运行目录放在 `out/`，不是签名安装包。Windows、macOS 和 Linux 建议在对应平台打包、签名和验收。修改共享 `simulator/` 源码后，在 `electron/` 重新执行 `npm ci`，刷新本地依赖副本。
