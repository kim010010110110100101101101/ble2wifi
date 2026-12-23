package fixture;

import android.bluetooth.BluetoothHeadset;
import android.bluetooth.le.ScanSettings;

public final class UnknownHost {
    public void look() {
        BluetoothHeadset headset = null;
        new ScanSettings.Builder().setCallbackType(ScanSettings.CALLBACK_TYPE_ALL_MATCHES);
    }
}
