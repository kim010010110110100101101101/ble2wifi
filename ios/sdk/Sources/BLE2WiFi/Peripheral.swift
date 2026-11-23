import Foundation

@objc(BLE2WiFiPeripheralDelegate)
public protocol CBPeripheralDelegate: AnyObject {
    @objc(peripheral:didDiscoverServices:)
    optional func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?)
    @objc(peripheral:didDiscoverCharacteristicsForService:error:)
    optional func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?)
    @objc(peripheral:didUpdateValueForCharacteristic:error:)
    optional func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?)
    @objc(peripheral:didWriteValueForCharacteristic:error:)
    optional func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?)
    @objc(peripheral:didUpdateNotificationStateForCharacteristic:error:)
    optional func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?)
}

@objc(BLE2WiFiService)
public final class CBService: NSObject {
    @objc(UUID) public let uuid: CBUUID
    @objc public weak var peripheral: CBPeripheral?
    @objc public let isPrimary = true
    @objc public internal(set) var characteristics: [CBCharacteristic]?
    let available: [(CBUUID, CBCharacteristicProperties)]

    init(uuid: CBUUID, peripheral: CBPeripheral, available: [(CBUUID, CBCharacteristicProperties)]) {
        self.uuid = uuid
        self.peripheral = peripheral
        self.available = available
    }
}

@objc(BLE2WiFiCharacteristic)
public final class CBCharacteristic: NSObject {
    @objc(UUID) public let uuid: CBUUID
    @objc public let properties: CBCharacteristicProperties
    @objc public private(set) weak var service: CBService?
    @objc public internal(set) var value: Data?
    @objc public internal(set) var isNotifying = false

    init(uuid: CBUUID, service: CBService, properties: CBCharacteristicProperties) {
        self.uuid = uuid
        self.service = service
        self.properties = properties
    }
}

@objc(BLE2WiFiPeripheral)
public final class CBPeripheral: NSObject {
    @objc public let identifier: UUID
    @objc public internal(set) var name: String?
    @objc public internal(set) var bridgeAddress: String?
    @objc public internal(set) var state: CBPeripheralState = .disconnected
    @objc public internal(set) var services: [CBService]?
    @objc public weak var delegate: CBPeripheralDelegate?
    @objc public var canSendWriteWithoutResponse: Bool { state == .connected }
    weak var central: CBCentralManager?
    var connectionID: String?

    init(identifier: UUID, central: CBCentralManager) {
        self.identifier = identifier
        self.central = central
    }

    @objc(maximumWriteValueLengthForType:)
    public func maximumWriteValueLength(for type: CBCharacteristicWriteType) -> Int { 512 }

    @objc public func discoverServices(_ serviceUUIDs: [CBUUID]?) {
        let filter = Set(serviceUUIDs?.map(\.wireUUID) ?? [])
        perform("discover", [:]) { peripheral, result in
            do {
                guard let records = try result.get()["services"] as? [Frame] else {
                    throw BLE2WiFiError("Invalid service discovery payload")
                }
                var services: [CBService] = []
                for record in records {
                    guard let uuid = (record["uuid"] as? String).flatMap(CBUUID.wire),
                          let characteristics = record["characteristics"] as? [Frame] else {
                        throw BLE2WiFiError("Invalid service record")
                    }
                    guard filter.isEmpty || filter.contains(uuid.wireUUID) else { continue }
                    let available = try characteristics.map { entry -> (CBUUID, CBCharacteristicProperties) in
                        guard let uuid = (entry["uuid"] as? String).flatMap(CBUUID.wire),
                              let bits = entry["properties"] as? UInt, bits <= 255 else {
                            throw BLE2WiFiError("Invalid characteristic record")
                        }
                        return (uuid, CBCharacteristicProperties(rawValue: bits))
                    }
                    services.append(peripheral.services?.first { $0.uuid == uuid }
                        ?? CBService(uuid: uuid, peripheral: peripheral, available: available))
                }
                for service in peripheral.services ?? [] where !services.contains(where: { $0.uuid == service.uuid }) {
                    services.append(service)
                }
                peripheral.services = services
                peripheral.delegate?.peripheral?(peripheral, didDiscoverServices: nil)
            } catch {
                peripheral.delegate?.peripheral?(peripheral, didDiscoverServices: error)
            }
        }
    }

