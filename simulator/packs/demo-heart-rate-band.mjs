// Built-in general device template: standard GATT heart-rate band (declarative only).
export default {
  id: 'demo.heart-rate-band',
  name: 'Heart Rate Band (Standard GATT)',
  description: '180D Heart Rate / 180F Battery / 180A Device Information; periodic notifications after subscribing; write to the control point to change the heart rate.',
  category: 'wearable',
  profile: {
    schemaVersion: 3,
    id: 'demo.heart-rate-band',
    name: 'Heart Rate Band (Standard GATT)',
    description: '180D Heart Rate / 180F Battery / 180A Device Information; periodic notifications after subscribing; write to the control point to change the heart rate.',
    category: 'wearable',
    peripheral: {
      deviceId: '2f7a4c2e-8f13-4b3e-9a57-0b6e5c7d8e01',
      address: '02:00:00:00:00:42',
      name: 'HR-Band',
      rssi: -46,
      chunkSize: 20,
      notificationIntervalMs: 0,
    },
    options: { mtu: null, maxWriteLength: null, indicationAck: false, pairing: 'none' },
    gatt: {
      services: [
        { uuid: '180D', characteristics: [
          { uuid: '2A37', properties: ['notify'], value: '00 48' },
          { uuid: '2A39', properties: ['write'], value: '00 48' },
        ] },
        { uuid: '180F', characteristics: [
          { uuid: '2A19', properties: ['read', 'notify'], value: '56', read: { bytes: [{ u8: 'state.battery' }] } },
        ] },
        { uuid: '180A', characteristics: [
          { uuid: '2A29', properties: ['read'], value: { text: 'BLE2WiFi' } },
          { uuid: '2A24', properties: ['read'], value: { text: 'HR-Band' } },
        ] },
      ],
    },
    state: { heartRate: 72, battery: 86 },
    behavior: {
      initialState: 'start',
      streams: [
        { id: 'heart-rate', characteristic: '180D/2A37', everyMs: 1000, delayMs: 0, start: 'subscribe',
          value: { bytes: [0, { u8: 'state.heartRate' }] } },
      ],
      rules: [
        { name: 'Set heart rate', characteristic: '180D/2A39', match: { type: 'hex', value: '01 ?? **' },
          set: { heartRate: { u8: 'payload', offset: 1 } },
          notify: [{ characteristic: '180D/2A37', value: { bytes: [0, { u8: 'state.heartRate' }] } }] },
      ],
    },
  },
};
