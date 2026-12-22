import Foundation

@objc(BLE2WiFiPeripheralDelegate)
public protocol CBPeripheralDelegate: AnyObject {
    @objc(peripheral:didDiscoverServices:)
    optional func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?)
    @objc(peripheral:didDiscoverCharacteristicsForService:error:)
    optional func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?)
    @objc(peripheral:didDiscoverDescriptorsForCharacteristic:error:)
    optional func peripheral(_ peripheral: CBPeripheral, didDiscoverDescriptorsFor characteristic: CBCharacteristic, error: Error?)
    @objc(peripheral:didUpdateValueForCharacteristic:error:)
    optional func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?)
    @objc(peripheral:didUpdateValueForDescriptor:error:)
    optional func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor descriptor: CBDescriptor, error: Error?)
    @objc(peripheral:didWriteValueForCharacteristic:error:)
    optional func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?)
    @objc(peripheral:didWriteValueForDescriptor:error:)
    optional func peripheral(_ peripheral: CBPeripheral, didWriteValueFor descriptor: CBDescriptor, error: Error?)
    @objc(peripheral:didUpdateNotificationStateForCharacteristic:error:)
    optional func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?)
    @objc(peripheral:didReadRSSI:error:)
    optional func peripheral(_ peripheral: CBPeripheral, didReadRSSI RSSI: NSNumber, error: Error?)
    @objc(peripheral:didDiscoverIncludedServicesFor:error:)
    optional func peripheral(_ peripheral: CBPeripheral, didDiscoverIncludedServicesFor service: CBService, error: Error?)
    @objc(peripheral:didModifyServices:)
    optional func peripheral(_ peripheral: CBPeripheral, didModifyServices invalidatedServices: [CBService])
    /// BLE2WiFi extension: called after an explicit `pair()` request or the
    /// automatic "Link is not paired" retry finishes. Failures carry
    /// `BLE2WiFiError.gattStatus` 0x05 (Insufficient Authentication).
    @objc(peripheral:didCompletePairing:)
    optional func peripheral(_ peripheral: CBPeripheral, didCompletePairing error: Error?)
}

struct AvailableDescriptor {
    let uuid: CBUUID
    let readable: Bool
    let writable: Bool
}

struct AvailableCharacteristic {
    let uuid: CBUUID
    let properties: CBCharacteristicProperties
    let descriptors: [AvailableDescriptor]
}

/// One sequential chunk of an MTU-fragmented GATT write.
struct WriteChunk {
    let offset: Int
    let data: Data
    let isFinal: Bool
}

private struct QueuedWrite {
    let data: Data
    let characteristic: CBCharacteristic
    let type: CBCharacteristicWriteType
}

@objc(BLE2WiFiService)
public final class CBService: NSObject {
    @objc(UUID) public let uuid: CBUUID
    @objc public weak var peripheral: CBPeripheral?
    @objc public let isPrimary = true
    @objc public internal(set) var characteristics: [CBCharacteristic]?
    /// CoreBluetooth semantics: nil until `discoverIncludedServices(_:for:)` is called.
    @objc public internal(set) var includedServices: [CBService]?
    let available: [AvailableCharacteristic]

    init(uuid: CBUUID, peripheral: CBPeripheral, available: [AvailableCharacteristic]) {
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
    @objc public internal(set) var descriptors: [CBDescriptor]?
    let availableDescriptors: [AvailableDescriptor]

    init(uuid: CBUUID, service: CBService, properties: CBCharacteristicProperties,
         availableDescriptors: [AvailableDescriptor] = []) {
        self.uuid = uuid
        self.service = service
        self.properties = properties
        self.availableDescriptors = availableDescriptors
        super.init()
        // CoreBluetooth semantics: descriptors stay nil until discoverDescriptors(for:) is called.
        descriptors = nil
    }
}

@objc(BLE2WiFiDescriptor)
public final class CBDescriptor: NSObject {
    @objc(UUID) public let uuid: CBUUID
    @objc public private(set) weak var characteristic: CBCharacteristic?
    @objc public internal(set) var value: Any?

