import Foundation
import CoreBluetooth

public typealias CBUUID = CoreBluetooth.CBUUID
public typealias CBManagerState = CoreBluetooth.CBManagerState
public typealias CBPeripheralState = CoreBluetooth.CBPeripheralState
public typealias CBCharacteristicProperties = CoreBluetooth.CBCharacteristicProperties
public typealias CBCharacteristicWriteType = CoreBluetooth.CBCharacteristicWriteType
public typealias CBAdvertisementData = [String: Any]
public let CBAdvertisementDataLocalNameKey = CoreBluetooth.CBAdvertisementDataLocalNameKey
public let CBAdvertisementDataServiceUUIDsKey = CoreBluetooth.CBAdvertisementDataServiceUUIDsKey
public let CBAdvertisementDataIsConnectable = CoreBluetooth.CBAdvertisementDataIsConnectable
public let CBAdvertisementDataManufacturerDataKey = CoreBluetooth.CBAdvertisementDataManufacturerDataKey
public let CBAdvertisementDataServiceDataKey = CoreBluetooth.CBAdvertisementDataServiceDataKey
public let CBAdvertisementDataTxPowerLevelKey = CoreBluetooth.CBAdvertisementDataTxPowerLevelKey
public let CBCentralManagerScanOptionAllowDuplicatesKey = CoreBluetooth.CBCentralManagerScanOptionAllowDuplicatesKey

extension CBUUID {
    var wireUUID: String {
        let value = uuidString.lowercased()
        if value.count == 4 { return "0000\(value)-0000-1000-8000-00805f9b34fb" }
        if value.count == 8 { return "\(value)-0000-1000-8000-00805f9b34fb" }
        return value
    }

    static func wire(_ value: String) -> CBUUID? {
        guard UUID(uuidString: value) != nil else { return nil }
        let lower = value.lowercased()
        if lower.hasSuffix("-0000-1000-8000-00805f9b34fb") {
            let prefix = lower.prefix(8)
            return CBUUID(string: String(prefix.hasPrefix("0000") ? prefix.suffix(4) : prefix))
        }
        return CBUUID(string: lower)
    }
}

@objc(BLE2WiFiCentralManagerDelegate)
public protocol CBCentralManagerDelegate: AnyObject {
    func centralManagerDidUpdateState(_ central: CBCentralManager)
    @objc(centralManager:didDiscoverPeripheral:advertisementData:RSSI:)
    optional func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                                 advertisementData: [String: Any], rssi RSSI: NSNumber)
    @objc(centralManager:didConnectPeripheral:)
    optional func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral)
    @objc(centralManager:didFailToConnectPeripheral:error:)
    optional func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?)
    @objc(centralManager:didDisconnectPeripheral:error:)
    optional func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?)
}

@objc(BLE2WiFiCentralManager)
public final class CBCentralManager: NSObject {
    @objc public weak var delegate: CBCentralManagerDelegate?
    @objc public private(set) var state: CBManagerState = .unknown
    @objc public var isScanning: Bool { scanID != nil }
    let queue: DispatchQueue
    private let callbackQueueIsMain: Bool
    private let queueKey = DispatchSpecificKey<UInt8>()
    private var socket: BridgeSocket?
    private let reconnects: Bool
    private var reconnectDelay: TimeInterval = 0.5
    #if DEBUG
    private let traceID = String(UUID().uuidString.prefix(8))
    private var connectionAttempt = 0
    #endif
    private var scanID: String?
    private var allowDuplicates = false
    private var seen: Set<UUID> = []
    private var peripherals: [UUID: CBPeripheral] = [:]
    private var links: [String: CBPeripheral] = [:]
    /// Internal test hook: observes every request frame just before it is sent
    /// to the bridge, including pair retries and individual write fragments.
    var requestObserver: ((String, Frame) -> Void)?

    @objc(initWithDelegate:queue:)
    public convenience init(delegate: CBCentralManagerDelegate?, queue: DispatchQueue?) {
        self.init(delegate: delegate, queue: queue, options: nil)
    }

