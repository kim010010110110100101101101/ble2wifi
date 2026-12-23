import Foundation

#if BLE2WIFI
import BLE2WiFi
#else
import CoreBluetooth
#endif

func boot() throws {
    try BLE2WiFiConfiguration.configure(endpoint: "ws://127.0.0.1:8765/ble", allowInsecure: true)
}
