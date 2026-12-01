Pod::Spec.new do |spec|
  spec.name = 'BLE2WiFi'
  spec.version = '0.1.0'
  spec.summary = 'Opt-in Core Bluetooth-compatible WebSocket simulator client.'
  spec.homepage = 'https://example.invalid/ble2wifi'
  spec.author = 'BLE2WiFi contributors'
  spec.source = { :git => spec.homepage + '.git', :tag => spec.version.to_s }
  spec.ios.deployment_target = '13.0'
  spec.swift_version = '5.0'
  spec.frameworks = 'CoreBluetooth', 'Network'
  spec.default_subspecs = 'Core'

  spec.subspec 'Core' do |core|
    core.source_files = 'Sources/BLE2WiFi/*.swift'
  end

  spec.subspec 'Thinkcar' do |thinkcar|
    thinkcar.dependency 'BLE2WiFi/Core'
    thinkcar.source_files = 'Sources/Thinkcar/*.{m,h}'
    thinkcar.private_header_files = 'Sources/Thinkcar/*.h'
  end
end