    @objc(initWithDelegate:queue:options:)
    public init(delegate: CBCentralManagerDelegate?, queue: DispatchQueue?, options: [String: Any]?) {
        self.delegate = delegate
        reconnects = options?["BLE2WiFiReconnect"] as? Bool == true
        let target = queue ?? .main
        self.callbackQueueIsMain = target === DispatchQueue.main
        self.queue = DispatchQueue(label: "BLE2WiFi.central", target: target)
        super.init()
        self.queue.setSpecific(key: queueKey, value: 1)
        if !callbackQueueIsMain { target.setSpecific(key: queueKey, value: 1) }
        self.queue.async { [weak self] in self?.open() }
    }

    /// Runs `body` on the central queue synchronously, avoiding a deadlock when
    /// the caller is already on the queue (or on the main thread when the queue
    /// targets the main queue).
    func onQueue<T>(_ body: () -> T) -> T {
        if DispatchQueue.getSpecific(key: queueKey) != nil { return body() }
        if callbackQueueIsMain && Thread.isMainThread { return body() }
        return queue.sync(execute: body)
    }

    private func open() {
        #if DEBUG
        connectionAttempt += 1
        NSLog("[BLE2WiFi][CENTRAL %@] connection attempt=%ld", traceID, connectionAttempt)
        #endif
        guard let request = BLE2WiFiConfiguration.currentRequest() else {
            #if DEBUG
            NSLog("[BLE2WiFi] WS not configured")
            #endif
            changeState(.poweredOff)
            NotificationCenter.default.post(name: BLE2WiFiConfiguration.configurationRequiredNotification, object: nil)
            return
        }
        let socket = BridgeSocket(request: request, queue: queue, onEvent: { [weak self] event in
            self?.handle(event)
        }, onClose: { [weak self] error in
            self?.transportClosed(error)
        })
        self.socket = socket
        socket.start { [weak self] in
            self?.reconnectDelay = 0.5
            self?.changeState(.poweredOn)
        }
    }

    private func changeState(_ next: CBManagerState) {
        state = next
        delegate?.centralManagerDidUpdateState(self)
    }

    @objc(scanForPeripheralsWithServices:options:)
    public func scanForPeripherals(withServices serviceUUIDs: [CBUUID]?, options: [String: Any]? = nil) {
        queue.async { [weak self] in
            guard let self = self, self.state == .poweredOn else { return }
            self.stopActiveScan()
            let id = UUID().uuidString.lowercased()
            self.scanID = id
            self.seen.removeAll()
            self.allowDuplicates = options?[CBCentralManagerScanOptionAllowDuplicatesKey] as? Bool ?? false
            self.request("scan.start", ["scanId": id, "serviceUuids": serviceUUIDs?.map(\.wireUUID) ?? []]) { [weak self] result in
                if case .failure = result, self?.scanID == id { self?.scanID = nil }
            }
        }
    }

    @objc public func stopScan() { queue.async { [weak self] in self?.stopActiveScan() } }

    /// Returns the cached `CBPeripheral` objects for the given identifiers (a
    /// peripheral is cached after it was seen in a scan result).
    @objc(retrievePeripheralsWithIdentifiers:)
    public func retrievePeripherals(withIdentifiers identifiers: [UUID]) -> [CBPeripheral] {
        onQueue {
            var result: [CBPeripheral] = []
            for identifier in identifiers {
                let peripheral = peripherals[identifier] ?? links.values.first(where: { $0.identifier == identifier })
                if let peripheral = peripheral, !result.contains(where: { $0 === peripheral }) {
                    result.append(peripheral)
                }
            }
            return result
        }
    }

    /// Returns connected peripherals, optionally filtered by service UUIDs.
    /// Matches discovered services and services seen in the scan advertisement.
    @objc(retrieveConnectedPeripheralsWithServices:)
    public func retrieveConnectedPeripherals(withServices serviceUUIDs: [CBUUID]) -> [CBPeripheral] {
        onQueue {
            let filter = Set(serviceUUIDs.map(\.wireUUID))
            var result: [CBPeripheral] = []
            for peripheral in links.values where peripheral.state == .connected {
                if !filter.isEmpty {
                    let known = (peripheral.services ?? []).map { $0.uuid.wireUUID } +
                        peripheral.advertisedServiceUUIDs.map(\.wireUUID)
                    guard known.contains(where: { filter.contains($0) }) else { continue }
                }
                if !result.contains(where: { $0 === peripheral }) { result.append(peripheral) }
            }
            return result
        }
    }

