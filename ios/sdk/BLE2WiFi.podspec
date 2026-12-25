Pod::Spec.new do |spec|
  spec.name = 'BLE2WiFi'
  spec.version = '0.1.1'
  spec.summary = 'Core Bluetooth-compatible WebSocket mock client for iOS'
  spec.description = <<~DESC
    BLE2WiFi provides a Core Bluetooth-compatible client that routes scanning,
    GATT discovery, read/write, notify/indicate, descriptors and pairing through
    a WebSocket BLE peripheral simulator running on the desktop. It is meant for
    local development and integration testing and does not emulate radio hardware,
    the system pairing UI or background BLE.
  DESC
  spec.homepage = 'https://github.com/kim010010110110100101101101/ble2wifi'
  # The full license text lives at the repository root (../../LICENSE). :file is omitted because
  # that relative path differs between local `:path` installs and git-tag installs; type-only is
  # accepted by CocoaPods lint/trunk and the root LICENSE is still included in the repository.
  spec.license = { :type => 'Apache-2.0' }
  spec.author = { 'BLE2WiFi contributors' => 'https://github.com/kim010010110110100101101101/ble2wifi/issues' }
  # Release tags are v<version> (for example v0.1.1). If the repository moves,
  # update homepage/source here and the repository URLs in the npm/Gradle metadata.
  spec.source = { :git => 'https://github.com/kim010010110110100101101101/ble2wifi.git', :tag => "v#{spec.version}" }
  # This podspec lives in the ios/sdk subdirectory of a monorepo. With
  # `pod 'BLE2WiFi', :path => '../sdk'` the pod root is this directory; when the
  # pod is installed from the git tag the root is the repository root. The brace
  # patterns below resolve to the same files in both layouts.
  spec.ios.deployment_target = '13.0'
  spec.swift_version = '5.0'
  spec.frameworks = 'CoreBluetooth', 'Network'
  spec.default_subspecs = 'Core'

  spec.subspec 'Core' do |core|
    core.source_files = '{Sources,ios/sdk/Sources}/BLE2WiFi/*.swift'
  end

  spec.subspec 'Thinkcar' do |thinkcar|
    thinkcar.dependency 'BLE2WiFi/Core'
    thinkcar.source_files = '{Sources,ios/sdk/Sources}/Thinkcar/*.{m,h}'
    # Hosts call BLE2WiFiInstallThinkcarMock to configure the mock at runtime
    # (for example with a token fetched after launch), so this header is public.
    thinkcar.public_header_files = '{Sources,ios/sdk/Sources}/Thinkcar/ThinkcarRuntime.h'
  end
end
