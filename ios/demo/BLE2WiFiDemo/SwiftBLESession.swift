import Foundation
#if BLE2WIFI
import BLE2WiFi
#else
import CoreBluetooth
#endif

final class SwiftBLESession: NSObject, DemoBLESession, CBCentralManagerDelegate, CBPeripheralDelegate {
    weak var events: BLEConsoleEvents?
    private var statusKey = "status.ready"
    private var statusArguments: [String: String] = [:]
    private var statusMessage: String?
    var status: String {
        if let statusMessage = statusMessage { return statusMessage }
        return DemoLocalization.text(forKey: statusKey, arguments: statusArguments)
    }
    private(set) var devices: [String] = []
    private(set) var scanning = false
    private(set) var linked = false
    private(set) var connecting = false
    private(set) var sending = false
    private var central: CBCentralManager?
    private var peripheral: CBPeripheral?
    private var found: [CBPeripheral] = []
    private var characteristics: [CBCharacteristic] = []
    private var pendingServices: Set<CBUUID> = []
    private var scanTimeout: DispatchWorkItem?
    private var connectTimeout: DispatchWorkItem?
    private var writeTimeout: DispatchWorkItem?

    var channels: [DemoCharacteristic] {
        characteristics.map { characteristic in
            DemoCharacteristic(label: channelLabel(characteristic), properties: characteristic.properties.rawValue, notifying: characteristic.isNotifying)
        }
    }

    func scan(endpoint: String, token: String?) {
        guard !linked, !connecting, !scanning else { return }
        resetSession()
        #if BLE2WIFI
        do {
            let bearer = token?.trimmingCharacters(in: .whitespacesAndNewlines)
            try BLE2WiFiConfiguration.configure(endpoint: endpoint, bearerToken: bearer?.isEmpty == false ? bearer : nil,
                                                allowInsecure: true)
        } catch {
            update(message: error.localizedDescription); return
        }
        #endif
        scanning = true
        central = CBCentralManager(delegate: self, queue: .main)
        update(key: "status.startingScan")
        let timeout = DispatchWorkItem { [weak self] in self?.stopScan() }
        scanTimeout = timeout
        DispatchQueue.main.asyncAfter(deadline: .now() + 12, execute: timeout)
    }

    func stopScan() {
        guard scanning else { return }
        scanTimeout?.cancel()
        scanning = false
        central?.stopScan()
        if found.isEmpty {
            update(key: "status.scanStoppedNone")
        } else {
            update(key: "status.scanStoppedFound", arguments: ["count": "\(found.count)"])
        }
    }

    func connect(index: Int) {
        guard !linked, !connecting, found.indices.contains(index), let central = central, central.state == .poweredOn else { return }
        stopScan()
        let device = found[index]
        peripheral = device
        device.delegate = self
        connecting = true
        central.connect(device, options: nil)
        update(key: "status.connecting", arguments: ["name": device.name ?? device.identifier.uuidString])
        let timeout = DispatchWorkItem { [weak self] in
            guard let self = self, self.connecting else { return }
            self.resetSession()
            self.update(key: "status.connectTimeout")
        }
        connectTimeout = timeout
        DispatchQueue.main.asyncAfter(deadline: .now() + 12, execute: timeout)
    }

    func disconnect() {
        guard let peripheral = peripheral, linked || connecting else { return }
        central?.cancelPeripheralConnection(peripheral)
        connectTimeout?.cancel()
        linked = false
        connecting = true
        clearChannels()
        update(key: "status.disconnecting")
        let timeout = DispatchWorkItem { [weak self] in
            guard let self = self, self.connecting else { return }
            self.resetSession()
            self.update(key: "status.disconnectTimeout")
        }
        connectTimeout = timeout
        DispatchQueue.main.asyncAfter(deadline: .now() + 12, execute: timeout)
    }

    func discover() {
        guard linked, !sending else { return }
        characteristics.removeAll()
        pendingServices.removeAll()
        peripheral?.discoverServices(nil)
        log(DemoLocalization.text(forKey: "status.discoveringServices"))
        events?.consoleUpdated()
    }

