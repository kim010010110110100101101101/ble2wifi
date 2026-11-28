# 指令体项目测试与验收

验证日期：2026-11-27。当前可执行测试 **94 项通过，0 项失败、0 项跳过**：模拟器 36 项、桌面业务与真实 WebSocket 43 项、浏览器界面 12 项、Swift SDK 3 项。

这些结果验证了当前协议引擎、配置工具和仓库内合成示例。用户指定项目的协议说明、实际 Req / Ans 和完整收发报文尚未提供，因此首要目标“完成指定项目的全部蓝牙交互”仍待实际项目验收。

2026-11-28 新增 ECU 配置后回归通过 99 项。模拟器 36 项、桌面业务和 WebSocket 46 项、浏览器界面 13 项、Swift SDK 4 项。新增覆盖 VCI 序号与 XOR、诊断重试与故障码隔离、ELM327 按 ECU 路由、界面保存和 Swift SDK 的分片 VIN 通知。Android SDK 已发布到仓库内测试 Maven 目录，Debug Demo 已在 Android API 35 模拟器通过 ELM327 电压查询。Android Demo 验证使用合并的 `FFF1` 收发特征，两个项目样例默认分开写入与通知特征。

Swift Debug Demo 在 iOS 26.3 模拟器完成 ELM327 **20 次收发**和 VCI ECU **14 次收发**。每个场景包含两条 GATT 连接，分别执行扫描、发现、订阅、通知比对、读回和断开。复诊确认转速采样和模拟故障码在重连后恢复。验收使用 [iOS 模拟器命令](../ios/demo/README.md#ios-模拟器-ecu-诊断)。

## 需求与证据

| 需求 | 可复现的验证 | 结果与范围 |
| --- | --- | --- |
| Req / Ans 只表示指令体，Header / Body / End 分开 | `simulator/protocol.test.mjs`、`protocol-boundaries.test.mjs`，`electron/project.test.mjs`、`e2e/project.spec.mjs` | 通过。VCI 明确验证偏移 9 的 Body；自定义完整报文独立给出预期字节；预览与历史显示各段。 |
| 同一指令体用于不同项目，各自封装 | `electron/project-acceptance.test.mjs`、`project.test.mjs` | 通过。相同 Body 在 VCI / XOR 和自定义 SUM8 / 固定帧尾项目中分别完成真实 WS 收发。 |
| 长度规则、大小端、计数器与请求字段映射 | `simulator/protocol.test.mjs`、`protocol-boundaries.test.mjs`、`electron/project.test.mjs` | 通过。覆盖 body / frame / afterLength、长度修正、位宽限制、计数器回绕 / 负步长 / add、重试与请求字段映射。 |
| 可修改 XOR、SUM 与 CRC 规则 | `simulator/protocol.test.mjs`、`protocol-boundaries.test.mjs`、`electron/e2e/project.spec.mjs` | 通过。XOR8、SUM8/16、CRC8/16/32；以 `123456789` 标准校验值验证常用 CRC 变体，界面验证默认值与自定义参数。 |
| GATT 分片、粘包、转义与边界恢复 | `simulator/protocol-stream.test.mjs`、`protocol-boundaries.test.mjs` | 通过。72 组配置，各含 15 种 Body 长度，固定随机种子切分及整批粘包；转义长度 / 校验字节遍历所有切分点，另验证重叠帧头、错误帧恢复和超时。 |
| 长指令体、空 Body、请求与响应不同上限 | `simulator/protocol-boundaries.test.mjs`、`electron/project-acceptance.test.mjs`、`project.test.mjs` | 通过。空 Body 恰好填满最大帧、65536 字节完整帧、单向 700 字节配另一方向 1 字节长度字段、超过旧 256 KiB 文本限制的导入导出；单次 GATT 写入超过 512 字节会拒绝。 |
| 多步骤、状态、重复请求、多响应、延迟和无响应 | `simulator/protocol.test.mjs`、`project-session.test.mjs`、`electron/project.test.mjs` | 通过。未命中 / 校验失败不推进业务步骤，循环重置业务状态，重试重发原完整响应，静默指令改变状态且不消耗响应计数器。 |
| 每连接独立及断开清理 | `simulator/project-session.test.mjs`、`electron/project.test.mjs` | 通过。同一 WS 内多个 GATT 连接独立运行；重连从头开始；断开取消分片和接收超时；发送队列上限 1 MiB，溢出不提交业务步骤。 |
| 外设、UUID 和写入属性可配置 | `electron/project.test.mjs` | 通过。16 / 32 / 128 位 UUID、自定义服务 / 收发特征、有响应与无响应写入、拒绝错误特征和不支持的写入方式。模型限于一个服务及收发通道。 |
| 测试人员编辑与配置持久化 | `electron/actions.test.mjs`、`project-acceptance.test.mjs`、`e2e/project.spec.mjs` | 通过。JSON 项目备份、TXT 指令体交换、中文编码、实际保存动作和重启恢复；非法草稿 / 写盘失败不替换当前配置，取消导出保留文件。 |
| 协议字段编辑不会破坏其他字段 | `electron/e2e/project.spec.mjs` | 通过。开关长度 / 计数器 / 校验保留名称、位置、引用和两个方向各自参数；切换预置清理旧缓存；导入只改协议时也确认草稿替换；返回查看模式禁用无响应开关。 |
| 可诊断完整协议帧 | `electron/project.test.mjs`、`history.test.mjs`、`e2e/project.spec.mjs` | 通过。完整帧及 Body 保存、持久化、搜索，显示协议错误 / 业务未命中 / 重试；超长 JSON 预览截断后仍能查找完整 Body。 |
| SDK 透传完整原始 GATT 字节 | `simulator/verify-ios.mjs`、`ios/sdk/Tests/EchoTests.swift` | 通过。macOS 上运行 Swift SDK 测试，自动启动临时 Echo 与 VCI 项目服务，验证发现、写入、分片通知、读取和断开。未覆盖 iOS 真机与 App UI。 |

72 组组合测试补充分片覆盖；算法正确性另由标准校验值及手工给出的完整报文验证，避免只依赖同一编解码器的往返结果。

## 本次测试暴露并修复的问题

- 请求与响应共用较小的 Body 上限，误拒绝另一方向合法长报文；TXT 导出还可能丢失项目上下文，退回 512 字节限制。
- 空 Body 恰好填满最大帧时被拒绝；固定整数和请求初始计数器验证未一致应用 `add` 修正。
- 无长度协议允许数据提前出现结束符；与转义标记重合的结束符及保留字段名没有在配置时拒绝。
- 计数器重新启用后改变位置并误改消息类型；校验字段丢失自定义名称 / 引用；CRC 表单默认值与引擎不一致。
- 相同指令体、不同协议的导入可无确认覆盖草稿；返回查看模式时无响应开关仍可编辑。

## 运行方式

从仓库根目录安装模拟器依赖并测试：

```sh
npm --prefix simulator ci
npm --prefix simulator test
```

安装桌面依赖后执行业务及界面测试。共享 `simulator/` 源码更新后重新执行 `npm ci`，刷新 `file:../simulator` 的本地副本：

```sh
npm --prefix electron ci
npm --prefix electron test
npm --prefix electron run test:ui
```

界面测试默认在 macOS 使用已安装的 Google Chrome；其他环境使用 Playwright Chromium，先在 `electron/` 执行 `npx playwright install chromium`。可用 `BLE2WIFI_TEST_BROWSER=chromium` 指定。结果写入 `electron/test-results/ui-report.json`，失败时保存截图和 trace；这些输出不入库。测试使用随机本机端口和临时配置文件，不覆盖正常桌面配置。

macOS / Xcode 工具链下执行 SDK 集成测试，脚本会自动启动并关闭临时服务：

```sh
npm --prefix simulator run test:ios
```

## 未完成的验收与能力边界

| 项目 | 当前状态 | 完成条件 |
| --- | --- | --- |
| 用户指定的真实蓝牙项目 | 待验收 | 根据实际协议和完整报文确定字段边界 / 计算范围，导入真实指令体，用目标 App 覆盖握手、初始化、全部指定业务、异常、重试及断开重连。当前 VCI fixture 是合成示例。 |
| Electron 原生运行时 / IPC / 文件对话框 | 未验证 | 本次 Electron 运行时下载报 `TypeError: fetch failed`。浏览器测试加载真实 renderer、共用生产动作与磁盘存储，通过 HTTP 测试适配器连接；不能据此证明 preload、原生 IPC、系统对话框及打包产物正确。需运行实际 Electron 完成同样流程。 |
| Android SDK / Hook / Demo 构建和设备验证 | 模拟器已验证，目标 App 与真机待验收 | 使用本机 Gradle 8.14.1 和 JDK 17 完成 SDK 发布及 Debug Demo 构建。Android API 35 模拟器完成 ELM327 扫描、订阅、写入、通知、读取和断开。 |
| 业务脚本、加密和定时主动业务消息 | 当前未实现 | 文本中无法识别的动态标记会拒绝编译。需按真实业务定义变量运算、分支、加解密、主动通知触发等语义，再增加对应独立报文测试。当前支持手动主动通知。 |
| 任意 GATT 拓扑及无线行为 | 当前范围之外 | 当前配置为单服务、写入与通知通道；桥接不模拟射频、配对、系统后台 BLE 行为。多服务 / 其他特征需扩展模型与原生适配。 |

指令体组帧及两种 ECU 样例已通过自动验证。指定接头的完整流程及发布产物按上表验收。
