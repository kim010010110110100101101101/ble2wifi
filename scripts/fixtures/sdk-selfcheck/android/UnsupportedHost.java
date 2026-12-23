package fixture;

import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothManager;
import android.bluetooth.le.BluetoothLeAdvertiser;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import dev.ble2wifi.BridgeBle;

public final class UnsupportedHost {
    public void misuse(Context context) {
        BridgeBle.configure("ws://127.0.0.1:8765/ble", null, true);
        BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
        adapter.startDiscovery();
        BluetoothLeAdvertiser advertiser = adapter.getBluetoothLeAdvertiser();
        BluetoothManager manager = (BluetoothManager) context.getSystemService(Context.BLUETOOTH_SERVICE);
        adapter.startLeScan(null);
        new ScanSettings.Builder().setReportDelay(1000).build();
        new ScanFilter.Builder().setManufacturerData(1, new byte[]{1}).build();
    }
}
