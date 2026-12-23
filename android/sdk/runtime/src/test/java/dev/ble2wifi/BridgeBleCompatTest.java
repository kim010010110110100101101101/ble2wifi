package dev.ble2wifi;

import static dev.ble2wifi.TestSupport.resetBridge;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.BluetoothStatusCodes;
import android.content.Context;
import android.os.ParcelUuid;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.time.Duration;
import java.util.UUID;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

/**
 * android-35 API-surface compatibility tests for the classes the Hook remaps to BridgeBle$*.
 * Covers Adapter.setName/getDiscoverableTimeout/LE Audio/profile proxies, clear
 * UnsupportedOperationException failures for APIs the BLE GATT mock cannot emulate, and parity
 * of the public ScanRecord/Scanner/ScanCallback constants with android.jar.
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public final class BridgeBleCompatTest {
    private Context app;
    private BridgeBle.Adapter adapter;
    private BridgeBle.Manager manager;

    @Before public void setUp() {
        resetBridge();
        app = RuntimeEnvironment.getApplication();
        manager = BridgeBle.getSystemService(app, BridgeBle.Manager.class);
        adapter = manager.getAdapter();
        assertNotNull(manager);
        assertNotNull(adapter);
    }

    @After public void tearDown() { resetBridge(); }

    private static void assertUnsupported(String expectedMethod, Runnable action) {
        UnsupportedOperationException error = assertThrows(UnsupportedOperationException.class, action::run);
        assertTrue("message should name " + expectedMethod + ", was: " + error.getMessage(),
            error.getMessage() != null && error.getMessage().contains(expectedMethod));
        assertTrue("message should identify the mock, was: " + error.getMessage(),
            error.getMessage().contains("BLE2WiFi mock"));
    }

    @Test public void adapterLocalNameAndDiscoverableTimeoutMatchAndroidContract() {
        assertEquals("BLE2WiFi Mock", adapter.getName());
        assertEquals("02:00:00:00:00:00", adapter.getAddress());
        assertFalse("disabled adapter rejects setName", adapter.setName("Before Session"));
        assertEquals("BLE2WiFi Mock", adapter.getName());
        assertEquals(Duration.ZERO, adapter.getDiscoverableTimeout());
        assertEquals(BridgeBle.Adapter.SCAN_MODE_CONNECTABLE, adapter.getScanMode());
        assertFalse(adapter.isEnabled());
        assertNull(adapter.getBluetoothLeScanner());

        // configure() alone opens the mock session (wss needs no cleartext policy or live server).
        BridgeBle.configure("wss://example.invalid/ble", null, false);
        assertTrue(adapter.isEnabled());
        assertNotNull(adapter.getBluetoothLeScanner());
        assertFalse(adapter.setName(null));
        assertTrue(adapter.setName("BLE2WiFi Review"));
        assertEquals("BLE2WiFi Review", adapter.getName());
        assertEquals(Duration.ZERO, adapter.getDiscoverableTimeout());
        assertTrue(adapter.setName("")); // empty name is a valid platform value
        assertEquals("", adapter.getName());
        assertTrue(adapter.setName("BLE2WiFi Mock"));
    }

    @Test public void leAudioAndProfileProxyReportUnsupportedWithoutThrowing() {
        assertEquals(BluetoothStatusCodes.FEATURE_NOT_SUPPORTED, adapter.isLeAudioSupported());
        assertEquals(BluetoothStatusCodes.FEATURE_NOT_SUPPORTED, adapter.isLeAudioBroadcastSourceSupported());
        assertEquals(BluetoothStatusCodes.FEATURE_NOT_SUPPORTED, adapter.isLeAudioBroadcastAssistantSupported());
        final int[] listenerCalls = { 0 };
        BluetoothProfile.ServiceListener listener = new BluetoothProfile.ServiceListener() {
            @Override public void onServiceConnected(int profile, BluetoothProfile proxy) { listenerCalls[0]++; }
            @Override public void onServiceDisconnected(int profile) { listenerCalls[0]++; }
        };
        assertFalse(adapter.getProfileProxy(app, listener, BluetoothProfile.GATT));
        assertEquals(0, listenerCalls[0]);
        adapter.closeProfileProxy(BluetoothProfile.GATT, null); // no-op, must not throw
        assertEquals(0, listenerCalls[0]);
    }

    @Test public void unsupportedClassicAndLegacyApisThrowClearUnsupportedOperationException() {
        BridgeBle.Device device = adapter.getRemoteDevice("02:00:00:00:00:B1");
        UUID uuid = UUID.fromString("00001101-0000-1000-8000-00805f9b34fb");
        assertUnsupported("listenUsingRfcommWithServiceRecord", () -> adapter.listenUsingRfcommWithServiceRecord("svc", uuid));
        assertUnsupported("listenUsingInsecureRfcommWithServiceRecord", () -> adapter.listenUsingInsecureRfcommWithServiceRecord("svc", uuid));
        assertUnsupported("listenUsingL2capChannel", adapter::listenUsingL2capChannel);
        assertUnsupported("listenUsingInsecureL2capChannel", adapter::listenUsingInsecureL2capChannel);
        assertUnsupported("startLeScan", () -> adapter.startLeScan((BluetoothAdapter.LeScanCallback) null));
        assertUnsupported("startLeScan", () -> adapter.startLeScan(new UUID[] { uuid }, null));
        adapter.stopLeScan(null); // nothing can have been started: safe no-op
        assertUnsupported("createRfcommSocketToServiceRecord", () -> device.createRfcommSocketToServiceRecord(uuid));
        assertUnsupported("createInsecureRfcommSocketToServiceRecord", () -> device.createInsecureRfcommSocketToServiceRecord(uuid));
        assertUnsupported("createL2capChannel", () -> device.createL2capChannel(1));
        assertUnsupported("createInsecureL2capChannel", () -> device.createInsecureL2capChannel(1));
        assertUnsupported("openGattServer", () -> manager.openGattServer(app, null));
    }

    @Test public void scanRecordAndScanCallbackConstantsMatchAndroid35() throws Exception {
        int checked = 0;
        for (Field androidField : android.bluetooth.le.ScanRecord.class.getFields()) {
            if (!androidField.getName().startsWith("DATA_TYPE_")) continue;
            Field bridgeField = BridgeBle.ScanRecord.class.getField(androidField.getName());
            assertTrue(Modifier.isStatic(bridgeField.getModifiers()));
            assertEquals(androidField.getName(), androidField.getInt(null), bridgeField.getInt(null));
            checked++;
        }
        assertTrue("expected the full android-35 DATA_TYPE_* set, checked " + checked, checked >= 45);
        assertEquals(android.bluetooth.le.ScanCallback.SCAN_FAILED_ALREADY_STARTED, BridgeBle.ScanCallback.SCAN_FAILED_ALREADY_STARTED);
        assertEquals(2, BridgeBle.ScanCallback.SCAN_FAILED_APPLICATION_REGISTRATION_FAILED);
        assertEquals(3, BridgeBle.ScanCallback.SCAN_FAILED_INTERNAL_ERROR);
        assertEquals(4, BridgeBle.ScanCallback.SCAN_FAILED_FEATURE_UNSUPPORTED);
        assertEquals(5, BridgeBle.ScanCallback.SCAN_FAILED_OUT_OF_HARDWARE_RESOURCES);
        assertEquals(6, BridgeBle.ScanCallback.SCAN_FAILED_SCANNING_TOO_FREQUENTLY);
        assertEquals(android.bluetooth.le.BluetoothLeScanner.EXTRA_CALLBACK_TYPE, BridgeBle.Scanner.EXTRA_CALLBACK_TYPE);
        assertEquals(android.bluetooth.le.BluetoothLeScanner.EXTRA_ERROR_CODE, BridgeBle.Scanner.EXTRA_ERROR_CODE);
        assertEquals(android.bluetooth.le.BluetoothLeScanner.EXTRA_LIST_SCAN_RESULT, BridgeBle.Scanner.EXTRA_LIST_SCAN_RESULT);
        assertEquals("android.bluetooth.le.extra.CALLBACK_TYPE", BridgeBle.Scanner.EXTRA_CALLBACK_TYPE);
    }

    @Test public void hookRemappedSurfaceDeclaresTheCompatMethodsAppsCall() throws Exception {
        // These are the review-reported missing methods; each must exist on the BridgeBle class the
        // Hook substitutes, with the exact android-35 descriptor (script android-api-diff.mjs checks all).
        assertEquals(byte[].class, BridgeBle.ScanRecord.class.getMethod("getBytes").getReturnType());
        assertEquals(java.util.Map.class, BridgeBle.ScanRecord.class.getMethod("getAdvertisingDataMap").getReturnType());
        assertEquals(int.class, BridgeBle.ScanRecord.class.getMethod("getAdvertiseFlags").getReturnType());
        assertEquals(java.util.List.class, BridgeBle.ScanRecord.class.getMethod("getServiceSolicitationUuids").getReturnType());
        Method setName = BridgeBle.Adapter.class.getMethod("setName", String.class);
        assertEquals(boolean.class, setName.getReturnType());
        Method timeout = BridgeBle.Adapter.class.getMethod("getDiscoverableTimeout");
        assertEquals(Duration.class, timeout.getReturnType());
        // Spot-check that android.jar itself has the same shapes.
        assertEquals(byte[].class, Class.forName("android.bluetooth.le.ScanRecord").getMethod("getBytes").getReturnType());
        assertEquals(timeout.getReturnType(), BluetoothAdapter.class.getMethod("getDiscoverableTimeout").getReturnType());
        // Extras that stay mock-only extensions.
        assertEquals(int.class, BridgeBle.ScanRecord.class.getMethod("getAppearance").getReturnType());
        assertEquals(byte[].class, BridgeBle.ScanRecord.class.getMethod("getRawManufacturerData").getReturnType());
    }
}
