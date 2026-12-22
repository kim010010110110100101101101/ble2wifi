// GATT/ATT error model shared by the generic device runtime and its tests.
// No Legacy VCI/Thinkcar/ECU references live here.

// Bluetooth Core Spec ATT error codes (also used by Android BluetoothGatt / iOS CBATTError).
export const ATT_SUCCESS = 0x00;
export const ATT_INVALID_HANDLE = 0x01;
export const ATT_READ_NOT_PERMITTED = 0x02;
export const ATT_WRITE_NOT_PERMITTED = 0x03;
export const ATT_INVALID_PDU = 0x04;
export const ATT_INSUFFICIENT_AUTHENTICATION = 0x05;
export const ATT_REQUEST_NOT_SUPPORTED = 0x06;
export const ATT_INVALID_OFFSET = 0x07;
export const ATT_INSUFFICIENT_AUTHORIZATION = 0x08;
export const ATT_PREPARE_QUEUE_FULL = 0x09;
export const ATT_ATTRIBUTE_NOT_FOUND = 0x0a;
export const ATT_ATTRIBUTE_NOT_LONG = 0x0b;
export const ATT_INSUFFICIENT_ENCRYPTION_KEY_SIZE = 0x0c;
export const ATT_INVALID_ATTRIBUTE_VALUE_LENGTH = 0x0d;
export const ATT_UNLIKELY_ERROR = 0x0e;
export const ATT_INSUFFICIENT_ENCRYPTION = 0x0f;
export const ATT_UNSUPPORTED_GROUP_TYPE = 0x10;
export const ATT_INSUFFICIENT_RESOURCES = 0x11;
export const ATT_DATABASE_OUT_OF_SYNC = 0x12;
export const ATT_VALUE_NOT_ALLOWED = 0x13;

// Android BluetoothGatt-compatible aliases for host apps that speak that vocabulary.
export const GATT_SUCCESS = ATT_SUCCESS;
export const GATT_INVALID_HANDLE = ATT_INVALID_HANDLE;
export const GATT_READ_NOT_PERMITTED = ATT_READ_NOT_PERMITTED;
export const GATT_WRITE_NOT_PERMITTED = ATT_WRITE_NOT_PERMITTED;
export const GATT_INVALID_PDU = ATT_INVALID_PDU;
export const GATT_INSUFFICIENT_AUTHENTICATION = ATT_INSUFFICIENT_AUTHENTICATION;
export const GATT_REQUEST_NOT_SUPPORTED = ATT_REQUEST_NOT_SUPPORTED;
export const GATT_INVALID_OFFSET = ATT_INVALID_OFFSET;
export const GATT_INSUFFICIENT_AUTHORIZATION = ATT_INSUFFICIENT_AUTHORIZATION;
export const GATT_PREPARE_QUEUE_FULL = ATT_PREPARE_QUEUE_FULL;
export const GATT_ATTRIBUTE_NOT_FOUND = ATT_ATTRIBUTE_NOT_FOUND;
export const GATT_ATTRIBUTE_NOT_LONG = ATT_ATTRIBUTE_NOT_LONG;
export const GATT_INSUFFICIENT_ENCRYPTION_KEY_SIZE = ATT_INSUFFICIENT_ENCRYPTION_KEY_SIZE;
export const GATT_INVALID_ATTRIBUTE_VALUE_LENGTH = ATT_INVALID_ATTRIBUTE_VALUE_LENGTH;
export const GATT_INVALID_ATTRIBUTE_LENGTH = ATT_INVALID_ATTRIBUTE_VALUE_LENGTH;
export const GATT_UNLIKELY_ERROR = ATT_UNLIKELY_ERROR;
export const GATT_INSUFFICIENT_ENCRYPTION = ATT_INSUFFICIENT_ENCRYPTION;
export const GATT_UNSUPPORTED_GROUP_TYPE = ATT_UNSUPPORTED_GROUP_TYPE;
export const GATT_INSUFFICIENT_RESOURCES = ATT_INSUFFICIENT_RESOURCES;
export const GATT_DATABASE_OUT_OF_SYNC = ATT_DATABASE_OUT_OF_SYNC;
export const GATT_VALUE_NOT_ALLOWED = ATT_VALUE_NOT_ALLOWED;

// Short-hand namespace: ATT.READ_NOT_PERMITTED === 0x02.
export const ATT = Object.freeze({
  SUCCESS: ATT_SUCCESS, INVALID_HANDLE: ATT_INVALID_HANDLE, READ_NOT_PERMITTED: ATT_READ_NOT_PERMITTED,
  WRITE_NOT_PERMITTED: ATT_WRITE_NOT_PERMITTED, INVALID_PDU: ATT_INVALID_PDU,
  INSUFFICIENT_AUTHENTICATION: ATT_INSUFFICIENT_AUTHENTICATION, REQUEST_NOT_SUPPORTED: ATT_REQUEST_NOT_SUPPORTED,
  INVALID_OFFSET: ATT_INVALID_OFFSET, INSUFFICIENT_AUTHORIZATION: ATT_INSUFFICIENT_AUTHORIZATION,
  PREPARE_QUEUE_FULL: ATT_PREPARE_QUEUE_FULL, ATTRIBUTE_NOT_FOUND: ATT_ATTRIBUTE_NOT_FOUND,
  ATTRIBUTE_NOT_LONG: ATT_ATTRIBUTE_NOT_LONG, INSUFFICIENT_ENCRYPTION_KEY_SIZE: ATT_INSUFFICIENT_ENCRYPTION_KEY_SIZE,
  INVALID_ATTRIBUTE_VALUE_LENGTH: ATT_INVALID_ATTRIBUTE_VALUE_LENGTH, UNLIKELY_ERROR: ATT_UNLIKELY_ERROR,
  INSUFFICIENT_ENCRYPTION: ATT_INSUFFICIENT_ENCRYPTION, UNSUPPORTED_GROUP_TYPE: ATT_UNSUPPORTED_GROUP_TYPE,
  INSUFFICIENT_RESOURCES: ATT_INSUFFICIENT_RESOURCES, DATABASE_OUT_OF_SYNC: ATT_DATABASE_OUT_OF_SYNC,
  VALUE_NOT_ALLOWED: ATT_VALUE_NOT_ALLOWED,
});

// GattError statuses are ATT error codes: integers from 1 (0x01) through 255 (0xFF).
export function isGattStatus(value) {
  return Number.isInteger(value) && value >= 1 && value <= 255;
}

export function formatGattStatus(status) {
  return '0x' + status.toString(16).toUpperCase().padStart(2, '0');
}

export function gattErrorMessage(status) {
  return 'GATT error ' + formatGattStatus(status);
}

export class GattError extends Error {
  constructor(status, message) {
    if (!isGattStatus(status)) throw new RangeError('GattError status 必须为 1–255 的整数');
    super(message === undefined || message === null || message === '' ? gattErrorMessage(status) : String(message));
    this.name = 'GattError';
    this.gattStatus = status;
  }
}

export function isGattError(error) {
  return error instanceof GattError
    || (error instanceof Error && error.name === 'GattError' && isGattStatus(error.gattStatus));
}

export default GattError;
