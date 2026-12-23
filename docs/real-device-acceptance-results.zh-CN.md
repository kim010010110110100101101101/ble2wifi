# 真实目标 App / 真机验收实测记录（2026-12-23）

> [English](real-device-acceptance-results.md) | **简体中文**

> **历史记录与语言**：本记录为 2026-12-23 真机实测，采集时 CLI/后端默认语言尚未切为英文；正文是对当时结果的中文记录，原始日志为采集时原文（iOS Demo 当时已输出英文日志），不代表新一轮实测。当前 CLI 默认英文；`--lang zh-CN` 或 `BLE2WIFI_LANG=zh-CN` 可输出中文。英文版已把脱敏占位符译为英文，脱敏内容不变。

> 配套手册：[real-device-acceptance.md](real-device-acceptance.zh-CN.md)（准入、步骤、37 条用例矩阵、证据模板与边界）
> 预检脚本：[scripts/real-device-preflight.mjs](../scripts/real-device-preflight.mjs)
> 记录时间：2026-12-23 10:02–10:38 CST（UTC+8）；主机：macOS 15.7.4 / arm64，当前工作区 HEAD `958676d`（另有其他并行任务的未提交改动）。
> **公开脱敏说明**：本文中的签名人姓名/邮箱、Apple Team ID、证书 ID、设备 UDID/CoreDevice ID、描述文件 UUID、设备名与局域网 IP 已替换为占位符（如 `<TEAM_ID>`、`<IPHONE16_UDID>`、`<MAC_LAN_IP>`）；原始实测日志未随仓库提交，Git 历史旧版本中的对应内容也已重写脱敏。验收结论不受影响。文中原有的 `HEAD`/提交短哈希属于历史重写前的记录，重写后哈希已变化。
>
> **本记录只写实际执行与观察到的内容。没有运行的用例标 BLOCKED / NOT RUN，不把 Demo、模拟器或上一轮结果写成真实目标 App 通过。**
>
> **Round 4 最终回归补充（lead，2026-12-23）**：本记录完成时引用的上一轮自动回归，已在 Round 4 改动合并后重跑：simulator 191、Electron 79、UI 41、Swift 13、tools 11、check 80 JS；Android 本轮仅重跑 Gradle 构建/POM（模拟器 smoke 未重跑）。真机相关结论不变：iPhone 16 Demo 4 次 smoke PASS；外部真实目标 App / Android 真机仍 BLOCKED。见 [protocol/ACCEPTANCE.md](../protocol/ACCEPTANCE.zh-CN.md)。

## 1. 结论摘要

### 1.1 一句话结论

**真实设备 Demo 预验证通过（非真实目标 App）**：在实体 **iPhone 16（iOS 27.2.1）** 上，仓库 Swift 与 Objective-C Demo 均完成真机签名、安装、启动，并通过 **LAN（`ws://<MAC_LAN_IP>:8765/ble` + Bearer Token）** 在本轮完成 4 次真机 Demo smoke，全部 PASS（Swift VCI、ObjC VCI、Swift ELM327 20 次收发/2 会话、Swift VCI ECU 14 次收发/2 会话）。

**不通过的层级（如实标注）**：

- **外部真实目标 App 验收：BLOCKED**。本机没有外部“真实目标 App”，只有本项目 Demo/Smoke；E-01～E-04、目标 App 的 §2 准入登记均未执行。Demo 真机 PASS 不能计作真实目标 App 通过。
- **Android 真机验收：BLOCKED**。`adb devices -l` 为空，无 Android 实体设备在线，本轮也没有 Android 模拟器在线；因此本轮未执行任何 Android 真机/模拟器用例。上一轮（2026-12-22）Android API 35 模拟器的 41/9/Echo 只作为**非真机历史证据**引用，不是本轮真机结果。
- **iOS 真实目标 App 真机验收：BLOCKED**（同第一项）；本轮真机仅验证仓库 Demo，且只覆盖 Legacy 项目路径（VCI / ELM327 / VCI ECU），未在真机上覆盖通用设备的 pair / descriptor / indicate / MTU / 长写 / 故障注入等可选能力用例。
- **真实 BLE 硬件 / SMP / 真实 ATT 等**：不在本 Mock 验收范围（见手册 §9）；本轮未做真实硬件对照。

### 1.2 已完成 / 未完成一览

| 项目 | 状态 | 证据 / 说明 |
| --- | --- | --- |
| 预检脚本与只读实测 | ✅ 完成 | 最终复跑生成于 2026-12-23T02:36:50.120Z（耗时 7758 ms）；更早一次 02:21:31.479Z（4437 ms）结果相同——默认状态 `blocked`（ok 17 / warn 1 / fail 1 / skip 0），唯一 fail 为无 Android 真机；详见 §3 |
| iOS 工具链、真机、签名、描述文件、模拟器可用性 | ✅ 已核实 | Xcode 26.3 / Swift 6.2.4 / CocoaPods 1.16.2；iPhone 16 与 iPhone 12 connected；6 个有效签名身份；69 个描述文件（32 未过期），1 个通配描述文件匹配 Demo Bundle 且含已连接真机 UDID；iOS 26.3 模拟器 11 台可用（0 启动） |
| iOS 真机编译可行性（无签名，arm64 iphoneos） | ✅ 通过 | Swift Demo 与 ObjC Demo 均 `BUILD SUCCEEDED`，产物 arm64，嵌入 `BLE2WiFi.framework`；见 §4.1 |
| iOS 真机签名构建（iPhone 16） | ✅ 通过（自动签名） | 使用 team `<TEAM_ID>`、身份 `Apple Development: <签名人> (CERT_ID_5)`、Xcode 托管通配描述文件；Swift / ObjC 两个 Demo 均构建成功；手动模式尝试的原始失败已记录；见 §4.1–§4.2 |
| iOS 真机安装与 Demo 运行 | ✅ 通过（4 个 smoke） | Swift VCI、ObjC VCI、Swift ELM327（20/2）、Swift VCI ECU（14/2）均在实体 iPhone 16 上 PASS；手机来源 IP `<PHONE_LAN_IP>` 出现在服务端活动日志；见 §4.3 |
| iOS 真机产物清理 | ✅ 已清理 | 只卸载了本轮安装的 `dev.ble2wifi.iosdemo` 与 `dev.ble2wifi.iosobjcdemo`（`App uninstalled`）；未删除任何用户 App；未修改手机/系统设置；见 §4.5 |
| Android 真机 / 模拟器本轮实测 | ⛔ BLOCKED / 未执行 | 无设备在线；本轮未跑 Android。SDK 35、JDK 17、既有 APK 产物可用（预检 ok）；见 §5 |
| 外部真实目标 App 验收（iOS/Android） | ⛔ BLOCKED | 环境无外部目标 App；预检 `target-app` 为 warn；见 §6 |
| 真机上的通用可选能力（pair/descriptor/indicate/MTU/长写/故障注入/多设备） | ⛔ 未在真机执行 | 本轮真机 Demo 仅用 Legacy VCI/ELM327/ECU 场景；这些能力此前仅在自动测试/模拟器验证，不能计作真机通过；见 §6 |
| 真机手工 UI 联调、权限拒绝后恢复、前后台切换、长稳 | ⛔ 未执行 | 本轮均为命令行自动 smoke；相关人工步骤见手册 §3.3、§5 C-04/C-09/E-03/E-04；见 §6 |
| 仓库自动回归（151 simulator / 75 electron / 37 UI / 13 Swift 等） | ↪ 引用上一轮，本轮未重跑 | 上一轮 2026-12-22 记录见 [protocol/ACCEPTANCE.md](../protocol/ACCEPTANCE.zh-CN.md)；仅作非真机回归背景；见 §2.4 |

