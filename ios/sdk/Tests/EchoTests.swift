import Foundation
import XCTest
@testable import BLE2WiFi

final class EchoTests: XCTestCase {
    func testEndpointValidation() throws {
        XCTAssertThrowsError(try BLE2WiFiConfiguration.configure(url: URL(string: "ws://127.0.0.1:8765/ble")!))
        XCTAssertThrowsError(try BLE2WiFiConfiguration.configure(url: URL(string: "wss://user@example.test/ble")!))
        XCTAssertNoThrow(try BLE2WiFiConfiguration.configure(url: URL(string: "wss://example.test/ble")!))
    }

    func testEndpointNormalization() throws {
        try BLE2WiFiConfiguration.configure(endpoint: "  http://192.168.1.20:8765  ", bearerToken: "token",
                                            allowInsecure: true)
        let request = try XCTUnwrap(BLE2WiFiConfiguration.currentRequest())
        XCTAssertEqual(request.url?.absoluteString, "ws://192.168.1.20:8765/ble")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer token")

        try BLE2WiFiConfiguration.configure(url: URL(string: "wss://example.test/ble/")!)
        XCTAssertEqual(BLE2WiFiConfiguration.currentRequest()?.url?.absoluteString, "wss://example.test/ble")
    }

    func testEndpointRequiresInsecureOptInForPlainLAN() {
        // A bare host:port is accepted as ws:// but still needs allowInsecure.
        XCTAssertThrowsError(try BLE2WiFiConfiguration.configure(endpoint: "192.168.1.20:8765/ble"))
        XCTAssertThrowsError(try BLE2WiFiConfiguration.configure(endpoint: "ws://192.168.1.20:8765/ble"))
        XCTAssertThrowsError(try BLE2WiFiConfiguration.configure(endpoint: "   ", allowInsecure: true))
        XCTAssertThrowsError(try BLE2WiFiConfiguration.configure(endpoint: "ws://user@192.168.1.20:8765/ble",
                                                                 allowInsecure: true))
    }

    func testEchoFlow() throws {
        guard let endpoint = ProcessInfo.processInfo.environment["BLE2WIFI_TEST_URL"], let url = URL(string: endpoint) else {
            throw XCTSkip("Start the simulator and set BLE2WIFI_TEST_URL to its endpoint")
        }
        try BLE2WiFiConfiguration.configure(url: url, allowInsecure: true)
        let finished = expectation(description: "BLE echo round trip")
        let flow = EchoFlow(finished: finished)
        flow.central = CBCentralManager(delegate: flow, queue: .main)
        wait(for: [finished], timeout: 12)
        XCTAssertTrue(flow.notified)
        XCTAssertTrue(flow.read)
    }

    func testFramedBodyProject() throws {
        let environment = ProcessInfo.processInfo.environment
        guard let endpoint = environment["BLE2WIFI_FRAMED_TEST_URL"], let url = URL(string: endpoint),
              let payload = environment["BLE2WIFI_FRAMED_TEST_PAYLOAD"].flatMap({ Data(base64Encoded: $0) }),
              let expected = environment["BLE2WIFI_FRAMED_TEST_EXPECTED"].flatMap({ Data(base64Encoded: $0) }) else {
            throw XCTSkip("Start a body-only VCI project and set the framed test URL, payload and expected response")
        }
        try BLE2WiFiConfiguration.configure(url: url, allowInsecure: true)
        let finished = expectation(description: "Body-only project through native BLE API")
        let flow = EchoFlow(finished: finished, bytes: payload, expected: expected,
                            writer: CBUUID(string: "FFF2"), deviceName: "BLE2WiFi VCI")
        flow.central = CBCentralManager(delegate: flow, queue: .main)
        wait(for: [finished], timeout: 12)
        XCTAssertTrue(flow.notified)
        XCTAssertTrue(flow.read)
    }

