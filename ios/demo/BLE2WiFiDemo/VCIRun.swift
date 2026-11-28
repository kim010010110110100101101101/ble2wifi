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

struct DiagnosticScenario {
    struct Gatt: Decodable {
        let serviceUuid: String
        let writeCharacteristicUuid: String
        let notifyCharacteristicUuid: String
        let chunkSize: Int

        static let standard = Gatt(serviceUuid: "FFF0", writeCharacteristicUuid: "FFF2",
                                   notifyCharacteristicUuid: "FFF1", chunkSize: 20)
    }

    struct Exchange {
        let name: String
        let request: Data
        let expected: Data
    }

    private struct Fixture: Decodable {
        struct Step: Decodable {
            let name: String
            let request: String
            let expected: String
        }
        let name: String
        let sessions: [[Step]]
        let gatt: Gatt?
    }

    let name: String
    let sessions: [[Exchange]]
    let gatt: Gatt?

    static func load(_ mode: String) throws -> DiagnosticScenario {
        let decoder = JSONDecoder()
        let fixture: Fixture
        if mode == "tc" {
            let directory = try FileManager.default.url(for: .documentDirectory, in: .userDomainMask,
                                                        appropriateFor: nil, create: false)
            fixture = try decoder.decode(Fixture.self, from: Data(contentsOf: directory.appendingPathComponent("tc-replay.json")))
        } else {
            guard let url = Bundle.main.url(forResource: "mobile-diagnostics", withExtension: "json"),
                  let bundled = try decoder.decode([String: Fixture].self, from: Data(contentsOf: url))[mode] else {
                throw DemoError("Diagnostic scenario not found")
            }
            fixture = bundled
        }
        guard !fixture.sessions.isEmpty, fixture.sessions.allSatisfy({ !$0.isEmpty }),
              (1...512).contains((fixture.gatt ?? .standard).chunkSize) else {
            throw DemoError("Diagnostic scenario not found")
        }
        let sessions = try fixture.sessions.map { session in
            try session.map { step in
                guard let request = DemoHexData(step.request), let expected = DemoHexData(step.expected) else {
                    throw DemoError("Invalid diagnostic bytes for \(step.name)")
                }
                return Exchange(name: step.name, request: request, expected: expected)
            }
        }
        return DiagnosticScenario(name: fixture.name, sessions: sessions, gatt: fixture.gatt)
    }
}