### 1.3 允许使用的结论措辞（建议）

> 2026-12-23：在 iPhone 16（iOS 27.2.1，UDID `<IPHONE16_UDID>`）上完成 BLE2WiFi **真实设备 Demo 预验证**：Swift/ObjC Demo 真机 arm64 编译、自动签名（team <TEAM_ID>）、安装与 LAN（Bearer Token）连接成功；Swift VCI、ObjC VCI、Swift ELM327、Swift VCI ECU 四个 Demo smoke PASS。测试后已卸载测试 App。**该结果不是真实目标 App 验收，也不覆盖真实 BLE 射频/SMP/ATT。** Android 真机（无设备）、外部真实目标 App（无宿主构建）、iOS 真机上的通用可选能力与手工/权限/长稳用例仍为 BLOCKED 或 NOT RUN，真实目标 App 验收结论为 **BLOCKED**。

## 2. 环境实测事实

### 2.1 主机与工具链（2026-12-23 10:02–10:22 CST）

| 项 | 实测值 |
| --- | --- |
| 操作系统 | macOS 15.7.4（Darwin 24.6.0，arm64，Apple Silicon） |
| 工作目录 / HEAD | `<HOME>/Desktop/ble2wifi`；HEAD `958676d`（其他并行任务的未提交改动同时存在；本任务仅写 3 个交付文件） |
| Node / npm | v22.12.0（要求 ≥22.12.0）/ npm 11.4.2 |
| Git | 2.49.0 |
| Xcode / Swift / CocoaPods | Xcode 26.3（Build 17C529）/ Swift 6.2.4 / CocoaPods 1.16.2 |
| Java | 默认 `java` 22.0.1；另检测到 JDK 17：`<HOME>/Library/Java/JavaVirtualMachines/ms-17.0.15/Contents/Home`（Android 构建需用 JDK 17） |
| adb | 1.0.41（Version 37.0.0-14910828），`/opt/homebrew/bin/adb`（PATH） |
| Android SDK | `<HOME>/Library/Android/sdk`（默认路径，未设置 `ANDROID_HOME`）；platforms: `android-35`；build-tools: `35.0.0`；platform-tools 存在 |
| 端口 8765 | 预检时空闲；本次临时 LAN 服务运行期间由临时 Node 进程监听（仅测试窗口），测试后已停止并确认释放 |
| 局域网 | Mac Wi‑Fi IP `<MAC_LAN_IP>`（掩码 255.255.254.0，即 /23）；手机来源 IP `<PHONE_LAN_IP>`；系统防火墙读数 `Firewall is disabled. (State = 0)`（只读观察，未修改） |

### 2.2 iOS 真机与签名可用性

**设备（`xcrun devicectl list devices` / 预检 JSON）**

| 名称 | 型号 | OS | 连接/状态 | UDID（设备） | CoreDevice identifier | 本轮用途 |
| --- | --- | --- | --- | --- | --- | --- |
| `iPhone16` | iPhone 16（iPhone17,3） | iOS 27.2.1（24B156） | connected / wired；paired；Developer Mode enabled；booted | `<IPHONE16_UDID>` | `<IPHONE16_COREDEVICE_ID>` | **本轮真机 Demo 目标设备** |
| `<已脱敏设备名>` | iPhone 12（iPhone13,2） | iOS 18.3.2 | connected / wired；paired；Developer Mode enabled | `<IPHONE12_UDID>` | `<IPHONE12_COREDEVICE_ID>` | 未使用（仅预检可见） |
| `iPhone` | iPhone 15 | iOS 26.3.1 | unavailable | `<IPHONE15_UDID>` | `<IPHONE15_COREDEVICE_ID>` | 未使用 |
| `<已脱敏设备名>` | iPhone 14 | iOS 26.5 | unavailable | `<IPHONE14_UDID>` | `<IPHONE14_COREDEVICE_ID>` | 未使用 |

- 共 4 条 CoreDevice 记录：**2 台 connected（iPhone 16、iPhone 12）**、2 台 unavailable；任务描述中的“2 台 connected iPhone”与实测一致（名称/型号以本表为准）。
- 运行前查询 iPhone 16 锁屏状态：`passcodeRequired: false`、`unlockedSinceBoot: true`（`xcrun devicectl device info lockState`）。本轮未出现设备锁或“信任此电脑”弹窗阻断。
- 安装前以 `xcrun devicectl device info apps --filter "bundleIdentifier CONTAINS 'ble2wifi'"` 查询，无已安装的 ble2wifi App。

**签名身份（`security find-identity -v -p codesigning`）**：6 个有效身份：

1. Apple Development: <已脱敏邮箱> (CERT_ID_1)
2. Apple Development: <签名人> (CERT_ID_2)
3. Apple Development: <签名人> (CERT_ID_3)
4. Apple Development: <签名人> (CERT_ID_4)
5. Apple Development: <签名人> (CERT_ID_5)
6. Apple Development: <签名人> (CERT_ID_6)

**描述文件**：预检扫描到 69 个 `.mobileprovision`（Xcode UserData 与 MobileDevice 目录去重后；可读 69，未过期 32）。其中匹配 Demo Bundle ID `dev.ble2wifi.iosdemo` 且含已连接真机 UDID 的未过期描述文件 **1 个**：

- 名称 `iOS Team Provisioning Profile: *`（通配，`application-identifier = <TEAM_ID>.*`），Team `<TEAM_ID>`，到期 `2027-12-16T03:47:33Z`，UUID `<PROVISIONING_PROFILE_UUID>`；包含 iPhone 16 与 iPhone 12 两台已连接真机 UDID（还包含其他历史设备 UDID）。
- 实测签名使用的身份为第 5 个 `Apple Development: <签名人> (CERT_ID_5)`；其证书 Subject OU 为 `<TEAM_ID>`，与上述通配描述文件 team 一致。
- 未发现显式匹配 `dev.ble2wifi.iosdemo`/`dev.ble2wifi.iosobjcdemo` 的专用描述文件；两者均由该通配描述文件覆盖（自动签名实测成功）。

