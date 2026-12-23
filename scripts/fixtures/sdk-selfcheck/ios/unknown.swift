import Foundation

#if BLE2WIFI
import BLE2WiFi
#endif

final class UnknownUsage {
    func lookup() -> String {
        return CBAdvertisementDataScanResponseDataKey
    }

    func scan(central: CBCentralManager) {
        central.scanForPeripherals(withServices: nil)
    }
}
