// Start the shared generic SDK fixture for manual/native SDK verification:
//   node fixtures/serve-generic-sdk.mjs
// Optional: PORT (default 8765), HOST (default 127.0.0.1).
import { once } from 'node:events';
import { startSimulator } from '../server.mjs';
import { compileDevice } from '../device.mjs';
import { genericSdkProfile } from './generic-sdk-profile.mjs';

const server = startSimulator({
  host: process.env.HOST ?? '127.0.0.1',
  port: Number(process.env.PORT ?? 8765),
  device: compileDevice(genericSdkProfile),
  onActivity: (event) => {
    if (event.action === 'behavior.error') console.error('behavior.error:', event.frame?.reason);
  },
});
await once(server, 'listening');
console.log('Generic SDK fixture listening on ws://' + (process.env.HOST ?? '127.0.0.1') + ':' + server.address().port + '/ble');
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
