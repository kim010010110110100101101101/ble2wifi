package dev.ble2wifi;

import static dev.ble2wifi.TestSupport.advanceMain;
import static dev.ble2wifi.TestSupport.awaitMain;
import static dev.ble2wifi.TestSupport.pumpMain;
import static dev.ble2wifi.TestSupport.resetBridge;
import static dev.ble2wifi.TestSupport.settleMain;
import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.assertTrue;

import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.BluetoothStatusCodes;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanSettings;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.ParcelUuid;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import okhttp3.WebSocket;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

/**
 * Local JVM end-to-end tests for BridgeBle's GATT logic over a real local WebSocket server
 * (MockWebServer + Robolectric main looper). Covers: scan filtering + ScanRecord compat getters,
 * connect/discover, setCharacteristicNotification local-only + CCCD-driven idempotent subscribe,
 * notification/indication delivery + auto indication.ack, MTU-sharded writes + FIFO serialization,
 * gattStatus propagation, automatic pair retry + legacy pair-failure behavior, and the 8 s request
 * timeout (which must fail only the timed-out GATT operation and keep the link/session alive).
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public final class BridgeBleGattTest {
    private static final String ADDRESS = "02:00:00:00:00:B1";
    private static final String NAME = "BLE2WiFi Generic SDK";
    private static final UUID SERVICE_FFF0 = UUID.fromString("0000fff0-0000-1000-8000-00805f9b34fb");
    private static final UUID SERVICE_HR = UUID.fromString("0000180d-0000-1000-8000-00805f9b34fb");
    private static final UUID SERVICE_BATTERY = UUID.fromString("0000180f-0000-1000-8000-00805f9b34fb");
    private static final UUID CHAR_FFF1 = UUID.fromString("0000fff1-0000-1000-8000-00805f9b34fb");
    private static final UUID CHAR_FFF2 = UUID.fromString("0000fff2-0000-1000-8000-00805f9b34fb");
    private static final UUID CHAR_FFF3 = UUID.fromString("0000fff3-0000-1000-8000-00805f9b34fb");
    private static final UUID CHAR_HR = UUID.fromString("00002a37-0000-1000-8000-00805f9b34fb");
    private static final UUID CHAR_BATTERY = UUID.fromString("00002a19-0000-1000-8000-00805f9b34fb");
    private static final UUID CCCD = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");
    private static final UUID DESC_2901 = UUID.fromString("00002901-0000-1000-8000-00805f9b34fb");
    private static final UUID DESC_2903 = UUID.fromString("00002903-0000-1000-8000-00805f9b34fb");

    /** Same shape the simulator's discover response returns for generic-sdk-profile.mjs. */
    private static final String DISCOVER_JSON = "[{\"uuid\":\"0000fff0-0000-1000-8000-00805f9b34fb\",\"characteristics\":[{\"uuid\":\"0000fff1-0000-1000-8000-00805f9b34fb\",\"properties\":30,\"descriptors\":[{\"uuid\":\"00002901-0000-1000-8000-00805f9b34fb\",\"readable\":true,\"writable\":true},{\"uuid\":\"00002903-0000-1000-8000-00805f9b34fb\",\"readable\":true,\"writable\":true}]},{\"uuid\":\"0000fff2-0000-1000-8000-00805f9b34fb\",\"properties\":12},{\"uuid\":\"0000fff3-0000-1000-8000-00805f9b34fb\",\"properties\":2}]},{\"uuid\":\"0000180d-0000-1000-8000-00805f9b34fb\",\"characteristics\":[{\"uuid\":\"00002a37-0000-1000-8000-00805f9b34fb\",\"properties\":32,\"descriptors\":[{\"uuid\":\"00002901-0000-1000-8000-00805f9b34fb\",\"readable\":true,\"writable\":false}]}]},{\"uuid\":\"0000180f-0000-1000-8000-00805f9b34fb\",\"characteristics\":[{\"uuid\":\"00002a19-0000-1000-8000-00805f9b34fb\",\"properties\":18}]}]";

    private ScriptedWebSocketServer server;
    private Context app;
    private BridgeBle.Manager manager;
    private BridgeBle.Adapter adapter;
    private BridgeBle.Device device;

    @Before public void setUp() {
        resetBridge();
        server = new ScriptedWebSocketServer();
        app = RuntimeEnvironment.getApplication();
        manager = BridgeBle.getSystemService(app, BridgeBle.Manager.class);
        BridgeBle.configure(server.url(), null, true);
        adapter = manager.getAdapter();
        device = adapter.getRemoteDevice(ADDRESS);
    }

    @After public void tearDown() {
        resetBridge();
        if (server != null) server.shutdown();
        pumpMain();
    }

    private static String b64(int... values) {
        byte[] bytes = new byte[values.length];
        for (int index = 0; index < values.length; index++) bytes[index] = (byte) values[index];
        return Base64.getEncoder().encodeToString(bytes);
    }

    private static byte[] bytes(int... values) {
        byte[] out = new byte[values.length];
        for (int index = 0; index < values.length; index++) out[index] = (byte) values[index];
        return out;
    }

    private static void reply(WebSocket webSocket, JSONObject request, JSONObject fields) {
        try { webSocket.send(ScriptedWebSocketServer.ok(request.getString("id"), fields).toString()); }
        catch (JSONException error) { throw new RuntimeException(error); }
    }

    private static void replyFail(WebSocket webSocket, JSONObject request, String error, Integer gattStatus) {
        ScriptedWebSocketServer.replyFail(webSocket, request, error, gattStatus);
    }

    private static JSONObject connectFields() throws JSONException {
        return new JSONObject().put("maxWriteLength", 1024).put("mtu", 517);
    }

    private static JSONObject discoverFields() throws JSONException {
        return new JSONObject().put("services", new JSONArray(DISCOVER_JSON));
    }

    private static final class RecordingCallback extends BridgeBle.GattCallback {
        final List<String> events = new CopyOnWriteArrayList<>();
        final List<Integer> readStatuses = new CopyOnWriteArrayList<>();
        final List<byte[]> readValues = new CopyOnWriteArrayList<>();
        final List<Integer> writeStatuses = new CopyOnWriteArrayList<>();
        final List<Integer> descriptorReadStatuses = new CopyOnWriteArrayList<>();
        final List<byte[]> descriptorReadValues = new CopyOnWriteArrayList<>();
        final List<Integer> descriptorWriteStatuses = new CopyOnWriteArrayList<>();
        final List<Integer> mtuValues = new CopyOnWriteArrayList<>();
        final List<Integer> mtuStatuses = new CopyOnWriteArrayList<>();
        final List<String> notificationUuids = new CopyOnWriteArrayList<>();
        final List<byte[]> notificationValues = new CopyOnWriteArrayList<>();
        volatile int connectedStatus = Integer.MIN_VALUE;
        volatile int disconnectedStatus = Integer.MIN_VALUE;
        volatile int discoverStatus = Integer.MIN_VALUE;
        volatile int connectionUpdates = 0;

        @Override public void onConnectionStateChange(BridgeBle.Gatt gatt, int status, int newState) {
            connectionUpdates++;
            if (newState == BluetoothProfile.STATE_CONNECTED) { connectedStatus = status; events.add("connected"); }
            else { disconnectedStatus = status; events.add("disconnected"); }
        }

        @Override public void onServicesDiscovered(BridgeBle.Gatt gatt, int status) {
            discoverStatus = status;
            events.add("services:" + status);
        }

        @Override public void onCharacteristicRead(BridgeBle.Gatt gatt, BluetoothGattCharacteristic characteristic, byte[] value, int status) {
            readStatuses.add(status);
            readValues.add(value);
            events.add("read:" + status);
        }

        @Override public void onCharacteristicWrite(BridgeBle.Gatt gatt, BluetoothGattCharacteristic characteristic, int status) {
            writeStatuses.add(status);
            events.add("write:" + status);
        }

        @Override public void onCharacteristicChanged(BridgeBle.Gatt gatt, BluetoothGattCharacteristic characteristic, byte[] value) {
            notificationUuids.add(characteristic.getUuid().toString());
            notificationValues.add(value);
            events.add("changed:" + characteristic.getUuid());
        }

        @Override public void onDescriptorRead(BridgeBle.Gatt gatt, BluetoothGattDescriptor descriptor, int status, byte[] value) {
            descriptorReadStatuses.add(status);
            descriptorReadValues.add(value);
            events.add("descriptorRead:" + descriptor.getUuid() + ":" + status);
        }

        @Override public void onDescriptorWrite(BridgeBle.Gatt gatt, BluetoothGattDescriptor descriptor, int status) {
            descriptorWriteStatuses.add(status);
            events.add("descriptorWrite:" + descriptor.getUuid() + ":" + status);
        }

        @Override public void onMtuChanged(BridgeBle.Gatt gatt, int mtu, int status) {
            mtuValues.add(mtu);
            mtuStatuses.add(status);
            events.add("mtu:" + mtu + ":" + status);
        }
    }

    private BridgeBle.Gatt connectAndDiscover(RecordingCallback callback) {
        BridgeBle.Gatt gatt = device.connectGatt(app, false, callback);
        assertNotNull(gatt);
        awaitMain(() -> callback.events.contains("connected"), 5000);
        assertEquals(BridgeBle.Gatt.GATT_SUCCESS, callback.connectedStatus);
        assertEquals(BluetoothProfile.STATE_CONNECTED, manager.getConnectionState(device, BluetoothProfile.GATT));
        assertTrue(manager.getConnectedDevices(BluetoothProfile.GATT).contains(device));
        assertTrue(gatt.getConnectedDevices().contains(device));
        assertEquals(BluetoothProfile.STATE_CONNECTED, gatt.getConnectionState(device));
        assertTrue(gatt.discoverServices());
        awaitMain(() -> callback.events.contains("services:" + BridgeBle.Gatt.GATT_SUCCESS), 5000);
        return gatt;
    }

    private static JSONObject discoverResult() throws JSONException {
        return new JSONObject().put("services", new JSONArray(DISCOVER_JSON));
    }

    // ------------------------------------------------------------------ scan

    @Test public void scanDeliversFilteredResultsWithCompatRecordAndRejectsUnsupportedFilters() throws Exception {
        AtomicInteger scanStarts = new AtomicInteger();
        List<String> scanIds = new CopyOnWriteArrayList<>();
        AtomicInteger stops = new AtomicInteger();
        server.onText((request, webSocket) -> {
            String op = request.optString("op");
            try {
                if ("scan.start".equals(op)) {
                    scanStarts.incrementAndGet();
                    String scanId = request.getString("scanId");
                    scanIds.add(scanId);
                    reply(webSocket, request, null);
                    JSONObject advertisement = new JSONObject();
                    advertisement.put("scanId", scanId);
                    advertisement.put("deviceId", "b1d0c0de-0000-4000-8000-000000000001");
                    advertisement.put("address", ADDRESS);
                    advertisement.put("name", NAME);
                    advertisement.put("rssi", -47);
                    advertisement.put("serviceUuids", new JSONArray().put("FFF0").put("180D").put("180F"));
                    advertisement.put("manufacturerData", "3412A1B2");
                    advertisement.put("serviceData", new JSONArray().put(new JSONObject().put("uuid", "180F").put("hex", "56")));
                    advertisement.put("txPower", -4);
                    advertisement.put("appearance", 0x0340);
                    advertisement.put("advertiseFlags", 0x1A);
                    advertisement.put("serviceSolicitationUuids", new JSONArray().put("1812"));
                    webSocket.send(ScriptedWebSocketServer.event("scan.result", advertisement).toString());
                } else if ("scan.stop".equals(op)) {
                    stops.incrementAndGet();
                    reply(webSocket, request, null);
                } else {
                    reply(webSocket, request, null);
                }
            } catch (Exception error) { throw new RuntimeException(error); }
        });

        BridgeBle.Scanner scanner = adapter.getBluetoothLeScanner();
        assertNotNull(scanner);
        List<BridgeBle.ScanResult> results = new CopyOnWriteArrayList<>();
        List<Integer> failures = new CopyOnWriteArrayList<>();
        BridgeBle.ScanCallback callback = new BridgeBle.ScanCallback() {
            @Override public void onScanResult(int type, BridgeBle.ScanResult result) { results.add(result); }
            @Override public void onScanFailed(int errorCode) { failures.add(errorCode); }
        };
        ScanSettings settings = new ScanSettings.Builder().build();
        // 1) Service-UUID filter matches and delivers the advertisement with the compat getters.
        scanner.startScan(Collections.singletonList(new ScanFilter.Builder().setServiceUuid(new ParcelUuid(SERVICE_FFF0)).build()), settings, callback);
        awaitMain(() -> results.size() == 1, 5000);
        BridgeBle.ScanResult result = results.get(0);
        assertEquals(ADDRESS, result.getDevice().getAddress());
        assertEquals(NAME, result.getDevice().getName());
        assertEquals(-47, result.getRssi());
        BridgeBle.ScanRecord record = result.getScanRecord();
        assertEquals(NAME, record.getDeviceName());
        assertEquals(0x1A, record.getAdvertiseFlags());
        assertEquals(3, record.getServiceUuids().size());
        assertEquals(1, record.getServiceSolicitationUuids().size());
        assertEquals(UUID.fromString("00001812-0000-1000-8000-00805f9b34fb"), record.getServiceSolicitationUuids().get(0).getUuid());
        assertArrayEquals(bytes(0xA1, 0xB2), record.getManufacturerSpecificData(0x1234));
        assertArrayEquals(bytes(0x56), record.getServiceData(new ParcelUuid(SERVICE_BATTERY)));
        assertEquals(-4, record.getTxPowerLevel());
        assertEquals(0x0340, record.getAppearance());
        assertTrue(record.getBytes().length > 20);
        assertTrue(record.getAdvertisingDataMap().containsKey(BridgeBle.ScanRecord.DATA_TYPE_FLAGS));
        assertArrayEquals(bytes(0x1A), record.getAdvertisingDataMap().get(BridgeBle.ScanRecord.DATA_TYPE_FLAGS));
        assertEquals(1, scanStarts.get());
        assertFalse("scan.start must carry a generated scanId", scanIds.get(0).isEmpty());

        // 2) A second startScan while one is active fails with SCAN_FAILED_ALREADY_STARTED.
        scanner.startScan(Collections.emptyList(), settings, callback);
        awaitMain(() -> failures.size() == 1, 4000);
        assertEquals(BridgeBle.ScanCallback.SCAN_FAILED_ALREADY_STARTED, (int) failures.get(0));
        assertEquals(1, scanStarts.get());

        // 3) Unsupported manufacturer-data filter fails with SCAN_FAILED_FEATURE_UNSUPPORTED (no wire request).
        scanner.stopScan(callback);
        awaitMain(() -> stops.get() == 1, 4000);
        scanner.startScan(Collections.singletonList(new ScanFilter.Builder().setManufacturerData(0x1234, bytes(0xA1)).build()), settings, callback);
        awaitMain(() -> failures.size() == 2, 4000);
        assertEquals(BridgeBle.ScanCallback.SCAN_FAILED_FEATURE_UNSUPPORTED, (int) failures.get(1));
        assertEquals(1, scanStarts.get());

        // 4) A service filter that does not match the advertised UUIDs drops the scan.result.
        scanner.startScan(Collections.singletonList(new ScanFilter.Builder().setServiceUuid(new ParcelUuid(UUID.fromString("0000ffe0-0000-1000-8000-00805f9b34fb"))).build()), settings, callback);
        awaitMain(() -> scanStarts.get() == 2, 5000);
        advanceMain(150);
        pumpMain();
        assertEquals("non-matching scan.result must not be delivered", 1, results.size());
        scanner.stopScan(callback);
        awaitMain(() -> stops.get() == 2, 4000);
        assertTrue("handler errors: " + server.handlerErrors, server.handlerErrors.isEmpty());
    }

    // ------------------------------------------------------------------ CCCD / subscribe semantics

    @Test public void setCharacteristicNotificationIsLocalOnlyAndCccdDrivesSubscribeIdempotently() throws Exception {
        AtomicReference<String> connectionId = new AtomicReference<>();
        List<JSONObject> subscribeRequests = new CopyOnWriteArrayList<>();
        List<String> indicationAcks = new CopyOnWriteArrayList<>();
        server.onText((request, webSocket) -> {
            String op = request.optString("op");
            try {
                if ("connect".equals(op)) {
                    connectionId.set(request.getString("connectionId"));
                    reply(webSocket, request, connectFields());
                } else if ("discover".equals(op)) {
                    reply(webSocket, request, discoverResult());
                } else if ("subscribe".equals(op)) {
                    subscribeRequests.add(request);
                    reply(webSocket, request, null);
                } else if ("indication.ack".equals(op)) {
                    indicationAcks.add(request.optString("notificationId"));
                    reply(webSocket, request, null);
                } else {
                    reply(webSocket, request, null);
                }
            } catch (Exception error) { throw new RuntimeException(error); }
        });

        RecordingCallback callback = new RecordingCallback();
        BridgeBle.Gatt gatt = connectAndDiscover(callback);
        assertNotNull(connectionId.get());
        assertEquals(3, gatt.getServices().size());
        BluetoothGattService fff0 = gatt.getService(SERVICE_FFF0);
        BluetoothGattCharacteristic fff1 = fff0.getCharacteristic(CHAR_FFF1);
        BluetoothGattCharacteristic fff2 = fff0.getCharacteristic(CHAR_FFF2);
        BluetoothGattCharacteristic hr = gatt.getService(SERVICE_HR).getCharacteristic(CHAR_HR);
        BluetoothGattDescriptor cccdFff1 = fff1.getDescriptor(CCCD);
        BluetoothGattDescriptor cccdHr = hr.getDescriptor(CCCD);
        BluetoothGattDescriptor desc2901 = fff1.getDescriptor(DESC_2901);
        assertNotNull(cccdFff1);
        assertNotNull(cccdHr);
        assertNotNull(desc2901);
        // notify/indicate characteristics get a synthesized CCCD; write-only FFF2 does not.
        assertNull(fff2.getDescriptor(CCCD));
        assertEquals(0x1E, fff1.getProperties());
        assertEquals(BluetoothGattCharacteristic.PROPERTY_INDICATE, hr.getProperties());
        // Descriptor permissions map readable/writable flags from discover.
        assertEquals(BluetoothGattDescriptor.PERMISSION_READ | BluetoothGattDescriptor.PERMISSION_WRITE, desc2901.getPermissions());
        assertEquals(BluetoothGattDescriptor.PERMISSION_READ, hr.getDescriptor(DESC_2901).getPermissions());
        assertEquals(3, device.getUuids().length);

        // setCharacteristicNotification is local-only: it must not send subscribe or touch the CCCD.
        assertFalse(gatt.setCharacteristicNotification(fff2, true)); // no notify/indicate property
        assertFalse(gatt.setCharacteristicNotification((BluetoothGattCharacteristic) null, true));
        assertTrue(gatt.setCharacteristicNotification(fff1, true));
        advanceMain(100);
        assertEquals("setCharacteristicNotification must not send subscribe", 0, subscribeRequests.size());
        assertTrue(callback.descriptorWriteStatuses.isEmpty());
        // The peripheral-side CCCD is still DISABLE until the CCCD is written.
        assertTrue(gatt.readDescriptor(cccdFff1));
        awaitMain(() -> callback.descriptorReadStatuses.size() == 1, 4000);
        assertEquals(BridgeBle.Gatt.GATT_SUCCESS, (int) callback.descriptorReadStatuses.get(0));
        assertArrayEquals(BluetoothGattDescriptor.DISABLE_NOTIFICATION_VALUE, callback.descriptorReadValues.get(0));
        assertEquals(0, subscribeRequests.size());

        // One CCCD enable write drives exactly one subscribe(enabled=true).
        assertEquals(BluetoothStatusCodes.SUCCESS, gatt.writeDescriptor(cccdFff1, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE));
        awaitMain(() -> callback.descriptorWriteStatuses.size() == 1, 4000);
        assertEquals(BridgeBle.Gatt.GATT_SUCCESS, (int) callback.descriptorWriteStatuses.get(0));
        assertEquals(1, subscribeRequests.size());
        JSONObject subscribe = subscribeRequests.get(0);
        assertEquals(connectionId.get(), subscribe.getString("connectionId"));
        assertEquals(SERVICE_FFF0.toString(), subscribe.getString("serviceUuid"));
        assertEquals(CHAR_FFF1.toString(), subscribe.getString("characteristicUuid"));
        assertTrue(subscribe.getBoolean("enabled"));
        assertArrayEquals(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE, cccdFff1.getValue());
        assertTrue(gatt.readDescriptor(cccdFff1));
        awaitMain(() -> callback.descriptorReadStatuses.size() == 2, 4000);
        assertArrayEquals(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE, callback.descriptorReadValues.get(1));

        // Repeating the identical CCCD write is idempotent: callback still fires, no duplicate subscribe.
        assertEquals(BluetoothStatusCodes.SUCCESS, gatt.writeDescriptor(cccdFff1, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE));
        awaitMain(() -> callback.descriptorWriteStatuses.size() == 2, 4000);
        assertEquals(BridgeBle.Gatt.GATT_SUCCESS, (int) callback.descriptorWriteStatuses.get(1));
        advanceMain(100);
        assertEquals("duplicate CCCD enable must not re-send subscribe", 1, subscribeRequests.size());

        // Notification is delivered while local flag + CCCD subscription are both active.
        server.send(ScriptedWebSocketServer.event("notification", new JSONObject()
            .put("connectionId", connectionId.get()).put("serviceUuid", SERVICE_FFF0.toString())
            .put("characteristicUuid", CHAR_FFF1.toString()).put("value", b64(7))));
        awaitMain(() -> callback.notificationValues.size() == 1, 4000);
        assertArrayEquals(bytes(7), callback.notificationValues.get(0));
        assertEquals(CHAR_FFF1.toString(), callback.notificationUuids.get(0));

        // Clearing the local registration stops delivery without sending any wire request.
        assertTrue(gatt.setCharacteristicNotification(fff1, false));
        server.send(ScriptedWebSocketServer.event("notification", new JSONObject()
            .put("connectionId", connectionId.get()).put("serviceUuid", SERVICE_FFF0.toString())
            .put("characteristicUuid", CHAR_FFF1.toString()).put("value", b64(8))));
        settleMain(250); // real time for the frame to arrive while the local flag is off
        assertEquals("local registration off must drop notifications", 1, callback.notificationValues.size());
        assertEquals(1, subscribeRequests.size());
        // Re-enabling locally resumes delivery for the still-active CCCD subscription (no resubscribe).
        assertTrue(gatt.setCharacteristicNotification(fff1, true));
        server.send(ScriptedWebSocketServer.event("notification", new JSONObject()
            .put("connectionId", connectionId.get()).put("serviceUuid", SERVICE_FFF0.toString())
            .put("characteristicUuid", CHAR_FFF1.toString()).put("value", b64(9))));
        awaitMain(() -> callback.notificationValues.size() == 2, 4000);
        assertArrayEquals(bytes(9), callback.notificationValues.get(1));
        assertEquals(1, subscribeRequests.size());

        // Disabling via CCCD sends exactly one subscribe(enabled=false) and clears the CCCD.
        assertEquals(BluetoothStatusCodes.SUCCESS, gatt.writeDescriptor(cccdFff1, BluetoothGattDescriptor.DISABLE_NOTIFICATION_VALUE));
        awaitMain(() -> callback.descriptorWriteStatuses.size() == 3, 4000);
        assertEquals(2, subscribeRequests.size());
        assertFalse(subscribeRequests.get(1).getBoolean("enabled"));
        assertTrue(gatt.readDescriptor(cccdFff1));
        awaitMain(() -> callback.descriptorReadStatuses.size() == 3, 4000);
        assertArrayEquals(BluetoothGattDescriptor.DISABLE_NOTIFICATION_VALUE, callback.descriptorReadValues.get(2));
        server.send(ScriptedWebSocketServer.event("notification", new JSONObject()
            .put("connectionId", connectionId.get()).put("serviceUuid", SERVICE_FFF0.toString())
            .put("characteristicUuid", CHAR_FFF1.toString()).put("value", b64(10))));
        settleMain(250); // real time for the frame to arrive while unsubscribed
        assertEquals("unsubscribed characteristic must not deliver", 2, callback.notificationValues.size());
        // Another disable while already unsubscribed is idempotent too.
        assertEquals(BluetoothStatusCodes.SUCCESS, gatt.writeDescriptor(cccdFff1, BluetoothGattDescriptor.DISABLE_NOTIFICATION_VALUE));
        awaitMain(() -> callback.descriptorWriteStatuses.size() == 4, 4000);
        assertEquals(2, subscribeRequests.size());

        // Indication on 180D/2A37: CCCD indication value -> subscribe, delivery + automatic indication.ack.
        assertTrue(gatt.setCharacteristicNotification(hr, true));
        assertEquals(BluetoothStatusCodes.SUCCESS, gatt.writeDescriptor(cccdHr, BluetoothGattDescriptor.ENABLE_INDICATION_VALUE));
        awaitMain(() -> callback.descriptorWriteStatuses.size() == 5, 4000);
        assertEquals(3, subscribeRequests.size());
        JSONObject indicationSubscribe = subscribeRequests.get(2);
        assertTrue(indicationSubscribe.getBoolean("enabled"));
        assertEquals(CHAR_HR.toString(), indicationSubscribe.getString("characteristicUuid"));
        assertTrue(gatt.readDescriptor(cccdHr));
        awaitMain(() -> callback.descriptorReadStatuses.size() == 4, 4000);
        assertArrayEquals(BluetoothGattDescriptor.ENABLE_INDICATION_VALUE, callback.descriptorReadValues.get(3));
        server.send(ScriptedWebSocketServer.event("notification", new JSONObject()
            .put("connectionId", connectionId.get()).put("serviceUuid", SERVICE_HR.toString())
            .put("characteristicUuid", CHAR_HR.toString()).put("value", b64(0, 0x48))
            .put("ackRequired", true).put("notificationId", "ind-1")));
        awaitMain(() -> callback.notificationValues.size() == 3, 4000);
        assertArrayEquals(bytes(0, 0x48), callback.notificationValues.get(2));
        awaitMain(() -> indicationAcks.size() == 1, 4000);
        assertEquals("ind-1", indicationAcks.get(0));
        // CCCD write with an invalid value is rejected locally with ERROR_UNKNOWN (2147483647).
        assertEquals(BluetoothStatusCodes.ERROR_UNKNOWN, gatt.writeDescriptor(cccdHr, bytes(0x01, 0x02)));

        // Disconnect reports SUCCESS and reaches the fixture (handler default branch replies ok).
        gatt.disconnect();
        awaitMain(() -> callback.events.contains("disconnected"), 4000);
        assertEquals(BridgeBle.Gatt.GATT_SUCCESS, callback.disconnectedStatus);
        assertEquals(BluetoothProfile.STATE_DISCONNECTED, gatt.getConnectionState(device));
        assertTrue("handler errors: " + server.handlerErrors, server.handlerErrors.isEmpty());
    }

    // ------------------------------------------------------------------ writes / MTU sharding / FIFO

    @Test public void writeQueueShardsByMtuAndSerializesBackToBackWritesInFifoOrder() throws Exception {
        List<JSONObject> writes = new CopyOnWriteArrayList<>();
        List<Integer> mtus = new CopyOnWriteArrayList<>();
        server.onText((request, webSocket) -> {
            String op = request.optString("op");
            try {
                if ("connect".equals(op)) {
                    reply(webSocket, request, connectFields());
                } else if ("discover".equals(op)) {
                    reply(webSocket, request, discoverResult());
                } else if ("write".equals(op)) {
                    writes.add(request);
                    reply(webSocket, request, null);
                } else if ("mtu.request".equals(op)) {
                    int requested = request.optInt("mtu", 0);
                    mtus.add(requested);
                    reply(webSocket, request, new JSONObject().put("mtu", requested).put("maxWriteLength", 1024));
                } else {
                    reply(webSocket, request, null);
                }
            } catch (Exception error) { throw new RuntimeException(error); }
        });

        RecordingCallback callback = new RecordingCallback();
        BridgeBle.Gatt gatt = connectAndDiscover(callback);
        BluetoothGattCharacteristic fff2 = gatt.getService(SERVICE_FFF0).getCharacteristic(CHAR_FFF2);
        BluetoothGattCharacteristic fff3 = gatt.getService(SERVICE_FFF0).getCharacteristic(CHAR_FFF3);
        assertNotNull(fff3);

        // connect reported mtu=517 -> chunkLimit = min(517-3, 1024) = 514; 700 bytes -> 514 + 186.
        byte[] payload = new byte[700];
        for (int index = 0; index < payload.length; index++) payload[index] = (byte) index;
        payload[699] = (byte) 0xCD;
        fff2.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
        assertEquals(BridgeBle.Gatt.GATT_SUCCESS, gatt.writeCharacteristic(fff2, payload, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT));
        awaitMain(() -> callback.writeStatuses.size() == 1, 5000);
        assertEquals(BridgeBle.Gatt.GATT_SUCCESS, (int) callback.writeStatuses.get(0));
        assertEquals(2, writes.size());
        assertEquals(0, writes.get(0).getInt("offset"));
        assertFalse(writes.get(0).getBoolean("final"));
        assertTrue(writes.get(0).getBoolean("withResponse"));
        assertEquals(514, Base64.getDecoder().decode(writes.get(0).getString("value")).length);
        assertEquals(514, writes.get(1).getInt("offset"));
        assertTrue(writes.get(1).getBoolean("final"));
        assertEquals(186, Base64.getDecoder().decode(writes.get(1).getString("value")).length);
        assertEquals(CHAR_FFF2.toString(), writes.get(0).getString("characteristicUuid"));
        assertEquals(SERVICE_FFF0.toString(), writes.get(0).getString("serviceUuid"));
        assertEquals("incorrect reassembled payload", 0, Arrays.compare(payload, concat(writes, 0, 2)));

        // requestMtu(100) shrinks chunkLimit to 97 and updates the server MTU.
        writes.clear();
        assertTrue(gatt.requestMtu(100));
        awaitMain(() -> callback.mtuStatuses.size() == 1, 4000);
        assertEquals(List.of(100), callback.mtuValues);
        assertEquals(List.of(BridgeBle.Gatt.GATT_SUCCESS), callback.mtuStatuses);
        assertEquals(List.of(100), mtus);
        assertFalse("mtu below 23 is rejected locally", gatt.requestMtu(22));
        assertFalse("mtu above 517 is rejected locally", gatt.requestMtu(518));
        assertEquals(1, mtus.size());

        // Back-to-back 700-byte writes with no wait: FIFO queue must finish write A (8 x 97 + 21)
        // before starting write B; never interleave chunks and report exactly one callback each.
        byte[] first = new byte[700];
        byte[] second = new byte[700];
        for (int index = 0; index < 700; index++) { first[index] = (byte) 0xA0; second[index] = (byte) 0xB0; }
        first[699] = (byte) 0xCD;
        second[699] = (byte) 0xEE;
        fff2.setValue(first);
        assertTrue(gatt.writeCharacteristic(fff2));
        fff2.setValue(second);
        assertTrue(gatt.writeCharacteristic(fff2));
        awaitMain(() -> callback.writeStatuses.size() == 3, 8000);
        assertEquals(BridgeBle.Gatt.GATT_SUCCESS, (int) callback.writeStatuses.get(1));
        assertEquals(BridgeBle.Gatt.GATT_SUCCESS, (int) callback.writeStatuses.get(2));
        assertEquals("two 700-byte writes at chunkLimit 97 -> 8 + 8 requests", 16, writes.size());
        int[] expectedOffsets = { 0, 97, 194, 291, 388, 485, 582, 679, 0, 97, 194, 291, 388, 485, 582, 679 };
        for (int index = 0; index < 16; index++) {
            JSONObject write = writes.get(index);
            assertEquals("offset #" + index, expectedOffsets[index], write.getInt("offset"));
            assertEquals("final #" + index, index == 7 || index == 15, write.getBoolean("final"));
            assertTrue(write.getBoolean("withResponse"));
            int expectedLength = index % 8 == 7 ? 21 : 97;
            assertEquals("chunk length #" + index, expectedLength, Base64.getDecoder().decode(write.getString("value")).length);
        }
        assertEquals("write A reassembly", 0, Arrays.compare(first, concat(writes, 0, 8)));
        assertEquals("write B reassembly", 0, Arrays.compare(second, concat(writes, 8, 16)));

        // WRITE_TYPE_NO_RESPONSE maps to withResponse=false and still shards at the same limit.
        writes.clear();
        byte[] small = new byte[100];
        Arrays.fill(small, (byte) 0x5A);
        assertEquals(BridgeBle.Gatt.GATT_SUCCESS, gatt.writeCharacteristic(fff2, small, BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE));
        awaitMain(() -> callback.writeStatuses.size() == 4, 5000);
        assertEquals(2, writes.size());
        assertFalse(writes.get(0).getBoolean("withResponse"));
        assertFalse(writes.get(1).getBoolean("withResponse"));
        assertEquals(0, writes.get(0).getInt("offset"));
        assertEquals(97, writes.get(1).getInt("offset"));
        assertFalse(writes.get(0).getBoolean("final"));
        assertTrue(writes.get(1).getBoolean("final"));
        assertEquals(3, Base64.getDecoder().decode(writes.get(1).getString("value")).length);
        assertEquals(0, Arrays.compare(small, concat(writes, 0, 2)));

        // Local validation: null/oversized payloads, unknown write types and foreign characteristics
        // all return BluetoothStatusCodes.ERROR_UNKNOWN (2147483647), the same value android-35's
        // writeCharacteristic(characteristic, value, writeType) uses for local rejection.
        assertEquals(BluetoothStatusCodes.ERROR_UNKNOWN, gatt.writeCharacteristic(fff2, null, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT));
        assertEquals(BluetoothStatusCodes.ERROR_UNKNOWN, gatt.writeCharacteristic(fff2, new byte[1025], BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT));
        assertEquals(BluetoothStatusCodes.ERROR_UNKNOWN, gatt.writeCharacteristic(fff2, new byte[] { 1 }, 99));
        BluetoothGattCharacteristic foreign = new BluetoothGattCharacteristic(CHAR_FFF2, BluetoothGattCharacteristic.PROPERTY_WRITE, BluetoothGattCharacteristic.PERMISSION_WRITE);
        assertEquals(BluetoothStatusCodes.ERROR_UNKNOWN, gatt.writeCharacteristic(foreign, new byte[] { 1 }, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT));
        assertFalse(gatt.writeCharacteristic((BluetoothGattCharacteristic) null));
        advanceMain(100);
        assertEquals(4, callback.writeStatuses.size());
        assertTrue("handler errors: " + server.handlerErrors, server.handlerErrors.isEmpty());
    }

    private static byte[] concat(List<JSONObject> writes, int from, int to) {
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        for (int index = from; index < to; index++) {
            try { out.writeBytes(Base64.getDecoder().decode(writes.get(index).getString("value"))); }
            catch (JSONException error) { throw new RuntimeException(error); }
        }
        return out.toByteArray();
    }

    // ------------------------------------------------------------------ status codes / pair / bond

    @Test public void gattStatusCodesPairRetryAndLegacyPairFailureAreMappedToCallbacks() throws Exception {
        AtomicInteger pairRequests = new AtomicInteger();
        AtomicBoolean failPair = new AtomicBoolean(false);
        AtomicInteger fff3Reads = new AtomicInteger();
        server.onText((request, webSocket) -> {
            String op = request.optString("op");
            try {
                switch (op) {
                    case "connect":
                        reply(webSocket, request, connectFields());
                        break;
                    case "discover":
                        reply(webSocket, request, discoverResult());
                        break;
                    case "pair":
                        pairRequests.incrementAndGet();
                        if (failPair.get()) replyFail(webSocket, request, "Pair rejected", 5);
                        else reply(webSocket, request, null);
                        break;
                    case "read": {
                        String characteristic = request.optString("characteristicUuid");
                        if (CHAR_FFF3.toString().equals(characteristic)) {
                            if (fff3Reads.getAndIncrement() == 0) {
                                replyFail(webSocket, request, "Link is not paired", 5);
                            } else {
                                reply(webSocket, request, new JSONObject().put("value", b64(0x07)));
                            }
                        } else if (CHAR_FFF1.toString().equals(characteristic)) {
                            replyFail(webSocket, request, "Link is not paired", 5);
                        } else {
                            replyFail(webSocket, request, "Read not permitted", 2);
                        }
                        break;
                    }
                    case "write":
                        replyFail(webSocket, request, "Write not permitted", 3);
                        break;
                    case "descriptor.read":
                        replyFail(webSocket, request, "Descriptor read not permitted", 0x0A);
                        break;
                    case "descriptor.write":
                        replyFail(webSocket, request, "Descriptor write not permitted", 0x08);
                        break;
                    case "subscribe":
                        replyFail(webSocket, request, "Subscribe not permitted", 5);
                        break;
                    case "mtu.request":
                        replyFail(webSocket, request, "MTU request not supported", 6);
                        break;
                    default:
                        reply(webSocket, request, null);
                }
            } catch (Exception error) { throw new RuntimeException(error); }
        });

        // Bond broadcasts are observed through the same BridgeBle.registerReceiver entry point the Hook uses.
        List<String> bondEvents = new CopyOnWriteArrayList<>();
        BroadcastReceiver bondReceiver = new BroadcastReceiver() {
            @Override public void onReceive(Context context, Intent intent) {
                if (intent == null || !android.bluetooth.BluetoothDevice.ACTION_BOND_STATE_CHANGED.equals(intent.getAction())) return;
                // The Hook remaps BluetoothDevice to BridgeBle$Device in instrumented app code; this
                // local test class is not instrumented, so read the extra as Parcelable instead of
                // casting to android.bluetooth.BluetoothDevice (which would ClassCastException here).
                android.os.Parcelable extra = intent.getParcelableExtra(android.bluetooth.BluetoothDevice.EXTRA_DEVICE);
                int state = intent.getIntExtra(android.bluetooth.BluetoothDevice.EXTRA_BOND_STATE, -1);
                int previous = intent.getIntExtra(android.bluetooth.BluetoothDevice.EXTRA_PREVIOUS_BOND_STATE, -1);
                String address = extra instanceof BridgeBle.Device device ? device.getAddress() : String.valueOf(extra);
                bondEvents.add(state + "<" + previous + "@" + address);
            }
        };
        BridgeBle.registerReceiver(app, bondReceiver, new IntentFilter(android.bluetooth.BluetoothDevice.ACTION_BOND_STATE_CHANGED));
        try {
            RecordingCallback callback = new RecordingCallback();
            BridgeBle.Gatt gatt = connectAndDiscover(callback);
            BluetoothGattService fff0 = gatt.getService(SERVICE_FFF0);
            BluetoothGattCharacteristic fff1 = fff0.getCharacteristic(CHAR_FFF1);
            BluetoothGattCharacteristic fff2 = fff0.getCharacteristic(CHAR_FFF2);
            BluetoothGattCharacteristic fff3 = fff0.getCharacteristic(CHAR_FFF3);
            BluetoothGattCharacteristic battery = gatt.getService(SERVICE_BATTERY).getCharacteristic(CHAR_BATTERY);
            BluetoothGattCharacteristic hr = gatt.getService(SERVICE_HR).getCharacteristic(CHAR_HR);
            BluetoothGattDescriptor desc2901 = fff1.getDescriptor(DESC_2901);
            BluetoothGattDescriptor desc2903 = fff1.getDescriptor(DESC_2903);
            BluetoothGattDescriptor cccdHr = hr.getDescriptor(CCCD);
            assertNotNull(desc2903);

            // 1) 'Link is not paired' + gattStatus 5 triggers one automatic pair + retry; the retry succeeds.
            assertTrue(gatt.readCharacteristic(fff3));
            awaitMain(() -> callback.readStatuses.size() == 1 && bondEvents.size() >= 2, 5000);
            assertEquals(BridgeBle.Gatt.GATT_SUCCESS, (int) callback.readStatuses.get(0));
            assertArrayEquals(bytes(0x07), callback.readValues.get(0));
            assertEquals(1, pairRequests.get());
            assertEquals(2, fff3Reads.get());
            assertEquals(android.bluetooth.BluetoothDevice.BOND_BONDED, device.getBondState());
            assertTrue(adapter.getBondedDevices().contains(device));
            assertTrue("bond broadcasts: " + bondEvents, bondEvents.get(0).startsWith("11<10@" + ADDRESS));
            assertTrue("bond broadcasts: " + bondEvents, bondEvents.get(1).startsWith("12<11@" + ADDRESS));

            // 2) Read fault 0x02 -> onCharacteristicRead status 2.
            assertTrue(gatt.readCharacteristic(battery));
            awaitMain(() -> callback.readStatuses.size() == 2, 4000);
            assertEquals(2, (int) callback.readStatuses.get(1));
            assertArrayEquals(new byte[0], callback.readValues.get(1));

            // 3) Write fault 0x03 -> onCharacteristicWrite status 3.
            assertEquals(BridgeBle.Gatt.GATT_SUCCESS, gatt.writeCharacteristic(fff2, bytes(0x01), BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT));
            awaitMain(() -> callback.writeStatuses.size() == 1, 4000);
            assertEquals(3, (int) callback.writeStatuses.get(0));

            // 4) Descriptor read fault 0x0A -> onDescriptorRead(4-arg default -> 3-arg) status 10.
            assertTrue(gatt.readDescriptor(desc2901));
            awaitMain(() -> callback.descriptorReadStatuses.size() == 1, 4000);
            assertEquals(0x0A, (int) callback.descriptorReadStatuses.get(0));

            // 5) Descriptor write fault 0x08 -> onDescriptorWrite status 8.
            assertEquals(BluetoothStatusCodes.SUCCESS, gatt.writeDescriptor(desc2903, bytes(0x02, 0x00)));
            awaitMain(() -> callback.descriptorWriteStatuses.size() == 1, 4000);
            assertEquals(0x08, (int) callback.descriptorWriteStatuses.get(0));

            // 6) Subscribe fault 0x05 via CCCD -> onDescriptorWrite status 5; subscription stays off.
            assertTrue(gatt.setCharacteristicNotification(hr, true));
            assertEquals(BluetoothStatusCodes.SUCCESS, gatt.writeDescriptor(cccdHr, BluetoothGattDescriptor.ENABLE_INDICATION_VALUE));
            awaitMain(() -> callback.descriptorWriteStatuses.size() == 2, 4000);
            assertEquals(5, (int) callback.descriptorWriteStatuses.get(1));
            assertTrue(gatt.readDescriptor(cccdHr));
            awaitMain(() -> callback.descriptorReadStatuses.size() == 2, 4000);
            assertArrayEquals(BluetoothGattDescriptor.DISABLE_NOTIFICATION_VALUE, callback.descriptorReadValues.get(1));

            // 7) MTU request fault 0x06 -> onMtuChanged(requested, 6); negotiated MTU stays 517.
            assertTrue(gatt.requestMtu(100));
            awaitMain(() -> callback.mtuStatuses.size() == 1, 4000);
            assertEquals(100, (int) callback.mtuValues.get(0));
            assertEquals(6, (int) callback.mtuStatuses.get(0));

            // 8) Pair failure: gattStatus 5 on 'Link is not paired' retries pair; pair fails with status 5,
            //    yet the retried operation keeps legacy FAILURE (257), and bond returns to NONE with broadcasts.
            failPair.set(true);
            int before = bondEvents.size();
            assertTrue(gatt.readCharacteristic(fff1));
            awaitMain(() -> callback.readStatuses.size() == 3 && bondEvents.size() >= before + 2, 5000);
            assertEquals(257, (int) callback.readStatuses.get(2));
            assertArrayEquals(new byte[0], callback.readValues.get(2));
            assertEquals(2, pairRequests.get());
            assertEquals(android.bluetooth.BluetoothDevice.BOND_NONE, device.getBondState());
            assertFalse(adapter.getBondedDevices().contains(device));
            List<String> tail = new ArrayList<>(bondEvents.subList(before, bondEvents.size()));
            assertEquals(List.of("11<12@" + ADDRESS, "10<11@" + ADDRESS), tail);

            // The link survived all failures and pair retries.
            assertEquals(BluetoothProfile.STATE_CONNECTED, gatt.getConnectionState(device));
            assertTrue(adapter.isEnabled());
            assertTrue("handler errors: " + server.handlerErrors, server.handlerErrors.isEmpty());
        } finally {
            BridgeBle.unregisterReceiver(app, bondReceiver);
            pumpMain();
        }
    }

    // ------------------------------------------------------------------ request timeout at BridgeBle level

    @Test public void requestTimeoutFailsOnlyTheGattOperationAndKeepsLinkAndSessionAlive() throws Exception {
        AtomicInteger heldReads = new AtomicInteger();
        List<JSONObject> readRequests = new CopyOnWriteArrayList<>();
        server.onText((request, webSocket) -> {
            String op = request.optString("op");
            try {
                if ("connect".equals(op)) {
                    reply(webSocket, request, connectFields());
                } else if ("discover".equals(op)) {
                    reply(webSocket, request, discoverResult());
                } else if ("read".equals(op)) {
                    // Hold the first two reads (never reply) so both hit the 8 s per-request timeout.
                    if (heldReads.getAndIncrement() < 2) { readRequests.add(request); return; }
                    reply(webSocket, request, new JSONObject().put("value", b64(0x07)));
                } else if ("disconnect".equals(op)) {
                    reply(webSocket, request, null);
                } else {
                    reply(webSocket, request, null);
                }
            } catch (Exception error) { throw new RuntimeException(error); }
        });

        RecordingCallback callback = new RecordingCallback();
        BridgeBle.Gatt gatt = connectAndDiscover(callback);
        BluetoothGattCharacteristic fff3 = gatt.getService(SERVICE_FFF0).getCharacteristic(CHAR_FFF3);
        BluetoothGattCharacteristic battery = gatt.getService(SERVICE_BATTERY).getCharacteristic(CHAR_BATTERY);
        assertTrue(gatt.readCharacteristic(fff3));
        assertTrue(gatt.readCharacteristic(battery));
        awaitMain(() -> readRequests.size() == 2, 5000);
        // Robolectric's fake clock is frozen while real time passes: nothing has timed out yet.
        advanceMain(7900);
        assertTrue(callback.readStatuses.isEmpty());
        assertEquals(BluetoothProfile.STATE_CONNECTED, gatt.getConnectionState(device));
        assertEquals(BridgeBle.Gatt.GATT_SUCCESS, callback.connectedStatus);

        advanceMain(200); // both pending reads pass 8000 ms
        awaitMain(() -> callback.readStatuses.size() == 2, 5000);
        assertEquals(257, (int) callback.readStatuses.get(0));
        assertEquals(257, (int) callback.readStatuses.get(1));
        assertEquals(2, callback.readValues.size());
        assertArrayEquals(new byte[0], callback.readValues.get(0));
        assertArrayEquals(new byte[0], callback.readValues.get(1));

        // Timeout must NOT close the shared session or tear down the GATT link.
        assertTrue("session must remain open after a request timeout", adapter.isEnabled());
        assertFalse(server.requests.stream().anyMatch((request) -> "disconnect".equals(request.optString("op"))));
        assertEquals(BluetoothProfile.STATE_CONNECTED, gatt.getConnectionState(device));
        assertEquals(BluetoothProfile.STATE_CONNECTED, manager.getConnectionState(device, BluetoothProfile.GATT));
        assertTrue(manager.getConnectedDevices(BluetoothProfile.GATT).contains(device));
        assertEquals(1, callback.connectionUpdates);
        assertTrue(callback.events.contains("connected"));
        assertFalse(callback.events.contains("disconnected"));

        // A late reply for a timed-out id is ignored; new GATT operations on the same link succeed.
        pumpMain();
        try { Thread.sleep(80); } catch (InterruptedException interrupted) { Thread.currentThread().interrupt(); }
        pumpMain();
        assertEquals(2, callback.readStatuses.size());
        assertTrue(gatt.readCharacteristic(fff3));
        awaitMain(() -> callback.readStatuses.size() == 3, 5000);
        assertEquals(BridgeBle.Gatt.GATT_SUCCESS, (int) callback.readStatuses.get(2));
        assertArrayEquals(bytes(0x07), callback.readValues.get(2));
        assertEquals(BluetoothProfile.STATE_CONNECTED, gatt.getConnectionState(device));
        assertTrue(adapter.isEnabled());
        assertTrue("handler errors: " + server.handlerErrors, server.handlerErrors.isEmpty());
    }
}
