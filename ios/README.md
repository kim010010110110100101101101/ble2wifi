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

默认端点是 `ws://127.0.0.1:8765/ble`。自动验收可通过命令行运行，按照启动参数选择自填 VCI、ELM327、VCI ECU 或 TC 日志场景。

Electron 推荐导入并启用 `electron/project-vci-example.json`，使用 **项目指令体模拟**。PC 端 Req / Ans 编辑有效载荷并自动封装；App Demo 输入完整请求及响应，SDK 透传。具体配置见[指令体项目协议](../protocol/PROJECTS.md)。

Electron 导入合成 VCI 日志并启动监听后，可从仓库根目录触发已安装的 Debug Demo。

```sh
export SIMCTL_CHILD_BLE2WIFI_DEMO_PAYLOAD="$(sed -n '1p' ios/demo/vci-smoke.txt)"
export SIMCTL_CHILD_BLE2WIFI_DEMO_EXPECTED="$(sed -n '2p' ios/demo/vci-smoke.txt)"
xcrun simctl launch --terminate-running-process booted dev.ble2wifi.iosdemo --vci-smoke
xcrun simctl spawn booted log show --last 1m --predicate 'eventMessage CONTAINS "BLE2WiFiDemo:"'
xcrun simctl launch --terminate-running-process booted dev.ble2wifi.iosobjcdemo --vci-smoke
xcrun simctl spawn booted log show --last 1m --predicate 'eventMessage CONTAINS "BLE2WiFiObjCDemo:"'
```

自定义自动联调地址、Token、写入值和期望值分别使用 `SIMCTL_CHILD_BLE2WIFI_DEMO_URL`、`SIMCTL_CHILD_BLE2WIFI_DEMO_TOKEN`、`SIMCTL_CHILD_BLE2WIFI_DEMO_PAYLOAD` 和 `SIMCTL_CHILD_BLE2WIFI_DEMO_EXPECTED`。要验证失败路径，可指定未监听的端口（如 `ws://127.0.0.1:1/ble`），然后查看日志中的 `FAIL`。

## 宿主 App 接入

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
