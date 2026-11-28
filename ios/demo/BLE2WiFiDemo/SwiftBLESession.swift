import Foundation
#if BLE2WIFI
import BLE2WiFi
#else
import CoreBluetooth
#endif

final class SwiftBLESession: NSObject, DemoBLESession, CBCentralManagerDelegate, CBPeripheralDelegate {
    weak var events: BLEConsoleEvents?
    private(set) var status = "就绪"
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
        guard let url = URL(string: endpoint.trimmingCharacters(in: .whitespacesAndNewlines)) else {
            update("WebSocket 地址无效"); return
        }
        do {
            let bearer = token?.trimmingCharacters(in: .whitespacesAndNewlines)
            try BLE2WiFiConfiguration.configure(url: url, bearerToken: bearer?.isEmpty == false ? bearer : nil, allowInsecure: true)
        } catch {
            update(error.localizedDescription); return
        }
        #endif
        scanning = true
        central = CBCentralManager(delegate: self, queue: .main)
        update("正在启动搜索…")
        let timeout = DispatchWorkItem { [weak self] in self?.stopScan() }
        scanTimeout = timeout
        DispatchQueue.main.asyncAfter(deadline: .now() + 12, execute: timeout)
    }

    func stopScan() {
        guard scanning else { return }
        scanTimeout?.cancel()
        scanning = false
        central?.stopScan()
        update(found.isEmpty ? "搜索已停止，未发现设备" : "搜索已停止，发现 \(found.count) 台设备")
    }

    func connect(index: Int) {
        guard !linked, !connecting, found.indices.contains(index), let central = central, central.state == .poweredOn else { return }
        stopScan()
        let device = found[index]
        peripheral = device
        device.delegate = self
        connecting = true
        central.connect(device, options: nil)
        update("正在连接 \(device.name ?? device.identifier.uuidString)…")
        let timeout = DispatchWorkItem { [weak self] in
            guard let self = self, self.connecting else { return }
            self.resetSession()
            self.update("连接超时，请重新搜索")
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
        update("正在断开…")
        let timeout = DispatchWorkItem { [weak self] in
            guard let self = self, self.connecting else { return }
            self.resetSession()
            self.update("断开超时，会话已重置")
        }
        connectTimeout = timeout
        DispatchQueue.main.asyncAfter(deadline: .now() + 12, execute: timeout)
    }

    func discover() {
        guard linked, !sending else { return }
        characteristics.removeAll()
        pendingServices.removeAll()
        peripheral?.discoverServices(nil)
        log("正在发现服务")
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
            log(fragment ? "20 字节分片需要无响应写入" : "写入超出 \(limit) 字节上限")
            return
        }
        sending = true
        log("TX \(channelLabel(characteristic)) · \(data.count) B\ntcblesend: \(DemoBLEHex(data))")
        events?.consoleUpdated()
        if acknowledged {
            transmit(data, peripheral, characteristic, type)
            let timeout = DispatchWorkItem { [weak self] in
                guard let self = self, self.sending else { return }
                self.finishWrite("写入确认超时")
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
        guard Date() < deadline else { finishWrite("发送超时"); return }
        var next = offset
        if peripheral.canSendWriteWithoutResponse {
            next = min(offset + step, data.count)
            transmit(data.subdata(in: offset..<next), peripheral, characteristic, .withoutResponse)
        }
        if next == data.count { finishWrite("发送完成（无响应写入）"); return }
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
        update("会话已重置")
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

    private func update(_ message: String) {
        status = message
        log(message)
        events?.consoleUpdated()
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        guard central === self.central else { return }
        switch central.state {
        case .poweredOn:
            if scanning {
                central.scanForPeripherals(withServices: nil, options: nil)
                update("正在搜索蓝牙…")
            }
        case .unknown, .resetting: break
        default:
            let state = central.state.rawValue
            resetSession()
            update("蓝牙或 WebSocket 未就绪（\(state)）")
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String: Any], rssi RSSI: NSNumber) {
        guard scanning, central === self.central, !found.contains(where: { $0.identifier == peripheral.identifier }) else { return }
        found.append(peripheral)
        var label = "\(peripheral.name ?? "未命名设备") · \(RSSI) dBm"
        #if BLE2WIFI
        if let address = peripheral.bridgeAddress { label += "\n\(address)" }
        #endif
        devices.append(label)
        log("发现 \(label) · \(peripheral.identifier.uuidString)")
        events?.consoleUpdated()
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        guard central === self.central, peripheral === self.peripheral, peripheral.state == .connected else { return }
        connectTimeout?.cancel()
        connecting = false
        linked = true
        update("已连接 \(peripheral.name ?? peripheral.identifier.uuidString)")
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        centralManager(central, didDisconnectPeripheral: peripheral, error: error ?? DemoError("蓝牙连接失败"))
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        guard central === self.central, peripheral === self.peripheral else { return }
        connectTimeout?.cancel()
        self.peripheral = nil
        linked = false
        connecting = false
        clearChannels()
        update(error?.localizedDescription ?? "蓝牙已断开")
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        guard linked, peripheral === self.peripheral else { return }
        let services = peripheral.services ?? []
        guard error == nil, !services.isEmpty else { log(error?.localizedDescription ?? "未发现服务"); return }
        pendingServices = Set(services.map(\.uuid))
        for service in services { peripheral.discoverCharacteristics(nil, for: service) }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        guard linked, peripheral === self.peripheral else { return }
        if let error = error { log(error.localizedDescription) }
        pendingServices.remove(service.uuid)
        if pendingServices.isEmpty {
            characteristics = (peripheral.services ?? []).flatMap { $0.characteristics ?? [] }
            log("已发现 \(characteristics.count) 个特征")
            events?.consoleUpdated()
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        guard linked, peripheral === self.peripheral else { return }
        log(error?.localizedDescription ?? "\(characteristic.isNotifying ? "已订阅" : "已取消订阅") \(channelLabel(characteristic))")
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
        finishWrite(error?.localizedDescription ?? "写入已确认 \(channelLabel(characteristic))")
    }
}
