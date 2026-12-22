package dev.ble2wifi.demo;

import android.annotation.SuppressLint;
import android.app.Activity;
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
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Typeface;
import android.os.Bundle;
import android.os.ParcelUuid;
import android.util.Log;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import dev.ble2wifi.BridgeBle;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.UUID;

/**
 * Debug-only P0 GATT error-status smoke for android/demo/p0-gatt-status-fixture.mjs.
 *
 * <pre>
 * node android/demo/p0-gatt-status-fixture.mjs
 * adb reverse tcp:8766 tcp:8766
 * adb shell am start -n dev.ble2wifi.demo/.GattStatusSmokeActivity --ez smoke true --es url ws://127.0.0.1:8766/ble
 * </pre>
 *
 * The fixture answers read (first attempt), write, descriptor read/write, subscribe, MTU and
 * pair requests with {"ok":false,"error":...,"gattStatus":...}. The activity asserts that each
 * failure surfaces through the matching Android BluetoothGattCallback status and that pair
 * failure keeps the legacy bond behavior (BONDING -> NONE broadcast, no status callback).
 */
@SuppressLint("MissingPermission")
public final class GattStatusSmokeActivity extends Activity {
    private static final String TAG = "BLE2WiFiDemo";
    private static final UUID SERVICE_FFF0 = UUID.fromString("0000fff0-0000-1000-8000-00805f9b34fb");
    private static final UUID SERVICE_HR = UUID.fromString("0000180d-0000-1000-8000-00805f9b34fb");
    private static final UUID CHAR_FFF1 = UUID.fromString("0000fff1-0000-1000-8000-00805f9b34fb");
    private static final UUID CHAR_FFF2 = UUID.fromString("0000fff2-0000-1000-8000-00805f9b34fb");
    private static final UUID CHAR_HR = UUID.fromString("00002a37-0000-1000-8000-00805f9b34fb");
    private static final UUID CCCD = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");
    private static final UUID DESC_2901 = UUID.fromString("00002901-0000-1000-8000-00805f9b34fb");

    // Distinct non-zero ATT statuses the scripted fixture returns per operation.
    private static final int STATUS_READ = 0x02;
    private static final int STATUS_WRITE = 0x03;
    private static final int STATUS_DESCRIPTOR_READ = 0x0A;
    private static final int STATUS_DESCRIPTOR_WRITE = 0x08;
    private static final int STATUS_SUBSCRIBE = 0x05;
    private static final int STATUS_MTU = 0x06;

    private TextView state;
    private TextView trace;
    private ScrollView scroll;
    private Button runButton;
    private String url;
    private String token;
    private StatusRun active;

