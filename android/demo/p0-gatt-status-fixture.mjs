// Debug-only scripted WS fixture for GattStatusSmokeActivity (Round 3 P0).
// Serves the generic SDK advertisement/discovery payload and answers read (first attempt),
// write, descriptor read/write, subscribe, MTU and pair requests with
// {"ok":false,"error":...,"gattStatus":...} so the Android SDK's WS gattStatus ->
// BluetoothGattCallback status mapping can be verified end to end.
//
//   node android/demo/p0-gatt-status-fixture.mjs        (PORT default 8766)
//
import { WebSocketServer } from '../../simulator/node_modules/ws/wrapper.mjs';
import { compileDevice, createDeviceRuntime } from '../../simulator/device.mjs';
import { genericSdkProfile } from '../../simulator/fixtures/generic-sdk-profile.mjs';

const port = Number(process.env.PORT ?? 8766);
const compiled = compileDevice(genericSdkProfile);
// Discover payload is produced by the real runtime so it stays aligned with the fixture.
const probe = createDeviceRuntime(compiled);
const probeToken = probe.connect({ deviceId: compiled.peripheral.deviceId,
  address: compiled.peripheral.address, connectionId: 'discover-probe' });
const services = probe.discover(probeToken);
probe.disconnect(probeToken);

// Distinct, non-zero ATT statuses per operation.
const STATUS = { read: 0x02, write: 0x03, descriptorRead: 0x0a, descriptorWrite: 0x08,
  subscribe: 0x05, mtu: 0x06, pair: 0x05 };

const wss = new WebSocketServer({ host: '127.0.0.1', port, path: '/ble' });
wss.on('connection', (socket) => {
  let firstRead = true;
  const send = (frame) => socket.send(JSON.stringify(frame));
  socket.on('message', (data, binary) => {
    if (binary) return;
    let request;
    try { request = JSON.parse(data.toString()); } catch { return; }
    if (request?.v !== 1 || request.kind !== 'request' || typeof request.id !== 'string') return;
    const { id, op } = request;
    const ok = (fields = {}) => send({ v: 1, kind: 'result', id, ok: true, ...fields });
    const fail = (error, gattStatus) => send({ v: 1, kind: 'result', id, ok: false, error, gattStatus });
    switch (op) {
      case 'scan.start':
        ok();
        send({ v: 1, kind: 'event', event: 'scan.result', scanId: request.scanId, ...compiled.peripheral });
        return;
      case 'scan.stop':
      case 'disconnect':
      case 'indication.ack':
        return ok();
      case 'connect':
        return ok({ maxWriteLength: compiled.writeLimit, mtu: compiled.options?.mtu ?? 517 });
      case 'discover':
        return ok({ services });
      case 'pair':
        return fail('Pair rejected', STATUS.pair);
      case 'read':
        if (firstRead) { firstRead = false; return fail('Read not permitted', STATUS.read); }
        return ok({ value: Buffer.from([0x07]).toString('base64') });
      case 'write':
        return fail('Write not permitted', STATUS.write);
      case 'descriptor.read':
        return fail('Descriptor read not permitted', STATUS.descriptorRead);
      case 'descriptor.write':
        return fail('Descriptor write not permitted', STATUS.descriptorWrite);
      case 'subscribe':
        return fail('Subscribe not permitted', STATUS.subscribe);
      case 'mtu.request':
        return fail('MTU request not supported', STATUS.mtu);
      default:
        return fail('Unsupported operation: ' + op);
    }
  });
});
wss.on('listening', () => console.log('P0 GATT status fixture listening on ws://127.0.0.1:' + port + '/ble'));
