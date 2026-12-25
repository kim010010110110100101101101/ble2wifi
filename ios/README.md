# iOS SDK and Integration Demo

> **English** | [简体中文](README.zh-CN.md)

## Run the Demo

Xcode, CocoaPods, and an iOS Simulator are required. Start the [Electron workbench](../electron/README.md) first, then run the following from the repository root:

```sh
cd ios/demo
pod install
open BLE2WiFiDemo.xcworkspace
```

In the same workspace, select either scheme, build it in Debug configuration, and run:

| Scheme | BLE call implementation | Bundle ID |
| --- | --- | --- |
| `BLE2WiFiDemo` | Swift ([VCIRun.swift](demo/BLE2WiFiDemo/VCIRun.swift)) | `dev.ble2wifi.iosdemo` |
| `BLE2WiFiObjCDemo` | Objective-C ([ObjCVCIRun.m](demo/BLE2WiFiObjCDemo/ObjCVCIRun.m)) | `dev.ble2wifi.iosobjcdemo` |

Both apps can be installed at the same time. Once launched, use the **Devices → Send/Receive → Log** tabs to scan for the connection, discover characteristics, send and receive data, and view the log. The Demo UI starts in English by default and its navigation-bar **Language** button offers English, Simplified Chinese, and Follow System; see [Interface Language](demo/README.md#interface-language). See the [Demo integration guide](demo/README.md).

The default endpoint is `ws://127.0.0.1:8765/ble`. Automated acceptance can also run from the command line, selecting the user-supplied VCI, ELM327, or VCI ECU scenario through launch arguments.

For Electron, the recommended setup is to import and enable `electron/project-vci-example.json` and use **Project protocol simulation**. On the PC side, edit the payload in the Req / Ans fields and let the workbench wrap it automatically; the App Demo enters the complete request and response, and the SDK passes them through transparently. See the [project protocol configuration](../protocol/PROJECTS.md) for details.

After Electron starts the listener for the VCI protocol project, you can trigger the installed Debug Demos from the repository root.

```sh
export SIMCTL_CHILD_BLE2WIFI_DEMO_PAYLOAD="$(sed -n '1p' ios/demo/vci-smoke.txt)"
export SIMCTL_CHILD_BLE2WIFI_DEMO_EXPECTED="$(sed -n '2p' ios/demo/vci-smoke.txt)"
xcrun simctl launch --terminate-running-process booted dev.ble2wifi.iosdemo --vci-smoke
xcrun simctl spawn booted log show --last 1m --predicate 'eventMessage CONTAINS "BLE2WiFiDemo:"'
xcrun simctl launch --terminate-running-process booted dev.ble2wifi.iosobjcdemo --vci-smoke
xcrun simctl spawn booted log show --last 1m --predicate 'eventMessage CONTAINS "BLE2WiFiObjCDemo:"'
```

For custom automated integration, set the address, token, write value, and expected value with `SIMCTL_CHILD_BLE2WIFI_DEMO_URL`, `SIMCTL_CHILD_BLE2WIFI_DEMO_TOKEN`, `SIMCTL_CHILD_BLE2WIFI_DEMO_PAYLOAD`, and `SIMCTL_CHILD_BLE2WIFI_DEMO_EXPECTED`, respectively. To verify a failure path, point the address at a port with nothing listening (for example `ws://127.0.0.1:1/ble`), then look for `FAIL` in the log.

## Real-Device and LAN Debugging

When the simulator uses `ws://127.0.0.1:8765/ble`, it is unaffected by system permissions; **when a physical iPhone connects to the computer over the LAN, the real system-level gate is the iOS 14+ Local Network privacy permission**. If the host app's Info.plist lacks the declaration, no prompt appears and the connection is silently rejected, which looks like “it never connects.”

1. Connect the iPhone and Mac to the same Wi‑Fi network. Do not use a guest network or an AP with client isolation enabled. The Mac firewall must allow incoming connections (System Settings → Network → Firewall); for testing, you can temporarily turn the firewall off to rule it out. VPNs, proxies, or different VLANs can also cause mismatched subnets and prevent a connection.
2. In Electron, select the Mac's LAN interface under **Network interface** and start listening, then enter the displayed `ws://<Mac IP>:8765/ble` address and Bearer Token into the Demo or host app. Within the same BLE2WiFi run, restarting the listener on the same address and port reuses the token. After quitting BLE2WiFi or changing the listen address or port, update the configuration on the physical device. When **Local · 127.0.0.1** is selected, an iPhone cannot reach the Mac's listener. You can omit `ws://` or `/ble`; the SDK will fill it in. Plaintext on the LAN requires `allowInsecure: true` (Thinkcar uses `BLE2WIFI_ALLOW_INSECURE=1`).
3. **The host app's Info.plist must contain `NSLocalNetworkUsageDescription`** (CocoaPods cannot add it on the host's behalf). Without it, iOS 14+ cannot show the authorization prompt and rejects the connection immediately. The Demo's [Info.plist](demo/Info.plist) already includes it; when integrating a host app, merge in:

