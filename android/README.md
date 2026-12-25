# Android SDK and Integration Demo

> **English** | [简体中文](README.zh-CN.md)

## Run the Demo

The existing Demo verifies raw-byte echo on `FFF1`. With Electron, select **Raw bytes / Echo**; it also supports enabled raw Mock rules. When integrating a real host app in project mode, discover the write and notify characteristics from the project configuration; the App's own business code produces complete frames, and the bridge SDK passes them through, while the PC side only edits payloads.

JDK 17, Android SDK 35, and `adb` on `PATH` are required; the runtime device must be Android API 24+. The Gradle Wrapper is pinned to 8.13. Start the [Electron workbench](../electron/README.md) or the [standalone WS simulator](../README.md#testing) first, then run the following from the repository root:

```sh
cd android
./gradlew -p sdk publish
./gradlew -p demo assembleDebug
adb reverse tcp:8765 tcp:8765
adb install -r demo/build/outputs/apk/debug/ble2wifi-android-demo-debug.apk
adb shell am start -n dev.ble2wifi.demo/.IntegrationActivity
```

The first command publishes the Gradle plugin, plugin marker, Runtime AAR, and dependency metadata to `sdk/build/demo-maven/`. The Demo is a standalone Gradle project that resolves the two dependencies only from that Maven repository and does not reference the SDK source modules; after publishing, you can open `android/demo/` in Android Studio.

Tap **Run BLE test** to view the process. When **Expected response (optional)** is left blank, the Demo verifies verbatim echo and shows `PASS: BLE echo matched` on success. After enabling the [Electron Mock example](../electron/README.md#mock-rules), you can write `GET_STATUS` and fill in `{"online":true,"battery":86}` as the expected value; on success it shows `PASS: BLE response matched`. You can also trigger it automatically via ADB:

```sh
adb shell am force-stop dev.ble2wifi.demo
adb shell am start -n dev.ble2wifi.demo/.IntegrationActivity --ez smoke true
adb logcat -d -s BLE2WiFiDemo:I
```

Only the Demo's Debug manifest allows cleartext traffic. Loopback `127.0.0.1` requires `adb reverse` to forward from Android to the computer. If you change the listen port, update both the forwarded port and the Demo address. When connecting through the desktop LAN interface, enter the address and Token in the Demo; `adb reverse` is not needed. Automated integration supports `--es url <address>`, `--es token <Token>`, `--es payload <write value>`, and `--es expected <expected value>`.

<a id="generic-gatt"></a>

## Generic Devices and Optional GATT Capabilities (Round 2 + Round 3)

Runtime/Hook now maps the optional capabilities of generic DeviceProfile v3 to standard Android BLE APIs; when the optional capabilities are off by default, legacy behavior is unchanged:

- **Descriptor / CCCD subscription semantics**: the `descriptors` returned by `discover` are mapped to `BluetoothGattDescriptor` (retaining readable/writable permissions); the CCCD is still synthesized automatically. Implements `BluetoothGatt.readDescriptor` / `writeDescriptor` (including the API 33 3/4-argument `onDescriptorRead` callback and the legacy `onDescriptorWrite`). **The CCCD aligns with Android semantics for `setCharacteristicNotification`**: `setCharacteristicNotification(c, enabled)` only toggles the local notification registration and does not send `subscribe`; actual peripheral subscription is triggered by writing the CCCD (`ENABLE_NOTIFICATION` / `ENABLE_INDICATION` / `DISABLE`); writing the same CCCD value repeatedly is idempotent (no repeated `subscribe`, no repeated server hooks/rules, while `onDescriptorWrite` is still called back asynchronously); `onCharacteristicChanged` is delivered only when local registration is on and the CCCD is subscribed; `setCharacteristicNotification(false)` only stops local delivery and does not cancel the peripheral subscription — writing CCCD `DISABLE` is required to unsubscribe. Custom descriptors must not declare `0x2902`.
- **Automatic indication acknowledgement**: when a notification/indication carrying `ackRequired:true` + `notificationId` is received, `onCharacteristicChanged` is delivered first, and then `indication.ack` is sent automatically, so `indicationAck:true` is transparent to the App.
- **Pairing / bond**: the first GATT operation that encounters `Link is not paired` automatically sends `pair` and retries once (simulating system pairing); `BluetoothDevice.createBond()/getBondState()` trigger BONDING→BONDED/NONE states and `ACTION_BOND_STATE_CHANGED` broadcasts (when the API 35 standard action is rejected as a protected broadcast, `BleVisitor` proxies `Context.registerReceiver` and restores the standard action/extras; only `registerReceiver` calls inside instrumented packages are covered, not manifest receivers/ContextCompat).
- **Broadcast extensions**: `ScanRecord` adds `getManufacturerSpecificData()`/`getManufacturerSpecificData(id)`, `getServiceData()`/`getServiceData(uuid)`, `getTxPowerLevel()`, and Mock-specific extensions `getAppearance()` / `getRawManufacturerData()` (android.jar has neither method, so ordinary source code must call them via reflection or as Mock-specific extensions). The first two bytes of `manufacturerData` are treated as a little-endian company id per Android rules, and the rest as data; values with `<2` bytes are not placed in the SparseArray. When `txPower` is missing, `Integer.MIN_VALUE` is returned; when `appearance` is missing, `getAppearance()` returns -1, and `appearance` continues to follow the WS `scan.result`.
- **android-35 public API compatibility surface**: Hook rewrites these `android.bluetooth.*` calls to `BridgeBle$*`, so all public members of android-35 `android.jar` are now covered (see the audit below): `ScanRecord` adds `getBytes()` / `getAdvertisingDataMap()` / `getAdvertiseFlags()` / `getServiceSolicitationUuids()` / `toString()` and all `DATA_TYPE_*` constants; `ScanResult` implements `Parcelable` (`CREATOR`/`writeToParcel`/`describeContents`) and `equals`/`hashCode`; `BluetoothLeScanner`/`ScanCallback` `EXTRA_*` and `SCAN_FAILED_*` constants are completed; `Adapter` adds `setName` (updates `getName()` when enabled and does not send `ACTION_LOCAL_NAME_CHANGED`), `getDiscoverableTimeout` (returns `Duration.ZERO`; its signature references `java.time.Duration`, so API 24–25 needs core library desugaring while API 26+ works directly), `isLeAudio*` (returns `FEATURE_NOT_SUPPORTED`), and `getProfileProxy`/`closeProfileProxy` (always no proxy). `ScanRecord.getBytes()` returns raw bytes synthesized from the structured fields of `scan.result` according to the AD structure (on-air little-endian; default flags `0x06`; fixtures can override or supply them through the optional fields `advertiseFlags` and `serviceSolicitationUuids`); `getAdvertisingDataMap()` returns a defensive copy of AD type → payload; all getters read back from the same byte array, so encoding/parsing round-trips losslessly. `BluetoothManager.openGattServer`, classic RFCOMM/L2CAP sockets (`listenUsing*`, `create*Socket*`), and the legacy `startLeScan` cannot be emulated by the BLE GATT mock; calling them throws an `UnsupportedOperationException` containing the method name and `BLE2WiFi mock` (`stopLeScan` is a safe no-op) instead of silently hitting `NoSuchMethodError`.
- **Write limits / MTU / fragmented long writes**: the `connect` result carries `maxWriteLength`/`mtu`; `writeCharacteristic` uses the server-side limit (default 512, configurable in fixtures up to 8192). `requestMtu(int)` maps to `mtu.request` and calls back `onMtuChanged`, while also updating that link's fragmentation threshold (`chunkLimit = mtu-3`, total write limit unchanged; still no real ATT MTU exchange). When `mtu` is known and the value exceeds chunkLimit, the Android SDK automatically fragments in `offset/final` order and calls `onCharacteristicWrite` only once for the final fragment (both `withResponse` and no-response writes are fragmented, preserving pairing retries and gattStatus passthrough); this is not real GATT prepare/execute segmentation; legacy Echo/VCI still use a fixed 512.
- **GATT status codes / fault injection (Round 3)**: failed callbacks receive `gattStatus` (read/write/descriptor/subscribe/mtu/connect/discover); Profile characteristic `faults` supports one-shot and persistent modes with per-link counting; automatic pair retry for `Link is not paired` recognizes both the text and 0x05. Adds a commonly used standard API surface (requestConnectionPriority/readRemoteRssi/reliable write/PHY, new GattCallback callbacks, common Device/Adapter/Scanner/ScanResult methods; see the source/final report for the full list). Real radio frequency, SMP/system pairing prompts, real system bond broadcasts, and real ATT MTU/segmentation remain out of scope; see [DeviceProfile v3](../docs/device-profile-v3.md) and [acceptance records](../protocol/ACCEPTANCE.md) for details.
- **Request timeout / disconnect**: if a single `BridgeSocket` WS request receives no result within 8 seconds, only the current request fails (`BridgeSocket.Reply.fail("Request timed out after 8000 ms: <op>")`; the GATT layer maps this to a failed status, and `scan.start` maps to `SCAN_FAILED_INTERNAL_ERROR`); the whole WebSocket or session is no longer closed. Late results are ignored, and other pending requests and connected GATT links remain usable. Malformed JSON, non-v1 frames, and binary frames still close the session and fail all pending requests.

Generic fixture end-to-end smoke (Debug Demo; requires an API 24+ emulator or physical device and `adb`):

```sh
# From the repository root: start the shared generic device fixture (default 127.0.0.1:8765)
node simulator/fixtures/serve-generic-sdk.mjs

# In another terminal, build/install the Demo. Environment used for local verification:
#   JAVA_HOME=<HOME>/Library/Java/JavaVirtualMachines/ms-17.0.15/Contents/Home
#   ANDROID_HOME=$HOME/Library/Android/sdk
# Requires JDK 17 and API 35 build-tools; uses ANDROID_HOME when local.properties is not provided.
cd android
./gradlew -p sdk publish
./gradlew -p demo assembleDebug
adb reverse tcp:8765 tcp:8765
adb install -r demo/build/outputs/apk/debug/ble2wifi-android-demo-debug.apk
adb shell am start -n dev.ble2wifi.demo/.GenericSmokeActivity --ez smoke true --es url ws://127.0.0.1:8765/ble
adb logcat -d -s BLE2WiFiDemo:I
```

A successful run logs `PASS: Android generic SDK smoke (41 checks)`; the legacy Echo flow still uses `IntegrationActivity --ez smoke true` and should output `PASS: BLE echo matched`. `GenericSmokeActivity` covers broadcast extensions, 3 services/5 characteristics, descriptors 2901/2903 and the CCCD, automatic pairing and bond broadcasts, automatic indication.ack, a one-shot 0x02 read fault on 2A19 → retry, `requestMtu` 517 with a 700-byte 514+186 split, `requestMtu(100)` with a 97×7+21 split, two consecutive fragmented writes serialized FIFO (a second write is issued without waiting for the first to complete), the new API surface, and disconnect.

GATT status smoke (separate scripted fixture):

```sh
node android/demo/p0-gatt-status-fixture.mjs          # default 8766
adb reverse tcp:8766 tcp:8766
adb shell am start -n dev.ble2wifi.demo/.GattStatusSmokeActivity --ez smoke true --es url ws://127.0.0.1:8766/ble
# Expected: PASS: Android GATT status smoke (9 checks)
```

Note: 180F/2A19 in `generic-sdk-profile` contains a one-shot read fault (0x02), so each GenericSmoke run needs a fresh fixture; if an old fixture is reused, the first read succeeds immediately instead of failing.

Note: fixture descriptor/state persists inside the server process (across consecutive runs, 2901 is written as `Level!`/`Level?`; the smoke tolerates the alternating values). Restart `serve-generic-sdk.mjs` when you need initial pristine state. To create a new AVD for verification, you can use `avdmanager create avd -n <name> -k 'system-images;android-35;default;arm64-v8a'` from an existing system image.

## Automated Verification (Local Unit Tests / API Audit / Emulator Smoke)

The following commands run from the repository root unless noted otherwise. They require JDK 17, Android SDK 35 (`ANDROID_HOME`), and `adb`; when `JAVA_HOME` is not set on macOS, the scripts detect it dynamically with `/usr/libexec/java_home -v 17`.

### 1. Local JVM Unit Tests (No Emulator or Physical Device Required)

```sh
cd android
./gradlew -p sdk :runtime:testReleaseUnitTest --console=plain
# Report: android/sdk/runtime/build/reports/tests/testReleaseUnitTest/index.html
```

- Test sources live in `android/sdk/runtime/src/test/java/dev/ble2wifi/`; `testImplementation` adds only JUnit 4.13.2, Robolectric 4.14.1, and OkHttp MockWebServer 4.12.0 (none of which enter the Runtime AAR). `android/sdk/gradle.properties` sets `android.useAndroidX=true` (required by Robolectric's androidx.test dependency).
- The first run downloads Robolectric's `android-all-instrumented` API 35 from Maven Central (about 190 MB, cached in `~/.m2/repository`); afterwards the whole suite takes about 5 seconds. `BridgeBleGattTest`/`BridgeSocketTest` start a real local WebSocket server inside the process and deterministically advance delayed tasks with the Robolectric main Looper (the 8-second timeout is tested with a virtual clock).
- Actually run on 2026-12-23: **28 tests passed** (`BUILD SUCCESSFUL`):
  - `ScanRecordTest` (6): generic fixture broadcast synthesizes AD bytes (exact hex), manual on-air AD parsing (flags/UUID list/solicitation/service data/manufacturer/128-bit), empty and malformed fields, defensive copies, and `ScanResult` Parcelable/equals/hashCode round-trips.
  - `BridgeSocketTest` (12): v1 request frames and success results, failure without gattStatus going through the legacy `fail(String)`, only 1..255 going through `fail(error, status)`, event dispatch and unknown-id ignoring, malformed JSON/non-v1/binary frames closing the session, `close()` failing pending requests and locally rejecting later requests, oversized requests rejected locally, the 128 pending limit, and **the 8-second timeout failing only the timed-out request while keeping the socket usable (including independent timeouts for multiple requests)**.
  - `BridgeBleGattTest` (5): scan filtering/mismatch dropping/duplicate scans and failure codes for unsupported filters, compatible broadcast getters; `setCharacteristicNotification` only setting the local flag + CCCD-driven `subscribe` + repeated-CCCD idempotence + local-switch gating + automatic indication ack; MTU fragmentation (517→514+186; 100→97×7+21), two consecutive long writes serialized FIFO, no-response writes, local validation; gattStatus 2/3/8/10/5/6 callback mapping, `Link is not paired` automatic pair retry, pair failure retaining legacy FAILURE(257) and bond broadcasts; **a GATT request timeout failing only that operation, keeping the link/session connected and subsequent operations succeeding**.
  - `BridgeBleCompatTest` (5): `Adapter.setName`/`getDiscoverableTimeout`/LE Audio/profile proxy; clear `UnsupportedOperationException` for unsupported APIs; one-by-one comparison with android-35's `ScanRecord.DATA_TYPE_*`, `ScanCallback.SCAN_FAILED_*`, and `BluetoothLeScanner.EXTRA_*` constants; core compatibility method-signature probes.

### 2. android.jar API Audit

```sh
# Compile runtime first (can be skipped if android/sdk/runtime/build/.../classes already exists)
(cd android && ./gradlew -p sdk :runtime:compileReleaseJavaWithJavac)
node scripts/android-api-diff.mjs            # exit 0 = no regression; 1 = new gaps/conflicts/missing core methods; 2 = toolchain error
node scripts/android-api-diff.mjs --json     # machine-readable output
node scripts/android-api-diff.mjs --update-baseline  # rewrite android/api-diff-baseline.json after intentional changes (gaps are currently empty in this repository)
```

- The script runs `javap -public -s`, compares the public members of `BridgeBle$*` one by one with the corresponding android-35 `android.jar` classes (Manager/Adapter/Device/Gatt/GattCallback/Scanner/ScanCallback/ScanResult/ScanRecord), and normalizes Hook-remapped type descriptors; it detects missing members, signature conflicts with the same parameters but different return types, and Mock extra extensions, and performs baseline drift checks against `android/api-diff-baseline.json` (new gaps, implemented items not yet cleaned from the baseline, missing core methods, and conflicts all fail).
- Current result: **308/308 members covered, 0 missing, 0 conflicts** (Manager 5/5, Adapter 70/70, Device 74/74, Gatt 42/42, GattCallback 16/16, Scanner 9/9, ScanCallback 9/9, ScanResult 24/24, ScanRecord 59/59; 5 Mock extensions). Toolchain: `javap` comes from `JAVA_HOME`/PATH/system `/usr/libexec/java_home`; `android.jar` comes from `ANDROID_HOME/platforms/android-35`.

### 3. Emulator Automated Smoke (Real android-35 Image)

```sh
# One command: create a temporary AVD → start headless → build/publish/install → run GenericSmoke(41) / GattStatusSmoke(9) / Echo in order → shut down emulator → delete AVD
node scripts/android-smoke.mjs --avd ble2wifi-review-api35 --create-avd

# Reuse an already running emulator/physical device (when CI provides a device via android-emulator-runner)
node scripts/android-smoke.mjs --serial emulator-5554 --skip-build

# Run only one scenario / keep artifacts for troubleshooting
node scripts/android-smoke.mjs --avd ble2wifi-review-api35 --create-avd --scenario echo
node scripts/android-smoke.mjs --avd ble2wifi-review-api35 --create-avd --keep-emulator --keep-avd

# Write the failure diagnostics bundle (summary, fixture output, logcat, adb state)
node scripts/android-smoke.mjs --serial emulator-5554 --skip-build --diagnostics-dir smoke-diagnostics
```

- Script behavior: by default it first runs `./gradlew -p sdk publish` and `./gradlew -p demo assembleDebug` (`--skip-build` skips these and uses the existing APK directly); it creates a temporary AVD from the local `system-images;android-35;default;<abi>` image (`arm64-v8a` on macOS arm64) (**refuses to overwrite an existing AVD**, and deletes only the AVD it created); starts headless with `emulator -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect`, waits for `sys.boot_completed=1` and `pm path android`; installs the APK; starts a fresh temporary WS fixture for each scenario (generic→8765, gatt-status→8766, echo→8765), runs `adb reverse`, `am force-stop`, `logcat -c`, and `am start -W` to trigger the smoke, and polls logcat for the exact PASS summary and check count (41 / 9 / `PASS: BLE echo matched`), failing and printing logcat on `FAIL:`, `FATAL EXCEPTION`, or timeout; at the end (including on exceptions/signals) it always stops fixtures, removes the reverse, shuts down the emulator it started, and deletes the AVD it created (with `--keep-emulator`, the emulator and its AVD are kept).
- Actually run on 2026-12-23 (macOS arm64, android-35 default arm64-v8a, `emulator-5554`, script exit code 0; both the `--create-avd` and `--serial emulator-5554 --skip-build` paths passed):

```text
Android smoke summary (emulator-5554):
  PASS  generic      41 checks  2234 ms
  PASS  gatt-status   9 checks   967 ms
  PASS  echo                    969 ms
[cleanup] AVD ble2wifi-review-api35 deleted; emulator stopped
```

Note: this verification runs through the Debug Demo's Hook bytecode rewriting and the real Android runtime, covering GenericSmoke (41 checks), GattStatusSmoke (9 checks), and legacy Echo; it is still **emulator** evidence, not a physical device. The on-device smoke results use the latest Runtime (including the new CCCD semantics and the 8-second per-request timeout). On cold-start AVDs, GenericSmoke occasionally failed once: the asynchronous bond broadcast BONDED arrived later than the read callback after automatic pairing retry, and the original code asserted both broadcasts immediately in the read callback. `GenericSmokeActivity` was changed to wait until both broadcasts are received before continuing (no longer relying on the relative timing of broadcasts and read callbacks); afterward both `--create-avd` and `--serial` passed reliably.

### 4. CI Integration (Already wired into root `.github/workflows/ci.yml`; for verification/adjustment)

### 4. CI integration

The root `.github/workflows/ci.yml` has two Android jobs:

- `android` builds and publishes the SDK to the local demo Maven repo, assembles the Demo APK,
  runs `:runtime:testReleaseUnitTest`, runs `node scripts/android-api-diff.mjs`, verifies the
  bundled legal files and uploads the build artifacts.
- `android-emulator` installs simulator dependencies (`npm --prefix simulator ci`), builds the
  APK, starts an API 35 x86_64 emulator with `reactivecircus/android-emulator-runner@v2`, and runs
  `node scripts/android-smoke.mjs --serial emulator-5554 --skip-build --diagnostics-dir smoke-diagnostics`.

The emulator job uploads `android-emulator-diagnostics` on failure: the driver's `summary.json`,
per-scenario fixture output and logcat, `emulator-log.txt`, `emulator-status.txt` (adb state) and
`environment.txt`, plus the workflow's `ci-status.txt`/`ci-logcat.txt` snapshot. This separates a
dependency/setup failure (for example a fixture's missing `ws` module) from emulator boot or app
execution. Reproduce a job locally with the commands above; the CI jobs table in
[README](../README.md#ci-jobs) maps each job to its commands.

## Host App Integration

1. Add the SDK Maven repository to `pluginManagement.repositories` and `dependencyResolutionManagement.repositories` in `settings.gradle`; see the [Demo settings.gradle](demo/settings.gradle).
2. In the App module, apply `id 'dev.ble2wifi.hook' version '0.1.1'` and add `debugImplementation 'dev.ble2wifi:runtime:0.1.1'`.
3. In the host `gradle.properties`, use `ble2wifi.packages=com.example.app.ble` to specify the package scope; separate multiple packages with commas. The scope must cover callers that use BLE types and callback classes.
4. In the host's Debug startup code, call `BridgeBle.configure(url, null, allowInsecure)` on the main thread before starting scans. Release builds neither initialize the bridge nor rewrite BLE bytecode.
5. When using plaintext `ws://` over the LAN, the host Debug manifest must allow cleartext traffic; otherwise Android 9+ blocks the connection outright. `BridgeBle.configure` throws an exception with an explanation when it detects that the policy forbids it. See the [Demo Debug manifest](demo/src/debug/AndroidManifest.xml):

```xml
<application android:usesCleartextTraffic="true" ...>
```

A safer approach is to add a network security config only to the Debug variant and keep cleartext forbidden in Release; `wss://` with a trusted certificate does not need this setting.
6. Starting with Android 17 (API 37), apps with targetSdk ≥ 37 disallow local network access by default and need the `ACCESS_LOCAL_NETWORK` runtime permission. The Runtime AAR already declares this permission in its merged manifest, but the host must still request it once before connecting to a LAN `ws://`:

```java
if (Build.VERSION.SDK_INT >= 37 &&
    checkSelfPermission("android.permission.ACCESS_LOCAL_NETWORK") != PackageManager.PERMISSION_GRANTED) {
    requestPermissions(new String[] { "android.permission.ACCESS_LOCAL_NETWORK" }, REQUEST_LOCAL_NETWORK);
}
```

The Demo's targetSdk is 35, so it is not affected by this restriction; Android 16 and below do not need this permission either.

Hook supports `BluetoothAdapter.getDefaultAdapter()` and `getSystemService(BluetoothManager.class)`, but does not handle string-form `getSystemService`, reflection, or calls inside precompiled dependencies. The Demo source uses `android.bluetooth.*` types, and the Debug APK can be inspected with `dexdump` to verify the rewrite. After the WS connection drops, call `configure` again before scanning or connecting.