    private func stopActiveScan() {
        guard let id = scanID else { return }
        scanID = nil
        request("scan.stop", ["scanId": id]) { _ in }
    }

    @objc(connectPeripheral:options:)
    public func connect(_ peripheral: CBPeripheral, options: [String: Any]? = nil) {
        queue.async { [weak self] in
            guard let self = self, peripheral.central === self, peripheral.state == .disconnected else { return }
            let id = UUID().uuidString.lowercased()
            self.links[id] = peripheral
            peripheral.connectionID = id
            peripheral.state = .connecting
            self.request("connect", ["connectionId": id, "deviceId": peripheral.identifier.uuidString.lowercased()]) { [weak self] result in
                guard let self = self, peripheral.connectionID == id, peripheral.state == .connecting else { return }
                switch result {
                case .success(let result):
                    peripheral.maximumWriteLength = (result["maxWriteLength"] as? Int) ?? 512
                    peripheral.mtu = result["mtu"] as? Int
                    peripheral.state = .connected
                    self.delegate?.centralManager?(self, didConnect: peripheral)
                case .failure(let error): self.end(id, error: error)
                }
            }
        }
    }

    @objc public func cancelPeripheralConnection(_ peripheral: CBPeripheral) {
        queue.async { [weak self] in
            guard let self = self, peripheral.central === self, let id = peripheral.connectionID,
                  peripheral.state != .disconnecting else { return }
            peripheral.state = .disconnecting
            self.request("disconnect", ["connectionId": id]) { [weak self] result in
                switch result {
                case .success: self?.end(id, error: nil)
                case .failure(let error): self?.end(id, error: error)
                }
            }
        }
    }

    func request(_ operation: String, _ fields: Frame, completion: @escaping BridgeSocket.Completion) {
        guard let socket = socket, state == .poweredOn else {
            completion(.failure(BLE2WiFiError("BLE bridge is not connected")))
            return
        }
        requestObserver?(operation, fields)
        socket.request(operation, fields, completion: completion)
    }

    /// Sends a request that may require the simulated pairing gate. On the first
    /// "Link is not paired" failure this sends the optional `pair` operation and
    /// retries the original request exactly once; every other error is passed
    /// through unchanged.
    func requestWithPairingRetry(_ operation: String, _ fields: Frame, completion: @escaping BridgeSocket.Completion) {
        request(operation, fields) { [weak self] result in
            guard let self = self else { return }
            guard case .failure(let error) = result, Self.isNotPairedError(error),
                  let connectionId = fields["connectionId"] as? String,
                  let peripheral = self.links[connectionId] else {
                completion(result)
                return
            }
            peripheral.requestPairing { pairingError in
                if let pairingError = pairingError {
                    completion(.failure(pairingError))
                } else {
                    self.request(operation, fields, completion: completion)
                }
            }
        }
    }

    private static func isNotPairedError(_ error: Error) -> Bool {
        if let error = error as? BLE2WiFiError {
            return error.message == "Link is not paired" || error.gattStatus == 0x05
        }
        return error.localizedDescription == "Link is not paired"
    }

    private func transportClosed(_ error: Error) {
        #if DEBUG
        let failure = error as NSError
        NSLog("[BLE2WiFi] WebSocket closed: %@ (%@ %ld)", error.localizedDescription, failure.domain, failure.code)
        #endif
        socket = nil
        scanID = nil
        changeState(.poweredOff)
        for id in Array(links.keys) { end(id, error: error) }
        // ATS, token and path failures cannot be fixed by reconnecting.
        guard reconnects, (error as? BLE2WiFiError)?.recoverable ?? true else { return }
        let delay = reconnectDelay
        reconnectDelay = min(delay * 2, 8)
        #if DEBUG
        NSLog("[BLE2WiFi][CENTRAL %@] reconnect in %.1fs after attempt=%ld", traceID, delay, connectionAttempt)
        #endif
        queue.asyncAfter(deadline: .now() + delay) { [weak self] in self?.open() }
    }