**模拟器**：`xcrun simctl list devices available` 显示 iOS 26.3 共 11 台可用（iPhone 17e、iPhone Air、BLE2WiFi WS Test、多台 iPad 等），预检时 0 台处于 Booted。仓库 `ios/demo/DerivedData` 下存在上一轮的 Swift/ObjC 模拟器构建产物（预检均可见）。本轮未启动模拟器、未重跑模拟器用例；模拟器结果不计入真机。

### 2.3 Android 可用性

- `adb devices -l` 仅有表头，**无任何设备/模拟器**（`adb devices -l` 为空）。预检因此报唯一 fail：`android-device`。
- Android SDK 35 / build-tools 35.0.0 / JDK 17 路径存在；既有产物：
  - `android/demo/build/outputs/apk/debug/ble2wifi-android-demo-debug.apk`：1.35 MB（1,413,357 B），mtime `2026-12-22T11:48:42.507Z`（上一轮构建，本轮未重建）；
  - `android/sdk/build/demo-maven` 存在；
  - 仓库 `simulator/fixtures/serve-generic-sdk.mjs`、`android/demo/p0-gatt-status-fixture.mjs` 存在。
- 结论：**Android 真机与模拟器本轮均未运行**；相关用例为 BLOCKED/NOT RUN，详见 §5。

### 2.4 上一轮非真机证据（引用，不是本轮执行）

以下来自 [protocol/ACCEPTANCE.md](../protocol/ACCEPTANCE.zh-CN.md) 的 2026-12-22 记录（本轮未重跑，仅作为仓库自动回归/模拟器背景，**均非真机、非真实目标 App**）：

- 模拟器核心/协议/DSL/多设备/Schema/CLI/Legacy：151/151 通过；Electron 业务/WS/多设备：75/75；Playwright UI：37/37；Swift SDK 集成（Echo 6 + P0 3 + P1 3 + 通用 1）：13/13；合计 276 项通过。
- Android API 35 模拟器（arm64）：`GenericSmokeActivity` **41 checks PASS**、`GattStatusSmokeActivity` **9 checks PASS**、旧 Echo（`IntegrationActivity`）**PASS**；验证的是 Debug Demo 经 Hook 字节码改写后的路径，**不是真机**。
- 本轮只重跑了预检；没有重跑上述套件。上轮记录的复现命令见手册 §10.2。

## 3. 预检实测摘要

### 3.1 最终预检命令与结果

执行时间：最终复跑于 2026-12-23T02:36:50.120Z（本机 CST 10:36:50），耗时 7758 ms；早先一次复测于 02:21:31.479Z（耗时 4437 ms）结果完全一致（同为 blocked、ok 17 / warn 1 / fail 1 / skip 0）。预检均在 iOS 真机测试完成、临时服务停止、测试 App 卸载之后运行；临时目录中的 `preflight-final.json` 等为最终复跑输出。

| 命令 | 退出码 | 结果摘要 |
| --- | --- | --- |
| `node scripts/real-device-preflight.mjs --json`（默认诊断模式，target=all、strict=no） | **0** | `status=blocked`；counts `ok 17 / warn 1 / fail 1 / skip 0`；checks 19；tools 10 全可用；artifacts 20 全存在；iOS 探测 4 台（2 connected）；描述文件 69（32 未过期，匹配 Demo 1 个）；模拟器 11 台；端口 8765 空闲 |
| `node scripts/real-device-preflight.mjs --target ios --strict --json` | **0** | `status=ready`；counts `ok 13 / warn 1 / fail 0 / skip 0`；唯一 warn 为 `target-app`（未声明外部真实目标 App）；无阻断项 |
| `node scripts/real-device-preflight.mjs --target all --strict --json` | **1** | 阻断项：`android-device`（无在线 Android 实体设备）；其余同默认模式 |
| `node scripts/real-device-preflight.mjs --target android --strict --json` | **1** | 阻断项：`android-device`；Android 工具链其余检查（adb/SDK/JDK/APK）为 ok |
| `node scripts/real-device-preflight.mjs`（人读） | 0 | 输出工具链、Android、iOS 真机/签名/描述文件、模拟器、端口、产物、结论与后续步骤；与 JSON 同源 |

**唯一 fail（阻断项）**

- `android-device`：未发现在线 Android 实体设备（`adb devices -l` 为空）；真机验收需要 `state=device` 的实体设备，模拟器结果只能作为非真机证据。

**唯一 warn（警告项）**

- `target-app`：未声明外部真实目标 App（需 `--target-app --bundle-id <宿主 Bundle ID>`）；当前按仓库 Demo/示例对象预检，不能作为真实目标 App 验收证据。该 warn 不阻断 `--strict`。

**工具链检查（全部 ok）**：node v22.12.0；npm 11.4.2；git 2.49.0；java 默认 22.0.1 且检测到 JDK 17 路径；adb 1.0.41（PATH）；xcodebuild Xcode 26.3 Build 17C529；xcrun 可用；swift 6.2.4；pod 1.16.2；security 可用。

**产物检查（20/20 存在）**：simulator/node_modules、electron/node_modules、通用 fixture 服务与 Profile、Swift SDK 集成脚本、示例 Profile、VCI/ELM327/ECU 示例项目、Android GATT fixture、Gradle 工程、iOS Podfile/workspace/Pods Manifest、Android Maven、Android Debug APK（1.35 MB）、iOS Swift/ObjC 模拟器 .app（上一轮产物）、Swift SDK .build、electron/out（可选）。详细列表与时间戳可由重跑 `--json` 得到；本轮未修改这些产物（iOS 真机构建在 `/tmp` 的独立 DerivedData 中）。

### 3.2 预检脚本健壮性/边界验证

| 场景 | 结果 |
| --- | --- |
| 缺少外部工具（`env -i PATH=/nonexistent HOME=$HOME node scripts/real-device-preflight.mjs --json`） | 退出码 0，无崩溃、无 stderr；counts `ok 8 / warn 4 / fail 7 / skip 0`；npm/xcodebuild/xcrun/swift/pod/security 等标为不可用，adb 仍能通过 Android SDK 默认路径回退找到；`port` 记录 lsof 不可用并仅用回环连通性判断；`ios-profiles` 以 warn 说明无法解码 |
| 端口被占用（临时 TCP 监听 127.0.0.1:18765 后运行 `--port 18765 --json`） | `port.inUse=true`、`port.ipv4=true`、lsof 捕获 1 条监听；`port` 检查为 fail；脚本不崩溃 |
| 非法参数（`--bogus`） | 退出码 2 + usage |
| `--target-app` 未配 `--bundle-id`（仍为 Demo 默认值） | 退出码 2 + 参数错误说明 |
| `--target-app --bundle-id com.example.target --target ios --strict` | 退出码 0；counts ok 14 / warn 0 / fail 0；`target-app` 为 ok 仅表示“已声明外部目标”（预检不验证安装/接入）；因存在 team 通配描述文件，`ios-profiles` 以通配匹配为 ok（实测提示 `iOS Team Provisioning Profile: *` 含已连接设备）；这不代表 `com.example.target` App 真实存在或已验收 |
| `--target ios --strict` | 退出码 0（见 §3.1） |

