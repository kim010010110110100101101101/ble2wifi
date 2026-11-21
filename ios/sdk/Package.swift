// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "BLE2WiFi",
    platforms: [.iOS(.v13), .macOS(.v10_15)],
    products: [.library(name: "BLE2WiFi", targets: ["BLE2WiFi"])],
    targets: [
        .target(name: "BLE2WiFi", path: "Sources/BLE2WiFi"),
        .testTarget(name: "BLE2WiFiTests", dependencies: ["BLE2WiFi"], path: "Tests")
    ]
)