    @objc(synchronizeCallbacks:)
    public func synchronizeCallbacks(_ block: @escaping () -> Void) {
        queue.async { block() }
    }

    private func end(_ id: String, error: Error?) {
        guard let peripheral = links.removeValue(forKey: id) else { return }
        let previous = peripheral.state
        peripheral.connectionID = nil
        for service in peripheral.services ?? [] {
            for characteristic in service.characteristics ?? [] {
                characteristic.isNotifying = false
            }
        }
        peripheral.services = nil
        peripheral.state = .disconnected
        peripheral.resetPairing()
        peripheral.resetWriteQueue()
        if previous == .connecting {
            delegate?.centralManager?(self, didFailToConnect: peripheral, error: error)
        } else {
            delegate?.centralManager?(self, didDisconnectPeripheral: peripheral, error: error)
        }
    }

    private func handle(_ frame: Frame) {
        switch frame["event"] as? String {
        case "scan.result":
            guard let id = scanID, frame["scanId"] as? String == id,
                  let deviceID = (frame["deviceId"] as? String).flatMap(UUID.init(uuidString:)),
                  let rssi = frame["rssi"] as? Int,
                  allowDuplicates || seen.insert(deviceID).inserted else { return }
            let peripheral = peripherals[deviceID] ?? CBPeripheral(identifier: deviceID, central: self)
            peripheral.name = frame["name"] as? String
            peripheral.bridgeAddress = frame["address"] as? String
            peripheral.lastRSSI = NSNumber(value: rssi)
            peripheral.advertisedServiceUUIDs = (frame["serviceUuids"] as? [String] ?? []).compactMap(CBUUID.wire)
            peripherals[deviceID] = peripheral
            let advertisement = advertisementData(for: frame, name: peripheral.name)
            delegate?.centralManager?(self, didDiscover: peripheral, advertisementData: advertisement, rssi: NSNumber(value: rssi))
        case "notification":
            if let id = frame["connectionId"] as? String { links[id]?.notify(frame) }
        case "disconnected":
            if let id = frame["connectionId"] as? String { end(id, error: BLE2WiFiError("Remote peripheral disconnected")) }
        default: break
        }
    }

    private func advertisementData(for frame: Frame, name: String?) -> Frame {
        var advertisement: Frame = [CBAdvertisementDataIsConnectable: true]
        if let name = name { advertisement[CBAdvertisementDataLocalNameKey] = name }
        advertisement[CBAdvertisementDataServiceUUIDsKey] = (frame["serviceUuids"] as? [String] ?? []).compactMap(CBUUID.wire)
        if let hex = frame["manufacturerData"] as? String, let data = Self.hexData(hex) {
            advertisement[CBAdvertisementDataManufacturerDataKey] = data
        }
        if let records = frame["serviceData"] as? [Frame] {
            var serviceData: [CBUUID: Data] = [:]
            for record in records {
                guard let uuid = (record["uuid"] as? String).flatMap(CBUUID.wire),
                      let hex = record["hex"] as? String, let data = Self.hexData(hex) else { continue }
                serviceData[uuid] = data
            }
            if !serviceData.isEmpty { advertisement[CBAdvertisementDataServiceDataKey] = serviceData }
        }
        if let txPower = frame["txPower"] as? Int {
            advertisement[CBAdvertisementDataTxPowerLevelKey] = NSNumber(value: txPower)
        }
        return advertisement
    }

    private static func hexData(_ text: String) -> Data? {
        let hex = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard hex.count % 2 == 0 else { return nil }
        var data = Data(capacity: hex.count / 2)
        var index = hex.startIndex
        while index < hex.endIndex {
            let end = hex.index(index, offsetBy: 2)
            guard let byte = UInt8(hex[index..<end], radix: 16) else { return nil }
            data.append(byte)
            index = end
        }
        return data
    }
}