说明：预检只读；不安装/卸载 App、不修改设备/系统设置、不写仓库文件；临时 JSON 文件只在系统临时目录。以上验证均在本次会话中执行；预检的“ready”仅表示环境具备执行条件，不代表验收通过。

---

## 4. iOS 真机实测

### 4.1 真机构建矩阵（2026-12-23 10:12–10:18 CST）

所有构建均在 `ios/demo` 工作区执行，使用独立 `-derivedDataPath /tmp/ble2wifi-rda/dd-*`，**未改动 SDK/Demo 源码、未改动工程签名设置**（签名参数通过命令行覆盖）。两个 Demo 均使用现有 `ios/demo/Pods` 与 `BLE2WiFiDemo.xcworkspace`。

| # | Scheme / 配置 | Destination | 签名参数 | 结果 | 产物与关键日志 |
| --- | --- | --- | --- | --- | --- |
| 1 | BLE2WiFiDemo Debug | `generic/platform=iOS` | `CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO` | **BUILD SUCCEEDED**（exit 0） | `dd-unsigned-swift/.../Debug-iphoneos/BLE2WiFiDemo.app`，主程序 arm64（iphoneos），内含 `Frameworks/BLE2WiFi.framework`；日志 `ios-unsigned-swift.log` 第 1029 行 `** BUILD SUCCEEDED **`、`SWIFT_EXIT=0` |
| 2 | BLE2WiFiObjCDemo Debug | `generic/platform=iOS` | 同上（无签名） | **BUILD SUCCEEDED**（exit 0） | `dd-unsigned-objc/.../Debug-iphoneos/BLE2WiFiObjCDemo.app`，主程序 arm64，内含 `Frameworks/BLE2WiFi.framework`；日志 `ios-unsigned-objc.log` 第 1005 行 `** BUILD SUCCEEDED **`、`OBJC_EXIT=0` |
| 3 | BLE2WiFiDemo Debug | `platform=iOS,id=<IPHONE16_UDID>`（iPhone 16） | `DEVELOPMENT_TEAM=<TEAM_ID> CODE_SIGN_STYLE=Manual PROVISIONING_PROFILE_SPECIFIER=<PROVISIONING_PROFILE_UUID>` | **BUILD FAILED**（exit 65） | 原始错误：`Provisioning profile "iOS Team Provisioning Profile: *" is Xcode managed, but signing settings require a manually managed profile. (in target 'BLE2WiFiDemo' from project 'BLE2WiFiDemo')`；日志 `ios-signed-swift.log` 第 1034–1035、1041 行 |
| 4 | BLE2WiFiDemo Debug | 同上 | `DEVELOPMENT_TEAM=<TEAM_ID> CODE_SIGN_STYLE=Automatic -allowProvisioningUpdates` | **BUILD SUCCEEDED**（exit 0） | `dd-signed-swift/.../Debug-iphoneos/BLE2WiFiDemo.app`，已签名；日志 `ios-signed-swift-auto.log` 第 142–143 / 151–152 / 160–161 行：`Signing Identity: "Apple Development: <签名人> (CERT_ID_5)"`、`Provisioning Profile: "iOS Team Provisioning Profile: *"`；第 172 行 `** BUILD SUCCEEDED **`、第 174 行 `SIGNED_SWIFT_AUTO_EXIT=0` |
| 5 | BLE2WiFiObjCDemo Debug | 同上 | 同上 | **BUILD SUCCEEDED**（exit 0） | `dd-signed-objc/.../Debug-iphoneos/BLE2WiFiObjCDemo.app`，已签名；日志 `ios-signed-objc.log` 第 1023–1024 行同一 Signing Identity / Provisioning Profile；第 1043 行 `** BUILD SUCCEEDED **`、第 1045 行 `SIGNED_OBJC_EXIT=0` |

**编译警告（非阻断，均未导致失败）**：两个 Demo 均出现：`warning: All interface orientations must be supported unless the app requires full screen.`、`warning: A launch storyboard or xib must be provided unless the app requires full screen.`、`appintentsmetadataprocessor ... Metadata extraction skipped. No AppIntents.framework dependency found.`；未出现 ObjC 与 Swift 混编、Pod 模块、arm64 或签名相关编译错误。真机 arm64 编译可行性经 #1/#2 证明；签名路径经 #4/#5 证明；#3 的失败与 #4 的解决方式已如实留档（对应手册 §3.4 排查表）。

**签名产物核对（#4/#5）**

- Swift：`codesign -dvvv` → `Identifier=dev.ble2wifi.iosdemo`、`TeamIdentifier=<TEAM_ID>`、`Authority=Apple Development: <签名人> (CERT_ID_5)` / Apple WWDR / Apple Root CA；嵌入描述文件 `Name=iOS Team Provisioning Profile: *`、Team `<TEAM_ID>`、到期 `2027-12-16T03:47:33Z`、`application-identifier=<TEAM_ID>.*`，包含 iPhone 16 UDID；可执行文件为 Mach-O arm64。
- ObjC：`codesign -dvvv` → `Identifier=dev.ble2wifi.iosobjcdemo`、`TeamIdentifier=<TEAM_ID>`、同一签名身份；可执行文件 `Mach-O 64-bit executable arm64`；同样嵌入 `BLE2WiFi.framework` 与同一通配描述文件。
- 包内 Info.plist（Swift Debug 产物）：`CFBundleIdentifier=dev.ble2wifi.iosdemo`，`NSLocalNetworkUsageDescription=Connect to the BLE WebSocket simulator on your development network.`；包内另有 `mobile-diagnostics.json`（供内置 ELM327/VCI ECU 场景读取）。
- 手动签名失败是预期外的模式不匹配（Xcode 托管 Profile 不能用于 Manual），不是证书/Profile 无效；改用自动签名后一次成功，未手工生成或篡改描述文件。

### 4.2 安装与运行前状态

- 设备：iPhone 16，iOS 27.2.1（24B156），UDID `<IPHONE16_UDID>`，CoreDevice ID `<IPHONE16_COREDEVICE_ID>`，USB 有线连接（devicectl 报告 `transportType: wired`），paired，Developer Mode enabled，`lockState: passcodeRequired=false, unlockedSinceBoot=true`。
- 安装日志：
  - Swift：`App installed: bundleID: dev.ble2wifi.iosdemo; installationURL: file:///private/var/containers/Bundle/Application/B0B4D9C3-C392-42D0-B60E-EE57FB52210C/BLE2WiFiDemo.app/`（`ios-install.log`，exit 0）
  - ObjC：`App installed: bundleID: dev.ble2wifi.iosobjcdemo; installationURL: file:///private/var/containers/Bundle/Application/E9EBA18D-24AF-42A5-8532-6D53C78BD567/BLE2WiFiObjCDemo.app/`（`ios-install-objc.log`，exit 0）