    func subscribe(index: Int, enabled: Bool) {
        guard linked, characteristics.indices.contains(index) else { return }
        let characteristic = characteristics[index]
        guard !characteristic.properties.intersection([.notify, .indicate]).isEmpty else { return }
        peripheral?.setNotifyValue(enabled, for: characteristic)
    }

    func read(index: Int) {
        guard linked, characteristics.indices.contains(index), characteristics[index].properties.contains(.read) else { return }
        log("READ \(channelLabel(characteristics[index]))")
        peripheral?.readValue(for: characteristics[index])
    }

    func write(data: Data, index: Int, acknowledged: Bool, fragment: Bool) {
        guard linked, !sending, characteristics.indices.contains(index), let peripheral = peripheral else { return }
        let characteristic = characteristics[index]
        let type: CBCharacteristicWriteType = acknowledged ? .withResponse : .withoutResponse
        guard characteristic.properties.contains(acknowledged ? .write : .writeWithoutResponse) else { return }
        let limit = peripheral.maximumWriteValueLength(for: type)
        guard fragment ? (!acknowledged && limit >= 20) : (data.count <= limit) else {
            let key = fragment ? "error.fragmentRequiresNoResponse" : "error.writeExceedsLimit"
            log(DemoLocalization.text(forKey: key, arguments: ["limit": "\(limit)"]))
            return
        }
        sending = true
        log("TX \(channelLabel(characteristic)) · \(data.count) B\ntcblesend: \(DemoBLEHex(data))")
        events?.consoleUpdated()
        if acknowledged {
            transmit(data, peripheral, characteristic, type)
            let timeout = DispatchWorkItem { [weak self] in
                guard let self = self, self.sending else { return }
                self.finishWrite(DemoLocalization.text(forKey: "error.writeAckTimeout"))
            }
            writeTimeout = timeout
            DispatchQueue.main.asyncAfter(deadline: .now() + 10, execute: timeout)
        } else {
            writeNext(data, offset: 0, step: fragment ? 20 : data.count, peripheral: peripheral, characteristic: characteristic,
                      deadline: Date().addingTimeInterval(20))
        }
    }