    func testVciEcuVin() throws {
        guard let endpoint = ProcessInfo.processInfo.environment["BLE2WIFI_ECU_TEST_URL"],
              let url = URL(string: endpoint) else {
            throw XCTSkip("Start the VCI ECU project and set BLE2WIFI_ECU_TEST_URL")
        }
        let request = Data([0x55, 0xAA, 0xF0, 0xF8, 0, 5, 0x37, 0x21, 1, 9, 2, 0x11])
        var response = Data([0x55, 0xAA, 0xF8, 0xF0, 0, 0x17, 0x37, 0x61, 1, 0x49, 2, 1])
        response.append(contentsOf: "TESTECU0000000001".utf8)
        response.append(0x46)
        try BLE2WiFiConfiguration.configure(url: url, allowInsecure: true)
        let finished = expectation(description: "VCI ECU VIN through BLE API")
        let flow = EchoFlow(finished: finished, bytes: request, expected: response,
                            writer: CBUUID(string: "FFF2"), deviceName: "BLE2WiFi VCI ECU")
        flow.central = CBCentralManager(delegate: flow, queue: .main)
        wait(for: [finished], timeout: 12)
        XCTAssertTrue(flow.notified)
        XCTAssertTrue(flow.read)
    }
}

private final class EchoFlow: CBCentralManagerDelegate, CBPeripheralDelegate {
    let finished: XCTestExpectation
    var central: CBCentralManager?
    var notified = false
    var read = false
    var reading = false
    let service = CBUUID(string: "FFF0")
    let target = CBUUID(string: "FFF1")
    let bytes: Data
    let expected: Data
    let writer: CBUUID
    let deviceName: String
    var received = Data()
    var lastFragment = Data()
    var writeCharacteristic: CBCharacteristic?

    init(finished: XCTestExpectation, bytes: Data = Data([0, 32, 127, 255]), expected: Data? = nil,
         writer: CBUUID = CBUUID(string: "FFF1"), deviceName: String = "BLE2WiFi Echo") {
        self.finished = finished
        self.bytes = bytes
        self.expected = expected ?? bytes
        self.writer = writer
        self.deviceName = deviceName
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        if central.state == .poweredOn { central.scanForPeripherals(withServices: [service]) }
        if central.state == .poweredOff { XCTFail("WebSocket is unavailable") }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                        advertisementData: [String: Any], rssi RSSI: NSNumber) {
        XCTAssertEqual(peripheral.name, deviceName)
        XCTAssertEqual(advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID], [service])
        central.stopScan()
        central.connect(peripheral)
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        peripheral.delegate = self
        peripheral.discoverServices([service])
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        XCTAssertNil(error)
        XCTAssertEqual(peripheral.state, .disconnected)
        finished.fulfill()
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        XCTAssertNil(error)
        guard let service = peripheral.services?.first, service.uuid == self.service else { return XCTFail("Missing service") }
        peripheral.discoverCharacteristics([target, writer], for: service)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        XCTAssertNil(error)
        guard let characteristic = service.characteristics?.first(where: { $0.uuid == target }),
              let writer = service.characteristics?.first(where: { $0.uuid == self.writer }) else { return XCTFail("Missing characteristic") }
        writeCharacteristic = writer
        peripheral.setNotifyValue(true, for: characteristic)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        XCTAssertNil(error)
        XCTAssertTrue(characteristic.isNotifying)
        guard let writer = writeCharacteristic else { return XCTFail("Missing write characteristic") }
        if writer.properties.contains(.write) {
            peripheral.writeValue(bytes, for: writer, type: .withResponse)
        } else {
            for offset in stride(from: 0, to: bytes.count, by: 20) {
                peripheral.writeValue(bytes.subdata(in: offset..<min(offset + 20, bytes.count)), for: writer, type: .withoutResponse)
            }
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        XCTAssertNil(error)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        XCTAssertNil(error)
        guard let value = characteristic.value else { return XCTFail("Missing value") }
        if !reading {
            lastFragment = value
            received.append(value)
            XCTAssertLessThanOrEqual(received.count, expected.count)
            guard received.count >= expected.count else { return }
            XCTAssertEqual(received, expected)
            notified = true
            reading = true
            peripheral.readValue(for: characteristic)
        } else {
            XCTAssertEqual(value, lastFragment)
            read = true
            central?.cancelPeripheralConnection(peripheral)
        }
    }
}