- 异常说明：`xcrun devicectl device info apps --json-output ...` 在安装后仍返回 0 条 apps（安装前/后均如此），因此未把它作为安装证据；安装证据采用 `App installed` 日志、随后成功的进程启动（App 日志内 pid/进程号）与手机来源 IP 的服务端活动记录。安装前以同一命令按 `ble2wifi` 过滤为空，确认设备原先没有本项目 Demo。
- 未修改手机系统设置、未关闭防火墙、未卸载任何用户 App；本轮只安装并运行了两个项目 Demo。

### 4.3 真机 Demo smoke 结果（4 次，全部 PASS）

**测试拓扑**：Mac（`<MAC_LAN_IP>`）上以临时 Node 脚本启动 `startSimulator({host:'0.0.0.0', port:8765, bearerToken:<随机24字符>, project: <对应 Legacy 项目>})`，并记录 `onActivity` 到临时日志；iPhone 16 与 Mac 同一 Wi‑Fi（/23 网段，手机来源 IP `<PHONE_LAN_IP>`），通过 `ws://<MAC_LAN_IP>:8765/ble` + Bearer Token 连接。每次运行前服务端进程按项目重新启动并生成新随机 Token；Token 仅保存在 `/tmp` 的临时文件并在收尾删除，不写入本记录。启动使用 `xcrun devicectl device process launch --console --terminate-existing --device <IPHONE16_COREDEVICE_ID> <bundle> <参数>`，URL/Token/Payload/Expected 通过 `DEVICECTL_CHILD_BLE2WIFI_DEMO_*` 环境变量注入。

| # | 时间（CST，日志时间） | Scheme / Bundle | 参数 | 服务端项目 | 结果（日志原文） | 进程结束方式 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 10:17:20–10:17:23 | Swift Demo / `dev.ble2wifi.iosdemo` | `--vci-smoke` + URL/TOKEN/PAYLOAD/EXPECTED（vci-smoke.txt 第 1/2 行） | `electron/project-vci-example.json` | `BLE2WiFiDemo: PASS: VCI notification matched` | 外层 `timeout 40` 在 PASS 后到期，日志显示 `App terminated due to signal 15`；wrapper exit **124**（不是 App 失败） |
| 2 | 10:19:24–10:19:27 | ObjC Demo / `dev.ble2wifi.iosobjcdemo` | `--vci-smoke` + 同 payload/expected | 同上 | `BLE2WiFiObjCDemo: PASS: VCI notification matched` | 检测到 PASS 后以 `devicectl device process terminate --pid 4884` 发送 SIGTERM；日志 `App terminated due to signal 15`；console exit **1**（信号终止，不是失败） |
| 3 | 10:20:04–10:20:05 | Swift Demo / `dev.ble2wifi.iosdemo` | `--elm327-smoke` + URL/TOKEN | `electron/project-elm327-example.json` | `BLE2WiFiDemo: PASS: ELM327 diagnostics (20 exchanges, 2 sessions)` | terminate PID 4886（signal 15）；console exit 1 |
| 4 | 10:20:23–10:20:24 | Swift Demo / `dev.ble2wifi.iosdemo` | `--vci-ecu-smoke` + URL/TOKEN | `electron/project-ecu-vci-example.json` | `BLE2WiFiDemo: PASS: VCI ECU diagnostics (14 exchanges, 2 sessions)` | terminate PID 4887（signal 15）；console exit 1 |

> 退出码说明：四种运行的 wrapper/console 退出码（124 或 1）都源自**测试侧主动以 SIGTERM 结束进程**（Demo 在 PASS 后不会自行退出）；每次判定 PASS 的依据是日志中的 `PASS:` 行与服务端活动记录。全部原始日志均保留（见 §7），未截断/未伪造。

**运行 1 — Swift Demo VCI smoke（10:17:20–10:17:23）关键日志**

```text
2026-12-23 10:17:20.284 BLE2WiFiDemo[4879:1767438] BLE2WiFiDemo: Waiting for central
2026-12-23 10:17:20.287 BLE2WiFiDemo[4879:1767438] [BLE2WiFi][WS 715C2EBC] opening ws://<MAC_LAN_IP>:8765/ble auth=present pid=4879 bundle=dev.ble2wifi.iosdemo
2026-12-23 10:17:22.989 BLE2WiFiDemo[4879:1767506] [BLE2WiFi][WS 715C2EBC] transport local=<PHONE_LAN_IP>:54684 remote=<MAC_LAN_IP>:8765 protocol=http/1.1 proxy=0 cellular=0 reused=0 HTTP=101
2026-12-23 10:17:22.989 BLE2WiFiDemo[4879:1767438] [BLE2WiFi][WS 715C2EBC] ready ws://<MAC_LAN_IP>:8765/ble HTTP=101
2026-12-23 10:17:23.010 BLE2WiFiDemo[4879:1767438] BLE2WiFiDemo: Found  BLE2WiFi VCI [-42 dBm]
2026-12-23 10:17:23.011 BLE2WiFiDemo[4879:1767438] BLE2WiFiDemo: MAC  02:00:00:00:00:01
2026-12-23 10:17:23.036 BLE2WiFiDemo[4879:1767438] BLE2WiFiDemo: Connected
2026-12-23 10:17:23.048 BLE2WiFiDemo[4879:1767438] BLE2WiFiDemo: Service  FFF0
2026-12-23 10:17:23.051 BLE2WiFiDemo[4879:1767438] BLE2WiFiDemo: Characteristics  FFF2 write / FFF1 notify
2026-12-23 10:17:23.063 BLE2WiFiDemo[4879:1767438] BLE2WiFiDemo: Subscribed
2026-12-23 10:17:23.064 BLE2WiFiDemo[4879:1767438] BLE2WiFiDemo: VCI round trip
2026-12-23 10:17:23.066 BLE2WiFiDemo[4879:1767438] BLE2WiFiDemo: Write  FFF2 · 69 B / 4 fragments
2026-12-23 10:17:23.131 BLE2WiFiDemo[4879:1767438] BLE2WiFiDemo: Notification matched  FFF1 · 78 B
2026-12-23 10:17:23.148 BLE2WiFiDemo[4879:1767438] BLE2WiFiDemo: Disconnected
2026-12-23 10:17:23.150 BLE2WiFiDemo[4879:1767438] BLE2WiFiDemo: PASS: VCI notification matched
```

