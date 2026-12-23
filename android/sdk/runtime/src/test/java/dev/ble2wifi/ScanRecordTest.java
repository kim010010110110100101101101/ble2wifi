package dev.ble2wifi;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;

import android.os.Parcel;
import android.os.ParcelUuid;
import android.util.SparseArray;
import dev.ble2wifi.BridgeBle.ScanRecord;
import dev.ble2wifi.BridgeBle.ScanResult;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

/**
 * Local JVM tests for ScanRecord (AD encode/decode + android-35 compat getters) and ScanResult
 * (Parcelable/equals/hashCode). Runs on Robolectric android-all API 35 with no device or emulator.
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public final class ScanRecordTest {
    private static final UUID GENERIC_NAME_UUID = UUID.fromString("0000fff0-0000-1000-8000-00805f9b34fb");

    private static String hex(byte[] bytes) {
        StringBuilder out = new StringBuilder();
        for (byte value : bytes) out.append(String.format("%02X", value));
        return out.toString();
    }

    private static byte[] bytes(int... values) {
        byte[] out = new byte[values.length];
        for (int index = 0; index < values.length; index++) out[index] = (byte) values[index];
        return out;
    }

    /** One AD structure: length, type, payload. */
    private static byte[] ad(int type, byte[] payload) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.write(payload.length + 1);
        out.write(type);
        out.writeBytes(payload);
        return out.toByteArray();
    }

    private static byte[] concat(byte[]... parts) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        for (byte[] part : parts) out.writeBytes(part);
        return out.toByteArray();
    }

    private static byte[] uuidLe(UUID uuid, int width) {
        byte[] out = new byte[width];
        long msb = uuid.getMostSignificantBits();
        long lsb = uuid.getLeastSignificantBits();
        if (width == 16) {
            for (int index = 0; index < 8; index++) out[index] = (byte) (lsb >>> (8 * index));
            for (int index = 0; index < 8; index++) out[8 + index] = (byte) (msb >>> (8 * index));
        } else {
            long value = (msb >>> 32) & (width == 2 ? 0xffffL : 0xffffffffL);
            for (int index = 0; index < width; index++) out[index] = (byte) (value >>> (8 * index));
        }
        return out;
    }

    private static byte[] shortUuid(String fourHex) {
        return uuidLe(UUID.fromString("0000" + fourHex + "-0000-1000-8000-00805f9b34fb"), 2);
    }

    /** Mirrors the generic SDK fixture scan.result payload (structured fields, no raw bytes). */
    static JSONObject genericFrame() throws Exception {
        JSONObject frame = new JSONObject();
        frame.put("event", "scan.result");
        frame.put("scanId", "scan-1");
        frame.put("deviceId", "b1d0c0de-0000-4000-8000-000000000001");
        frame.put("address", "02:00:00:00:00:B1");
        frame.put("name", "BLE2WiFi Generic SDK");
        frame.put("rssi", -47);
        frame.put("manufacturerData", "3412A1B2");
        frame.put("serviceData", new JSONArray()
            .put(new JSONObject().put("uuid", "180F").put("hex", "56"))
            .put(new JSONObject().put("uuid", "FFF0").put("hex", "01")));
        frame.put("serviceUuids", new JSONArray().put("FFF0").put("180D").put("180F"));
        frame.put("txPower", -4);
        frame.put("appearance", 0x0340);
        return frame;
    }

    @Test public void parsesGenericFixtureFrameAndSynthesizesAdBytes() throws Exception {
        ScanRecord record = ScanRecord.parse(genericFrame());
        assertEquals("BLE2WiFi Generic SDK", record.getDeviceName());
        assertEquals(3, record.getServiceUuids().size());
        assertEquals(GENERIC_NAME_UUID, record.getServiceUuids().get(0).getUuid());
        assertEquals(UUID.fromString("0000180d-0000-1000-8000-00805f9b34fb"), record.getServiceUuids().get(1).getUuid());
        assertEquals(UUID.fromString("0000180f-0000-1000-8000-00805f9b34fb"), record.getServiceUuids().get(2).getUuid());

        SparseArray<byte[]> manufacturers = record.getManufacturerSpecificData();
        assertEquals(1, manufacturers.size());
        assertArrayEquals(bytes(0xA1, 0xB2), manufacturers.get(0x1234));
        assertArrayEquals(bytes(0x34, 0x12, 0xA1, 0xB2), record.getRawManufacturerData());
        assertArrayEquals(bytes(0xA1, 0xB2), record.getManufacturerSpecificData(0x1234));

        Map<ParcelUuid, byte[]> serviceData = record.getServiceData();
        assertEquals(2, serviceData.size());
        assertArrayEquals(bytes(0x56), record.getServiceData(new ParcelUuid(UUID.fromString("0000180f-0000-1000-8000-00805f9b34fb"))));
        assertArrayEquals(bytes(0x01), record.getServiceData(new ParcelUuid(GENERIC_NAME_UUID)));
        assertNull(record.getServiceData(new ParcelUuid(UUID.fromString("0000180d-0000-1000-8000-00805f9b34fb"))));
        assertEquals(-4, record.getTxPowerLevel());
        assertEquals(0x0340, record.getAppearance());
        assertEquals(0x06, record.getAdvertiseFlags());
        assertTrue(record.getServiceSolicitationUuids().isEmpty());

        // Canonical AD bytes built from the structured frame: flags, 16-bit UUID list, complete
        // local name, TX power, appearance, service data (x2), manufacturer data.
        String expectedHex = "020106" + "0703F0FF0D180F18" + "1509"
            + hex("BLE2WiFi Generic SDK".getBytes(StandardCharsets.UTF_8))
            + "020AFC" + "03194003" + "04160F1856" + "0416F0FF01" + "05FF3412A1B2";
        assertEquals(expectedHex, hex(record.getBytes()));

        Map<Integer, byte[]> map = record.getAdvertisingDataMap();
        assertEquals(7, map.size());
        assertArrayEquals(bytes(0x06), map.get(ScanRecord.DATA_TYPE_FLAGS));
        assertArrayEquals(bytes(0xF0, 0xFF, 0x0D, 0x18, 0x0F, 0x18), map.get(ScanRecord.DATA_TYPE_SERVICE_UUIDS_16_BIT_COMPLETE));
        assertArrayEquals("BLE2WiFi Generic SDK".getBytes(StandardCharsets.UTF_8), map.get(ScanRecord.DATA_TYPE_LOCAL_NAME_COMPLETE));
        assertArrayEquals(bytes(0xFC), map.get(ScanRecord.DATA_TYPE_TX_POWER_LEVEL));
        assertArrayEquals(bytes(0x40, 0x03), map.get(ScanRecord.DATA_TYPE_APPEARANCE));
        // Both service-data entries share AD type 0x16; the map is keyed by type (last wins), like android.jar.
        assertArrayEquals(bytes(0xF0, 0xFF, 0x01), map.get(ScanRecord.DATA_TYPE_SERVICE_DATA_16_BIT));
        assertArrayEquals(bytes(0x34, 0x12, 0xA1, 0xB2), map.get(ScanRecord.DATA_TYPE_MANUFACTURER_SPECIFIC_DATA));
        assertEquals(255, ScanRecord.DATA_TYPE_MANUFACTURER_SPECIFIC_DATA);

        // Parsing the synthesized bytes back yields the same getters (lossless round trip).
        ScanRecord reparsed = ScanRecord.fromRaw(record.getBytes());
        assertEquals(record.getDeviceName(), reparsed.getDeviceName());
        assertEquals(record.getServiceUuids(), reparsed.getServiceUuids());
        assertEquals(record.getTxPowerLevel(), reparsed.getTxPowerLevel());
        assertEquals(record.getAppearance(), reparsed.getAppearance());
        assertEquals(record.getAdvertiseFlags(), reparsed.getAdvertiseFlags());
        assertArrayEquals(record.getRawManufacturerData(), reparsed.getRawManufacturerData());
        assertArrayEquals(record.getServiceData(new ParcelUuid(GENERIC_NAME_UUID)), reparsed.getServiceData(new ParcelUuid(GENERIC_NAME_UUID)));
        assertArrayEquals(record.getBytes(), reparsed.getBytes());
        assertTrue(record.toString().contains("BLE2WiFi Generic SDK"));
        assertTrue(record.toString().contains("advertiseFlags=6"));
    }

    @Test public void parsesHandBuiltOnAirAdvertisingData() {
        UUID custom128 = UUID.fromString("6e400001-b5a3-f393-e0a9-e50e24dcca9e");
        UUID solicitation128 = UUID.fromString("6e400002-b5a3-f393-e0a9-e50e24dcca9e");
        UUID service32 = UUID.fromString("12345678-0000-1000-8000-00805f9b34fb");
        UUID solicitation32 = UUID.fromString("1234abcd-0000-1000-8000-00805f9b34fb");
        byte[] raw = concat(
            ad(0x01, bytes(0x1A)),
            ad(0x03, concat(shortUuid("180D"), shortUuid("180F"))),
            ad(0x05, uuidLe(service32, 4)),
            ad(0x07, uuidLe(custom128, 16)),
            ad(0x08, "HR".getBytes(StandardCharsets.UTF_8)),
            ad(0x09, "Heart Rate".getBytes(StandardCharsets.UTF_8)),
            ad(0x0A, bytes(0x00)),
            ad(0x19, bytes(0x40, 0x03)),
            ad(0x14, shortUuid("1812")),
            ad(0x1F, uuidLe(solicitation32, 4)),
            ad(0x15, uuidLe(solicitation128, 16)),
            ad(0x16, concat(shortUuid("180F"), bytes(0x56))),
            ad(0x20, concat(uuidLe(service32, 4), bytes(0xAA, 0xBB))),
            ad(0x21, concat(uuidLe(custom128, 16), bytes(0xCC))),
            ad(0xFF, bytes(0x34, 0x12, 0xA1, 0xB2)),
            ad(0x3A, bytes(0x01, 0x02)), // unknown AD type is preserved in the map
            bytes(0x00, 0x02, 0x01, 0x99)); // early terminator + trailing junk

        ScanRecord record = ScanRecord.fromRaw(raw);
        assertEquals("Heart Rate", record.getDeviceName());
        assertEquals(0x1A, record.getAdvertiseFlags());
        assertEquals(List.of(
            new ParcelUuid(UUID.fromString("0000180d-0000-1000-8000-00805f9b34fb")),
            new ParcelUuid(UUID.fromString("0000180f-0000-1000-8000-00805f9b34fb")),
            new ParcelUuid(service32),
            new ParcelUuid(custom128)), record.getServiceUuids());
        assertEquals(List.of(
            new ParcelUuid(UUID.fromString("00001812-0000-1000-8000-00805f9b34fb")),
            new ParcelUuid(solicitation32),
            new ParcelUuid(solicitation128)), record.getServiceSolicitationUuids());
        assertEquals(0x00, record.getTxPowerLevel());
        assertEquals(0x0340, record.getAppearance());
        assertArrayEquals(bytes(0xA1, 0xB2), record.getManufacturerSpecificData(0x1234));
        assertArrayEquals(bytes(0x34, 0x12, 0xA1, 0xB2), record.getRawManufacturerData());
        assertArrayEquals(bytes(0x56), record.getServiceData(new ParcelUuid(UUID.fromString("0000180f-0000-1000-8000-00805f9b34fb"))));
        assertArrayEquals(bytes(0xAA, 0xBB), record.getServiceData(new ParcelUuid(service32)));
        assertArrayEquals(bytes(0xCC), record.getServiceData(new ParcelUuid(custom128)));
        assertArrayEquals(bytes(0x01, 0x02), record.getAdvertisingDataMap().get(0x3A));
        assertArrayEquals(raw, record.getBytes()); // raw bytes are preserved verbatim
        assertFalse(record.getAdvertisingDataMap().containsKey(0xFF & 0x00));
    }

    @Test public void handlesMalformedMissingAndSolicitationFields() throws Exception {
        ScanRecord empty = ScanRecord.parse(new JSONObject());
        assertNull(empty.getDeviceName());
        assertTrue(empty.getServiceUuids().isEmpty());
        assertTrue(empty.getServiceSolicitationUuids().isEmpty());
        assertEquals(0, empty.getManufacturerSpecificData().size());
        assertNull(empty.getRawManufacturerData());
        assertTrue(empty.getServiceData().isEmpty());
        assertEquals(Integer.MIN_VALUE, empty.getTxPowerLevel());
        assertEquals(-1, empty.getAppearance());
        assertEquals(3, empty.getBytes().length); // only the synthesized default FLAGS AD (02 01 06)
        assertEquals(0x06, empty.getAdvertiseFlags());

        JSONObject frame = new JSONObject();
        frame.put("name", "Edge");
        frame.put("advertiseFlags", 0x1A);
        frame.put("manufacturerData", "34"); // shorter than a company id
        frame.put("serviceUuids", new JSONArray().put("not-a-uuid").put("FFF0"));
        frame.put("serviceSolicitationUuids", new JSONArray().put("1812").put("bad").put("12345678"));
        frame.put("serviceData", new JSONArray()
            .put(new JSONObject().put("uuid", "FFF0").put("hex", "0102"))
            .put(new JSONObject().put("uuid", "bad").put("hex", "ZZ")));
        frame.put("txPower", 4);
        ScanRecord record = ScanRecord.parse(frame);
        assertEquals(0x1A, record.getAdvertiseFlags());
        assertEquals(1, record.getServiceUuids().size());
        assertEquals(GENERIC_NAME_UUID, record.getServiceUuids().get(0).getUuid());
        assertEquals(0, record.getManufacturerSpecificData().size());
        assertArrayEquals(bytes(0x34), record.getRawManufacturerData());
        assertEquals(4, record.getTxPowerLevel());
        assertEquals(-1, record.getAppearance());
        assertEquals(2, record.getServiceSolicitationUuids().size());
        assertEquals(UUID.fromString("00001812-0000-1000-8000-00805f9b34fb"), record.getServiceSolicitationUuids().get(0).getUuid());
        assertEquals(UUID.fromString("12345678-0000-1000-8000-00805f9b34fb"), record.getServiceSolicitationUuids().get(1).getUuid());
        assertArrayEquals(bytes(0x01, 0x02), record.getServiceData(new ParcelUuid(GENERIC_NAME_UUID)));
        assertEquals(1, record.getServiceData().size());
        Map<Integer, byte[]> map = record.getAdvertisingDataMap();
        assertArrayEquals(concat(shortUuid("FFF0"), bytes(0x01, 0x02)), map.get(ScanRecord.DATA_TYPE_SERVICE_DATA_16_BIT));
        // "1812" -> 16-bit AD 0x14 (2-byte payload); "12345678" -> 32-bit AD 0x1F (4-byte payload).
        assertArrayEquals(shortUuid("1812"), map.get(ScanRecord.DATA_TYPE_SERVICE_SOLICITATION_UUIDS_16_BIT));
        assertArrayEquals(uuidLe(UUID.fromString("12345678-0000-1000-8000-00805f9b34fb"), 4), map.get(ScanRecord.DATA_TYPE_SERVICE_SOLICITATION_UUIDS_32_BIT));
        assertFalse(map.containsKey(ScanRecord.DATA_TYPE_SERVICE_SOLICITATION_UUIDS_128_BIT));
    }

    @Test public void advertiseFlagsCanBeOmittedAndHexIsNormalized() throws Exception {
        JSONObject frame = new JSONObject();
        frame.put("name", "NoFlags");
        frame.put("advertiseFlags", -1);
        frame.put("manufacturerData", " 34 12 a1 b2 ");
        ScanRecord record = ScanRecord.parse(frame);
        assertEquals(-1, record.getAdvertiseFlags());
        assertFalse(record.getAdvertisingDataMap().containsKey(ScanRecord.DATA_TYPE_FLAGS));
        assertArrayEquals(bytes(0x34, 0x12, 0xA1, 0xB2), record.getRawManufacturerData());
        assertArrayEquals(bytes(0xA1, 0xB2), record.getManufacturerSpecificData(0x1234));
    }

    @Test public void gettersReturnDefensiveCopies() throws Exception {
        ScanRecord record = ScanRecord.parse(genericFrame());
        byte[] first = record.getBytes();
        first[0] = 0x7f;
        assertEquals(0x02, record.getBytes()[0]);
        Map<Integer, byte[]> map = record.getAdvertisingDataMap();
        map.get(ScanRecord.DATA_TYPE_FLAGS)[0] = 0x7f;
        map.clear();
        assertEquals(7, record.getAdvertisingDataMap().size());
        assertEquals(0x06, record.getAdvertisingDataMap().get(ScanRecord.DATA_TYPE_FLAGS)[0]);
        record.getServiceUuids().clear();
        record.getServiceSolicitationUuids().clear();
        assertEquals(3, record.getServiceUuids().size());
        byte[] raw = record.getRawManufacturerData();
        raw[0] = 0;
        assertEquals(0x34, record.getRawManufacturerData()[0]);
        // serviceData map itself stays unmodifiable; getManufacturerSpecificData mirrors android.jar.
        SparseArray<byte[]> manufacturers = record.getManufacturerSpecificData();
        assertSame(manufacturers, record.getManufacturerSpecificData());
    }

    @Test public void scanResultParcelableEqualsAndHashCodeRoundTrip() throws Exception {
        ScanRecord record = ScanRecord.parse(genericFrame());
        BridgeBle.Device device = new BridgeBle.Device("02:00:00:00:00:B1", "BLE2WiFi Generic SDK");
        ScanResult original = new ScanResult(device, -47, record);
        assertEquals(-47, original.getRssi());
        assertEquals(device, original.getDevice());
        assertSame(record, original.getScanRecord());
        assertEquals(-4, original.getTxPower());
        assertEquals(ScanResult.DATA_COMPLETE, original.getDataStatus());
        assertTrue(original.isConnectable());
        assertTrue(original.isLegacy());
        assertEquals(ScanResult.SID_NOT_PRESENT, original.getAdvertisingSid());
        assertEquals(ScanResult.PHY_UNUSED, original.getSecondaryPhy());
        assertEquals(0, original.describeContents());

        Parcel parcel = Parcel.obtain();
        try {
            original.writeToParcel(parcel, 0);
            parcel.setDataPosition(0);
            ScanResult copy = ScanResult.CREATOR.createFromParcel(parcel);
            assertEquals(original, copy);
            assertEquals(original.hashCode(), copy.hashCode());
            assertFalse(original.equals(null));
            assertEquals(-47, copy.getRssi());
            assertEquals(device, copy.getDevice());
            assertEquals(record.getDeviceName(), copy.getScanRecord().getDeviceName());
            assertArrayEquals(record.getBytes(), copy.getScanRecord().getBytes());
            assertArrayEquals(record.getRawManufacturerData(), copy.getScanRecord().getRawManufacturerData());
            assertEquals(record.getTxPowerLevel(), copy.getScanRecord().getTxPowerLevel());
            assertEquals(record.getAppearance(), copy.getScanRecord().getAppearance());
            assertEquals(original.getTimestampNanos(), copy.getTimestampNanos());
            assertEquals(original.getTxPower(), copy.getTxPower());
        } finally {
            parcel.recycle();
        }
        ScanResult otherRssi = new ScanResult(device, -50, record, original.getTimestampNanos());
        assertNotEquals(original, otherRssi);
        ScanResult otherRaw = new ScanResult(device, -47, ScanRecord.parse(genericFrame()), original.getTimestampNanos());
        assertEquals(original, otherRaw); // value equality: same device, RSSI, timestamp and raw AD bytes
        ScanResult otherTimestamp = new ScanResult(device, -47, record, original.getTimestampNanos() + 1);
        assertNotEquals(original, otherTimestamp);
        ScanResult otherDevice = new ScanResult(new BridgeBle.Device("02:00:00:00:00:B2", "Other"), -47, record, original.getTimestampNanos());
        assertNotEquals(original, otherDevice);
        ScanResult[] array = ScanResult.CREATOR.newArray(4);
        assertEquals(4, array.length);
        assertNotNull(array);

        ScanRecord empty = ScanRecord.parse(new JSONObject());
        ScanResult noTx = new ScanResult(device, -127, empty, 1L);
        assertEquals(ScanResult.TX_POWER_NOT_PRESENT, noTx.getTxPower());
        Parcel second = Parcel.obtain();
        try {
            noTx.writeToParcel(second, 0);
            second.setDataPosition(0);
            ScanResult restored = ScanResult.CREATOR.createFromParcel(second);
            assertEquals(noTx, restored);
            assertEquals(ScanResult.TX_POWER_NOT_PRESENT, restored.getTxPower());
            assertNull(restored.getScanRecord().getDeviceName());
        } finally {
            second.recycle();
        }
    }
}
