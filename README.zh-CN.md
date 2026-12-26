# BLE2WiFi · 通用蓝牙 Mock 联调台

[English](README.md) · **简体中文** · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md) · [Apache-2.0](LICENSE)

Electron 调试台通过 WebSocket 模拟 BLE 外设。iOS / Android App 接入 BLE2WiFi SDK/Hook 后，可以在没有真实蓝牙硬件的情况下联调扫描、连接、服务/特征发现、读写、订阅通知、主动通知与断开；同一桌面端支持多种设备定义。

> **语言**：桌面端界面、CLI 输出与 Electron 后端诊断默认英文；顶栏可切换简体中文并记入本地设置，切换会同步后端诊断与原生对话框。CLI 可加 `--lang zh-CN`（或 `--lang=zh-CN`），或设置 `BLE2WIFI_LANG=zh-CN`。内置设备/Profile/规则名是英文专有数据名，不参与机器翻译。iOS Demo 默认英文、系统首选中文时显示中文，导航栏 **Language / 语言** 按钮可选 English / 简体中文 / 跟随系统（持久化 `BLE2WiFi.demo.language`）。英文文档为默认版本，每篇中文翻译以 `.zh-CN.md` 同级保留，文首提供语言切换。

当前有两类模拟能力并行：

- **通用设备模拟（新）**：以 `DeviceProfile v3` 描述多服务/多特征外设，内置心率手环、UART Echo，可在“设备库”复制/编辑/保存自定义设备，并在联调台选择“通用设备模拟”运行。支持动态读值、写入规则、周期通知、设备状态手动注入与可选 GATT 扩展；Round 3 新增 GATT 状态码/故障注入、分片长写/MTU、声明式触发器与表达式、linkState、descriptor hooks、scan 过滤、多设备并发与设备包导入导出。Round 4 新增受信任 hooks/Pack 的 CLI 与设备库入口、通用抓包导入/回放、SDK 兼容性自检、真机验收套件，以及 Apache-2.0/CI/发布工程。
- **VCI / 诊断专用模拟（Legacy Pack，兼容保留）**：原有项目指令体、帧协议字段、ECU / ELM327、Thinkcar 接头与工装规则保留原配置格式、原 Mock 管理界面和原行为，适合继续做 VCI/诊断联调。

## 目录

