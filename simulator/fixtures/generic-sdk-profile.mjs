// Cross-SDK generic device fixture used by Swift/Android integration verification.
// It intentionally enables all optional GATT features within one device:
// multi-service discovery, pairing gate, custom descriptors, indicate + ack, adv extras,
// app-level long write/maxWriteLength and an MTU request ceiling.
export const genericSdkProfile = {
  schemaVersion: 3,
  id: 'fixture.generic-sdk',
  name: 'BLE2WiFi Generic SDK',
  description: 'Cross-platform SDK generic GATT / optional-capability acceptance device',
  category: 'fixture',
  peripheral: {
    deviceId: 'b1d0c0de-0000-4000-8000-000000000001',
    address: '02:00:00:00:00:B1',
    name: 'BLE2WiFi Generic SDK',
    rssi: -47,
    chunkSize: 20,
    notificationIntervalMs: 0,
    manufacturerData: '3412A1B2',
    serviceData: [
      { uuid: '180F', hex: '56' },
      { uuid: 'FFF0', hex: '01' },
    ],
    txPower: -4,
    appearance: 0x0340,
  },
  options: {
    pairing: 'required',
    indicationAck: true,
    maxWriteLength: 1024,
    mtu: 517,
  },
  gatt: {
    services: [
      {
        uuid: 'FFF0',
        characteristics: [
          {
            uuid: 'FFF1',
            properties: ['read', 'write', 'writeWithoutResponse', 'notify'],
            value: { bytes: [{ u8: 'state.level' }] },
            read: { bytes: [{ u8: 'state.level' }] },
            descriptors: [
              { uuid: '2901', value: { text: 'Level' }, readable: true, writable: true },
              { uuid: '2903', value: { bytes: [0x02, 0x00] }, readable: true, writable: true },
            ],
          },
          { uuid: 'FFF2', properties: ['write', 'writeWithoutResponse'], value: '' },
          {
            uuid: 'FFF3',
            properties: ['read'],
            value: { bytes: [{ u8: 'state.lastByte' }] },
            read: { bytes: [{ u8: 'state.lastByte' }] },
          },
        ],
      },
      {
        uuid: '180D',
        characteristics: [
          {
            uuid: '2A37',
            properties: ['indicate'],
            value: { bytes: [0x00, 0x48] },
            descriptors: [{ uuid: '2901', value: { text: 'Heart Rate' }, readable: true, writable: false }],
          },
        ],
      },
      {
        uuid: '180F',
        characteristics: [
          {
            uuid: '2A19',
            properties: ['read', 'notify'],
            value: { bytes: [{ u8: 'state.battery' }] },
            read: { bytes: [{ u8: 'state.battery' }] },
            // P0 GATT status fixture: first read per link fails with ATT 0x02,
            // later reads succeed. Exercised by Swift GenericSdkP0Tests.
            faults: { read: { status: 0x02, times: 1, message: 'Battery read not permitted' } },
          },
        ],
      },
    ],
  },
  state: { level: 7, battery: 86, heartRate: 72, lastByte: 0 },
  behavior: {
    streams: [
      {
        id: 'heart-rate',
        characteristic: '180D/2A37',
        everyMs: 120,
        delayMs: 0,
        start: 'subscribe',
        value: { bytes: [0x00, { u8: 'state.heartRate' }] },
      },
    ],
    rules: [
      {
        name: 'long write marker',
        characteristic: 'FFF0/FFF2',
        match: { type: 'any' },
        set: { lastByte: { u8: 'payload', offset: 699 } },
        notify: [{ characteristic: 'FFF0/FFF1', value: { bytes: [{ u8: 'state.level' }] } }],
      },
    ],
  },
};

export const genericSdkExpectations = {
  name: 'BLE2WiFi Generic SDK',
  address: '02:00:00:00:00:B1',
  serviceUuids: ['FFF0', '180D', '180F'],
  level: 7,
  battery: 86,
  heartRate: 72,
  manufacturerData: '3412A1B2',
  txPower: -4,
  descriptor2901: 'Level',
  descriptor2903: [0x02, 0x00],
  longWriteLength: 700,
  longWriteLastByte: 0xCD,
  mtu: 517,
  maxWriteLength: 1024,
};
