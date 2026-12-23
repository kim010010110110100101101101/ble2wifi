# 真实目标 App / 真机验收手册

> [English](real-device-acceptance.md) | **简体中文**

> **输出语言**：`real-device-preflight` 报告（纯文本及 JSON 中的人类可读文本）默认英文；中文输出需使用 `--lang zh-CN` 或设置 `BLE2WIFI_LANG=zh-CN`。状态、check id、路径与计数不随语言变化。

> 适用版本：BLE2WiFi 工作区 2026-12-23 状态（协议 v1 + DeviceProfile v3 + Round 3 + Path A）。
> 配套材料：
> - 实测记录：[real-device-acceptance-results.md](real-device-acceptance-results.zh-CN.md)（2026-12-23 本机环境实测到的项目、阻塞项与证据摘要）
> - 预检脚本：[scripts/real-device-preflight.mjs](../scripts/real-device-preflight.mjs)
> - 自动测试与能力边界：[protocol/ACCEPTANCE.md](../protocol/ACCEPTANCE.zh-CN.md)
> - 平台接入：[iOS SDK 与集成 Demo](../ios/README.zh-CN.md)、[iOS Demo 联调](../ios/demo/README.zh-CN.md)、[Android SDK 与集成 Demo](../android/README.zh-CN.md)
> - 协议与设备定义：[WebSocket 协议 v1](../protocol/README.zh-CN.md)、[DeviceProfile v3](device-profile-v3.zh-CN.md)、[JSON DeviceProfile 教程](custom-protocol-guide.zh-CN.md)

## 1. 范围、术语与判定原则

### 1.1 本手册解决什么

本手册用于把 BLE2WiFi 从“仓库自动测试/模拟器可跑”推进到“**真实目标 App + 实体设备**可验收”，给出：

1. 目标 App 与真机的准入门槛（§2）；
2. iOS 真机接入、构建、LAN 监听、Demo 运行与日志排查（§3）；
3. Android 真机/模拟器接入、Gradle Hook、`adb reverse`、Demo 运行与日志排查（§4）；
4. 37 条验收用例矩阵（§5）；
5. 证据采集命令、通过标准、记录模板与已知边界（§6–§9）。

**本手册不预先声称任何结果。** 2026-12-23 当前环境的实际执行情况、阻塞原因与证据摘要只写在 [real-device-acceptance-results.md](real-device-acceptance-results.zh-CN.md)。

### 1.2 术语与证据层级

| 术语 | 含义 | 能证明什么 / 不能证明什么 |
| --- | --- | --- |
| 自动测试 / 模拟器 / 桌面测试 | `npm --prefix simulator test`、Electron Playwright、iOS 模拟器、Android Emulator、macOS 上 `swift test` 等 | 能证明协议、运行时、Hook、桥接层与构建逻辑；**不能**证明实体设备、真实射频、真实目标 App |
| 真机 Demo / Smoke | 本仓库 `ios/demo`（Swift/ObjC）或 `android/demo`（Smoke Activity）在**实体手机**上运行，连接本机联调服务 | 能证明真实设备上的签名/安装/启动、WebSocket + Bearer Token(LAN)、桥接层完整往返、日志链路；**仍不是**真实目标 App，也不是真实 BLE 外设 |
| 真实目标 App 验收 | 交付给用户的宿主 App（或与其同签名、同接入方式、同业务代码的构建）在实体设备 + 目标 Profile/Pack 上执行 §5 用例 | 只有这一层级全部适用项通过并留存证据，才可宣称“真实目标 App 验收通过” |
| Mock 外设 | `simulator/` 按 DeviceProfile/Pack/Legacy project 模拟的 GATT 外设 | 不等于真实手环、真实 VCI、真实 ECU 固件或真实射频链路；真实硬件的协议一致性需另用真实硬件对照 |

### 1.3 非协商原则

- **禁止把低层级证据冒充高层级**：模拟器/桌面/Android Emulator/Demo 的结果不能记为“真实目标 App 通过”或“真机通过”；每条 PASS 必须能追溯到设备、构建、命令/操作、日志/截图/请求历史。
- **无真实目标 App 时只能给 Demo 级结论**：当前仓库只有 Demo/Smoke App；若没有外部宿主 App 参与，结论最高只能是“真机 Demo 预验证（非真实目标 App）”。
- **缺必要条件即 BLOCKED**：设备不在线、App 未接入、Profile 不匹配、权限无法确认、无人可操作手机权限弹窗等，一律记为 BLOCKED 或 NOT RUN，不猜、不补写。
- **不改用户设备状态**：不修改手机系统设置、不删除用户 App、不关闭系统安全机制；只安装本次验收的测试构建，并在结束后清理自己安装的测试 App（见 §8.3）。
- **凭据只在隔离调试网络使用**：LAN 模式是明文 `ws://` + Bearer Token，Token 不提供加密，不要暴露到公网、访客 Wi‑Fi 或提交到仓库/证据包；证据中的 Token 必须脱敏。
- **Mock 边界如实声明**：本仓库模拟 BLE Central/GATT Client 看到的行为与应用层分片；不模拟真实射频/HCI、SMP 配对/链路加密、真实 ATT MTU 交换或 GATT prepare/execute、系统配对弹窗/系统 bond 广播，详见 §9。

---

## 2. 目标 App 与真机准入

开工前逐项核对；任何一项不满足，对应范围记为 **BLOCKED**，不得继续声称该范围可验收通过。

### 2.1 目标 App 准入登记

验收记录（使用 §8 模板）必须先填写下表，再执行用例：

| 字段 | 要求 | 示例 / 说明 |
| --- | --- | --- |
| 平台 | iOS / Android（可多选） | 分别记录 |
| 宿主 App 名称与用途 | 真实交付/被测宿主，不是仓库 Demo | 如“某诊断 App Debug 构建” |
| Bundle ID / applicationId | 与签名/描述文件/Hook 包范围一致 | iOS 如 `com.example.host`；Android 如 `com.example.host` |
| 版本 / 构建号 / Git commit | 精确到本次被测构建，可复现 | iOS `CFBundleShortVersionString` + `CFBundleVersion`；Android `versionName` + `versionCode` |
| 被测构建路径与 SHA-256 | 真机安装的 `.app` 或 `.apk` 实际文件 | 防止“测的不是提交的包” |
| 接入方式 | iOS：Pod Debug + `BLE2WIFI` 条件 / ObjC 兼容头 / Thinkcar 子规格；Android：`dev.ble2wifi.hook` + runtime AAR + `ble2wifi.packages` | 写明改了哪些文件与配置；不改源码验收参考 §3/§4 |
| 签名信息（iOS） | Team ID、签名身份、Provisioning Profile 名称/到期/是否含目标真机 UDID | `codesign -dvvv`、`security cms -D -i embedded.mobileprovision` |
| 构建变体 | Debug（接入桥接）或 Release（原生蓝牙） | Release 不链接/不初始化桥接，不能用 Release 验收 Mock 链路 |
| 目标 Profile / Pack / Legacy 项目 | 文件路径、版本/commit、`id`、`name`、服务/特征数、是否含 hooks/Pack | DeviceProfile v3 JSON、Pack `.mjs`、Legacy 项目 JSON 或 Echo 模式 |
| 目标设备 | 平台、型号、OS 版本、UDID/serial、设备持有人 | iOS 用 `xcrun devicectl list devices`；Android 用 `adb devices -l` |
| 网络方式 | LAN（Mac 局域网 IP + Bearer Token）或 USB（`adb reverse`） | 记录 Mac IP、手机来源 IP（服务端日志可证）、端口 8765 是否被占用 |
| 执行人与设备持有人 | 姓名/角色；权限弹窗、解锁、信任开发者必须由在场人员确认 | 设备持有人在场是“本地网络权限”等人工步骤的前提 |
| 适用范围 | §5 矩阵中哪些用例适用/不适用及理由 | 例如旧 VCI/ELM327 回归仅在目标 App 仍承载诊断业务时适用 |

> **没有外部真实目标 App 时**：只能登记仓库内 `ios/demo`、`android/demo` 或 Smoke Activity 作为“真机 Demo 预验证”，不得填入“真实目标 App”字段冒充，也不得把结论写成“真实目标 App 验收通过”。

### 2.2 真机准入清单

**iOS 实体设备（`xcrun devicectl list devices` 或 `xctrace list devices`）**

- [ ] 设备为真实 iPhone/iPad（`reality: physical`），不是模拟器；`connectionProperties.tunnelState = connected`，`pairingState = paired`。
- [ ] 已开启开发者模式（`developerModeStatus: enabled`），设备已解锁（`xcrun devicectl device info lockState` 可查 `passcodeRequired`）。
- [ ] 已通过 USB 连接并信任此电脑；若首次连接出现“信任此电脑”，由设备持有人点击信任。
- [ ] 首次运行开发签名 App 如提示“不受信任的开发者”，到 **设置 → 通用 → VPN 与设备管理** 信任对应开发者证书（由持有人在设备上操作；验收脚本不修改系统设置）。
- [ ] 有有效 Apple Development 签名身份（`security find-identity -v -p codesigning` 至少 1 个）。
- [ ] 有未过期的 Provisioning Profile 匹配目标 Bundle ID（或通配 `TeamID.*`），且包含目标设备 UDID；或 Xcode 自动签名可用（已登录账号、可联网）。
- [ ] 手机与 Mac 在同一 Wi‑Fi 网段（LAN 模式），未使用访客网络/AP 客户端隔离；Mac 防火墙允许入站 8765（不要求关闭防火墙；如需临时调整，由设备持有人决定）。

**Android 实体设备（`adb devices -l`）**

- [ ] 已安装 `adb`（PATH 或 `ANDROID_HOME/platform-tools`），`adb devices -l` 列出目标设备且 state 为 `device`（`unauthorized` 需在手机上允许 USB 调试；`offline` 需重新插拔/重启 adb）。
- [ ] 已开启开发者选项与 USB 调试；部分厂商 ROM 还需允许“USB 安装/调试（安全设置）”。
- [ ] 设备已解锁；USB 线支持数据传输（非仅充电线）。
- [ ] USB 模式使用 `adb reverse tcp:8765 tcp:8765`；LAN 模式手机与 Mac 同网段、使用 Mac 局域网 IP 和 Bearer Token，且 Debug manifest 允许明文（见 §4）。
- [ ] Android SDK 35、JDK 17（`JAVA_HOME`）、Gradle Wrapper 8.13 可用。

**通用环境**

- [ ] 仓库依赖已安装：`simulator/node_modules`、`electron/node_modules`；`ios/demo/Pods` 与 workspace 存在（或执行 `pod install`）。
- [ ] 端口 8765（或实际使用的联调端口）空闲，或已明确由本次联调服务监听；记录 `lsof -nP -iTCP:8765 -sTCP:LISTEN`。
- [ ] 已记录当前 Git commit 与工作区状态；验收期间避免其他构建/其他 Agent 同时改动被测源码、Pods 或产物。
- [ ] 已确认联调网络为隔离调试网络；Token 不写入公开文档、日志截图或提交。

### 2.3 先跑预检（只读）

在仓库根目录执行（Node >= 22.12，无需额外依赖）：

```sh
node scripts/real-device-preflight.mjs                              # 人读诊断，退出码恒 0
node scripts/real-device-preflight.mjs --json                       # 机器可读 JSON，仅输出一份 JSON
node scripts/real-device-preflight.mjs --strict                     # 有阻断项时退出码 1
node scripts/real-device-preflight.mjs --target ios --strict         # 仅按 iOS gate（其他平台不参与判定）
node scripts/real-device-preflight.mjs --target android --strict
node scripts/real-device-preflight.mjs --target-app --bundle-id com.example.host --target ios --strict

# 中文报告：默认英文；加 --lang zh-CN 或设置 BLE2WIFI_LANG=zh-CN
node scripts/real-device-preflight.mjs --lang zh-CN
```

