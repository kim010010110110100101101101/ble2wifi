# iOS Demo 蓝牙联调

> [English](README.md) | **简体中文**

在 Xcode 打开 `BLE2WiFiDemo.xcworkspace`，选择 `BLE2WiFiDemo` 或 `BLE2WiFiObjCDemo`。Debug 通过 WebSocket 连接 Electron。Release 在真机上使用系统 CoreBluetooth。

真机联调时手机与 Mac 需在同一网段，Demo 已包含本地网络权限声明（ATS 例外保留作防御）；宿主 App 接入时需自行合并本地网络权限声明，步骤与常见失败原因见 [iOS 真机与局域网联调](../README.zh-CN.md#真机与局域网联调)。

日常联调使用同一个 **设备 → 收发 → 日志** 入口。Electron 的 **Mock 管理** 提供已启用并保存的 Req / Ans 和 ECU 配置。监听选择 **项目指令体模拟** 时，会先按项目协议验帧，再按指令体匹配规则或交给已配置的 ECU。App 发送完整帧，收到的通知来自当前项目。

## 界面语言

Demo 界面在代码内本地化，首次启动默认**英文**；系统首选语言以 `zh-*` 开头时则显示简体中文。导航栏右侧的 **语言** 按钮（英文界面显示为 **Language**）会弹出 **English**、**简体中文**、**跟随系统**、**取消** 选项，选中后立即原地刷新界面，无需重启。选择 **跟随系统** 会清除显式选择，下次启动重新跟随系统首选语言。

显式选择保存在 `NSUserDefaults` 的 `BLE2WiFi.demo.language`（`en` 或 `zh-Hans`）；Swift 与 Objective-C 两个 Demo 的 BLE 控制台和 VCI 自动测试页共用同一套本地化。已显示的日志行保留生成时的语言，切换语言不会回溯翻译历史日志；之后的新状态与日志行使用新语言。[Info.plist](Info.plist) 中的权限说明（`NSLocalNetworkUsageDescription`、`NSBluetoothAlwaysUsageDescription`）在两种语言下都保持英文。在仓库根目录执行 `node ios/demo/verify-localization.mjs` 可静态审计内嵌词典；当前报告 `en=109, zh-Hans=109`。词典见 [Shared/DemoLocalization.m](Shared/DemoLocalization.m)。

## 手动联调

1. 在 **设备** 页填写 Electron 显示的 WebSocket 地址，点击 **搜索蓝牙**。Debug 设备列表会显示 Electron 配置的蓝牙名称和模拟 MAC。点列表里的设备连接，连接后可主动断开。
2. 在 **收发** 页点击 **发现服务与特征**。选中一个特征后，Demo 会根据它支持的操作启用读取、订阅或写入。
3. 选择通知特征并订阅，再选写入特征发送。ELM327 文本用 **UTF-8 + CR**，例如输入 `010C`。二进制协议用 **Hex** 输入完整请求，按需开启 **每片 20 字节**。仓库 VCI 和 ELM327 示例使用 `FFF2` 写入和 `FFF1` 通知，其他项目以连接后发现的特征为准。
4. 在 **日志** 页查看 `tcblesend:` 写入及 `tcble rcomm:` 收到的特征值。每个通知分片单独记录。可在 Electron 的 **请求历史** 对照命中规则与协议引擎重组后的完整帧。

## VCI 自动测试

命令行启动参数 `--vci-smoke` 运行一组自填请求与期望响应。先在 Electron 启动 VCI 指令体项目，再让 Demo 订阅 `FFF1`，通过 `FFF2` 分片写入完整请求。Demo 收到逐字节匹配的通知后断开；默认英文界面报告 `PASS: VCI notification matched`，中文界面报告 `PASS: VCI 通知已匹配`，脚本匹配日志时可按 `PASS:` 前缀或固定界面语言。

也可在仓库根目录用命令触发已安装的 Debug Demo：

```sh
export SIMCTL_CHILD_BLE2WIFI_DEMO_URL=ws://127.0.0.1:8765/ble
export SIMCTL_CHILD_BLE2WIFI_DEMO_PAYLOAD="$(sed -n '1p' ios/demo/vci-smoke.txt)"
export SIMCTL_CHILD_BLE2WIFI_DEMO_EXPECTED="$(sed -n '2p' ios/demo/vci-smoke.txt)"
xcrun simctl launch --terminate-running-process booted dev.ble2wifi.iosdemo --vci-smoke
xcrun simctl spawn booted log show --last 1m --predicate 'eventMessage CONTAINS "BLE2WiFiDemo:"'
```

测试 Objective-C 时，应用 ID 改为 `dev.ble2wifi.iosobjcdemo`，日志前缀改为 `BLE2WiFiObjCDemo:`。这是 iOS Demo 到 Electron 的 Debug BLE 桥接测试，不使用实体蓝牙无线电或车辆 ECU。

## iOS 模拟器 ECU 诊断

自动验收脚本运行 [ELM327 文本项目](../../electron/project-elm327-example.json) 和 [VCI 二进制 ECU 项目](../../electron/project-ecu-vci-example.json)。Demo 在每个项目中用两条 GATT 连接验证发现、订阅、写入、通知比对、读取与断开。

可从仓库根目录运行以下命令。启动一个 iOS 模拟器并完成 CocoaPods 安装后，将 `SIMULATOR_UDID` 替换为 `xcrun simctl list devices booted` 中的设备 ID。

```sh
npm --prefix simulator run test:ios:simulator -- SIMULATOR_UDID
```

命令构建并安装 Swift Debug Demo，使用两个临时本机端口分别验证 VCI ECU 和 ELM327。结束时关闭临时监听。ELM327 场景覆盖适配器初始化、双 ECU、转速变化、VIN、故障码清除和重连恢复。VCI ECU 场景还检查序号回绕、完整帧重试和永久故障码保留。