```xml
<key>NSLocalNetworkUsageDescription</key>
<string>Connect to the BLE2WiFi desktop simulator on the local network.</string>
```

The first connection triggers the Local Network permission prompt, which you must allow. If you accidentally deny it, go to Settings → Privacy & Security → Local Network and turn it back on. The SDK enables `waitsForConnectivity`, so while the prompt is shown the connection waits instead of failing immediately.

4. **ATS is not a blocker for this link**: verified on the iOS 26.3 simulator (simulators enforce ATS but not Local Network permission), even with `NSAppTransportSecurity` completely removed, `ws://` to a LAN IP still sent and received normally. `ws://` WebSocket requests are not subject to ATS restrictions, so **you do not need** to add ATS exceptions for BLE2WiFi. The Demo's Info.plist still keeps private-network CIDR exceptions as defense in depth (see [Info.plist](demo/Info.plist)); you only need to add a similar configuration when the host's own other plaintext HTTP requests report `-1022`.

When a connection fails, Debug logs give the corresponding reason: `-1009` usually means Local Network permission is not enabled or the address is unreachable; for `-1004/-1001`, check the subnet, firewall, and listening interface; HTTP 401 means the token does not match; HTTP 404 means the path is not `/ble`. The token provides no encryption and is only for use on an isolated debugging network.

## Thinkcar Diagnostic App Auto-Integration

When the host enables `use_frameworks!`, add one Pod declaration to the App target and run `pod install`. Fill in the path according to the location of the host Podfile.

```ruby
pod 'BLE2WiFi/Thinkcar', :path => '../ble2wifi/ios/sdk', :configurations => ['Debug']
```

The **EasyDiag Mock** scheme of `thinkcar_ediag` already enables automatic configuration. Start the listener from the official Mock library on the desktop first, then select that scheme in Xcode and click **Run**. Debug builds read the current listener's address and credentials from the current macOS user's application data directory and write them into the locally built Debug bundle. After BLE2WiFi quits and is reopened, or after the listen address or port changes, click **Run** once more to update. Physical iPhones use a LAN listener; the simulator can also use the local listener.

Other Thinkcar hosts can add a Run Script phase that runs on every build after the App target's Resources, execute this library's `ios/sdk/scripts/prepare-xcode-listener.sh` with `/bin/sh`, and then enable `BLE2WIFI_MODE=mock` and `BLE2WIFI_AUTO_CONFIG=1` under the scheme's **Edit Scheme → Run → Arguments → Environment Variables**, plus `BLE2WIFI_ALLOW_INSECURE=1` when using plaintext on the LAN. Credentials update with the current desktop listener; Debug builds containing this file are for local debugging only. Release builds and Xcode archives omit this file.

If you need to specify the address manually, configure the following variables in the scheme. Explicit addresses or credentials take precedence over automatic configuration.

