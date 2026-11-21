import Foundation
import XCTest
import BLE2WiFi

final class EchoTests: XCTestCase {
    func testEndpointValidation() throws {
        XCTAssertThrowsError(try BLE2WiFiConfiguration.configure(url: URL(string: "ws://127.0.0.1:8765/ble")!))
        XCTAssertThrowsError(try BLE2WiFiConfiguration.configure(url: URL(string: "wss://user@example.test/ble")!))
        XCTAssertNoThrow(try BLE2WiFiConfiguration.configure(url: URL(string: "wss://example.test/ble")!))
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
}

private final class EchoFlow: CBCentralManagerDelegate, CBPeripheralDelegate {
    let finished: XCTestExpectation
    var central: CBCentralManager?
    var notified = false
    var read = false
    var reading = false
    let service = CBUUID(string: "FFF0")
    let target = CBUUID(string: "FFF1")
    let bytes = Data([0, 32, 127, 255])

    init(finished: XCTestExpectation) { self.finished = finished }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        if central.state == .poweredOn { central.scanForPeripherals(withServices: [service]) }
        if central.state == .poweredOff { XCTFail("WebSocket is unavailable") }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                        advertisementData: [String: Any], rssi RSSI: NSNumber) {
        XCTAssertEqual(peripheral.name, "BLE2WiFi Echo")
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
        peripheral.discoverCharacteristics([target], for: service)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        XCTAssertNil(error)
        guard let characteristic = service.characteristics?.first, characteristic.uuid == target else { return XCTFail("Missing characteristic") }
        peripheral.setNotifyValue(true, for: characteristic)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        XCTAssertNil(error)
        XCTAssertTrue(characteristic.isNotifying)
        peripheral.writeValue(bytes, for: characteristic, type: .withResponse)
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        XCTAssertNil(error)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        XCTAssertNil(error)
        XCTAssertEqual(characteristic.value, bytes)
        if !reading {
            notified = true
            reading = true
            peripheral.readValue(for: characteristic)
        } else {
            read = true
            central?.cancelPeripheralConnection(peripheral)
        }
    }
}
