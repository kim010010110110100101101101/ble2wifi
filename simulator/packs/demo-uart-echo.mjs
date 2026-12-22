// Built-in general device template: raw UART-style echo service.
export default {
  id: 'demo.uart-echo',
  name: 'UART Echo（原始字节）',
  description: 'FFF0 / FFF1 原始字节回显：写入任意字节后以通知返回相同字节，适用于透传模块联调。',
  category: 'uart',
  profile: {
    schemaVersion: 3,
    id: 'demo.uart-echo',
    name: 'UART Echo（原始字节）',
    description: 'FFF0 / FFF1 原始字节回显：写入任意字节后以通知返回相同字节，适用于透传模块联调。',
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
        { name: '原始字节回显', characteristic: 'FFF0/FFF1', match: { type: 'any' },
          notify: [{ characteristic: 'FFF0/FFF1', value: { payload: true } }] },
      ],
    },
  },
};
