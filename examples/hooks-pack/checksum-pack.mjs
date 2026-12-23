// Trusted Pack example: computes a checksum in a hook, which the JSON DSL cannot express.
// Run: node simulator/serve-profile.mjs --pack examples/hooks-pack/checksum-pack.mjs
// Or in Electron: Device Library → Import Pack → select this file (single-file source, no relative imports).
export default {
  id: 'custom.checksum-demo',
  name: '校验和示例（hooks Pack）',
  description: 'onWrite 计算 sum(bytes) 并通知；onRead 返回最近一次写入的 [first, sum]。',
  category: 'sensor',
  profile: {
    schemaVersion: 3,
    id: 'custom.checksum-demo',
    name: '校验和示例（hooks Pack）',
    description: '演示 hooks 的 CRC/校验和类逻辑：FFE2 写入任意字节，FFE1 通知 [首字节, 累加和]。',
    category: 'sensor',
    peripheral: { deviceId: '9a7b6c5d-4e3f-4a2b-8c1d-0e1f2a3b4c5d', address: '02:00:00:00:00:A2', name: 'Checksum-Pack', rssi: -55 },
    gatt: { services: [{ uuid: 'FFE0', characteristics: [
      { uuid: 'FFE1', properties: ['read', 'notify'], value: '00 00' },
      { uuid: 'FFE2', properties: ['write', 'writeWithoutResponse'], value: '00' },
    ] }] },
    state: { last: 0, sum: 0 },
  },
  hooks: {
    onWrite({ characteristic, bytes }) {
      if (characteristic !== 'FFE0/FFE2') return undefined;
      const sum = bytes.reduce((total, byte) => (total + byte) & 0xff, 0);
      return {
        set: { last: bytes[0] ?? 0, sum },
        notify: [{ characteristic: 'FFE0/FFE1', value: Buffer.from([bytes[0] ?? 0, sum]) }],
      };
    },
    onRead({ characteristic, state }) {
      if (characteristic !== 'FFE0/FFE1') return undefined;
      return Buffer.from([state.last & 0xff, state.sum & 0xff]);
    },
  },
};
