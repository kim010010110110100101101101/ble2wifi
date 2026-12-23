import Foundation

#if BLE2WIFI
import BLE2WiFi
#else
import CoreBluetooth
#endif

// Selfcheck fixture: every call below is supported (or localOnly) by the manifest.
// CBPeripheralManager and CBCentralManagerOptionRestoreIdentifierKey in a comment
// must NOT be reported as unsupported.
final class SupportedCentral: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    private var central: CBCentralManager?
    private var peripheral: CBPeripheral?

    func start() throws {
        try BLE2WiFiConfiguration.configure(url: URL(string: "ws://127.0.0.1:8765/ble")!, allowInsecure: true)
        let options = ["BLE2WiFiReconnect": true] as [String: Any]
        central = CBCentralManager(delegate: self, queue: .main, options: options)
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        if central.state == .poweredOn {
            central.scanForPeripherals(withServices: [CBUUID(string: "FFF0")])
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String: Any], rssi RSSI: NSNumber) {
        self.peripheral = peripheral
        peripheral.delegate = self
        central.connect(peripheral, options: nil)
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        peripheral.discoverServices(nil)
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {}
    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {}

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        for service in peripheral.services ?? [] {
            peripheral.discoverCharacteristics(nil, for: service)
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        for characteristic in service.characteristics ?? [] {
            peripheral.discoverDescriptors(for: characteristic)
            peripheral.readValue(for: characteristic)
            peripheral.setNotifyValue(true, for: characteristic)
            let limit = peripheral.maximumWriteValueLength(for: .withResponse)
            if limit > 0 { peripheral.writeValue(Data([0x01]), for: characteristic, type: .withResponse) }
            if peripheral.canSendWriteWithoutResponse { }
            peripheral.readRSSI()
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverDescriptorsFor characteristic: CBCharacteristic, error: Error?) {}
    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {}
    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {}
    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {}
    func peripheral(_ peripheral: CBPeripheral, didReadRSSI RSSI: NSNumber, error: Error?) {}
    func peripheral(_ peripheral: CBPeripheral, didDiscoverIncludedServicesFor service: CBService, error: Error?) {}
    func peripheral(_ peripheral: CBPeripheral, didCompletePairing error: Error?) {}

    func extras() {
        central?.synchronizeCallbacks({})
        central?.stopScan()
        central?.retrievePeripherals(withIdentifiers: [])
        central?.retrieveConnectedPeripherals(withServices: [])
        if let service = peripheral?.services?.first {
            peripheral?.discoverIncludedServices(nil, for: service)
        }
        peripheral?.pair()
        let text = "CBPeripheralManager inside a string must not be reported"
        _ = text
    }
}
