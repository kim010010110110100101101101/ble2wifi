# iOS SDK 与集成 Demo

> [English](README.md) | **简体中文**

## 运行 Demo

需要 Xcode、CocoaPods 和 iOS 模拟器。先启动 [Electron 联调台](../electron/README.zh-CN.md)，然后从仓库根目录执行：

```sh
cd ios/demo
pod install
open BLE2WiFiDemo.xcworkspace
```

在同一个 workspace 中任选一个 scheme，以 Debug 构建并运行：

| Scheme | BLE 调用实现 | Bundle ID |
| --- | --- | --- |
| `BLE2WiFiDemo` | Swift（[VCIRun.swift](demo/BLE2WiFiDemo/VCIRun.swift)） | `dev.ble2wifi.iosdemo` |
| `BLE2WiFiObjCDemo` | Objective-C（[ObjCVCIRun.m](demo/BLE2WiFiObjCDemo/ObjCVCIRun.m)） | `dev.ble2wifi.iosobjcdemo` |

两个 App 可以同时安装。打开后使用 **设备 → 收发 → 日志** 搜索连接、发现特征、收发数据并查看日志。界面默认英文，导航栏 **语言** 按钮可选择 English、简体中文或跟随系统，详见 [界面语言](demo/README.zh-CN.md#界面语言)。参见 [Demo 联调说明](demo/README.zh-CN.md)。

默认端点是 `ws://127.0.0.1:8765/ble`。自动验收可通过命令行运行，按照启动参数选择自填 VCI、ELM327 或 VCI ECU 场景。

Electron 推荐导入并启用 `electron/project-vci-example.json`，使用 **项目指令体模拟**。PC 端 Req / Ans 编辑有效载荷并自动封装；App Demo 输入完整请求及响应，SDK 透传。具体配置见[指令体项目协议](../protocol/PROJECTS.zh-CN.md)。

Electron 启动 VCI 指令体项目监听后，可从仓库根目录触发已安装的 Debug Demo。

```sh
export SIMCTL_CHILD_BLE2WIFI_DEMO_PAYLOAD="$(sed -n '1p' ios/demo/vci-smoke.txt)"
export SIMCTL_CHILD_BLE2WIFI_DEMO_EXPECTED="$(sed -n '2p' ios/demo/vci-smoke.txt)"
xcrun simctl launch --terminate-running-process booted dev.ble2wifi.iosdemo --vci-smoke
xcrun simctl spawn booted log show --last 1m --predicate 'eventMessage CONTAINS "BLE2WiFiDemo:"'
xcrun simctl launch --terminate-running-process booted dev.ble2wifi.iosobjcdemo --vci-smoke
xcrun simctl spawn booted log show --last 1m --predicate 'eventMessage CONTAINS "BLE2WiFiObjCDemo:"'
```

自定义自动联调地址、Token、写入值和期望值分别使用 `SIMCTL_CHILD_BLE2WIFI_DEMO_URL`、`SIMCTL_CHILD_BLE2WIFI_DEMO_TOKEN`、`SIMCTL_CHILD_BLE2WIFI_DEMO_PAYLOAD` 和 `SIMCTL_CHILD_BLE2WIFI_DEMO_EXPECTED`。要验证失败路径，可指定未监听的端口（如 `ws://127.0.0.1:1/ble`），然后查看日志中的 `FAIL`。

## 真机与局域网联调

模拟器使用 `ws://127.0.0.1:8765/ble` 时不受系统权限影响；**真机通过局域网连接电脑时，真正的系统级门槛是 iOS 14+ 的“本地网络”隐私权限**。宿主 App 的 Info.plist 缺少声明时不会弹窗，连接会被静默拒绝，表现为“一直配不上网”。

1. 手机与 Mac 连同一个 Wi‑Fi，不要使用访客网络或开启了客户端隔离的 AP；Mac 防火墙需允许入站连接（系统设置 → 网络 → 防火墙），测试时可临时关闭防火墙排除干扰。VPN、代理或不同 VLAN 导致网段不一致时同样连不通。
2. 在 Electron 选择 Mac 的**局域网网卡**启动监听，把显示的 `ws://<Mac IP>:8765/ble` 和 Bearer Token 填入 Demo 或宿主。同一次 BLE2WiFi 运行中，在同一地址和端口重新监听会沿用 Token。退出 BLE2WiFi 或切换监听地址、端口后，更新真机配置。选择「本机 · 127.0.0.1」时，iPhone 无法访问 Mac 的监听。可以省略 `ws://` 或 `/ble`，SDK 会补全。局域网明文需要 `allowInsecure: true`（Thinkcar 用 `BLE2WIFI_ALLOW_INSECURE=1`）。
3. **宿主 App 的 Info.plist 必须包含 `NSLocalNetworkUsageDescription`**（CocoaPods 无法替宿主添加），否则 iOS 14+ 无法弹出授权框并直接拒绝。Demo 的 [Info.plist](demo/Info.plist) 已包含，宿主接入时需合并：

```xml
<key>NSLocalNetworkUsageDescription</key>
<string>Connect to the BLE2WiFi desktop simulator on the local network.</string>
```

首次连接会弹出“本地网络”权限，必须允许；误点拒绝后到 设置 → 隐私与安全性 → 本地网络 重新打开。SDK 已启用 `waitsForConnectivity`，弹窗期间连接会等待而不是立即失败。

4. **ATS 不是本链路的阻塞项**：经 iOS 26.3 模拟器实测（模拟器执行 ATS，但不执行本地网络权限），即使完全删除 `NSAppTransportSecurity`，`ws://` 直连局域网 IP 仍可正常收发；`ws://` WebSocket 请求不受 ATS 限制，因此**无需**为 BLE2WiFi 添加 ATS 例外。Demo 的 Info.plist 仍保留私网 CIDR 例外作为防御（见 [Info.plist](demo/Info.plist)）；只有当宿主自己的其他明文 HTTP 请求报 `-1022` 时才需要补充类似配置。

连接失败时 Debug 日志会给出对应原因：`-1009` 通常是本地网络权限未开或地址不可达，`-1004/-1001` 检查网段、防火墙和监听接口，HTTP 401 为 Token 不匹配，HTTP 404 为路径不是 `/ble`。Token 不提供加密，仅在隔离的调试网络使用。

## Thinkcar 诊断 App 自动接入

宿主启用了 `use_frameworks!` 时，在 App target 内加入一条 Pod 声明并执行 `pod install`。路径按宿主 Podfile 的位置填写。

```ruby
pod 'BLE2WiFi/Thinkcar', :path => '../ble2wifi/ios/sdk', :configurations => ['Debug']
```

`thinkcar_ediag` 的 **EasyDiag Mock** Scheme 已启用自动配置。先在桌面端的正式 Mock 库启动监听，再在 Xcode 选中该 Scheme 并点击 **Run**。Debug 构建会从当前 macOS 用户的应用数据目录读取当前监听的地址与凭据，写入本地构建的 Debug 包。BLE2WiFi 退出后重新打开，或监听地址、端口变更后，再点一次 **Run** 即可更新。iPhone 真机使用局域网监听，模拟器也可以使用本机监听。

其他 Thinkcar 宿主可在 App target 的 Resources 之后添加一个每次执行的 Run Script 阶段，用 `/bin/sh` 执行本库的 `ios/sdk/scripts/prepare-xcode-listener.sh`，再在 Scheme 的 **Edit Scheme → Run → Arguments → Environment Variables** 启用 `BLE2WIFI_MODE=mock`、`BLE2WIFI_AUTO_CONFIG=1`，使用局域网明文时同时启用 `BLE2WIFI_ALLOW_INSECURE=1`。凭据随本次桌面监听更新，带有此文件的 Debug 包限本地联调用。Release 构建与 Xcode Archive 省略此文件。

需要手动指定地址时，可在 Scheme 中配置以下变量。显式的地址或凭据优先于自动配置。

| 变量 | 用途 |
| --- | --- |
| `BLE2WIFI_MODE` | `mock` 启用诊断模拟。默认使用原生 CoreBluetooth。 |
| `BLE2WIFI_URL` | 默认为 `ws://127.0.0.1:8765/ble`，适合同机 iOS 模拟器。真机填写可访问的桌面地址或 `wss://` 地址。 |
| `BLE2WIFI_TOKEN` | 桌面监听要求 Bearer Token 时填写该次监听生成的值。 |
| `BLE2WIFI_ALLOW_INSECURE` | 使用局域网明文 `ws://` 时填写 `1`。本机 `ws://` 和使用受信证书的 `wss://` 无需填写。 |

变量默认从进程环境读取（从 Xcode Run 启动时生效）。为了让**不从 Xcode 启动**的 Debug 包（例如直接点击桌面图标打开）也能启用模拟，同一组键也可写入宿主 Debug 配置的 Info.plist：`BLE2WIFI_MODE`、`BLE2WIFI_URL`、`BLE2WIFI_TOKEN`、`BLE2WIFI_ALLOW_INSECURE`，进程环境变量优先。Token 每次桌面监听都会变化，改 Info.plist 需要重新构建，因此更推荐宿主在 Debug 启动代码中直接调用：

```objc
#import <BLE2WiFi/ThinkcarRuntime.h>

// 在主线程创建 NTBluetoothManager 之前调用。监听地址或 Token 变化后可再次调用。
BOOL ok = BLE2WiFiInstallThinkcarMock([NSURL URLWithString:@"ws://192.168.1.20:8765/ble"],
                                      token, YES /* allowInsecure: 局域网明文 */);
```

`BLE2WiFiInstallThinkcarMock` 失败时返回 `NO` 并打印原因（URL 无效、明文未允许等），宿主可据此提示；重复调用只更新地址与 Token，不会重复替换中央管理器实现。

Thinkcar 子规格由 Debug App 自动加载，接管 `NTBluetoothManager` 的诊断 GATT 会话。写入和通知特征就绪后才报告连接成功。WebSocket 恢复时会重新建立 GATT 会话并订阅。真蓝牙与 Mock 的选择在启动时生效，固件修复的独立 `FEBluetoothSDK`、DFU 和经典蓝牙配件属于其他链路。

在桌面端导入 [Thinkcar 虚拟接头示例](../electron/project-thinkcar-example.json)，选择与诊断产品相符的 Tcar 或 WeiXin 分组，启用 Mock 并启动「项目指令体模拟」。将外设名称和 `21 03` 应答里的序列号设成 App 选择的接头序列号。示例中的固件版本、随机数和 CAN 应答是固定测试数据。需要跑指定车型时，按实际会话补齐 Req/Ans。

联调 Audi V29.00 时，在一级分组的「项目与协议设置」启用「Thinkcar 接头模拟」，可动态处理 License、诊断文件、功能随机数和 DLicense，详见 [桌面端配置](../electron/README.zh-CN.md)。如果 App 已收到 `61 18 02 00`，却在发送 `21 17` 前因 `__strcat_chk` 退出，应修复宿主 `PadIIRsa2.m` 的 255 字节路径数组：模拟器沙盒路径加上车型文件名可能超限，需要有边界检查的路径拼接。这一步发生在宿主读取文件时，桌面回包无法修复。

## 手动接入其他宿主

SDK 支持 iOS 13+。[Demo Podfile](demo/Podfile) 使用 `use_frameworks!`，仅在 Debug 链接桥接库。宿主项目使用相对于自身 Podfile 的 `ios/sdk/` 路径：

```ruby
pod 'BLE2WiFi', :path => '../ble2wifi/ios/sdk', :configurations => ['Debug']
```

执行 `pod install`，用生成的 `.xcworkspace` 打开项目。

也可从 git tag 直装（仓库根提供 `BLE2WiFi.podspec` 符号链接；`v0.1.1` 已用干净临时 Podfile 实测 `pod install` 成功；最小 locale 下需先设 `LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8`）：

```ruby
pod 'BLE2WiFi', :git => 'https://github.com/kim010010110110100101101101/ble2wifi.git', :tag => 'v0.1.1', :configurations => ['Debug']
# 或显式指定子目录 podspec：
# pod 'BLE2WiFi', :git => 'https://github.com/kim010010110110100101101101/ble2wifi.git', :tag => 'v0.1.1',
#     :podspec => 'ios/sdk/BLE2WiFi.podspec', :configurations => ['Debug']
```

通过 CocoaPods trunk 发布后可直接 `pod 'BLE2WiFi', '~> 0.1'`（当前尚未实际发布）。

### Swift

在宿主 Debug 的 `SWIFT_ACTIVE_COMPILATION_CONDITIONS` 增加 `BLE2WIFI`，在使用 BLE 类型的 Swift 文件中按配置选择导入：

```swift
#if BLE2WIFI
import BLE2WiFi
#else
import CoreBluetooth
#endif
```

Debug 下先调用 `try BLE2WiFiConfiguration.configure(url: url)`，再创建 `CBCentralManager`。仅在本地调试需要使用 `ws://` 时传入 `allowInsecure: true`。

### Objective-C

在宿主 Debug 的 `GCC_PREPROCESSOR_DEFINITIONS` 增加 `BLE2WIFI=1`。参考 Demo 的 [BLEMode.h](demo/BLE2WiFiObjCDemo/BLEMode.h)，在调用 BLE 的宿主源文件中导入此兼容头，替换对应的 CoreBluetooth 类型和 delegate 协议。Debug 先调用 `+[BLE2WiFiBridge configureWithURL:bearerToken:allowInsecure:error:]`，配置成功后创建 `CBCentralManager`。请在需要切换蓝牙实现的源文件中导入兼容头。[ObjCVCIRun.m](demo/BLE2WiFiObjCDemo/ObjCVCIRun.m)

### 接入边界

两种语言都只切换宿主明确接入的 BLE 调用；两套 Demo 的 Release 不链接桥接库，使用系统 CoreBluetooth。**仅添加 Pod 不会自动接管任意 App 的蓝牙调用**：显式使用 `CoreBluetooth.*` 的 Swift 代码、没有导入兼容头的 Objective-C 文件和预编译 SDK 不会切换到 WS。目前覆盖 BLE Central 的扫描、连接、服务与特征发现、读写、通知、断开、配对门禁与显式 pair（自动 pair 重试）；不包含后台扫描或完整 CoreBluetooth API。WS 断线后需重新创建 manager 开启新会话。发布 Pod 前需填写真实仓库和许可信息。

## SDK 自测

在 `ios/sdk/` 运行 `pod lib lint --allow-warnings --skip-tests` 验证 Pod 构建。模拟器服务运行时执行 `BLE2WIFI_TEST_URL=ws://127.0.0.1:8765/ble swift test` 验证回环。

在 macOS 的 `simulator/` 运行 `npm run test:ios`，会自动启动临时 Echo、VCI 指令体项目与通用 fixture，执行旧 SDK 测试与通用设备端到端测试（共 13 项：Echo 6 + P0 3 + P1 3 + 通用 1），并关闭临时服务。

Round 3 新增 iOS API：`readRSSI()`、`discoverIncludedServices`、`retrievePeripherals(withIdentifiers:)`、`retrieveConnectedPeripherals(withServices:)` 及对应 delegate selector；显式 `pair()/pair(completion:)/isPaired/didCompletePairing`；`BLE2WiFiError.gattStatus`；MTU 已知时 `writeValue` 自动按 `offset/final` 分片（withResponse 仅最终回调）。未做真实 ATT MTU 请求（CoreBluetooth 无公开 API）；RSSI 取最近扫描值，includedServices 恒空，didModifyServices 仅声明。

传输健壮性：单个 WS 请求 8 秒超时只失败该请求（不关闭 WebSocket，也不影响其他 link/排队请求）；只有传输断开才调用 `fail` 清理会话，并在启用 `BLE2WiFiReconnect` 时按退避重连。ObjC 兼容头 `BLEMode.h` 已包含 `CBDescriptor` 映射。
