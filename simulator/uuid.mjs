// Shared UUID helpers for the generic device runtime. No Legacy dependencies.
const BASE_SUFFIX = '-0000-1000-8000-00805f9b34fb';

export function wireUuid(value) {
  if (typeof value !== 'string') throw new Error('服务或特征 UUID 无效');
  const uuid = value.trim().toLowerCase();
  if (/^[\da-f]{4}$/.test(uuid)) return `0000${uuid}${BASE_SUFFIX}`;
  if (/^[\da-f]{8}$/.test(uuid)) return `${uuid}${BASE_SUFFIX}`;
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(uuid)) throw new Error('服务或特征 UUID 无效');
  return uuid;
}

export function isUuid(value) {
  return typeof value === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value.trim());
}

export function shortUuid(value) {
  const uuid = typeof value === 'string' ? value.trim().toLowerCase() : '';
  const short = /^0000([\da-f]{4})-0000-1000-8000-00805f9b34fb$/.exec(uuid);
  if (short) return short[1].toUpperCase();
  return uuid;
}

export function charDisplay(serviceUuid, characteristicUuid) {
  return `${shortUuid(serviceUuid)}/${shortUuid(characteristicUuid)}`;
}