    init(uuid: CBUUID, characteristic: CBCharacteristic) {
        self.uuid = uuid
        self.characteristic = characteristic
    }
}

@objc(BLE2WiFiPeripheral)
public final class CBPeripheral: NSObject {
    @objc public let identifier: UUID
    @objc public internal(set) var name: String?
    @objc public internal(set) var bridgeAddress: String?
    @objc public internal(set) var state: CBPeripheralState = .disconnected
    /// BLE2WiFi extension: true once the simulated pairing handshake completed
    /// for the current connection (explicitly or via the automatic retry), or
    /// after a pairing-gated GATT operation succeeds on a pairing-free link.
    /// Reset on disconnect.
    @objc public internal(set) var isPaired = false
    @objc public internal(set) var services: [CBService]?
    @objc public weak var delegate: CBPeripheralDelegate?
    @objc public var canSendWriteWithoutResponse: Bool { state == .connected }
    @objc public internal(set) var maximumWriteLength: Int = 512
    public internal(set) var mtu: Int?
    weak var central: CBCentralManager?
    var connectionID: String?
    var lastRSSI: NSNumber?
    var advertisedServiceUUIDs: [CBUUID] = []
    private var pairing = false
    private var pairingConnectionID: String?
    private var pairingWaiters: [((Error?) -> Void)?] = []
    private var writeQueue: [QueuedWrite] = []
    private var writeInProgress = false

    init(identifier: UUID, central: CBCentralManager) {
        self.identifier = identifier
        self.central = central
    }

    @objc(maximumWriteValueLengthForType:)
    public func maximumWriteValueLength(for type: CBCharacteristicWriteType) -> Int { maximumWriteLength }