| 目录 | 内容 |
| --- | --- |
| [`ios/sdk/`](ios/sdk) | iOS 桥接库、Podspec、Swift Package 和 SDK 测试 |
| [`ios/demo/`](ios/demo) | Swift 和 Objective-C 两个独立 Demo App，通过同一 Podfile 集成 SDK |
| [`android/sdk/`](android/sdk) | Android Runtime AAR 和 Gradle Hook 插件，可独立构建、发布 |
| [`android/demo/`](android/demo) | 独立 Android App，通过 Maven 坐标接入已发布的插件和 AAR |
| [`electron/`](electron) | PC 联调台、WS 监听、连接管理、设备库、Mock 管理、请求历史与手动注入 |
| [`electron/ui/`](electron/ui) | 联调台/设备库/Mock 管理/历史界面 |
| [`simulator/`](simulator) | 通用 GATT/行为核心、内置设备 Pack、Legacy VCI driver、WS 服务端、`serve-profile.mjs` Profile/Pack CLI、`capture-cli.mjs` 抓包导入/回放与协议测试 |
| [`examples/`](examples) | [JSON DeviceProfile 教程](examples/custom-device/README.zh-CN.md)（含可导入示例和抓包）及 [hooks Pack 示例](examples/hooks-pack/README.zh-CN.md) |
| [`scripts/`](scripts) | 静态检查、SDK 兼容性自检、真机预检、发布检查 |
| [`.github/workflows/`](.github/workflows) | CI（Node/UI/Swift/Android）与 tag 发布工作流 |
| [`protocol/`](protocol/README.zh-CN.md) | WS 协议 v1 及[可选扩展操作](protocol/README.zh-CN.md#可选扩展操作) |
| [`docs/`](docs) | [DeviceProfile v3](docs/device-profile-v3.zh-CN.md)、[抓包格式](docs/capture-format.zh-CN.md)、[SDK 兼容矩阵](docs/sdk-coverage.zh-CN.md)、[真机验收](docs/real-device-acceptance.zh-CN.md)与[开发计划](docs/development-plan.zh-CN.md) |

## 快速开始

环境要求：Node.js **22.12+** 与 npm。构建 SDK Demo 另需 Xcode（iOS）或 JDK 17 + Android SDK 35（Android）。

```sh
git clone https://github.com/kim010010110110100101101101/ble2wifi.git
cd ble2wifi

# 桌面联调台（将本地 simulator 安装进 electron/node_modules）
npm --prefix simulator ci
npm --prefix electron ci
npm --prefix electron start

# 无界面：校验并启动示例 JSON DeviceProfile
npm run serve -- --check --profile examples/custom-device/device-profile.json
npm run serve -- --profile examples/custom-device/device-profile.json

# 该示例的无依赖 WS 冒烟（启动临时 server）
npm run example:custom-device
```

默认端点为 `ws://127.0.0.1:8765/ble`。在工作台打开 **设备库** 编辑或导入设备，再在 **联调台** 选择 **通用设备模拟** 并开始监听。局域网或设备农场场景可传 `--host 0.0.0.0`；CLI 在非回环监听时会生成并打印 Bearer token。

1. 打开左侧 **设备库**：内置“心率手环（标准 GATT）”和“UART Echo（原始字节）”，可复制为自定义设备、导入 JSON、**导入抓包** 生成 GATT 草稿或 **导入 Pack**（受信任 hooks，会话级只读）；**校验 JSON** 会调用后端 `compileProfile` 做完整语义校验并报告服务/特征数，保存时再规范化。格式见 [DeviceProfile v3 与可选能力](docs/device-profile-v3.zh-CN.md)。
2. 回到 **联调台**，模拟模式选择 **通用设备模拟**，选择刚保存的设备；可勾选“多设备模式”并多选多台设备同时启动（默认 `ws://127.0.0.1:8765/ble`）。设备库支持 Profile JSON 导入/导出与行为模板插入（通知流/写规则）。
3. App 或 WS 客户端扫描并连接后，可完成 discover / read / write / subscribe。运行中可在页面：
   - 按已订阅特征手动下发通知（选择“通知特征”，填字节内容）；
   - 编辑“设备状态”JSON 并应用（例如修改 `heartRate` / `battery`），下一次周期通知或动态读值立即使用新状态；
   - 断开 GATT 连接并观察实时流量。
4. 内置心率手环示例：`180D/2A37` 订阅后每 1000ms 通知 `[0x00, heartRate]`；`180D/2A39` 支持写入 `01 <bpm>` 更新心率并立即通知；`180F/2A19` 读取实时电量；`180A/2A29`、`2A24` 为设备信息。自定义设备可用短周期（如 20–50ms）在测试中快速验证。

设备库保存在与 `mock-rules.json` 同目录的 `devices.json`（独立 Mock 库同样隔离）；任一自定义 Profile 非法时全部自定义设备不启用、内置设备仍可用，并在界面显示 warning。

**可选 GATT 能力**（indication 确认、自定义 descriptor、MTU/分片写入上限、配对门禁、广播厂商数据、特征 faults）在 Profile 中全部可省略；默认值等于既有行为。iOS/Android SDK 已映射这些能力：descriptor 经标准发现/读写 API 暴露，indicate 自动确认，遇到 `Link is not paired` 自动 `pair` 后重试一次，广播厂商数据/serviceData/txPower 进入标准扫描回调，写入按已知 MTU 自动分片（`offset`/`final`，≤8192 B 总值），Android `requestMtu` 会更新该 link 分片阈值；GATT 失败可携带 `gattStatus`（Android 回调 status / iOS `BLE2WiFiError.gattStatus`）。Android bond 广播通过 BONDING/BONDED 事件与 Hook receiver 代理近似；真实 SMP/链路加密/系统配对弹窗不模拟。详情见 [DeviceProfile v3](docs/device-profile-v3.zh-CN.md) 与 [可选 WS 扩展操作](protocol/README.zh-CN.md#可选扩展操作)。

## 对接自己的 BLE 协议（JSON DeviceProfile）

用 `DeviceProfile v3` JSON 描述你的 service/characteristic、读写、通知、streams/rules、状态与可选能力。[自定义设备教程与示例](examples/custom-device/README.zh-CN.md)

```sh
# 校验示例 Profile（JSON 解析 + 完整 compileProfile）
npm run serve -- --check --profile examples/custom-device/device-profile.json

# 启动示例设备（默认 ws://127.0.0.1:8765/ble；可重复 --profile 启动多台）
npm run serve -- --profile examples/custom-device/device-profile.json

# 自动启动临时 server 并用无依赖 WS 客户端验证（14 checks）
npm run example:custom-device
```

示例：`FFE0` 服务 / `FFE1` 遥测 notify / `FFE2` 写命令 / `FFE3` 状态读，包含周期 stream、写规则、linkState、2901 descriptor、广播扩展与 MTU。也可在 Electron 设备库“导入 JSON”后保存、在联调台运行。需要 CRC/加密/复杂脚本时使用下一节的 hooks / Pack。

## 高级：hooks / Pack（CRC、加密、复杂脚本）

当 JSON DSL 不够用时，写受信任的 ESM Pack（`export default { profile, hooks }`）；CLI 和 Electron 设备库都可加载。

```sh
# CLI：校验 / 启动 Pack（可重复，可与 --profile 混用）
npm run serve -- --check --pack examples/hooks-pack/checksum-pack.mjs
npm run serve -- --pack examples/hooks-pack/checksum-pack.mjs

# 6 checks 冒烟（校验和 hooks）
npm run example:hooks-pack
```

在 Electron 的 **设备库 → 导入 Pack** 中选择 `.mjs`。外部 Pack 以只读方式显示，仅在本次会话生效。Pack 在 Node 主进程或 CLI 中以当前用户权限执行，只导入可信文件。[Pack 契约与示例](examples/hooks-pack/README.zh-CN.md)

## 抓包导入 / 回放

`ble2wifi-capture/v1` 是 WS v1 请求/结果/事件转录（不是 btsnoop/HCI 解析）。可把一次联调会话导入为 GATT 草稿，或在指定 Profile 上回放并断言结果/事件：

```sh
# 由抓包生成 DeviceProfile 草稿（GATT 骨架 + 当前值；behavior 需补充）
npm run capture:import -- --capture examples/custom-device/capture.json --out /tmp/captured.json

# 在示例 Profile 上回放（8 步，8 result + 1 event 校验）
npm run capture:replay -- --capture examples/custom-device/capture.json --profile examples/custom-device/device-profile.json

# 也可对已运行 server 回放：--url ws://127.0.0.1:8765/ble [--token T]
```

Electron 设备库还有 **导入抓包** 按钮：选择 `capture.json` 会载入未保存的 GATT 草稿（1 服务/3 特征、含抓包当前值），补充 behavior 后保存。格式、匹配规则与 API 见 [抓包格式](docs/capture-format.zh-CN.md)。

## 连接应用

### iOS（CocoaPods）

在 Debug 配置加入 Pod，再通过 Swift/ObjC 兼容层接入，完整说明与局域网权限见 [iOS 指南](ios/README.zh-CN.md)。

```ruby
# ios/demo/Podfile
pod 'BLE2WiFi', :path => '../sdk', :configurations => ['Debug']
```

Git 标签安装也可用：`pod 'BLE2WiFi', :git => 'https://github.com/kim010010110110100101101101/ble2wifi.git', :tag => 'v0.1.1', :configurations => ['Debug']`（根目录 `BLE2WiFi.podspec` 符号链接；`:podspec => 'ios/sdk/BLE2WiFi.podspec'` 也可）。尚未发布到 CocoaPods trunk。

```swift
#if BLE2WIFI
import BLE2WiFi
#else
import CoreBluetooth
#endif

try BLE2WiFiConfiguration.configure(url: URL(string: "ws://127.0.0.1:8765/ble")!)
```

### Android（Gradle Hook）

把 SDK 发布到 Maven 仓库（`./gradlew -p sdk publish` 会写入仓库内 demo 用 Maven 仓库），再在 Debug variant 应用 hook 插件和 runtime：

```gradle
plugins { id 'dev.ble2wifi.hook' version '0.1.1' }
dependencies { debugImplementation 'dev.ble2wifi:runtime:0.1.1' }
```

在 `gradle.properties` 设置 `ble2wifi.packages=com.example.app.ble`，并在调用 BLE 前于主线程调用 `BridgeBle.configure(url, token, allowInsecure)`。仓库配置、允许的包范围、明文流量与本地网络权限见 [Android 指南](android/README.zh-CN.md)。

### 原生 WebSocket 客户端

通过 `ws://127.0.0.1:8765/ble` 实现 [协议 v1](protocol/README.zh-CN.md)；[examples/custom-device/smoke.mjs](examples/custom-device/smoke.mjs) 是不依赖第三方库的最小客户端。模拟器模拟 BLE Central / GATT Client 侧：scan、connect、discover、read、write、subscribe 与 disconnect。

## SDK 兼容性自检

[SDK 兼容矩阵](docs/sdk-coverage.zh-CN.md) 与 [sdk-coverage.json](sdk-coverage.json) 列出 iOS/Android 已支持、明确不支持、仅本地 mock 的 API；`sdk-selfcheck` 扫描宿主 App 源码，按清单报告 `supported / unsupported / localOnly / unknown` 并提示 Gradle Hook / Pod 集成：

```sh
npm run selfcheck:sdk -- --platform all --path ios/demo --path android/demo
npm run selfcheck:sdk -- --platform android --path <app-src> --json
npm run test:tools                             # 自检工具测试（11 项）
```

## 真机验收

- 手册与 37 条用例矩阵：[real-device-acceptance.md](docs/real-device-acceptance.zh-CN.md)；预检：`node scripts/real-device-preflight.mjs [--target ios|android|all] [--json]`。
- 2026-12-23 实测：[iPhone 16 Demo 实测](protocol/ACCEPTANCE.zh-CN.md#iphone-16-demo)。在实体 iPhone 16（iOS 27.2.1）上完成 Swift/ObjC Demo 真机签名、安装与 4 次 LAN Demo smoke（VCI、ObjC VCI、ELM327 20 次/2 会话、VCI ECU 14 次/2 会话）全部 PASS，测试后已卸载。
- **外部真实目标 App 验收、Android 真机、真机通用可选能力仍为 BLOCKED / NOT RUN**（当前无外部目标 App、无 Android 真机）；Demo 真机预验证不计作真实目标 App 通过，详见实测记录。

## 旧 VCI / Thinkcar / ECU 使用方式

旧流程保持不变：在 **Mock 管理 → 规则文件** 导入 [VCI 指令体项目示例](electron/project-vci-example.json)，勾选 **启用 Mock**、**保存并应用**；在联调台的 **模拟模式** 选择 **项目指令体模拟**，选择模拟分组并启动监听。协议与场景配置见[项目协议配置](protocol/PROJECTS.zh-CN.md)。

需要模拟 ECU 时可导入 [VCI 二进制 OBD-II](electron/project-ecu-vci-example.json) 或 [ELM327 文本接头](electron/project-elm327-example.json)；它们继续由 Legacy Pack 按原方式消费，不改写为 v3 Profile。原始字节 / Echo 仍可选 **原始字节 / Echo**，以 `FFF0`/`FFF1` 做最简联调。

## 运行测试

```sh
npm --prefix simulator ci
npm --prefix simulator test                  # 207 项：原 192 + locale 引导 1 + 运行时 i18n 14（协议/核心/DSL/分片/多设备/Schema/Pack/抓包/CLI/兼容）

npm --prefix electron ci
npm --prefix electron test                   # 89 项：原 79 + 后端/IPC i18n 9 + locale 引导 1
npm --prefix electron run test:ui             # 50 项：原 41 + i18n 浏览器 5 + 语言切换/重启/原生对话框 4

npm --prefix simulator run test:ios          # macOS/Xcode：Swift SDK 13 项

npm run check                                # node --check（electron + simulator + root scripts）+ 两包 ESLint
npm run check:tests                          # 上面 + 两包 node --test（207 + 89）
npm run test:tools                           # 工具/i18n 测试（19 项）
npm run test:pack                            # 打包 tarball → 干净目录安装 → 两个 bin + JS API 冒烟（6 checks）
npm run example:custom-device                # Path A 示例 WS 冒烟（14 checks）
npm run example:hooks-pack                   # hooks Pack 示例冒烟（6 checks）
npm run android:test                         # Android JUnit/Robolectric 28 项（需 JDK 17 + Android SDK 35）
npm run android:api-diff                     # Hook 重映射类 vs android-35：308/308 public 成员、0 missing/0 conflicts
npm run android:smoke -- --avd <新AVD名> --create-avd  # 临时 AVD 实跑 41+9+Echo checks（自动清理 AVD/emulator）
npm run release:check                        # 发布就绪检查（含 tag/许可证/PII/路径/打包校验）
```

Android Debug Demo 可在 API 24+ 模拟器/真机验证通用 fixture（41 checks + GattStatus 9 checks）与旧 Echo：见 [Android README](android/README.zh-CN.md#generic-gatt)。2026-12-23 后续修复已在临时 API 35 AVD 上实跑 Generic 41、GattStatus 9、Echo 全 PASS；Android JVM 测试 28 项通过，JVM/Robolectric 与 API 审计已纳入 CI，模拟器 smoke 有独立 CI job。首轮 GitHub CI 中 Node、UI、Swift 与 Android 构建通过；`android-emulator` job 因测试服务缺少 `ws` 失败，现已在该 job 补上 `npm --prefix simulator ci`，并在失败时上传 `android-emulator-diagnostics`。

### CI job

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) 在 push 到 `main`、pull request 和手动触发时运行。五个必需 job 覆盖 Node、UI、Swift、Android 与 Android 模拟器；`ci-summary` 把结果汇总为运行摘要中的一张表，并在任一未通过时失败。对应的本地复现命令见上表：

| Job | 本地复现 |
| --- | --- |
| `node` | `npm --prefix simulator ci && npm --prefix simulator run lint && npm --prefix simulator test`；`npm --prefix electron ci && npm --prefix electron run lint && npm --prefix electron test`；`npm run check`；`npm run test:tools`；`npm run example:custom-device`；`npm run example:hooks-pack`；`npm run test:pack`；`node scripts/release-check.mjs` |
| `ui` | `npm --prefix simulator ci && npm --prefix electron ci`；`cd electron && npx playwright install chromium && npm run test:ui`（Linux 无显示器时加 `xvfb-run -a`） |
| `swift` | `npm --prefix simulator ci`；`cd ios/sdk && xcrun swift build`；`npm --prefix simulator run test:ios`；`cd ios/demo && pod install`；再按 workflow 用 `xcodebuild ... -sdk iphonesimulator CODE_SIGNING_ALLOWED=NO` 构建两个 Demo scheme |
| `android` | `cd android && ./gradlew --no-daemon -p sdk publish && ./gradlew --no-daemon -p demo assembleDebug && ./gradlew --no-daemon -p sdk :runtime:testReleaseUnitTest`；`node scripts/android-api-diff.mjs` |
| `android-emulator` | `npm --prefix simulator ci`；在已启动的 API 35 模拟器上运行 `node scripts/android-smoke.mjs --serial emulator-5554 --skip-build --diagnostics-dir smoke-diagnostics`（本地：`npm run android:smoke -- --avd <新AVD名> --create-avd`） |

Android 模拟器 smoke 失败时，`android-emulator-diagnostics` artifact 包含驱动摘要 `summary.json`、各场景的 fixture 输出与 logcat、模拟器日志和 `adb`/设备状态；workflow 也会在 emulator runner 步骤之后快照 `adb devices`、logcat、`getprop` 与 `dumpsys activity`。

结果记录于 2026-12-23（Round 4：hooks/Pack、抓包、SDK 自检、真机验收套件、开源发布工程；Round 5：按 review 修复分片写/CLI/抓包 URL/双端超时、Android 测试与 API 补齐、发布脱敏与打包门禁）；之前 Round 3 与 Path A 记录保留在[验收记录](protocol/ACCEPTANCE.zh-CN.md)。真实目标 App/Android 真机仍未验收，见[实测记录](protocol/ACCEPTANCE.zh-CN.md#iphone-16-demo)。修改 `simulator/` 后重新 `npm --prefix electron ci`（或等效同步 `electron/node_modules/ble2wifi-simulator`），再跑桌面与 UI 测试。测试使用随机本机端口与临时配置文件，不覆盖正常桌面数据。

## 真机与局域网

iPhone 真机通过局域网连接时，在 Electron 选择 Mac 的局域网网卡并启动监听，App 使用界面给出的 WebSocket 地址与 Bearer Token；宿主 Info.plist 需声明本地网络权限，见 [iOS 真机联调](ios/README.zh-CN.md#真机与局域网联调)。Android 模拟器或 USB 调试真机可执行 `adb reverse tcp:8765 tcp:8765` 后使用 `ws://127.0.0.1:8765/ble`。2026-12-23 已在 iPhone 16 上完成 Demo 真机 smoke；外部真实目标 App/Android 真机仍待验证（见 [真机验收记录](protocol/ACCEPTANCE.zh-CN.md#iphone-16-demo)）。

两端 SDK 默认要求 `wss://`；桌面调试服务使用明文 `ws://` 且默认仅监听本机。LAN 模式下 Bearer Token 不提供传输加密，只应在隔离调试网络使用，不要暴露到公网。SDK 模拟的是 BLE Central / GATT Client，不覆盖原生射频、配对/绑定、后台扫描或第三方闭源 App 接管。

## 开源与发布

- **许可证**：Apache-2.0（[LICENSE](LICENSE)），另有 [NOTICE](NOTICE)、[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
- **英文文档**：[README.md](README.md)；[CONTRIBUTING.md](CONTRIBUTING.md)、[SECURITY.md](SECURITY.md)、[CHANGELOG.md](CHANGELOG.md)。
- **CI / 发布**：[.github/workflows/ci.yml](.github/workflows/ci.yml)（Node/UI/Swift/Android 构建与汇总）、[release.yml](.github/workflows/release.yml)（`v*` tag 或手动选择已有标签触发 draft release 与产物）；本地检查 `npm run release:check`。
- **维护与社区**：[RELEASING.md](RELEASING.md)（发布/脱敏/registry 手册）、[CONTRIBUTING.md](CONTRIBUTING.md)、[SUPPORT.md](SUPPORT.md)、[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)、[SECURITY.md](SECURITY.md)；Issue/PR 模板与 CODEOWNERS 位于 [.github](.github)。
- **包**：`simulator` 可 `npm pack`（`ble2wifi-serve-profile` / `ble2wifi-capture` bins）；Electron `npm run package` 可打包；Podspec 与 Android Maven POM 已补全元数据；本地产物已实测。
- **发布状态**：源代码与 Git 标签可从本 GitHub 仓库获取。已在全新的 CocoaPods 项目中验证通过 Git 标签安装 `0.1.1`。维护者可在 **Actions → Release → Run workflow** 选择已有 `v*` 标签重跑：校验 tag/版本，重建并验证归档，创建或刷新 draft release。打包、发布到包仓库及签名流程见 [RELEASING.md](RELEASING.md)。

## 能力边界

- 一次运行可模拟多台通用设备（联调台“多设备模式”多选；server `devices` 数组；每台支持多条 GATT 连接，上限 16）；单设备/legacy 路径保持。多设备时 UI 手动通知禁用（后端按 link.deviceId 路由可用），设备状态按 deviceId 隔离。
- 只模拟接入 BLE2WiFi SDK/Hook 的 App 所调用的 GATT 行为；不模拟真实射频/HCI、SMP 配对/链路加密、系统配对弹窗、后台 BLE、HID/ANCS/系统服务、音频、真实 GATT prepare/execute 长写分段或真实 ATT MTU 交换。通用设备支持每 link MTU 分片（`offset/final`，≤8192 B 总值，SDK 自动分片；默认仍 512 B，Legacy 仍固定 512 B）；Android bond 广播为 Mock 近似（BONDING/BONDED + receiver 代理），API 35 标准 action 被拒时走私有 action。
- 可选扩展操作（pair/descriptor.*/indication.ack/mtu.request）由通用设备驱动实现并已计入 iOS/Android SDK 映射；默认关闭时保持旧行为。旧 SDK 或自定义 WS 客户端仍可忽略附加字段，编码细节见 [DeviceProfile v3](docs/device-profile-v3.zh-CN.md) 与 [验收记录](protocol/ACCEPTANCE.zh-CN.md)。
- Round 4 边界：Pack 是受信任本地代码（无沙箱），Electron 导入为会话级只读且不持久化；抓包只支持 `ble2wifi-capture/v1` WS 转录，不解析 btsnoop/HCI；SDK 自检是静态扫描（可能漏反射/动态调用）；真实目标 App/Android 真机验收仍 BLOCKED。
- Round 3 边界：真实 SMP/系统配对、真实 ATT MTU/分段、Windows/Linux 原生 e2e、图形化行为编辑器未做（仅行为模板插入）；未拆分 `BridgeBle.java`/`device.mjs`/`bridge.mjs` 大文件、无 TypeScript/JSDoc typecheck；lint 仅 JS/ESM。