final class VCIRun: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    private let serviceID: CBUUID
    private let characteristicID: CBUUID
    private let writeID: CBUUID
    private let chunkSize: Int
    private let logFrames: Bool
    private let sessions: [[DiagnosticScenario.Exchange]]
    private let verifyReadback: Bool
    private let trace: (String) -> Void
    private let finished: (Result<Void, Error>) -> Void
    private var central: CBCentralManager?
    private var peripheral: CBPeripheral?
    private var writeCharacteristic: CBCharacteristic?
    private var sessionIndex = 0
    private var stepIndex = 0
    private var receivedBytes = 0
    private var readback: Data?
    private var timeout: DispatchWorkItem?
    private var verified = false
    private var done = false

    init(sessions: [[DiagnosticScenario.Exchange]], verifyReadback: Bool, gatt: DiagnosticScenario.Gatt? = nil,
         trace: @escaping (String) -> Void, finished: @escaping (Result<Void, Error>) -> Void) {
        let profile = gatt ?? .standard
        self.serviceID = CBUUID(string: profile.serviceUuid)
        self.characteristicID = CBUUID(string: profile.notifyCharacteristicUuid)
        self.writeID = CBUUID(string: profile.writeCharacteristicUuid)
        self.chunkSize = profile.chunkSize
        self.logFrames = gatt != nil
        self.sessions = sessions
        self.verifyReadback = verifyReadback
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
        DispatchQueue.main.asyncAfter(deadline: .now() + (verifyReadback || logFrames ? 30 : 15), execute: timeout)
        trace("Waiting for central")
        central = CBCentralManager(delegate: self, queue: .main)
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        guard !done else { return }
        switch central.state {
        case .poweredOn:
            scan(central)
        case .unknown, .resetting: break
        default: fail("Central not ready (\(central.state.rawValue)); check the simulator or Bluetooth")
        }
    }

    private func scan(_ central: CBCentralManager) {
        trace("Scan  \(serviceID.uuidString) · session \(sessionIndex + 1)/\(sessions.count)")
        central.scanForPeripherals(withServices: [serviceID], options: nil)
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
        sessionIndex += 1
        if sessionIndex == sessions.count {
            finish(.success(()))
            return
        }
        self.peripheral = nil
        writeCharacteristic = nil
        stepIndex = 0
        verified = false
        scan(central)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        guard !done else { return }
        guard error == nil, let service = peripheral.services?.first(where: { $0.uuid == serviceID }) else {
            fail(error?.localizedDescription ?? "Service \(serviceID.uuidString) not found"); return
        }
        trace("Service  \(serviceID.uuidString)")
        peripheral.discoverCharacteristics([characteristicID, writeID], for: service)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        guard !done else { return }
        guard error == nil, let characteristic = service.characteristics?.first(where: { $0.uuid == characteristicID }) else {
            fail(error?.localizedDescription ?? "Notify characteristic \(characteristicID.uuidString) not found"); return
        }
        guard let writer = service.characteristics?.first(where: { $0.uuid == writeID }),
              writer.properties.contains(.writeWithoutResponse), characteristic.properties.contains(.notify) else {
            fail("Required write and notify properties are unavailable"); return
        }
        writeCharacteristic = writer
        trace("Characteristics  \(writeID.uuidString) write / \(characteristicID.uuidString) notify")
        peripheral.setNotifyValue(true, for: characteristic)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        guard !done else { return }
        guard error == nil, characteristic.isNotifying else {
            fail(error?.localizedDescription ?? "Subscription failed"); return
        }
        trace("Subscribed")
        sendStep(peripheral)
    }

    private func sendStep(_ peripheral: CBPeripheral) {
        guard let writer = writeCharacteristic else { fail("Write characteristic missing"); return }
        let step = sessions[sessionIndex][stepIndex]
        let payload = step.request
        receivedBytes = 0
        trace(step.name)
        if logFrames { trace("tcblesend: " + hex(payload)) }
        for offset in stride(from: 0, to: payload.count, by: chunkSize) {
            peripheral.writeValue(payload.subdata(in: offset..<min(offset + chunkSize, payload.count)), for: writer, type: .withoutResponse)
        }
        trace("Write  \(writeID.uuidString) · \(payload.count) B / \((payload.count + chunkSize - 1) / chunkSize) fragments")
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        guard !done, !verified, characteristic.uuid == characteristicID else { return }
        guard error == nil, let fragment = characteristic.value, (1...chunkSize).contains(fragment.count) else {
            fail(error?.localizedDescription ?? "Invalid VCI notification fragment"); return
        }
        if let readback = readback {
            guard readback == fragment else { fail("Characteristic readback does not match"); return }
            self.readback = nil
            trace("Read matched  FFF1 · \(fragment.count) B")
            verified = true
            central?.cancelPeripheralConnection(peripheral)
            return
        }
        let expected = sessions[sessionIndex][stepIndex].expected
        let end = receivedBytes + fragment.count
        guard end <= expected.count, expected[receivedBytes..<end].elementsEqual(fragment) else {
            fail("VCI notification does not match at fragment offset \(receivedBytes)"); return
        }
        receivedBytes = end
        guard receivedBytes == expected.count else { return }
        if logFrames { trace("tcble rcomm: " + hex(expected)) }
        trace("Notification matched  \(characteristicID.uuidString) · \(receivedBytes) B")
        stepIndex += 1
        if stepIndex < sessions[sessionIndex].count {
            sendStep(peripheral)
        } else if verifyReadback {
            readback = fragment
            peripheral.readValue(for: characteristic)
        } else {
            verified = true
            central?.cancelPeripheralConnection(peripheral)
        }
    }

    private func hex(_ data: Data) -> String {
        data.map { String(format: "%02X", $0) }.joined(separator: " ")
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
