# iOS SDK 与集成 Demo

## 运行 Demo

需要 Xcode、CocoaPods 和 iOS 模拟器。先启动 [Electron 联调台](../electron/README.md)，然后从仓库根目录执行：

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

两个 App 可以同时安装。打开后使用 **设备 → 收发 → 日志** 搜索连接、发现特征、收发数据并查看日志。参见 [Demo 联调说明](demo/README.md)。

默认端点是 `ws://127.0.0.1:8765/ble`。自动验收可通过命令行运行，按照启动参数选择自填 VCI、ELM327 或 VCI ECU 场景。

Electron 推荐导入并启用 `electron/project-vci-example.json`，使用 **项目指令体模拟**。PC 端 Req / Ans 编辑有效载荷并自动封装；App Demo 输入完整请求及响应，SDK 透传。具体配置见[指令体项目协议](../protocol/PROJECTS.md)。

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

模拟器使用 `ws://127.0.0.1:8765/ble`，不受系统局域网策略影响；**真机通过局域网连接电脑时，宿主 App 必须额外配置 Info.plist**，否则会被系统直接拒绝，表现为“一直配不上网”。

1. 手机与 Mac 连同一个 Wi‑Fi，不要使用访客网络或开启了客户端隔离的 AP；Mac 防火墙需允许入站连接（系统设置 → 网络 → 防火墙），测试时可临时关闭防火墙排除干扰。VPN、代理或“私有 Wi‑Fi 地址”导致网段不一致时同样连不通。
2. 在 Electron 选择 Mac 的**局域网网卡**启动监听，把显示的 `ws://<Mac IP>:8765/ble` 和本次 Bearer Token 填入 Demo 或宿主。每次启动监听 Token 都会变化。地址省略 `ws://` 或 `/ble` 也可以，SDK 会补全；局域网明文需要 `allowInsecure: true`。
3. iOS 14+ 首次访问局域网会弹出“本地网络”权限，必须允许。误点拒绝后到 设置 → 隐私与安全性 → 本地网络 重新打开。SDK 已启用 `waitsForConnectivity`，权限弹窗期间连接会等待用户选择而不是立即失败。
4. 自 iOS 17 起 ATS 默认拒绝连接裸 IP，仅配置 `NSAllowsLocalNetworking` 不够：必须把 LAN 地址或私网 CIDR 加入 `NSExceptionDomains` 并允许不安全 HTTP 加载，否则 `ws://` 会报 `-1022`。CocoaPods 无法替宿主添加这些键，接入方需把以下内容合并进宿主 App 的 Info.plist（Demo 的 [Info.plist](demo/Info.plist) 已包含）：

```xml
<key>NSLocalNetworkUsageDescription</key>
<string>Connect to the BLE2WiFi desktop simulator on the local network.</string>
<key>NSAppTransportSecurity</key>
<dict>
    <key>NSAllowsLocalNetworking</key><true/>
    <key>NSExceptionDomains</key>
    <dict>
        <key>10.0.0.0/8</key><dict><key>NSExceptionAllowsInsecureHTTPLoads</key><true/></dict>
        <key>169.254.0.0/16</key><dict><key>NSExceptionAllowsInsecureHTTPLoads</key><true/></dict>
        <key>172.16.0.0/12</key><dict><key>NSExceptionAllowsInsecureHTTPLoads</key><true/></dict>
        <key>192.168.0.0/16</key><dict><key>NSExceptionAllowsInsecureHTTPLoads</key><true/></dict>
    </dict>
</dict>
```

使用受信证书的 `wss://` 且证书包含该地址时不需要上述例外，发布版本应优先使用 `wss://`。Debug 构建会在控制台提示缺失的 `NSLocalNetworkUsageDescription` 或 ATS 例外，连接失败时也会给出对应原因：`-1022` 为 ATS 拦截、`-1009` 为本地网络权限或不可达、HTTP 401 为 Token 不匹配、HTTP 404 为路径不是 `/ble`。Token 不提供加密，仅在隔离的调试网络使用。

## Thinkcar 诊断 App 自动接入

宿主启用了 `use_frameworks!` 时，在 App target 内加入一条 Pod 声明并执行 `pod install`。路径按宿主 Podfile 的位置填写。