> 2026-12-23 的实测预检发生在英文默认之前，属于历史记录；[实测记录](real-device-acceptance-results.zh-CN.md) 按当时状态概括结果，不代表新的实测。当前 CLI 默认英文，`--lang zh-CN` / `BLE2WIFI_LANG=zh-CN` 可复现中文消息。

**参数与退出码**

| 参数 | 作用 |
| --- | --- |
| `--json` | 只输出 JSON（schemaVersion = 1），含 `summary/tools/android/ios/port/artifacts/checks/nextSteps` |
| `--strict` | 存在 `fail` 阻断项时退出码 1；否则 0。默认诊断模式恒 0 |
| `--target all\|ios\|android` | 选择验收平台（默认 `all`）；未选平台的检查不计入阻断判定 |
| `--port <n>` | 探测的联调端口（默认 8765） |
| `--bundle-id <id>` | iOS 描述文件匹配的 Bundle ID（默认 `dev.ble2wifi.iosdemo`，即 Swift Demo） |
| `--target-app` | 声明对象是外部真实目标 App，必须同时提供非 Demo 的 `--bundle-id`；未声明时预检给出 `target-app` 警告，提醒不得把 Demo 当目标 App |
| `--lang <en\|zh-CN>` | 输出语言，默认 `en`（也可用 `BLE2WIFI_LANG`）；本地化报告文本与 JSON 中的人类可读消息 |
| `-h, --help` | 帮助 |

