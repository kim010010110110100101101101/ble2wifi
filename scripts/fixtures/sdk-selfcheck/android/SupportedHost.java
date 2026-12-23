package fixture;

import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanRecord;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import dev.ble2wifi.BridgeBle;
import java.util.Collections;

// Selfcheck fixture: supported Android BLE API surface. Unsupported names in comments
// (BluetoothLeAdvertiser, startLeScan) and in strings must NOT be reported.
public final class SupportedHost {
    private static final String NOTE = "BluetoothGattServer in a string is ignored";

    public void start(Context context) {
        BridgeBle.configure("ws://127.0.0.1:8765/ble", null, true);
        BluetoothManager manager = context.getSystemService(BluetoothManager.class);
        BluetoothAdapter adapter = manager.getAdapter();
        BluetoothLeScanner scanner = adapter.getBluetoothLeScanner();
        ScanFilter filter = new ScanFilter.Builder().setServiceUuid(null).build();
        scanner.startScan(Collections.singletonList(filter), new ScanSettings.Builder().build(), new ScanCallback() {
            @Override public void onScanResult(int type, ScanResult result) {
                BluetoothDevice device = result.getDevice();
                ScanRecord record = result.getScanRecord();
                record.getManufacturerSpecificData();
                record.getServiceData();
                record.getTxPowerLevel();
                device.connectGatt(context, false, callback);
            }
            @Override public void onScanFailed(int code) {}
        });
        adapter.getBondedDevices();
        adapter.getRemoteDevice("02:00:00:00:00:00");
    }

    private final BluetoothGattCallback callback = new BluetoothGattCallback() {
        @Override public void onConnectionStateChange(BluetoothGatt gatt, int status, int newState) {
            if (newState == BluetoothProfile.STATE_CONNECTED) gatt.discoverServices();
        }
        @Override public void onServicesDiscovered(BluetoothGatt gatt, int status) {
            BluetoothGattCharacteristic c = gatt.getService(null).getCharacteristic(null);
            gatt.readCharacteristic(c);
            gatt.writeCharacteristic(c);
            gatt.setCharacteristicNotification(c, true);
            gatt.requestMtu(517);
            gatt.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_HIGH);
            gatt.readRemoteRssi();
            gatt.beginReliableWrite();
            gatt.executeReliableWrite();
            gatt.readPhy();
            gatt.setPreferredPhy(1, 2, 0);
        }
        @Override public void onCharacteristicRead(BluetoothGatt gatt, BluetoothGattCharacteristic c, byte[] value, int status) {}
        @Override public void onCharacteristicWrite(BluetoothGatt gatt, BluetoothGattCharacteristic c, int status) {}
        @Override public void onCharacteristicChanged(BluetoothGatt gatt, BluetoothGattCharacteristic c, byte[] value) {}
        @Override public void onDescriptorWrite(BluetoothGatt gatt, BluetoothGattDescriptor d, int status) {}
        @Override public void onMtuChanged(BluetoothGatt gatt, int mtu, int status) {}
        @Override public void onConnectionPriorityChanged(BluetoothGatt gatt, int priority) {}
    };
}