```ruby
pod 'BLE2WiFi/Thinkcar', :path => '../ble2wifi/ios/sdk', :configurations => ['Debug']
```

用生成的 workspace 打开宿主。在 Xcode 的 **Edit Scheme → Run → Arguments → Environment Variables** 中配置以下变量。重新启动 App 后生效。

| 变量 | 用途 |
| --- | --- |
| `BLE2WIFI_MODE` | `mock` 启用诊断模拟。默认使用原生 CoreBluetooth。 |
| `BLE2WIFI_URL` | 默认为 `ws://127.0.0.1:8765/ble`，适合同机 iOS 模拟器。真机填写可访问的桌面地址或 `wss://` 地址。 |
| `BLE2WIFI_TOKEN` | 桌面监听要求 Bearer Token 时填写该次监听生成的值。 |
| `BLE2WIFI_ALLOW_INSECURE` | 使用局域网明文 `ws://` 时填写 `1`。本机 `ws://` 和使用受信证书的 `wss://` 无需填写。 |

Thinkcar 子规格由 Debug App 自动加载，接管 `NTBluetoothManager` 的诊断 GATT 会话。写入和通知特征就绪后才报告连接成功。WebSocket 恢复时会重新建立 GATT 会话并订阅。真蓝牙与 Mock 的选择在启动时生效，固件修复的独立 `FEBluetoothSDK`、DFU 和经典蓝牙配件属于其他链路。

在桌面端导入 [Thinkcar 虚拟接头示例](../electron/project-thinkcar-example.json)，选择与诊断产品相符的 Tcar 或 WeiXin 分组，启用 Mock 并启动「项目指令体模拟」。将外设名称和 `21 03` 应答里的序列号设成 App 选择的接头序列号。示例中的固件版本、随机数和 CAN 应答是固定测试数据。需要跑指定车型时，按实际会话补齐 Req/Ans。

联调 Audi V29.00 时，在一级分组的「项目与协议设置」启用「Thinkcar 接头模拟」，可动态处理 License、诊断文件、功能随机数和 DLicense，详见 [桌面端配置](../electron/README.md)。如果 App 已收到 `61 18 02 00`，却在发送 `21 17` 前因 `__strcat_chk` 退出，应修复宿主 `PadIIRsa2.m` 的 255 字节路径数组：模拟器沙盒路径加上车型文件名可能超限，需要有边界检查的路径拼接。这一步发生在宿主读取文件时，桌面回包无法修复。

## 手动接入其他宿主

SDK 支持 iOS 13+。[Demo Podfile](demo/Podfile) 使用 `use_frameworks!`，仅在 Debug 链接桥接库。宿主项目使用相对于自身 Podfile 的 `ios/sdk/` 路径：

```ruby
pod 'BLE2WiFi', :path => '../ble2wifi/ios/sdk', :configurations => ['Debug']
```

执行 `pod install`，用生成的 `.xcworkspace` 打开项目。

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

两种语言都只切换宿主明确接入的 BLE 调用；两套 Demo 的 Release 不链接桥接库，使用系统 CoreBluetooth。**仅添加 Pod 不会自动接管任意 App 的蓝牙调用**：显式使用 `CoreBluetooth.*` 的 Swift 代码、没有导入兼容头的 Objective-C 文件和预编译 SDK 不会切换到 WS。目前覆盖 BLE Central 的扫描、连接、服务与特征发现、读写、通知和断开，不包含配对、后台扫描或完整 CoreBluetooth API。WS 断线后需重新创建 manager 开启新会话。发布 Pod 前需填写真实仓库和许可信息。

## SDK 自测

在 `ios/sdk/` 运行 `pod lib lint --allow-warnings --skip-tests` 验证 Pod 构建。模拟器服务运行时执行 `BLE2WIFI_TEST_URL=ws://127.0.0.1:8765/ble swift test` 验证回环。

在 macOS 的 `simulator/` 运行 `npm run test:ios`，会自动启动临时 Echo 和 VCI 指令体项目，执行 SDK 的原始字节与完整帧收发测试，并关闭临时服务。
