# BLE2WiFi

Electron 调试台通过 WebSocket 模拟 BLE 外设。iOS 和 Android 的 Debug 宿主可以在没有蓝牙硬件时联调扫描、连接、服务与特征发现、读写、通知及断开。

## 目录

| 目录 | 内容 |
| --- | --- |
| [`ios/sdk/`](ios/sdk) | iOS 桥接库、Podspec、Swift Package 和 SDK 测试 |
| [`ios/demo/`](ios/demo) | Swift 和 Objective-C 两个独立 Demo App，通过同一 Podfile 集成 SDK |
| [`android/sdk/`](android/sdk) | Android Runtime AAR 和 Gradle Hook 插件，可独立构建、发布 |
| [`android/demo/`](android/demo) | 独立 Android App，通过 Maven 坐标接入已发布的插件和 AAR |
| [`electron/`](electron) | PC 联调台、WS 监听、连接管理、Mock 管理、请求历史和手动通知 |
| [`simulator/`](simulator) | 两端共享的 WS 模拟外设与协议测试 |
| [`protocol/`](protocol/README.md) | WS 协议定义 |

## 运行测试

推荐启动 [Electron 联调台](electron/README.md)：

```sh
cd electron
npm ci
npm start
```

点击 **启动监听**。iOS 模拟器使用 `ws://127.0.0.1:8765/ble`，Android 默认地址相同，但需先执行 `adb reverse tcp:8765 tcp:8765`。局域网真机联调时，在桌面端选择电脑的 LAN 接口，再把地址和 Bearer Token 填入 Debug Demo。

不需要界面时，也可以从项目根目录运行独立模拟器（同一个端口不能同时启动）：

```sh
cd simulator
npm ci
npm start
```

模拟外设为 `BLE2WiFi Echo`，服务 `FFF0`、特征 `FFF1`。原生 Demo 将 **Expected response (optional)** 留空并点击 **Run BLE test**，显示 `PASS: BLE echo matched` 表示写入已确认、通知和读回均与发送字节匹配，且正常断开。

- [Electron Mock 规则与示例](electron/README.md#mock-规则)：可按文本、JSON 字段或 Hex 匹配写入并返回指定数据。
- [iOS Demo 与 CocoaPods 接入](ios/README.md)
- [Android Demo 与 Gradle 接入](android/README.md)
- `electron/` 和 `simulator/` 分别执行 `npm test`，验证桌面管理和 WS 协议。

两端 SDK 默认要求 `wss://`。桌面调试服务使用明文 `ws://`，默认仅监听本机。LAN 模式的 Token 不提供加密，只在隔离的调试网络使用，不要暴露到公网。SDK 模拟的是 BLE Central / GATT Client，不覆盖原生射频、配对、后台扫描或预编译 SDK 内部调用。