服务端活动（来自手机 IP `<PHONE_LAN_IP>:54684`）：`tcp.open → scan.start → scan.result → scan.stop → connect → discover → subscribe → 4×write → protocol.request → mock.hit → protocol.response → 4×notification → disconnect → socket.close`；服务端记录写请求 4 次（对应 69 B 分 4 片）、通知 4 次（对应 78 B 分 4 片）。（注：同一活动日志中 02:17:09 的 `<MAC_LAN_IP>:62703` 是运行前 Mac 本机的 LAN 探针，不是手机流量。）

**运行 2 — ObjC Demo VCI smoke（10:19:26–27）关键日志**

```text
2026-12-23 10:19:27.344 BLE2WiFiObjCDemo[4884:1768760] BLE2WiFiObjCDemo: PASS: VCI notification matched
```

- 服务端活动：手机来源 `<PHONE_LAN_IP>:54688`；`tcp.open → scan.start/result → scan.stop → connect → discover → subscribe → 4×write → protocol.request → mock.hit → protocol.response → 4×notification → disconnect → socket.close`；结束时进程 PID 4884 被 terminate（signal 15）。
- 证明 Objective-C 兼容头 + Pod 桥接在真实 iPhone 上完成与 Swift 相同的 VCI 往返（69 B/4 片写、78 B/4 片通知、PASS）。

**运行 3 — Swift Demo ELM327 smoke（10:20:04–05）关键日志**

```text
2026-12-23 10:20:05.762 BLE2WiFiDemo[4886:1769328] BLE2WiFiDemo: PASS: ELM327 diagnostics (20 exchanges, 2 sessions)
```

Demo trace 显示（节选）：`Found BLE2WiFi ELM327 [-42 dBm]`、`MAC 02:00:00:00:00:02`、会话 1/2：ATZ/ATE0/ATH1/ATRV/0100/010C/ATSH7E0/010C/0902 VIN across fragments/03/04/ATSH7E1/03/0155 + `Read matched FFF1 · 10 B` + `Disconnected`；会话 2/2：重连后 ATE0/ATH1/ATSH7E0/010C/03 + `Read matched FFF1 · 1 B` + `Disconnected`。共 20 次写、2 次读；服务端记录 20 次写请求、2 次读请求、32 次通知（含 VIN 86 B 分片通知）、2 次会话；手机来源 `<PHONE_LAN_IP>:54690`。进程 PID 4886 由 terminate 以 signal 15 结束。

**运行 4 — Swift Demo VCI ECU smoke（10:20:23–24）关键日志**

```text
2026-12-23 10:20:24.980 BLE2WiFiDemo[4887:1769556] BLE2WiFiDemo: PASS: VCI ECU diagnostics (14 exchanges, 2 sessions)
```

Demo trace 显示（节选）：`Found BLE2WiFi VCI ECU [-42 dBm]`、`MAC 02:00:00:00:00:01`、2 个 GATT 会话；包含 `0100 · Supported PIDs`、`010C · Initial RPM`、`03 · Stored DTCs`、重连后 `010C · RPM restarts from first sample`、`03 · Stored DTCs restored`、`010D · Response carries wrapped VCI sequence`、`Read matched FFF1 · 13 B`、`Disconnected`。服务端记录 14 次写请求、2 次读请求、15 次通知、1 次 `scenario.retry`、2 个订阅/发现/连接会话；手机来源 `<PHONE_LAN_IP>:54691`。进程 PID 4887 由 terminate 以 signal 15 结束。

**服务端活动汇总（临时 helper 日志）**

| 运行 | 活动事件数 | 手机来源 tcp.open | 写请求 / 读请求 / 通知数 | 其他观察 |
| --- | --- | --- | --- | --- |
| 1 Swift VCI | 68（含 Mac 探针与两次 VCI 运行；其中 Swift 运行一段） | <PHONE_LAN_IP>:54684 | Swift 段：4 写 / 0 读 / 4 通知（另含本机探针 1 次 scan） | protocol.request、mock.hit、protocol.response 各 1；disconnect 后 socket.close |
| 2 ObjC VCI | 同上（追加） | <PHONE_LAN_IP>:54688 | 4 写 / 0 读 / 4 通知 | 同上；独立会话 |
| 3 ELM327 | 165 | <PHONE_LAN_IP>:54690 | 20 写 / 2 读 / 32 通知 | 2 次 scan/connect/discover/subscribe/disconnect；2 次 protocol.request 会话 |
| 4 VCI ECU | 118 | <PHONE_LAN_IP>:54691 | 14 写 / 2 读 / 15 通知 | 1 次 `scenario.retry`；2 次会话；protocol.request 14 / mock.hit 13 / protocol.response 14 |

### 4.4 真机结果对应的用例覆盖（只按实际执行计）

| 手册用例 | 本轮真机证据 | 结果 |
| --- | --- | --- |
| D-02 VCI 指令体回归（Swift + ObjC） | 运行 1、运行 2（VCI 项目、69 B/4 片写、78 B/4 片通知、PASS）；两者均真机 | **真机 Demo 预验证 PASS（非真实目标 App）** |
| D-03 ELM327 回归 | 运行 3（20 exchanges / 2 sessions，VIN 分片/读回/重连/DTC 保留，PASS） | **真机 Demo 预验证 PASS（非真实目标 App）** |
| D-04 VCI ECU 回归 | 运行 4（14 exchanges / 2 sessions，重试/回绕/读回/重连，PASS） | **真机 Demo 预验证 PASS（非真实目标 App）** |
| D-01 旧 Echo 回归（真机） | 本轮真机仅运行 VCI/ELM327/ECU 项目，未用 Echo 服务重跑 D-01；Android 无设备 | **NOT RUN（真机）**；历史非真机证据见 §5 |
| D-05 默认/旧客户端兼容 | VCI/ELM327/ECU 属 Legacy 路径且成功，体现了 Legacy 行为保持；未在真机上逐项验证默认 512 B/字段形状/旧 SDK 兼容 | **部分路径已走过，但未完成用例 → NOT RUN（不计 PASS）** |
| D-06 Thinkcar 自动接入 | 无 thinkcar_ediag 宿主构建/无真实宿主 App | **N/A / BLOCKED** |
| A/B/C 组 | Demo 在真机上实际走过 Legacy 的 scan → connect → discover → subscribe → write（分片）→ notification → read（ELM327/ECU）→ disconnect/reconnect 路径，可作为链路层旁证；但**未在真机上执行**通用设备的 pair/descriptor/indicate/MTU/长写（MTU 分片）/故障注入/多设备/多连接/权限拒绝/前后台/多设备 UI 等用例，且未在真实目标 App 上执行 | **NOT RUN / BLOCKED（不计为 §5 PASS）** |
| E-01～E-04 目标 App 专项 | 无外部真实目标 App | **BLOCKED** |

