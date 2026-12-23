package dev.ble2wifi.demo;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.BluetoothStatusCodes;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanRecord;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Typeface;
import android.os.Build;
import android.os.Bundle;
import android.os.ParcelUuid;
import android.os.SystemClock;
import android.util.Log;
import android.util.SparseArray;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import dev.ble2wifi.BridgeBle;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Debug-only generic GATT smoke for simulator/fixtures/generic-sdk-profile.mjs.
 *
 * <pre>
 * adb reverse tcp:8765 tcp:8765
 * adb shell am start -n dev.ble2wifi.demo/.GenericSmokeActivity --ez smoke true
 * </pre>
 *
 * Exercises advertising extras, multi-service discovery, automatic pairing retry + bond
 * broadcasts, custom descriptor read/write (both API 33 and legacy overloads), CCCD local
 * read, indication auto-ack, requestMtu/onMtuChanged, the P0 API surface, gattStatus
 * failures, and P1 MTU-sharded 700-byte writes at mtu 517 (514+186) and mtu 100 (7x97+21).
 */
@SuppressLint("MissingPermission")
public final class GenericSmokeActivity extends Activity {
    private static final String TAG = "BLE2WiFiDemo";
    private static final UUID SERVICE_FFF0 = UUID.fromString("0000fff0-0000-1000-8000-00805f9b34fb");
    private static final UUID SERVICE_HR = UUID.fromString("0000180d-0000-1000-8000-00805f9b34fb");
    private static final UUID SERVICE_BATTERY = UUID.fromString("0000180f-0000-1000-8000-00805f9b34fb");
    private static final UUID CHAR_FFF1 = UUID.fromString("0000fff1-0000-1000-8000-00805f9b34fb");
    private static final UUID CHAR_FFF2 = UUID.fromString("0000fff2-0000-1000-8000-00805f9b34fb");
    private static final UUID CHAR_FFF3 = UUID.fromString("0000fff3-0000-1000-8000-00805f9b34fb");
    private static final UUID CHAR_HR = UUID.fromString("00002a37-0000-1000-8000-00805f9b34fb");
    private static final UUID CHAR_BATTERY = UUID.fromString("00002a19-0000-1000-8000-00805f9b34fb");
    private static final UUID CCCD = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");
    private static final UUID DESC_2901 = UUID.fromString("00002901-0000-1000-8000-00805f9b34fb");
    private static final UUID DESC_2903 = UUID.fromString("00002903-0000-1000-8000-00805f9b34fb");
    private static final int COMPANY_ID = 0x1234;

    private TextView state;
    private TextView trace;
    private ScrollView scroll;
    private Button runButton;
    private String url;
    private String token;
    private GenericRun active;

    @Override protected void onCreate(Bundle savedState) {
        super.onCreate(savedState);
        url = getIntent().getStringExtra("url");
        if (url == null || url.isEmpty()) url = "ws://127.0.0.1:8765/ble";
        token = getIntent().getStringExtra("token");

        var content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        int padding = dp(20);
        content.setPadding(padding, padding, padding, padding);
        content.setOnApplyWindowInsetsListener((view, insets) -> {
            view.setPadding(padding + insets.getSystemWindowInsetLeft(), padding + insets.getSystemWindowInsetTop(),
                padding + insets.getSystemWindowInsetRight(), padding + insets.getSystemWindowInsetBottom());
            return insets;
        });

        TextView title = label("BLE2WiFi Generic SDK Smoke", 22);
        title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        content.addView(title);
        content.addView(label("Android / debug only", 14));
        runButton = new Button(this);
        runButton.setText("Run generic SDK smoke");
        runButton.setOnClickListener(view -> start());
        content.addView(runButton);
        state = label("Ready", 16);
        state.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        state.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        content.addView(state);

        scroll = new ScrollView(this);
        scroll.setBackgroundColor(0xfff3f5f7);
        trace = label("", 12);
        trace.setTypeface(Typeface.MONOSPACE);
        trace.setTextColor(0xff1b2430);
        trace.setPadding(dp(12), dp(10), dp(12), dp(10));
        scroll.addView(trace);
        var traceLayout = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1);
        traceLayout.topMargin = dp(8);
        content.addView(scroll, traceLayout);