    @objc(discoverCharacteristics:forService:)
    public func discoverCharacteristics(_ characteristicUUIDs: [CBUUID]?, for service: CBService) {
        let filter = Set(characteristicUUIDs?.map(\.wireUUID) ?? [])
        central?.queue.async { [weak self] in
            guard let self = self else { return }
            guard self.state == .connected, self.services?.contains(where: { $0 === service }) == true else {
                self.delegate?.peripheral?(self, didDiscoverCharacteristicsFor: service, error: BLE2WiFiError("Service is not connected"))
                return
            }
            var discovered = service.characteristics ?? []
            for (uuid, properties) in service.available where filter.isEmpty || filter.contains(uuid.wireUUID) {
                if !discovered.contains(where: { $0.uuid == uuid }) {
                    discovered.append(CBCharacteristic(uuid: uuid, service: service, properties: properties))
                }
            }
            service.characteristics = discovered
            self.delegate?.peripheral?(self, didDiscoverCharacteristicsFor: service, error: nil)
        }
    }

    @objc(readValueForCharacteristic:)
    public func readValue(for characteristic: CBCharacteristic) {
        perform("read", [:], for: characteristic) { peripheral, result in
            do {
                guard let value = Self.decode(try result.get()) else { throw BLE2WiFiError("Invalid read value") }
                characteristic.value = value
                peripheral.delegate?.peripheral?(peripheral, didUpdateValueFor: characteristic, error: nil)
            } catch { peripheral.delegate?.peripheral?(peripheral, didUpdateValueFor: characteristic, error: error) }
        }
    }

    @objc(writeValue:forCharacteristic:type:)
    public func writeValue(_ data: Data, for characteristic: CBCharacteristic, type: CBCharacteristicWriteType) {
        perform("write", ["value": data.base64EncodedString(), "withResponse": type == .withResponse], for: characteristic) { peripheral, result in
            if type == .withResponse {
                peripheral.delegate?.peripheral?(peripheral, didWriteValueFor: characteristic, error: result.failure)
            }
        }
    }

    @objc(setNotifyValue:forCharacteristic:)
    public func setNotifyValue(_ enabled: Bool, for characteristic: CBCharacteristic) {
        perform("subscribe", ["enabled": enabled], for: characteristic) { peripheral, result in
            if case .success = result { characteristic.isNotifying = enabled }
            peripheral.delegate?.peripheral?(peripheral, didUpdateNotificationStateFor: characteristic, error: result.failure)
        }
    }

    func notify(_ frame: Frame) {
        guard state == .connected, let value = Self.decode(frame),
              let service = services?.first(where: { $0.uuid.wireUUID == frame["serviceUuid"] as? String }),
              let characteristic = service.characteristics?.first(where: { $0.uuid.wireUUID == frame["characteristicUuid"] as? String }),
              characteristic.isNotifying else { return }
        characteristic.value = value
        delegate?.peripheral?(self, didUpdateValueFor: characteristic, error: nil)
    }

    private static func decode(_ frame: Frame) -> Data? {
        guard let base64 = frame["value"] as? String else { return nil }
        return Data(base64Encoded: base64)
    }

    private func perform(_ operation: String, _ payload: Frame, for characteristic: CBCharacteristic? = nil,
                         completion: @escaping (CBPeripheral, Result<Frame, Error>) -> Void) {
        central?.queue.async { [weak self] in
            guard let self = self, let central = self.central else { return }
            guard self.state == .connected, let id = self.connectionID else {
                completion(self, .failure(BLE2WiFiError("Peripheral is not connected")))
                return
            }
            var fields = payload
            fields["connectionId"] = id
            if let characteristic = characteristic {
                guard let service = characteristic.service,
                      self.services?.contains(where: { $0 === service }) == true else {
                    completion(self, .failure(BLE2WiFiError("Characteristic is not part of this connection")))
                    return
                }
                fields["serviceUuid"] = service.uuid.wireUUID
                fields["characteristicUuid"] = characteristic.uuid.wireUUID
            }
            central.request(operation, fields) { [weak self] result in
                guard let self = self, self.connectionID == id, self.state == .connected else { return }
                completion(self, result)
            }
        }
    }
}

private extension Result {
    var failure: Failure? {
        if case .failure(let error) = self { return error }
        return nil
    }
}