| Variable | Purpose |
| --- | --- |
| `BLE2WIFI_MODE` | `mock` enables diagnostic simulation. Defaults to native CoreBluetooth. |
| `BLE2WIFI_URL` | Defaults to `ws://127.0.0.1:8765/ble`, suitable for an iOS Simulator on the same Mac. On a physical device, enter a reachable desktop address or a `wss://` address. |
| `BLE2WIFI_TOKEN` | Enter the value generated for that listen session when the desktop listener requires a Bearer Token. |
| `BLE2WIFI_ALLOW_INSECURE` | Set to `1` when using plaintext `ws://` over the LAN. Not needed for local `ws://` or `wss://` with a trusted certificate. |

By default, the variables are read from the process environment (effective when launched from Xcode Run). To let Debug builds **not launched from Xcode** (for example, opened directly by tapping the desktop icon) also enable simulation, the same set of keys can be written into the host's Debug configuration Info.plist: `BLE2WIFI_MODE`, `BLE2WIFI_URL`, `BLE2WIFI_TOKEN`, and `BLE2WIFI_ALLOW_INSECURE`; process environment variables take precedence. The token changes on every desktop listen session, and changing Info.plist requires a rebuild, so it is preferable for the host to call the following directly in its Debug startup code:

```objc
#import <BLE2WiFi/ThinkcarRuntime.h>

// Call on the main thread before creating NTBluetoothManager. Can be called again after the listen address or token changes.
BOOL ok = BLE2WiFiInstallThinkcarMock([NSURL URLWithString:@"ws://192.168.1.20:8765/ble"],
                                      token, YES /* allowInsecure: plaintext on the LAN */);
```

When `BLE2WiFiInstallThinkcarMock` fails, it returns `NO` and logs the reason (invalid URL, plaintext not allowed, etc.), which the host can use to show a message; repeated calls only update the address and token and do not replace the central manager implementation again.

The Thinkcar subspec is loaded automatically by the Debug app and takes over the diagnostic GATT sessions of `NTBluetoothManager`. Connection success is reported only after the write and notify characteristics are ready. When the WebSocket recovers, it re-establishes the GATT session and subscribes again. The choice between real Bluetooth and Mock takes effect at launch; firmware-repair standalone `FEBluetoothSDK`, DFU, and classic Bluetooth accessories belong to separate paths.

On the desktop side, import the [Thinkcar virtual adapter example](../electron/project-thinkcar-example.json), select the Tcar or WeiXin group that matches the diagnostic product, enable Mock, and start **Project protocol simulation**. Set the peripheral name and the serial number in the `21 03` response to the serial number of the adapter selected in the App. The firmware version, random numbers, and CAN responses in the example are fixed test data. To run a specific vehicle model, fill in the Req/Ans for the actual session.

When debugging Audi V29.00, enable **Thinkcar adapter simulation** in **Project and protocol settings** for the root group to dynamically handle License, diagnostic files, function random numbers, and DLicense; see the [desktop configuration](../electron/README.md) for details. If the App has already received `61 18 02 00` but exits with `__strcat_chk` before sending `21 17`, fix the 255-byte path array in the host's `PadIIRsa2.m`: the simulator sandbox path plus the vehicle model file name may exceed the limit and requires bounds-checked path concatenation. This step happens when the host reads the file, so desktop responses cannot fix it.

<a id="host-app-integration"></a>

## Manual Integration into Other Hosts

The SDK supports iOS 13+. The [Demo Podfile](demo/Podfile) uses `use_frameworks!` and links the bridge library only in Debug. Host projects use the `ios/sdk/` path relative to their own Podfile:

```ruby
pod 'BLE2WiFi', :path => '../ble2wifi/ios/sdk', :configurations => ['Debug']
```

Run `pod install` and open the project with the generated `.xcworkspace`.

You can also install directly from a git tag (the repository root provides a `BLE2WiFi.podspec` symlink; `v0.1.1` has been verified with `pod install` from a clean temporary Podfile; under a minimal locale, set `LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8` first):

