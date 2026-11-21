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

final class EchoRun: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    private let serviceID = CBUUID(string: "FFF0")
    private let characteristicID = CBUUID(string: "FFF1")
    private let payload: Data
    private let expected: Data
    private let trace: (String) -> Void
    private let finished: (Result<Void, Error>) -> Void
    private var central: CBCentralManager?
    private var peripheral: CBPeripheral?
    private var timeout: DispatchWorkItem?
    private var wrote = false
    private var notified = false
    private var reading = false
    private var read = false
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
        guard read, error == nil else { fail(error?.localizedDescription ?? "Unexpected disconnect"); return }
        trace("Disconnected")
        finish(.success(()))
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        guard !done else { return }
        guard error == nil, let service = peripheral.services?.first(where: { $0.uuid == serviceID }) else {
            fail(error?.localizedDescription ?? "Service FFF0 not found"); return
        }
        trace("Service  FFF0")
        peripheral.discoverCharacteristics([characteristicID], for: service)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        guard !done else { return }
        guard error == nil, let characteristic = service.characteristics?.first(where: { $0.uuid == characteristicID }) else {
            fail(error?.localizedDescription ?? "Characteristic FFF1 not found"); return
        }
        trace("Characteristic  FFF1")
        peripheral.setNotifyValue(true, for: characteristic)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        guard !done else { return }
        guard error == nil, characteristic.isNotifying else { fail(error?.localizedDescription ?? "Subscription failed"); return }
        trace("Subscribed")
        peripheral.writeValue(payload, for: characteristic, type: .withResponse)
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        guard !done else { return }
        guard error == nil else { fail(error?.localizedDescription ?? "Write failed"); return }
        wrote = true
        trace("Write ACK  \(payload.count) B")
        readWhenReady(peripheral, characteristic)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        guard !done, !read else { return }
        guard error == nil, characteristic.value == expected else { fail(error?.localizedDescription ?? "Response bytes did not match"); return }
        if reading {
            read = true
            trace("Read matched  \(expected.count) B")
            central?.cancelPeripheralConnection(peripheral)
        } else {
            notified = true
            trace("Notification matched  \(expected.count) B")
            readWhenReady(peripheral, characteristic)
        }
    }

    private func readWhenReady(_ peripheral: CBPeripheral, _ characteristic: CBCharacteristic) {
        guard wrote, notified, !reading else { return }
        reading = true
        peripheral.readValue(for: characteristic)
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