    @Override protected void onCreate(Bundle savedState) {
        super.onCreate(savedState);
        url = getIntent().getStringExtra("url");
        if (url == null || url.isEmpty()) url = "ws://127.0.0.1:8766/ble";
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

        TextView title = label("BLE2WiFi GATT Status Smoke", 22);
        title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        content.addView(title);
        content.addView(label("Android / debug only", 14));
        runButton = new Button(this);
        runButton.setText("Run gattStatus smoke");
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
        active = new StatusRun();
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

    private final class StatusRun {
        private final Runnable timeout = () -> finish(false, "Test timed out");
        private BluetoothLeScanner scanner;
        private BluetoothDevice device;
        private BluetoothGatt link;
        private BluetoothGattCharacteristic fff1;
        private BluetoothGattCharacteristic fff2;
        private BluetoothGattCharacteristic heartRate;
        private BluetoothGattDescriptor desc2901;
        private BluetoothGattDescriptor cccdHeart;
        private String step = "";
        private int checks;
        private boolean disconnecting;
        private boolean receiverRegistered;
        private final List<String> bondEvents = new ArrayList<>();

        void begin(String address, String bearerToken) {
            append("URL  " + address);
            try { BridgeBle.configure(address, bearerToken, true); }
            catch (IllegalArgumentException error) { finish(false, error.getMessage()); return; }
            BluetoothManager manager = getSystemService(BluetoothManager.class);
            scanner = manager == null ? null : manager.getAdapter().getBluetoothLeScanner();
            if (scanner == null) { finish(false, "No scanner"); return; }
            registerReceiver(bondReceiver, new IntentFilter(BluetoothDevice.ACTION_BOND_STATE_CHANGED));
            receiverRegistered = true;
            step = "scan";
            append("Scan  FFF0");
            scanner.startScan(Collections.singletonList(
                    new ScanFilter.Builder().setServiceUuid(new ParcelUuid(SERVICE_FFF0)).build()),
                new ScanSettings.Builder().build(), scan);
            trace.postDelayed(timeout, 45000);
        }

        private void pass(String message) {
            checks++;
            append("PASS  " + message);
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
                if (active != StatusRun.this || link != null || !"scan".equals(step)) return;
                scanner.stopScan(this);
                device = result.getDevice();
                append("Found  " + device.getName());
                step = "connect";
                link = device.connectGatt(GattStatusSmokeActivity.this, false, callback);
                if (link == null) finish(false, "Connect rejected");
            }

            @Override public void onScanFailed(int code) { finish(false, "Scan failed (" + code + ")"); }
        };

        private final BluetoothGattCallback callback = new BluetoothGattCallback() {
            @Override public void onConnectionStateChange(BluetoothGatt gatt, int status, int newState) {
                if (active != StatusRun.this) return;
                if (status != BluetoothGatt.GATT_SUCCESS) { finish(false, "Connection status " + status); return; }
                if (newState == BluetoothProfile.STATE_CONNECTED) {
                    append("Connected");
                    step = "discover";
                    if (!gatt.discoverServices()) finish(false, "Discover rejected");
                } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                    if (disconnecting) finish(true, "Android GATT status smoke (" + checks + " checks)");
                    else finish(false, "Unexpected disconnect");
                }
            }

            @Override public void onServicesDiscovered(BluetoothGatt gatt, int status) {
                if (active != StatusRun.this) return;
                if (status != BluetoothGatt.GATT_SUCCESS) { finish(false, "Discover failed (" + status + ")"); return; }
                BluetoothGattService fff0 = gatt.getService(SERVICE_FFF0);
                BluetoothGattService hrService = gatt.getService(SERVICE_HR);
                if (fff0 == null || hrService == null) { finish(false, "Expected FFF0/180D after discover"); return; }
                fff1 = fff0.getCharacteristic(CHAR_FFF1);
                fff2 = fff0.getCharacteristic(CHAR_FFF2);
                heartRate = hrService.getCharacteristic(CHAR_HR);
                if (fff1 == null || fff2 == null || heartRate == null) { finish(false, "Characteristics missing after discover"); return; }
                desc2901 = fff1.getDescriptor(DESC_2901);
                cccdHeart = heartRate.getDescriptor(CCCD);
                if (desc2901 == null || cccdHeart == null) { finish(false, "Descriptors missing after discover"); return; }
                pass("services discovered: FFF0/FFF1+FFF2+2901, 180D/2A37+CCCD");
                step = "read-status";
                if (!gatt.readCharacteristic(fff1)) finish(false, "Read FFF1 rejected");
            }

            @Override public void onCharacteristicRead(BluetoothGatt gatt, BluetoothGattCharacteristic characteristic, byte[] value, int status) {
                if (active != StatusRun.this) return;
                if ("read-status".equals(step)) {
                    if (status != STATUS_READ) { finish(false, "read fault expected status " + STATUS_READ + ", got " + status); return; }
                    pass("read gattStatus 0x02 -> onCharacteristicRead status 2");
                    step = "write-status";
                    fff2.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
                    fff2.setValue(new byte[] { 0x01 });
                    if (!gatt.writeCharacteristic(fff2)) finish(false, "Write FFF2 rejected");
                } else if ("read-recover".equals(step)) {
                    if (status != BluetoothGatt.GATT_SUCCESS || value == null || value.length != 1 || value[0] != 7) {
                        finish(false, "read recovery mismatch: status=" + status + " value=" + hex(value)); return;
                    }
                    pass("read without gattStatus succeeds: status 0, value 07");
                    step = "bond-status";
                    if (!device.createBond()) finish(false, "createBond() rejected");
                } else {
                    finish(false, "Unexpected characteristic read at step " + step);
                }
            }

            @Override public void onCharacteristicWrite(BluetoothGatt gatt, BluetoothGattCharacteristic characteristic, int status) {
                if (active != StatusRun.this) return;
                if (!"write-status".equals(step)) { finish(false, "Unexpected write callback at step " + step); return; }
                if (status != STATUS_WRITE) { finish(false, "write fault expected status " + STATUS_WRITE + ", got " + status); return; }
                pass("write gattStatus 0x03 -> onCharacteristicWrite status 3");
                step = "descriptor-read-status";
                if (!gatt.readDescriptor(desc2901)) finish(false, "readDescriptor(2901) rejected");
            }

            @Override public void onDescriptorRead(BluetoothGatt gatt, BluetoothGattDescriptor descriptor, int status, byte[] value) {
                if (active != StatusRun.this) return;
                if (!"descriptor-read-status".equals(step)) { finish(false, "Unexpected descriptor read at step " + step); return; }
                if (status != STATUS_DESCRIPTOR_READ) { finish(false, "descriptor read fault expected status " + STATUS_DESCRIPTOR_READ + ", got " + status); return; }
                pass("descriptor.read gattStatus 0x0A -> onDescriptorRead status 10");
                step = "descriptor-write-status";
                if (gatt.writeDescriptor(desc2901, new byte[] { 0x01 }) != BluetoothStatusCodes.SUCCESS) finish(false, "writeDescriptor(2901) rejected");
            }

            @Override public void onDescriptorWrite(BluetoothGatt gatt, BluetoothGattDescriptor descriptor, int status) {
                if (active != StatusRun.this) return;
                if ("descriptor-write-status".equals(step)) {
                    if (status != STATUS_DESCRIPTOR_WRITE) { finish(false, "descriptor write fault expected status " + STATUS_DESCRIPTOR_WRITE + ", got " + status); return; }
                    pass("descriptor.write gattStatus 0x08 -> onDescriptorWrite status 8");
                    step = "subscribe-status";
                    if (!gatt.setCharacteristicNotification(heartRate, true)) { finish(false, "setCharacteristicNotification rejected"); return; }
                    cccdHeart.setValue(BluetoothGattDescriptor.ENABLE_INDICATION_VALUE);
                    if (!gatt.writeDescriptor(cccdHeart)) finish(false, "writeDescriptor(CCCD) rejected");
                } else if ("subscribe-status".equals(step)) {
                    if (status != STATUS_SUBSCRIBE) { finish(false, "subscribe fault expected status " + STATUS_SUBSCRIBE + ", got " + status); return; }
                    pass("subscribe gattStatus 0x05 -> onDescriptorWrite status 5");
                    step = "mtu-status";
                    if (!gatt.requestMtu(517)) finish(false, "requestMtu(517) rejected");
                } else {
                    finish(false, "Unexpected descriptor write at step " + step);
                }
            }

            @Override public void onMtuChanged(BluetoothGatt gatt, int mtu, int status) {
                if (active != StatusRun.this) return;
                if (!"mtu-status".equals(step)) { finish(false, "Unexpected onMtuChanged at step " + step); return; }
                if (status != STATUS_MTU || mtu != 517) { finish(false, "mtu fault expected status " + STATUS_MTU + " and mtu 517, got status " + status + " mtu " + mtu); return; }
                pass("mtu.request gattStatus 0x06 -> onMtuChanged(517, 6)");
                step = "read-recover";
                if (!gatt.readCharacteristic(fff1)) finish(false, "Read FFF1 retry rejected");
            }
        };