- 退出码 `2` 表示参数错误；工具缺失、设备未连接等不会让脚本崩溃，会以 `available: false`、`fail/skip` 记录并继续。
- **`--strict` 的 `fail` 项**：Node 版本低于 22.12 / 缺 npm；端口被占用；`target` 含 android 时 adb 不可用、无在线 Android 实体设备、Android SDK 缺失、java 缺失；`target` 含 ios 时非 macOS 主机、xcodebuild/xcrun 缺失、有效签名身份为 0、无 connected iOS 真机；验收支撑文件缺失。
- **只记 `warn`（不阻断 strict）**：未声明 `--target-app`；描述文件不匹配/不含已连接真机；缺 CocoaPods；无可用模拟器；缺 Demo 模拟器 `.app`、Android Debug APK 或 `node_modules`。
- 预检只回答“环境是否具备执行条件”，**不是验收通过**；它不会安装 App、不会执行用例，也不能自动识别外部目标 App 是否已接入。当前实测的预检输出见 [real-device-acceptance-results.md](real-device-acceptance-results.zh-CN.md#3-预检实测摘要)。
- 注意：团队通配描述文件（如 `TeamID.*`）可以匹配任意 `--bundle-id`，因此 `ios-profiles` 的 `ok` 只说明“签名材料可用于该 Bundle ID（若 App 存在）”，**不证明目标 App 存在、已安装或已接入**；`target-app` 的 `ok` 也只表示已声明。

---

## 3. iOS 真机接入与 Demo 步骤

### 3.1 宿主 App 接入要点（真机兼容）

**CocoaPods / Pod 与 ObjC 兼容**

1. 宿主使用 `use_frameworks!`（`ios/demo/Podfile` 即如此）；在宿主 `Podfile` 的 App target 中加入：

   ```ruby
   pod 'BLE2WiFi', :path => '../ble2wifi/ios/sdk', :configurations => ['Debug']
   ```

   路径相对宿主 `Podfile` 位置填写；在 `ios/demo` 下执行 `pod install` 并用生成的 `BLE2WiFiDemo.xcworkspace`。仓库已有 `ios/demo/Pods` 与 `Podfile.lock`，首次或依赖变化后需重新安装。

2. **Swift 宿主**：在 Debug 的 `SWIFT_ACTIVE_COMPILATION_CONDITIONS` 增加 `BLE2WIFI`，对使用 BLE 类型的文件做条件导入：

   ```swift
   #if BLE2WIFI
   import BLE2WiFi
   #else
   import CoreBluetooth
   #endif
   ```

   在创建 `CBCentralManager` 之前调用（Demo 即此签名，`allowInsecure: true` 仅用于本地调试 `ws://`）：

   ```swift
   try BLE2WiFiConfiguration.configure(endpoint: url, bearerToken: bearer, allowInsecure: true)
   ```

   也可先 `BLE2WiFiConfiguration.configure(url: URL, ...)`；`BLE2WiFiConfiguration` 同时提供 `endpoint` 字符串入口。

3. **Objective-C 宿主**：`BLE2WiFi` Pod 暴露 `BLE2WiFi-Swift.h` 的 ObjC 兼容类（`BLE2WiFiCentralManager` 等）与 `BLE2WiFiBridge`。宿主在 Debug 的 `GCC_PREPROCESSOR_DEFINITIONS` 增加 `BLE2WIFI=1`，在需要切换实现的源文件导入类似 [BLEMode.h](../ios/demo/BLE2WiFiObjCDemo/BLEMode.h) 的兼容头（`@import CoreBluetooth;` + `#import <BLE2WiFi/BLE2WiFi-Swift.h>` 及类型宏映射），然后调用：

   ```objc
   NSError *error = nil;
   [BLE2WiFiBridge configureWithEndpoint:endpoint bearerToken:bearer allowInsecure:YES error:&error];
   ```

   仅替换导入了兼容头的源文件中的 BLE 调用；未导入兼容头的 Objective-C 文件、预编译 SDK/闭源库不会自动切换。

4. **Thinkcar 宿主**：使用 `pod 'BLE2WiFi/Thinkcar', ...`；在创建 `NTBluetoothManager` 前调用 `BLE2WiFiInstallThinkcarMock(NSURL, token, allowInsecure)`，或使用 `ios/sdk/scripts/prepare-xcode-listener.sh` + `BLE2WIFI_MODE=mock` / `BLE2WIFI_AUTO_CONFIG=1` / `BLE2WIFI_ALLOW_INSECURE=1` 自动读取桌面监听凭据。该路径仅对显式接入的 Thinkcar 诊断宿主生效，仓库 Demo 不覆盖真实 Thinkcar 业务；详见 [ios/README.md](../ios/README.zh-CN.md#thinkcar-诊断-app-自动接入)。

**宿主 Info.plist 与系统权限**

- **必须**添加本地网络权限说明（CocoaPods 无法替宿主添加；Demo 的 [Info.plist](../ios/demo/Info.plist) 已包含）：

  ```xml
  <key>NSLocalNetworkUsageDescription</key>
  <string>Connect to the BLE2WiFi desktop simulator on the local network.</string>
  ```

  iOS 14+ 首次访问局域网会弹出“本地网络”授权；误点拒绝后到 **设置 → 隐私与安全性 → 本地网络** 重新开启。声明缺失时不会弹窗，连接会被静默拒绝（表现为“一直连不上”）。**实测注意**：2026-12-23 在 iPhone 16（iOS 27.2.1）首次安装 Demo 后直接通过 LAN 完成连接，未观察到阻断弹窗；这不能推断其他设备/系统版本无需权限，验收仍须准备由设备持有人处理授权弹窗。
- 若宿主自身还使用原生 CoreBluetooth（例如 Release 或未接入的模块），保留 `NSBluetoothAlwaysUsageDescription`；Demo 的 Info.plist 已有。
- **ATS 说明**：`ws://` WebSocket 请求不受 ATS 限制；现有验证（含 iOS 26.3 模拟器）表明可直连局域网 IP。Demo 的 Info.plist 仍保留 `NSAppTransportSecurity` 的本地网络例外作防御；宿主自己的其他明文 HTTP 请求若报 `-1022` 才需要补充 ATS 例外。不要把 ATS 当作 BLE2WiFi `ws://` 的阻塞项，但也不要删除宿主既有的 ATS 安全配置。
- Release 构建**不**链接/初始化桥接，使用系统 CoreBluetooth；只有 Debug 构建接入 Mock 链路。验收必须确认被测构建是 Debug（或宿主自有的 mock 开关已开启）。

**真机签名与工程设置**

- 仓库 `ios/demo` 工程未写死 `DEVELOPMENT_TEAM`。真机构建必须显式指定签名团队，或由设备持有人在 Xcode 选择团队。
- 自动签名（2026-12-23 实测可行）：

  ```sh
  xcodebuild -workspace ios/demo/BLE2WiFiDemo.xcworkspace -scheme BLE2WiFiDemo \
    -configuration Debug -destination 'platform=iOS,id=<设备UDID>' \
    -derivedDataPath /tmp/ble2wifi-dd \
    DEVELOPMENT_TEAM=<TeamID> CODE_SIGN_STYLE=Automatic -allowProvisioningUpdates build
  ```

- 手动签名需使用**手动管理**的、包含目标设备 UDID 的描述文件；把 Xcode 托管的 `iOS Team Provisioning Profile` 配给 `CODE_SIGN_STYLE=Manual` 会失败（实测原始错误见 §3.4）。
- 宿主 App 签名同理：优先自动签名；或在 Xcode 选择 Team + 包含真机 UDID 的 Profile。验收前用 `security find-identity -v -p codesigning` 与预检确认。

### 3.2 启动联调服务（LAN）

真机不能使用 Mac 的 `127.0.0.1`。可选任一方式启动监听：

| 方式 | 启动 | 说明 |
| --- | --- | --- |
| Electron 联调台（推荐人工联调） | `cd electron && npm ci && npm start`；导入/启用项目或选择通用设备；在联调台选择 **Mac 的局域网网卡** 并启动监听 | 界面显示 `ws://<Mac LAN IP>:8765/ble` 与本次监听的 Bearer Token；同一次运行中，在同一地址/端口重新监听会沿用 Token；退出或切换地址/端口后生成新 Token |
| JSON DeviceProfile 无头服务 | `node simulator/serve-profile.mjs --profile <file.json> --host 0.0.0.0 --port 8765 --token <token>` | 适合通用设备 JSON Profile；非回环地址未给 `--token` 时会自动生成并打印；可重复 `--profile` 启动多设备 |
| 自定义 Node 启动（本次真机实测所用） | `startSimulator({ host: '0.0.0.0', port: 8765, bearerToken, project: {...} })` | 适合把 Legacy VCI/ELM327/ECU 项目临时暴露到 LAN；把临时脚本、Token 放 `/tmp` 或证据目录，不提交仓库；项目配置可用 `compileProject` + `compileMock` 组装（参考 [simulator/verify-ios.mjs](../simulator/verify-ios.mjs)） |

注意：

- `simulator/fixtures/serve-generic-sdk.mjs` 默认只绑定 `127.0.0.1` 且不接收 Bearer Token，**不能直接给真机 LAN 使用**；真机请用 Electron 通用设备模式或 `serve-profile.mjs`/自定义启动。
- 查看 Mac 局域网 IP：`ipconfig getifaddr en0`（Wi‑Fi；有线可能为 `en1`/`en5`，以 Electron 显示或 `ifconfig` 为准）。本次实测 Mac IP 为 `<MAC_LAN_IP>`，手机来源 IP 为 `<PHONE_LAN_IP>`（公开文档中以占位符表示）（同 `/23` 网段）。
- Mac 防火墙需允许入站 TCP 8765（本次实测防火墙状态为关闭，未修改任何防火墙设置）。访客 Wi‑Fi、AP 客户端隔离、VPN/代理、不同 VLAN 都会导致手机无法访问 Mac。
- 记住：`ws://` + Token 仅限隔离调试网络；Token 不要写入公开文档/截图。

### 3.3 Demo 运行

**方案 A：Xcode 手动联调（演示/人工用例）**

1. `cd ios/demo && pod install && open BLE2WiFiDemo.xcworkspace`。
2. 选择 scheme（Swift：`BLE2WiFiDemo`，Bundle ID `dev.ble2wifi.iosdemo`；ObjC：`BLE2WiFiObjCDemo`，Bundle ID `dev.ble2wifi.iosobjcdemo`）与已连接 iPhone 真机，确认签名团队，Debug 构建并 Run。
3. 在 App 的 **设备** 页填写 Electron 显示的 `ws://<Mac IP>:8765/ble` 与 Bearer Token → **搜索蓝牙** → 选择 `BLE2WiFi ...` 连接；**收发** 页 **发现服务与特征** → 选择特征进行读取/订阅/写入；**日志** 页查看 `tcblesend:` / `tcble rcomm:` 等记录。Demo 界面默认英文（导航栏 **Language** 按钮可选 English / 简体中文 / Follow System，选择持久化到 `BLE2WiFi.demo.language` 并原地刷新；见 [iOS Demo 联调](../ios/demo/README.zh-CN.md)）。App 内也可通过环境变量预填 `BLE2WIFI_DEMO_URL`、`BLE2WIFI_DEMO_TOKEN`、`BLE2WIFI_DEMO_PAYLOAD`、`BLE2WIFI_DEMO_EXPECTED`（真机由 Xcode Scheme → Run → Arguments → Environment Variables 注入，或 §3.3 方案 B 的 `DEVICECTL_CHILD_`）。
4. 首次运行可能遇到：本地网络权限弹窗（点允许）、信任开发者证书、设备解锁；这些都需要设备持有人在手机上确认，不能由命令行伪造。
5. 手动联调用例与预期见 §5；VCI/ELM327 场景请先在 Electron 导入对应示例项目并启动，或使用 §3.3 方案 B 的自动 smoke。

**方案 B：命令行自动 smoke（真机可复现；本次实测即此方式）**

Demo 自动模式启动参数：

| 参数 | 场景 | 服务器项目 | 期望 PASS 日志 |
| --- | --- | --- | --- |
| `--vci-smoke`（或 `--smoke`） | 自填 VCI 请求/期望 Hex 的一次往返（Swift/ObjC 均支持） | `electron/project-vci-example.json`（或目标 VCI 项目） | `BLE2WiFiDemo: PASS: VCI notification matched` / `BLE2WiFiObjCDemo: PASS: VCI notification matched` |
| `--elm327-smoke` | 内置 ELM327 文本诊断场景（2 个 GATT 会话、20 次收发） | `electron/project-elm327-example.json` | `BLE2WiFiDemo: PASS: ELM327 diagnostics (20 exchanges, 2 sessions)` |
| `--vci-ecu-smoke` | 内置 VCI ECU 诊断场景（2 个 GATT 会话、14 次收发、序号回绕/重试/故障码保留） | `electron/project-ecu-vci-example.json` | `BLE2WiFiDemo: PASS: VCI ECU diagnostics (14 exchanges, 2 sessions)` |

`--vci-smoke` 的请求/期望值取 [ios/demo/vci-smoke.txt](../ios/demo/vci-smoke.txt) 第 1/2 行（Hex）；`--elm327-smoke` / `--vci-ecu-smoke` 从 App 内打包的 [mobile-diagnostics.json](../protocol/fixtures/mobile-diagnostics.json) 读取场景。Swift 与 ObjC Demo 都支持 `--vci-smoke`；内置 ELM327/VCI ECU 场景仅在 Swift Demo 的 `DemoApp.swift` 中实现。

构建真机 `.app`（以 Swift 为例，见 §3.1 签名说明）：

```sh
cd ios/demo
xcodebuild -workspace BLE2WiFiDemo.xcworkspace -scheme BLE2WiFiDemo \
  -configuration Debug -destination 'platform=iOS,id=<设备UDID>' \
  -derivedDataPath /tmp/ble2wifi-dd \
  DEVELOPMENT_TEAM=<TeamID> CODE_SIGN_STYLE=Automatic -allowProvisioningUpdates build
APP=/tmp/ble2wifi-dd/Build/Products/Debug-iphoneos/BLE2WiFiDemo.app
codesign -dvvv "$APP" 2>&1 | grep -E 'Identifier|TeamIdentifier|Authority'
xcrun devicectl device install app --device <CoreDevice ID 或 UDID> "$APP"
```

启动自动 smoke：用 `DEVICECTL_CHILD_` 前缀向 App 注入环境变量（`devicectl process launch --help` 明确说明：调用环境里 `DEVICECTL_CHILD_` 前缀会变成 App 环境变量；也可用 `--environment-variables '<JSON>'` 整体覆盖）：

```sh
# 终端 A：先在 Mac 上启动带 Bearer Token 的 LAN 联调服务（项目按场景选择）
# 终端 B：构建并安装好 Demo 后，在仓库根目录执行
TOKEN='<本次监听的 Bearer Token>'
MAC_IP='<Mac 局域网 IP>'
LOG=evidence/ios-vci-smoke.log

DEVICECTL_CHILD_BLE2WIFI_DEMO_URL="ws://$MAC_IP:8765/ble" \
DEVICECTL_CHILD_BLE2WIFI_DEMO_TOKEN="$TOKEN" \
DEVICECTL_CHILD_BLE2WIFI_DEMO_PAYLOAD="$(sed -n '1p' ios/demo/vci-smoke.txt)" \
DEVICECTL_CHILD_BLE2WIFI_DEMO_EXPECTED="$(sed -n '2p' ios/demo/vci-smoke.txt)" \
xcrun devicectl device process launch --console --terminate-existing \
  --device <CoreDevice ID 或 UDID> dev.ble2wifi.iosdemo --vci-smoke > "$LOG" 2>&1 &
LAUNCH_PID=$!
# 最多等 40 秒；出现 PASS/FAIL 即提前结束等待
for i in $(seq 1 80); do grep -qE 'BLE2WiFiDemo: (PASS|FAIL):' "$LOG" && break; sleep 0.5; done
grep -E 'BLE2WiFiDemo: (PASS|FAIL):' "$LOG"
# Demo 在 PASS 后不会自行退出；用日志中的进程号结束本次测试进程（不是验收失败）
APP_PID=$(sed -nE 's/.*BLE2WiFiDemo\[([0-9]+):.*/\1/p' "$LOG" | head -1)
[ -n "$APP_PID" ] && xcrun devicectl device process terminate --device <CoreDevice ID 或 UDID> --pid "$APP_PID"
wait $LAUNCH_PID
```

- ObjC Demo 把 bundle 改为 `dev.ble2wifi.iosobjcdemo`、日志前缀改为 `BLE2WiFiObjCDemo:`；`--elm327-smoke` / `--vci-ecu-smoke` 只需设置 `URL` 与 `TOKEN`（无需 payload/expected），并分别搭配 ELM327 / VCI ECU 项目的 LAN 服务。
- **退出码含义**：`devicectl process launch --console` 会等待 App 退出；用 SIGTERM（signal 15）结束测试进程时，console 可能返回非 0（实测为 1），`timeout` 包裹时返回 124。**判定依据是日志中的 `PASS:` / `FAIL:` 行与服务端请求记录，不是 wrapper 的退出码**，但记录时必须如实写明“由测试脚本终止进程（signal 15），非 App 崩溃”。
- 若 App 启动后出现 `FAIL:` 或超时没有 PASS，保留完整日志并记录失败信息；不要只截取 PASS 之前的片段。
- 模拟器（非真机）使用 `SIMCTL_CHILD_` 前缀与 `xcrun simctl launch --terminate-running-process booted <bundle> --vci-smoke`；日志用 `xcrun simctl spawn booted log show --last 1m --style compact --predicate 'eventMessage CONTAINS "BLE2WiFiDemo:"'`。模拟器证据必须标注“非真机”；仓库已有 `npm --prefix simulator run test:ios`（Swift SDK 13 项，macOS）和 `npm --prefix simulator run test:ios:simulator -- <UDID>`（iOS 模拟器 Demo 场景）可作补充。

### 3.4 日志采集与 iOS 常见失败

**采集**

- `--console` 的日志同时包含 `NSLog` 的 `BLE2WiFiDemo:` 行与 SDK 诊断行（`[BLE2WiFi][WS ...]`、`[BLE2WiFi][CENTRAL ...]`）；实测示例：
  - `[BLE2WiFi][WS ...] opening ws://... auth=present pid=... bundle=dev.ble2wifi.iosdemo`
  - `[BLE2WiFi][WS ...] transport local=<手机IP>:<端口> remote=<MacIP>:8765 protocol=http/1.1 ... HTTP=101`
  - `BLE2WiFiDemo: Subscribed` / `Write FFF2 · 69 B / 4 fragments` / `Notification matched FFF1 · 78 B` / `PASS: VCI notification matched`
- 真机安装：`xcrun devicectl device install app --device <id> <path.app> > evidence/ios-install.log 2>&1`；确认 `App installed` 与 `bundleID`。
- 签名：`codesign -dvvv <app> 2>&1 | grep -E 'Identifier|TeamIdentifier|Authority'`；`security cms -D -i <app>/embedded.mobileprovision | plutil -extract Name raw -o - -`（还可用 `TeamIdentifier.0`、`ExpirationDate`、`Entitlements.application-identifier` 核对）。
- 设备环境：`xcrun devicectl device info details --device <id>`（型号、OS、开发者模式、连接方式）；`xcrun devicectl device info lockState --device <id>`（是否锁定）。
- 服务端证据：Electron 请求历史（进行中/已结束记录）或无头服务 `onActivity` 日志；确认来源 IP 是手机（不是 Mac 本机探针）。

**常见失败与处理**

| 症状 / 错误 | 常见原因 | 处理 |
| --- | --- | --- |
| `Signing for "BLE2WiFiDemo" requires a development team` | 工程未设置 Team | 传 `DEVELOPMENT_TEAM=<TeamID>`，或在 Xcode 选 Team |
| `Provisioning profile "..." is Xcode managed, but signing settings require a manually managed profile` | 把 Xcode 托管的通配 Profile 交给 `CODE_SIGN_STYLE=Manual` | 改用 `CODE_SIGN_STYLE=Automatic -allowProvisioningUpdates`（本次实测解法），或改用自行创建的手动 Profile |
| `No profiles for '...' were found` / 安装失败提示设备不在 Profile | Profile 未包含该真机 UDID 或 Bundle ID 不匹配 | 将设备加入开发者账号/描述文件并重新生成；或自动签名刷新；检查 `--bundle-id` |
| `App terminated due to signal 15` / wrapper exit 124 | 测试脚本等待 PASS 后主动结束 App，或 `timeout` 到期 | 看前面的 `PASS:` 行；日志无 PASS 才按失败处理；记录终止方式 |
| App 启动即退出 / 弹出“不受信任的开发者” | 未信任开发证书、开发者模式/签名问题 | 设备持有人在 设置 → 通用 → VPN 与设备管理 信任；确认开发者模式开启；重装签名包 |
| `-1009` / 一直连不上 / URLSession 等待 | 无本地网络权限、不同网段、访客网络/AP 隔离、防火墙拦截、电脑 IP 错 | 检查 Info.plist 的 `NSLocalNetworkUsageDescription`；设置 → 隐私与安全性 → 本地网络 打开；核对 Electron 显示的 LAN 地址/手机 Wi‑Fi IP；确认防火墙允许 8765 |
| HTTP `401` | Token 为空/过期/复制错 | 使用当前监听显示的 Token；切换地址/端口或重启桌面端后 Token 会变化 |
| HTTP `404` | 路径不是 `/ble` | 使用 `ws://<Mac IP>:8765/ble`（Demo 会自动补 `/ble`，但宿主需确认） |
| HTTP `403` | 请求带了浏览器 `Origin` | BLE2WiFi 不是浏览器客户端；检查宿主/代理是否注入了 Origin |
| `Central not ready (...)` 或立即失败 | 未先 `configure`、URL/Token 无效、Release/未链接桥接 | Debug 构建；先调用 configure；检查 `auth=present` 与 `ready ... HTTP=101` 日志 |
| `FAIL: Test timed out` | 手机未连到服务、权限未允许、服务未启动/端口错 | 查服务端 `tcp.open` 是否有手机来源 IP；查 `-1009`/401/404；查端口监听 |
| 模拟器能过、真机不过 | 模拟器不执行 iOS 本地网络权限；模拟器走 `127.0.0.1`；真机需 LAN+Token | 真机按 §3.2 用 LAN 地址 + Token；不要用 `SIMCTL_CHILD_` 流程代替真机 |

---

## 4. Android 真机与模拟器

### 4.1 构建环境与产物

- 需要 JDK 17（README 要求；本机默认 `java` 可能为 22，可用 `/usr/libexec/java_home -v 17` 找到 JDK 17 并设置 `JAVA_HOME`）、Android SDK 35（`ANDROID_HOME`/`ANDROID_SDK_ROOT` 或默认 `~/Library/Android/sdk`）、`adb`、Gradle Wrapper 8.13。
- Debug Demo 需先发布本地 Maven 再构建 APK：

  ```sh
  cd android
  ./gradlew -p sdk publish
  ./gradlew -p demo assembleDebug
  ls -l demo/build/outputs/apk/debug/ble2wifi-android-demo-debug.apk
  ```

- 预检会探测 SDK/platforms/build-tools、JDK 17、`adb` 与 APK 产物；APK 缺失只是警告，可现场重建。

### 4.2 宿主 App 接入（Gradle Hook）

1. 在宿主 `settings.gradle` 的 `pluginManagement.repositories` 与 `dependencyResolutionManagement.repositories` 加入 SDK 本地/发布 Maven 仓库（参考 [android/demo/settings.gradle](../android/demo/settings.gradle)）。
2. App 模块应用插件并接入 Debug runtime：

   ```groovy
   plugins {
       id 'dev.ble2wifi.hook' version '0.1.1'
   }
   dependencies {
       debugImplementation 'dev.ble2wifi:runtime:0.1.1'
   }
   ```

3. `gradle.properties` 用 `ble2wifi.packages=com.example.app.ble` 指定包范围（多个包用逗号分隔）；范围必须覆盖使用 BLE 类型的调用者与回调类，否则不会被 Hook 改写。
4. Debug 启动代码、主线程上调用 `BridgeBle.configure(url, null, allowInsecure)` 后再开始扫描（LAN 明文时传 `allowInsecure=true`；Token 按实际监听传入）。
5. Debug manifest 允许明文（仅 Debug；Release 保持禁止）：

   ```xml
   <application android:usesCleartextTraffic="true" ... />
   ```

   更稳妥是只在 Debug 变体使用 network security config。
6. Android 17（API 37）起，targetSdk ≥ 37 的 App 默认禁止访问局域网；Runtime AAR 已声明 `ACCESS_LOCAL_NETWORK`，宿主仍需在连接 LAN `ws://` 前请求运行时权限（仅 API 37+ 需要）：

   ```java
   if (Build.VERSION.SDK_INT >= 37 &&
       checkSelfPermission("android.permission.ACCESS_LOCAL_NETWORK") != PackageManager.PERMISSION_GRANTED) {
       requestPermissions(new String[] { "android.permission.ACCESS_LOCAL_NETWORK" }, REQUEST_LOCAL_NETWORK);
   }
   ```

7. **Hook 边界**：只处理 `BluetoothAdapter.getDefaultAdapter()` 和 `getSystemService(BluetoothManager.class)`；不处理字符串形式 `getSystemService`、反射或预编译依赖中的调用。仅 Debug 接入，Release 不初始化桥接也不改写字节码。WS 断线后需重新 `configure` 再扫描/连接。详见 [android/README.md](../android/README.zh-CN.md#宿主-app-接入)。

> 目标 App 验收前，确认 Hook 确实生效：真机 smoke 能通过、或检查 Debug APK 的字节码/运行时日志。仅有 JVM 单测不能证明 Hook 在真机上生效。

### 4.3 USB 真机运行（`adb reverse`）

```sh
adb devices -l                          # 确认目标设备 state=device
adb reverse tcp:8765 tcp:8765           # 如联调服务在 127.0.0.1:8765
adb install -r android/demo/build/outputs/apk/debug/ble2wifi-android-demo-debug.apk
adb shell am start -n dev.ble2wifi.demo/.IntegrationActivity
```

- 在 **Run BLE test** 页面：Expected response 留空 = 原样回显（成功显示 `PASS: BLE echo matched`）；Electron 启用 Mock 示例后可填 `GET_STATUS`、期望 `{"online":true,"battery":86}`（成功显示 `PASS: BLE response matched`）。
- 启动 Electron 联调台选择 **原始字节 / Echo** 或已启用的 Mock 项目；手机只访问 `ws://127.0.0.1:8765/ble`，由 `adb reverse` 转发到电脑。
- **LAN 方式**（不用 `adb reverse`）：确保 Debug manifest 允许明文，在 Demo 界面或 `--es url ws://<Mac IP>:8765/ble --es token <Token>` 中指定局域网地址与 Token；手机与 Mac 同网段，厂商省电策略不要在测试中杀掉前台 App。
- 自动 smoke 的 `am start` 参数：`--ez smoke true` 触发自动执行，`--es url <地址>`、`--es token <Token>`、`--es payload <写入值>`、`--es expected <期望值>`。

### 4.4 Demo / Smoke 命令（USB 真机；模拟器同命令但标注非真机）

**1）旧 Echo 回归（`IntegrationActivity`）**

```sh
node simulator/server.mjs &            # 或 Electron 原始字节 / Echo；默认 8765
adb reverse tcp:8765 tcp:8765
adb shell am force-stop dev.ble2wifi.demo
adb shell am start -n dev.ble2wifi.demo/.IntegrationActivity --ez smoke true
adb logcat -d -s BLE2WiFiDemo:I
# 期望：PASS: BLE echo matched
```

**2）通用 SDK 能力 smoke（`GenericSmokeActivity`，41 checks）**

```sh
node simulator/fixtures/serve-generic-sdk.mjs   # 127.0.0.1:8765；每次需重启以恢复 2A19 一次性读故障与初始 state
adb reverse tcp:8765 tcp:8765
adb shell am force-stop dev.ble2wifi.demo
adb shell am start -n dev.ble2wifi.demo/.GenericSmokeActivity --ez smoke true --es url ws://127.0.0.1:8765/ble
adb logcat -d -s BLE2WiFiDemo:I
# 期望：PASS: Android generic SDK smoke (41 checks)
```

覆盖：广播扩展、3 服务/5 特征、descriptor 2901/2903 与 CCCD、自动配对与 bond 广播、auto indication.ack、2A19 一次性 0x02 读故障→重试、`requestMtu(517)` 与 700 B 分片 514+186、`requestMtu(100)` 后 97×7+21 分片、两笔连续分片写 FIFO 串行、新 API 面与断开。若复用旧 fixture，2A19 首次读可能已成功、descriptor 值也可能已被上轮写入改变；要复现固定 41 checks 请重启 fixture。

**3）GATT 状态码 smoke（`GattStatusSmokeActivity`，9 checks；独立 scripted fixture 8766）**

```sh
node android/demo/p0-gatt-status-fixture.mjs   # 默认 127.0.0.1:8766
adb reverse tcp:8766 tcp:8766
adb shell am force-stop dev.ble2wifi.demo
adb shell am start -n dev.ble2wifi.demo/.GattStatusSmokeActivity --ez smoke true --es url ws://127.0.0.1:8766/ble
adb logcat -d -s BLE2WiFiDemo:I
# 期望：PASS: Android GATT status smoke (9 checks)
```

**4）真机 Demo 手动联调**

`IntegrationActivity` 主界面可填地址/Token/Payload/Expected；`GenericSmokeActivity`/`GattStatusSmokeActivity` 主要用于自动 smoke（`--ez smoke true`）；也可从 `adb shell am start` 传参数或直接点击界面触发。日常人工联调优先使用 `IntegrationActivity` + Electron Echo/Mock 规则，或把目标 App 的 Debug 构建安装到真机（§4.2）。

### 4.5 模拟器与真机差异

- 模拟器与真机使用同一 Debug APK 与 Hook，但模拟器无法验证真实机型/ROM 权限、蓝牙栈差异、厂商省电/后台限制；**模拟器结果必须标“非真机”**。
- 本仓库历史记录中 Android API 35 模拟器（`emulator-5554`）已完成 41 checks + 9 checks + 旧 Echo（见 [protocol/ACCEPTANCE.md](../protocol/ACCEPTANCE.zh-CN.md)），只能作为非真机回归证据。
- 创建 AVD 示例（若缺设备）：`avdmanager create avd -n <name> -k 'system-images;android-35;default;arm64-v8a'`；启动后 `adb devices -l` 应显示 `emulator-5554 device`。模拟器请用 `adb reverse`；不要计入真机验收。
- 本机当前预检显示 Android SDK 完整但 `adb devices -l` 为空：没有 Android 真机或模拟器在线；详见实测记录。

### 4.6 Android 常见失败

| 症状 | 原因/处理 |
| --- | --- |
| `adb devices -l` 为空或 `unauthorized` | 换数据线/USB 口；手机允许 USB 调试；`adb kill-server && adb start-server`；`unauthorized` 时在手机点“允许” |
| `error: device offline` / `device not found` | 重新插拔、授权或重启 adb；无线调试确认 IP/端口 |
| Demo 连不上 `127.0.0.1` | 忘了 `adb reverse tcp:8765 tcp:8765`；或改了服务端口未同步 forward 与 Demo URL |
| LAN 连接被系统阻断 | Debug manifest 未允许明文；API 37+ 未请求 `ACCESS_LOCAL_NETWORK`；Token/地址错 |
| Smoke FAIL 且首次读故障不符 | 复用旧 `generic-sdk-profile` fixture 进程导致 2A19 一次性 fault 已消耗或 descriptor 状态被改写；重启 fixture 后重试 |
| `GattStatusSmokeActivity` 无结果 | fixture 端口 8766 未启动/未 reverse 8766；URL 不是 `ws://127.0.0.1:8766/ble` |
| Gradle 构建 Java 版本错 | 默认 `java` 可能为 22；设置 `JAVA_HOME=$(/usr/libexec/java_home -v 17)` 再执行 `./gradlew` |
| 模拟器/旧设备连不上 | 要求 Android API 24+；确认系统网络正常；真机多 ROM 需记录机型与结果 |
| 修改 Hook 后行为没变 | 宿主源码不在 `ble2wifi.packages` 范围；或用了字符串/反射/预编译 SDK，不在 Hook 覆盖内；或不是 Debug 构建 |

---

## 5. 验收用例矩阵（37 条）

### 5.1 夹具与服务约定

下表是矩阵中引用的服务端配置。**所有夹具都是 Mock 外设，不是真实 BLE 硬件**；E 组必须使用目标 App 自己的 Profile/Pack，不能拿以下夹具替代目标业务配置。

| 代号 | 来源 / 启动 | 关键行为与预期基线 |
| --- | --- | --- |
| F-VCI | Legacy 项目 `electron/project-vci-example.json`；Electron 导入启用，或临时 LAN/本机 `startSimulator` | 服务 FFF0，写 FFF2（writeWithoutResponse），通知 FFF1，20 字节分片；自填请求/响应见 [vci-smoke.txt](../ios/demo/vci-smoke.txt) |
| F-ELM | Legacy 项目 `electron/project-elm327-example.json`；同上 | ELM327 文本诊断，2 会话/20 次收发；含 VIN 分片、双 ECU、DTC 清除/保留、重连恢复 |
| F-ECU | Legacy 项目 `electron/project-ecu-vci-example.json`；同上 | VCI 二进制 ECU 诊断，2 会话/14 次收发；含序号回绕、完整帧重试、永久故障码保留 |
| F-GEN | `node simulator/fixtures/serve-generic-sdk.mjs`（127.0.0.1:8765，仅本机/模拟器；真机 LAN 用 Electron 通用设备或自定义启动同一 Profile） | 3 服务/5 特征：FFF0（FFF1 r/w/writeWithoutResponse/notify + `2901 Level(rw)` + `2903 [02 00](rw)`；FFF2 write/writeWithoutResponse；FFF3 read lastByte）、180D/2A37 indicate + 2901 Heart Rate(只读)、180F/2A19 read/notify（首读一次性 fault 0x02）；`pairing:'required'`、`indicationAck:true`、`maxWriteLength:1024`、`mtu:517`；state level=7、battery=86、heartRate=72、lastByte=0；2A37 每 120 ms indicate；FFF2 任意写 → lastByte=payload[699] + 通知 FFF1 [state.level] |
| F-CUSTOM | `node simulator/serve-profile.mjs --profile examples/custom-device/device-profile.json` 或 `npm run serve -- --profile examples/custom-device/device-profile.json` | FFE0/FFE1 r/notify + 2901 Telemetry，订阅后每 500 ms 通知 `01 TT HH SEQ`；FFE0/FFE2 写命令（`01 1A` 温度=26，`02 41` 湿度=65，`03` 序号清零）；FFE3 读 [temp,humidity]；广播 manufacturerData `3412A0B0`、serviceData FFE0:01、txPower -4、appearance 0x0340；mtu/maxWriteLength 64；`npm run example:custom-device` 自带 14 checks |
| F-STATUS | `node android/demo/p0-gatt-status-fixture.mjs`（默认 127.0.0.1:8766） | 专用于 Android `GattStatusSmokeActivity`（9 checks）与 GATT 状态/故障注入验证 |
| F-HR | Electron 内置 `Heart Rate Band (Standard GATT)` | 180D/2A37 订阅后每 1000 ms 通知 [0x00, heartRate]；2A39 写 [0x01, bpm] 更新并立即通知；2A19 读电量；180A/2A29、2A24 设备信息 |
| F-PERM | 任意夹具 + 网络/权限操作 | 本地网络允许/拒绝/恢复、Token 错、路径错、服务停止/重启、防火墙/访客网络等；需设备持有人配合（见 C-09、E-03） |

**执行约定**：每个 C/E 类用例至少记录一条真机证据（日志行/截图/服务端活动）；A/B/D 类在真实目标 App 上走对应流程，Demo/Smoke 结果只能作为预验证。iOS/Android SDK 调用以 App 实际代码为准，表中“SDK”指 BLE2WiFi 桥接库或 Hook 后的系统 API。

### 5.2 A 组：扫描、连接与发现（5 条）

| ID | 验收点 | 夹具/前置 | 操作与观察 | 通过标准 / 证据 |
| --- | --- | --- | --- | --- |
| A-01 | 扫描开始、过滤与停止 | F-GEN / F-CUSTOM；App 扫描入口 | 启动扫描（空过滤）；再以服务过滤（如 `serviceUuids:["180D"]`、不匹配的 `FFE0`）、按需用 name/manufacturer 过滤；观察 `scan.result`/App 设备列表；停止后继续观察是否仍有结果 | 匹配设备被发现并带 `scanId/deviceId/address/name/rssi/serviceUuids`；不匹配过滤无结果；停止后不再投递旧扫描结果；新扫描有独立 scanId；证据：App 截图/日志 + 服务端 `scan.start/scan.result/scan.stop` |
| A-02 | 广播扩展字段映射 | F-GEN（或 F-CUSTOM） | 扫描并读取 App 侧广播数据：厂商数据、serviceData、txPower、appearance、名称/RSSI | iOS advertisementData 中 manufacturerData/serviceData/txPower 与 Profile 一致（iOS 不暴露 appearance 为已知边界）；Android `ScanRecord` 的 `getManufacturerSpecificData()`/`getServiceData()`/`getTxPowerLevel()` 与 Mock 扩展 `getAppearance()` 一致；F-GEN 期望 manufacturerData `3412A1B2`、serviceData 180F:56 / FFF0:01、txPower -4、appearance 0x0340 |
| A-03 | 连接与外设回调 | F-GEN / 目标 Profile | App 发起连接；观察 connected 回调、服务发现、连接超时/重试逻辑；检查 connect 结果携带的 `maxWriteLength=1024`、`mtu=517` 是否影响后续写（B-09/B-10） | App 进入已连接并可继续发现；无崩溃；连续两次相同连接请求/重复连接按目标 App 设计处理；证据：App 日志 + 服务端 `connect` 结果 + 后续长写成功 |
| A-04 | 服务、特征、descriptor 发现 | F-GEN（或 F-CUSTOM） | 连接后完整 discover；枚举服务/特征/属性/descriptor；检查 CCCD 合成、iOS `discoverIncludedServices`、`retrievePeripherals/retrieveConnectedPeripherals` 等 Round 3 API | F-GEN 返回 3 服务（FFF0/180D/180F）、5 特征及正确属性；FFF1 含 2901/2903；2A37 含 2901；notify/indicate 特征具 CCCD 0x2902；F-CUSTOM 返回 FFE0/FFE1/FFE2/FFE3 与 2901 Telemetry；includedServices 为空（iOS 边界）不视为失败；证据：App 发现结果列表/日志 |
| A-05 | 连接失败与异常链路处理 | 不存在 deviceId/address、未监听端口或断开后的 link | 对错误地址/deviceId 发起连接；连接前/断开后调用读写订阅；观察失败回调与错误信息 | 返回明确错误/失败回调，不崩溃、不永久卡在 Connecting；已断链路的操作被拒绝；后续重新扫描/连接恢复正常；证据：App 错误日志/对话框 + 服务端请求记录 |

### 5.3 B 组：GATT 数据、订阅与可选能力（12 条）

| ID | 验收点 | 夹具/前置 | 操作与观察 | 通过标准 / 证据 |
| --- | --- | --- | --- | --- |
| B-01 | 初始读与动态读值 | F-GEN；F-CUSTOM | 连接后读 F-GEN 的 FFF1、FFF3；读 F-CUSTOM 的 FFE3；写状态后再次读同一特征；读内置 HR 2A19（注意 F-GEN 2A19 用 B-02） | F-GEN FFF1=[7]、FFF3=[0]；F-CUSTOM FFE3=[0x18,0x37]（24/55）；状态变化后读取返回最新值；证据：App 日志/界面值 + 服务端 read 记录 |
| B-02 | 一次性读故障与重试 | F-GEN（180F/2A19） | 新链路首次读 2A19；观察失败错误与 `gattStatus=2`（ATT 0x02）；再次读；断开重连后重复首次读 | 每链路第一次读失败且错误携带状态 2（BLE2WiFiError.gattStatus / Android status），第二次读成功返回 [86]；新链路再次先失败；App 不崩溃；证据：两次读的日志/回调 + 服务端读记录 |
| B-03 | 写规则、即时通知与读回 | F-GEN；F-CUSTOM | F-GEN 向 FFF2 写入 700 B（见 B-10，规则仅在 final 触发）：观察通知 FFF1=[7]，读 FFF3；F-CUSTOM 写 FFE2 `01 1A`/`02 41`：观察 FFE1 通知与 FFE3 读回 | F-GEN：FFF1 通知 [7]、FFF3 读回 0xCD（payload[699]）；F-CUSTOM：温度/湿度按 README 更新（26/65）且 FFE1 收到对应遥测帧；有响应/无响应写均生效；证据：App 通知/读值 + 服务端 write/notification 活动 |
| B-04 | 写入类型与属性限制 | F-GEN | 分别用 withResponse 与 writeWithoutResponse 写 FFF2；对只读 FFF3、只指示 2A37 发起写；观察 SDK 回调与错误 | 支持的写类型全部成功，最终规则/值正确；只读/不支持写的特征被拒绝并有明确错误；回调次数符合类型语义；证据：App 回调日志 + 服务端拒绝/写入记录 |
| B-05 | Notify 订阅、退订与周期通知 | F-GEN FFF1；F-CUSTOM FFE1；F-HR 2A37；180F/2A19 | 订阅通知特征；观察周期/规则通知内容与间隔；退订后再观察；未订阅时尝试读取/写入按设计验证 | 订阅后收到预期通知（F-GEN 规则触发一次；F-CUSTOM 500 ms、F-HR 1000 ms 周期）；退订后不再收到旧订阅通知；未订阅/不支持通知的错误明确；证据：时间戳日志/截图 |
| B-06 | Indicate 与自动 indication.ack | F-GEN（180D/2A37，`indicationAck:true`） | 订阅 2A37；观察 App 回调收到的值、`ackRequired`/`notificationId`；检查服务端收到自动 `indication.ack`；继续接收后续指示；用原始 WS 验证错误/重复 ack 被拒绝 | App 收到完整值（[0x00, 0x48] 初始 72，随 state 变化）；SDK 在交付后自动发送正确 ack；指示流不因未确认卡住；错误/缺失/重复 notificationId 的 ack 返回错误；证据：App 日志 + 服务端 indication.ack/notification 活动 |
| B-07 | Descriptor 发现、读、写 | F-GEN；F-CUSTOM | 发现后读 FFF1/2901、2903、2A37/2901；写 FFF1/2901（如 `Level!`/`Level?`）后回读；写 FFF1/2903；尝试写 2A37/2901；检查 CCCD 0x2902 与订阅状态 | 2901 初值 `Level`、2903 初值 [0x02,0x00]（被写后以回读为准）；可写 descriptor 写入成功并可回读；只读 2A37/2901 写入失败；CCCD 读写与订阅状态一致；未知/不可读/不可写 descriptor 错误明确；证据：App descriptor 回调日志 + 服务端活动 |
| B-08 | 配对门禁、自动 pair 重试与 bond 近似 | F-GEN（`pairing:'required'`） | 新链路直接读写/订阅；App SDK 观察首次操作是否自动 pair 并重试成功；显式调用 `pair()/pair(completion:)`、查 `isPaired`/`didCompletePairing`；Android 调用 `createBond()/getBondState()` 并接收 bond 广播；用原始 WS 验证未配对错误 | 未 pair 时原始 WS 返回 `Link is not paired`；SDK 自动 pair+retry 一次后操作成功；显式 pair 回调完成；Android 收到 BONDING→BONDED 广播并更新状态；证据：App 日志 + 服务端 pair 记录 + 原始 WS 错误输出（仅应用层模拟，非真实 SMP） |
| B-09 | MTU 请求与分片阈值 | F-GEN（options.mtu=517）；Android 回调；iOS 已知 MTU | Android 调用 `requestMtu(517)`、`requestMtu(100)`；观察 `onMtuChanged` 与后续写入分片大小；iOS 无公开 ATT MTU 请求 API，检查 connect 后 known MTU/maxWriteLength 对长写的影响 | Android `requestMtu(517)` → granted 517（chunkLimit 514），`requestMtu(100)` → granted 100（chunkLimit 97）；被请求值超过服务端上限时按实现返回 granted 值；iOS 在已知 MTU 下自动分片；证据：App onMtuChanged 日志 + 服务端 `mtu.request`/write 分片记录 |
| B-10 | 长写 700 B（Chunked Write） | F-GEN（maxWriteLength=1024、mtu=517） | 向 FFF2 写 700 B（最后一字节 0xCD），withResponse 与/或 writeWithoutResponse；观察 App 最终回调、通知、读回、服务端分片请求 | 自动分成 514+186；带 `offset/final` 顺序；仅最终块触发规则/App 回调一次；FFF3 读回 0xCD；FFF1 通知 [7]；总长 ≤1024；证据：App 回调日志 + 服务端 write 请求序列/活动 |
| B-11 | 小 MTU 长写与并发 FIFO | F-GEN（先 `requestMtu(100)`） | 写 700 B 观察分片；不等待第一笔完成连续发起两笔长写（相同/不同特征）；观察完成顺序与最终读回 | 700 B 分为 97×7+21 共 8 块；两笔长写串行 FIFO、不交错，两个最终回调按序各一次；最终状态对应最后一笔；证据：服务端 offset/final 序列 + App 回调顺序日志 |
| B-12 | 写上限、偏移与错误映射 | F-GEN；F-STATUS（可选） | 写入 1025 B；构造错误 offset（跳过/倒序）；单块超过 chunkLimit；读只写特征、订阅非通知特征、未知 UUID；观察错误与 `gattStatus` | 1025 B 被拒（总上限 1024；0x0D）；offset 不连续被拒（0x07）；单块超阈值被拒；错误通过回调/SDK Error 的 `gattStatus` 暴露且 App 不崩溃；失败不留下半提交状态；证据：错误日志/回调值 + 仓库对应测试或 GATT 状态 smoke 9 checks（如有执行） |

### 5.4 C 组：生命周期、多设备、故障与权限（10 条）

| ID | 验收点 | 夹具/前置 | 操作与观察 | 通过标准 / 证据 |
| --- | --- | --- | --- | --- |
| C-01 | 显式断开、重连与状态重置 | F-GEN（先触发 pair/2A19 故障/订阅/长写）；或 F-VCI | 主动断开；观察断开回调/状态清理；重新扫描/连接；再次执行配对门禁、2A19 首读、订阅与写；检查旧通知是否串入 | 断开后不再收到旧 link 通知；新链路重新走配对、一次性故障重新生效、订阅需重建；新连接/旧 ID 隔离；证据：App 状态日志 + 服务端新 link 记录 |
| C-02 | 服务端主动断开（规则 disconnect） | 自定义 Profile：写规则含 `disconnect:true` 与立即通知（参考 DeviceProfile v3 文档） | 写入触发规则的命令；观察先到的即时通知与随后 `disconnected`/App 断开回调；检查连接清理与后续重连 | 即时效果先送达，再收到主动断开；App 更新为断开状态且不崩溃；重新连接可恢复；证据：日志顺序 + 服务端活动 |
| C-03 | WebSocket 中断、401/404 与恢复 | F-PERM + F-VCI/F-GEN | 连接中停止监听/重启服务（期间换 Token 或地址）；用错 Token、错路径分别尝试；按 App 流程重新配置并连接 | 中断被及时感知（断开/错误/超时，不静默挂死）；401/404 与连接被拒有明确错误；重新配置新 Token/地址后可恢复；证据：App 日志 + 服务端 reject/close 记录 |
| C-04 | App 前后台切换与会话重建 | F-GEN/F-VCI；真实目标 App 或 Demo | App 切后台再回前台；按 SDK 约定重建 manager/重新 `configure` 后重新扫描连接；观察是否残留旧会话或崩溃 | 按既定边界（SDK 不支持后台扫描；WS 断开后重建会话）行为符合文档；回到前台并按流程重启后可恢复；无崩溃/假连接；证据：App 日志 + 前后台录屏截图 |
| C-05 | 同设备多连接/多链路隔离 | F-GEN（同设备） | 同一设备建立两条 GATT 连接（两个 manager/SDK 会话或原始 WS 多 link）；在 A 上 pair、触发 2A19 故障、长写、订阅；检查 B 的 pair/故障/缓冲/通知；断开 A；测试第 17 条连接（如可构造） | 每链路 pair 状态、故障计数、长写缓冲、订阅互相独立；断开 A 不影响 B；超过 16 条 link 被拒绝；证据：两条链路日志 + 服务端 link 活动 |
| C-06 | 多设备并发 | 两个 Profile：F-CUSTOM + 另一设备（或 F-GEN）；Electron 多设备模式或 `serve-profile --profile A --profile B` | 启动多设备；扫描应发现多台；按 deviceId/address 分别连接；对 A 写/订阅同时 B 读/写；检查通知/状态是否按设备隔离；断开 A 后 B 继续 | 多台设备均被发现；路由正确；写/通知/状态互不串扰；单设备断开不影响其他；UI 多设备模式下手动通知禁用是已知限制（后端/App 仍应正常）；证据：App 设备列表/通知日志 + 服务端按 deviceId 活动 |
| C-07 | 持续/一次性/按链路故障注入 | F-GEN（2A19 一次性）；F-STATUS；自定义含 `faults` Profile | 对 read/write/subscribe/descriptor/connect/discover 等配置故障（按 Profile 支持项）：一次性故障后恢复、持续故障保持失败、按 link 计数互不影响；写规则 `fail` 后检查状态未被部分修改 | 故障以约定 `gattStatus` 返回；时间/次数/链路范围准确；恢复条件满足后成功；失败不污染状态；证据：App 错误日志 + GATT 状态 smoke/活动记录 |
| C-08 | 规则失败、无匹配/异常帧与超时 | F-VCI / F-CUSTOM / 自定义含失败规则 | 发送不匹配请求、错误校验/超长/非法 Hex、无响应指令或超时；随后发送合法请求；检查 App 错误/超时与恢复 | 非法/无匹配请求得到约定错误或超时提示；不崩溃；规则失败原子（无半状态）；合法请求随后仍成功；证据：App 日志 + Electron 请求历史/服务端活动 |
| C-09 | 真实设备权限与网络恢复矩阵 | F-PERM + 真机；手机持有人配合 | iOS：拒绝本地网络权限 → 连接失败/超时 → 设置中允许 → 重试；切换 Wi‑Fi/飞行模式后恢复；Android：缺明文配置/API37 未授权 → 失败 → 修正后重试；错 Token/错路径/不可达 | 失败现象与预期原因一致（如 -1009/401/404/超时/明文阻断）；不崩溃；权限/网络修正后按流程恢复成功；**不通过验收脚本修改系统设置**；证据：屏幕截图 + 日志 |
| C-10 | 边界与畸形输入健壮性 | F-GEN / F-CUSTOM | 空/超长/非法 Hex、未知 UUID、MTU 23/517 边界、非法 offset/final、重复/乱序请求、快速连接/断开、>64 KiB 帧；在 App 输入层与 WS 层分别尝试 | 非法输入在 App 层被拒绝或由服务端返回错误；进程不崩溃/不 ANR；后续正常操作可用；日志可诊断；证据：错误提示/日志 + 服务端错误记录 |

### 5.5 D 组：旧 Echo / VCI / ELM327 / ECU 回归（6 条）

| ID | 验收点 | 夹具/前置 | 操作与观察 | 通过标准 / 证据 |
| --- | --- | --- | --- | --- |
| D-01 | 旧 Echo 回归 | Echo 服务（`node simulator/server.mjs` 或 Electron 原始字节/Echo）；Android `IntegrationActivity`；iOS Demo 自填 payload/expected | Android：`IntegrationActivity --ez smoke true`，看 logcat；iOS：Echo 服务 + Swift/ObjC Demo 填请求/期望或手动收发；Electron 原始字节/Echo 模式 | Android 日志 `PASS: BLE echo matched`；iOS Demo 自填请求与回显一致并 PASS/手动回显正确；旧行为不变；证据：logcat 全文 + Demo 截图/日志 |
| D-02 | VCI 指令体项目回归 | F-VCI（`electron/project-vci-example.json`） | 用 Swift 与 ObjC Demo 分别执行 `--vci-smoke`（LAN 或模拟器）；观察 69 B / 4 fragments 写入、78 B 通知、读回/断开与 PASS；Electron 请求历史核对协议帧 | 两个 Demo 均输出 `PASS: VCI notification matched`（Swift 日志前缀 `BLE2WiFiDemo:`、ObjC 为 `BLE2WiFiObjCDemo:`）；服务端出现 protocol.request/mock.hit/protocol.response；证据：完整日志 + 服务端活动 |
| D-03 | ELM327 文本诊断回归 | F-ELM（`electron/project-elm327-example.json`） | 用 Swift Demo 执行 `--elm327-smoke`（LAN/模拟器）；核对 ATZ/ATE0/ATH1/ATRV/0100/010C/0902 VIN 分片/03/04/双 ECU/0155 读回、重连恢复 echo 与 DTC 保留 | 日志 `PASS: ELM327 diagnostics (20 exchanges, 2 sessions)`；2 次订阅/读回/重连均成功；证据：完整 trace + 服务端活动（20 次写、2 次读、32 次通知为本次实测基线） |
| D-04 | VCI ECU 诊断回归 | F-ECU（`electron/project-ecu-vci-example.json`） | 用 Swift Demo 执行 `--vci-ecu-smoke`；观察 2 个 GATT 会话、序号回绕、重试（scenario.retry）、故障码保留与读回 | 日志 `PASS: VCI ECU diagnostics (14 exchanges, 2 sessions)`；读回匹配；重连后状态恢复正确；证据：完整 trace + 服务端活动（14 写、2 读、15 通知、1 次 retry 为本次实测基线） |
| D-05 | 默认行为与旧客户端兼容 | 默认 Profile（未启用 options/descriptor/扩展广播）；旧 SDK/自定义 WS 客户端；Echo/VCI | 运行旧 Echo/VCI 流程；连接默认 Profile 检查 scan.result/discover/notification 无额外字段、默认写上限 512 B；Legacy 错误不带 gattStatus；核对仓库自动回归记录 | 旧行为与旧字段形状不变；默认 512 B 上限生效；可选能力未启用时不出现扩展字段/额外行为；证据：协议抓包/活动日志 + [protocol/ACCEPTANCE.md](../protocol/ACCEPTANCE.zh-CN.md) 的自动回归结果（标注非真机） |
| D-06 | Thinkcar 自动接入（条件适用） | 宿主 `thinkcar_ediag` EasyDiag Mock + `BLE2WiFi/Thinkcar` Pod/自动配置脚本 | 按 [ios/README.md](../ios/README.zh-CN.md#thinkcar-诊断-app-自动接入) 配置 Debug 宿主；启动桌面监听后从 Xcode Run；验证接头识别、GATT 会话、写入/通知就绪、WebSocket 恢复重连 | 仅当验收对象是该宿主时适用：宿主真实完成诊断模拟流程并留存日志/请求历史；无该宿主构建时记 **N/A / BLOCKED**，不得用 Demo 代替 |

### 5.6 E 组：真实目标 App 专项（4 条，必须全部适用项通过）

| ID | 验收点 | 夹具/前置 | 操作与观察 | 通过标准 / 证据 |
| --- | --- | --- | --- | --- |
| E-01 | 目标 App 主业务全链路 | **目标 App Debug 构建 + 目标 Profile/Pack**（非本文夹具）；真实设备；§2 登记完成 | 按目标 App 真实用户路径执行：扫描/选择设备 → 连接 → 发现 → 读取/写入 → 订阅 → 接收通知/指示 → 读回/业务校验 → 断开；与 Electron 请求历史/协议重组逐项对照 | 目标业务步骤全部成功、业务数据与协议预期一致；App UI/日志无错误；证据：真机录屏/截图 + App 日志 + Electron 请求历史/服务端活动；**只有本项及适用项通过才可签“真实目标 App 验收通过”** |
| E-02 | 目标 App 异常处理与重连 | 目标 App + 目标 Profile；C-03/C-07/C-08 场景 | 在目标 App 中复现 Token 变化/监听重启/WS 中断/服务端故障/超时；按 App 设计重连、重试、提示；检查业务状态恢复 | App 给出正确错误/重连行为，不崩溃、不假成功；重连后业务恢复；证据：日志/截图 + 服务端活动 |
| E-03 | 目标 App 权限、网络与前后台 | 目标 App；真机；手机持有人配合 | 首次本地网络权限允许/拒绝/重新允许；切后台/回前台；Wi‑Fi 切换/飞行模式恢复；Android 明文/API37 权限（如 targetSdk≥37）；检查宿主的权限提示语义 | 权限/网络变化下 App 行为符合设计，不崩溃，提示清晰，恢复后可继续；系统设置仅由持有人操作；证据：截图 + 日志 |
| E-04 | 目标 App 稳定性与回归 | 目标 App + 目标 Profile；约定时长/轮次 | 连续执行核心业务多轮/约定 30 分钟长稳；穿插断开重连、多设备（如适用）；观察崩溃/ANR/内存/日志错误与业务一致性；重跑仓库自动回归确认未破坏公共能力 | 无 S1/S2 缺陷；无崩溃/ANR/明显泄漏；业务多轮结果一致；仓库自动回归通过；证据：测试记录/性能与日志摘要 + 自动回归结果（自动回归本身标注非真机） |

> 通过标准：A/B/C/D 中适用的用例与 E 组全部通过，且每项有对应证据，才可签署“真实目标 App 验收通过”。只完成 Demo/Smoke 时，结论只能是“真实设备 Demo 预验证”，按 §7 的降级措辞书写。

---

## 6. 证据采集命令

建议为每个验收轮次建立目录 `evidence/<日期>-<平台>-<目标>/`（证据不入库或按团队策略脱敏后归档；Token/UDID/serial 属敏感信息）。每个用例至少保留：命令/操作、原始日志、关键截图或服务端请求历史。

### 6.1 通用：提交、预检、服务端

```sh
mkdir -p evidence/2026-12-23-ios/ios-vci-smoke
git rev-parse HEAD > evidence/2026-12-23-ios/git-commit.txt
git status --short > evidence/2026-12-23-ios/git-status.txt
node scripts/real-device-preflight.mjs --json > evidence/2026-12-23-ios/preflight.json 2> evidence/2026-12-23-ios/preflight.err
node scripts/real-device-preflight.mjs --target-app --bundle-id <宿主BundleID> --target ios --json > evidence/2026-12-23-ios/preflight-target.json
lsof -nP -iTCP:8765 -sTCP:LISTEN > evidence/2026-12-23-ios/port-8765.txt 2>&1 || true
```

- 服务端：Electron 请求历史（进行中记录、请求/响应、Mock 命中、协议重组、通知）截图/复制；无头服务记录启动地址/端口（Token 不写入公共归档）与 `onActivity` 日志（含来源 IP、ops、protocol.request/hit/response、notification、socket.close）。
- 确认来源 IP：手机侧连接应显示手机局域网 IP（如本次实测 `<PHONE_LAN_IP>`），不是 Mac 自身 IP（Mac 探针）或 `127.0.0.1`。
- 可选抓包：`sudo tcpdump -i en0 -s0 -w evidence/2026-12-23-ios/lan-8765.pcap tcp port 8765`（需要管理员权限；pcap 含 Bearer Token 与明文数据，仅限隔离网络并妥善保管/删除；一般用服务端活动和 App 日志即可）。
- 截图/录屏：真机界面由设备自带截图/录屏或 Xcode 调试窗口留存；模拟器可用 `xcrun simctl io booted screenshot evidence/sim.png`。

### 6.2 iOS 真机证据

```sh
# 构建
xcodebuild -version | tee evidence/ios/xcode-version.txt
swift --version > evidence/ios/swift-version.txt 2>&1; pod --version > evidence/ios/pod-version.txt
xcodebuild -workspace ios/demo/BLE2WiFiDemo.xcworkspace -scheme BLE2WiFiDemo \
  -configuration Debug -destination 'platform=iOS,id=<设备UDID>' \
  -derivedDataPath /tmp/ble2wifi-dd \
  DEVELOPMENT_TEAM=<TeamID> CODE_SIGN_STYLE=Automatic -allowProvisioningUpdates build \
  > evidence/ios/build.log 2>&1; echo "xcodebuild_exit=$?" >> evidence/ios/build.log

# 设备与签名
xcrun devicectl list devices --json-output evidence/ios/devices.json
xcrun devicectl device info details --device <CoreDeviceID或UDID> > evidence/ios/device-details.txt 2>&1
xcrun devicectl device info lockState --device <CoreDeviceID或UDID> > evidence/ios/lock-state.txt 2>&1
security find-identity -v -p codesigning > evidence/ios/signing-identities.txt 2>&1

# 产物签名
APP=/tmp/ble2wifi-dd/Build/Products/Debug-iphoneos/BLE2WiFiDemo.app
codesign -dvvv "$APP" > evidence/ios/codesign.txt 2>&1
security cms -D -i "$APP/embedded.mobileprovision" > evidence/ios/embedded-profile.plist 2>/dev/null
plutil -extract Name raw -o - evidence/ios/embedded-profile.plist > evidence/ios/profile-name.txt
plutil -extract TeamIdentifier.0 raw -o - evidence/ios/embedded-profile.plist > evidence/ios/profile-team.txt
plutil -extract ExpirationDate raw -o - evidence/ios/embedded-profile.plist > evidence/ios/profile-expiry.txt
shasum -a 256 "$APP/<可执行文件>" > evidence/ios/app-sha256.txt

# 安装 + 运行（示例：VCI smoke；--json-output 可把安装结果写文件）
xcrun devicectl device install app --device <CoreDeviceID或UDID> "$APP" > evidence/ios/install.log 2>&1
# 见 §3.3 的 launch 脚本；日志重定向到 evidence/ios/vci-smoke.log
grep -E 'BLE2WiFiDemo: |\[BLE2WiFi\]\[(WS|CENTRAL)' evidence/ios/vci-smoke.log > evidence/ios/vci-smoke-keylines.txt
grep -E 'PASS:|FAIL:' evidence/ios/vci-smoke.log
```

其他平台对照：真机安装结果以 `App installed`/`bundleID` 为准；如需确认进程退出可记录终止命令与 PID（见 §3.3）。

### 6.3 Android 证据（真机/模拟器通用，模拟器须标注）

```sh
adb version > evidence/android/adb-version.txt 2>&1
adb devices -l > evidence/android/devices.txt
adb -s <serial> shell getprop ro.product.model > evidence/android/device-model.txt
adb -s <serial> shell getprop ro.build.version.release > evidence/android/os-release.txt
adb -s <serial> shell getprop ro.build.version.sdk > evidence/android/os-sdk.txt
adb -s <serial> shell dumpsys package dev.ble2wifi.demo | grep -E 'versionName|versionCode' > evidence/android/package-version.txt
shasum -a 256 android/demo/build/outputs/apk/debug/ble2wifi-android-demo-debug.apk > evidence/android/apk-sha256.txt
adb reverse --list > evidence/android/reverse-list.txt
# 每个 smoke 前：清除旧日志、强制停止
adb logcat -c
adb shell am force-stop dev.ble2wifi.demo
# 启动（示例，见 §4.4）
adb shell am start -n dev.ble2wifi.demo/.GenericSmokeActivity --ez smoke true --es url ws://127.0.0.1:8765/ble
# 采集
adb logcat -d -v time -s BLE2WiFiDemo:I > evidence/android/generic-smoke.log
grep -E 'PASS:|FAIL:' evidence/android/generic-smoke.log
adb exec-out screencap -p > evidence/android/generic-smoke.png
# 可选录屏（30 秒）
adb shell screenrecord --time-limit 30 /sdcard/ble-demo.mp4 && adb pull /sdcard/ble-demo.mp4 evidence/android/
```

- 构建日志另行保存：`(cd android && JAVA_HOME=$(/usr/libexec/java_home -v 17) ./gradlew -p sdk publish -p demo assembleDebug) > evidence/android/build.log 2>&1`（命令按实际拆分为两步亦可）。
- Hook 生效辅助证据：Debug APK 的字节码/运行时日志 + smoke 在真机通过；仅 JVM 单测不计。

### 6.4 脱敏与证据完整性

- 分享/入库前移除 Token、Authorization 头、个人设备 UDID/serial、手机号/账号等敏感字段；例如 `sed -E 's/Bearer [A-Za-z0-9._-]+/Bearer <redacted>/g'`。pcap、embedded profile 与 devicectl JSON 按敏感内部资料处理。
- 每个用例的证据集合应能回答：**哪台设备（型号/OS/UDID）、哪个构建（commit/SHA-256/签名）、哪次运行（时间/执行人）、做了什么操作、观察到什么（日志/截图/请求历史）**。
- 若某次运行失败后重跑通过，两次日志都要保留并注明最终判定采用哪次；不得只留通过片段。

---

## 7. 通过标准、缺陷分级与结论

### 7.1 用例结果定义

| 结果 | 定义 |
| --- | --- |
| PASS | 在规定的设备/目标 App/Profile/网络条件下，观察到 §5 全部通过标准，且证据完整 |
| FAIL | 已执行，但出现错误、超时、崩溃、数据不符或通过标准不满足；需记录现象与日志 |
| BLOCKED | 前置条件缺失（无设备/无目标 App/无权限/无签名/设备锁/无人在场等），无法执行；记录具体阻塞与已尝试步骤 |
| NOT RUN | 尚未执行（计划内但未做）；不得写成 PASS |
| N/A | 经记录理由确认不适用于本次目标 App/环境（如 Thinkcar 专项用于非 Thinkcar 宿主）；不得用 N/A 规避核心用例 |

- 不允许“部分通过/默认通过/应该没问题”：每条只能是上述之一；Demo 或模拟器上的通过只能标注为“非真机预验证”或“Demo 预验证”，不计入真实目标 App 的 PASS 计数。
- 同一用例在 iOS/Android 分别记录；在不同目标设备、不同目标 App 构建上也分别记录。

### 7.2 缺陷分级

| 级别 | 例子 | 对验收的影响 |
| --- | --- | --- |
| S1 阻断 | 目标 App 崩溃/ANR、无法连接/收发、静默数据错误、权限或配置导致功能不可用、凭据泄露 | 不得通过；修复并回归 |
| S2 严重 | 某必需能力（如长写/indicate/descriptor/pair/重连）缺失或错误，但有受限的绕过路径；明显的兼容性破坏 | 不得通过；修复回归或由验收负责人书面豁免并记录限制 |
| S3 一般 | 文案/日志/非关键提示问题，不影响主流程与数据正确性 | 可带已知问题通过，但须登记、限期修复 |

### 7.3 结论选项与措辞

- **真实目标 App 验收通过**：仅当 E-01～E-04 与 A/B/C/D 中全部适用项在约定的真机 + 目标 App + 目标 Profile 上 PASS，无未关闭 S1/S2，且证据完整时使用。写明平台、设备型号/OS、目标 App 版本/构建、Profile 版本与日期。
- **部分通过 / 未通过**：列出 FAIL/BLOCKED/NOT RUN 的用例编号与原因，不用模糊措辞掩盖；S1/S2 未解决不得写“通过”。
- **真实设备 Demo 预验证通过（非真实目标 App）**：仅当仓库 Demo/Smoke 在实体设备上通过、但缺少外部真实目标 App 时使用；必须同时列出未完成的目标 App 相关项（E-01～E-04 及依赖目标 Profile 的用例为 BLOCKED/NOT RUN），并明确“不可作为真实目标 App 验收通过”。
- **BLOCKED**：列明阻塞点（例如“无 Android 实体设备”“无外部真实目标 App”“iOS 真实目标 App 未构建/未签名”）与解除条件；不得把 Demo/Smoke 或模拟器结果写成目标 App 通过。

### 7.4 签核

验收记录至少由 **执行人** 与 **验收负责人** 签字/确认；涉及真实宿主 App 时需宿主负责人确认被测构建与 Profile 版本。签字前逐项核对：§2 登记完整、证据可复现、阻塞项/缺陷已登记、结论措辞与证据层级一致。

---

## 8. 记录模板

### 8.1 验收轮次记录（复制到 issue/验收记录文档）

```markdown
# <产品/项目> 真实目标 App 真机验收记录 — <YYYY-MM-DD>

## A. 基本信息
- 工作区 commit / 分支：<commit>（工作区是否干净：<是/否/说明>）
- 日期 / 执行人 / 验收负责人 / 设备持有人：<...>
- 预检命令与证据：<node scripts/real-device-preflight.mjs --json > evidence/.../preflight.json>；摘要：<status/counts/blockers>

## B. 目标 App 与设备（§2）
- 宿主 App / Bundle ID 或 applicationId / 版本+构建号 / 构建 SHA-256：<...>
- 接入方式与变更文件：<iOS Pod/条件编译/ObjC 兼容头/Thinkcar；Android Hook/runtime/packages/configure>
- 签名（iOS Team/身份/Profile/到期/含设备 UDID；Android 签名）：<...>
- 构建变体：<Debug/Release>；目标 Profile/Pack/Legacy 项目与版本：<...>
- 设备 1：<平台/型号/OS/UDID或serial/持有人>；网络：<LAN IP/端口/USB reverse>
- 设备 2（如有）：<...>
- 是真实目标 App？<是（登记理由）/ 否（仅仓库 Demo/Smoke 预验证）>

## C. 预检摘要（非验收通过）
- status / ok / warn / fail / skip：<...>
- 阻断项：<...>；警告项：<...>
- 预检后到执行前环境变化：<端口/设备/签名等>

## D. 用例结果（§5）
| 用例 | 平台/设备 | 结果 | 关键证据 | 备注 |
| --- | --- | --- | --- | --- |
| A-01 | <iOS/Android · 设备> | <PASS/FAIL/BLOCKED/NOT RUN/N/A> | <日志/截图路径或行号> | <...> |
| ... | ... | ... | ... | ... |

汇总：PASS <n> · FAIL <n> · BLOCKED <n> · NOT RUN <n> · N/A <n>（Demo/模拟器单独统计，不计入真实目标 App PASS）

## E. 缺陷与偏差
| ID | 级别(S1/S2/S3) | 用例 | 现象与复现 | 证据 | 状态/负责人 |
| --- | --- | --- | --- | --- | --- |
| <...> | <...> | <...> | <...> | <...> | <...> |

## F. 证据索引
- 预检 JSON / 构建日志 / 签名与安装日志 / 运行日志 / 截图录屏 / 服务端活动与请求历史：<路径列表>

## G. 结论与已知边界
- 结论：<真实目标 App 验收通过 | 部分通过/未通过 | 真实设备 Demo 预验证通过（非真实目标 App） | BLOCKED>
- 未完成/阻塞项：<用例与原因、解除条件>
- 已知边界确认（§9，SMP/真实 ATT 等）：<...>

## H. 清理与签字
- 仅卸载本次安装的测试 App：<bundle/结果/时间>；未删除用户 App：<确认>
- 已停止联调服务、端口 8765 已释放：<确认>；未修改设备系统设置：<确认>
- 执行人 / 验收负责人 / 日期：<...>
```

### 8.2 单条用例记录（最小字段）

```text
用例：<A-01...>    结果：<PASS/FAIL/BLOCKED/NOT RUN/N/A>
时间：<ISO 时间>    设备：<型号 / OS / UDID 或 serial>    构建：<commit + 版本/构建号 + SHA-256>
前置：<夹具/Profile/Pack、监听地址与端口、网络方式、登录/权限状态>
操作：<实际执行步骤/命令/App 点击路径>
观察：<实际输出/值/回调/截图/服务端记录；失败时含错误码与原文>
证据：<文件路径、日志行号、URL（内部）>
备注：<由脚本终止/人工操作/重试次数等>
```

### 8.3 清理检查（每轮结束）

- 只卸载本次安装的测试 App（如 iOS `xcrun devicectl device uninstall app --device <id> dev.ble2wifi.iosdemo` 与 `dev.ble2wifi.iosobjcdemo`；Android `adb uninstall dev.ble2wifi.demo`）；**不删除任何用户 App**，不清理用户数据。
- 停止所有临时联调服务并确认端口释放：`lsof -nP -iTCP:8765 -sTCP:LISTEN`。
- 不修改手机系统设置、不关闭防火墙、不修改 Wi‑Fi/代理；若设备持有人配合调整过权限/网络，记录并恢复原状。
- 删除或脱敏含 Token 的临时脚本/日志；不在仓库提交 Token、个人 UDID 或 pcap。

---

## 9. 已知边界与不覆盖项

以下边界与 [protocol/ACCEPTANCE.md](../protocol/ACCEPTANCE.zh-CN.md)、[README.md](../README.zh-CN.md#能力边界) 一致；验收记录必须声明这些不是本次验收的通过项：

1. **只模拟 GATT Client 视角**：BLE2WiFi 模拟接入 SDK/Hook 的 App 所调用的 BLE Central/GATT 行为；不模拟原生射频/HCI/控制器、真实广告物理层、真实 RSSI 测距、真实固件/服务端业务、HID/ANCS/音频/系统服务、后台扫描。
2. **SMP/配对/绑定**：不模拟真实 SMP 配对、链路加密、系统配对弹窗、系统级 bond；`pairing:'required'`/`pair` 是应用层门禁模拟，SDK 自动 pair+retry 只解决 Mock 的 `Link is not paired`（文本或 0x05）；Android bond 广播通过 BONDING/BONDED + Hook receiver 代理近似，非系统真实 bond 广播（API 35 标准 action 被 protected-broadcast 拒绝时走 app-private action 还原）。
3. **真实 ATT MTU 与长写**：不做真实 ATT MTU 交换、GATT prepare/execute 分段；分片是应用层 `offset/final`（单值总上限 ≤8192 B，默认 512 B），Android `requestMtu` 映射 Mock 的 `mtu.request` 并更新该 link 分片阈值；iOS 无公开 ATT MTU 请求 API，使用 connect/已知 MTU 自动分片；Legacy 固定 512 B。
4. **iOS 能力边界**：仅替换显式接入的 CoreBluetooth 调用；未导入兼容头的 ObjC 文件、预编译 SDK/闭源库、未接入的原生蓝牙代码不会切换；Release 不链接桥接；不包含完整 CoreBluetooth API；RSSI 取最近扫描值；included services 恒为空；`didModifyServices` 仅声明；appearance 未暴露；后台扫描/后台连接不支持；WS 断线后需重建 manager/会话。
5. **Android 能力边界**：Hook 仅覆盖 `BluetoothAdapter.getDefaultAdapter()` 与 `getSystemService(BluetoothManager.class)`；不处理字符串形式 `getSystemService`、反射、预编译依赖；仅 Debug 接入；`appearance`/raw manufacturer 为 Mock 自有扩展（android.jar 无标准方法）；未覆盖所有 Android 版本与厂商 ROM；Android 12+ 蓝牙运行时权限由宿主申请；API 37+ 局域网权限由宿主请求 `ACCESS_LOCAL_NETWORK`；后台 BLE 不支持。
6. **权限/网络环境**：iOS 14+ 本地网络隐私权限由系统与用户决定；模拟器不执行该权限检查，真机结果不能由模拟器替代；ATS 不是 BLE2WiFi `ws://` 的阻塞项（宿主自己的明文 HTTP 仍需自行处理）；LAN 模式为明文 `ws://` + Bearer Token，Token 不加密，仅限隔离调试网络；同一地址/端口重新监听沿用 Token，退出/切换后变化；只能访问所选局域网网卡地址。
7. **Legacy / 真实硬件**：Echo、VCI 指令体、ELM327、VCI ECU、Thinkcar 示例均为仓库合成数据/示例配置；不等于真实车辆 ECU、真实 VCI 固件或用户指定项目协议；Legacy 错误仍为字符串 `error`，不发送 `gattStatus`；Thinkcar 自动接入只验证显式接入的宿主子规格；真实硬件协议一致性需另行在真实设备上对照。
8. **多设备/UI 边界**：一次运行可模拟多台通用设备（设备库/`serve-profile` 多 `--profile`/server `devices`），单 socket 可多 GATT link（同一设备上限 16）；多设备模式下手动通知 UI 禁用（后端按 link 路由可用）；设备库运行锁对非首台仅后端拦截、未全部置灰；Windows/Linux 原生 e2e 未验证；没有图形化行为编辑器。
9. **真实目标 App 的接入自检**：预检脚本不能识别外部目标 App、不能验证其业务代码/签名/权限处理是否正确；App 内部是否还有绕过 SDK 的原生 BLE 调用、预编译闭源库或特殊生命周期逻辑，需要宿主开发共同确认。本手册的 E 组与 §2 登记不可省略。
10. **本轮环境的额外限制**：无 Android 实体设备、无外部真实目标 App；iOS 仅完成仓库 Demo 真机验证，没有目标 App 真机验证；详见 [real-device-acceptance-results.md](real-device-acceptance-results.zh-CN.md)。即使未来补齐环境，本手册也要求按 §8 重新记录，不能沿用旧轮次结果。

---

## 10. 附录

### 10.1 夹具与期望 PASS 速查

| 夹具 | 启动/构建 | 自动验证入口 | 期望结果 |
| --- | --- | --- | --- |
| Echo | `node simulator/server.mjs` 或 Electron 原始字节/Echo | Android `IntegrationActivity --ez smoke true`；iOS Demo 自填 hex | Android `PASS: BLE echo matched`；iOS 手动校验 |
| F-VCI | `electron/project-vci-example.json` | Swift/ObjC Demo `--vci-smoke`；仓库自动测试 | `PASS: VCI notification matched` |
| F-ELM | `electron/project-elm327-example.json` | Swift Demo `--elm327-smoke`；`npm --prefix simulator run test:ios:simulator` | `PASS: ELM327 diagnostics (20 exchanges, 2 sessions)` |
| F-ECU | `electron/project-ecu-vci-example.json` | Swift Demo `--vci-ecu-smoke`；同上 | `PASS: VCI ECU diagnostics (14 exchanges, 2 sessions)` |
| F-GEN | `node simulator/fixtures/serve-generic-sdk.mjs` | Android `GenericSmokeActivity --ez smoke true`；Swift SDK 集成 | `PASS: Android generic SDK smoke (41 checks)`；Swift 通用测试通过 |
| F-STATUS | `node android/demo/p0-gatt-status-fixture.mjs`（8766） | Android `GattStatusSmokeActivity --ez smoke true --es url ws://127.0.0.1:8766/ble` | `PASS: Android GATT status smoke (9 checks)` |
| F-CUSTOM | `examples/custom-device/device-profile.json` | `npm run example:custom-device`（14 checks）；Electron 导入/设备库 | 14 checks PASS；手动/目标 App 按 §5 |
| F-HR | Electron 内置 `Heart Rate Band (Standard GATT)` | 通用设备模拟页面/手动用例 | 通知/写规则/读值符合 README |

### 10.2 仓库自动回归（非真机证据，用于回归而非真机通过）

以下命令的结果记录在 [protocol/ACCEPTANCE.md](../protocol/ACCEPTANCE.zh-CN.md) 与各包 README；它们**不是**真实设备或真实目标 App 的验收证据：

```sh
npm --prefix simulator test                         # 模拟器核心/协议/DSL/多设备/CLI/Schema
npm --prefix electron test                          # Electron 业务/设备库/真实 WS/多设备
npm --prefix electron run test:ui                   # Playwright UI + 原生 Electron e2e
npm --prefix simulator run test:ios                 # macOS Swift SDK 集成（非真机）
npm --prefix simulator run test:ios:simulator -- <booted 模拟器 UDID>   # iOS 模拟器 Demo（非真机）
npm run example:custom-device                       # 示例 Profile WS 冒烟（14 checks）
npm run check                                       # JS 语法 + ESLint
npm run check:tests                                 # 上面 + node --test
```

CLI 输出默认英文；中文消息需加 `--lang zh-CN` 或设置 `BLE2WIFI_LANG=zh-CN`。断言中文的既有测试在内部显式设置了 `BLE2WIFI_LANG=zh-CN`（`scripts/test-locale.mjs`、`simulator/test-locale.mjs`、`electron/test-locale.mjs`）。

Android 侧自动 smoke 命令见 §4.4（真机/模拟器同命令），结果会因 fixture 状态/设备而异；真机运行结果写入 §8 记录。

### 10.3 相关文档

- [真实设备实测记录（2026-12-23）](real-device-acceptance-results.zh-CN.md)
- [测试与验收（自动测试与边界）](../protocol/ACCEPTANCE.zh-CN.md)
- [iOS SDK 与集成 Demo](../ios/README.zh-CN.md) / [iOS Demo 联调](../ios/demo/README.zh-CN.md)
- [Android SDK 与集成 Demo](../android/README.zh-CN.md)
- [WebSocket 协议 v1](../protocol/README.zh-CN.md) / [DeviceProfile v3](device-profile-v3.zh-CN.md) / [自定义协议教程](custom-protocol-guide.zh-CN.md)
- [预检脚本](../scripts/real-device-preflight.mjs)
