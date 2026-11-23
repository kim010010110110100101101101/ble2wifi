import Foundation
#if BLE2WIFI
import BLE2WiFi
#else
import CoreBluetooth
#endif

struct DemoError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
    init(_ message: String) { self.message = message }
}

final class VCIRun: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    private let serviceID = CBUUID(string: "FFF0")
    private let characteristicID = CBUUID(string: "FFF1")
    private let writeID = CBUUID(string: "FFF2")
    private let payload: Data
    private let expected: Data
    private let trace: (String) -> Void
    private let finished: (Result<Void, Error>) -> Void
    private var central: CBCentralManager?
    private var peripheral: CBPeripheral?
    private var writeCharacteristic: CBCharacteristic?
    private var receivedBytes = 0
    private var timeout: DispatchWorkItem?
    private var verified = false
    private var done = false

    init(payload: Data, expected: Data, trace: @escaping (String) -> Void, finished: @escaping (Result<Void, Error>) -> Void) {
        self.payload = payload
        self.expected = expected
        self.trace = trace
        self.finished = finished
    }

    func start(endpoint: String, bearerToken: String?) {
        #if BLE2WIFI
        guard let url = URL(string: endpoint) else { fail("Invalid WebSocket URL"); return }
        do { try BLE2WiFiConfiguration.configure(url: url, bearerToken: bearerToken, allowInsecure: true) }
        catch { finish(.failure(error)); return }
        #endif
        let timeout = DispatchWorkItem { [weak self] in self?.fail("Test timed out") }
        self.timeout = timeout
        DispatchQueue.main.asyncAfter(deadline: .now() + 15, execute: timeout)
        trace("Waiting for central")
        central = CBCentralManager(delegate: self, queue: .main)
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        guard !done else { return }
        switch central.state {
        case .poweredOn:
            trace("Scan  FFF0")
            central.scanForPeripherals(withServices: [serviceID], options: nil)
        case .unknown, .resetting: break
        default: fail("Central not ready (\(central.state.rawValue)); check the simulator or Bluetooth")
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                        advertisementData: [String: Any], rssi RSSI: NSNumber) {
        guard !done, self.peripheral == nil else { return }
        central.stopScan()
        self.peripheral = peripheral
        trace("Found  \(peripheral.name ?? peripheral.identifier.uuidString) [\(RSSI) dBm]")
        #if BLE2WIFI
        if let address = peripheral.bridgeAddress { trace("MAC  \(address)") }
        #endif
        central.connect(peripheral, options: nil)
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        guard !done else { return }
        trace("Connected")
        peripheral.delegate = self
        peripheral.discoverServices([serviceID])
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        fail(error?.localizedDescription ?? "Connection failed")
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        guard !done else { return }
        guard verified, error == nil else { fail(error?.localizedDescription ?? "Unexpected disconnect"); return }
        trace("Disconnected")
        finish(.success(()))
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        guard !done else { return }
        guard error == nil, let service = peripheral.services?.first(where: { $0.uuid == serviceID }) else {
            fail(error?.localizedDescription ?? "Service FFF0 not found"); return
        }
        trace("Service  FFF0")
        peripheral.discoverCharacteristics([characteristicID, writeID], for: service)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        guard !done else { return }
        guard error == nil, let characteristic = service.characteristics?.first(where: { $0.uuid == characteristicID }) else {
            fail(error?.localizedDescription ?? "Characteristic FFF1 not found"); return
        }
        guard let writer = service.characteristics?.first(where: { $0.uuid == writeID }),
              writer.properties.contains(.writeWithoutResponse), characteristic.properties.contains(.notify) else {
            fail("VCI requires FFF2 write without response and FFF1 notify"); return
        }
        writeCharacteristic = writer
        trace("Characteristics  FFF2 write / FFF1 notify")
        peripheral.setNotifyValue(true, for: characteristic)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        guard !done else { return }
        guard error == nil, characteristic.isNotifying, let writer = writeCharacteristic else {
            fail(error?.localizedDescription ?? "Subscription failed"); return
        }
        trace("Subscribed")
        for offset in stride(from: 0, to: payload.count, by: 20) {
            peripheral.writeValue(payload.subdata(in: offset..<min(offset + 20, payload.count)), for: writer, type: .withoutResponse)
        }
        trace("Write  FFF2 · \(payload.count) B / \((payload.count + 19) / 20) fragments")
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        guard !done, !verified, characteristic.uuid == characteristicID else { return }
        guard error == nil, let fragment = characteristic.value, (1...20).contains(fragment.count) else {
            fail(error?.localizedDescription ?? "Invalid VCI notification fragment"); return
        }
        let end = receivedBytes + fragment.count
        guard end <= expected.count, expected[receivedBytes..<end].elementsEqual(fragment) else {
            fail("VCI notification does not match at fragment offset \(receivedBytes)"); return
        }
        receivedBytes = end
        if receivedBytes == expected.count {
            verified = true
            trace("Notification matched  FFF1 · \(receivedBytes) B")
            central?.cancelPeripheralConnection(peripheral)
        }
    }

    private func fail(_ message: String) { finish(.failure(DemoError(message))) }

    private func finish(_ result: Result<Void, Error>) {
        guard !done else { return }
        done = true
        timeout?.cancel()
        central?.stopScan()
        if let peripheral = peripheral, peripheral.state != .disconnected {
            central?.cancelPeripheralConnection(peripheral)
        }
        finished(result)
    }
}
