import Foundation
import XCTest
@testable import BLE2WiFi

private struct WriteRequestRecord: CustomStringConvertible {
    let offset: Int?
    let isFinal: Bool?
    let count: Int
    let withResponse: Bool

    var description: String {
        "offset=\(String(describing: offset)) final=\(String(describing: isFinal)) count=\(count) withResponse=\(withResponse)"
    }
}

/// Test-only observer for outgoing write requests so fragmentation can be asserted.
private final class WriteRequestRecorder {
    private(set) var requests: [WriteRequestRecord] = []

    func handle(_ operation: String, _ fields: [String: Any]) {
        guard operation == "write",
              let encoded = fields["value"] as? String,
              let data = Data(base64Encoded: encoded) else { return }
        requests.append(WriteRequestRecord(offset: fields["offset"] as? Int,
                                           isFinal: fields["final"] as? Bool,
                                           count: data.count,
                                           withResponse: fields["withResponse"] as? Bool ?? false))
    }

    func reset() { requests.removeAll() }
}

final class GenericSdkTests: XCTestCase {
    func testGenericFixtureEndToEnd() throws {
        guard let endpoint = ProcessInfo.processInfo.environment["BLE2WIFI_GENERIC_TEST_URL"],
              let url = URL(string: endpoint) else {
            throw XCTSkip("Start the generic SDK simulator fixture and set BLE2WIFI_GENERIC_TEST_URL")
        }
        try BLE2WiFiConfiguration.configure(url: url, allowInsecure: true)
        let finished = expectation(description: "Generic fixture end-to-end")
        let flow = GenericSdkFlow(finished: finished)
        flow.central = CBCentralManager(delegate: flow, queue: .main)
        flow.central?.requestObserver = { [weak flow] operation, fields in
            flow?.writeRecorder.handle(operation, fields)
        }
        wait(for: [finished], timeout: 5)
        XCTAssertNil(flow.failure)
        XCTAssertTrue(flow.completed, "Generic flow did not complete: \(flow.failure ?? "timed out while " + flow.stepName)")
    }
}