```ruby
pod 'BLE2WiFi', :git => 'https://github.com/kim010010110110100101101101/ble2wifi.git', :tag => 'v0.1.1', :configurations => ['Debug']
# Or explicitly specify the podspec in the subdirectory:
# pod 'BLE2WiFi', :git => 'https://github.com/kim010010110110100101101101/ble2wifi.git', :tag => 'v0.1.1',
#     :podspec => 'ios/sdk/BLE2WiFi.podspec', :configurations => ['Debug']
```

After publishing through CocoaPods trunk, you can use `pod 'BLE2WiFi', '~> 0.1'` directly (not yet actually published).

### Swift

Add `BLE2WIFI` to the host's Debug `SWIFT_ACTIVE_COMPILATION_CONDITIONS`, and conditionally import in Swift files that use BLE types:

```swift
#if BLE2WIFI
import BLE2WiFi
#else
import CoreBluetooth
#endif
```

In Debug, first call `try BLE2WiFiConfiguration.configure(url: url)`, then create the `CBCentralManager`. Pass `allowInsecure: true` only when local debugging needs `ws://`.

### Objective-C

Add `BLE2WIFI=1` to the host's Debug `GCC_PREPROCESSOR_DEFINITIONS`. Following the Demo's [BLEMode.h](demo/BLE2WiFiObjCDemo/BLEMode.h), import this compatibility header in host source files that call BLE, and replace the corresponding CoreBluetooth types and delegate protocols. In Debug, first call `+[BLE2WiFiBridge configureWithURL:bearerToken:allowInsecure:error:]`, and create the `CBCentralManager` after configuration succeeds. Import the compatibility header in each source file whose Bluetooth implementation needs to switch. See [ObjCVCIRun.m](demo/BLE2WiFiObjCDemo/ObjCVCIRun.m).

### Integration Boundaries

In both languages, only the BLE calls explicitly integrated by the host are switched; the Release builds of both Demos do not link the bridge library and use system CoreBluetooth. **Adding the Pod alone does not automatically take over Bluetooth calls in an arbitrary app**: Swift code that explicitly uses `CoreBluetooth.*`, Objective-C files that do not import the compatibility header, and precompiled SDKs will not switch to WS. Current coverage includes BLE Central scanning, connection, service and characteristic discovery, read/write, notifications, disconnect, pairing gating, and explicit pair (automatic pair retry); background scanning and the full CoreBluetooth API are not included. After the WS connection drops, the manager needs to be recreated to start a new session. The real repository URL and license information must be filled in before releasing the Pod.

## SDK Self-Tests

In `ios/sdk/`, run `pod lib lint --allow-warnings --skip-tests` to verify the Pod build. With the simulator service running, execute `BLE2WIFI_TEST_URL=ws://127.0.0.1:8765/ble swift test` to verify loopback.

In `simulator/` on macOS, run `npm run test:ios`; it automatically starts a temporary Echo, a VCI protocol project, and a generic fixture, runs the legacy SDK tests and the generic device E2E tests (13 in total: Echo 6 + P0 3 + P1 3 + Generic 1), and shuts down the temporary services.

Round 3 iOS API additions: `readRSSI()`, `discoverIncludedServices`, `retrievePeripherals(withIdentifiers:)`, `retrieveConnectedPeripherals(withServices:)`, and the corresponding delegate selectors; explicit `pair()/pair(completion:)/isPaired/didCompletePairing`; `BLE2WiFiError.gattStatus`; when the MTU is known, `writeValue` automatically fragments by `offset/final` (withResponse invokes the callback only for the final fragment). No real ATT MTU request is made (CoreBluetooth has no public API for it); RSSI uses the most recent scan value, includedServices is always empty, and didModifyServices is declaration-only.

Transport robustness: when a single WS request times out after 8 seconds, only that request fails (the WebSocket is not closed, and other links/queued requests are unaffected); only a transport disconnect calls `fail` to clean up the session and, when `BLE2WiFiReconnect` is enabled, reconnects with backoff. The Objective-C compatibility header `BLEMode.h` already includes the `CBDescriptor` mapping.