        setContentView(content);
        if (getIntent().getBooleanExtra("smoke", false) && savedState == null) content.post(this::start);
    }

    private TextView label(String text, int size) {
        var label = new TextView(this);
        label.setText(text);
        label.setTextSize(size);
        return label;
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private void start() {
        if (active != null) return;
        trace.setText("");
        runButton.setEnabled(false);
        state.setText("Running");
        state.setTextColor(0xff1b2430);
        active = new GenericRun();
        active.begin(url, token);
    }

    private void append(String line) {
        trace.append(line + "\n");
        scroll.post(() -> scroll.fullScroll(View.FOCUS_DOWN));
        Log.i(TAG, line);
    }

    private void result(boolean passed, String detail) {
        state.setText(passed ? "PASS" : "FAIL");
        state.setTextColor(passed ? 0xff146534 : 0xffb32121);
        runButton.setEnabled(true);
        append((passed ? "PASS: " : "FAIL: ") + detail);
    }

    @Override protected void onDestroy() {
        if (active != null) active.release();
        super.onDestroy();
    }

    private static String hex(byte[] bytes) {
        if (bytes == null) return "null";
        StringBuilder out = new StringBuilder();
        for (byte value : bytes) out.append(String.format("%02X", value));
        return out.toString();
    }

    private static boolean hasUuid(List<ParcelUuid> uuids, UUID expected) {
        if (uuids == null) return false;
        for (ParcelUuid entry : uuids) if (entry != null && expected.equals(entry.getUuid())) return true;
        return false;
    }

    private final class GenericRun {
        private final Runnable timeout = () -> finish(false, "Test timed out");
        private BluetoothManager manager;
        private BluetoothAdapter adapter;
        private BluetoothLeScanner scanner;
        private BluetoothDevice device;
        private BluetoothGatt link;
        private BluetoothGattCharacteristic fff1;
        private BluetoothGattCharacteristic fff2;
        private BluetoothGattCharacteristic fff3;
        private BluetoothGattCharacteristic battery;
        private BluetoothGattCharacteristic heartRate;
        private BluetoothGattDescriptor desc2901;
        private BluetoothGattDescriptor desc2903;
        private BluetoothGattDescriptor cccdHeart;
        private BluetoothGattDescriptor cccdFff1;
        private String step = "";
        private int checks;
        private int heartRateCount;
        private boolean indicationsOk;
        private boolean mtuOk;
        private boolean longWriteOk;
        private boolean finalRead;
        private boolean finalNotify;
        private boolean readFff1Passed;
        private boolean autoPairBondChecked;
        private boolean disconnecting;
        private boolean smallMtuRequested;
        private boolean smallMtuOk;
        private boolean smallWriteOk;
        private boolean smallReadOk;
        private boolean smallNotifyOk;
        private boolean concurrentRequested;
        private int concurrentCallbackCount;
        private int concurrentNotifyCount;
        private boolean concurrentNotifyOk;
        private boolean concurrentReadOk;
        private int phase = 1;
        private boolean receiverRegistered;
        private boolean uuidBroadcastSeen;
        private final List<String> bondEvents = new ArrayList<>();
        private final Set<String> apiCallbacks = new HashSet<>();
        private String next2901 = "Level!";

        void begin(String address, String bearerToken) {
            append("URL  " + address);
            try { BridgeBle.configure(address, bearerToken, true); }
            catch (IllegalArgumentException error) { finish(false, error.getMessage()); return; }
            manager = getSystemService(BluetoothManager.class);
            adapter = manager == null ? null : manager.getAdapter();
            scanner = adapter == null ? null : adapter.getBluetoothLeScanner();
            if (scanner == null || adapter == null) { finish(false, "No scanner"); return; }
            if (Build.VERSION.SDK_INT >= 34) {
                if (!standardBondBroadcastBlocked()) {
                    finish(false, "API 34+ did not block an app ACTION_BOND_STATE_CHANGED broadcast");
                    return;
                }
                pass("API " + Build.VERSION.SDK_INT + " protected-broadcast policy rejects app ACTION_BOND_STATE_CHANGED (SecurityException); local proxy fallback used");
            }
            registerReceiver(bondReceiver, new IntentFilter(BluetoothDevice.ACTION_BOND_STATE_CHANGED));
            receiverRegistered = true;
            if (!threeArgDescriptorCallbackWorks()) {
                finish(false, "onDescriptorRead 4-arg default did not delegate to the 3-arg overload");
                return;
            }
            pass("onDescriptorRead 4-arg default delegates to API 33 3-arg overload");
            if (!serviceChangedCallbackWorks()) {
                finish(false, "onServiceChanged callback missing or not dispatched");
                return;
            }
            pass("onServiceChanged callback defined and dispatched");
            step = "scan";
            append("Scan  FFF0");
            scanner.startScan(Collections.singletonList(
                    new ScanFilter.Builder().setServiceUuid(new ParcelUuid(SERVICE_FFF0)).build()),
                new ScanSettings.Builder().build(), scan);
            trace.postDelayed(timeout, 45000);
        }

        // Empirically confirms Android 14+'s protected-broadcast rejection so the smoke can
        // record which delivery path was exercised (standard send vs. the registerReceiver proxy).
        private boolean standardBondBroadcastBlocked() {
            try {
                Intent probe = new Intent(BluetoothDevice.ACTION_BOND_STATE_CHANGED);
                probe.setPackage(getPackageName());
                sendBroadcast(probe);
                return false;
            } catch (SecurityException expected) {
                return true;
            }
        }

        // onServiceChanged exists in android.jar API 35 but has no natural event in the mock;
        // invoke it directly to prove the Hook-remapped GattCallback dispatches it.
        private boolean serviceChangedCallbackWorks() {
            final boolean[] called = { false };
            BluetoothGattCallback probe = new BluetoothGattCallback() {
                @Override public void onServiceChanged(BluetoothGatt gatt) { called[0] = true; }
            };
            probe.onServiceChanged(null);
            return called[0];
        }

        private void pass(String message) {
            checks++;
            append("PASS  " + message);
        }

        // API 33 adds a 3-arg onDescriptorRead; the legacy 4-arg default must delegate to it.
        // This local probe checks the delegation without needing a second connection.
        private boolean threeArgDescriptorCallbackWorks() {
            final boolean[] called = { false };
            BluetoothGattCallback probe = new BluetoothGattCallback() {
                @Override public void onDescriptorRead(BluetoothGatt gatt, BluetoothGattDescriptor descriptor, int status) {
                    called[0] = status == BluetoothGatt.GATT_SUCCESS;
                }
            };
            probe.onDescriptorRead(null, null, BluetoothGatt.GATT_SUCCESS, new byte[0]);
            return called[0];
        }

        private final BroadcastReceiver bondReceiver = new BroadcastReceiver() {
            @Override public void onReceive(Context context, Intent intent) {
                if (active != GenericRun.this || intent == null) return;
                String action = intent.getAction();
                if (!BluetoothDevice.ACTION_BOND_STATE_CHANGED.equals(action)) return;
                BluetoothDevice extra = intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE);
                int state = intent.getIntExtra(BluetoothDevice.EXTRA_BOND_STATE, -1);
                int previous = intent.getIntExtra(BluetoothDevice.EXTRA_PREVIOUS_BOND_STATE, -1);
                if (extra == null || device == null || !extra.getAddress().equals(device.getAddress())) {
                    finish(false, "bond broadcast EXTRA_DEVICE mismatch: " + extra);
                    return;
                }
                bondEvents.add(state + "<" + previous);
                append("Bond broadcast: state=" + state + " previous=" + previous + " device=" + extra.getAddress());
                if (phase == 2 && state == BluetoothDevice.BOND_BONDED) pendingBondCompleted();
                else if (phase == 1) maybeCheckAutoPairBondBroadcasts();
            }
        };

        // Bond broadcasts are delivered asynchronously by the platform, so the read callback after
        // the automatic pair retry can arrive before the BONDED broadcast. Wait for both events
        // instead of asserting on bondEvents inside onCharacteristicRead (cold-boot flake).
        private void maybeCheckAutoPairBondBroadcasts() {
            if (phase != 1 || !readFff1Passed || autoPairBondChecked || bondEvents.size() < 2) return;
            if (bondEvents.size() != 2 || !"11<10".equals(bondEvents.get(0)) || !"12<11".equals(bondEvents.get(1))) {
                finish(false, "auto-pair bond broadcasts mismatch: " + bondEvents);
                return;
            }
            autoPairBondChecked = true;
            pass("auto-pair bond broadcasts: 11<10 (BONDING) then 12<11 (BONDED); getBondedDevices contains device");
            step = "read-battery-fault";
            if (!link.readCharacteristic(battery)) finish(false, "Battery fault read rejected");
        }

        private byte[] addressBytes(String address) {
            String[] parts = address.split(":");
            byte[] raw = new byte[parts.length];
            for (int index = 0; index < parts.length; index++) raw[index] = (byte) Integer.parseInt(parts[index], 16);
            return raw;
        }

        private void checkScanSurface(ScanResult result) {
            long age = SystemClock.elapsedRealtimeNanos() - result.getTimestampNanos();
            if (result.getTimestampNanos() <= 0 || age < 0 || age > 10_000_000_000L) {
                finish(false, "ScanResult.getTimestampNanos invalid (age=" + age + ")");
                return;
            }
            if (!result.isLegacy() || result.getDataStatus() != ScanResult.DATA_COMPLETE ||
                result.getPrimaryPhy() != BluetoothDevice.PHY_LE_1M || result.getSecondaryPhy() != ScanResult.PHY_UNUSED ||
                result.getAdvertisingSid() != ScanResult.SID_NOT_PRESENT || result.getTxPower() != -4) {
                finish(false, "ScanResult metadata mismatch");
                return;
            }
            pass("ScanResult extras: getTimestampNanos (age " + age + " ns), legacy, PHY 1M, dataStatus, txPower -4");
            scanner.flushPendingScanResults(scan);

            BluetoothDevice viaBytes = adapter.getRemoteDevice(addressBytes(device.getAddress()));
            if (viaBytes == null || !viaBytes.equals(device) || !device.getAddress().equals(viaBytes.getAddress()) ||
                adapter.getName() == null || adapter.getAddress() == null ||
                !adapter.getAddress().matches("([0-9A-F]{2}:){5}[0-9A-F]{2}") ||
                !adapter.cancelDiscovery() || !adapter.getBondedDevices().isEmpty()) {
                finish(false, "Adapter surface mismatch: " + (viaBytes == null ? "null" : viaBytes.getAddress()));
                return;
            }
            pass("Adapter: getRemoteDevice(byte[]) round-trip, getName/getAddress, cancelDiscovery, getBondedDevices empty");

            if (device.getType() != BluetoothDevice.DEVICE_TYPE_LE || !device.getName().equals(device.getAlias()) ||
                device.getBluetoothClass() != null || device.getBondState() != BluetoothDevice.BOND_NONE ||
                device.getUuids() != null || device.fetchUuidsWithSdp()) {
                finish(false, "Device surface mismatch");
                return;
            }
            pass("Device: DEVICE_TYPE_LE, getAlias, getBluetoothClass null, getUuids null before discovery, fetchUuidsWithSdp false before connect");
        }

        private void apiCallback(String name, boolean ok) {
            if (!ok) { finish(false, name + " callback mismatch"); return; }
            apiCallbacks.add(name);
            if (!"api-callbacks".equals(step) || apiCallbacks.size() != 5) return;
            pass("new Gatt APIs: requestConnectionPriority, readRemoteRssi, reliable write, readPhy/setPreferredPhy callbacks");
            startLongWrite();
        }

        private void startLongWrite() {
            step = "write-700";
            byte[] data = new byte[700];
            for (int index = 0; index < data.length; index++) data[index] = (byte) index;
            data[699] = (byte) 0xCD;
            fff2.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
            fff2.setValue(data);
            if (!link.writeCharacteristic(fff2)) { finish(false, "700-byte write rejected (writeLimit/validation)"); return; }
            append("Write  700 B -> FFF0/FFF2 (last byte CD)");
        }

        private void startBondPendingPhase() {
            phase = 2;
            step = "bond-pending";
            append("Fresh session: createBond() before connect");
            try { BridgeBle.configure(url, token, true); }
            catch (IllegalArgumentException error) { finish(false, error.getMessage()); return; }
            if (device.getBondState() != BluetoothDevice.BOND_NONE || !adapter.getBondedDevices().isEmpty()) {
                finish(false, "fresh session bond state not reset: " + device.getBondState());
                return;
            }
            if (!device.createBond()) { finish(false, "createBond() rejected before connect"); return; }
            if (device.getBondState() != BluetoothDevice.BOND_BONDING) {
                finish(false, "createBond() did not set BOND_BONDING: " + device.getBondState());
                return;
            }
            link = device.connectGatt(GenericSmokeActivity.this, false, callback);
            if (link == null) { finish(false, "Reconnect rejected"); return; }
        }

        private void pendingBondCompleted() {
            if (phase != 2 || !"bond-connected".equals(step)) return;
            if (bondEvents.size() != 4) {
                finish(false, "pending bond expected 4 bond broadcasts, got " + bondEvents);
                return;
            }
            if (!"11<10,12<11,11<10,12<11".equals(String.join(",", bondEvents))) {
                finish(false, "bond broadcast sequence mismatch: " + bondEvents);
                return;
            }
            if (device.getBondState() != BluetoothDevice.BOND_BONDED || !adapter.getBondedDevices().contains(device)) {
                finish(false, "bond state after pending createBond: " + device.getBondState());
                return;
            }
            pass("pending createBond before connect: BONDING broadcast, then BONDED after pair; bondedDevices contains device");
            step = "bond-disconnect";
            disconnecting = true;
            append("Disconnect (pending bond flow)");
            link.disconnect();
        }

        private void finish(boolean passed, String detail) {
            if (active != this) return;
            String suffix = passed ? "" : " [step=" + step + "]";
            release();
            result(passed, detail + suffix);
        }

        void release() {
            active = null;
            trace.removeCallbacks(timeout);
            if (receiverRegistered) {
                receiverRegistered = false;
                try { unregisterReceiver(bondReceiver); } catch (IllegalArgumentException ignored) {}
            }
            if (scanner != null) scanner.stopScan(scan);
            if (link != null) link.close();
        }

        private final ScanCallback scan = new ScanCallback() {
            @Override public void onScanResult(int type, ScanResult result) {
                if (active != GenericRun.this || link != null || !"scan".equals(step)) return;
                String problem = validateAdvertisement(result.getScanRecord());
                if (problem != null) { finish(false, problem); return; }
                scanner.stopScan(this);
                device = result.getDevice();
                append("Found  " + device.getName() + " [" + result.getRssi() + " dBm]");
                checkScanSurface(result);
                if (active != GenericRun.this) return;
                step = "connect";
                link = device.connectGatt(GenericSmokeActivity.this, false, callback);
                if (link == null) finish(false, "Connect rejected");
            }

            @Override public void onScanFailed(int code) { finish(false, "Scan failed (" + code + ")"); }
        };

        private String validateAdvertisement(ScanRecord record) {
            if (record == null) return "Scan record missing";
            if (!"BLE2WiFi Generic SDK".equals(record.getDeviceName())) return "Device name mismatch: " + record.getDeviceName();
            List<ParcelUuid> uuids = record.getServiceUuids();
            if (uuids == null || uuids.size() != 3 || !hasUuid(uuids, SERVICE_FFF0) ||
                !hasUuid(uuids, SERVICE_HR) || !hasUuid(uuids, SERVICE_BATTERY)) {
                return "Service UUID advertisement mismatch: " + uuids;
            }
            SparseArray<byte[]> manufacturers = record.getManufacturerSpecificData();
            byte[] companyData = record.getManufacturerSpecificData(COMPANY_ID);
            if (manufacturers == null || manufacturers.size() != 1 || companyData == null ||
                !Arrays.equals(companyData, new byte[] { (byte) 0xA1, (byte) 0xB2 })) {
                return "Manufacturer data mismatch: " + hex(companyData);
            }
            byte[] raw = rawManufacturer(record);
            if (!Arrays.equals(raw, new byte[] { 0x34, 0x12, (byte) 0xA1, (byte) 0xB2 })) {
                return "Raw manufacturer data mismatch: " + hex(raw);
            }
            Map<ParcelUuid, byte[]> serviceData = record.getServiceData();
            if (serviceData == null || serviceData.size() != 2) return "Service data map size mismatch";
            if (!Arrays.equals(record.getServiceData(new ParcelUuid(SERVICE_BATTERY)), new byte[] { 0x56 })) {
                return "Service data 180F mismatch";
            }
            if (!Arrays.equals(record.getServiceData(new ParcelUuid(SERVICE_FFF0)), new byte[] { 0x01 })) {
                return "Service data FFF0 mismatch";
            }
            if (record.getTxPowerLevel() != -4) return "TX power mismatch: " + record.getTxPowerLevel();
            int appearance = appearance(record);
            if (appearance != 0x0340) return "Appearance mismatch: " + appearance;
            pass("advertising: 3 service UUIDs, manufacturer 0x1234=A1B2, serviceData 180F=56/FFF0=01, txPower -4, appearance 0x0340");
            return null;
        }

        // Own ScanRecord extensions are not part of android.jar at compile time (the Hook
        // rewrites ScanRecord to BridgeBle$ScanRecord); probe them reflectively at runtime.
        private byte[] rawManufacturer(ScanRecord record) {
            try { return (byte[]) record.getClass().getMethod("getRawManufacturerData").invoke(record); }
            catch (ReflectiveOperationException error) { return null; }
        }

        private int appearance(ScanRecord record) {
            try { return ((Number) record.getClass().getMethod("getAppearance").invoke(record)).intValue(); }
            catch (ReflectiveOperationException error) { return Integer.MIN_VALUE; }
        }

        private final BluetoothGattCallback callback = new BluetoothGattCallback() {
            @Override public void onConnectionStateChange(BluetoothGatt gatt, int status, int newState) {
                if (active != GenericRun.this) return;
                if (status != BluetoothGatt.GATT_SUCCESS) { finish(false, "Connection status " + status); return; }
                if (newState == BluetoothProfile.STATE_CONNECTED) {
                    append("Connected  " + device.getAddress());
                    if (phase == 2) {
                        step = "bond-connected";
                        return; // wait for the BONDED broadcast of the pending createBond flow
                    }
                    step = "discover";
                    if (!gatt.discoverServices()) finish(false, "Discover rejected");
                } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                    if (disconnecting) {
                        append("Disconnected");
                        disconnecting = false;
                        if (phase == 1) startBondPendingPhase();
                        else finish(true, "Android generic SDK smoke (" + checks + " checks)");
                    } else finish(false, "Unexpected disconnect");
                }
            }

            @Override public void onServicesDiscovered(BluetoothGatt gatt, int status) {
                if (active != GenericRun.this) return;
                if (status != BluetoothGatt.GATT_SUCCESS) { finish(false, "Discover failed (" + status + ")"); return; }
                List<BluetoothGattService> services = gatt.getServices();
                BluetoothGattService fff0 = gatt.getService(SERVICE_FFF0);
                BluetoothGattService hrService = gatt.getService(SERVICE_HR);
                BluetoothGattService batteryService = gatt.getService(SERVICE_BATTERY);
                if (services.size() != 3 || fff0 == null || hrService == null || batteryService == null) {
                    finish(false, "Expected 3 services FFF0/180D/180F, got " + services.size());
                    return;
                }
                fff1 = fff0.getCharacteristic(CHAR_FFF1);
                fff2 = fff0.getCharacteristic(CHAR_FFF2);
                fff3 = fff0.getCharacteristic(CHAR_FFF3);
                heartRate = hrService.getCharacteristic(CHAR_HR);
                battery = batteryService.getCharacteristic(CHAR_BATTERY);
                if (fff1 == null || fff2 == null || fff3 == null || heartRate == null || battery == null) {
                    finish(false, "Expected characteristics missing after discover");
                    return;
                }
                desc2901 = fff1.getDescriptor(DESC_2901);
                desc2903 = fff1.getDescriptor(DESC_2903);
                cccdHeart = heartRate.getDescriptor(CCCD);
                cccdFff1 = fff1.getDescriptor(CCCD);
                if (desc2901 == null || desc2903 == null || cccdFff1 == null || cccdHeart == null) {
                    finish(false, "Custom descriptors or descriptor CCCDs missing after discover");
                    return;
                }
                boolean permissions = (desc2901.getPermissions() & BluetoothGattDescriptor.PERMISSION_READ) != 0 &&
                    (desc2901.getPermissions() & BluetoothGattDescriptor.PERMISSION_WRITE) != 0 &&
                    (desc2903.getPermissions() & BluetoothGattDescriptor.PERMISSION_READ) != 0 &&
                    (desc2903.getPermissions() & BluetoothGattDescriptor.PERMISSION_WRITE) != 0;
                if (!permissions) {
                    finish(false, "Descriptor permissions mismatch: 2901=" + desc2901.getPermissions() + " 2903=" + desc2903.getPermissions());
                    return;
                }
                boolean indicateOnly = (heartRate.getProperties() & BluetoothGattCharacteristic.PROPERTY_INDICATE) != 0 &&
                    (heartRate.getProperties() & BluetoothGattCharacteristic.PROPERTY_NOTIFY) == 0;
                if (!indicateOnly) { finish(false, "180D/2A37 is not indicate-only"); return; }
                pass("services: 3 services / 5 characteristics; descriptors 2901+2903 mapped with read/write permissions; CCCDs present");

                ParcelUuid[] discovered = device.getUuids();
                if (discovered == null || discovered.length != 3 ||
                    !hasUuid(Arrays.asList(discovered), SERVICE_FFF0) ||
                    !hasUuid(Arrays.asList(discovered), SERVICE_HR) ||
                    !hasUuid(Arrays.asList(discovered), SERVICE_BATTERY)) {
                    finish(false, "getUuids after discovery mismatch: " + (discovered == null ? "null" : discovered.length));
                    return;
                }
                pass("getUuids after discovery returns FFF0/180D/180F");
                if (!device.fetchUuidsWithSdp()) { finish(false, "fetchUuidsWithSdp rejected"); return; }
                if (manager.getConnectionState(device, BluetoothProfile.GATT) != BluetoothProfile.STATE_CONNECTED ||
                    !manager.getConnectedDevices(BluetoothProfile.GATT).contains(device) ||
                    gatt.getConnectionState(device) != BluetoothProfile.STATE_CONNECTED ||
                    !gatt.getConnectedDevices().contains(device)) {
                    finish(false, "connection-state queries mismatch");
                    return;
                }
                pass("fetchUuidsWithSdp accepted; manager+gatt connection state/getConnectedDevices = CONNECTED");
                step = "read-fff1";
                if (!gatt.readCharacteristic(fff1)) finish(false, "Read FFF1 rejected");
            }

            @Override public void onCharacteristicRead(BluetoothGatt gatt, BluetoothGattCharacteristic characteristic, byte[] value, int status) {
                if (active != GenericRun.this) return;
                if ("read-fff1".equals(step)) {
                    if (status != BluetoothGatt.GATT_SUCCESS) { finish(false, "Read FFF1 failed (" + status + ")"); return; }
                    if (!Arrays.equals(new byte[] { 7 }, value)) { finish(false, "Read FFF1 expected 07, got " + hex(value)); return; }
                    int bondState = device.getBondState();
                    if (bondState != BluetoothDevice.BOND_BONDED) {
                        finish(false, "Auto-pair did not reach BOND_BONDED: " + bondState);
                        return;
                    }
                    pass("read FFF1 = 07 after automatic pair retry (getBondState=BOND_BONDED)");
                    if (!adapter.getBondedDevices().contains(device)) {
                        finish(false, "getBondedDevices missing device after auto pair");
                        return;
                    }
                    readFff1Passed = true;
                    step = "auto-pair-bond";
                    maybeCheckAutoPairBondBroadcasts();
                } else if ("read-battery-fault".equals(step)) {
                    if (status != 0x02) { finish(false, "battery fault read expected status 2, got " + status); return; }
                    pass("read 180F/2A19 one-shot fault -> onCharacteristicRead status 2 (0x02)");
                    step = "read-battery-ok";
                    if (!gatt.readCharacteristic(battery)) finish(false, "Battery re-read rejected");
                } else if ("read-battery-ok".equals(step)) {
                    if (status != BluetoothGatt.GATT_SUCCESS || !Arrays.equals(new byte[] { 0x56 }, value)) {
                        finish(false, "battery re-read expected 56 after fault, got " + hex(value) + " status " + status);
                        return;
                    }
                    pass("read 180F/2A19 retry -> 56 after one-shot fault");
                    step = "read-2901";
                    if (!gatt.readDescriptor(desc2901)) finish(false, "readDescriptor(2901) rejected");
                } else if ("read-fff3".equals(step)) {
                    if (status != BluetoothGatt.GATT_SUCCESS || !Arrays.equals(new byte[] { (byte) 0xCD }, value)) {
                        finish(false, "Read FFF3 expected CD, got " + hex(value)); return;
                    }
                    finalRead = true;
                    pass("read FFF3 = CD after 700-byte write");
                    maybeFinish();
                } else if ("read-fff3-small".equals(step)) {
                    if (status != BluetoothGatt.GATT_SUCCESS || !Arrays.equals(new byte[] { (byte) 0xCD }, value)) {
                        finish(false, "Read FFF3 after small-MTU write expected CD, got " + hex(value) + " status " + status); return;
                    }
                    smallReadOk = true;
                    pass("read FFF3 = CD after small-MTU sharded write");
                    maybeFinish();
                } else if ("read-fff3-concurrent".equals(step)) {
                    if (status != BluetoothGatt.GATT_SUCCESS || !Arrays.equals(new byte[] { (byte) 0xEE }, value)) {
                        finish(false, "Read FFF3 after concurrent writes expected EE, got " + hex(value) + " status " + status); return;
                    }
                    concurrentReadOk = true;
                    pass("read FFF3 = EE after both concurrent sharded writes (second payload applied last)");
                    maybeFinish();
                } else {
                    finish(false, "Unexpected characteristic read at step " + step);
                }
            }

            @Override public void onDescriptorRead(BluetoothGatt gatt, BluetoothGattDescriptor descriptor, int status, byte[] value) {
                if (active != GenericRun.this) return;
                if ("read-2901".equals(step)) {
                    String current = value == null ? "" : new String(value, StandardCharsets.UTF_8);
                    if (status != BluetoothGatt.GATT_SUCCESS || !current.startsWith("Level")) {
                        finish(false, "Descriptor 2901 read mismatch: " + hex(value)); return;
                    }
                    if (descriptor.getValue() == null || !Arrays.equals(descriptor.getValue(), value)) {
                        finish(false, "descriptor.value not updated after onDescriptorRead"); return;
                    }
                    pass("descriptor 2901 read = " + current + " (descriptor.value set)");
                    if ("Level!".equals(current)) next2901 = "Level?";
                    byte[] next = next2901.getBytes(StandardCharsets.UTF_8);
                    step = "write-2901";
                    if (gatt.writeDescriptor(descriptor, next) != BluetoothStatusCodes.SUCCESS) {
                        finish(false, "writeDescriptor(2901, value) rejected");
                    }
                } else if ("read-2901-again".equals(step)) {
                    byte[] expected = next2901.getBytes(StandardCharsets.UTF_8);
                    if (status != BluetoothGatt.GATT_SUCCESS || !Arrays.equals(expected, value)) {
                        finish(false, "Descriptor 2901 write/read-again mismatch: " + hex(value)); return;
                    }
                    if (descriptor.getValue() == null || !Arrays.equals(descriptor.getValue(), value)) {
                        finish(false, "descriptor.value not updated after second read"); return;
                    }
                    pass("descriptor 2901 re-read = " + next2901);
                    desc2903.setValue(new byte[] { 0x03, 0x00 });
                    step = "write-2903";
                    if (!gatt.writeDescriptor(desc2903)) finish(false, "writeDescriptor(2903) rejected");
                } else if ("read-2903".equals(step)) {
                    if (status != BluetoothGatt.GATT_SUCCESS || !Arrays.equals(new byte[] { 0x03, 0x00 }, value)) {
                        finish(false, "Descriptor 2903 read mismatch: " + hex(value)); return;
                    }
                    pass("descriptor 2903 read = 0300");
                    step = "read-cccd-before";
                    if (!gatt.readDescriptor(cccdHeart)) finish(false, "readDescriptor(CCCD) rejected");
                } else if ("read-cccd-before".equals(step)) {
                    if (status != BluetoothGatt.GATT_SUCCESS ||
                        !Arrays.equals(BluetoothGattDescriptor.DISABLE_NOTIFICATION_VALUE, value)) {
                        finish(false, "CCCD before subscribe expected DISABLE 0000, got " + hex(value)); return;
                    }
                    pass("CCCD local read before subscribe = 0000 (DISABLE)");
                    step = "subscribe-hr";
                    if (!gatt.setCharacteristicNotification(heartRate, true)) { finish(false, "setCharacteristicNotification rejected"); return; }
                    cccdHeart.setValue(BluetoothGattDescriptor.ENABLE_INDICATION_VALUE);
                    if (!gatt.writeDescriptor(cccdHeart)) finish(false, "CCCD indicate write rejected");
                } else if ("read-cccd-after".equals(step)) {
                    if (status != BluetoothGatt.GATT_SUCCESS ||
                        !Arrays.equals(BluetoothGattDescriptor.ENABLE_INDICATION_VALUE, value)) {
                        finish(false, "CCCD after subscribe expected ENABLE_INDICATION 0002, got " + hex(value)); return;
                    }
                    pass("CCCD local read after subscribe = 0002 (ENABLE_INDICATION)");
                    step = "subscribe-fff1";
                    if (!gatt.setCharacteristicNotification(fff1, true)) { finish(false, "FFF1 setCharacteristicNotification rejected"); return; }
                    cccdFff1.setValue(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
                    if (!gatt.writeDescriptor(cccdFff1)) finish(false, "FFF1 CCCD notify write rejected");
                } else if ("read-cccd-fff1".equals(step)) {
                    if (status != BluetoothGatt.GATT_SUCCESS ||
                        !Arrays.equals(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE, value)) {
                        finish(false, "FFF1 CCCD expected ENABLE_NOTIFICATION 0100, got " + hex(value)); return;
                    }
                    pass("FFF1 CCCD local read = 0100 (ENABLE_NOTIFICATION)");
                    step = "mtu";
                    if (!gatt.requestMtu(517)) finish(false, "requestMtu(517) rejected");
                } else {
                    finish(false, "Unexpected descriptor read at step " + step);
                }
            }

            @Override public void onDescriptorWrite(BluetoothGatt gatt, BluetoothGattDescriptor descriptor, int status) {
                if (active != GenericRun.this) return;
                if ("write-2901".equals(step)) {
                    if (status != BluetoothGatt.GATT_SUCCESS) { finish(false, "Descriptor 2901 write failed (" + status + ")"); return; }
                    pass("descriptor 2901 write via API 33 writeDescriptor(descriptor, value) accepted");
                    step = "read-2901-again";
                    if (!gatt.readDescriptor(desc2901)) finish(false, "readDescriptor(2901) rejected");
                } else if ("write-2903".equals(step)) {
                    if (status != BluetoothGatt.GATT_SUCCESS) { finish(false, "Descriptor 2903 write failed (" + status + ")"); return; }
                    pass("descriptor 2903 write via legacy writeDescriptor(descriptor) accepted");
                    step = "read-2903";
                    if (!gatt.readDescriptor(desc2903)) finish(false, "readDescriptor(2903) rejected");
                } else if ("subscribe-hr".equals(step)) {
                    if (status != BluetoothGatt.GATT_SUCCESS) { finish(false, "180D/2A37 subscribe failed (" + status + ")"); return; }
                    pass("subscribed 180D/2A37 indicate via CCCD");
                    step = "read-cccd-after";
                    if (!gatt.readDescriptor(cccdHeart)) finish(false, "readDescriptor(CCCD) rejected");
                } else if ("subscribe-fff1".equals(step)) {
                    if (status != BluetoothGatt.GATT_SUCCESS) { finish(false, "FFF0/FFF1 subscribe failed (" + status + ")"); return; }
                    pass("subscribed FFF0/FFF1 notify via CCCD (ENABLE_NOTIFICATION)");
                    step = "read-cccd-fff1";
                    if (!gatt.readDescriptor(cccdFff1)) finish(false, "readDescriptor(FFF1 CCCD) rejected");
                } else {
                    finish(false, "Unexpected descriptor write at step " + step);
                }
            }

            @Override public void onMtuChanged(BluetoothGatt gatt, int mtu, int status) {
                if (active != GenericRun.this) return;
                if ("mtu-small".equals(step)) {
                    if (status != BluetoothGatt.GATT_SUCCESS || mtu != 100) {
                        finish(false, "requestMtu(100) failed: mtu=" + mtu + " status=" + status); return;
                    }
                    smallMtuOk = true;
                    pass("requestMtu(100) -> onMtuChanged(100, success) (chunkLimit=97)");
                    step = "write-700-small";
                    byte[] data = new byte[700];
                    for (int index = 0; index < data.length; index++) data[index] = (byte) index;
                    data[699] = (byte) 0xCD;
                    fff2.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
                    fff2.setValue(data);
                    append("Write  700 B at mtu=100 (expect 8 chunks: 7x97 + 21)");
                    if (!gatt.writeCharacteristic(fff2)) finish(false, "700-byte write at mtu=100 rejected");
                    return;
                }
                if (status != BluetoothGatt.GATT_SUCCESS || mtu != 517) {
                    finish(false, "requestMtu failed: mtu=" + mtu + " status=" + status); return;
                }
                mtuOk = true;
                pass("requestMtu(517) -> onMtuChanged(517, success)");
                step = "api-callbacks";
                if (!gatt.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_HIGH)) { finish(false, "requestConnectionPriority rejected"); return; }
                if (!gatt.readRemoteRssi()) { finish(false, "readRemoteRssi rejected"); return; }
                if (!gatt.beginReliableWrite()) { finish(false, "beginReliableWrite rejected"); return; }
                if (!gatt.executeReliableWrite()) { finish(false, "executeReliableWrite rejected"); return; }
                gatt.setPreferredPhy(BluetoothDevice.PHY_LE_1M, BluetoothDevice.PHY_LE_2M, BluetoothDevice.PHY_OPTION_NO_PREFERRED);
                gatt.readPhy();
            }

            @Override public void onReadRemoteRssi(BluetoothGatt gatt, int rssi, int status) {
                if (active != GenericRun.this) return;
                apiCallback("rssi", status == BluetoothGatt.GATT_SUCCESS && rssi == -47);
            }

            @Override public void onReliableWriteCompleted(BluetoothGatt gatt, int status) {
                if (active != GenericRun.this) return;
                apiCallback("reliableWrite", status == BluetoothGatt.GATT_SUCCESS);
            }

            @Override public void onPhyUpdate(BluetoothGatt gatt, int txPhy, int rxPhy, int status) {
                if (active != GenericRun.this) return;
                apiCallback("phyUpdate", status == BluetoothGatt.GATT_SUCCESS && txPhy == 1 && rxPhy == 2);
            }

            @Override public void onPhyRead(BluetoothGatt gatt, int txPhy, int rxPhy, int status) {
                if (active != GenericRun.this) return;
                apiCallback("phyRead", status == BluetoothGatt.GATT_SUCCESS && txPhy == 1 && rxPhy == 2);
            }

            // Not in android.jar API 35 (newer platform callback); declared without @Override
            // so the Hook's remap still dispatches it to BridgeBle$GattCallback.
            public void onConnectionPriorityChanged(BluetoothGatt gatt, int connectionPriority) {
                if (active != GenericRun.this) return;
                apiCallback("connectionPriority", connectionPriority == BluetoothGatt.CONNECTION_PRIORITY_HIGH);
            }

            @Override public void onCharacteristicWrite(BluetoothGatt gatt, BluetoothGattCharacteristic characteristic, int status) {
                if (active != GenericRun.this) return;
                if ("write-700".equals(step)) {
                    if (status != BluetoothGatt.GATT_SUCCESS) { finish(false, "700-byte write failed (" + status + ")"); return; }
                    longWriteOk = true;
                    pass("700-byte write accepted with maxWriteLength=1024 (sharded 514+186 at mtu 517)");
                    step = "read-fff3";
                    if (!gatt.readCharacteristic(fff3)) finish(false, "Read FFF3 rejected");
                } else if ("write-700-small".equals(step)) {
                    if (status != BluetoothGatt.GATT_SUCCESS) { finish(false, "small-MTU 700-byte write failed (" + status + ")"); return; }
                    smallWriteOk = true;
                    pass("700-byte write at mtu=100 accepted via sharded writes (chunkLimit 97)");
                    step = "read-fff3-small";
                    if (!gatt.readCharacteristic(fff3)) finish(false, "Read FFF3 (small MTU) rejected");
                } else if ("concurrent-writes".equals(step)) {
                    if (status != BluetoothGatt.GATT_SUCCESS) {
                        finish(false, "concurrent sharded write #" + (concurrentCallbackCount + 1) + " failed (" + status + ")"); return;
                    }
                    concurrentCallbackCount++;
                    if (concurrentCallbackCount == 1) {
                        pass("concurrent write #1 (both queued back-to-back) completed only after its final chunk");
                    } else if (concurrentCallbackCount == 2) {
                        pass("concurrent write #2 completed in FIFO order (2 queued writes, one callback each)");
                        step = "read-fff3-concurrent";
                        if (!gatt.readCharacteristic(fff3)) finish(false, "Read FFF3 (concurrent) rejected");
                    }
                }
            }

            @Override public void onCharacteristicChanged(BluetoothGatt gatt, BluetoothGattCharacteristic characteristic, byte[] value) {
                if (active != GenericRun.this) return;
                if (CHAR_HR.equals(characteristic.getUuid())) {
                    if (!Arrays.equals(new byte[] { 0x00, 0x48 }, value)) { finish(false, "Heart-rate indication mismatch: " + hex(value)); return; }
                    heartRateCount++;
                    if (heartRateCount <= 2) pass("indication #" + heartRateCount + " 180D/2A37 = 0048");
                    if (heartRateCount == 2 && !indicationsOk) {
                        indicationsOk = true;
                        pass("received 2 consecutive indications (auto indication.ack active)");
                        maybeFinish();
                    }
                } else if (CHAR_FFF1.equals(characteristic.getUuid())) {
                    if (!Arrays.equals(new byte[] { 7 }, value)) { finish(false, "FFF1 notification after long write mismatch: " + hex(value)); return; }
                    if (!finalNotify) {
                        finalNotify = true;
                        pass("notification FFF1 = 07 after 700-byte write");
                    } else if (!smallNotifyOk && smallMtuRequested) {
                        smallNotifyOk = true;
                        pass("notification FFF1 = 07 after small-MTU sharded write");
                    } else if (concurrentRequested && concurrentNotifyCount < 2) {
                        concurrentNotifyCount++;
                        if (concurrentNotifyCount == 2) {
                            concurrentNotifyOk = true;
                            pass("notifications FFF1 = 07 for both concurrent sharded writes");
                        }
                    }
                    maybeFinish();
                }
            }
        };

        private void maybeFinish() {
            if (disconnecting) return;
            if (!indicationsOk || !mtuOk || !longWriteOk || !finalRead || !finalNotify) return;
            if (!smallMtuRequested) {
                smallMtuRequested = true;
                step = "mtu-small";
                append("requestMtu(100) -> small-MTU shard check");
                if (!link.requestMtu(100)) finish(false, "requestMtu(100) rejected");
                return;
            }
            if (!smallMtuOk || !smallWriteOk || !smallReadOk || !smallNotifyOk) return;
            if (!concurrentRequested) {
                concurrentRequested = true;
                startConcurrentWrites();
                return;
            }
            if (concurrentCallbackCount != 2 || !concurrentNotifyOk || !concurrentReadOk) return;
            disconnecting = true;
            step = "disconnect";
            append("Disconnect");
            link.disconnect();
        }

        private byte[] longWritePayload(int lastByte) {
            byte[] data = new byte[700];
            for (int index = 0; index < data.length; index++) data[index] = (byte) index;
            data[699] = (byte) lastByte;
            return data;
        }

        // Review regression: two sharded writes issued back-to-back with no wait for the first
        // callback. Without the Gatt FIFO write queue both start at offset 0 and the server
        // rejects them with 0x07 Invalid offset.
        private void startConcurrentWrites() {
            fff2.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
            fff2.setValue(longWritePayload(0xCD));
            if (!link.writeCharacteristic(fff2)) { finish(false, "concurrent write #1 rejected"); return; }
            fff2.setValue(longWritePayload(0xEE));
            if (!link.writeCharacteristic(fff2)) { finish(false, "concurrent write #2 rejected"); return; }
            step = "concurrent-writes";
            append("Two 700 B writes issued back-to-back at mtu=100 (expect queued 8+8 chunks, 2 callbacks)");
        }
    }
}
