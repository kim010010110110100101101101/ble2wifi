# iOS Demo 蓝牙联调

在 Xcode 打开 `BLE2WiFiDemo.xcworkspace`，选择 `BLE2WiFiDemo` 或 `BLE2WiFiObjCDemo`。Debug 通过 WebSocket 连接 Electron。Release 在真机上使用系统 CoreBluetooth。

## 手动联调

1. 在 **设备** 页填写 Electron 显示的 WebSocket 地址，点击 **搜索蓝牙**。Debug 设备列表会显示 Electron 配置的蓝牙名称和模拟 MAC。点列表里的设备连接，连接后可主动断开。
2. 在 **收发** 页点击 **发现服务与特征**。选中一个特征后，Demo 会根据它支持的操作启用读取、订阅或写入。
3. 测试 VCI 时，在 Electron 导入 [vci-smoke.txt](vci-smoke.txt) 并开启回放。先选 `FFF1` 订阅通知，再选 `FFF2`，使用 **Hex** 和 **无响应写入**，打开 **每片 20 字节**。粘贴测试文件第一行并点击 **发送指令**。
4. 在 **日志** 页查看带时间戳的 TX、RX、读写结果和错误。支持复制和清空日志。

## VCI 自动测试

从底部切换到 **自动测试**。

1. 在 Electron 的 **模拟外设** 中填写蓝牙名称和 MAC 地址，导入合成测试日志 [vci-smoke.txt](vci-smoke.txt)，再启动本机监听。
2. 填写 Electron 的 WebSocket 地址。把日志第一行填入 **VCI request Hex**，第二行填入 **Expected VCI response Hex**。
3. 点击 **Run VCI test**。Demo 先订阅 `FFF1`，再通过 `FFF2` 无响应写入 69 字节（4 个分片，每片最多 20 字节）。收到的 78 字节通知需逐字节匹配，且连接需正常断开，才显示 `PASS: VCI notification matched`。

回放真实日志时，应选用无后缀的纯 Hex 明文，而非二进制 `.dat`。每次测试建立新连接，只验证日志起始的一次请求；期望值填与首条请求配对的完整响应（相邻重复回包只填一次）。改错任一响应字节时应显示 `FAIL`。

也可在仓库根目录用命令触发已安装的 Debug Demo：

```sh
export SIMCTL_CHILD_BLE2WIFI_DEMO_URL=ws://127.0.0.1:8765/ble
export SIMCTL_CHILD_BLE2WIFI_DEMO_PAYLOAD="$(sed -n '1p' ios/demo/vci-smoke.txt)"
export SIMCTL_CHILD_BLE2WIFI_DEMO_EXPECTED="$(sed -n '2p' ios/demo/vci-smoke.txt)"
xcrun simctl launch --terminate-running-process booted dev.ble2wifi.iosdemo --vci-smoke
xcrun simctl spawn booted log show --last 1m --predicate 'eventMessage CONTAINS "BLE2WiFiDemo:"'
```

测试 Objective-C 时，应用 ID 改为 `dev.ble2wifi.iosobjcdemo`，日志前缀改为 `BLE2WiFiObjCDemo:`。这是 iOS Demo 到 Electron 的 Debug BLE 桥接测试，不使用实体蓝牙无线电或车辆 ECU。
