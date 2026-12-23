# iOS Demo BLE Debugging

> **English** | [简体中文](README.zh-CN.md)

Open `BLE2WiFiDemo.xcworkspace` in Xcode and select `BLE2WiFiDemo` or `BLE2WiFiObjCDemo`. Debug builds connect to Electron over WebSocket. Release builds use system CoreBluetooth on physical devices.

For real-device debugging, the phone and Mac must be on the same network segment. The Demo already includes the Local Network permission declaration (the ATS exception is retained as defense in depth); host apps must merge the Local Network permission declaration themselves. For steps and common failure causes, see [iOS real-device and LAN debugging](../README.md#real-device-and-lan-debugging).

For everyday debugging, use the same **Devices → Send/Receive → Log** tabs (labeled **设备 → 收发 → 日志** in the app). Electron's **Mock management** provides the enabled and saved Req / Ans and ECU configurations. When **Project protocol simulation** is selected for listening, frames are first validated against the project protocol, then matched against rules by payload or handed to a configured ECU. The App sends complete frames, and the notifications it receives come from the current project.

## Manual Debugging

1. On the **Devices** tab (**设备**), enter the WebSocket address shown by Electron and tap **Search Bluetooth** (**搜索蓝牙**). The Debug device list shows the Bluetooth name and simulated MAC configured in Electron. Tap a device in the list to connect; after connecting, you can disconnect manually.
2. On the **Send/Receive** tab (**收发**), tap **Discover services and characteristics** (**发现服务与特征**). After you select a characteristic, the Demo enables read, subscribe, or write according to the operations that characteristic supports.
3. Select a notify characteristic and subscribe, then choose a write characteristic and send. For ELM327 text, use **UTF-8 + CR**, for example entering `010C`. For binary protocols, use **Hex** to enter the complete request, and enable **20 bytes per fragment** (**每片 20 字节**) as needed. The repository's VCI and ELM327 examples use `FFF2` for writes and `FFF1` for notifications; for other projects, use the characteristics discovered after connecting.
4. On the **Log** tab (**日志**), view `tcblesend:` writes and characteristic values received as `tcble rcomm:`. Each notification fragment is logged separately. In Electron's **Request history**, you can compare the matched rule and the complete frame reassembled by the protocol engine.

## VCI Automated Test

The command-line launch argument `--vci-smoke` runs a set of user-supplied requests and expected responses. First start the VCI protocol project in Electron, then have the Demo subscribe to `FFF1` and write the complete request in fragments via `FFF2`. After the Demo receives a notification that matches byte for byte, it disconnects and reports `PASS: VCI notification matched`.

You can also trigger the installed Debug Demo from the repository root:

```sh
export SIMCTL_CHILD_BLE2WIFI_DEMO_URL=ws://127.0.0.1:8765/ble
export SIMCTL_CHILD_BLE2WIFI_DEMO_PAYLOAD="$(sed -n '1p' ios/demo/vci-smoke.txt)"
export SIMCTL_CHILD_BLE2WIFI_DEMO_EXPECTED="$(sed -n '2p' ios/demo/vci-smoke.txt)"
xcrun simctl launch --terminate-running-process booted dev.ble2wifi.iosdemo --vci-smoke
xcrun simctl spawn booted log show --last 1m --predicate 'eventMessage CONTAINS "BLE2WiFiDemo:"'
```

When testing Objective-C, change the app ID to `dev.ble2wifi.iosobjcdemo` and the log prefix to `BLE2WiFiObjCDemo:`. This is a test of the Debug BLE bridge from the iOS Demo to Electron; it does not use a physical Bluetooth radio or vehicle ECU.

## iOS Simulator ECU Diagnostics

The automated acceptance script runs the [ELM327 text project](../../electron/project-elm327-example.json) and the [VCI binary ECU project](../../electron/project-ecu-vci-example.json). In each project, the Demo uses two GATT connections to verify discovery, subscription, writes, notification matching, reads, and disconnects.

You can run the following command from the repository root. After starting an iOS Simulator and completing CocoaPods installation, replace `SIMULATOR_UDID` with a device ID from `xcrun simctl list devices booted`.

```sh
npm --prefix simulator run test:ios:simulator -- SIMULATOR_UDID
```

The command builds and installs the Swift Debug Demo and uses two temporary local ports to verify the VCI ECU and ELM327 scenarios separately. It shuts down the temporary listeners when finished. The ELM327 scenario covers adapter initialization, dual ECUs, RPM changes, VIN, DTC clearing, and reconnection recovery. The VCI ECU scenario additionally checks sequence-number wrap-around, full-frame retries, and permanent DTC retention.
