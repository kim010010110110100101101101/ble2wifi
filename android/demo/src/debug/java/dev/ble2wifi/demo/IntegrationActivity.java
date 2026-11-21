package dev.ble2wifi.demo;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.graphics.Typeface;
import android.os.Bundle;
import android.os.ParcelUuid;
import android.text.InputType;
import android.util.Log;
import android.view.View;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import dev.ble2wifi.BridgeBle;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;
import java.util.UUID;

@SuppressLint("MissingPermission")
public final class IntegrationActivity extends Activity {
    private static final String TAG = "BLE2WiFiDemo";
    private static final UUID SERVICE = UUID.fromString("0000fff0-0000-1000-8000-00805f9b34fb");
    private static final UUID CHARACTERISTIC = UUID.fromString("0000fff1-0000-1000-8000-00805f9b34fb");
    private static final UUID CCCD = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");

    private EditText endpoint;
    private EditText token;
    private EditText payload;
    private EditText expected;
    private TextView state;
    private TextView trace;
    private ScrollView scroll;
    private Button runButton;
    private EchoRun active;

    @Override protected void onCreate(Bundle savedState) {
        super.onCreate(savedState);
        var content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        int padding = dp(20);
        content.setPadding(padding, padding, padding, padding);
        content.setOnApplyWindowInsetsListener((view, insets) -> {
            view.setPadding(padding + insets.getSystemWindowInsetLeft(), padding + insets.getSystemWindowInsetTop(),
                padding + insets.getSystemWindowInsetRight(), padding + insets.getSystemWindowInsetBottom());
            return insets;
        });
        content.setFocusableInTouchMode(true);

        TextView title = label("BLE2WiFi", 24);
        title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        content.addView(title);
        content.addView(label("Android / Gradle", 14));

        String address = getIntent().getStringExtra("url");
        endpoint = field(content, "WS endpoint", address == null ? "ws://127.0.0.1:8765/ble" : address,
            InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        String bearer = getIntent().getStringExtra("token");
        token = field(content, "Bearer token (LAN only)", bearer == null ? "" : bearer,
            InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        String command = getIntent().getStringExtra("payload");
        payload = field(content, "UTF-8 payload", command == null ? "BLE2WiFi" : command, InputType.TYPE_CLASS_TEXT);
        String response = getIntent().getStringExtra("expected");
        expected = field(content, "Expected response (optional)", response == null ? "" : response, InputType.TYPE_CLASS_TEXT);
        runButton = new Button(this);
        runButton.setText("Run BLE test");
        runButton.setOnClickListener(view -> start());
        content.addView(runButton);
        state = label("Ready", 16);
        state.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        state.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        content.addView(state);

        scroll = new ScrollView(this);
        scroll.setBackgroundColor(0xfff3f5f7);
        trace = label("", 13);
        trace.setTypeface(Typeface.MONOSPACE);
        trace.setTextColor(0xff1b2430);
        trace.setPadding(dp(12), dp(10), dp(12), dp(10));
        scroll.addView(trace);
        var traceLayout = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1);
        traceLayout.topMargin = dp(8);
        content.addView(scroll, traceLayout);

        setContentView(content);
        content.requestFocus();
        if (getIntent().getBooleanExtra("smoke", false) && savedState == null) content.post(this::start);
    }

    private TextView label(String text, int size) {
        var label = new TextView(this);
        label.setText(text);
        label.setTextSize(size);
        return label;
    }

    private EditText field(LinearLayout parent, String title, String value, int inputType) {
        var field = new EditText(this);
        field.setId(View.generateViewId());
        field.setInputType(inputType);
        field.setSingleLine(true);
        field.setText(value);
        TextView label = label(title, 14);
        label.setLabelFor(field.getId());
        var params = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        params.topMargin = dp(16);
        parent.addView(label, params);
        parent.addView(field);
        return field;
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private void start() {
        if (active != null) return;
        View focused = getCurrentFocus();
        if (focused != null) getSystemService(InputMethodManager.class).hideSoftInputFromWindow(focused.getWindowToken(), 0);
        trace.setText("");
        byte[] bytes = payload.getText().toString().getBytes(StandardCharsets.UTF_8);
        if (bytes.length < 1 || bytes.length > 512) {
            result(false, "Payload must be 1-512 UTF-8 bytes");
            return;
        }
        byte[] expectedBytes = expected.getText().toString().getBytes(StandardCharsets.UTF_8);
        if (expectedBytes.length > 512) {
            result(false, "Expected response must be at most 512 UTF-8 bytes");
            return;
        }
        active = new EchoRun(bytes, expectedBytes);
        runButton.setEnabled(false);
        state.setText("Running");
        state.setTextColor(0xff1b2430);
        String bearer = token.getText().toString().trim();
        active.start(endpoint.getText().toString().trim(), bearer.isEmpty() ? null : bearer);
    }

    private void append(String line) {
        trace.append(line + "\n");
        scroll.post(() -> scroll.fullScroll(View.FOCUS_DOWN));
        Log.i(TAG, line);
    }

    private void result(boolean passed, String detail) {
        String status = passed ? "PASS" : "FAIL";
        state.setText(status);
        state.setTextColor(passed ? 0xff146534 : 0xffb32121);
        runButton.setEnabled(true);
        append(status + ": " + detail);
    }

    @Override protected void onDestroy() {
        if (active != null) active.release();
        super.onDestroy();
    }

    private final class EchoRun {
        private final byte[] bytes;
        private final byte[] response;
        private final boolean customResponse;
        private final Runnable timeout = () -> finish(false, "Test timed out");
        private BluetoothLeScanner scanner;
        private BluetoothGatt link;
        private boolean notified;
        private boolean read;

        EchoRun(byte[] bytes, byte[] expectedBytes) {
            this.bytes = bytes;
            customResponse = expectedBytes.length > 0;
            response = customResponse ? expectedBytes : bytes;
        }

        void start(String address, String bearerToken) {
            try { BridgeBle.configure(address, bearerToken, true); }
            catch (IllegalArgumentException error) { finish(false, error.getMessage()); return; }
            BluetoothManager manager = getSystemService(BluetoothManager.class);
            scanner = manager == null ? null : manager.getAdapter().getBluetoothLeScanner();
            if (scanner == null) { finish(false, "No scanner"); return; }
            var filter = new ScanFilter.Builder().setServiceUuid(new ParcelUuid(SERVICE)).build();
            append("Scan  FFF0");
            scanner.startScan(Collections.singletonList(filter), new ScanSettings.Builder().build(), scan);
            trace.postDelayed(timeout, 15000);
        }

        private final ScanCallback scan = new ScanCallback() {
            @Override public void onScanResult(int type, ScanResult result) {
                if (active != EchoRun.this || link != null) return;
                scanner.stopScan(this);
                append("Found  " + result.getDevice().getName() + " [" + result.getRssi() + " dBm]");
                link = result.getDevice().connectGatt(IntegrationActivity.this, false, callback);
                if (link == null) finish(false, "Connect rejected");
            }

            @Override public void onScanFailed(int code) { finish(false, "Scan failed (" + code + ")"); }
        };

        private final BluetoothGattCallback callback = new BluetoothGattCallback() {
            @Override public void onConnectionStateChange(BluetoothGatt gatt, int status, int state) {
                if (active != EchoRun.this) return;
                if (status != BluetoothGatt.GATT_SUCCESS) { finish(false, "Connection failed (" + status + ")"); return; }
                if (state == BluetoothProfile.STATE_CONNECTED) {
                    append("Connected");
                    if (!gatt.discoverServices()) finish(false, "Discover rejected");
                } else if (state == BluetoothProfile.STATE_DISCONNECTED && read && notified) {
                    append("Disconnected");
                    finish(true, customResponse ? "BLE response matched" : "BLE echo matched");
                } else if (state == BluetoothProfile.STATE_DISCONNECTED) finish(false, "Unexpected disconnect");
            }

            @Override public void onServicesDiscovered(BluetoothGatt gatt, int status) {
                if (active != EchoRun.this) return;
                var service = gatt.getService(SERVICE);
                var characteristic = service == null ? null : service.getCharacteristic(CHARACTERISTIC);
                var descriptor = characteristic == null ? null : characteristic.getDescriptor(CCCD);
                if (status != BluetoothGatt.GATT_SUCCESS || descriptor == null) { finish(false, "FFF0/FFF1 or CCCD missing"); return; }
                append("Service  FFF0");
                append("Characteristic  FFF1");
                descriptor.setValue(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
                if (!gatt.setCharacteristicNotification(characteristic, true) || !gatt.writeDescriptor(descriptor)) {
                    finish(false, "Subscription rejected");
                }
            }

            @Override public void onDescriptorWrite(BluetoothGatt gatt, BluetoothGattDescriptor descriptor, int status) {
                if (active != EchoRun.this) return;
                if (status != BluetoothGatt.GATT_SUCCESS) { finish(false, "Subscription failed"); return; }
                append("Subscribed");
                var characteristic = descriptor.getCharacteristic();
                characteristic.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
                characteristic.setValue(bytes);
                if (!gatt.writeCharacteristic(characteristic)) finish(false, "Write rejected");
            }

            @Override public void onCharacteristicWrite(BluetoothGatt gatt, BluetoothGattCharacteristic characteristic, int status) {
                if (active != EchoRun.this) return;
                if (status != BluetoothGatt.GATT_SUCCESS) { finish(false, "Write failed"); return; }
                append("Write ACK  " + bytes.length + " B");
                if (!gatt.readCharacteristic(characteristic)) finish(false, "Read rejected");
            }

            @Override public void onCharacteristicRead(BluetoothGatt gatt, BluetoothGattCharacteristic characteristic, byte[] value, int status) {
                if (active != EchoRun.this) return;
                if (status != BluetoothGatt.GATT_SUCCESS || !Arrays.equals(response, value)) { finish(false, "Read did not match"); return; }
                read = true;
                append("Read matched  " + response.length + " B");
                if (notified) gatt.disconnect();
            }

            @Override public void onCharacteristicChanged(BluetoothGatt gatt, BluetoothGattCharacteristic characteristic, byte[] value) {
                if (active != EchoRun.this || notified) return;
                if (!Arrays.equals(response, value)) { finish(false, "Notification did not match"); return; }
                notified = true;
                append("Notification matched  " + response.length + " B");
                if (read) gatt.disconnect();
            }
        };

        private void finish(boolean passed, String detail) {
            if (active != this) return;
            release();
            result(passed, detail);
        }

        private void release() {
            active = null;
            trace.removeCallbacks(timeout);
            if (scanner != null) scanner.stopScan(scan);
            if (link != null) link.close();
        }
    }
}