private final class GenericSdkFlow: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    private enum Step: String {
        case idle = "idle"
        case scanning = "scanning"
        case connecting = "connecting"
        case discoveringServices = "discovering services"
        case discoveringCharacteristics = "discovering characteristics"
        case discoveringDescriptors = "discovering descriptors"
        case readingLevel = "reading FFF1 after automatic pairing"
        case readingDescriptor2901 = "reading descriptor 2901"
        case writingDescriptor2901 = "writing descriptor 2901"
        case rereadingDescriptor2901 = "re-reading descriptor 2901"
        case readingDescriptor2903 = "reading descriptor 2903"
        case subscribingHeartRate = "subscribing to heart-rate indications"
        case waitingForHeartRate = "waiting for heart-rate indications"
        case subscribingLevel = "subscribing to FFF1 notifications"
        case waitingForWriteResponse = "waiting for the long-write response"
        case waitingForRuleNotification = "waiting for the long-write notification"
        case readingLastByte = "reading FFF3 after the long write"
        case disconnecting = "disconnecting"
        case done = "done"
    }

    let finished: XCTestExpectation
    var central: CBCentralManager?
    private(set) var failure: String?
    private(set) var completed = false
    private var step: Step = .idle
    var stepName: String { step.rawValue }

    private var peripheral: CBPeripheral?
    private var servicesByUUID: [CBUUID: CBService] = [:]
    private var fff1: CBCharacteristic?
    private var fff2: CBCharacteristic?
    private var fff3: CBCharacteristic?
    private var heartRate: CBCharacteristic?
    private var pendingCharacteristicServices: Set<CBUUID> = []
    private var pendingDescriptorCharacteristics: Set<CBUUID> = []
    private var heartRateNotifications = 0
    private var longWriteSucceeded = false
    private var pairingCallbacks: [Error?] = []
    let writeRecorder = WriteRequestRecorder()

    private let levelValue = Data([0x07])
    private let heartRateValue = Data([0x00, 0x48])
    private let lastByteValue = Data([0xCD])
    private let descriptor2901Initial = Data("Level".utf8)
    private let descriptor2901Written = Data("Level-42".utf8)
    private let descriptor2903Value = Data([0x02, 0x00])
    private let manufacturerData = Data([0x34, 0x12, 0xA1, 0xB2])

    init(finished: XCTestExpectation) {
        self.finished = finished
    }

    private func fail(_ message: String, file: StaticString = #filePath, line: UInt = #line) {
        guard failure == nil else { return }
        failure = message
        XCTFail(message, file: file, line: line)
        finished.fulfill()
    }

    @discardableResult
    private func check(_ condition: @autoclosure () -> Bool, _ message: String,
                       file: StaticString = #filePath, line: UInt = #line) -> Bool {
        if condition() { return true }
        fail(message, file: file, line: line)
        return false
    }

    private func descriptorOf(_ characteristic: CBCharacteristic?, _ uuid: String) -> CBDescriptor? {
        characteristic?.descriptors?.first(where: { $0.uuid == CBUUID(string: uuid) })
    }

    // MARK: CBCentralManagerDelegate

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        guard failure == nil else { return }
        switch central.state {
        case .poweredOn:
            guard step == .idle else { return }
            step = .scanning
            central.scanForPeripherals(withServices: [CBUUID(string: "FFF0")])
        case .poweredOff:
            fail("The BLE bridge is unavailable")
        default:
            break
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                        advertisementData: [String: Any], rssi RSSI: NSNumber) {
        guard failure == nil, step == .scanning else { return }
        self.peripheral = peripheral
        guard check(peripheral.name == "BLE2WiFi Generic SDK", "Unexpected name: \(peripheral.name ?? "nil")") else { return }
        guard check(RSSI.intValue == -47, "Unexpected RSSI: \(RSSI)") else { return }
        let advertisedServices = advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID] ?? []
        guard check(advertisedServices.count == 3, "Expected 3 advertised service UUIDs, got \(advertisedServices)") else { return }
        for uuid in ["FFF0", "180D", "180F"] {
            guard check(advertisedServices.contains(CBUUID(string: uuid)), "Missing advertised service \(uuid)") else { return }
        }
        guard check(advertisementData[CBAdvertisementDataLocalNameKey] as? String == "BLE2WiFi Generic SDK",
                    "Missing or wrong CBAdvertisementDataLocalNameKey") else { return }
        guard check(advertisementData[CBAdvertisementDataIsConnectable] as? Bool == true,
                    "Missing CBAdvertisementDataIsConnectable") else { return }
        guard check(advertisementData[CBAdvertisementDataManufacturerDataKey] as? Data == manufacturerData,
                    "manufacturerData mismatch: \(String(describing: advertisementData[CBAdvertisementDataManufacturerDataKey]))") else { return }
        let serviceData = advertisementData[CBAdvertisementDataServiceDataKey] as? [CBUUID: Data]
        guard check(serviceData?.count == 2, "Expected 2 serviceData entries, got \(String(describing: serviceData))") else { return }
        guard check(serviceData?[CBUUID(string: "180F")] == Data([0x56]), "serviceData[180F] mismatch") else { return }
        guard check(serviceData?[CBUUID(string: "FFF0")] == Data([0x01]), "serviceData[FFF0] mismatch") else { return }
        guard check((advertisementData[CBAdvertisementDataTxPowerLevelKey] as? NSNumber)?.intValue == -4,
                    "txPower mismatch: \(String(describing: advertisementData[CBAdvertisementDataTxPowerLevelKey]))") else { return }
        central.stopScan()
        step = .connecting
        central.connect(peripheral)
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        guard failure == nil, step == .connecting, peripheral === self.peripheral else { return }
        guard check(peripheral.isPaired == false, "isPaired must be false right after connect") else { return }
        guard check(peripheral.maximumWriteValueLength(for: .withResponse) == 1024,
                    "maximumWriteValueLength(.withResponse): \(peripheral.maximumWriteValueLength(for: .withResponse))") else { return }
        guard check(peripheral.maximumWriteValueLength(for: .withoutResponse) == 1024,
                    "maximumWriteValueLength(.withoutResponse): \(peripheral.maximumWriteValueLength(for: .withoutResponse))") else { return }
        guard check(peripheral.maximumWriteLength == 1024, "maximumWriteLength: \(peripheral.maximumWriteLength)") else { return }
        guard check(peripheral.mtu == 517, "mtu: \(String(describing: peripheral.mtu))") else { return }
        peripheral.delegate = self
        step = .discoveringServices
        peripheral.discoverServices(nil)
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        guard failure == nil else { return }
        fail("Connecting failed: \(error?.localizedDescription ?? "unknown error")")
    }

    func peripheral(_ peripheral: CBPeripheral, didCompletePairing error: Error?) {
        guard failure == nil else { return }
        pairingCallbacks.append(error)
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        guard failure == nil, step == .disconnecting else {
            if failure == nil { fail("Unexpected disconnect while \(step.rawValue)") }
            return
        }
        guard check(error == nil, "Disconnect failed: \(error?.localizedDescription ?? "unknown error")") else { return }
        guard check(peripheral.state == .disconnected, "Peripheral state after disconnect: \(peripheral.state.rawValue)") else { return }
        guard check(heartRateNotifications >= 2, "Expected at least 2 heart-rate indications, got \(heartRateNotifications)") else { return }
        guard check(longWriteSucceeded, "The 700-byte write never completed") else { return }
        let chunks = writeRecorder.requests
        guard check(chunks.count == 2,
                    "Expected 2 write chunks at MTU 517 (514+186), got \(chunks.count): \(chunks)") else { return }
        guard check(chunks.map(\.offset) == [0, 514],
                    "Unexpected write chunk offsets: \(chunks.map(\.offset))") else { return }
        guard check(chunks.map(\.isFinal) == [false, true],
                    "Unexpected write chunk final flags: \(chunks.map(\.isFinal))") else { return }
        guard check(chunks.map(\.count) == [514, 186],
                    "Unexpected write chunk sizes: \(chunks.map(\.count))") else { return }
        guard check(chunks.allSatisfy { $0.withResponse },
                    "Expected all long-write chunks to use withResponse") else { return }
        completed = true
        step = .done
        finished.fulfill()
    }

    // MARK: CBPeripheralDelegate

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        guard failure == nil, step == .discoveringServices else { return }
        if let error = error { return fail("discoverServices failed: \(error.localizedDescription)") }
        guard let services = peripheral.services else { return fail("discoverServices returned no services") }
        guard check(services.count == 3, "Expected 3 services, got \(services.count)") else { return }
        for uuid in ["FFF0", "180D", "180F"] {
            guard check(services.contains(where: { $0.uuid == CBUUID(string: uuid) }), "Missing service \(uuid)") else { return }
        }
        servicesByUUID = Dictionary(uniqueKeysWithValues: services.map { ($0.uuid, $0) })
        pendingCharacteristicServices = Set(services.map(\.uuid))
        step = .discoveringCharacteristics
        for service in services { peripheral.discoverCharacteristics(nil, for: service) }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        guard failure == nil, step == .discoveringCharacteristics else { return }
        if let error = error { return fail("discoverCharacteristics(\(service.uuid)) failed: \(error.localizedDescription)") }
        guard check(pendingCharacteristicServices.remove(service.uuid) != nil,
                    "Unexpected characteristic callback for \(service.uuid)") else { return }
        if pendingCharacteristicServices.isEmpty { finishCharacteristicDiscovery(peripheral) }
    }

    private func finishCharacteristicDiscovery(_ peripheral: CBPeripheral) {
        guard let fff0 = servicesByUUID[CBUUID(string: "FFF0")],
              let heartService = servicesByUUID[CBUUID(string: "180D")],
              let batteryService = servicesByUUID[CBUUID(string: "180F")] else {
            return fail("Service lookup failed after characteristic discovery")
        }
        let fff0Chars = fff0.characteristics ?? []
        guard check(fff0Chars.count == 3, "Expected 3 FFF0 characteristics, got \(fff0Chars.count)") else { return }
        guard let fff1 = fff0Chars.first(where: { $0.uuid == CBUUID(string: "FFF1") }),
              let fff2 = fff0Chars.first(where: { $0.uuid == CBUUID(string: "FFF2") }),
              let fff3 = fff0Chars.first(where: { $0.uuid == CBUUID(string: "FFF3") }) else {
            return fail("FFF0 is missing FFF1/FFF2/FFF3")
        }
        guard check(fff1.properties.contains(.read) && fff1.properties.contains(.write) && fff1.properties.contains(.notify),
                    "FFF1 properties are incomplete: \(fff1.properties.rawValue)") else { return }
        guard check(fff2.properties.contains(.write), "FFF2 is not writable") else { return }
        guard check(fff3.properties.contains(.read), "FFF3 is not readable") else { return }
        let hrChars = heartService.characteristics ?? []
        guard check(hrChars.count == 1, "Expected 1 180D characteristic, got \(hrChars.count)") else { return }
        guard let hr = hrChars.first(where: { $0.uuid == CBUUID(string: "2A37") }) else { return fail("Missing 2A37") }
        guard check(hr.properties.contains(.indicate) && !hr.properties.contains(.notify),
                    "2A37 must be indicate-only: \(hr.properties.rawValue)") else { return }
        let batteryChars = batteryService.characteristics ?? []
        guard check(batteryChars.contains(where: { $0.uuid == CBUUID(string: "2A19") }), "Missing 2A19") else { return }
        guard check(fff1.descriptors == nil && hr.descriptors == nil,
                    "Descriptors must remain nil until discoverDescriptors(for:) is called") else { return }
        self.fff1 = fff1
        self.fff2 = fff2
        self.fff3 = fff3
        self.heartRate = hr
        pendingDescriptorCharacteristics = [fff1.uuid, hr.uuid]
        step = .discoveringDescriptors
        peripheral.discoverDescriptors(for: fff1)
        peripheral.discoverDescriptors(for: hr)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverDescriptorsFor characteristic: CBCharacteristic, error: Error?) {
        guard failure == nil, step == .discoveringDescriptors else { return }
        if let error = error { return fail("discoverDescriptors(\(characteristic.uuid)) failed: \(error.localizedDescription)") }
        guard check(pendingDescriptorCharacteristics.remove(characteristic.uuid) != nil,
                    "Unexpected descriptor callback for \(characteristic.uuid)") else { return }
        if pendingDescriptorCharacteristics.isEmpty { finishDescriptorDiscovery(peripheral) }
    }

    private func finishDescriptorDiscovery(_ peripheral: CBPeripheral) {
        guard let fff1 = fff1, let hr = heartRate else { return fail("Characteristic lookup failed") }
        let d2901 = descriptorOf(fff1, "2901")
        let d2903 = descriptorOf(fff1, "2903")
        guard check(fff1.descriptors?.count == 2, "Expected 2 descriptors on FFF1, got \(String(describing: fff1.descriptors?.map(\.uuid)))") else { return }
        guard check(d2901 != nil && d2903 != nil, "FFF1 is missing descriptor 2901 or 2903") else { return }
        guard check(d2901?.characteristic === fff1, "Descriptor 2901 is not attached to FFF1") else { return }
        guard check(hr.descriptors?.count == 1 && descriptorOf(hr, "2901") != nil,
                    "2A37 should expose its 2901 descriptor") else { return }
        step = .readingLevel
        peripheral.readValue(for: fff1)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        guard failure == nil else { return }
        if characteristic === heartRate {
            guard step == .waitingForHeartRate else { return }
            if let error = error { return fail("Heart-rate indication failed: \(error.localizedDescription)") }
            heartRateNotifications += 1
            guard check(characteristic.value == heartRateValue,
                        "Heart-rate value mismatch: \(String(describing: characteristic.value))") else { return }
            if heartRateNotifications >= 2, let fff1 = fff1 {
                step = .subscribingLevel
                peripheral.setNotifyValue(true, for: fff1)
            }
            return
        }
        if let error = error { return fail("didUpdateValueFor \(characteristic.uuid) failed: \(error.localizedDescription)") }
        switch step {
        case .readingLevel where characteristic === fff1:
            guard check(characteristic.value == levelValue,
                        "Direct read after automatic pairing returned \(String(describing: characteristic.value)), expected 07") else { return }
            guard check(peripheral.isPaired, "isPaired must be true after automatic pairing") else { return }
            guard check(pairingCallbacks.count == 1,
                        "Expected one didCompletePairing callback for automatic pairing, got \(pairingCallbacks.count)") else { return }
            if let last = pairingCallbacks.last, let pairingError = last {
                return fail("Automatic pairing reported an error: \(pairingError.localizedDescription)")
            }
            guard let d2901 = descriptorOf(characteristic, "2901") else { return fail("Missing descriptor 2901") }
            step = .readingDescriptor2901
            peripheral.readValue(for: d2901)
        case .waitingForRuleNotification where characteristic === fff1:
            guard check(characteristic.value == levelValue,
                        "Long-write notification mismatch: \(String(describing: characteristic.value))") else { return }
            guard let fff3 = fff3 else { return fail("Missing FFF3") }
            step = .readingLastByte
            peripheral.readValue(for: fff3)
        case .readingLastByte where characteristic === fff3:
            guard check(characteristic.value == lastByteValue,
                        "FFF3 after the long write is \(String(describing: characteristic.value)), expected cd") else { return }
            step = .disconnecting
            central?.cancelPeripheralConnection(peripheral)
        default:
            fail("Unexpected didUpdateValueFor \(characteristic.uuid) while \(step.rawValue)")
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor descriptor: CBDescriptor, error: Error?) {
        guard failure == nil else { return }
        if let error = error { return fail("Reading descriptor \(descriptor.uuid) failed: \(error.localizedDescription)") }
        let value = descriptor.value as? Data
        switch step {
        case .readingDescriptor2901:
            guard check(descriptor.uuid == CBUUID(string: "2901"), "Expected descriptor 2901, got \(descriptor.uuid)") else { return }
            guard check(value == descriptor2901Initial, "Descriptor 2901 initial value: \(String(describing: value))") else { return }
            step = .writingDescriptor2901
            peripheral.writeValue(descriptor2901Written, for: descriptor)
        case .rereadingDescriptor2901:
            guard check(value == descriptor2901Written,
                        "Descriptor 2901 after write: \(String(describing: value))") else { return }
            guard let d2903 = descriptorOf(fff1, "2903") else { return fail("Missing descriptor 2903") }
            step = .readingDescriptor2903
            peripheral.readValue(for: d2903)
        case .readingDescriptor2903:
            guard check(descriptor.uuid == CBUUID(string: "2903"), "Expected descriptor 2903, got \(descriptor.uuid)") else { return }
            guard check(value == descriptor2903Value, "Descriptor 2903 value: \(String(describing: value))") else { return }
            guard let hr = heartRate else { return fail("Missing heart-rate characteristic") }
            step = .subscribingHeartRate
            peripheral.setNotifyValue(true, for: hr)
        default:
            fail("Unexpected descriptor value callback for \(descriptor.uuid) while \(step.rawValue)")
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor descriptor: CBDescriptor, error: Error?) {
        guard failure == nil else { return }
        if let error = error { return fail("Writing descriptor \(descriptor.uuid) failed: \(error.localizedDescription)") }
        guard check(step == .writingDescriptor2901, "Unexpected descriptor write while \(step.rawValue)") else { return }
        guard check(descriptor.uuid == CBUUID(string: "2901"), "Expected a write to descriptor 2901") else { return }
        guard let d2901 = descriptorOf(fff1, "2901") else { return fail("Missing descriptor 2901") }
        step = .rereadingDescriptor2901
        peripheral.readValue(for: d2901)
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        guard failure == nil else { return }
        if let error = error { return fail("Characteristic write failed: \(error.localizedDescription)") }
        guard check(step == .waitingForWriteResponse && characteristic === fff2,
                    "Unexpected characteristic write callback while \(step.rawValue)") else { return }
        longWriteSucceeded = true
        step = .waitingForRuleNotification
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        guard failure == nil else { return }
        if let error = error { return fail("Updating notification state failed: \(error.localizedDescription)") }
        if characteristic === heartRate {
            guard check(step == .subscribingHeartRate, "Unexpected heart-rate notification state while \(step.rawValue)") else { return }
            guard check(characteristic.isNotifying, "Heart-rate characteristic is not notifying") else { return }
            step = .waitingForHeartRate
            return
        }
        guard check(characteristic === fff1, "Unexpected notification state callback for \(characteristic.uuid)") else { return }
        guard check(step == .subscribingLevel, "Unexpected FFF1 notification state while \(step.rawValue)") else { return }
        guard check(characteristic.isNotifying, "FFF1 is not notifying") else { return }
        guard let fff2 = fff2 else { return fail("Missing FFF2") }
        var payload = Data(repeating: 0x5A, count: 700)
        payload[0] = 0x42
        payload[payload.count - 1] = 0xCD
        guard check(payload.count == 700 && payload.last == 0xCD, "Invalid long-write payload") else { return }
        step = .waitingForWriteResponse
        peripheral.writeValue(payload, for: fff2, type: .withResponse)
    }
}

final class GenericSdkP0Tests: XCTestCase {
    func testGattStatusErrorParsing() {
        let error = BridgeSocket.failure(from: ["error": "Link is not paired", "gattStatus": 0x05])
        XCTAssertEqual(error.message, "Link is not paired")
        XCTAssertEqual(error.errorDescription, "Link is not paired")
        XCTAssertEqual(error.gattStatus, 0x05)

        let legacy = BLE2WiFiError("Legacy error")
        XCTAssertEqual(legacy.message, "Legacy error")
        XCTAssertNil(legacy.gattStatus)
        XCTAssertNil(BridgeSocket.failure(from: ["error": "Legacy error"]).gattStatus)
        XCTAssertNil(BridgeSocket.failure(from: ["error": "Bad status", "gattStatus": 0]).gattStatus)
        XCTAssertNil(BridgeSocket.failure(from: ["error": "Bad status", "gattStatus": 256]).gattStatus)
        XCTAssertEqual(BridgeSocket.failure(from: ["error": "Boundary", "gattStatus": 255]).gattStatus, 255)
        let bare = BridgeSocket.failure(from: [:])
        XCTAssertEqual(bare.message, "BLE request failed")
        XCTAssertNil(bare.gattStatus)
    }

    func testStandardDelegateSelectors() {
        let probe = StandardDelegateProbe()
        XCTAssertTrue(probe.responds(to: NSSelectorFromString("peripheral:didReadRSSI:error:")))
        XCTAssertTrue(probe.responds(to: NSSelectorFromString("peripheral:didDiscoverIncludedServicesFor:error:")))
        XCTAssertTrue(probe.responds(to: NSSelectorFromString("peripheral:didModifyServices:")))
        XCTAssertTrue(probe.responds(to: NSSelectorFromString("peripheral:didCompletePairing:")))
    }

    func testStandardApiAndExplicitPairingEndToEnd() throws {
        guard let endpoint = ProcessInfo.processInfo.environment["BLE2WIFI_GENERIC_TEST_URL"],
              let url = URL(string: endpoint) else {
            throw XCTSkip("Start the generic SDK simulator fixture and set BLE2WIFI_GENERIC_TEST_URL")
        }
        try BLE2WiFiConfiguration.configure(url: url, allowInsecure: true)
        let finished = expectation(description: "Standard API and explicit pairing")
        let flow = StandardApiFlow(finished: finished)
        flow.central = CBCentralManager(delegate: flow, queue: .main)
        wait(for: [finished], timeout: 5)
        XCTAssertNil(flow.failure)
        XCTAssertTrue(flow.completed, "Standard API flow did not complete: \(flow.failure ?? "timed out while " + flow.stepName)")
    }
}

private final class StandardDelegateProbe: NSObject, CBPeripheralDelegate {
    @objc func peripheral(_ peripheral: CBPeripheral, didReadRSSI RSSI: NSNumber, error: Error?) {}
    @objc func peripheral(_ peripheral: CBPeripheral, didDiscoverIncludedServicesFor service: CBService, error: Error?) {}
    @objc func peripheral(_ peripheral: CBPeripheral, didModifyServices invalidatedServices: [CBService]) {}
    @objc func peripheral(_ peripheral: CBPeripheral, didCompletePairing error: Error?) {}
}

/// Exercises the P0 CoreBluetooth API surface against the generic SDK fixture:
/// readRSSI, discoverIncludedServices, retrievePeripherals/retrieveConnectedPeripherals,
/// explicit pair()/pair(completion:), isPaired and a one-shot gattStatus fault on 180F/2A19.
private final class StandardApiFlow: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    private enum Step: String {
        case idle = "idle"
        case scanning = "scanning"
        case connecting = "connecting"
        case readingRSSI = "reading RSSI"
        case discoveringServices = "discovering services"
        case discoveringIncludedServices = "discovering included services"
        case discoveringCharacteristics = "discovering characteristics"
        case pairing = "explicit pairing"
        case readingLevel = "reading FFF1 after explicit pairing"
        case readingBatteryFault = "reading battery (expected ATT fault)"
        case readingBatteryAfterFault = "reading battery after the one-shot fault"
        case disconnecting = "disconnecting"
        case pairingAfterDisconnect = "pairing after disconnect"
        case done = "done"
    }

    let finished: XCTestExpectation
    var central: CBCentralManager?
    private(set) var failure: String?
    private(set) var completed = false
    private var step: Step = .idle
    var stepName: String { step.rawValue }

    private var peripheral: CBPeripheral?
    private var fff0: CBService?
    private var batteryService: CBService?
    private var fff1: CBCharacteristic?
    private var battery: CBCharacteristic?
    private var pendingCharacteristicServices: Set<CBUUID> = []
    private var pairingCallbacks: [Error?] = []
    private var awaitingFireAndForgetPairingCallback = false

    private let expectedFaultStatus = 0x02
    private let expectedFaultMessage = "Battery read not permitted"
    private let levelValue = Data([0x07])
    private let batteryValue = Data([86])

    init(finished: XCTestExpectation) {
        self.finished = finished
    }

    private func fail(_ message: String, file: StaticString = #filePath, line: UInt = #line) {
        guard failure == nil else { return }
        failure = message
        XCTFail(message, file: file, line: line)
        finished.fulfill()
    }

    @discardableResult
    private func check(_ condition: @autoclosure () -> Bool, _ message: String,
                       file: StaticString = #filePath, line: UInt = #line) -> Bool {
        if condition() { return true }
        fail(message, file: file, line: line)
        return false
    }

    // MARK: CBCentralManagerDelegate

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        guard failure == nil else { return }
        switch central.state {
        case .poweredOn:
            guard step == .idle else { return }
            step = .scanning
            central.scanForPeripherals(withServices: [CBUUID(string: "FFF0")])
        case .poweredOff:
            fail("The BLE bridge is unavailable")
        default:
            break
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                        advertisementData: [String: Any], rssi RSSI: NSNumber) {
        guard failure == nil, step == .scanning else { return }
        self.peripheral = peripheral
        guard check(peripheral.name == "BLE2WiFi Generic SDK", "Unexpected name: \(peripheral.name ?? "nil")") else { return }
        guard check(RSSI.intValue == -47, "Unexpected RSSI: \(RSSI)") else { return }

        let cached = central.retrievePeripherals(withIdentifiers: [peripheral.identifier])
        guard check(cached.count == 1 && cached.first === peripheral,
                    "retrievePeripherals(withIdentifiers:) should return the cached peripheral") else { return }
        guard check(central.retrievePeripherals(withIdentifiers: [UUID()]).isEmpty,
                    "retrievePeripherals(withIdentifiers:) should ignore unknown identifiers") else { return }

        central.stopScan()
        step = .connecting
        central.connect(peripheral)
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        guard failure == nil, step == .connecting, peripheral === self.peripheral else { return }
        guard check(peripheral.state == .connected, "Peripheral state after connect: \(peripheral.state.rawValue)") else { return }
        guard check(peripheral.isPaired == false, "isPaired must be false before pairing") else { return }
        let connected = central.retrieveConnectedPeripherals(withServices: [CBUUID(string: "FFF0")])
        guard check(connected.contains(where: { $0 === peripheral }),
                    "retrieveConnectedPeripherals(withServices:) must include the connected peripheral") else { return }
        guard check(central.retrieveConnectedPeripherals(withServices: [CBUUID(string: "1234")]).isEmpty,
                    "retrieveConnectedPeripherals(withServices:) should filter by service") else { return }
        guard check(central.retrieveConnectedPeripherals(withServices: []).contains(where: { $0 === peripheral }),
                    "retrieveConnectedPeripherals(withServices: []) should return all connected peripherals") else { return }

        peripheral.delegate = self
        step = .readingRSSI
        peripheral.readRSSI()
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        guard failure == nil else { return }
        fail("Connecting failed: \(error?.localizedDescription ?? "unknown error")")
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        guard failure == nil, step == .disconnecting else {
            if failure == nil { fail("Unexpected disconnect while \(step.rawValue)") }
            return
        }
        guard check(error == nil, "Disconnect failed: \(error?.localizedDescription ?? "unknown error")") else { return }
        guard check(peripheral.state == .disconnected, "Peripheral state after disconnect: \(peripheral.state.rawValue)") else { return }
        guard check(peripheral.isPaired == false, "isPaired should reset after disconnect") else { return }
        guard check(central.retrieveConnectedPeripherals(withServices: []).isEmpty,
                    "retrieveConnectedPeripherals should be empty after disconnect") else { return }
        guard check(central.retrievePeripherals(withIdentifiers: [peripheral.identifier]).first === peripheral,
                    "retrievePeripherals should keep returning the cached peripheral after disconnect") else { return }

        step = .pairingAfterDisconnect
        peripheral.pair { [weak self] error in
            guard let self = self else { return }
            guard self.check(error != nil, "pair() on a disconnected peripheral should fail") else { return }
            let bleError = error as? BLE2WiFiError
            guard self.check(bleError?.gattStatus == 0x05,
                             "Disconnected pair error gattStatus: \(String(describing: bleError?.gattStatus))") else { return }
            guard self.check(peripheral.isPaired == false, "isPaired should stay false after a failed pair") else { return }
            self.completed = true
            self.step = .done
            self.finished.fulfill()
        }
    }

    // MARK: CBPeripheralDelegate

    func peripheral(_ peripheral: CBPeripheral, didReadRSSI RSSI: NSNumber, error: Error?) {
        guard failure == nil, step == .readingRSSI else { return }
        guard check(error == nil, "readRSSI failed: \(error?.localizedDescription ?? "unknown error")") else { return }
        guard check(RSSI.intValue == -47, "readRSSI returned \(RSSI), expected -47") else { return }
        step = .discoveringServices
        peripheral.discoverServices(nil)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        guard failure == nil, step == .discoveringServices else { return }
        if let error = error { return fail("discoverServices failed: \(error.localizedDescription)") }
        guard let services = peripheral.services else { return fail("discoverServices returned no services") }
        guard check(services.count == 3, "Expected 3 services, got \(services.count)") else { return }
        guard let fff0 = services.first(where: { $0.uuid == CBUUID(string: "FFF0") }),
              let batteryService = services.first(where: { $0.uuid == CBUUID(string: "180F") }) else {
            return fail("Missing FFF0 or 180F service")
        }
        self.fff0 = fff0
        self.batteryService = batteryService
        guard check(fff0.includedServices == nil, "includedServices must be nil before discovery") else { return }
        step = .discoveringIncludedServices
        peripheral.discoverIncludedServices(nil, for: fff0)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverIncludedServicesFor service: CBService, error: Error?) {
        guard failure == nil, step == .discoveringIncludedServices else { return }
        if let error = error { return fail("discoverIncludedServices failed: \(error.localizedDescription)") }
        guard check(service === fff0, "Unexpected included-service callback for \(service.uuid)") else { return }
        guard check(service.includedServices?.isEmpty == true,
                    "includedServices should be an empty array after discovery: \(String(describing: service.includedServices))") else { return }
        guard let batteryService = batteryService else { return fail("Missing battery service") }
        step = .discoveringCharacteristics
        pendingCharacteristicServices = [service.uuid, batteryService.uuid]
        peripheral.discoverCharacteristics(nil, for: service)
        peripheral.discoverCharacteristics(nil, for: batteryService)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        guard failure == nil, step == .discoveringCharacteristics else { return }
        if let error = error { return fail("discoverCharacteristics(\(service.uuid)) failed: \(error.localizedDescription)") }
        guard check(pendingCharacteristicServices.remove(service.uuid) != nil,
                    "Unexpected characteristics callback for \(service.uuid)") else { return }
        guard pendingCharacteristicServices.isEmpty else { return }
        guard let fff1 = fff0?.characteristics?.first(where: { $0.uuid == CBUUID(string: "FFF1") }),
              let battery = batteryService?.characteristics?.first(where: { $0.uuid == CBUUID(string: "2A19") }) else {
            return fail("Missing FFF1 or 2A19 after characteristic discovery")
        }
        self.fff1 = fff1
        self.battery = battery
        step = .pairing
        let callbacksBefore = pairingCallbacks.count
        peripheral.pair { [weak self] error in
            guard let self = self, self.failure == nil else { return }
            guard self.check(error == nil, "Explicit pair failed: \(error?.localizedDescription ?? "nil")") else { return }
            guard self.check(peripheral.isPaired, "isPaired should be true after explicit pair()") else { return }
            guard self.check(self.pairingCallbacks.count == callbacksBefore + 1,
                             "Expected one didCompletePairing callback for explicit pair, got \(self.pairingCallbacks.count)") else { return }
            if let last = self.pairingCallbacks.last, let callbackError = last {
                return self.fail("didCompletePairing reported an error: \(callbackError.localizedDescription)")
            }
            self.awaitingFireAndForgetPairingCallback = true
            peripheral.pair()
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didCompletePairing error: Error?) {
        guard failure == nil else { return }
        pairingCallbacks.append(error)
        guard awaitingFireAndForgetPairingCallback else { return }
        awaitingFireAndForgetPairingCallback = false
        guard check(error == nil, "pair() callback error: \(error?.localizedDescription ?? "nil")") else { return }
        guard check(pairingCallbacks.count == 2, "Expected 2 didCompletePairing callbacks, got \(pairingCallbacks.count)") else { return }
        guard let fff1 = fff1 else { return fail("Missing FFF1") }
        step = .readingLevel
        peripheral.readValue(for: fff1)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        guard failure == nil else { return }
        if characteristic === fff1 {
            guard step == .readingLevel else { return }
            if let error = error { return fail("FFF1 read failed: \(error.localizedDescription)") }
            guard check(characteristic.value == levelValue,
                        "FFF1 value after explicit pairing: \(String(describing: characteristic.value)), expected 07") else { return }
            guard let battery = battery else { return fail("Missing battery characteristic") }
            step = .readingBatteryFault
            peripheral.readValue(for: battery)
            return
        }
        if characteristic === battery, let battery = battery {
            switch step {
            case .readingBatteryFault:
                guard let error = error else { return fail("Expected a GATT fault on the first battery read") }
                guard check(error.localizedDescription == expectedFaultMessage,
                            "Fault message: \(error.localizedDescription), expected \(expectedFaultMessage)") else { return }
                guard let bleError = error as? BLE2WiFiError else { return fail("Fault error is not BLE2WiFiError") }
                guard check(bleError.gattStatus == expectedFaultStatus,
                            "Fault gattStatus: \(String(describing: bleError.gattStatus)), expected \(expectedFaultStatus)") else { return }
                guard check(bleError.message == expectedFaultMessage, "Fault message property changed") else { return }
                step = .readingBatteryAfterFault
                peripheral.readValue(for: battery)
            case .readingBatteryAfterFault:
                if let error = error { return fail("Second battery read failed: \(error.localizedDescription)") }
                guard check(characteristic.value == batteryValue,
                            "Battery value after the one-shot fault: \(String(describing: characteristic.value)), expected 56") else { return }
                step = .disconnecting
                central?.cancelPeripheralConnection(peripheral)
            default:
                fail("Unexpected battery value callback while \(step.rawValue)")
            }
            return
        }
        fail("Unexpected didUpdateValueFor \(characteristic.uuid) while \(step.rawValue)")
    }
}

final class GenericSdkP1Tests: XCTestCase {
    func testWriteChunkPlan() {
        let data = Data(repeating: 0xAB, count: 700)
        let chunks = CBPeripheral.writeChunks(for: data, chunkLimit: 514)
        XCTAssertEqual(chunks.count, 2)
        XCTAssertEqual(chunks.map(\.offset), [0, 514])
        XCTAssertEqual(chunks.map(\.data.count), [514, 186])
        XCTAssertEqual(chunks.map(\.isFinal), [false, true])
        XCTAssertEqual(chunks.reduce(Data()) { $0 + $1.data }, data)

        let exact = CBPeripheral.writeChunks(for: data, chunkLimit: 70)
        XCTAssertEqual(exact.count, 10)
        XCTAssertEqual(exact.map(\.offset), [0, 70, 140, 210, 280, 350, 420, 490, 560, 630])
        XCTAssertEqual(exact.map(\.data.count), Array(repeating: 70, count: 10))
        XCTAssertEqual(exact.map(\.isFinal), Array(repeating: false, count: 9) + [true])
        XCTAssertEqual(exact.reduce(Data()) { $0 + $1.data }, data)

        let single = CBPeripheral.writeChunks(for: Data([1, 2]), chunkLimit: 2)
        XCTAssertEqual(single.count, 1)
        XCTAssertEqual(single.first?.offset, 0)
        XCTAssertEqual(single.first?.isFinal, true)

        let oneByteLimit = CBPeripheral.writeChunks(for: Data([1, 2, 3]), chunkLimit: 0)
        XCTAssertEqual(oneByteLimit.map(\.offset), [0, 1, 2])
        XCTAssertEqual(oneByteLimit.map(\.data.count), [1, 1, 1])
        XCTAssertEqual(oneByteLimit.map(\.isFinal), [false, false, true])
    }

    func testSmallMtuFragmentedWrites() throws {
        guard let endpoint = ProcessInfo.processInfo.environment["BLE2WIFI_GENERIC_TEST_URL"],
              let url = URL(string: endpoint) else {
            throw XCTSkip("Start the generic SDK simulator fixture and set BLE2WIFI_GENERIC_TEST_URL")
        }
        try BLE2WiFiConfiguration.configure(url: url, allowInsecure: true)
        let finished = expectation(description: "Small-MTU fragmented writes")
        let flow = ChunkedWriteFlow(finished: finished)
        flow.central = CBCentralManager(delegate: flow, queue: .main)
        flow.central?.requestObserver = { [weak flow] operation, fields in
            flow?.writeRecorder.handle(operation, fields)
        }
        wait(for: [finished], timeout: 5)
        XCTAssertNil(flow.failure)
        XCTAssertTrue(flow.completed, "Chunked write flow did not complete: \(flow.failure ?? "timed out while " + flow.stepName)")
    }

    func testConcurrentFragmentWritesAreSerialized() throws {
        guard let endpoint = ProcessInfo.processInfo.environment["BLE2WIFI_GENERIC_TEST_URL"],
              let url = URL(string: endpoint) else {
            throw XCTSkip("Start the generic SDK simulator fixture and set BLE2WIFI_GENERIC_TEST_URL")
        }
        try BLE2WiFiConfiguration.configure(url: url, allowInsecure: true)
        let finished = expectation(description: "Concurrent fragmented writes")
        let flow = ConcurrentWriteFlow(finished: finished)
        flow.central = CBCentralManager(delegate: flow, queue: .main)
        flow.central?.requestObserver = { [weak flow] operation, fields in
            flow?.writeRecorder.handle(operation, fields)
        }
        wait(for: [finished], timeout: 5)
        XCTAssertNil(flow.failure)
        XCTAssertTrue(flow.completed, "Concurrent write flow did not complete: \(flow.failure ?? "timed out while " + flow.stepName)")
    }
}

/// Forces a small client-side MTU (73 -> 70-byte chunks) on the generic fixture
/// and records the outgoing write requests to prove 70-byte offset/final
/// fragmentation for both withResponse and withoutResponse, plus the
/// maximumWriteLength (1024) boundary and the automatic pair retry on chunk 0.
private final class ChunkedWriteFlow: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    private enum Step: String {
        case idle = "idle"
        case scanning = "scanning"
        case connecting = "connecting"
        case discoveringServices = "discovering services"
        case discoveringCharacteristics = "discovering characteristics"
        case writingWithResponse = "writing 700B withResponse at mtu 73"
        case readingFirstResult = "reading FFF3 after the first fragmented write"
        case subscribingForSecond = "subscribing to FFF1"
        case writingWithoutResponse = "writing 700B withoutResponse at mtu 73"
        case waitingForSecondNotification = "waiting for the second rule notification"
        case readingSecondResult = "reading FFF3 after the withoutResponse write"
        case writingOversize = "writing beyond maximumWriteLength"
        case disconnecting = "disconnecting"
        case done = "done"
    }

    let finished: XCTestExpectation
    var central: CBCentralManager?
    let writeRecorder = WriteRequestRecorder()
    private(set) var failure: String?
    private(set) var completed = false
    private var step: Step = .idle
    var stepName: String { step.rawValue }

    private var peripheral: CBPeripheral?
    private var fff1: CBCharacteristic?
    private var fff2: CBCharacteristic?
    private var fff3: CBCharacteristic?

    private var pairingCallbacks = 0
    private var writeCallbacks = 0

    private let smallMTU = 73
    private let chunkSize = 70
    private let payloadSize = 700
    private let expectedOffsets = [0, 70, 140, 210, 280, 350, 420, 490, 560, 630]
    private let expectedFinalFlags = [false, false, false, false, false, false, false, false, false, true]
    private let levelValue = Data([0x07])
    private let firstLastByte = Data([0xCD])
    private let secondLastByte = Data([0xEE])

    init(finished: XCTestExpectation) {
        self.finished = finished
    }

    private func fail(_ message: String, file: StaticString = #filePath, line: UInt = #line) {
        guard failure == nil else { return }
        failure = message
        XCTFail(message, file: file, line: line)
        finished.fulfill()
    }

    @discardableResult
    private func check(_ condition: @autoclosure () -> Bool, _ message: String,
                       file: StaticString = #filePath, line: UInt = #line) -> Bool {
        if condition() { return true }
        fail(message, file: file, line: line)
        return false
    }

    private func makePayload(lastByte: UInt8) -> Data {
        var payload = Data(repeating: 0x5A, count: payloadSize)
        payload[0] = 0x42
        payload[payload.count - 1] = lastByte
        return payload
    }

    // MARK: CBCentralManagerDelegate

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        guard failure == nil else { return }
        switch central.state {
        case .poweredOn:
            guard step == .idle else { return }
            step = .scanning
            central.scanForPeripherals(withServices: [CBUUID(string: "FFF0")])
        case .poweredOff:
            fail("The BLE bridge is unavailable")
        default:
            break
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                        advertisementData: [String: Any], rssi RSSI: NSNumber) {
        guard failure == nil, step == .scanning else { return }
        self.peripheral = peripheral
        guard check(peripheral.name == "BLE2WiFi Generic SDK", "Unexpected name: \(peripheral.name ?? "nil")") else { return }
        central.stopScan()
        step = .connecting
        central.connect(peripheral)
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        guard failure == nil, step == .connecting, peripheral === self.peripheral else { return }
        guard check(peripheral.mtu == 517, "Initial MTU: \(String(describing: peripheral.mtu))") else { return }
        guard check(peripheral.maximumWriteLength == 1024, "maximumWriteLength: \(peripheral.maximumWriteLength)") else { return }
        peripheral.mtu = smallMTU
        guard check(peripheral.mtu == smallMTU, "Could not set the test MTU") else { return }
        guard check(peripheral.maximumWriteValueLength(for: .withResponse) == 1024,
                    "maximumWriteValueLength must stay the negotiated write limit") else { return }
        peripheral.delegate = self
        step = .discoveringServices
        peripheral.discoverServices([CBUUID(string: "FFF0")])
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        guard failure == nil else { return }
        fail("Connecting failed: \(error?.localizedDescription ?? "unknown error")")
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        guard failure == nil, step == .disconnecting else {
            if failure == nil { fail("Unexpected disconnect while \(step.rawValue)") }
            return
        }
        guard check(error == nil, "Disconnect failed: \(error?.localizedDescription ?? "unknown error")") else { return }
        guard check(peripheral.state == .disconnected, "State after disconnect: \(peripheral.state.rawValue)") else { return }
        guard check(writeCallbacks == 2,
                    "Expected 2 didWriteValueFor callbacks (final success + oversize failure), got \(writeCallbacks)") else { return }
        completed = true
        step = .done
        finished.fulfill()
    }

    // MARK: CBPeripheralDelegate

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        guard failure == nil, step == .discoveringServices else { return }
        if let error = error { return fail("discoverServices failed: \(error.localizedDescription)") }
        guard let service = peripheral.services?.first(where: { $0.uuid == CBUUID(string: "FFF0") }) else {
            return fail("Missing FFF0 service")
        }
        step = .discoveringCharacteristics
        peripheral.discoverCharacteristics(nil, for: service)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        guard failure == nil, step == .discoveringCharacteristics else { return }
        if let error = error { return fail("discoverCharacteristics failed: \(error.localizedDescription)") }
        let chars = service.characteristics ?? []
        guard let fff1 = chars.first(where: { $0.uuid == CBUUID(string: "FFF1") }),
              let fff2 = chars.first(where: { $0.uuid == CBUUID(string: "FFF2") }),
              let fff3 = chars.first(where: { $0.uuid == CBUUID(string: "FFF3") }) else {
            return fail("FFF0 is missing FFF1/FFF2/FFF3")
        }
        self.fff1 = fff1
        self.fff2 = fff2
        self.fff3 = fff3
        writeRecorder.reset()
        step = .writingWithResponse
        // Intentionally do not pair explicitly: the first fragment must fail
        // with 0x05 and go through the automatic pair retry.
        peripheral.writeValue(makePayload(lastByte: 0xCD), for: fff2, type: .withResponse)
    }

    func peripheral(_ peripheral: CBPeripheral, didCompletePairing error: Error?) {
        guard failure == nil else { return }
        pairingCallbacks += 1
        if let error = error { return fail("Automatic pairing failed: \(error.localizedDescription)") }
        guard step == .writingWithResponse else { return }
        // The pre-pair first attempt was captured; the retried chunk is recorded again.
        guard check(writeRecorder.requests.count == 1,
                    "Expected exactly one pre-pair write attempt, got \(writeRecorder.requests.count): \(writeRecorder.requests)") else { return }
        writeRecorder.reset()
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        guard failure == nil else { return }
        switch step {
        case .writingWithResponse:
            if let error = error { return fail("Fragmented withResponse write failed: \(error.localizedDescription)") }
            guard check(characteristic === fff2, "Unexpected write callback for \(characteristic.uuid)") else { return }
            writeCallbacks += 1
            guard check(writeCallbacks == 1, "withResponse must callback exactly once, got \(writeCallbacks)") else { return }
            guard check(pairingCallbacks == 1, "Expected one automatic pairing callback, got \(pairingCallbacks)") else { return }
            let records = writeRecorder.requests
            guard check(records.count == 10,
                        "Expected 10 write chunks at mtu 73, got \(records.count): \(records)") else { return }
            guard check(records.map(\.offset) == expectedOffsets,
                        "Unexpected write chunk offsets: \(records.map(\.offset))") else { return }
            guard check(records.map(\.isFinal) == expectedFinalFlags,
                        "Unexpected write chunk final flags: \(records.map(\.isFinal))") else { return }
            guard check(records.map(\.count) == Array(repeating: chunkSize, count: 10),
                        "Unexpected write chunk sizes: \(records.map(\.count))") else { return }
            guard check(records.allSatisfy { $0.withResponse }, "Expected withResponse chunks") else { return }
            guard let fff3 = fff3 else { return fail("Missing FFF3") }
            step = .readingFirstResult
            peripheral.readValue(for: fff3)
        case .writingOversize:
            guard let error = error else { return fail("Oversized write unexpectedly succeeded") }
            writeCallbacks += 1
            guard let bleError = error as? BLE2WiFiError else { return fail("Oversized write error is not BLE2WiFiError") }
            guard check(bleError.gattStatus == 0x0D,
                        "Oversized write gattStatus: \(String(describing: bleError.gattStatus)), message: \(error.localizedDescription)") else { return }
            step = .disconnecting
            central?.cancelPeripheralConnection(peripheral)
        default:
            fail("Unexpected didWriteValueFor while \(step.rawValue)")
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        guard failure == nil, step == .subscribingForSecond, characteristic === fff1 else { return }
        if let error = error { return fail("Subscribe failed: \(error.localizedDescription)") }
        guard check(characteristic.isNotifying, "FFF1 is not notifying") else { return }
        guard check(writeCallbacks == 1, "withoutResponse must not emit didWriteValueFor, callbacks: \(writeCallbacks)") else { return }
        guard let fff2 = fff2 else { return fail("Missing FFF2") }
        let before = writeRecorder.requests.count
        guard check(before == 10, "Expected 10 records before the second write, got \(before)") else { return }
        step = .writingWithoutResponse
        peripheral.writeValue(makePayload(lastByte: 0xEE), for: fff2, type: .withoutResponse)
        step = .waitingForSecondNotification
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        guard failure == nil else { return }
        if characteristic === fff1 {
            guard step == .waitingForSecondNotification else { return }
            if let error = error { return fail("Notification failed: \(error.localizedDescription)") }
            guard check(characteristic.value == levelValue,
                        "Rule notification value: \(String(describing: characteristic.value)), expected 07") else { return }
            guard let fff3 = fff3 else { return fail("Missing FFF3") }
            step = .readingSecondResult
            peripheral.readValue(for: fff3)
            return
        }
        guard characteristic === fff3 else {
            return fail("Unexpected value callback for \(characteristic.uuid) while \(step.rawValue)")
        }
        switch step {
        case .readingFirstResult:
            if let error = error { return fail("Reading FFF3 after the first write failed: \(error.localizedDescription)") }
            guard check(characteristic.value == firstLastByte,
                        "FFF3 after the first fragmented write: \(String(describing: characteristic.value)), expected cd") else { return }
            guard let fff1 = fff1 else { return fail("Missing FFF1") }
            step = .subscribingForSecond
            peripheral.setNotifyValue(true, for: fff1)
        case .readingSecondResult:
            if let error = error { return fail("Reading FFF3 after the withoutResponse write failed: \(error.localizedDescription)") }
            guard check(characteristic.value == secondLastByte,
                        "FFF3 after the withoutResponse write: \(String(describing: characteristic.value)), expected ee") else { return }
            guard check(writeCallbacks == 1,
                        "withoutResponse must not call didWriteValueFor (callbacks: \(writeCallbacks))") else { return }
            let records = writeRecorder.requests
            guard check(records.count == 20,
                        "Expected 20 write chunk records after both writes, got \(records.count): \(records)") else { return }
            let second = Array(records.dropFirst(10))
            guard check(second.map(\.offset) == expectedOffsets,
                        "Unexpected withoutResponse chunk offsets: \(second.map(\.offset))") else { return }
            guard check(second.map(\.isFinal) == expectedFinalFlags,
                        "Unexpected withoutResponse final flags: \(second.map(\.isFinal))") else { return }
            guard check(second.map(\.count) == Array(repeating: chunkSize, count: 10),
                        "Unexpected withoutResponse chunk sizes: \(second.map(\.count))") else { return }
            guard check(second.allSatisfy { !$0.withResponse }, "Expected withoutResponse chunks") else { return }
            guard let fff2 = fff2 else { return fail("Missing FFF2") }
            step = .writingOversize
            peripheral.writeValue(Data(repeating: 0x11, count: 1025), for: fff2, type: .withResponse)
        default:
            fail("Unexpected FFF3 value callback while \(step.rawValue)")
        }
    }
}

