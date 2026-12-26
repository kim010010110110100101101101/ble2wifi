# 测试与验收（指令体项目 + 通用设备模拟）

> [English](ACCEPTANCE.md) | **简体中文**

+## M1 安装与发布验收：2026-12-25

[开发计划](../docs/development-plan.zh-CN.md#m1--安装与发布) 的 M1 修复了 Android 模拟器 CI job，新增统一的 CI 结果汇总，让 Release workflow 可按已有 `v*` 标签重跑，并验证了干净环境下的外部接入。命令见 [README.md](../README.zh-CN.md#运行测试)、[CI job 表](../README.zh-CN.md#ci-job) 与 [RELEASING.md](../RELEASING.md)。

| 验证 | 结果 | 命令 / 证据 |
| --- | --- | --- |
| Android 模拟器 smoke | API 35 arm64 AVD：Generic **41 checks**、GattStatus **9 checks**、旧 Echo **PASS**；`--diagnostics-dir` 写出 `summary.json`、逐场景 fixture/logcat、模拟器日志与 adb 状态 | `node scripts/android-smoke.mjs --avd <new-avd> --create-avd --skip-build --diagnostics-dir <dir>` |
| Node、UI、Swift | 模拟器 **207 / 207**、Electron **89 / 89**、Playwright + native Electron **50 / 50**、Swift **13 / 13** | `npm --prefix simulator test`；`npm --prefix electron test`；`npm --prefix electron run test:ui`；`npm --prefix simulator run test:ios` |
| Android 构建与审计 | Android JVM **28 / 28**；Hook API 审计 **308 / 308**，0 missing / 0 conflicts | `npm run android:test`；`npm run android:api-diff` |
| 静态与发布门禁 | `npm run check`：106 个 JS 文件 + ESLint 通过；`node scripts/release-check.mjs`：**36 passed / 0 failed**；`npm run test:pack`：34-file tarball，6 checks | M1 分支本地运行 |
| 干净 CLI 接入 | 269 个文件的干净源码副本 `npm --prefix simulator ci` 后：profile `--check` 通过，`example:custom-device` **14 checks**，`example:hooks-pack` **6 checks** | 临时干净源码目录 |
| 干净桌面接入 | 干净源码副本 `npm --prefix electron ci` 后打开 **BLE2WiFi · Workbench** 窗口，加载本地 `index.html`（校验标题与渲染后 body） | Playwright `_electron` 启动，Electron 45.4.1 runtime |
| CocoaPods Git-tag 安装 | 干净临时 Podfile：`:git => 'file://<repo>', :tag => 'v0.1.1'` → `Installing BLE2WiFi (0.1.1)`、`Pod installation complete!` | 临时 Podfile（CocoaPods 1.16.2） |
| 独立 Android 宿主 | 全新 Gradle 工程（namespace `com.example.independent`、AGP 8.9.2）从 `android/sdk/build/demo-maven` 解析 `dev.ble2wifi.hook:0.1.1` 与 `dev.ble2wifi:runtime:0.1.1`；`assembleDebug` 成功，`transformDebugClassesWithAsm` 执行，APK 含 `Ldev/ble2wifi/BridgeBle$*` 引用 | 临时独立 Gradle 工程 |
| 发布资产 | `SHA256SUMS`、npm tarball、Maven 目录结构 Android 归档与 Linux 桌面归档校验；干净 tarball 安装、两个 bin 与 JS API 通过 | `node scripts/release-assets-verify.mjs release-assets` |

**M1 边界**：要求同一提交上五个 job 全绿的 GitHub workflow 重跑、按标签手动触发 `workflow_dispatch` Release，以及由此生成的草稿 release 仍为 **BLOCKED**：本环境没有 GitHub push/workflow 凭据。workflow 变更通过 `scripts/release-check.mjs`（YAML 解析与结构断言）及上面的等价本地运行验证。未执行 `v0.1.2` 版本号提升/打标与任何发布。真机与外部目标 App 验收仍按下方记录为 BLOCKED。


## 后续修复验证：2026-12-23 Round 5（按开源 review 逐条修复）

本轮针对模块缺口完成：模拟器 3 个确认缺陷、iOS/Android 单请求超时隔离、Android 28 项 JVM/Robolectric 测试与 API 表面审计、Android 模拟器 smoke 自动化、许可证/PII/tag 发布门禁、iOS 两个 Demo 的 Simulator CI 构建、社区与发布文档。同日后续补齐英文为主的界面国际化（可切换并持久化简体中文）、英文主文档 + 中文副本以及英文代码注释，随后完成 simulator/Electron/scripts CLI 与 iOS Demo 的运行时国际化（默认英文、可切中文）。可复现命令见 [README.md](../README.zh-CN.md#运行测试) 与 [RELEASING.md](../RELEASING.md)。

| 验证 | 结果 | 命令 / 证据 |
| --- | --- | --- |
| 模拟器 / CLI / 协议 / Pack / 抓包 | **207 / 207 通过**（原 192 + locale 引导 + 14 项运行时 i18n 测试；旧断言在 `BLE2WIFI_LANG=zh-CN` 下运行） | `npm --prefix simulator test` |
| Electron 后端 | **89 / 89 通过**（原 79 + 9 项运行时 i18n/IPC 测试 + locale 引导项） | `npm --prefix electron test` |
| Playwright UI + native Electron | **50 / 50 通过**（原 41 + 5 项浏览器 i18n 测试 + 4 项原生语言切换/对话框/持久化测试） | `npm --prefix electron run test:ui` |
| UI i18n + 双语文档 | 首次启动默认英文；切到简体中文立即生效并在刷新/重启后保持；23 对英/中文档含切换器；568 条相对 Markdown 链接可解析；JS/Swift/ObjC/Java/Shell 源码无中文注释残留 | `npm --prefix electron run test:ui`；`node scripts/release-check.mjs` |
| Swift SDK 集成 | **13 / 13 通过**；Swift Demo 与 ObjC Demo 均 `xcodebuild ... -sdk iphonesimulator` 成功（ObjC 头已映射 `CBDescriptor`） | `npm --prefix simulator run test:ios`；xcodebuild 两 scheme |
| 静态检查 | **105 个 JS 文件** `node --check` + 两包 ESLint 通过（新增 root scripts 检查；含 i18n 模块与语言测试） | `npm run check` |
| 工具测试 / 示例 | tools **19 / 19**；custom-device 14 checks；hooks Pack 6 checks；默认英文下示例均通过 | `npm run test:tools`、`npm run example:*` |
| 运行时国际化 | CLI/后端默认英文；`--lang zh-CN` / `BLE2WIFI_LANG=zh-CN` 切中文；Electron 后端诊断与原生对话框通过 `setLanguage` IPC 跟随 UI 语言；目录含 simulator 622 条源短语 + 69 模板、Electron 110 条 + 18 模板、scripts 528 条；内置数据名/schema 说明英文；iOS Demo 英文默认，109 key en/zh-Hans 词典，支持系统语言与界面选择；所有测试标题英文 | `npm run test:tools`；`npm --prefix simulator test`；`npm --prefix electron test`；`npm --prefix electron run test:ui`；`node ios/demo/verify-localization.mjs`；`node scripts/release-check.mjs` |
| 打包安装烟测 | npm tarball **34 files**（含 3 份法律文件、i18n 目录，排除测试与 `test-locale.mjs`）；干净目录安装后两 bin + JS API **6 checks PASS** | `npm run test:pack` |
| Android JVM 测试 | **28 / 28 通过**（JUnit 4 + Robolectric 4.14.1 + OkHttp MockWebServer；`--rerun-tasks` 复核） | `npm run android:test` |
| Android API 审计 | **308 / 308 成员覆盖，0 missing / 0 conflicts**（9 个被 Hook 重映射类型 vs android-35） | `npm run android:api-diff` |
| Android 模拟器 smoke | 临时 API 35 arm64 AVD：Generic **41 checks**、GattStatus **9 checks**、Echo **PASS**；`--create-avd` 与 CI 用 `--serial --skip-build` 两路径均通过 | `npm run android:smoke -- --avd <新AVD> --create-avd`；日志 `/tmp/android-smoke-final.log`、`/tmp/android-smoke-serial2.log` |
| iOS Swift 测试 | **13 / 13 通过**（8s 超时仅失败当前请求；非传输断开不关会话） | `npm --prefix simulator run test:ios` |
| 发布就绪检查 | 无 tag：**35 passed / 0 failed**；带 `--tag v0.1.1`：**36 passed / 0 failed** | `npm run release:check` / `node scripts/release-check.mjs --tag v0.1.1` |
| CocoaPods git-tag 安装 | 干净临时工程使用 `:git => 'file://<repo>', :tag => 'v0.1.1'`，`pod install` 解析 `BLE2WiFi (0.1.1)` 成功（CocoaPods 1.16.2 / Ruby 3.4 需 UTF-8 locale） | 临时 Podfile 实测 |
| Android 产物法律文件 | AAR `assets/licenses/{LICENSE,NOTICE,THIRD_PARTY_NOTICES.md}`；Hook JAR `META-INF/{LICENSE,NOTICE,THIRD_PARTY_NOTICES.md}`（`unzip`/`jar tf` 实查） | 构建后检查见 CI |

**未因此改变的边界**：外部真实目标 App、Android 实体真机、iOS 真机通用可选能力、Windows 原生 e2e、CI 在真实 GitHub 运行、npm/Maven/CocoaPods 远端发布仍为 BLOCKED / NOT RUN；Android smoke 为模拟器证据，不能替代真机。抓包仍无自动录制器、行为仍无图形编辑器、Electron 仍无签名安装包。界面外壳、CLI/后端诊断、文档、测试标题与源码注释现为英文默认并带中文切换/翻译；内置设备/Profile/规则名与 schema 说明为英文专有数据名，不做机器翻译。验收证据中作为历史实测记录保留的原始中文 stdout 不伪译；示例源码注释与用户数据不会被改写。原本已是英文的后端消息在中文模式下仍为英文；iOS Demo 使用内嵌词典而非 `.lproj` 资源，因此 `ios/demo/Info.plist` 权限说明保持英文。

**历史与 tag 处理**：原先 15 个本地提交已重写，作者/committer 统一为 `BLE2WiFi contributors <contributors@ble2wifi.invalid>`，旧版未脱敏记录已从历史树替换，旧 refs/original 与对象已清理；过期的 `v0.1.0` tag 已在准备 `v0.1.1` 时删除。

## 最新验证：2026-12-23 Round 4（开源化收尾）

Round 4 增加了 CLI 和 Electron 的 hooks/Pack 加载、通用抓包导入与回放、SDK 兼容性自检、真机验收流程和发布自动化。[开发计划](../docs/development-plan.zh-CN.md) · [发布手册](../RELEASING.md)

| 测试 | 结果 | 命令 |
| --- | --- | --- |
| 模拟器（新增 Pack loader/CLI、capture import/replay） | **191 / 191 通过** | `npm --prefix simulator test` |
| Electron node（新增 Pack bridge/actions、capture UI 后端） | **79 / 79 通过** | `npm --prefix electron test` |
| Playwright UI（25 project + 11 devices + 2 multi + 3 native Electron） | **41 / 41 通过** | `npm --prefix electron run test:ui` |
| Swift SDK 集成（Echo 6 + P0 3 + P1 3 + 通用 1） | **13 / 13 通过** | `npm --prefix simulator run test:ios` |
| 静态检查：node --check 80 + 两包 ESLint | **0 error / 0 warning** | `npm run check`；`npm run check:tests` |
| 工具测试（SDK 自检 fixture） | **11 / 11 通过** | `npm run test:tools` |
| 发布就绪检查（元数据、LICENSE、英文 README 链接、pack dry-run 等） | **25 passed / 0 failed** | `npm run release:check` |
| 示例冒烟 | custom-device **14 checks**；hooks Pack **6 checks**；capture replay **8 步/8 result/1 event** | `npm run example:custom-device`；`npm run example:hooks-pack`；`npm run capture:replay -- ...` |
| Android 构建（POM 元数据） | `gradlew -p sdk publish`、`gradlew -p demo assembleDebug` 成功；本轮**未重跑** Android 模拟器 smoke（上轮 2026-12-22：41 + 9 + Echo PASS） | 见下 |
| iOS 真机 Demo 预验证 | **4 次 Demo 冒烟通过** | [iPhone 16 Demo](#iphone-16-demo) |
| 外部真实目标 App / Android 真机 | **BLOCKED / NOT RUN** | [iPhone 16 Demo](#iphone-16-demo) |

Node/Swift/UI 自动测试合计 **324 项通过**（191 + 79 + 41 + 13），0 失败；工具测试 11 项、发布检查 25 项另计。Android 本轮只验证 Gradle 构建/POM；上一轮 API 35 模拟器的 41 checks + GattStatus 9 checks + 旧 Echo 仍是 Android 运行时的最后实测证据。

### iPhone 16 Demo

2026-12-23，Swift 与 Objective-C Demo 在搭载 iOS 27.2.1 的实体 iPhone 16 上运行，通过局域网 WebSocket 和 Bearer Token 连接。结果由 Demo 控制台与模拟器活动日志核对。

| 用例 | 证据 |
| --- | --- |
| D-02 · VCI 指令体 | Swift 与 Objective-C 均在写入 69 字节后匹配到 78 字节的通知，写入和通知各分 4 片。 |
| D-03 · ELM327 | 2 个会话共 20 次收发，覆盖 VIN 读回、重连和故障码保留。 |
| D-04 · VCI ECU | 2 个会话共 14 次收发，覆盖重试、计数器回绕、读回和重连。 |

两个 Demo 均完成自动签名、真机安装及测试后清理。该轮缺少 Android 实体设备与外部宿主 App。通用 GATT 真机路径、权限恢复、前后台切换和长稳仍待验收。[v0.1.1 标签中的完整实测](https://github.com/kim010010110110100101101101/ble2wifi/blob/v0.1.1/docs/real-device-acceptance-results.zh-CN.md)

### Round 4 覆盖

| 验收点 | 证据 |
| --- | --- |
| 1. hooks/Pack 加载：CLI `--pack`、`--check`、多设备独立 hooks、symlink bin | `simulator/pack-loader.mjs` + `pack-loader.test.mjs`（5）、`serve-profile.test.mjs` 新增；`examples/hooks-pack` 6 checks；`serve-profile --pack` 真机无关冒烟 |
| 1. hooks/Pack 加载：Electron 设备库导入、只读、会话级、hooks 生效 | `electron/bridge.mjs` `loadExternalPackSource`/`importPackSource`、UI `导入 Pack`；device-bridge +3、actions +1、devices e2e +2（Pack 成功/失败）；`deviceLibrary` source=`pack` |
| 2. 抓包导入/回放：格式校验、captureToProfile、replay、CLI、示例、UI 导入草稿 | `simulator/capture.mjs`、`capture-cli.mjs`、`capture.test.mjs`（30）；`examples/custom-device/capture.json`（8 步）；UI `导入抓包` + devices e2e +2（成功/失败） |
| 3. SDK 缺口清单 + 兼容性自检 | `sdk-coverage.json`、`docs/sdk-coverage.md`、`scripts/sdk-selfcheck.mjs`（126 rules）、`sdk-selfcheck.test.mjs`（11）；Demo 试跑 210 supported / 21 localOnly / 0 unsupported / 0 unknown |
| 4. 真实目标 App/硬件验收 | [37 条验收用例](../docs/real-device-acceptance.zh-CN.md)、`scripts/real-device-preflight.mjs` 与 [iPhone 16 Demo 结果](#iphone-16-demo) |
| 5. 开源发布：Apache-2.0、CI、包元数据、英文 README、本地发布验证 | `LICENSE`/`NOTICE`/`THIRD_PARTY_NOTICES.md`、`README.en.md`、`CONTRIBUTING.md`/`SECURITY.md`/`CHANGELOG.md`、`.github/workflows/{ci,release}.yml`、包/Podspec/Gradle 元数据；`npm pack` 28 files 验证、Electron package、pod spec lint、Gradle POM、release-check 25 PASS |

### Round 4 边界与未验证

- **真实目标 App 验收 BLOCKED**：没有外部宿主 App；本轮 iPhone 16 仅验证仓库 Swift/ObjC Demo 的 Legacy VCI/ELM327/ECU 路径（4 次 smoke PASS），不覆盖通用可选能力（pair/descriptor/indicate/MTU/长写/故障注入/多设备）、手工 UI、权限/前后台/长稳；**Android 真机 BLOCKED**（adb 无设备）。
- **本次验收时的发布状态**：验收在本地完成。源代码与 Git 标签的当前状态见 [GitHub 仓库](https://github.com/kim010010110110100101101101/ble2wifi)，包仓库发布流程见 [RELEASING.md](../RELEASING.md)。
- 抓包只支持 `ble2wifi-capture/v1` WS 转录，不是 btsnoop/HCI 解析；Electron 外部 Pack 为会话级只读，不持久化，单文件导入不支持相对 import；SDK 自检为静态扫描（反射/动态调用可能漏报）。
- CI workflow 已通过 PyYAML/actionlint 本地校验，但未在 GitHub 上实际运行；Windows 未验证；Android 模拟器本轮未重跑（只重跑 Gradle 构建）。

---

## Round 3 + Path A 验证（2026-12-22）

按代码层审查的 P0→P1→P2 顺序完成：P0 原生标准 API 面/配对绑定/GATT 状态与故障注入；P1 分片 MTU 长写、声明式触发器/表达式/类型、linkState、descriptor 动态、scan 过滤、schema/lint；P2 多设备并发、设备包导入导出/行为模板、原生 Electron e2e。随后按 **Path A（JSON DeviceProfile）** 补齐自助接入：可导入示例 + 无依赖 WS 冒烟、`serve-profile` CLI（--check / 多设备 / LAN token）、设备库后端完整校验、5 分钟教程。

| 测试 | 结果 | 命令 |
| --- | --- | --- |
| 模拟器核心、DSL、分片、多设备、Schema、CLI、Legacy 兼容 | **151 / 151 通过** | `npm --prefix simulator test` |
| Electron 业务、设备库、多设备、validateDevice、原生 e2e | **75 / 75 通过** | `npm --prefix electron test` |
| Playwright UI（25 project + 7 devices + 2 multi-device + 3 native Electron） | **37 / 37 通过** | `npm --prefix electron run test:ui` |
| Swift SDK 集成（Echo 6 + P0 3 + P1 3 + 通用 1） | **13 / 13 通过** | `npm --prefix simulator run test:ios` |
| 静态检查：node --check 75 + 两包 ESLint | **0 error / 0 warning** | `npm run check`；`npm run check:tests` |
| Android API 35 模拟器：通用 SDK smoke / GATT 状态 smoke / 旧 Echo | **41 checks + 9 checks PASS / 旧 Echo PASS** | 见下（不计入上面的 276 项 Node/Swift/UI 计数） |

Node/Swift/UI 自动测试合计 **276 项通过，0 项失败**（151 simulator + 75 Electron + 37 UI + 13 Swift）。Android 在真实 Hook 改写后的 Debug Demo 上验证：通用 fixture 41 checks（含 2A19 一次性 0x02 读故障→重试、bond BONDING/BONDED 广播、API 面、MTU 517 的 514+186 分片、requestMtu(100) 后 97×7+21 分片）、GATT 状态 smoke 9 checks、旧 Echo PASS。

### Round 3 覆盖

| 验收点 | 证据 |
| --- | --- |
| P0 GATT 状态码/faults/写规则 fail/错误映射 | `simulator/gatt-error.mjs`、`simulator/p0-gatt-runtime.test.mjs`（6）、`device-server.test.mjs` 状态断言、Android GattStatusSmoke 9、Swift `GenericSdkP0Tests` |
| P0 原生 API 面、Android bond 广播、iOS 显式配对 | Android 33→41 checks 中的 API/bond/2A19 段；`BleVisitor` registerReceiver 代理回退；Swift P0 3 项 + Demo xcodebuild；iOS/Android 文档 |
| P1 分片长写/MTU | `p1-runtime.test.mjs` 16 项（含并发/顺序/原子性）、`device.test.mjs` 15 项、`device-server.test.mjs` 分片/0x07/0x0D、Swift P1 3 项（514+186、70×10、并发写串行、1025→0x0D）、Android 41 checks（含并发分片写 FIFO） |
| P1 DSL：触发器、if/now/random、i8/f32/f64、bits、嵌套路径、$relative、linkState、descriptor read/hooks、scan 过滤 | `p1-values.test.mjs`（9）、`p1-runtime.test.mjs`（16）、`device-server.test.mjs` scan 用例、`schema.test.mjs`（7） |
| P1 schema/lint | `simulator/device-profile-v3.schema.json`、`schema.test.mjs` 7；`npm run check`（75 JS、0 warning）、`architecture.test.mjs` 4 项 |
| P2 多设备并发 | `simulator/multi-device.test.mjs`（5）、`electron/device-bridge.test.mjs`（8，含 3 multi）、`electron/e2e/multi-device.spec.mjs`（2）、UI 状态按 deviceId 隔离 |
| P2 UI 设备包导入/导出、行为摘要/模板 | `electron/e2e/devices.spec.mjs` 7（含 Path A 后端语义校验）、UI 37/37 |
| P2 原生 Electron e2e | `electron/e2e/electron-native.spec.mjs` 3：真实窗口/preload IPC/源校验/文件对话框 |
| 旧行为回归 | 151 simulator、75 Electron、37 UI、13 Swift、旧 Echo Android smoke；旧单设备/legacy/默认 Profile 路径保持 |

### Path A 覆盖（JSON DeviceProfile 接入）

| 验收点 | 证据 |
| --- | --- |
| 可导入示例：FFE0/FFE1/FFE2/FFE3、stream、写规则、linkState、descriptor、广播扩展、MTU | `examples/custom-device/device-profile.json`（`compileProfile` + CLI --check）；`npm run example:custom-device` → **14 checks PASS** |
| Headless CLI：--check、单设备、多设备、LAN 自动 token | `simulator/serve-profile.test.mjs`（5）；`npm run serve -- --check ...` |
| 设备库“校验 JSON”走后端完整 compile | `electron/device-bridge.test.mjs` validateDevice 1 项；`electron/e2e/devices.spec.mjs` 第 7 项（语义错误不保存、修复后编译成功） |
| 新用户教程与文档修正 | [自定义设备教程](../examples/custom-device/README.zh-CN.md)，包括表达式、配对表述及 Android 锚点的修正 |

### Round 3 边界（仍未完成/未验证）

- 真实射频/HCI、SMP 链路加密、系统配对弹窗/真实 Android 系统 bond 广播、后台 BLE/HID/ANCS/音频仍不模拟；Android bond 广播通过 BONDING/BONDED 事件 + Hook registerReceiver 代理近似（API 35 标准 action 被 protected-broadcast 拒绝时走 app-private action 还原）。
- 真实 ATT MTU 交换与 GATT prepare/execute 分段未实现；当前为应用层 `offset/final` 分片（单值 ≤8192，SDK 自动分片），默认 Profile 行为保持。
- 多设备模式下手动通知 UI 禁用（后端按 link 路由可用）；设备库页运行锁对非首台仅后端拦截、未全部置灰；Windows/Linux 原生 e2e 未验证。
- 未拆 BridgeBle.java/device.mjs/bridge.mjs 大文件；无 TypeScript/JSDoc typecheck；ESLint 仅覆盖 JS/ESM；图形化行为编辑器未做，仅模板插入/导入导出/摘要。
- 真实目标手环/第三方闭源 App 实机验收、多 Android 版本/厂商 ROM、真机 iOS 仍待验证。

## 第二轮验证记录（2026-12-19）
### 第二轮（原记录）

在第一轮通用 GATT 底座基础上，第二轮补齐 **原生 SDK 可选能力映射、跨端通用设备端到端验证、运行时表达力与 MTU/长写**；当前结果：

| 测试 | 结果 | 命令 |
| --- | --- | --- |
| 模拟器核心、行为、真实 WS、Long write/MTU、Legacy 兼容 | **91 / 91 通过** | `npm --prefix simulator test` |
| Electron 业务、设备库、持久化、真实 WS 设备模式 | **71 / 71 通过** | `npm --prefix electron test` |
| Playwright 界面（旧 25 + 设备库/通用设备模式 3） | **28 / 28 通过** | `npm --prefix electron run test:ui` |
| Swift SDK 集成（旧 Echo/VCI/ECU 6 + 通用 fixture 1） | **7 / 7 通过** | `npm --prefix simulator run test:ios` |
| Android API 35 模拟器通用 SDK smoke | **21 checks PASS** | 见下（不计入上面的 197 项 Node/Swift 计数） |

Node/Swift 自动测试合计 **197 项通过，0 项失败**。另有 Android Debug Demo 在 API 35 模拟器实际运行：通用 fixture smoke 21 项检查 PASS，旧 Echo smoke 也 PASS。说明与边界：

- Swift `verify-ios.mjs` 现在启动第 4 个通用 fixture server，`GenericSdkTests` 用真实 BLE 风格 API 对 3 服务/5 特征设备完成：广播扩展、多服务 discover、descriptor 2901/2903 读写、pairing 自动重试、2 条 indicate 自动 ack、maxWriteLength=1024、700 B 长写与规则读回。旧 6 项 Echo/VCI/ECU 仍通过。
- Android `BridgeBle` / `BridgeSocket` 已映射 descriptor、auto ack、auto pair、ScanRecord 扩展、maxWriteLength/requestMtu/长写；`GenericSmokeActivity` 在真实 `emulator-5554`（API 35，arm64）通过 21 checks，旧 `IntegrationActivity` Echo 流程仍 PASS。验证通过 Debug Demo 的 Hook 字节码改写路径，不是纯 JVM 单测；未覆盖所有 Android 版本/厂商 ROM。
- iOS/Android SDK 都只改桥接层；旧客户端默认 Profile 行为不变。`appearance` 无标准扫描 API（iOS 未暴露；Android 为 Mock 扩展 `getAppearance()`），仍以 WS `scan.result` 为准。真实 SMP/系统配对弹窗/Android bond 广播、真实 ATT MTU 交换、真实 GATT prepare/execute 分段、GATT 错误码/故障注入仍不在范围。
- `test:ui` 通过 Playwright 加载生产页面、actions/bridge 与临时 WS 服务；Electron 原生 IPC/文件对话框/打包产物仍需桌面实机验收。
- 通用 fixture 是仓库内合成设备（3 服务，心率/控制点/descriptor/广播），不等同于真实目标手环/手表的实机验收；第三方闭源 App 接管与真实硬件仍未验证。

### 第二轮覆盖

| 验收点 | 证据 |
| --- | --- |
| DeviceProfile v3 校验/默认值/多服务多特征；CCCD 0x2902 保留；`maxWriteLength` 1–8192；`mtu` 23–517 | `simulator/device.test.mjs`（15 项） |
| 周期流/once/set、delayMs、退订/断链清理、规则顺序/状态/whenState/nextState、JSON/Hex/Text/any、延迟、原子失败、hooks；`add` 相对标量（mod/min/max）、stream set/value 原子失败、onRead effects、退订取消延迟通知、未 ack indication 释放队列、ack 必填 notificationId | `simulator/device-stream.test.mjs`（13 项）、`device.test.mjs` |
| 真实 WS 通用能力：多服务/动态读/流/规则、分片/手动通知、跨会话隔离、断连清理、pairing/descriptor/广播、写上限/ack、compiled pack；fixture 全能力契约（MTU/长写/descriptor/indicate/广播） | `simulator/device-server.test.mjs`（8 项，含 fixture WS） |
| 可选能力通过真实 iOS BLE 风格 API 端到端：broadcast、自动 pair、descriptor 读写、自动 indication ack、write limit 1024、700 B 长写、多服务 | `ios/sdk/Tests/GenericSdkTests.swift`（1 项）+ `verify-ios.mjs`，旧 6 项通过 |
| Android Hook 重写路径端到端：ScanRecord 扩展、descriptor/CCCD、auto pair/ack、requestMtu 517、700 B 写/通知/读回、旧 Echo | `android/demo/src/debug/java/dev/ble2wifi/demo/GenericSmokeActivity.java`（API 35 emulator 21 checks）、`IntegrationActivity` Echo PASS |
| 旧行为回归：Electron 57 旧业务/WS、UI 25 旧断言、Swift 6 旧项、Legacy server 测试、架构边界 3 | 71 Electron / 28 UI / 7 Swift / 91 simulator 全过 |
| 设备库持久化/UI（第一轮） | `electron/device-library.test.mjs` 9、`device-bridge.test.mjs` 5、`e2e/devices.spec.mjs` 3 |
| 可复现时序：可注入手动时钟；stream/规则/队列确定；WS 短周期/事件等待；fixture 心率 120ms | `device-stream.test.mjs`、`device-server.test.mjs`、Generic SDK tests |

默认值验证：未配置 options/descriptor/扩展广播时，`discover`、`scan.result`、通知事件、默认 512 写上限与旧测试预期一致。新 SDK 已映射可选操作；旧 SDK/自定义 WS 客户端忽略附加字段或继续使用原默认行为即可兼容。详见 [DeviceProfile v3](../docs/device-profile-v3.zh-CN.md) 与 [协议](README.zh-CN.md#可选扩展操作)。

## 历史记录（第一轮通用化与 Legacy 项目模式）

历史验证日期：2026-11-27。当时可执行测试 **94 项通过，0 项失败、0 项跳过**：模拟器 36 项、桌面业务与真实 WebSocket 43 项、浏览器界面 12 项、Swift SDK 3 项。

这些结果验证了协议引擎、配置工具和仓库内合成示例。用户指定项目的协议说明、实际 Req / Ans 和完整收发报文尚未提供，因此首要目标“完成指定项目的全部蓝牙交互”仍待实际项目验收。

2026-11-28 新增 ECU 配置后回归通过 99 项。模拟器 36 项、桌面业务和 WebSocket 46 项、浏览器界面 13 项、Swift SDK 4 项。新增覆盖 VCI 序号与 XOR、诊断重试与故障码隔离、ELM327 按 ECU 路由、界面保存和 Swift SDK 的分片 VIN 通知。Android SDK 已发布到仓库内测试 Maven 目录，Debug Demo 已在 Android API 35 模拟器通过 ELM327 电压查询。Android Demo 验证使用合并的 `FFF1` 收发特征，两个项目样例默认分开写入与通知特征。

Swift Debug Demo 在 iOS 26.3 模拟器完成 ELM327 **20 次收发**和 VCI ECU **14 次收发**。每个场景包含两条 GATT 连接，分别执行扫描、发现、订阅、通知比对、读回和断开。复诊确认转速采样和模拟故障码在重连后恢复。验收使用 [iOS 模拟器命令](../ios/demo/README.zh-CN.md#ios-模拟器-ecu-诊断)。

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

## 2026-12-19 通用化改造中暴露并修复的问题

- 通用 runtime 初版的通知分片读取了错误的 peripheral 字段（`chunkSize` 为 undefined），导致流通知为空；已改为读取规范化 Profile 的 `chunkSize/notificationIntervalMs`，并用首帧 golden 字节和分片队列测试固定。
- 共享 UUID 简写正则把 `${BASE_SUFFIX}` 当成字面量，hooks 收到的 `characteristic` 显示为完整 UUID；已修正并测试 `FFF0/FFF1` 显示形式。
- 流量日志未保存合法 `value`，导致手动通知在 snapshot traffic 中缺字段；已补并保留历史/旧模式行为。
- 设备手动通知 target 在界面曾以数组 JSON 传递，与 bridge 约定的对象不一致；已改为 `{serviceUuid, characteristicUuid}` 并由 UI/后端测试覆盖。
- 旧 UI 的模拟模式下拉断言只列 project/echo；按新增“通用设备模拟”同步为三项，其余旧断言未变。
- 独立审查发现的边界问题已回归：`indicationAck` 开启时退订待确认特征/停止待确认流未释放其他排队通知；退订未取消延迟通知定时器；`payload` ValueSpec 出现在特征/读/流/descriptor 值时曾静默返回空字节（现编译期拒绝且求值无伪 payload）；Legacy `notify` 的“未订阅”校验顺序回归；hooks 返回 effects 非原子；UI 非法 JSON 时“复制为自定义”回退旧记录覆盖草稿、设备草稿关窗无 `beforeunload` 提示、前后端校验/锁定竞态。均已修复并补测试或断言（详见 `device.test.mjs`、`device-stream.test.mjs`、`server.test.mjs`、`e2e/devices.spec.mjs` 与 bridge 锁定逻辑）。

## 历史测试暴露并修复的问题（Legacy）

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

Android Debug Demo 的构建与通用 fixture smoke（`GenericSmokeActivity`，需 JDK 17、API 24+ 模拟器/真机与 `adb`）命令见 [Android README](../android/README.zh-CN.md#generic-gatt)。2026-12-19 复验环境为 Android API 35 `arm64-v8a` 无窗口模拟器，fixture 为 `simulator/fixtures/generic-sdk-profile.mjs`。

## 未完成的验收与能力边界（2026-12-19）

| 项目 | 当前状态 | 完成条件 |
| --- | --- | --- |
| 用户指定的真实蓝牙项目 / 真实手环手表 | 待目标项目验收 | 本轮验证使用内置心率手环、UART Echo 和合成/自定义 Profile；需用目标 App（接入 BLE2WiFi SDK/Hook）与真实设备协议确定值格式、流周期、控制命令、异常与重连场景，再形成对应自定义 Profile/Pack 并实机联调。 |
| Electron 原生运行时 / IPC / 文件对话框 | 未验证 | Playwright 测试加载真实 renderer、共用生产 actions/bridge 与磁盘存储，通过 HTTP 测试适配器连接临时 WS 服务；不能据此证明 preload、原生 IPC、系统对话框及打包产物正确。需运行实际桌面应用完成设备库保存/启动/通知/状态流程。 |
| Android SDK / Hook / Demo 与真机 | 第二轮已更新并完成 API 35 模拟器通用 smoke；真机/多 ROM 待验收 | `BridgeBle`/`BridgeSocket` 已映射 descriptor/auto-ack/auto-pair/广播扩展/maxWriteLength/requestMtu；Debug Demo 通过 Hook 改写后 `GenericSmokeActivity` 21 checks PASS、旧 Echo PASS。未覆盖所有 Android 版本/厂商 ROM 或真实手机。 |
| 业务脚本、加密与设备主动业务 | 部分支持且第二轮增强 | 声明式支持 streams（周期/once、每 tick set、相对 add mod/min/max）、rules（写触发、文本/Hex/JSON/any、状态/流控制/断连、相对 set）、动态读值与受信任 Pack hooks（onRead effects；读写连接订阅 hooks）；仍不支持任意表达式/条件 DSL、时间/随机/内置加解密、用户上传 JS、图形化编排。Thinkcar/ECU 业务加密继续由 Legacy Pack 承载。 |
| 可选 GATT 能力的原生 SDK 映射 | 服务端与 iOS/Android SDK 均已实现并测试；部分标准边界保留 | iOS/Android SDK 已映射 `pair`（自动重试）、`descriptor.read/write`、`indication.ack`（自动）、广播 manufacturerData/serviceData/txPower、connect maxWriteLength、Android `mtu.request` 与长写上限。Android `appearance`/raw manufacturer 为 Mock 扩展，iOS 未暴露 appearance；旧 SDK 忽略新字段，默认配置兼容。 |
| 无线/系统 GATT 能力 | 真实底层能力仍在范围之外；应用层长写已支持 | 不模拟真实射频/HCI、SMP 配对/绑定/链路加密、系统配对弹窗/Android bond 广播、后台 BLE、HID/ANCS/系统服务、音频。通用设备显式 maxWriteLength 支持应用层单值 ≤8192 B 与可见 MTU 请求，但不做真实 ATT MTU 协商或 GATT prepare/execute 分段；Legacy 仍固定 512。协议错误保持字符串 `error`，不发送 GATT 状态码/故障注入。 |
| 一台运行模拟多台设备 | 不做 | 一次运行只模拟一台设备（`scan.result` 仅一台）；保留同一设备多条 GATT 连接（上限 16）与链路隔离。 |

通用设备（v3）与 Legacy 项目（v2）数据相互独立：旧 JSON/TXT 工装继续由旧模式与旧 UI 原样消费，不转换为 v3 Profile；新设备统一使用设备库与 `devices.json`。指定接头的完整流程及发布产物按上表验收。
