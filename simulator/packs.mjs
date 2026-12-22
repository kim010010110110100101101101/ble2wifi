// Built-in general device packs. Data-only packs are exposed through the device library.
import { compileDevice } from './device.mjs';
import heartRate from './packs/demo-heart-rate-band.mjs';
import uartEcho from './packs/demo-uart-echo.mjs';

export const builtinPacks = [heartRate, uartEcho];

function packView(pack) {
  return {
    id: pack.id, name: pack.name, description: pack.description, category: pack.category, builtin: true,
    deviceId: pack.profile.peripheral?.deviceId, address: pack.profile.peripheral?.address,
    profile: structuredClone(pack.profile),
  };
}

export function listPacks() { return builtinPacks.map(packView); }

export function getPack(id) {
  if (typeof id !== 'string') return undefined;
  const pack = builtinPacks.find((entry) => entry.id === id);
  return pack ? packView(pack) : undefined;
}

export function listBuiltinProfiles() { return builtinPacks.map((pack) => structuredClone(pack.profile)); }

export function getBuiltinProfile(id) {
  const pack = builtinPacks.find((entry) => entry.id === id);
  if (!pack) throw new Error('未知内置设备：' + String(id));
  return structuredClone(pack.profile);
}

export function compilePack(idOrPack) {
  const pack = typeof idOrPack === 'string' ? builtinPacks.find((entry) => entry.id === idOrPack) : idOrPack;
  if (!pack) throw new Error('未知内置设备：' + String(idOrPack));
  return compileDevice(pack);
}
