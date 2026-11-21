# iOS SDK 与集成 Demo

## 运行 Demo

需要 Xcode、CocoaPods 和 iOS 模拟器。先启动 [Electron 联调台](../electron/README.md) 或 [独立 WS 模拟器](../README.md#运行测试)，然后从仓库根目录执行：

```sh
cd ios/demo
pod install
open BLE2WiFiDemo.xcworkspace
```

在同一个 workspace 中任选一个 scheme，以 Debug 构建并运行：

| Scheme | BLE 调用实现 | Bundle ID |
| --- | --- | --- |
| `BLE2WiFiDemo` | Swift：[EchoRun.swift](demo/BLE2WiFiDemo/EchoRun.swift) | `dev.ble2wifi.iosdemo` |
| `BLE2WiFiObjCDemo` | Objective-C：[ObjCEchoRun.m](demo/BLE2WiFiObjCDemo/ObjCEchoRun.m) | `dev.ble2wifi.iosobjcdemo` |

两个 App 可以同时安装。默认端点是 `ws://127.0.0.1:8765/ble`；点击 **Run BLE test** 后，App 会扫描并连接外设、发现 `FFF0` / `FFF1`、订阅通知、写入和读回。确认写入成功、通知和读回字节均匹配且正常断开后，才显示 `PASS`。连接未监听的端口应显示 `FAIL`。真机通过 Electron 的 LAN 接口连接时，填写桌面端显示的地址和复制出的 Bearer Token，并允许 Demo 访问本地网络。

**Expected response (optional)** 留空时验证原样回显。启用 [Electron Mock 示例](../electron/README.md#mock-规则) 后，可以写入 `GET_STATUS`，期望值填 `{"online":true,"battery":86}`，成功时显示 `PASS: BLE response matched`。

已安装 Demo 可通过命令触发同一测试：

```sh
xcrun simctl launch --terminate-running-process booted dev.ble2wifi.iosdemo --smoke
xcrun simctl spawn booted log show --last 1m --predicate 'eventMessage CONTAINS "BLE2WiFiDemo:"'
xcrun simctl launch --terminate-running-process booted dev.ble2wifi.iosobjcdemo --smoke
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

在宿主 Debug 的 `GCC_PREPROCESSOR_DEFINITIONS` 增加 `BLE2WIFI=1`。参考 Demo 的 [BLEMode.h](demo/BLE2WiFiObjCDemo/BLEMode.h)，在调用 BLE 的宿主源文件中导入此兼容头，替换对应的 CoreBluetooth 类型和 delegate 协议。启动顺序示例见 [ObjCEchoRun.m](demo/BLE2WiFiObjCDemo/ObjCEchoRun.m)：先在 Debug 调用 `+[BLE2WiFiBridge configureWithURL:bearerToken:allowInsecure:error:]`，配置成功后再调用 `[[CBCentralManager alloc] initWithDelegate:self queue:dispatch_get_main_queue()]`。不要把兼容头放到全局预编译头中。

### 接入边界

两种语言都只切换宿主明确接入的 BLE 调用；两套 Demo 的 Release 不链接桥接库，使用系统 CoreBluetooth。**仅添加 Pod 不会自动接管任意 App 的蓝牙调用**：显式使用 `CoreBluetooth.*` 的 Swift 代码、没有导入兼容头的 Objective-C 文件和预编译 SDK 不会切换到 WS。目前覆盖 BLE Central 的扫描、连接、服务与特征发现、读写、通知和断开，不包含配对、后台扫描或完整 CoreBluetooth API。WS 断线后需重新创建 manager 开启新会话。发布 Pod 前需填写真实仓库和许可信息。

## SDK 自测

在 `ios/sdk/` 运行 `pod lib lint --allow-warnings --skip-tests` 验证 Pod 构建。模拟器服务运行时执行 `BLE2WIFI_TEST_URL=ws://127.0.0.1:8765/ble swift test` 验证回环。