    private func writeNext(_ data: Data, offset: Int, step: Int, peripheral: CBPeripheral, characteristic: CBCharacteristic, deadline: Date) {
        guard linked, sending, self.peripheral === peripheral else { return }
        guard Date() < deadline else { finishWrite(DemoLocalization.text(forKey: "error.sendTimeout")); return }
        var next = offset
        if peripheral.canSendWriteWithoutResponse {
            next = min(offset + step, data.count)
            transmit(data.subdata(in: offset..<next), peripheral, characteristic, .withoutResponse)
        }
        if next == data.count { finishWrite(DemoLocalization.text(forKey: "log.sendCompleteWithoutResponse")); return }
        let nextOffset = next
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.01) { [weak self, weak peripheral, weak characteristic] in
            guard let peripheral = peripheral, let characteristic = characteristic else { return }
            self?.writeNext(data, offset: nextOffset, step: step, peripheral: peripheral, characteristic: characteristic, deadline: deadline)
        }
    }

    private func transmit(_ data: Data, _ peripheral: CBPeripheral, _ characteristic: CBCharacteristic, _ type: CBCharacteristicWriteType) {
        peripheral.writeValue(data, for: characteristic, type: type)
    }

    func reset() {
        resetSession()
        update(key: "status.sessionReset")
    }

    private func resetSession() {
        scanTimeout?.cancel()
        connectTimeout?.cancel()
        central?.delegate = nil
        central?.stopScan()
        if let peripheral = peripheral { central?.cancelPeripheralConnection(peripheral) }
        central = nil
        peripheral = nil
        scanning = false
        linked = false
        connecting = false
        clearChannels()
        found.removeAll()
        devices.removeAll()
    }

    private func clearChannels() {
        writeTimeout?.cancel()
        sending = false
        pendingServices.removeAll()
        characteristics.removeAll()
    }

    private func finishWrite(_ message: String) {
        writeTimeout?.cancel()
        sending = false
        log(message)
        events?.consoleUpdated()
    }

    private func channelLabel(_ characteristic: CBCharacteristic) -> String {
        "\(characteristic.service?.uuid.uuidString ?? "?") / \(characteristic.uuid.uuidString)"
    }

    private func log(_ message: String) { events?.consoleLog(message) }

    private func update(key: String, arguments: [String: String] = [:]) {
        let message = DemoLocalization.text(forKey: key, arguments: arguments)
        statusKey = key
        statusArguments = arguments
        statusMessage = nil
        log(message)
        events?.consoleUpdated()
    }

    private func update(message: String) {
        statusMessage = message
        log(message)
        events?.consoleUpdated()
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        guard central === self.central else { return }
        switch central.state {
        case .poweredOn:
            if scanning {
                central.scanForPeripherals(withServices: nil, options: nil)
                update(key: "status.scanning")
            }
        case .unknown, .resetting: break
        default:
            let state = central.state.rawValue
            resetSession()
            update(key: "status.notReady", arguments: ["state": "\(state)"])
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String: Any], rssi RSSI: NSNumber) {
        guard scanning, central === self.central, !found.contains(where: { $0.identifier == peripheral.identifier }) else { return }
        found.append(peripheral)
        var label = DemoLocalization.text(forKey: "device.cell", arguments: [
            "name": peripheral.name ?? DemoLocalization.text(forKey: "device.unnamed"),
            "rssi": "\(RSSI)"
        ])
        #if BLE2WIFI
        if let address = peripheral.bridgeAddress { label += "\n\(address)" }
        #endif
        devices.append(label)
        log(DemoLocalization.text(forKey: "log.foundDevice", arguments: ["label": label, "id": peripheral.identifier.uuidString]))
        events?.consoleUpdated()
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        guard central === self.central, peripheral === self.peripheral, peripheral.state == .connected else { return }
        connectTimeout?.cancel()
        connecting = false
        linked = true
        update(key: "status.connected", arguments: ["name": peripheral.name ?? peripheral.identifier.uuidString])
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        centralManager(central, didDisconnectPeripheral: peripheral, error: error ?? DemoError(DemoLocalization.text(forKey: "error.connectionFailed")))
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        guard central === self.central, peripheral === self.peripheral else { return }
        connectTimeout?.cancel()
        self.peripheral = nil
        linked = false
        connecting = false
        clearChannels()
        if let error = error {
            update(message: error.localizedDescription)
        } else {
            update(key: "status.disconnected")
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        guard linked, peripheral === self.peripheral else { return }
        let services = peripheral.services ?? []
        guard error == nil, !services.isEmpty else { log(error?.localizedDescription ?? DemoLocalization.text(forKey: "error.noServices")); return }
        pendingServices = Set(services.map(\.uuid))
        for service in services { peripheral.discoverCharacteristics(nil, for: service) }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        guard linked, peripheral === self.peripheral else { return }
        if let error = error { log(error.localizedDescription) }
        pendingServices.remove(service.uuid)
        if pendingServices.isEmpty {
            characteristics = (peripheral.services ?? []).flatMap { $0.characteristics ?? [] }
            log(DemoLocalization.text(forKey: "status.discoveredCharacteristics", arguments: ["count": "\(characteristics.count)"]))
            events?.consoleUpdated()
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        guard linked, peripheral === self.peripheral else { return }
        let stateKey = characteristic.isNotifying ? "log.subscribed" : "log.unsubscribed"
        log(error?.localizedDescription ?? DemoLocalization.text(forKey: stateKey, arguments: ["characteristic": channelLabel(characteristic)]))
        events?.consoleUpdated()
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        guard linked, peripheral === self.peripheral else { return }
        if let error = error { log(error.localizedDescription); return }
        guard let value = characteristic.value else { return }
        log("RX \(channelLabel(characteristic)) · \(value.count) B\ntcble rcomm: \(DemoBLEHex(value))")
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        guard linked, peripheral === self.peripheral, sending else { return }
        finishWrite(error?.localizedDescription ?? DemoLocalization.text(forKey: "log.writeAcknowledged", arguments: ["characteristic": channelLabel(characteristic)]))
    }
}
