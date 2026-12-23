#pragma once

@import CoreBluetooth;

#if BLE2WIFI
#import <BLE2WiFi/BLE2WiFi-Swift.h>

#define CBCentralManager BLE2WiFiCentralManager
#define CBCentralManagerDelegate BLE2WiFiCentralManagerDelegate
#define CBPeripheral BLE2WiFiPeripheral
#define CBPeripheralDelegate BLE2WiFiPeripheralDelegate
#define CBService BLE2WiFiService
#define CBCharacteristic BLE2WiFiCharacteristic
#define CBDescriptor BLE2WiFiDescriptor
#endif