    /// Reads the last RSSI seen in a scan result (or -60 when none is known).
    @objc public func readRSSI() {
        central?.queue.async { [weak self] in
            guard let self = self else { return }
            guard self.state == .connected else {
                self.delegate?.peripheral?(self, didReadRSSI: NSNumber(value: 127),
                                           error: BLE2WiFiError("Peripheral is not connected"))
                return
            }
            self.delegate?.peripheral?(self, didReadRSSI: self.lastRSSI ?? NSNumber(value: -60), error: nil)
        }
    }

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
                    let available = try characteristics.map { entry -> AvailableCharacteristic in
                        guard let uuid = (entry["uuid"] as? String).flatMap(CBUUID.wire),
                              let bits = entry["properties"] as? UInt, bits <= 255 else {
                            throw BLE2WiFiError("Invalid characteristic record")
                        }
                        let descriptorRecords = try (entry["descriptors"] as? [Frame] ?? []).map { record -> AvailableDescriptor in
                            guard let descriptorUUID = (record["uuid"] as? String).flatMap(CBUUID.wire) else {
                                throw BLE2WiFiError("Invalid descriptor record")
                            }
                            return AvailableDescriptor(uuid: descriptorUUID,
                                                       readable: record["readable"] as? Bool ?? false,
                                                       writable: record["writable"] as? Bool ?? false)
                        }
                        return AvailableCharacteristic(uuid: uuid,
                                                       properties: CBCharacteristicProperties(rawValue: bits),
                                                       descriptors: descriptorRecords)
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

    /// Mock included-service discovery: the WS bridge does not expose included
    /// services today, so this completes with an empty `includedServices` list.
    @objc(discoverIncludedServices:forService:)
    public func discoverIncludedServices(_ includedServiceUUIDs: [CBUUID]?, for service: CBService) {
        central?.queue.async { [weak self] in
            guard let self = self else { return }
            guard self.state == .connected, self.services?.contains(where: { $0 === service }) == true else {
                self.delegate?.peripheral?(self, didDiscoverIncludedServicesFor: service,
                                           error: BLE2WiFiError("Service is not connected"))
                return
            }
            let filter = Set(includedServiceUUIDs?.map(\.wireUUID) ?? [])
            if let included = service.includedServices {
                service.includedServices = filter.isEmpty ? included : included.filter { filter.contains($0.uuid.wireUUID) }
            } else {
                service.includedServices = []
            }
            self.delegate?.peripheral?(self, didDiscoverIncludedServicesFor: service, error: nil)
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
            for record in service.available where filter.isEmpty || filter.contains(record.uuid.wireUUID) {
                if !discovered.contains(where: { $0.uuid == record.uuid }) {
                    discovered.append(CBCharacteristic(uuid: record.uuid, service: service,
                                                       properties: record.properties,
                                                       availableDescriptors: record.descriptors))
                }
            }
            service.characteristics = discovered
            self.delegate?.peripheral?(self, didDiscoverCharacteristicsFor: service, error: nil)
        }
    }

    @objc(discoverDescriptorsForCharacteristic:)
    public func discoverDescriptors(for characteristic: CBCharacteristic) {
        central?.queue.async { [weak self] in
            guard let self = self else { return }
            guard self.state == .connected,
                  let service = characteristic.service,
                  self.services?.contains(where: { $0 === service }) == true,
                  service.characteristics?.contains(where: { $0 === characteristic }) == true else {
                self.delegate?.peripheral?(self, didDiscoverDescriptorsFor: characteristic,
                                           error: BLE2WiFiError("Characteristic is not part of this connection"))
                return
            }
            var descriptors = characteristic.descriptors ?? []
            for record in characteristic.availableDescriptors where !descriptors.contains(where: { $0.uuid == record.uuid }) {
                descriptors.append(CBDescriptor(uuid: record.uuid, characteristic: characteristic))
            }
            characteristic.descriptors = descriptors
            self.delegate?.peripheral?(self, didDiscoverDescriptorsFor: characteristic, error: nil)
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
        guard let central = central else { return }
        central.onQueue { [weak self] in
            guard let self = self else { return }
            self.enqueueWrite(data, for: characteristic, type: type)
        }
    }

    /// Appends a write to this peripheral's serial write queue. Writes are
    /// always ordered per peripheral, so a fragmented write can never be
    /// interleaved with another write (which would restart at offset 0 and
    /// make the runtime clear the pending fragments with 0x07).
    private func enqueueWrite(_ data: Data, for characteristic: CBCharacteristic, type: CBCharacteristicWriteType) {
        guard state == .connected, connectionID != nil else {
            // Preserve the previous asynchronous not-connected behavior:
            // route through perform so withResponse gets one failure callback
            // on the central queue and withoutResponse stays silent.
            perform("write", ["value": data.base64EncodedString(), "withResponse": type == .withResponse],
                    for: characteristic) { peripheral, result in
                if type == .withResponse {
                    peripheral.delegate?.peripheral?(peripheral, didWriteValueFor: characteristic, error: result.failure)
                }
            }
            return
        }
        writeQueue.append(QueuedWrite(data: data, characteristic: characteristic, type: type))
        startNextWriteIfNeeded()
    }

    private func startNextWriteIfNeeded() {
        guard !writeInProgress, !writeQueue.isEmpty else { return }
        guard state == .connected, connectionID != nil else {
            writeQueue.removeAll()
            writeInProgress = false
            return
        }
        writeInProgress = true
        let write = writeQueue.removeFirst()
        // When an MTU was negotiated, split writes that exceed the effective
        // chunk limit (min(mtu - 3, maximumWriteLength)) into sequential
        // offset/final fragments. Without an MTU (nil), keep the legacy
        // single-request path exactly as before.
        if let chunkLimit = writeChunkLimit, write.data.count > chunkLimit {
            let chunks = Self.writeChunks(for: write.data, chunkLimit: chunkLimit)
            sendWriteChunk(chunks, index: 0, for: write.characteristic, type: write.type)
        } else {
            perform("write", ["value": write.data.base64EncodedString(), "withResponse": write.type == .withResponse],
                    for: write.characteristic) { peripheral, result in
                if write.type == .withResponse {
                    peripheral.delegate?.peripheral?(peripheral, didWriteValueFor: write.characteristic, error: result.failure)
                }
                peripheral.finishQueuedWrite()
            }
        }
    }

    /// Marks the active write as finished and starts the next queued write.
    private func finishQueuedWrite() {
        guard writeInProgress else { return }
        writeInProgress = false
        startNextWriteIfNeeded()
    }

    /// Clears queued writes on disconnect without invoking any callbacks. The
    /// in-flight write's response is dropped by perform's connection guard,
    /// matching the pre-queue single-write behavior.
    func resetWriteQueue() {
        writeQueue.removeAll()
        writeInProgress = false
    }

    /// Effective per-chunk payload limit: min(mtu - 3, maximumWriteLength).
    /// Nil when no MTU is known, which keeps the legacy single-write path.
    private var writeChunkLimit: Int? {
        guard let mtu = mtu else { return nil }
        return max(1, min(mtu - 3, maximumWriteLength))
    }

    /// Splits data into sequential chunks with cumulative offsets. The final
    /// chunk carries isFinal = true; a tiny/empty payload yields one chunk.
    static func writeChunks(for data: Data, chunkLimit: Int) -> [WriteChunk] {
        let limit = max(1, chunkLimit)
        guard data.count > limit else {
            return [WriteChunk(offset: 0, data: data, isFinal: true)]
        }
        var chunks: [WriteChunk] = []
        var offset = 0
        while offset < data.count {
            let end = min(offset + limit, data.count)
            chunks.append(WriteChunk(offset: offset, data: data.subdata(in: offset..<end), isFinal: end == data.count))
            offset = end
        }
        return chunks
    }

    /// Sends offset/final fragments in order for one queued write. Intermediate
    /// chunks never surface to the app; withResponse writes get exactly one
    /// didWriteValueFor callback after the final chunk (or the failing chunk)
    /// and .withoutResponse keeps its legacy callback-free semantics. Every
    /// chunk goes through the shared perform/requestWithPairingRetry path, so
    /// an automatic pair retry and gattStatus errors work per chunk and the
    /// final status is forwarded. The queue advances on success and failure.
    private func sendWriteChunk(_ chunks: [WriteChunk], index: Int,
                                for characteristic: CBCharacteristic, type: CBCharacteristicWriteType) {
        let chunk = chunks[index]
        let payload: Frame = [
            "value": chunk.data.base64EncodedString(),
            "withResponse": type == .withResponse,
            "offset": chunk.offset,
            "final": chunk.isFinal,
        ]
        perform("write", payload, for: characteristic) { peripheral, result in
            switch result {
            case .success:
                let next = index + 1
                if next < chunks.count {
                    peripheral.sendWriteChunk(chunks, index: next, for: characteristic, type: type)
                } else {
                    if type == .withResponse {
                        peripheral.delegate?.peripheral?(peripheral, didWriteValueFor: characteristic, error: nil)
                    }
                    peripheral.finishQueuedWrite()
                }
            case .failure(let error):
                // Stop at the first failure and forward its gattStatus unchanged.
                if type == .withResponse {
                    peripheral.delegate?.peripheral?(peripheral, didWriteValueFor: characteristic, error: error)
                }
                peripheral.finishQueuedWrite()
            }
        }
    }

    @objc(readValueForDescriptor:)
    public func readValue(for descriptor: CBDescriptor) {
        perform("descriptor.read", [:], descriptor: descriptor) { peripheral, result in
            do {
                guard let value = Self.decode(try result.get()) else { throw BLE2WiFiError("Invalid descriptor value") }
                descriptor.value = value
                peripheral.delegate?.peripheral?(peripheral, didUpdateValueFor: descriptor, error: nil)
            } catch {
                peripheral.delegate?.peripheral?(peripheral, didUpdateValueFor: descriptor, error: error)
            }
        }
    }

    @objc(writeValue:forDescriptor:)
    public func writeValue(_ data: Data, for descriptor: CBDescriptor) {
        perform("descriptor.write", ["value": data.base64EncodedString()], descriptor: descriptor) { peripheral, result in
            if case .success = result { descriptor.value = data }
            peripheral.delegate?.peripheral?(peripheral, didWriteValueFor: descriptor, error: result.failure)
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
        var acknowledgement: Frame?
        if frame["ackRequired"] as? Bool == true,
           let notificationId = frame["notificationId"] as? String, !notificationId.isEmpty,
           let connectionId = connectionID {
            acknowledgement = ["connectionId": connectionId,
                               "serviceUuid": service.uuid.wireUUID,
                               "characteristicUuid": characteristic.uuid.wireUUID,
                               "notificationId": notificationId]
        }
        characteristic.value = value
        delegate?.peripheral?(self, didUpdateValueFor: characteristic, error: nil)
        if let acknowledgement = acknowledgement {
            central?.request("indication.ack", acknowledgement) { _ in }
        }
    }

    private static func decode(_ frame: Frame) -> Data? {
        guard let base64 = frame["value"] as? String else { return nil }
        return Data(base64Encoded: base64)
    }

    // MARK: - Explicit pairing (BLE2WiFi extension)

    /// Requests the simulated pairing handshake and reports the result through
    /// `peripheral(_:didCompletePairing:)` on the central's queue.
    @objc public func pair() {
        pair(completion: nil)
    }

    /// Requests the simulated pairing handshake. The completion and the optional
    /// delegate callback receive a `BLE2WiFiError` with `gattStatus` 0x05 on failure.
    @objc(pairWithCompletion:)
    public func pair(completion: ((Error?) -> Void)?) {
        guard let central = central else {
            completion?(BLE2WiFiError("Peripheral is not connected", gattStatus: 0x05))
            return
        }
        central.queue.async { [weak self] in
            guard let self = self else {
                completion?(BLE2WiFiError("Peripheral is not connected", gattStatus: 0x05))
                return
            }
            self.requestPairing(completion: completion)
        }
    }

    /// Shared pairing path for explicit pair() calls and the automatic
    /// "Link is not paired" retry. Must run on the central's queue. Concurrent
    /// requests coalesce into one `pair` WS request.
    func requestPairing(completion: ((Error?) -> Void)?) {
        pairingWaiters.append(completion)
        if isPaired {
            finishPairing(nil)
            return
        }
        if pairing { return }
        guard state == .connected, let id = connectionID else {
            finishPairing(BLE2WiFiError("Peripheral is not connected", gattStatus: 0x05))
            return
        }
        pairing = true
        pairingConnectionID = id
        central?.request("pair", ["connectionId": id]) { [weak self] result in
            guard let self = self, self.pairingConnectionID == id else { return }
            self.pairing = false
            self.pairingConnectionID = nil
            switch result {
            case .success:
                self.isPaired = true
                self.finishPairing(nil)
            case .failure(let error):
                self.finishPairing(Self.pairingError(error))
            }
        }
    }

    private func finishPairing(_ error: Error?) {
        guard !pairingWaiters.isEmpty else { return }
        let waiters = pairingWaiters
        pairingWaiters.removeAll()
        delegate?.peripheral?(self, didCompletePairing: error)
        for waiter in waiters { waiter?(error) }
    }

    private static func pairingError(_ error: Error) -> BLE2WiFiError {
        if let error = error as? BLE2WiFiError {
            if error.gattStatus != nil { return error }
            return BLE2WiFiError(error.message, recoverable: error.recoverable, gattStatus: 0x05)
        }
        return BLE2WiFiError(error.localizedDescription, gattStatus: 0x05)
    }

    /// Clears pairing state when the connection ends.
    func resetPairing() {
        let waiters = pairingWaiters
        pairingWaiters.removeAll()
        pairing = false
        pairingConnectionID = nil
        isPaired = false
        guard !waiters.isEmpty else { return }
        let error = BLE2WiFiError("Peripheral is not connected", gattStatus: 0x05)
        delegate?.peripheral?(self, didCompletePairing: error)
        for waiter in waiters { waiter?(error) }
    }

    private func perform(_ operation: String, _ payload: Frame, for characteristic: CBCharacteristic? = nil,
                         descriptor: CBDescriptor? = nil,
                         completion: @escaping (CBPeripheral, Result<Frame, Error>) -> Void) {
        central?.queue.async { [weak self] in
            guard let self = self, let central = self.central else { return }
            guard self.state == .connected, let id = self.connectionID else {
                completion(self, .failure(BLE2WiFiError("Peripheral is not connected")))
                return
            }
            var fields = payload
            fields["connectionId"] = id
            if characteristic != nil || descriptor != nil {
                let target = characteristic ?? descriptor?.characteristic
                guard let target = target, let service = target.service,
                      self.services?.contains(where: { $0 === service }) == true else {
                    completion(self, .failure(BLE2WiFiError("Characteristic is not part of this connection")))
                    return
                }
                fields["serviceUuid"] = service.uuid.wireUUID
                fields["characteristicUuid"] = target.uuid.wireUUID
                if let descriptor = descriptor {
                    guard descriptor.characteristic === target else {
                        completion(self, .failure(BLE2WiFiError("Descriptor is not part of this connection")))
                        return
                    }
                    fields["descriptorUuid"] = descriptor.uuid.wireUUID
                }
            }
            central.requestWithPairingRetry(operation, fields) { [weak self] result in
                guard let self = self, self.connectionID == id, self.state == .connected else { return }
                // Service discovery is not gated by the simulated pairing state,
                // so only a successful gated GATT operation implies a paired link.
                if case .success = result, operation != "discover" { self.isPaired = true }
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
