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
    }

    let name: String
    let sessions: [[Exchange]]

    static func load(_ mode: String) throws -> DiagnosticScenario {
        guard let url = Bundle.main.url(forResource: "mobile-diagnostics", withExtension: "json"),
              let fixture = try JSONDecoder().decode([String: Fixture].self, from: Data(contentsOf: url))[mode],
              !fixture.sessions.isEmpty, fixture.sessions.allSatisfy({ !$0.isEmpty }) else {
            throw DemoError(DemoLocalization.text(forKey: "vci.error.scenarioNotFound"))
        }
        let sessions = try fixture.sessions.map { session in
            try session.map { step in
                guard let request = DemoHexData(step.request), let expected = DemoHexData(step.expected) else {
                    throw DemoError(DemoLocalization.text(forKey: "vci.error.invalidDiagnosticBytes", arguments: ["name": step.name]))
                }
                return Exchange(name: step.name, request: request, expected: expected)
            }
        }
        return DiagnosticScenario(name: fixture.name, sessions: sessions)
    }
}

final class VCIRun: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    private let serviceID = CBUUID(string: "FFF0")
    private let characteristicID = CBUUID(string: "FFF1")
    private let writeID = CBUUID(string: "FFF2")
    private let chunkSize = 20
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

    init(sessions: [[DiagnosticScenario.Exchange]], verifyReadback: Bool,
         trace: @escaping (String) -> Void, finished: @escaping (Result<Void, Error>) -> Void) {
        self.sessions = sessions
        self.verifyReadback = verifyReadback
        self.trace = trace
        self.finished = finished
    }

    func start(endpoint: String, bearerToken: String?) {
        #if BLE2WIFI
        do { try BLE2WiFiConfiguration.configure(endpoint: endpoint, bearerToken: bearerToken, allowInsecure: true) }
        catch { finish(.failure(error)); return }
        #endif
        let timeout = DispatchWorkItem { [weak self] in self?.fail(DemoLocalization.text(forKey: "vci.error.timedOut")) }
        self.timeout = timeout
        DispatchQueue.main.asyncAfter(deadline: .now() + (verifyReadback ? 30 : 15), execute: timeout)
        trace(DemoLocalization.text(forKey: "vci.trace.waitingForCentral"))
        central = CBCentralManager(delegate: self, queue: .main)
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        guard !done else { return }
        switch central.state {
        case .poweredOn:
            scan(central)
        case .unknown, .resetting: break
        default: fail(DemoLocalization.text(forKey: "vci.error.centralNotReady", arguments: ["state": "\(central.state.rawValue)"]))
        }
    }

    private func scan(_ central: CBCentralManager) {
        trace(DemoLocalization.text(forKey: "vci.trace.scanSession", arguments: [
            "service": serviceID.uuidString, "index": "\(sessionIndex + 1)", "total": "\(sessions.count)"
        ]))
        central.scanForPeripherals(withServices: [serviceID], options: nil)
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                        advertisementData: [String: Any], rssi RSSI: NSNumber) {
        guard !done, self.peripheral == nil else { return }
        central.stopScan()
        self.peripheral = peripheral
        trace(DemoLocalization.text(forKey: "vci.trace.found", arguments: [
            "name": peripheral.name ?? peripheral.identifier.uuidString, "rssi": "\(RSSI)"
        ]))
        #if BLE2WIFI
        if let address = peripheral.bridgeAddress { trace(DemoLocalization.text(forKey: "vci.trace.mac", arguments: ["address": address])) }
        #endif
        central.connect(peripheral, options: nil)
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        guard !done else { return }
        trace(DemoLocalization.text(forKey: "vci.trace.connected"))
        peripheral.delegate = self
        peripheral.discoverServices([serviceID])
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        fail(error?.localizedDescription ?? DemoLocalization.text(forKey: "vci.error.connectionFailed"))
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        guard !done else { return }
        guard verified, error == nil else { fail(error?.localizedDescription ?? DemoLocalization.text(forKey: "vci.error.unexpectedDisconnect")); return }
        trace(DemoLocalization.text(forKey: "vci.trace.disconnected"))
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
            fail(error?.localizedDescription ?? DemoLocalization.text(forKey: "vci.error.serviceNotFound", arguments: ["uuid": serviceID.uuidString])); return
        }
        trace(DemoLocalization.text(forKey: "vci.trace.service", arguments: ["uuid": serviceID.uuidString]))
        peripheral.discoverCharacteristics([characteristicID, writeID], for: service)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        guard !done else { return }
        guard error == nil, let characteristic = service.characteristics?.first(where: { $0.uuid == characteristicID }) else {
            fail(error?.localizedDescription ?? DemoLocalization.text(forKey: "vci.error.notifyCharacteristicNotFound", arguments: ["uuid": characteristicID.uuidString])); return
        }
        guard let writer = service.characteristics?.first(where: { $0.uuid == writeID }),
              writer.properties.contains(.writeWithoutResponse), characteristic.properties.contains(.notify) else {
            fail(DemoLocalization.text(forKey: "vci.error.requiredPropertiesUnavailable")); return
        }
        writeCharacteristic = writer
        trace(DemoLocalization.text(forKey: "vci.trace.characteristics", arguments: [
            "write": writeID.uuidString, "notify": characteristicID.uuidString
        ]))
        peripheral.setNotifyValue(true, for: characteristic)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        guard !done else { return }
        guard error == nil, characteristic.isNotifying else {
            fail(error?.localizedDescription ?? DemoLocalization.text(forKey: "vci.error.subscriptionFailed")); return
        }
        trace(DemoLocalization.text(forKey: "vci.trace.subscribed"))
        sendStep(peripheral)
    }

    private func sendStep(_ peripheral: CBPeripheral) {
        guard let writer = writeCharacteristic else { fail(DemoLocalization.text(forKey: "vci.error.writeCharacteristicMissing")); return }
        let step = sessions[sessionIndex][stepIndex]
        let payload = step.request
        receivedBytes = 0
        trace(step.name)
        for offset in stride(from: 0, to: payload.count, by: chunkSize) {
            peripheral.writeValue(payload.subdata(in: offset..<min(offset + chunkSize, payload.count)), for: writer, type: .withoutResponse)
        }
        trace(DemoLocalization.text(forKey: "vci.trace.write", arguments: [
            "write": writeID.uuidString, "bytes": "\(payload.count)",
            "fragments": "\((payload.count + chunkSize - 1) / chunkSize)"
        ]))
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        guard !done, !verified, characteristic.uuid == characteristicID else { return }
        guard error == nil, let fragment = characteristic.value, (1...chunkSize).contains(fragment.count) else {
            fail(error?.localizedDescription ?? DemoLocalization.text(forKey: "vci.error.invalidFragment")); return
        }
        if let readback = readback {
            guard readback == fragment else { fail(DemoLocalization.text(forKey: "vci.error.readbackMismatch")); return }
            self.readback = nil
            trace(DemoLocalization.text(forKey: "vci.trace.readMatched", arguments: ["uuid": characteristicID.uuidString, "bytes": "\(fragment.count)"]))
            verified = true
            central?.cancelPeripheralConnection(peripheral)
            return
        }
        let expected = sessions[sessionIndex][stepIndex].expected
        let end = receivedBytes + fragment.count
        guard end <= expected.count, expected[receivedBytes..<end].elementsEqual(fragment) else {
            fail(DemoLocalization.text(forKey: "vci.error.notificationOffset", arguments: ["offset": "\(receivedBytes)"])); return
        }
        receivedBytes = end
        guard receivedBytes == expected.count else { return }
        trace(DemoLocalization.text(forKey: "vci.trace.notificationMatched", arguments: ["uuid": characteristicID.uuidString, "bytes": "\(receivedBytes)"]))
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
