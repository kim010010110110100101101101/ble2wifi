import Foundation

#if BLE2WIFI
import BLE2WiFi
#endif

final class UnsupportedCentral: NSObject {
    func misuse() {
        let options: [String: Any] = [CBCentralManagerOptionRestoreIdentifierKey: "restore-id"]
        _ = options
        let manager = CBPeripheralManager(delegate: nil, queue: nil)
        _ = manager
        let qualified = CoreBluetooth.CBCentralManager.self
        _ = qualified
    }
}