> 换言之：本轮真实设备证据只覆盖“仓库 Swift/ObjC Demo × iPhone 16 × Legacy 项目的 4 个 smoke”；矩阵 37 条中，仅 D-02/D-03/D-04 在真机 Demo 层通过，其余 34 条未完成（其中 D-01/D-05 真机 NOT RUN，D-06 及 E 组 BLOCKED，A/B/C 组未在真机/目标 App 执行）。

### 4.5 权限、网络与清理观察

- 本地网络权限：iPhone 16 首次安装并由 devicectl 启动 Demo 后，App 直接经 LAN 建立 WebSocket（HTTP 101，手机 IP <PHONE_LAN_IP> → Mac IP <MAC_LAN_IP>:8765）；本轮**未观察到**权限弹窗阻断，也未见需要人工点“允许”的等待（Swift 首次日志显示 `waitsForConnectivity=1`，约 2.7 s 内完成连接）。这仅是本次设备/系统版本（iOS 27.2.1）的观察，不能推断 iOS 14+ 不需要 `NSLocalNetworkUsageDescription` 或不需要人工处理权限；目标 App/其他设备仍必须按手册 §3.1 声明并由持有人处理弹窗/拒绝后的恢复。
- 未验证拒绝本地网络权限、切 Wi‑Fi/飞行模式、防火墙拦截、Token 错误(401)、路径错误(404) 等在真机上的失败/恢复（C-09/E-03 仍 NOT RUN）。
- 收尾时已停止所有临时 LAN 服务并确认 8765 空闲；删除含 Token 的临时文件（`/tmp/ble2wifi-rda/*token*.txt` 等）；测试用临时脚本与构建产物只在 `/tmp/ble2wifi-rda`，未提交仓库。
- 测试 App 卸载（仅本轮安装的两个）：
  - `xcrun devicectl device uninstall app --device <IPHONE16_COREDEVICE_ID> dev.ble2wifi.iosdemo` → `App uninstalled.`（exit 0）
  - `xcrun devicectl device uninstall app --device <IPHONE16_COREDEVICE_ID> dev.ble2wifi.iosobjcdemo` → `App uninstalled.`（exit 0）
- 未修改手机系统设置、开发者模式、防火墙或 Wi‑Fi 配置；未删除任何用户 App；未使用 iPhone 12；未安装任何 Android App。

---

## 5. Android 实测状态（本轮未执行，如实记录）

- 预检：`adb devices -l` 无设备；`android-device` = fail；`adb、Android SDK（android-35 / build-tools 35.0.0）、JDK 17 路径、APK 产物`均可用（ok）；`--target android --strict` 退出码 1，阻断项仅为 `android-device`。
- 本轮**没有**运行 Android 真机、Android 模拟器或 Android Gradle 构建；没有 Android 日志/截图/验收结果。既有 `ble2wifi-android-demo-debug.apk`（1.35 MB，2026-12-22 19:48 CST）是上一轮产物，仅经预检确认存在，未重新安装/验证。
- 上一轮（2026-12-22，见 [protocol/ACCEPTANCE.md](../protocol/ACCEPTANCE.zh-CN.md)）Android API 35 模拟器结果，仅作**非真机历史证据**引用：
  - 通用 SDK smoke：`PASS: Android generic SDK smoke (41 checks)`（含 2A19 一次性 0x02 读故障→重试、bond 广播近似、auto indication.ack、descriptor 2901/2903、requestMtu(517) 700 B 514+186 分片、requestMtu(100) 后 97×7+21、并发分片 FIFO 等）；
  - GATT 状态 smoke：`PASS: Android GATT status smoke (9 checks)`；
  - 旧 Echo：`PASS: BLE echo matched`；
  - 上述运行在 API 35 arm64 模拟器（`emulator-5554`，非真机）上完成，且不是本轮重新执行。
- Android 真机验收解除条件：连接实体 Android 设备（开启开发者选项/USB 调试并在手机上允许调试授权），直到 `adb devices -l` 显示 `<serial> device`；随后按手册 §4.4 运行 smoke，并按 §5/§8 在目标 App 上执行矩阵与记录。

---

## 6. 未完成项、阻塞原因与后续人工步骤

### 6.1 阻塞/未执行清单