/// Regression for fragmented-write concurrency: issuing two writeValue calls
/// back-to-back at mtu 73 must serialize them through the peripheral write
/// queue. Without the queue both writes start at offset 0 and the server clears
/// pending fragments with 0x07.
private final class ConcurrentWriteFlow: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    private enum Step: String {
        case idle = "idle"
        case scanning = "scanning"
        case connecting = "connecting"
        case discoveringServices = "discovering services"
        case discoveringCharacteristics = "discovering characteristics"
        case subscribing = "subscribing to FFF1"
        case writingConcurrent = "writing two 700B writes back-to-back"
        case readingFinal = "reading FFF3 after both writes"
        case queueAfterFailure = "queueing an oversized write then a valid write"
        case readingAfterFailure = "reading FFF3 after the failure-then-continue write"
        case disconnecting = "disconnecting"
        case done = "done"
    }

    let finished: XCTestExpectation
    var central: CBCentralManager?
    let writeRecorder = WriteRequestRecorder()
    private(set) var failure: String?
    private(set) var completed = false
    private var step: Step = .idle
    var stepName: String { step.rawValue }

    private var peripheral: CBPeripheral?
    private var fff1: CBCharacteristic?
    private var fff2: CBCharacteristic?
    private var fff3: CBCharacteristic?

    private var pairingCallbacks = 0
    private var writeCallbacks = 0
    private var notifications = 0

    private let smallMTU = 73
    private let chunkSize = 70
    private let payloadSize = 700
    private let expectedOffsets = [0, 70, 140, 210, 280, 350, 420, 490, 560, 630]
    private let expectedFinalFlags = [false, false, false, false, false, false, false, false, false, true]
    private let levelValue = Data([0x07])
    private let secondLastByte = Data([0xEE])
    private let thirdLastByte = Data([0xAA])
    private let oversizeLength = 1025
    private var oversizeChunkCount: Int {
        CBPeripheral.writeChunks(for: Data(repeating: 0x11, count: oversizeLength), chunkLimit: chunkSize).count
    }

    init(finished: XCTestExpectation) {
        self.finished = finished
    }

    private func fail(_ message: String, file: StaticString = #filePath, line: UInt = #line) {
        guard failure == nil else { return }
        failure = message
        XCTFail(message, file: file, line: line)
        finished.fulfill()
    }

    @discardableResult
    private func check(_ condition: @autoclosure () -> Bool, _ message: String,
                       file: StaticString = #filePath, line: UInt = #line) -> Bool {
        if condition() { return true }
        fail(message, file: file, line: line)
        return false
    }

    private func makePayload(lastByte: UInt8) -> Data {
        var payload = Data(repeating: 0x5A, count: payloadSize)
        payload[0] = 0x42
        payload[payload.count - 1] = lastByte
        return payload
    }

    // MARK: CBCentralManagerDelegate

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        guard failure == nil else { return }
        switch central.state {
        case .poweredOn:
            guard step == .idle else { return }
            step = .scanning
            central.scanForPeripherals(withServices: [CBUUID(string: "FFF0")])
        case .poweredOff:
            fail("The BLE bridge is unavailable")
        default:
            break
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                        advertisementData: [String: Any], rssi RSSI: NSNumber) {
        guard failure == nil, step == .scanning else { return }
        self.peripheral = peripheral
        guard check(peripheral.name == "BLE2WiFi Generic SDK", "Unexpected name: \(peripheral.name ?? "nil")") else { return }
        central.stopScan()
        step = .connecting
        central.connect(peripheral)
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        guard failure == nil, step == .connecting, peripheral === self.peripheral else { return }
        guard check(peripheral.mtu == 517, "Initial MTU: \(String(describing: peripheral.mtu))") else { return }
        guard check(peripheral.maximumWriteLength == 1024, "maximumWriteLength: \(peripheral.maximumWriteLength)") else { return }
        peripheral.mtu = smallMTU
        peripheral.delegate = self
        step = .discoveringServices
        peripheral.discoverServices([CBUUID(string: "FFF0")])
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        guard failure == nil else { return }
        fail("Connecting failed: \(error?.localizedDescription ?? "unknown error")")
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        guard failure == nil, step == .disconnecting else {
            if failure == nil { fail("Unexpected disconnect while \(step.rawValue)") }
            return
        }
        guard check(error == nil, "Disconnect failed: \(error?.localizedDescription ?? "unknown error")") else { return }
        guard check(peripheral.state == .disconnected, "State after disconnect: \(peripheral.state.rawValue)") else { return }
        guard check(writeCallbacks == 4, "Expected exactly 4 didWriteValueFor callbacks, got \(writeCallbacks)") else { return }
        guard check(notifications == 3, "Expected exactly 3 FFF1 rule notifications, got \(notifications)") else { return }
        guard check(writeRecorder.requests.count == 20 + oversizeChunkCount + 10,
                    "Expected \(20 + oversizeChunkCount + 10) write chunks in total, got \(writeRecorder.requests.count)") else { return }
        completed = true
        step = .done
        finished.fulfill()
    }

    // MARK: CBPeripheralDelegate

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        guard failure == nil, step == .discoveringServices else { return }
        if let error = error { return fail("discoverServices failed: \(error.localizedDescription)") }
        guard let service = peripheral.services?.first(where: { $0.uuid == CBUUID(string: "FFF0") }) else {
            return fail("Missing FFF0 service")
        }
        step = .discoveringCharacteristics
        peripheral.discoverCharacteristics(nil, for: service)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        guard failure == nil, step == .discoveringCharacteristics else { return }
        if let error = error { return fail("discoverCharacteristics failed: \(error.localizedDescription)") }
        let chars = service.characteristics ?? []
        guard let fff1 = chars.first(where: { $0.uuid == CBUUID(string: "FFF1") }),
              let fff2 = chars.first(where: { $0.uuid == CBUUID(string: "FFF2") }),
              let fff3 = chars.first(where: { $0.uuid == CBUUID(string: "FFF3") }) else {
            return fail("FFF0 is missing FFF1/FFF2/FFF3")
        }
        self.fff1 = fff1
        self.fff2 = fff2
        self.fff3 = fff3
        step = .subscribing
        // Subscribe without an explicit pair: this also exercises the automatic
        // pair retry before the concurrent write section starts.
        peripheral.setNotifyValue(true, for: fff1)
    }

    func peripheral(_ peripheral: CBPeripheral, didCompletePairing error: Error?) {
        guard failure == nil else { return }
        pairingCallbacks += 1
        if let error = error { return fail("Automatic pairing failed: \(error.localizedDescription)") }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        guard failure == nil, step == .subscribing, characteristic === fff1 else { return }
        if let error = error { return fail("Subscribe failed: \(error.localizedDescription)") }
        guard check(characteristic.isNotifying, "FFF1 is not notifying") else { return }
        guard check(pairingCallbacks == 1, "Expected one automatic pairing callback, got \(pairingCallbacks)") else { return }
        guard check(writeRecorder.requests.isEmpty, "No write requests should exist before the concurrent writes") else { return }
        guard let fff2 = fff2 else { return fail("Missing FFF2") }
        step = .writingConcurrent
        // Back-to-back without waiting for the first didWriteValueFor callback.
        // Without a per-peripheral write queue both writes would start at offset 0.
        peripheral.writeValue(makePayload(lastByte: 0xCD), for: fff2, type: .withResponse)
        peripheral.writeValue(makePayload(lastByte: 0xEE), for: fff2, type: .withResponse)
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        guard failure == nil else { return }
        guard check(characteristic === fff2, "Unexpected write callback for \(characteristic.uuid)") else { return }

        if step == .writingConcurrent {
            if let error = error {
                let gattStatus = (error as? BLE2WiFiError)?.gattStatus
                return fail("Queued write failed: \(error.localizedDescription) (gattStatus \(String(describing: gattStatus)))")
            }
            writeCallbacks += 1
            let records = writeRecorder.requests
            if writeCallbacks == 1 {
                // Delegate callbacks are delivered before the queue starts the next write.
                guard check(records.count == 10,
                            "The second write must not start before the first callback: expected 10 chunks, got \(records.count)") else { return }
                guard check(records.map(\.offset) == expectedOffsets,
                            "Unexpected first-write chunk offsets: \(records.map(\.offset))") else { return }
            } else if writeCallbacks == 2 {
                guard check(records.count == 20,
                            "Expected 20 write chunks after both writes, got \(records.count)") else { return }
                let allOffsets = records.map(\.offset)
                guard check(allOffsets == expectedOffsets + expectedOffsets,
                            "Writes were not serialized: offsets \(allOffsets)") else { return }
                guard check(records.map(\.isFinal) == expectedFinalFlags + expectedFinalFlags,
                            "Unexpected write chunk final flags: \(records.map(\.isFinal))") else { return }
                guard check(records.map(\.count) == Array(repeating: chunkSize, count: 20),
                            "Unexpected write chunk sizes: \(records.map(\.count))") else { return }
                guard check(records.allSatisfy { $0.withResponse }, "Expected withResponse chunks") else { return }
            } else {
                return fail("Expected exactly 2 didWriteValueFor callbacks for the first two writes, got \(writeCallbacks)")
            }
            maybeFinish(peripheral)
            return
        }

        if step == .queueAfterFailure {
            writeCallbacks += 1
            let records = writeRecorder.requests
            if writeCallbacks == 3 {
                guard let error = error else { return fail("Expected the oversized write to fail") }
                let bleError = error as? BLE2WiFiError
                guard check(bleError?.gattStatus == 0x0D,
                            "Oversized write gattStatus: \(String(describing: bleError?.gattStatus)), message: \(error.localizedDescription)") else { return }
                guard check(records.count == 20 + oversizeChunkCount,
                            "Expected \(20 + oversizeChunkCount) write chunks after the oversized write, got \(records.count)") else { return }
            } else if writeCallbacks == 4 {
                if let error = error {
                    let gattStatus = (error as? BLE2WiFiError)?.gattStatus
                    return fail("The queued write after a failed write must still run: \(error.localizedDescription) (gattStatus \(String(describing: gattStatus)))")
                }
                guard check(records.count == 20 + oversizeChunkCount + 10,
                            "Expected \(20 + oversizeChunkCount + 10) write chunks after the failure-then-continue writes, got \(records.count)") else { return }
                let tail = Array(records.suffix(10))
                guard check(tail.map(\.offset) == expectedOffsets,
                            "Chunk offsets after the failed write did not restart at 0: \(tail.map(\.offset))") else { return }
                guard check(tail.map(\.isFinal) == expectedFinalFlags,
                            "Unexpected chunk final flags after the failed write: \(tail.map(\.isFinal))") else { return }
                guard check(tail.allSatisfy { $0.withResponse }, "Expected withResponse chunks after the failed write") else { return }
            } else {
                return fail("Unexpected didWriteValueFor callback count \(writeCallbacks) while \(step.rawValue)")
            }
            maybeFinish(peripheral)
            return
        }

        fail("Unexpected didWriteValueFor while \(step.rawValue)")
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        guard failure == nil else { return }
        if characteristic === fff1 {
            guard step == .writingConcurrent || step == .queueAfterFailure else { return }
            if let error = error { return fail("Rule notification failed: \(error.localizedDescription)") }
            guard check(characteristic.value == levelValue,
                        "Rule notification value: \(String(describing: characteristic.value)), expected 07") else { return }
            notifications += 1
            guard check(notifications <= 3, "Unexpected extra FFF1 notification (count \(notifications))") else { return }
            maybeFinish(peripheral)
            return
        }
        guard characteristic === fff3 else {
            return fail("Unexpected value callback for \(characteristic.uuid) while \(step.rawValue)")
        }
        switch step {
        case .readingFinal:
            if let error = error { return fail("Reading FFF3 after both writes failed: \(error.localizedDescription)") }
            guard check(characteristic.value == secondLastByte,
                        "FFF3 after both queued writes: \(String(describing: characteristic.value)), expected ee") else { return }
            guard let fff2 = fff2 else { return fail("Missing FFF2") }
            // Queue an oversized (failing) write immediately followed by a valid
            // write: the queue must advance after the failure and restart at offset 0.
            step = .queueAfterFailure
            peripheral.writeValue(Data(repeating: 0x11, count: oversizeLength), for: fff2, type: .withResponse)
            peripheral.writeValue(makePayload(lastByte: 0xAA), for: fff2, type: .withResponse)
        case .readingAfterFailure:
            if let error = error { return fail("Reading FFF3 after the failure-then-continue write failed: \(error.localizedDescription)") }
            guard check(characteristic.value == thirdLastByte,
                        "FFF3 after the failure-then-continue write: \(String(describing: characteristic.value)), expected aa") else { return }
            step = .disconnecting
            central?.cancelPeripheralConnection(peripheral)
        default:
            fail("Unexpected value callback for \(characteristic.uuid) while \(step.rawValue)")
        }
    }

    private func maybeFinish(_ peripheral: CBPeripheral) {
        if step == .writingConcurrent, writeCallbacks == 2, notifications == 2 {
            guard let fff3 = fff3 else { return fail("Missing FFF3") }
            step = .readingFinal
            peripheral.readValue(for: fff3)
            return
        }
        if step == .queueAfterFailure, writeCallbacks == 4, notifications == 3 {
            guard let fff3 = fff3 else { return fail("Missing FFF3") }
            step = .readingAfterFailure
            peripheral.readValue(for: fff3)
        }
    }
}