        private final BroadcastReceiver bondReceiver = new BroadcastReceiver() {
            @Override public void onReceive(Context context, Intent intent) {
                if (active != StatusRun.this || intent == null) return;
                if (!BluetoothDevice.ACTION_BOND_STATE_CHANGED.equals(intent.getAction())) return;
                BluetoothDevice extra = intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE);
                int state = intent.getIntExtra(BluetoothDevice.EXTRA_BOND_STATE, -1);
                int previous = intent.getIntExtra(BluetoothDevice.EXTRA_PREVIOUS_BOND_STATE, -1);
                if (extra == null || device == null || !extra.getAddress().equals(device.getAddress())) {
                    finish(false, "bond broadcast EXTRA_DEVICE mismatch: " + extra); return;
                }
                bondEvents.add(state + "<" + previous);
                append("Bond broadcast: state=" + state + " previous=" + previous);
                if (state == BluetoothDevice.BOND_NONE && bondEvents.size() == 2) onPairFailed();
            }
        };

        private void onPairFailed() {
            if (!"bond-status".equals(step)) return;
            if (!"11<10,10<11".equals(String.join(",", bondEvents)) || device.getBondState() != BluetoothDevice.BOND_NONE) {
                finish(false, "pair failure bond broadcast/state mismatch: " + bondEvents + " state=" + device.getBondState()); return;
            }
            pass("pair failure (gattStatus 5) keeps legacy behavior: BONDING 11<10 then NONE 10<11 broadcast; getBondState=NONE");
            step = "disconnect";
            disconnecting = true;
            append("Disconnect");
            link.disconnect();
        }
    }
}