| 项目（对应手册用例） | 状态 | 阻塞原因 / 已尝试 | 解除条件 / 后续步骤 |
| --- | --- | --- | --- |
| Android 真机全部用例（A/B/C/D 适用项） | **BLOCKED** | `adb devices -l` 为空；无 Android 实体设备；未尝试刷机/改设置 | 连接 Android 真机并授权 USB 调试；`adb devices -l` 出现 `device`；重跑 `node scripts/real-device-preflight.mjs --target android --strict` 至退出 0；按手册 §4.4/§5 执行并记录 |
| Android 真实目标 App 验收（E-01～E-04） | **BLOCKED** | 无 Android 目标 App 构建/接入；也无设备 | 获取宿主 Debug 构建（Hook 接入、`ble2wifi.packages` 覆盖调用包）、填写 §2 登记；安装到真机后执行 E 组 |
| 外部真实目标 App 准入登记（手册 §2） | **BLOCKED** | 环境中只有本仓库 Demo/Smoke；预检 `target-app` 为 warn，提示未声明真实目标 App | 获取真实宿主 App（iOS/Android Debug 构建）、目标 Profile/Pack、签名与设备信息；用 `--target-app --bundle-id <宿主 Bundle ID>` 复跑预检并归档 |
| iOS 真实目标 App 真机验收（E-01～E-04） | **BLOCKED** | 无 iOS 目标 App；本轮仅 Demo 真机验证 | 将宿主 App 按手册 §3.1 接入（Pod + 条件编译/兼容头、本地网络权限、签名团队），真机安装并解锁/处理权限；执行 E 组及适用 A/B/C；不得用本轮 Demo PASS 代替 |
| iOS 真机通用可选能力/故障注入/多设备（B-06～B-12、C-01～C-10 中通用部分） | **NOT RUN（真机）** | 本轮真机只运行 Legacy VCI/ELM327/ECU Demo；Demo 自动模式未覆盖通用 Profile/故障注入/多设备/权限失败；自动测试与模拟器结果不算真机 | 在目标 App 或设备端测试入口上按 §5 执行；为真机准备 F-GEN/F-STATUS/自定义 faults/多设备等场景（LAN 模式下需 token 的启动方式见 §3.2）；逐项留证 |
| 真机手工 UI 联调、权限拒绝后恢复、前后台、弱网/切换网络、长稳（C-04/C-09/E-03/E-04） | **NOT RUN** | 本轮为命令行自动 smoke，未做手工 UI 与权限/网络操作；需设备持有人在场 | 设备持有人在 iPhone 16 上手动执行：拒绝/允许本地网络权限、切后台/前台、切网；按 §5 采集截图/录屏与日志；安排长稳轮次 |
| 旧 Echo 真机回归（D-01） | **NOT RUN（真机）** | 本轮真机未用 Echo 服务重跑；Android 无设备；仅引用上轮模拟器 Echo PASS | iOS：启动 `node simulator/server.mjs` 并用 Demo 自填 Hex 或目标 App 运行；Android：有设备后执行 `IntegrationActivity --ez smoke true` |
| iOS 真机上的默认/旧客户端逐项兼容（D-05）与 Thinkcar（D-06） | **NOT RUN / N/A** | D-05 仅通过 Legacy VCI/ELM327/ECU 间接走过；D-06 无 thinkcar_ediag 宿主 | D-05 按手册逐项验证 old shapes/512 B；D-06 需在 Thinkcar 宿主上按 [ios/README.md](../ios/README.zh-CN.md#thinkcar-诊断-app-自动接入) 单独验收 |
| 真实 BLE 外设/真实硬件、SMP/系统配对、真实 ATT MTU/分段 | **不在范围 / 未验证** | Mock 边界（手册 §9）；环境中无真实目标硬件与真实协议配置 | 若需真实硬件验收，另立真实外设/车辆 ECU 对照计划；不得用本 Mock 结果替代 |

### 6.2 建议的后续人工步骤（按顺序）

1. **先补目标 App 与准入**：拿到真实宿主 App 的 Debug 构建与目标 Profile/Pack；按手册 §2.1 填写登记表；运行 `node scripts/real-device-preflight.mjs --target-app --bundle-id <宿主 Bundle ID> --target ios --strict`（Android 同理），保存 JSON 与日志。
2. **Android 真机**：连接设备 → 在手机上允许 USB 调试（及厂商 ROM 的 USB 安装权限）→ 确认 `adb devices -l` 为 `device` → 重跑预检（应无 fail）→ 构建/安装 Debug Demo → 依次跑 Echo、GenericSmoke(41)、GattStatusSmoke(9) → 再在真实目标 App 上执行 §5 用例并记录。
3. **iOS 真实目标 App**：在 Xcode 选择已登录的 Team 或使用自动签名（若遇 Xcode 托管描述文件，使用 Automatic 而非 Manual）；真机安装后由设备持有人解锁并处理首次权限弹窗/信任提示；先跑 Demo/目标 App 的关键路径，再补 §5 的 A/B/C 通用能力、故障与恢复、多设备等用例，留存完整日志与截图。
4. **清理与归档**：每轮结束按手册 §8.3 停止服务、释放端口、仅卸载本次测试 App，脱敏 Token/UDID，填写记录并由验收负责人签核。

---

## 7. 会话内证据文件（未提交；临时目录）

本轮原始证据保存在本机临时目录 `/tmp/ble2wifi-rda/`（不是仓库交付物；重启机器后可能丢失；本记录已摘录关键内容；Token 文件在收尾时删除）：

| 文件 | 大小（约） | 内容 |
| --- | --- | --- |
| `preflight-final.json` / `preflight-ios-strict.json` / `preflight-android-strict.json` / `preflight-all-strict.json` | — | 最终预检 JSON（默认、iOS strict、Android strict、all strict） |
| `ios-unsigned-swift.log` / `ios-unsigned-objc.log` | 174,695 / 169,821 B | 无签名 arm64 iphoneos 编译完整日志（含 BUILD SUCCEEDED） |
| `ios-signed-swift.log` | 173,584 B | 手动签名失败完整日志（原始 Provisioning profile 错误） |
| `ios-signed-swift-auto.log` | 25,269 B | 自动签名成功完整日志（Signing Identity / Profile / BUILD SUCCEEDED） |
| `ios-signed-objc.log` | 172,458 B | ObjC 自动签名成功完整日志 |
| `ios-install.log` / `ios-install-objc.log` | 438 / 446 B | 两次 `devicectl install app` 输出（App installed + bundleID） |
| `ios-launch-vci.log` | 2,550 B | Swift VCI 真机运行完整 console 日志（含 PASS） |
| `ios-launch-objc-vci.log` | 2,581 B | ObjC VCI 真机运行完整 console 日志（含 PASS） |
| `ios-launch-elm327.log` | 8,883 B | Swift ELM327 真机运行完整 console 日志（含完整 trace 与 PASS） |
| `ios-launch-vci-ecu.log` | 7,159 B | Swift VCI ECU 真机运行完整 console 日志（含完整 trace 与 PASS） |
| `lan-server-activity.log` / `lan-elm-activity.log` / `lan-ecu-activity.log` | 20,754 / 51,985 / 38,545 B | 三次临时 LAN 服务的 `onActivity` JSON 行日志（含手机 IP、ops、protocol.request/hit/response、notification 等） |
| `serve-vci-lan.mjs` / `serve-project-lan.mjs` | — | 本次真机测试用临时 LAN 启动脚本（仅在 `/tmp`，未提交；按手册 §3.2 可重建） |

未采集的取证形式（如实说明）：本轮真机证据为**命令行 console 日志 + 服务端活动日志**，**没有真机截图/录屏**，也没有 pcap；如需 UI 级验收证据，需按手册 §6 在人工联调时补充截图/录屏。仓库交付物只新增/修改：`docs/real-device-acceptance.md`、`docs/real-device-acceptance-results.md`、`scripts/real-device-preflight.mjs`；未改 SDK/Demo 源码与其他仓库文件。

---

## 8. 如实声明与验收检查

- [x] 预检脚本已实际运行：默认诊断、`--json`、`--strict`（all/ios/android）、缺工具环境、占用端口、非法参数均验证；默认与诊断不伪造阻断为通过。
- [x] iOS 真机编译/签名/安装/运行均为本轮真实执行；失败尝试（手动签名）与成功尝试（自动签名）日志均保留；未改源码。
- [x] 4 个真机 Demo PASS 均来自设备 console 日志原文，并有手机来源 IP 的服务端活动日志互证；退出码/信号终止原因已说明，未伪装成正常退出。
- [x] 测试 App 已从 iPhone 16 卸载（仅本任务安装的两个）；未删除用户 App、未改系统设置/防火墙、未使用 iPhone 12。
- [x] 未声称 Android 真机通过；未声称外部真实目标 App 通过；未声称 iOS 真实目标 App 通过；未声称通用可选能力已在真机验证；未把上轮模拟器/自动测试当本轮真机结果。
- [x] 未在真机验证的项目均标 BLOCKED / NOT RUN；后续人工步骤已列出。
- [ ] 真实目标 App 验收：**BLOCKED**（无外部目标 App；Android 无真机）。待条件具备后按手册重新执行并另立记录，不沿用本记录作为目标 App 验收结果。

**签核**：执行/记录：acceptance-dev（子任务执行者），2026-12-23；验收负责人/设备持有人签核：待补（本轮为自动预检与真机 Demo 预验证，不构成真实目标 App 验收签字）。
