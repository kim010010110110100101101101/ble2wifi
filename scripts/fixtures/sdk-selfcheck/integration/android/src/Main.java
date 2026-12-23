package com.example.host.ble;

import android.bluetooth.BluetoothManager;
import dev.ble2wifi.BridgeBle;

public final class Main {
    public void boot(android.content.Context context) {
        BridgeBle.configure("ws://127.0.0.1:8765/ble", null, true);
        context.getSystemService(BluetoothManager.class);
    }
}
