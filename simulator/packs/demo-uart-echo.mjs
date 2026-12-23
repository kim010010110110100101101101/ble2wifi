// Built-in general device template: raw UART-style echo service.
export default {
  id: 'demo.uart-echo',
  name: 'UART Echo (Raw Bytes)',
  description: 'FFF0 / FFF1 raw byte echo: any written bytes are returned unchanged as a notification; useful for passthrough module integration.',
  category: 'uart',
  profile: {
    schemaVersion: 3,
    id: 'demo.uart-echo',
    name: 'UART Echo (Raw Bytes)',
    description: 'FFF0 / FFF1 raw byte echo: any written bytes are returned unchanged as a notification; useful for passthrough module integration.',
    category: 'uart',
    peripheral: {
      deviceId: '8a6c4e2f-3b1d-4f7a-9c5e-0d2b1a6f7e43',
      address: '02:00:00:00:00:43',
      name: 'UART-Echo',
      rssi: -44,
      chunkSize: 20,
      notificationIntervalMs: 0,
    },
    options: { mtu: null, maxWriteLength: null, indicationAck: false, pairing: 'none' },
    gatt: {
      services: [
        { uuid: 'FFF0', characteristics: [
          { uuid: 'FFF1', properties: ['read', 'writeWithoutResponse', 'write', 'notify'], value: '' },
        ] },
      ],
    },
    state: {},
    behavior: {
      streams: [],
      rules: [
        { name: 'Raw byte echo', characteristic: 'FFF0/FFF1', match: { type: 'any' },
          notify: [{ characteristic: 'FFF0/FFF1', value: { payload: true } }] },
      ],
    },
  },
};
