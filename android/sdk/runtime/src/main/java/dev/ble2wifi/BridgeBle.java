package dev.ble2wifi;

import static dev.ble2wifi.BridgeSocket.fields;

import android.annotation.SuppressLint;
import android.app.PendingIntent;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothClass;
import android.bluetooth.BluetoothGattServer;
import android.bluetooth.BluetoothGattServerCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.BluetoothServerSocket;
import android.bluetooth.BluetoothSocket;
import android.bluetooth.BluetoothStatusCodes;
import android.bluetooth.le.BluetoothLeAdvertiser;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanSettings;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.Parcel;
import android.os.ParcelUuid;
import android.os.Parcelable;
import android.os.SystemClock;
import android.security.NetworkSecurityPolicy;
import android.util.Base64;
import android.util.SparseArray;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import okhttp3.Request;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

public final class BridgeBle {
    private static final int SUCCESS = 0;
    private static final int FAILURE = 257;
    @SuppressLint("InlinedApi")
    private static final int WRITE_ERROR = BluetoothStatusCodes.ERROR_UNKNOWN;
    private static final UUID CCCD = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");
    private static final int DEFAULT_WRITE_LIMIT = 512;
    private static final String NOT_PAIRED = "Link is not paired";
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final Adapter ADAPTER = new Adapter();
    private static final Manager MANAGER = new Manager();
    private static volatile Session configured;
    /** Application context captured from getSystemService/connectGatt/configure(Context,...). */
    private static volatile Context appContext;
    // Android 14+ refuses app-originated protected broadcasts such as
    // android.bluetooth.device.action.BOND_STATE_CHANGED. When that happens BridgeBle sends
    // these app-private actions instead, and BridgeBle.registerReceiver() (called by the Hook
    // for app registerReceiver() calls) translates them back to the standard action + extras.
    private static final String BOND_PROXY_ACTION = "dev.ble2wifi.action.BOND_STATE_CHANGED";
    private static final String UUID_PROXY_ACTION = "dev.ble2wifi.action.UUID";
    private static final Map<String, String> PROXY_ACTIONS = Map.of(
        BOND_PROXY_ACTION, Device.ACTION_BOND_STATE_CHANGED,
        UUID_PROXY_ACTION, Device.ACTION_UUID);
    private static final Object PROXY_LOCK = new Object();
    private static final Map<BroadcastReceiver, List<BroadcastReceiver>> PROXIES = new IdentityHashMap<>();

    private BridgeBle() {}

    public static void configure(Context context, String url, String bearerToken, boolean allowInsecure) {
        rememberContext(context);
        configure(url, bearerToken, allowInsecure);
    }

    private static void rememberContext(Context context) {
        if (context == null) return;
        Context application = context.getApplicationContext();
        appContext = application != null ? application : context;
    }

    public static void configure(String url, String bearerToken, boolean allowInsecure) {
        if (Looper.myLooper() != Looper.getMainLooper()) throw new IllegalStateException("Configure BLE2WiFi on the main thread");
        Objects.requireNonNull(url);
        if (!(url.regionMatches(true, 0, "wss://", 0, 6) ||
              (allowInsecure && url.regionMatches(true, 0, "ws://", 0, 5)))) {
            throw new IllegalArgumentException("Expected a wss endpoint (ws requires allowInsecure)");
        }
        Request.Builder request = new Request.Builder().url(url);
        if (bearerToken != null) request.header("Authorization", "Bearer " + bearerToken);
        Request endpoint = request.build();
        if (!endpoint.url().username().isEmpty() || !endpoint.url().password().isEmpty() || endpoint.url().fragment() != null) {
            throw new IllegalArgumentException("Invalid WebSocket endpoint");
        }
        if ("ws".equals(endpoint.url().scheme()) &&
            !NetworkSecurityPolicy.getInstance().isCleartextTrafficPermitted(endpoint.url().host())) {
            throw new IllegalArgumentException("Cleartext ws:// is blocked by the host app. Add "
                + "android:usesCleartextTraffic=\"true\" (or a debug network security config) to the Debug manifest, "
                + "or use wss://");
        }
        Session old = configured;
        configured = new Session(endpoint);
        if (old != null) old.socket.close();
    }

    public static <Service> Service getSystemService(Context context, Class<Service> type) {
        Objects.requireNonNull(context);
        rememberContext(context);
        return type == Manager.class ? type.cast(MANAGER) : context.getSystemService(type);
    }

    /**
     * Hook replacements for Context.registerReceiver(...). The receiver is registered exactly as
     * the app asked; when the filter listens for a Bluetooth device broadcast we may emit
     * (ACTION_BOND_STATE_CHANGED / ACTION_UUID), an extra proxy receiver is registered for the
     * app-private action used when Android 14+ rejects the protected broadcast.
     */
    public static Intent registerReceiver(Context context, BroadcastReceiver receiver, IntentFilter filter) {
        Intent sticky = context.registerReceiver(receiver, filter);
        registerProxy(context, receiver, filter, null);
        return sticky;
    }

    public static Intent registerReceiver(Context context, BroadcastReceiver receiver, IntentFilter filter, int flags) {
        Intent sticky = context.registerReceiver(receiver, filter, flags);
        registerProxy(context, receiver, filter, null);
        return sticky;
    }

    public static Intent registerReceiver(Context context, BroadcastReceiver receiver, IntentFilter filter,
                                          String broadcastPermission, Handler scheduler) {
        Intent sticky = context.registerReceiver(receiver, filter, broadcastPermission, scheduler);
        registerProxy(context, receiver, filter, scheduler);
        return sticky;
    }

    public static Intent registerReceiver(Context context, BroadcastReceiver receiver, IntentFilter filter,
                                          String broadcastPermission, Handler scheduler, int flags) {
        Intent sticky = context.registerReceiver(receiver, filter, broadcastPermission, scheduler, flags);
        registerProxy(context, receiver, filter, scheduler);
        return sticky;
    }

    public static void unregisterReceiver(Context context, BroadcastReceiver receiver) {
        if (context == null || receiver == null) return;
        List<BroadcastReceiver> proxies;
        synchronized (PROXY_LOCK) { proxies = PROXIES.remove(receiver); }
        if (proxies != null) for (BroadcastReceiver proxy : proxies) {
            try { context.unregisterReceiver(proxy); } catch (IllegalArgumentException ignored) {}
        }
        context.unregisterReceiver(receiver);
    }

    private static void registerProxy(Context context, BroadcastReceiver receiver, IntentFilter filter, Handler scheduler) {
        if (context == null || receiver == null || filter == null) return;
        IntentFilter proxyFilter = new IntentFilter();
        for (Map.Entry<String, String> entry : PROXY_ACTIONS.entrySet()) {
            if (filter.hasAction(entry.getValue())) proxyFilter.addAction(entry.getKey());
        }
        if (proxyFilter.countActions() == 0) return;
        BroadcastReceiver proxy = new BroadcastReceiver() {
            @Override public void onReceive(Context source, Intent intent) {
                String action = intent == null ? null : intent.getAction();
                String standard = action == null ? null : PROXY_ACTIONS.get(action);
                if (standard == null) return;
                Intent translated = new Intent(intent);
                translated.setAction(standard);
                receiver.onReceive(source, translated);
            }
        };
        if (Build.VERSION.SDK_INT >= 33) {
            if (scheduler != null) context.registerReceiver(proxy, proxyFilter, null, scheduler, Context.RECEIVER_NOT_EXPORTED);
            else context.registerReceiver(proxy, proxyFilter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            if (scheduler != null) context.registerReceiver(proxy, proxyFilter, null, scheduler);
            else context.registerReceiver(proxy, proxyFilter);
        }
        synchronized (PROXY_LOCK) {
            PROXIES.computeIfAbsent(receiver, key -> new ArrayList<>()).add(proxy);
        }
    }

    private static final class Session {
        final BridgeSocket socket;
        final Map<String, Gatt> links = new LinkedHashMap<>();
        final Map<String, Integer> bonds = new ConcurrentHashMap<>();
        final Set<String> pendingBonds = ConcurrentHashMap.newKeySet();
        final Map<String, Device> known = new ConcurrentHashMap<>();
        Scan scan;

        Session(Request endpoint) { socket = new BridgeSocket(MAIN, endpoint, this::event); }

        int bondState(String address) {
            Integer state = bonds.get(address);
            return state == null ? Device.BOND_NONE : state;
        }

        boolean requestBond(String address) {
            if (socket.isClosed()) return false;
            if (bondState(address) == Device.BOND_BONDED) return true;
            Gatt link = null;
            for (Gatt candidate : links.values()) {
                if (candidate.device.address.equals(address) && candidate.connected) { link = candidate; break; }
            }
            if (link == null) {
                pendingBonds.add(address);
                setBond(address, Device.BOND_BONDING);
                return true;
            }
            setBond(address, Device.BOND_BONDING);
            link.bond();
            return true;
        }

        /** Updates the mock bond state and emits ACTION_BOND_STATE_CHANGED on an actual transition. */
        void setBond(String address, int state) {
            Integer previous = bonds.put(address, state);
            int from = previous == null ? Device.BOND_NONE : previous;
            if (from == state) return;
            Device device = known.get(address);
            if (device == null) {
                for (Gatt link : links.values()) {
                    if (link.device.address.equals(address)) { device = link.device; break; }
                }
            }
            if (device == null) device = new Device(address, null);
            broadcast(device, state, from);
        }

        void broadcast(Device device, int state, int previous) {
            Context context = appContext;
            if (context == null) return;
            Intent intent = new Intent(Device.ACTION_BOND_STATE_CHANGED);
            intent.putExtra(Device.EXTRA_DEVICE, (Parcelable) device);
            intent.putExtra(Device.EXTRA_BOND_STATE, state);
            intent.putExtra(Device.EXTRA_PREVIOUS_BOND_STATE, previous);
            deliver(context, intent);
        }

        /**
         * Sends a device broadcast through the platform. Android 14+ throws SecurityException for
         * app-originated protected broadcasts (such as ACTION_BOND_STATE_CHANGED); in that case
         * send an app-private proxy action instead, which BridgeBle.registerReceiver() translates
         * back to the standard action for receivers registered by instrumented app code.
         */
        void deliver(Context context, Intent intent) {
            intent.setPackage(context.getPackageName());
            try {
                context.sendBroadcast(intent);
            } catch (SecurityException blocked) {
                String proxy = null;
                for (Map.Entry<String, String> entry : PROXY_ACTIONS.entrySet()) {
                    if (entry.getValue().equals(intent.getAction())) { proxy = entry.getKey(); break; }
                }
                if (proxy == null) throw blocked;
                Intent local = new Intent(intent);
                local.setAction(proxy);
                context.sendBroadcast(local);
            }
        }

        void stopScan() {
            Scan old = scan;
            scan = null;
            if (old != null) socket.request("scan.stop", fields("scanId", old.id()), result -> {});
        }

        void event(JSONObject frame) {
            if (frame == null) {
                Scan old = scan;
                scan = null;
                if (old != null) old.callback().onScanFailed(ScanCallback.SCAN_FAILED_INTERNAL_ERROR);
                for (Gatt link : new ArrayList<>(links.values())) link.end(FAILURE, true);
                return;
            }
            String type = frame.optString("event");
            if ("scan.result".equals(type)) {
                Scan current = scan;
                if (current == null || !current.id().equals(frame.optString("scanId"))) return;
                String address = frame.optString("address");
                if (!Adapter.checkBluetoothAddress(address)) return;
                Device device = new Device(address, frame.optString("name", null));
                device.rssi = frame.optInt("rssi", -127);
                known.put(address, device);
                ScanRecord record = ScanRecord.parse(frame);
                if (!current.filters().isEmpty() && current.filters().stream().noneMatch(filter -> matches(filter, device, record))) return;
                current.callback().onScanResult(ScanSettings.CALLBACK_TYPE_ALL_MATCHES,
                    new ScanResult(device, frame.optInt("rssi", -127), record));
                return;
            }
            Gatt link = links.get(frame.optString("connectionId"));
            if (link == null) return;
            if ("notification".equals(type)) link.notify(frame);
            else if ("disconnected".equals(type)) link.end(FAILURE, true);
        }
    }

    public static final class Manager {
        private Manager() {}
        public Adapter getAdapter() { return ADAPTER; }

        public int getConnectionState(Device device, int profile) {
            if (device == null || profile != BluetoothProfile.GATT || configured == null) return BluetoothProfile.STATE_DISCONNECTED;
            for (Gatt link : configured.links.values()) {
                if (link.connected && link.device.address.equals(device.address)) return BluetoothProfile.STATE_CONNECTED;
            }
            return BluetoothProfile.STATE_DISCONNECTED;
        }

        public List<Device> getConnectedDevices(int profile) {
            List<Device> devices = new ArrayList<>();
            if (profile != BluetoothProfile.GATT || configured == null) return devices;
            for (Gatt link : configured.links.values()) if (link.connected) devices.add(link.device);
            return devices;
        }

        public List<Device> getDevicesMatchingConnectionStates(int profile, int[] states) {
            List<Device> matched = new ArrayList<>();
            if (profile != BluetoothProfile.GATT || states == null || configured == null) return matched;
            for (Gatt link : configured.links.values()) {
                if (!link.connected) continue;
                for (int state : states) {
                    if (state == BluetoothProfile.STATE_CONNECTED) { matched.add(link.device); break; }
                }
            }
            return matched;
        }

        /** The mock exposes BLE central (GATT client) roles only; there is no GATT server. */
        public BluetoothGattServer openGattServer(Context context, BluetoothGattServerCallback callback) {
            throw new UnsupportedOperationException(
                "BLE2WiFi mock: BluetoothManager.openGattServer is not supported (the mock only emulates a BLE central / GATT client)");
        }
    }

    public static final class Adapter {
        public static final int STATE_ON = 12;
        public static final int STATE_OFF = 10;
        public static final int STATE_TURNING_ON = 11;
        public static final int STATE_TURNING_OFF = 13;
        public static final int ERROR = Integer.MIN_VALUE;
        public static final int STATE_DISCONNECTED = 0;
        public static final int STATE_CONNECTING = 1;
        public static final int STATE_CONNECTED = 2;
        public static final int STATE_DISCONNECTING = 3;
        public static final int SCAN_MODE_NONE = 20;
        public static final int SCAN_MODE_CONNECTABLE = 21;
        public static final int SCAN_MODE_CONNECTABLE_DISCOVERABLE = 23;
        public static final String ACTION_STATE_CHANGED = "android.bluetooth.adapter.action.STATE_CHANGED";
        public static final String ACTION_CONNECTION_STATE_CHANGED = "android.bluetooth.adapter.action.CONNECTION_STATE_CHANGED";
        public static final String ACTION_DISCOVERY_STARTED = "android.bluetooth.adapter.action.DISCOVERY_STARTED";
        public static final String ACTION_DISCOVERY_FINISHED = "android.bluetooth.adapter.action.DISCOVERY_FINISHED";
        public static final String ACTION_SCAN_MODE_CHANGED = "android.bluetooth.adapter.action.SCAN_MODE_CHANGED";
        public static final String ACTION_LOCAL_NAME_CHANGED = "android.bluetooth.adapter.action.LOCAL_NAME_CHANGED";
        public static final String ACTION_REQUEST_ENABLE = "android.bluetooth.adapter.action.REQUEST_ENABLE";
        public static final String ACTION_REQUEST_DISCOVERABLE = "android.bluetooth.adapter.action.REQUEST_DISCOVERABLE";
        public static final String EXTRA_STATE = "android.bluetooth.adapter.extra.STATE";
        public static final String EXTRA_PREVIOUS_STATE = "android.bluetooth.adapter.extra.PREVIOUS_STATE";
        public static final String EXTRA_CONNECTION_STATE = "android.bluetooth.adapter.extra.CONNECTION_STATE";
        public static final String EXTRA_PREVIOUS_CONNECTION_STATE = "android.bluetooth.adapter.extra.PREVIOUS_CONNECTION_STATE";
        public static final String EXTRA_SCAN_MODE = "android.bluetooth.adapter.extra.SCAN_MODE";
        public static final String EXTRA_PREVIOUS_SCAN_MODE = "android.bluetooth.adapter.extra.PREVIOUS_SCAN_MODE";
        public static final String EXTRA_LOCAL_NAME = "android.bluetooth.adapter.extra.LOCAL_NAME";
        public static final String EXTRA_DISCOVERABLE_DURATION = "android.bluetooth.adapter.extra.DISCOVERABLE_DURATION";
        private static final String MOCK_ADDRESS = "02:00:00:00:00:00";
        private static final String MOCK_NAME = "BLE2WiFi Mock";

        private final Scanner scanner = new Scanner();
        private volatile String localName = MOCK_NAME;
        private Adapter() {}
        public static Adapter getDefaultAdapter() { return ADAPTER; }
        public boolean isEnabled() {
            Session session = configured;
            return session != null && !session.socket.isClosed();
        }
        public int getState() { return isEnabled() ? STATE_ON : STATE_OFF; }
        public Scanner getBluetoothLeScanner() { return isEnabled() ? scanner : null; }
        public Device getRemoteDevice(String address) {
            if (!checkBluetoothAddress(address)) throw new IllegalArgumentException("Invalid Bluetooth address");
            Device device = new Device(address, null);
            Session session = configured;
            if (session != null) session.known.putIfAbsent(address, device);
            return device;
        }
        /** Network byte order (MSB first), matching android.bluetooth.BluetoothAdapter. */
        public Device getRemoteDevice(byte[] address) {
            if (address == null || address.length != 6) throw new IllegalArgumentException("Bluetooth address must have 6 bytes");
            return getRemoteDevice(String.format(Locale.ROOT, "%02X:%02X:%02X:%02X:%02X:%02X",
                address[0], address[1], address[2], address[3], address[4], address[5]));
        }
        public Device getRemoteLeDevice(String address, int addressType) { return getRemoteDevice(address); }
        public String getAddress() { return MOCK_ADDRESS; }
        public String getName() { return localName; }

        /**
         * Mock local name: updates what {@link #getName()} returns while the mock adapter is
         * enabled. No ACTION_LOCAL_NAME_CHANGED broadcast is emitted (the platform action is a
         * protected broadcast). Returns false for a null name or while disabled.
         */
        public boolean setName(String name) {
            if (name == null || !isEnabled()) return false;
            localName = name;
            return true;
        }

        /** The mock adapter is always SCAN_MODE_CONNECTABLE (never discoverable), so the timeout is zero. */
        public Duration getDiscoverableTimeout() { return Duration.ZERO; }

        /** LE Audio is not simulated; returns BluetoothStatusCodes.FEATURE_NOT_SUPPORTED. */
        public int isLeAudioSupported() { return BluetoothStatusCodes.FEATURE_NOT_SUPPORTED; }

        /** LE Audio broadcast source is not simulated; returns BluetoothStatusCodes.FEATURE_NOT_SUPPORTED. */
        public int isLeAudioBroadcastSourceSupported() { return BluetoothStatusCodes.FEATURE_NOT_SUPPORTED; }

        /** LE Audio broadcast assistant is not simulated; returns BluetoothStatusCodes.FEATURE_NOT_SUPPORTED. */
        public int isLeAudioBroadcastAssistantSupported() { return BluetoothStatusCodes.FEATURE_NOT_SUPPORTED; }

        /** No BluetoothProfile proxies are simulated; returns false without invoking the listener. */
        public boolean getProfileProxy(Context context, BluetoothProfile.ServiceListener listener, int profile) { return false; }

        /** No BluetoothProfile proxies are simulated; no-op. */
        public void closeProfileProxy(int profile, BluetoothProfile proxy) {}

        /** Classic RFCOMM server sockets are not simulated; throws UnsupportedOperationException. */
        public BluetoothServerSocket listenUsingRfcommWithServiceRecord(String name, UUID uuid) {
            throw unsupported("BluetoothAdapter.listenUsingRfcommWithServiceRecord");
        }

        /** Classic RFCOMM server sockets are not simulated; throws UnsupportedOperationException. */
        public BluetoothServerSocket listenUsingInsecureRfcommWithServiceRecord(String name, UUID uuid) {
            throw unsupported("BluetoothAdapter.listenUsingInsecureRfcommWithServiceRecord");
        }

        /** Classic L2CAP server sockets are not simulated; throws UnsupportedOperationException. */
        public BluetoothServerSocket listenUsingL2capChannel() {
            throw unsupported("BluetoothAdapter.listenUsingL2capChannel");
        }

        /** Classic L2CAP server sockets are not simulated; throws UnsupportedOperationException. */
        public BluetoothServerSocket listenUsingInsecureL2capChannel() {
            throw unsupported("BluetoothAdapter.listenUsingInsecureL2capChannel");
        }

        /**
         * Deprecated platform scan API: its android.jar LeScanCallback type is not bridged, so
         * this cannot deliver mock scan results. Throws instead of silently returning false.
         */
        public boolean startLeScan(BluetoothAdapter.LeScanCallback callback) {
            throw unsupported("BluetoothAdapter.startLeScan; use getBluetoothLeScanner().startScan(...) instead");
        }

        /** Deprecated platform scan API; see {@link #startLeScan(BluetoothAdapter.LeScanCallback)}. */
        public boolean startLeScan(UUID[] serviceUuids, BluetoothAdapter.LeScanCallback callback) {
            throw unsupported("BluetoothAdapter.startLeScan; use getBluetoothLeScanner().startScan(...) instead");
        }

        /** Nothing can be started through the unsupported legacy startLeScan, so stopping is a no-op. */
        public void stopLeScan(BluetoothAdapter.LeScanCallback callback) {}

        /** Builds the clear runtime failure used for API that the BLE GATT mock cannot emulate. */
        private static UnsupportedOperationException unsupported(String method) {
            return new UnsupportedOperationException("BLE2WiFi mock: " + method + " is not supported by the Android mock runtime");
        }
        public int getScanMode() { return SCAN_MODE_CONNECTABLE; }
        public boolean startDiscovery() { return false; }
        public boolean cancelDiscovery() { return true; }
        public boolean isDiscovering() { return false; }
        public boolean enable() { return isEnabled(); }
        public boolean disable() { return false; }
        public boolean isMultipleAdvertisementSupported() { return false; }
        public boolean isOffloadedFilteringSupported() { return false; }
        public boolean isOffloadedScanBatchingSupported() { return false; }
        public boolean isLe2MPhySupported() { return true; }
        public boolean isLeCodedPhySupported() { return false; }
        public boolean isLeExtendedAdvertisingSupported() { return false; }
        public boolean isLePeriodicAdvertisingSupported() { return false; }
        public int getLeMaximumAdvertisingDataLength() { return 31; }
        public int getMaxConnectedAudioDevices() { return 1; }
        public BluetoothLeAdvertiser getBluetoothLeAdvertiser() { return null; }
        public int getProfileConnectionState(int profile) { return BluetoothProfile.STATE_DISCONNECTED; }
        public Set<Device> getBondedDevices() {
            Session session = configured;
            Set<Device> bonded = new LinkedHashSet<>();
            if (session == null) return bonded;
            for (Map.Entry<String, Integer> entry : session.bonds.entrySet()) {
                if (entry.getValue() != Device.BOND_BONDED) continue;
                Device device = session.known.get(entry.getKey());
                bonded.add(device != null ? device : new Device(entry.getKey(), null));
            }
            return bonded;
        }
        public static boolean checkBluetoothAddress(String address) { return address != null && address.matches("[0-9A-F]{2}(:[0-9A-F]{2}){5}"); }
    }

    public static final class Device implements Parcelable {
        public static final int TRANSPORT_AUTO = 0;
        public static final int TRANSPORT_BREDR = 1;
        public static final int TRANSPORT_LE = 2;
        public static final int BOND_NONE = 10;
        public static final int BOND_BONDING = 11;
        public static final int BOND_BONDED = 12;
        public static final int DEVICE_TYPE_UNKNOWN = 0;
        public static final int DEVICE_TYPE_CLASSIC = 1;
        public static final int DEVICE_TYPE_LE = 2;
        public static final int DEVICE_TYPE_DUAL = 3;
        public static final int ADDRESS_TYPE_PUBLIC = 0;
        public static final int ADDRESS_TYPE_RANDOM = 1;
        public static final int ADDRESS_TYPE_ANONYMOUS = 255;
        public static final int ADDRESS_TYPE_UNKNOWN = 65535;
        public static final int ERROR = Integer.MIN_VALUE;
        public static final int PHY_LE_1M = 1;
        public static final int PHY_LE_2M = 2;
        public static final int PHY_LE_CODED = 3;
        public static final int PHY_LE_1M_MASK = 1;
        public static final int PHY_LE_2M_MASK = 2;
        public static final int PHY_LE_CODED_MASK = 4;
        public static final int PHY_OPTION_NO_PREFERRED = 0;
        public static final int PHY_OPTION_S2 = 1;
        public static final int PHY_OPTION_S8 = 2;
        public static final String ACTION_BOND_STATE_CHANGED = "android.bluetooth.device.action.BOND_STATE_CHANGED";
        public static final String ACTION_UUID = "android.bluetooth.device.action.UUID";
        public static final String ACTION_NAME_CHANGED = "android.bluetooth.device.action.NAME_CHANGED";
        public static final String ACTION_ALIAS_CHANGED = "android.bluetooth.device.action.ALIAS_CHANGED";
        public static final String ACTION_CLASS_CHANGED = "android.bluetooth.device.action.CLASS_CHANGED";
        public static final String ACTION_PAIRING_REQUEST = "android.bluetooth.device.action.PAIRING_REQUEST";
        public static final String ACTION_FOUND = "android.bluetooth.device.action.FOUND";
        public static final String ACTION_ACL_CONNECTED = "android.bluetooth.device.action.ACL_CONNECTED";
        public static final String ACTION_ACL_DISCONNECTED = "android.bluetooth.device.action.ACL_DISCONNECTED";
        public static final String ACTION_ACL_DISCONNECT_REQUESTED = "android.bluetooth.device.action.ACL_DISCONNECT_REQUESTED";
        public static final String EXTRA_BOND_STATE = "android.bluetooth.device.extra.BOND_STATE";
        public static final String EXTRA_PREVIOUS_BOND_STATE = "android.bluetooth.device.extra.PREVIOUS_BOND_STATE";
        public static final String EXTRA_DEVICE = "android.bluetooth.device.extra.DEVICE";
        public static final String EXTRA_NAME = "android.bluetooth.device.extra.NAME";
        public static final String EXTRA_RSSI = "android.bluetooth.device.extra.RSSI";
        public static final String EXTRA_UUID = "android.bluetooth.device.extra.UUID";
        public static final String EXTRA_CLASS = "android.bluetooth.device.extra.CLASS";
        public static final String EXTRA_TRANSPORT = "android.bluetooth.device.extra.TRANSPORT";
        public static final String EXTRA_PAIRING_KEY = "android.bluetooth.device.extra.PAIRING_KEY";
        public static final String EXTRA_PAIRING_VARIANT = "android.bluetooth.device.extra.PAIRING_VARIANT";
        public static final String EXTRA_IS_COORDINATED_SET_MEMBER = "android.bluetooth.extra.IS_COORDINATED_SET_MEMBER";
        public static final int PAIRING_VARIANT_PIN = 0;
        public static final int PAIRING_VARIANT_PASSKEY_CONFIRMATION = 2;

        private static final Map<String, String> ALIASES = new ConcurrentHashMap<>();

        private final String address;
        private final String name;
        volatile int rssi = -127;
        volatile ParcelUuid[] cachedUuids;

        Device(String address, String name) { this.address = address; this.name = name; }
        public String getAddress() { return address; }
        public String getName() { return name; }
        public int getType() { return DEVICE_TYPE_LE; }
        public int getAddressType() { return ADDRESS_TYPE_PUBLIC; }

        public String getAlias() {
            String alias = ALIASES.get(address);
            return alias != null ? alias : name;
        }

        public int setAlias(String alias) {
            if (alias == null) return BluetoothStatusCodes.ERROR_UNKNOWN;
            ALIASES.put(address, alias);
            return BluetoothStatusCodes.SUCCESS;
        }

        /** This mock has no classic radio metadata; Android also returns null when it is unavailable. */
        public BluetoothClass getBluetoothClass() { return null; }

        /** Service UUIDs cached from the last successful discovery, or null before discovery. */
        public ParcelUuid[] getUuids() {
            ParcelUuid[] current = cachedUuids;
            return current == null ? null : current.clone();
        }

        void cacheServices(List<BluetoothGattService> services) {
            ParcelUuid[] uuids = new ParcelUuid[services.size()];
            for (int index = 0; index < services.size(); index++) uuids[index] = new ParcelUuid(services.get(index).getUuid());
            cachedUuids = uuids;
        }

        /**
         * Mock SDP: refreshes UUIDs from the connected link's discovered services and posts
         * ACTION_UUID with EXTRA_DEVICE/EXTRA_UUID. Returns false while there is no live link.
         */
        public boolean fetchUuidsWithSdp() {
            Session session = configured;
            if (session == null) return false;
            Gatt target = null;
            for (Gatt link : session.links.values()) {
                if (link.connected && link.device.address.equals(address)) { target = link; break; }
            }
            if (target == null) return false;
            List<BluetoothGattService> services = target.getServices();
            if (!services.isEmpty()) cacheServices(services);
            MAIN.post(() -> {
                Context context = appContext;
                ParcelUuid[] uuids = cachedUuids;
                if (context == null || uuids == null) return;
                Intent intent = new Intent(ACTION_UUID);
                intent.putExtra(EXTRA_DEVICE, (Parcelable) this);
                intent.putExtra(EXTRA_UUID, uuids);
                session.deliver(context, intent);
            });
            return true;
        }

        /** Mock bonding: transitions NONE/BONDED -> BONDING (broadcast), then pairs on connect or on the active link. */
        public boolean createBond() {
            Session session = configured;
            return session != null && session.requestBond(address);
        }

        public boolean createBond(int transport) { return createBond(); }

        /** Mock local pairing input: accepts any non-empty PIN (no pairing-request dialog exists). */
        public boolean setPin(byte[] pin) { return pin != null && pin.length > 0; }

        public boolean setPairingConfirmation(boolean confirm) { return true; }

        public int getBondState() {
            Session session = configured;
            return session == null ? BOND_NONE : session.bondState(address);
        }

        @Override public int hashCode() { return address.hashCode(); }
        @Override public boolean equals(Object other) { return other instanceof Device device && address.equals(device.address); }
        @Override public String toString() { return address; }

        @Override public int describeContents() { return 0; }

        @Override public void writeToParcel(Parcel destination, int flags) {
            destination.writeString(address);
            destination.writeString(name);
            destination.writeInt(rssi);
        }

        public static final Parcelable.Creator<Device> CREATOR = new Parcelable.Creator<Device>() {
            @Override public Device createFromParcel(Parcel source) {
                String address = source.readString();
                if (address == null) return null;
                String name = source.readString();
                Device device = new Device(address, name);
                device.rssi = source.readInt();
                return device;
            }

            @Override public Device[] newArray(int size) { return new Device[size]; }
        };

        public Gatt connectGatt(Context context, boolean autoConnect, GattCallback callback) {
            return connectGatt(context, autoConnect, callback, TRANSPORT_LE);
        }

        public Gatt connectGatt(Context context, boolean autoConnect, GattCallback callback, int transport) {
            return connectGatt(context, autoConnect, callback, transport, PHY_LE_1M);
        }

        public Gatt connectGatt(Context context, boolean autoConnect, GattCallback callback, int transport, int phy) {
            rememberContext(context);
            Objects.requireNonNull(context);
            Session session = configured;
            if (session != null) session.known.putIfAbsent(address, this);
            Gatt gatt = new Gatt(session, this, Objects.requireNonNull(callback));
            gatt.preferredPhy = phy;
            MAIN.post(() -> gatt.connect(transport));
            return gatt;
        }

        public Gatt connectGatt(Context context, boolean autoConnect, GattCallback callback, int transport, int phy, Handler handler) {
            return connectGatt(context, autoConnect, callback, transport, phy);
        }

        /** Classic RFCOMM sockets are not simulated; throws UnsupportedOperationException. */
        public BluetoothSocket createRfcommSocketToServiceRecord(UUID uuid) {
            throw unsupported("BluetoothDevice.createRfcommSocketToServiceRecord");
        }

        /** Classic RFCOMM sockets are not simulated; throws UnsupportedOperationException. */
        public BluetoothSocket createInsecureRfcommSocketToServiceRecord(UUID uuid) {
            throw unsupported("BluetoothDevice.createInsecureRfcommSocketToServiceRecord");
        }

        /** Classic L2CAP sockets are not simulated; throws UnsupportedOperationException. */
        public BluetoothSocket createL2capChannel(int psm) {
            throw unsupported("BluetoothDevice.createL2capChannel");
        }

        /** Classic L2CAP sockets are not simulated; throws UnsupportedOperationException. */
        public BluetoothSocket createInsecureL2capChannel(int psm) {
            throw unsupported("BluetoothDevice.createInsecureL2capChannel");
        }

        private static UnsupportedOperationException unsupported(String method) {
            return new UnsupportedOperationException("BLE2WiFi mock: " + method + " is not supported by the Android mock runtime");
        }
    }

    private record Scan(String id, ScanCallback callback, List<ScanFilter> filters) {}

    public static final class Scanner {
        public static final String EXTRA_CALLBACK_TYPE = "android.bluetooth.le.extra.CALLBACK_TYPE";
        public static final String EXTRA_ERROR_CODE = "android.bluetooth.le.extra.ERROR_CODE";
        public static final String EXTRA_LIST_SCAN_RESULT = "android.bluetooth.le.extra.LIST_SCAN_RESULT";

        private Scanner() {}
        public void startScan(ScanCallback callback) { startScan(null, null, callback); }

        public void startScan(List<ScanFilter> filters, ScanSettings settings, ScanCallback callback) {
            Objects.requireNonNull(callback);
            List<ScanFilter> selected = filters == null ? new ArrayList<>() : new ArrayList<>(filters);
            MAIN.post(() -> {
                Session session = configured;
                if (session == null || session.socket.isClosed()) {
                    callback.onScanFailed(ScanCallback.SCAN_FAILED_INTERNAL_ERROR);
                    return;
                }
                if (session.scan != null) {
                    callback.onScanFailed(ScanCallback.SCAN_FAILED_ALREADY_STARTED);
                    return;
                }
                if ((settings != null && (settings.getCallbackType() != ScanSettings.CALLBACK_TYPE_ALL_MATCHES || settings.getReportDelayMillis() != 0)) ||
                    selected.stream().anyMatch(filter -> filter == null || filter.getManufacturerId() >= 0 ||
                        filter.getServiceDataUuid() != null || (Build.VERSION.SDK_INT >= 29 && filter.getServiceSolicitationUuid() != null))) {
                    callback.onScanFailed(ScanCallback.SCAN_FAILED_FEATURE_UNSUPPORTED);
                    return;
                }
                Scan scan = new Scan(UUID.randomUUID().toString(), callback, selected);
                JSONArray uuids = new JSONArray();
                if (selected.stream().allMatch(filter -> filter.getServiceUuid() != null && filter.getServiceUuidMask() == null)) {
                    selected.forEach(filter -> uuids.put(filter.getServiceUuid().toString()));
                }
                session.scan = scan;
                session.socket.request("scan.start", fields("scanId", scan.id(), "serviceUuids", uuids), result -> {
                    if (result == null && session.scan == scan) {
                        session.scan = null;
                        callback.onScanFailed(ScanCallback.SCAN_FAILED_INTERNAL_ERROR);
                    }
                });
            });
        }

        public void stopScan(ScanCallback callback) {
            MAIN.post(() -> {
                Session session = configured;
                if (session != null && session.scan != null && session.scan.callback() == callback) session.stopScan();
            });
        }

        /** Pending scan results are delivered immediately to onScanResult; nothing is batched. */
        public void flushPendingScanResults(ScanCallback callback) {}

        /** PendingIntent-based scanning is not supported by the mock; returns BluetoothStatusCodes.ERROR_UNKNOWN. */
        public int startScan(List<ScanFilter> filters, ScanSettings settings, PendingIntent callbackIntent) {
            return BluetoothStatusCodes.ERROR_UNKNOWN;
        }

        public void stopScan(PendingIntent callbackIntent) {}
    }

    private static boolean matches(ScanFilter filter, Device device, ScanRecord record) {
        if (filter.getDeviceAddress() != null && !filter.getDeviceAddress().equals(device.address)) return false;
        if (filter.getDeviceName() != null && !filter.getDeviceName().equals(record.getDeviceName())) return false;
        ParcelUuid expected = filter.getServiceUuid();
        if (expected == null) return true;
        ParcelUuid mask = filter.getServiceUuidMask();
        return record.uuids.stream().anyMatch(value -> {
            if (mask == null) return expected.equals(value);
            UUID bits = mask.getUuid();
            UUID difference = value.getUuid();
            return ((difference.getMostSignificantBits() ^ expected.getUuid().getMostSignificantBits()) & bits.getMostSignificantBits()) == 0 &&
                ((difference.getLeastSignificantBits() ^ expected.getUuid().getLeastSignificantBits()) & bits.getLeastSignificantBits()) == 0;
        });
    }

    public abstract static class ScanCallback {
        public static final int SCAN_FAILED_ALREADY_STARTED = 1;
        public static final int SCAN_FAILED_APPLICATION_REGISTRATION_FAILED = 2;
        public static final int SCAN_FAILED_INTERNAL_ERROR = 3;
        public static final int SCAN_FAILED_FEATURE_UNSUPPORTED = 4;
        public static final int SCAN_FAILED_OUT_OF_HARDWARE_RESOURCES = 5;
        public static final int SCAN_FAILED_SCANNING_TOO_FREQUENTLY = 6;
        public void onScanResult(int callbackType, ScanResult result) {}
        public void onBatchScanResults(List<ScanResult> results) {}
        public void onScanFailed(int errorCode) {}
    }

    public static final class ScanResult implements Parcelable {
        public static final int DATA_COMPLETE = 0;
        public static final int DATA_TRUNCATED = 2;
        public static final int PERIODIC_INTERVAL_NOT_PRESENT = 0;
        public static final int PHY_UNUSED = 0;
        public static final int SID_NOT_PRESENT = 255;
        public static final int TX_POWER_NOT_PRESENT = 127;

        /** Parcelable support: device, RSSI, timestamp and the raw advertisement bytes round-trip. */
        public static final Parcelable.Creator<ScanResult> CREATOR = new Parcelable.Creator<ScanResult>() {
            @Override public ScanResult createFromParcel(Parcel source) {
                Device device = Device.CREATOR.createFromParcel(source);
                int rssi = source.readInt();
                long timestampNanos = source.readLong();
                byte[] raw = source.createByteArray();
                return new ScanResult(device, rssi, ScanRecord.fromRaw(raw == null ? new byte[0] : raw), timestampNanos);
            }

            @Override public ScanResult[] newArray(int size) { return new ScanResult[size]; }
        };

        private final Device device;
        private final int rssi;
        private final ScanRecord record;
        private final long timestampNanos;

        ScanResult(Device device, int rssi, ScanRecord record) {
            this(device, rssi, record, SystemClock.elapsedRealtimeNanos());
        }

        ScanResult(Device device, int rssi, ScanRecord record, long timestampNanos) {
            this.device = device;
            this.rssi = rssi;
            this.record = record;
            this.timestampNanos = timestampNanos;
        }

        public Device getDevice() { return device; }
        public int getRssi() { return rssi; }
        public ScanRecord getScanRecord() { return record; }
        public boolean isConnectable() { return true; }
        public long getTimestampNanos() { return timestampNanos; }
        public boolean isLegacy() { return true; }
        public int getDataStatus() { return DATA_COMPLETE; }
        public int getPrimaryPhy() { return Device.PHY_LE_1M; }
        public int getSecondaryPhy() { return PHY_UNUSED; }
        public int getAdvertisingSid() { return SID_NOT_PRESENT; }
        public int getTxPower() { return record.txPowerLevel == Integer.MIN_VALUE ? TX_POWER_NOT_PRESENT : record.txPowerLevel; }
        public int getPeriodicAdvertisingInterval() { return PERIODIC_INTERVAL_NOT_PRESENT; }

        @Override public int describeContents() { return 0; }

        @Override public void writeToParcel(Parcel destination, int flags) {
            device.writeToParcel(destination, flags);
            destination.writeInt(rssi);
            destination.writeLong(timestampNanos);
            destination.writeByteArray(record.getBytes());
        }

        @Override public boolean equals(Object other) {
            if (this == other) return true;
            if (!(other instanceof ScanResult result)) return false;
            return rssi == result.rssi && timestampNanos == result.timestampNanos && device.equals(result.device) &&
                Arrays.equals(record.getBytes(), result.record.getBytes());
        }

        @Override public int hashCode() {
            return Objects.hash(device, rssi, timestampNanos, Arrays.hashCode(record.getBytes()));
        }

        @Override public String toString() { return "ScanResult{device=" + device + ", rssi=" + rssi + ", txPower=" + getTxPower() + "}"; }
    }

    public static final class ScanRecord {
        // AD data type ids, identical to android.bluetooth.le.ScanRecord (android-35).
        public static final int DATA_TYPE_NONE = -1;
        public static final int DATA_TYPE_FLAGS = 1;
        public static final int DATA_TYPE_SERVICE_UUIDS_16_BIT_PARTIAL = 2;
        public static final int DATA_TYPE_SERVICE_UUIDS_16_BIT_COMPLETE = 3;
        public static final int DATA_TYPE_SERVICE_UUIDS_32_BIT_PARTIAL = 4;
        public static final int DATA_TYPE_SERVICE_UUIDS_32_BIT_COMPLETE = 5;
        public static final int DATA_TYPE_SERVICE_UUIDS_128_BIT_PARTIAL = 6;
        public static final int DATA_TYPE_SERVICE_UUIDS_128_BIT_COMPLETE = 7;
        public static final int DATA_TYPE_LOCAL_NAME_SHORT = 8;
        public static final int DATA_TYPE_LOCAL_NAME_COMPLETE = 9;
        public static final int DATA_TYPE_TX_POWER_LEVEL = 10;
        public static final int DATA_TYPE_CLASS_OF_DEVICE = 13;
        public static final int DATA_TYPE_SIMPLE_PAIRING_HASH_C = 14;
        public static final int DATA_TYPE_SIMPLE_PAIRING_RANDOMIZER_R = 15;
        public static final int DATA_TYPE_DEVICE_ID = 16;
        public static final int DATA_TYPE_SECURITY_MANAGER_OUT_OF_BAND_FLAGS = 17;
        public static final int DATA_TYPE_SLAVE_CONNECTION_INTERVAL_RANGE = 18;
        public static final int DATA_TYPE_SERVICE_SOLICITATION_UUIDS_16_BIT = 20;
        public static final int DATA_TYPE_SERVICE_SOLICITATION_UUIDS_128_BIT = 21;
        public static final int DATA_TYPE_SERVICE_DATA_16_BIT = 22;
        public static final int DATA_TYPE_PUBLIC_TARGET_ADDRESS = 23;
        public static final int DATA_TYPE_RANDOM_TARGET_ADDRESS = 24;
        public static final int DATA_TYPE_APPEARANCE = 25;
        public static final int DATA_TYPE_ADVERTISING_INTERVAL = 26;
        public static final int DATA_TYPE_LE_BLUETOOTH_DEVICE_ADDRESS = 27;
        public static final int DATA_TYPE_LE_ROLE = 28;
        public static final int DATA_TYPE_SIMPLE_PAIRING_HASH_C_256 = 29;
        public static final int DATA_TYPE_SIMPLE_PAIRING_RANDOMIZER_R_256 = 30;
        public static final int DATA_TYPE_SERVICE_SOLICITATION_UUIDS_32_BIT = 31;
        public static final int DATA_TYPE_SERVICE_DATA_32_BIT = 32;
        public static final int DATA_TYPE_SERVICE_DATA_128_BIT = 33;
        public static final int DATA_TYPE_LE_SECURE_CONNECTIONS_CONFIRMATION_VALUE = 34;
        public static final int DATA_TYPE_LE_SECURE_CONNECTIONS_RANDOM_VALUE = 35;
        public static final int DATA_TYPE_URI = 36;
        public static final int DATA_TYPE_INDOOR_POSITIONING = 37;
        public static final int DATA_TYPE_TRANSPORT_DISCOVERY_DATA = 38;
        public static final int DATA_TYPE_LE_SUPPORTED_FEATURES = 39;
        public static final int DATA_TYPE_CHANNEL_MAP_UPDATE_INDICATION = 40;
        public static final int DATA_TYPE_PB_ADV = 41;
        public static final int DATA_TYPE_MESH_MESSAGE = 42;
        public static final int DATA_TYPE_MESH_BEACON = 43;
        public static final int DATA_TYPE_MANUFACTURER_SPECIFIC_DATA = 255;
        public static final int DATA_TYPE_BIG_INFO = 44;
        public static final int DATA_TYPE_BROADCAST_CODE = 45;
        public static final int DATA_TYPE_RESOLVABLE_SET_IDENTIFIER = 46;
        public static final int DATA_TYPE_ADVERTISING_INTERVAL_LONG = 47;
        public static final int DATA_TYPE_3D_INFORMATION_DATA = 61;

        private static final int DEFAULT_ADVERTISE_FLAGS = 0x06;
        private static final long BASE_UUID_MSB = 0x0000000000001000L;
        private static final long BASE_UUID_LSB = 0x800000805f9b34fbL;

        private final String name;
        private final List<ParcelUuid> uuids;
        private final List<ParcelUuid> solicitationUuids;
        private final SparseArray<byte[]> manufacturerData;
        private final Map<ParcelUuid, byte[]> serviceData;
        private final int txPowerLevel;
        private final int appearance;
        private final byte[] rawManufacturerData;
        private final byte[] rawBytes;
        private final Map<Integer, byte[]> advertisingData;
        private final int advertiseFlags;

        private ScanRecord(String name, List<ParcelUuid> uuids, SparseArray<byte[]> manufacturerData,
                           Map<ParcelUuid, byte[]> serviceData, int txPowerLevel, int appearance, byte[] rawManufacturerData,
                           byte[] rawBytes, Map<Integer, byte[]> advertisingData, int advertiseFlags,
                           List<ParcelUuid> solicitationUuids) {
            this.name = name;
            this.uuids = uuids;
            this.solicitationUuids = solicitationUuids;
            this.manufacturerData = manufacturerData;
            this.serviceData = serviceData;
            this.txPowerLevel = txPowerLevel;
            this.appearance = appearance;
            this.rawManufacturerData = rawManufacturerData;
            this.rawBytes = rawBytes;
            this.advertisingData = advertisingData;
            this.advertiseFlags = advertiseFlags;
        }

        public String getDeviceName() { return name; }
        public List<ParcelUuid> getServiceUuids() { return new ArrayList<>(uuids); }

        /** Service solicitation UUIDs (AD types 0x14/0x1F/0x15); empty when none were advertised. */
        public List<ParcelUuid> getServiceSolicitationUuids() { return new ArrayList<>(solicitationUuids); }

        /**
         * AD flags byte (AD type 0x01), or -1 when absent. scan.result has no flags field, so the
         * canonical advertisement built from the structured frame defaults to 0x06 (LE general
         * discoverable, BR/EDR not supported); a fixture may override it with "advertiseFlags".
         */
        public int getAdvertiseFlags() { return advertiseFlags; }

        /**
         * Raw advertisement bytes (AD structures). The WS scan.result frame carries only structured
         * fields, so these bytes are synthesized from them: flags, complete UUID lists, local name,
         * TX power, appearance, solicitation UUIDs, service data and manufacturer data, in that
         * order. Every getter below is parsed back from these same bytes, so encode/decode is a
         * lossless round trip. Bytes are in on-air (little-endian) order, like real ScanRecord bytes.
         */
        public byte[] getBytes() { return rawBytes.clone(); }

        /** AD data type -> payload (without length/type) for every AD structure in getBytes(). */
        public Map<Integer, byte[]> getAdvertisingDataMap() {
            Map<Integer, byte[]> copy = new LinkedHashMap<>();
            for (Map.Entry<Integer, byte[]> entry : advertisingData.entrySet()) copy.put(entry.getKey(), entry.getValue().clone());
            return copy;
        }

        /**
         * Android convention: the first two manufacturer bytes are a little-endian company id
         * and are stripped from the value returned for that company. Empty when absent or when
         * fewer than two manufacturer bytes were advertised.
         */
        public SparseArray<byte[]> getManufacturerSpecificData() { return manufacturerData; }
        public byte[] getManufacturerSpecificData(int manufacturerId) { return manufacturerData.get(manufacturerId); }

        public Map<ParcelUuid, byte[]> getServiceData() { return serviceData; }
        public byte[] getServiceData(ParcelUuid serviceDataUuid) {
            return serviceDataUuid == null ? null : serviceData.get(serviceDataUuid);
        }

        /** Integer.MIN_VALUE when the advertisement did not contain a TX power level. */
        public int getTxPowerLevel() { return txPowerLevel; }

        /** Own extension: Android has no public ScanRecord appearance getter; -1 when absent. */
        public int getAppearance() { return appearance; }

        /** Own extension: the complete manufacturer bytes, company id included. Null when absent. */
        public byte[] getRawManufacturerData() { return rawManufacturerData == null ? null : rawManufacturerData.clone(); }

        @Override public String toString() {
            return "ScanRecord{advertiseFlags=" + advertiseFlags + ", serviceUuids=" + uuids +
                ", solicitationUuids=" + solicitationUuids + ", manufacturerData=" + manufacturerData +
                ", serviceData=" + serviceData + ", txPowerLevel=" + txPowerLevel +
                ", appearance=" + appearance + ", deviceName=" + name + ", rawBytes=" + rawBytes.length + "}";
        }

        /**
         * Builds the canonical advertisement for a scan.result frame, then parses it back. Optional
         * frame fields: advertiseFlags (default 0x06; negative omits the AD) and
         * serviceSolicitationUuids (same UUID text forms as serviceUuids).
         */
        static ScanRecord parse(JSONObject frame) {
            List<ParcelUuid> uuids = new ArrayList<>();
            JSONArray values = frame.optJSONArray("serviceUuids");
            if (values != null) for (int index = 0; index < values.length(); index++) {
                try { uuids.add(parcelUuid(values.getString(index))); }
                catch (JSONException | IllegalArgumentException ignored) {}
            }
            List<ParcelUuid> solicitationUuids = new ArrayList<>();
            JSONArray solicited = frame.optJSONArray("serviceSolicitationUuids");
            if (solicited != null) for (int index = 0; index < solicited.length(); index++) {
                try { solicitationUuids.add(parcelUuid(solicited.getString(index))); }
                catch (JSONException | IllegalArgumentException ignored) {}
            }
            Map<ParcelUuid, byte[]> services = new LinkedHashMap<>();
            JSONArray serviceEntries = frame.optJSONArray("serviceData");
            if (serviceEntries != null) for (int index = 0; index < serviceEntries.length(); index++) {
                try {
                    JSONObject entry = serviceEntries.getJSONObject(index);
                    ParcelUuid uuid = parcelUuid(entry.getString("uuid"));
                    byte[] data = decodeHex(entry.getString("hex"));
                    if (uuid != null && data != null) services.put(uuid, data);
                } catch (JSONException | IllegalArgumentException ignored) {}
            }
            byte[] rawManufacturer = decodeHex(frame.optString("manufacturerData", null));
            int txPower = frame.optInt("txPower", Integer.MIN_VALUE);
            int appearance = frame.optInt("appearance", -1);
            int advertiseFlags = frame.optInt("advertiseFlags", DEFAULT_ADVERTISE_FLAGS);
            byte[] rawBytes = encode(frame.optString("name", null), uuids, rawManufacturer, services,
                txPower, appearance, advertiseFlags, solicitationUuids);
            return fromRaw(rawBytes);
        }

        /**
         * Parses real on-air AD structures (length, type, payload; terminated by 0 or end of array).
         * Unknown, zero-length and truncated trailing structures are ignored rather than throwing.
         */
        static ScanRecord fromRaw(byte[] raw) {
            byte[] bytes = raw == null ? new byte[0] : raw.clone();
            List<ParcelUuid> uuids = new ArrayList<>();
            List<ParcelUuid> solicitationUuids = new ArrayList<>();
            SparseArray<byte[]> manufacturers = new SparseArray<>();
            Map<ParcelUuid, byte[]> services = new LinkedHashMap<>();
            Map<Integer, byte[]> advertisingData = new LinkedHashMap<>();
            byte[] rawManufacturer = null;
            String name = null;
            int txPower = Integer.MIN_VALUE;
            int appearance = -1;
            int flags = -1;
            int offset = 0;
            while (offset < bytes.length) {
                int length = bytes[offset] & 0xff;
                if (length == 0) break; // early-terminator / padding
                if (offset + 1 + length > bytes.length) break; // truncated AD structure
                int type = bytes[offset + 1] & 0xff;
                byte[] payload = Arrays.copyOfRange(bytes, offset + 2, offset + 1 + length);
                offset += 1 + length;
                advertisingData.put(type, payload);
                switch (type) {
                    case 0x01: flags = payload.length > 0 ? payload[0] & 0xff : -1; break;
                    case 0x02: case 0x03: appendDecodedUuids(uuids, payload, 2); break;
                    case 0x04: case 0x05: appendDecodedUuids(uuids, payload, 4); break;
                    case 0x06: case 0x07: appendDecodedUuids(uuids, payload, 16); break;
                    case 0x14: case 0x1F: case 0x15: {
                        int width = type == 0x14 ? 2 : type == 0x1F ? 4 : 16;
                        appendDecodedUuids(solicitationUuids, payload, width);
                        break;
                    }
                    case 0x08: if (name == null) name = new String(payload, StandardCharsets.UTF_8); break;
                    case 0x09: name = new String(payload, StandardCharsets.UTF_8); break;
                    case 0x0A: if (payload.length > 0) txPower = payload[0]; break;
                    case 0x19: if (payload.length >= 2) appearance = (payload[0] & 0xff) | ((payload[1] & 0xff) << 8); break;
                    case 0x16: case 0x20: case 0x21: {
                        int width = type == 0x16 ? 2 : type == 0x20 ? 4 : 16;
                        if (payload.length >= width) {
                            services.put(new ParcelUuid(decodeUuid(payload, 0, width)),
                                Arrays.copyOfRange(payload, width, payload.length));
                        }
                        break;
                    }
                    case 0xFF: {
                        rawManufacturer = payload;
                        if (payload.length >= 2) {
                            int companyId = (payload[0] & 0xff) | ((payload[1] & 0xff) << 8);
                            manufacturers.put(companyId, Arrays.copyOfRange(payload, 2, payload.length));
                        }
                        break;
                    }
                    default: break;
                }
            }
            return new ScanRecord(name, uuids, manufacturers, Collections.unmodifiableMap(services), txPower,
                appearance, rawManufacturer, bytes, advertisingData, flags, solicitationUuids);
        }

        private static byte[] encode(String name, List<ParcelUuid> uuids, byte[] rawManufacturer,
                                     Map<ParcelUuid, byte[]> serviceData, int txPower, int appearance,
                                     int advertiseFlags, List<ParcelUuid> solicitationUuids) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            if (advertiseFlags >= 0 && advertiseFlags <= 0xff) appendAd(out, 0x01, new byte[] { (byte) advertiseFlags });
            appendUuidLists(out, uuids, 0x03, 0x05, 0x07);
            if (name != null) appendAd(out, 0x09, name.getBytes(StandardCharsets.UTF_8));
            if (txPower != Integer.MIN_VALUE) appendAd(out, 0x0A, new byte[] { (byte) txPower });
            if (appearance >= 0 && appearance <= 0xffff) appendAd(out, 0x19, new byte[] { (byte) appearance, (byte) (appearance >>> 8) });
            appendUuidLists(out, solicitationUuids, 0x14, 0x1F, 0x15);
            for (Map.Entry<ParcelUuid, byte[]> entry : serviceData.entrySet()) {
                if (entry.getKey() == null) continue;
                UUID uuid = entry.getKey().getUuid();
                int width = uuidWidth(uuid);
                byte[] id = uuidBytes(uuid, width);
                byte[] value = entry.getValue() == null ? new byte[0] : entry.getValue();
                byte[] payload = new byte[id.length + value.length];
                System.arraycopy(id, 0, payload, 0, id.length);
                System.arraycopy(value, 0, payload, id.length, value.length);
                appendAd(out, width == 2 ? 0x16 : width == 4 ? 0x20 : 0x21, payload);
            }
            if (rawManufacturer != null) appendAd(out, 0xFF, rawManufacturer);
            return out.toByteArray();
        }

        private static void appendAd(ByteArrayOutputStream out, int type, byte[] payload) {
            out.write(payload.length + 1);
            out.write(type & 0xff);
            out.write(payload, 0, payload.length);
        }

        private static void appendUuidLists(ByteArrayOutputStream out, List<ParcelUuid> values, int type16, int type32, int type128) {
            for (int width : new int[] { 2, 4, 16 }) {
                ByteArrayOutputStream payload = new ByteArrayOutputStream();
                for (ParcelUuid value : values) {
                    if (value == null) continue;
                    UUID uuid = value.getUuid();
                    if (uuidWidth(uuid) == width) payload.writeBytes(uuidBytes(uuid, width));
                }
                if (payload.size() > 0) appendAd(out, width == 2 ? type16 : width == 4 ? type32 : type128, payload.toByteArray());
            }
        }

        private static void appendDecodedUuids(List<ParcelUuid> target, byte[] payload, int width) {
            for (int offset = 0; offset + width <= payload.length; offset += width) {
                target.add(new ParcelUuid(decodeUuid(payload, offset, width)));
            }
        }

        /** 2, 4 or 16: how many on-air bytes a UUID occupies (16-bit/32-bit Bluetooth base UUIDs). */
        private static int uuidWidth(UUID uuid) {
            if (uuid.getLeastSignificantBits() != BASE_UUID_LSB) return 16;
            long msb = uuid.getMostSignificantBits();
            if ((msb & 0xffffffffL) != 0x1000L) return 16;
            long high = msb >>> 32;
            if (high == 0) return 16;
            return (high >>> 16) == 0 ? 2 : 4;
        }

        /** On-air UUID bytes are little-endian: 16/32-bit numeric value or reversed 128-bit UUID. */
        private static byte[] uuidBytes(UUID uuid, int width) {
            byte[] bytes = new byte[width];
            long msb = uuid.getMostSignificantBits();
            if (width == 2) {
                long value = (msb >>> 32) & 0xffffL;
                bytes[0] = (byte) value;
                bytes[1] = (byte) (value >>> 8);
            } else if (width == 4) {
                long value = (msb >>> 32) & 0xffffffffL;
                for (int index = 0; index < 4; index++) bytes[index] = (byte) (value >>> (8 * index));
            } else {
                long lsb = uuid.getLeastSignificantBits();
                for (int index = 0; index < 8; index++) bytes[index] = (byte) (lsb >>> (8 * index));
                for (int index = 0; index < 8; index++) bytes[8 + index] = (byte) (msb >>> (8 * index));
            }
            return bytes;
        }

        private static UUID decodeUuid(byte[] data, int offset, int width) {
            if (width == 2) {
                long value = (data[offset] & 0xffL) | ((data[offset + 1] & 0xffL) << 8);
                return new UUID((value << 32) | BASE_UUID_MSB, BASE_UUID_LSB);
            }
            if (width == 4) {
                long value = 0;
                for (int index = 0; index < 4; index++) value |= (data[offset + index] & 0xffL) << (8 * index);
                return new UUID((value << 32) | BASE_UUID_MSB, BASE_UUID_LSB);
            }
            long lsb = 0;
            long msb = 0;
            for (int index = 0; index < 8; index++) lsb |= (data[offset + index] & 0xffL) << (8 * index);
            for (int index = 0; index < 8; index++) msb |= (data[offset + 8 + index] & 0xffL) << (8 * index);
            return new UUID(msb, lsb);
        }

        private static ParcelUuid parcelUuid(String text) {
            String value = text.trim();
            if (value.matches("[0-9a-fA-F]{4}")) value = "0000" + value + "-0000-1000-8000-00805f9b34fb";
            else if (value.matches("[0-9a-fA-F]{8}")) value = value + "-0000-1000-8000-00805f9b34fb";
            return ParcelUuid.fromString(value);
        }

        private static byte[] decodeHex(String hex) {
            if (hex == null) return null;
            String clean = hex.replaceAll("\\s+", "");
            if ((clean.length() & 1) != 0) return null;
            byte[] out = new byte[clean.length() / 2];
            for (int index = 0; index < out.length; index++) {
                int high = Character.digit(clean.charAt(index * 2), 16);
                int low = Character.digit(clean.charAt(index * 2 + 1), 16);
                if (high < 0 || low < 0) return null;
                out[index] = (byte) ((high << 4) | low);
            }
            return out;
        }
    }

    @FunctionalInterface
    private interface OpResult { void accept(JSONObject result, int status); }

    public abstract static class GattCallback {
        public void onConnectionStateChange(Gatt gatt, int status, int newState) {}
        public void onServicesDiscovered(Gatt gatt, int status) {}
        public void onCharacteristicRead(Gatt gatt, BluetoothGattCharacteristic characteristic, int status) {}
        public void onCharacteristicRead(Gatt gatt, BluetoothGattCharacteristic characteristic, byte[] value, int status) {
            onCharacteristicRead(gatt, characteristic, status);
        }
        public void onCharacteristicWrite(Gatt gatt, BluetoothGattCharacteristic characteristic, int status) {}
        public void onCharacteristicChanged(Gatt gatt, BluetoothGattCharacteristic characteristic) {}
        public void onCharacteristicChanged(Gatt gatt, BluetoothGattCharacteristic characteristic, byte[] value) {
            onCharacteristicChanged(gatt, characteristic);
        }
        /** Extra status-carrying overload; delegates to the API 33 byte[] form by default. */
        public void onCharacteristicChanged(Gatt gatt, BluetoothGattCharacteristic characteristic, byte[] value, int status) {
            onCharacteristicChanged(gatt, characteristic, value);
        }
        public void onDescriptorRead(Gatt gatt, BluetoothGattDescriptor descriptor, int status) {}
        public void onDescriptorRead(Gatt gatt, BluetoothGattDescriptor descriptor, int status, byte[] value) {
            onDescriptorRead(gatt, descriptor, status);
        }
        public void onDescriptorWrite(Gatt gatt, BluetoothGattDescriptor descriptor, int status) {}
        public void onReliableWriteCompleted(Gatt gatt, int status) {}
        public void onReadRemoteRssi(Gatt gatt, int rssi, int status) {}
        public void onMtuChanged(Gatt gatt, int mtu, int status) {}
        public void onPhyUpdate(Gatt gatt, int txPhy, int rxPhy, int status) {}
        public void onPhyRead(Gatt gatt, int txPhy, int rxPhy, int status) {}
        public void onServiceChanged(Gatt gatt) {}
        /** API 36 callback, delivered by the requestConnectionPriority() mock. */
        public void onConnectionPriorityChanged(Gatt gatt, int connectionPriority) {}
    }

    @SuppressWarnings("deprecation")
    public static final class Gatt {
        public static final int GATT_SUCCESS = SUCCESS;
        public static final int GATT_FAILURE = FAILURE;
        public static final int GATT_READ_NOT_PERMITTED = 2;
        public static final int GATT_WRITE_NOT_PERMITTED = 3;
        public static final int GATT_REQUEST_NOT_SUPPORTED = 6;
        public static final int GATT_INVALID_OFFSET = 7;
        public static final int GATT_INSUFFICIENT_AUTHENTICATION = 5;
        public static final int GATT_INSUFFICIENT_AUTHORIZATION = 8;
        public static final int GATT_INVALID_ATTRIBUTE_LENGTH = 13;
        public static final int GATT_INSUFFICIENT_ENCRYPTION = 15;
        public static final int GATT_CONNECTION_CONGESTED = 143;
        public static final int GATT_CONNECTION_TIMEOUT = 147;
        public static final int CONNECTION_PRIORITY_BALANCED = 0;
        public static final int CONNECTION_PRIORITY_HIGH = 1;
        public static final int CONNECTION_PRIORITY_LOW_POWER = 2;
        public static final int CONNECTION_PRIORITY_DCK = 3;

        private final Session session;
        private final Device device;
        private final GattCallback callback;
        private final String id = UUID.randomUUID().toString();
        private final HashSet<BluetoothGattCharacteristic> notifications = new HashSet<>();
        private final HashSet<BluetoothGattCharacteristic> indications = new HashSet<>();
        /** Local registration toggled by setCharacteristicNotification(); not a wire subscription. */
        private final HashSet<BluetoothGattCharacteristic> localNotifications = new HashSet<>();
        private volatile List<BluetoothGattService> services = Collections.emptyList();
        private volatile boolean connected;
        private volatile boolean ended;
        private volatile boolean closing;
        private volatile int writeLimit = DEFAULT_WRITE_LIMIT;
        private volatile int negotiatedMtu;
        private volatile int preferredPhy = Device.PHY_LE_1M;
        private volatile int txPhy = Device.PHY_LE_1M;
        private volatile int rxPhy = Device.PHY_LE_1M;
        private volatile int connectionPriority = CONNECTION_PRIORITY_BALANCED;
        private volatile boolean reliableWrite;
        private final ArrayDeque<PendingWrite> writeQueue = new ArrayDeque<>();
        private boolean writeActive;

        private record PendingWrite(BluetoothGattCharacteristic characteristic, byte[] value, int type) {}

        Gatt(Session session, Device device, GattCallback callback) {
            this.session = session;
            this.device = device;
            this.callback = callback;
        }

        void connect(int transport) {
            if (ended || closing) return;
            if (session == null || (transport != Device.TRANSPORT_LE && transport != Device.TRANSPORT_AUTO)) {
                end(FAILURE, true);
                return;
            }
            session.links.put(id, this);
            session.socket.request("connect", fields("connectionId", id, "address", device.address), new BridgeSocket.Reply() {
                @Override public void accept(JSONObject result) {
                    if (ended || closing) return;
                    if (result == null) { end(FAILURE, true); return; }
                    int limit = result.optInt("maxWriteLength", DEFAULT_WRITE_LIMIT);
                    writeLimit = limit > 0 ? limit : DEFAULT_WRITE_LIMIT;
                    negotiatedMtu = result.optInt("mtu", 0);
                    if (preferredPhy >= Device.PHY_LE_1M && preferredPhy <= Device.PHY_LE_CODED) {
                        txPhy = preferredPhy;
                        rxPhy = preferredPhy;
                    }
                    connected = true;
                    boolean pendingBond = session.pendingBonds.remove(device.address);
                    if (pendingBond) bond();
                    callback.onConnectionStateChange(Gatt.this, SUCCESS, BluetoothProfile.STATE_CONNECTED);
                }

                @Override public void fail(String error) { fail(error, FAILURE); }

                @Override public void fail(String error, int gattStatus) {
                    if (ended || closing) return;
                    end(gattStatus == SUCCESS ? FAILURE : gattStatus, true);
                }
            });
        }

        public Device getDevice() { return device; }
        public List<BluetoothGattService> getServices() { return new ArrayList<>(services); }
        public BluetoothGattService getService(UUID uuid) {
            for (BluetoothGattService service : services) if (service.getUuid().equals(uuid)) return service;
            return null;
        }

        public boolean discoverServices() {
            if (!connected) return false;
            submit("discover", fields("connectionId", id), (result, status) -> {
                int outcome = status;
                if (status == SUCCESS) {
                    try {
                        services = parseServices(result.getJSONArray("services"));
                        device.cacheServices(services);
                        outcome = SUCCESS;
                    } catch (JSONException | IllegalArgumentException ignored) { outcome = FAILURE; }
                }
                callback.onServicesDiscovered(this, outcome);
            });
            return true;
        }

        public boolean readCharacteristic(BluetoothGattCharacteristic characteristic) {
            if (!owns(characteristic)) return false;
            submit("read", key(characteristic), (result, status) -> {
                if (status != SUCCESS) {
                    callback.onCharacteristicRead(this, characteristic, new byte[0], status);
                    return;
                }
                byte[] bytes = decode(result);
                if (bytes == null) {
                    callback.onCharacteristicRead(this, characteristic, new byte[0], FAILURE);
                    return;
                }
                characteristic.setValue(bytes.clone());
                callback.onCharacteristicRead(this, characteristic, bytes, SUCCESS);
            });
            return true;
        }

        public boolean writeCharacteristic(BluetoothGattCharacteristic characteristic) {
            return characteristic != null && writeCharacteristic(characteristic, characteristic.getValue(), characteristic.getWriteType()) == SUCCESS;
        }

        public int writeCharacteristic(BluetoothGattCharacteristic characteristic, byte[] value, int type) {
            if (!owns(characteristic)) return WRITE_ERROR;
            if (value == null || value.length > writeLimit ||
                (type != BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT && type != BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE)) {
                return WRITE_ERROR;
            }
            // Snapshot the payload now (characteristic.setValue() may be called again before the
            // queued write runs); the actual request is issued on the main thread in FIFO order.
            final byte[] payload = value.clone();
            MAIN.post(() -> enqueueWrite(characteristic, payload, type));
            return SUCCESS;
        }

        /** Largest payload per write request: min(mtu - 3, writeLimit), or writeLimit while the MTU is unknown. */
        private int chunkLimit() {
            int mtu = negotiatedMtu;
            return mtu > 0 ? Math.max(1, Math.min(mtu - 3, writeLimit)) : writeLimit;
        }

        /**
         * Characteristic writes (single-block and MTU-sharded) are serialized FIFO per Gatt: a
         * write issued while another is in flight is queued, not started from offset 0. Without
         * this, the server's pending-write offset check (0x07 Invalid offset) would reject both.
         */
        private void enqueueWrite(BluetoothGattCharacteristic characteristic, byte[] value, int type) {
            if (ended || closing || !connected) return;
            writeQueue.addLast(new PendingWrite(characteristic, value, type));
            if (!writeActive) pumpWrite();
        }

        /** Starts the next queued characteristic write, if any. */
        private void pumpWrite() {
            if (ended || closing || !connected) {
                writeQueue.clear();
                writeActive = false;
                return;
            }
            PendingWrite next = writeQueue.pollFirst();
            if (next == null) {
                writeActive = false;
                return;
            }
            writeActive = true;
            if (next.value().length <= chunkLimit()) {
                submit("write", key(next.characteristic(), "value", Base64.encodeToString(next.value(), Base64.NO_WRAP),
                    "withResponse", next.type() == BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT), (result, status) ->
                        completeWrite(next.characteristic(), status));
            } else {
                writeChunked(next.characteristic(), next.value(), next.type(), 0);
            }
        }

        /** Ends one queued write exactly once (onCharacteristicWrite), then continues the FIFO queue. */
        private void completeWrite(BluetoothGattCharacteristic characteristic, int status) {
            if (ended || closing || !connected) {
                writeQueue.clear();
                writeActive = false;
                return;
            }
            callback.onCharacteristicWrite(this, characteristic, status);
            if (ended || closing || !connected) {
                writeQueue.clear();
                writeActive = false;
                return;
            }
            pumpWrite();
        }

        /**
         * P1 MTU sharding: sequential write requests carrying offset + final, one chunk at a
         * time. Intermediate chunks never reach the app callback; the final chunk (or the first
         * failing chunk) reports onCharacteristicWrite(status) exactly once.
         */
        private void writeChunked(BluetoothGattCharacteristic characteristic, byte[] value, int type, int offset) {
            int end = Math.min(value.length, offset + chunkLimit());
            boolean last = end == value.length;
            byte[] chunk = Arrays.copyOfRange(value, offset, end);
            JSONObject request = key(characteristic, "value", Base64.encodeToString(chunk, Base64.NO_WRAP),
                "withResponse", type == BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT,
                "offset", offset, "final", last);
            submit("write", request, (result, status) -> {
                if (status != SUCCESS) {
                    completeWrite(characteristic, status);
                    return;
                }
                if (last) completeWrite(characteristic, SUCCESS);
                else writeChunked(characteristic, value, type, end);
            });
        }

        /**
         * Android semantics: toggles only the local notification/indication registration and
         * never sends a subscribe request. The peripheral subscription is driven by writing the
         * CCCD (0x2902) through writeDescriptor(); notifications are delivered only while both the
         * local registration is enabled and the CCCD subscription succeeded. This keeps one
         * physical subscribe per CCCD enable instead of duplicating server hooks/rules.
         */
        public boolean setCharacteristicNotification(BluetoothGattCharacteristic characteristic, boolean enabled) {
            if (!owns(characteristic) || !canNotify(characteristic)) return false;
            if (enabled) localNotifications.add(characteristic);
            else localNotifications.remove(characteristic);
            return true;
        }

        public boolean writeDescriptor(BluetoothGattDescriptor descriptor) {
            return descriptor != null && writeDescriptor(descriptor, descriptor.getValue()) == SUCCESS;
        }

        public int writeDescriptor(BluetoothGattDescriptor descriptor, byte[] value) {
            if (value == null || !owns(descriptor)) return WRITE_ERROR;
            if (CCCD.equals(descriptor.getUuid())) {
                boolean enableNotification = Arrays.equals(value, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
                boolean enableIndication = Arrays.equals(value, BluetoothGattDescriptor.ENABLE_INDICATION_VALUE);
                boolean disable = Arrays.equals(value, BluetoothGattDescriptor.DISABLE_NOTIFICATION_VALUE);
                if (!enableNotification && !enableIndication && !disable) return WRITE_ERROR;
                BluetoothGattCharacteristic characteristic = descriptor.getCharacteristic();
                // Idempotent CCCD writes: when the mock subscription already matches the requested
                // state, complete the descriptor write without sending a duplicate subscribe that
                // would re-fire server hooks/rules.
                boolean alreadyInTargetState = disable
                    ? !notifications.contains(characteristic)
                    : notifications.contains(characteristic) && indications.contains(characteristic) == enableIndication;
                if (alreadyInTargetState) {
                    descriptor.setValue(value.clone());
                    MAIN.post(() -> {
                        if (connected && !ended && !closing) callback.onDescriptorWrite(this, descriptor, SUCCESS);
                    });
                    return SUCCESS;
                }
                subscribe(characteristic, !disable, disable ? null : enableIndication, (result, status) -> {
                    if (status == SUCCESS) descriptor.setValue(value.clone());
                    callback.onDescriptorWrite(this, descriptor, status);
                });
                return SUCCESS;
            }
            submit("descriptor.write", key(descriptor, "value", Base64.encodeToString(value, Base64.NO_WRAP)), (result, status) -> {
                if (status == SUCCESS) descriptor.setValue(value.clone());
                callback.onDescriptorWrite(this, descriptor, status);
            });
            return SUCCESS;
        }

        public boolean readDescriptor(BluetoothGattDescriptor descriptor) {
            if (!owns(descriptor)) return false;
            BluetoothGattCharacteristic characteristic = descriptor.getCharacteristic();
            if (CCCD.equals(descriptor.getUuid())) {
                MAIN.post(() -> {
                    if (!connected || ended || closing) return;
                    byte[] value = cccdValue(characteristic);
                    descriptor.setValue(value.clone());
                    callback.onDescriptorRead(this, descriptor, SUCCESS, value);
                });
                return true;
            }
            submit("descriptor.read", key(descriptor), (result, status) -> {
                if (status != SUCCESS) {
                    callback.onDescriptorRead(this, descriptor, status, new byte[0]);
                    return;
                }
                byte[] bytes = decode(result);
                if (bytes == null) {
                    callback.onDescriptorRead(this, descriptor, FAILURE, new byte[0]);
                    return;
                }
                descriptor.setValue(bytes.clone());
                callback.onDescriptorRead(this, descriptor, SUCCESS, bytes);
            });
            return true;
        }

        private byte[] cccdValue(BluetoothGattCharacteristic characteristic) {
            if (!notifications.contains(characteristic)) return BluetoothGattDescriptor.DISABLE_NOTIFICATION_VALUE.clone();
            boolean indication = indications.contains(characteristic) ||
                ((characteristic.getProperties() & BluetoothGattCharacteristic.PROPERTY_NOTIFY) == 0 &&
                 (characteristic.getProperties() & BluetoothGattCharacteristic.PROPERTY_INDICATE) != 0);
            return (indication ? BluetoothGattDescriptor.ENABLE_INDICATION_VALUE : BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE).clone();
        }

        public boolean requestMtu(int mtu) {
            if (!connected || closing || mtu < 23 || mtu > 517) return false;
            submit("mtu.request", fields("connectionId", id, "mtu", mtu), (result, status) -> {
                if (status != SUCCESS) {
                    callback.onMtuChanged(this, mtu, status);
                    return;
                }
                int granted = result.optInt("mtu", mtu);
                int limit = result.optInt("maxWriteLength", writeLimit);
                if (limit > 0) writeLimit = limit;
                negotiatedMtu = granted;
                callback.onMtuChanged(this, granted, SUCCESS);
            });
            return true;
        }

        public boolean requestConnectionPriority(int connectionPriority) {
            if (!connected || closing) return false;
            if (connectionPriority != CONNECTION_PRIORITY_BALANCED && connectionPriority != CONNECTION_PRIORITY_HIGH &&
                connectionPriority != CONNECTION_PRIORITY_LOW_POWER && connectionPriority != CONNECTION_PRIORITY_DCK) return false;
            this.connectionPriority = connectionPriority;
            MAIN.post(() -> {
                if (connected && !closing) callback.onConnectionPriorityChanged(this, connectionPriority);
            });
            return true;
        }

        /** Returns the last advertised RSSI of the device (no live RSSI query is sent to the bridge). */
        public boolean readRemoteRssi() {
            if (!connected || closing) return false;
            int rssi = device.rssi;
            MAIN.post(() -> {
                if (connected && !closing) callback.onReadRemoteRssi(this, rssi, SUCCESS);
            });
            return true;
        }

        public boolean beginReliableWrite() {
            if (!connected || closing || reliableWrite) return false;
            reliableWrite = true;
            return true;
        }

        public boolean executeReliableWrite() {
            if (!connected || closing || !reliableWrite) return false;
            reliableWrite = false;
            MAIN.post(() -> {
                if (connected && !closing) callback.onReliableWriteCompleted(this, SUCCESS);
            });
            return true;
        }

        public void abortReliableWrite() { reliableWrite = false; }

        @Deprecated public void abortReliableWrite(Device target) { abortReliableWrite(); }

        public void readPhy() {
            if (!connected || closing) return;
            int tx = txPhy;
            int rx = rxPhy;
            MAIN.post(() -> {
                if (connected && !closing) callback.onPhyRead(this, tx, rx, SUCCESS);
            });
        }

        public void setPreferredPhy(int txPhy, int rxPhy, int phyOptions) {
            if (!connected || closing) return;
            this.txPhy = txPhy;
            this.rxPhy = rxPhy;
            MAIN.post(() -> {
                if (connected && !closing) callback.onPhyUpdate(this, txPhy, rxPhy, SUCCESS);
            });
        }

        /** Reconnects the same mock GATT client after disconnect()/close() (BluetoothGatt.connect). */
        public boolean connect() {
            if (connected) return true;
            if (session == null || session.socket.isClosed()) return false;
            ended = false;
            closing = false;
            MAIN.post(() -> connect(Device.TRANSPORT_LE));
            return true;
        }

        public int getConnectionState(Device remoteDevice) {
            return remoteDevice != null && remoteDevice.address.equals(device.address) && connected && !closing
                ? BluetoothProfile.STATE_CONNECTED : BluetoothProfile.STATE_DISCONNECTED;
        }

        public List<Device> getConnectedDevices() {
            return connected && !closing ? Collections.singletonList(device) : Collections.emptyList();
        }

        public List<Device> getDevicesMatchingConnectionStates(int[] states) {
            int state = getConnectionState(device);
            if (states != null) for (int candidate : states) if (candidate == state) return getConnectedDevices();
            return Collections.emptyList();
        }

        private interface SubscribeReply { void accept(JSONObject result, int status); }

        private void subscribe(BluetoothGattCharacteristic characteristic, boolean enabled, SubscribeReply reply) {
            subscribe(characteristic, enabled, null, reply);
        }

        private void subscribe(BluetoothGattCharacteristic characteristic, boolean enabled, Boolean indication, SubscribeReply reply) {
            submit("subscribe", key(characteristic, "enabled", enabled), (result, status) -> {
                if (status == SUCCESS) {
                    if (enabled) {
                        notifications.add(characteristic);
                        if (indication != null) {
                            if (indication) indications.add(characteristic); else indications.remove(characteristic);
                        }
                    } else {
                        notifications.remove(characteristic);
                        indications.remove(characteristic);
                    }
                }
                reply.accept(result, status);
            });
        }

        public void disconnect() { closing = true; MAIN.post(() -> disconnect(true)); }
        public void close() { closing = true; MAIN.post(() -> disconnect(false)); }

        private void disconnect(boolean notify) {
            if (ended) return;
            boolean registered = session != null && session.links.containsKey(id);
            end(SUCCESS, false);
            if (registered) {
                session.socket.request("disconnect", fields("connectionId", id), result -> {
                    if (notify) callback.onConnectionStateChange(this, result == null ? FAILURE : SUCCESS, BluetoothProfile.STATE_DISCONNECTED);
                });
            } else if (notify) callback.onConnectionStateChange(this, SUCCESS, BluetoothProfile.STATE_DISCONNECTED);
        }

        void end(int status, boolean notify) {
            if (ended) return;
            ended = true;
            connected = false;
            closing = true;
            if (session != null) session.links.remove(id);
            services = Collections.emptyList();
            notifications.clear();
            indications.clear();
            localNotifications.clear();
            // Queued writes die with the link (no callbacks, like an in-flight write on disconnect).
            writeQueue.clear();
            writeActive = false;
            if (notify) callback.onConnectionStateChange(this, status, BluetoothProfile.STATE_DISCONNECTED);
        }

        /** Mock bonding: transition to BONDING, pair the active link, then broadcast BONDED or NONE. */
        void bond() {
            if (closing) return;
            session.setBond(device.address, Device.BOND_BONDING);
            session.socket.request("pair", fields("connectionId", id), new BridgeSocket.Reply() {
                @Override public void accept(JSONObject result) {
                    if (ended || !connected || closing) return;
                    if (result == null) { session.setBond(device.address, Device.BOND_NONE); return; }
                    session.setBond(device.address, Device.BOND_BONDED);
                }
                @Override public void fail(String error) {
                    if (ended || !connected || closing) return;
                    session.setBond(device.address, Device.BOND_NONE);
                }
            });
        }

        void notify(JSONObject frame) {
            if (!connected || closing) return;
            try {
                String serviceUuid = frame.getString("serviceUuid");
                String characteristicUuid = frame.getString("characteristicUuid");
                BluetoothGattService service = getService(UUID.fromString(serviceUuid));
                if (service == null) return;
                BluetoothGattCharacteristic characteristic = service.getCharacteristic(UUID.fromString(characteristicUuid));
                byte[] bytes = decode(frame);
                if (characteristic == null || !notifications.contains(characteristic) || !localNotifications.contains(characteristic) || bytes == null) return;
                characteristic.setValue(bytes.clone());
                try {
                    callback.onCharacteristicChanged(this, characteristic, bytes);
                } finally {
                    if (connected && !closing && frame.optBoolean("ackRequired", false)) {
                        Object value = frame.opt("notificationId");
                        if (value instanceof String notificationId && !notificationId.isEmpty()) {
                            session.socket.request("indication.ack", fields("connectionId", id,
                                "serviceUuid", serviceUuid, "characteristicUuid", characteristicUuid,
                                "notificationId", notificationId), result -> {});
                        }
                    }
                }
            } catch (JSONException | IllegalArgumentException ignored) {}
        }

        private boolean owns(BluetoothGattCharacteristic characteristic) {
            if (!connected || characteristic == null) return false;
            BluetoothGattService service = characteristic.getService();
            return service != null && getService(service.getUuid()) == service && service.getCharacteristic(characteristic.getUuid()) == characteristic;
        }

        private boolean owns(BluetoothGattDescriptor descriptor) {
            if (!connected || descriptor == null) return false;
            BluetoothGattCharacteristic characteristic = descriptor.getCharacteristic();
            if (!owns(characteristic)) return false;
            for (BluetoothGattDescriptor entry : characteristic.getDescriptors()) if (entry == descriptor) return true;
            return false;
        }

        private JSONObject key(BluetoothGattCharacteristic characteristic, Object... extras) {
            JSONObject fields = fields(extras);
            try {
                return fields.put("connectionId", id)
                    .put("serviceUuid", characteristic.getService().getUuid().toString())
                    .put("characteristicUuid", characteristic.getUuid().toString());
            } catch (JSONException error) { throw new IllegalArgumentException(error); }
        }

        private JSONObject key(BluetoothGattDescriptor descriptor, Object... extras) {
            BluetoothGattCharacteristic characteristic = descriptor.getCharacteristic();
            JSONObject fields = fields(extras);
            try {
                return fields.put("connectionId", id)
                    .put("serviceUuid", characteristic.getService().getUuid().toString())
                    .put("characteristicUuid", characteristic.getUuid().toString())
                    .put("descriptorUuid", descriptor.getUuid().toString());
            } catch (JSONException error) { throw new IllegalArgumentException(error); }
        }

        private void submit(String op, JSONObject fields, OpResult response) {
            submit(op, fields, true, response);
        }

        private void submit(String op, JSONObject fields, boolean retryPair, OpResult response) {
            MAIN.post(() -> {
                if (!connected || closing) return;
                session.socket.request(op, fields, new BridgeSocket.Reply() {
                    @Override public void accept(JSONObject result) {
                        if (!connected || closing) return;
                        if (result == null) response.accept(null, FAILURE);
                        else response.accept(result, SUCCESS);
                    }
                    @Override public void fail(String error) {
                        if (!connected || closing) return;
                        if (retryPair && NOT_PAIRED.equals(error)) pairAndRetry(op, fields, response);
                        else response.accept(null, FAILURE);
                    }
                    @Override public void fail(String error, int gattStatus) {
                        if (!connected || closing) return;
                        if (retryPair && NOT_PAIRED.equals(error)) pairAndRetry(op, fields, response);
                        else response.accept(null, gattStatus);
                    }
                });
            });
        }

        private void pairAndRetry(String op, JSONObject fields, OpResult response) {
            session.setBond(device.address, Device.BOND_BONDING);
            session.socket.request("pair", fields("connectionId", id), new BridgeSocket.Reply() {
                @Override public void accept(JSONObject result) {
                    if (!connected || closing) return;
                    if (result == null) { response.accept(null, FAILURE); return; }
                    session.setBond(device.address, Device.BOND_BONDED);
                    submit(op, fields, false, response);
                }
                @Override public void fail(String error) {
                    if (!connected || closing) return;
                    // Pair failures keep the legacy generic FAILURE status for the retried operation.
                    session.setBond(device.address, Device.BOND_NONE);
                    response.accept(null, FAILURE);
                }
                @Override public void fail(String error, int gattStatus) {
                    fail(error);
                }
            });
        }

        private static byte[] decode(JSONObject frame) {
            if (frame == null) return null;
            try { return Base64.decode(frame.getString("value"), Base64.DEFAULT); }
            catch (JSONException | IllegalArgumentException error) { return null; }
        }

        private static boolean canNotify(BluetoothGattCharacteristic characteristic) {
            return (characteristic.getProperties() & (BluetoothGattCharacteristic.PROPERTY_NOTIFY | BluetoothGattCharacteristic.PROPERTY_INDICATE)) != 0;
        }

        private static List<BluetoothGattService> parseServices(JSONArray records) throws JSONException {
            List<BluetoothGattService> services = new ArrayList<>();
            for (int index = 0; index < records.length(); index++) {
                JSONObject record = records.getJSONObject(index);
                var service = new BluetoothGattService(UUID.fromString(record.getString("uuid")), BluetoothGattService.SERVICE_TYPE_PRIMARY);
                JSONArray entries = record.getJSONArray("characteristics");
                for (int entryIndex = 0; entryIndex < entries.length(); entryIndex++) {
                    JSONObject entry = entries.getJSONObject(entryIndex);
                    int properties = entry.getInt("properties");
                    var characteristic = new BluetoothGattCharacteristic(UUID.fromString(entry.getString("uuid")), properties,
                        BluetoothGattCharacteristic.PERMISSION_READ | BluetoothGattCharacteristic.PERMISSION_WRITE);
                    JSONArray descriptors = entry.optJSONArray("descriptors");
                    if (descriptors != null) for (int descriptorIndex = 0; descriptorIndex < descriptors.length(); descriptorIndex++) {
                        JSONObject descriptorRecord = descriptors.getJSONObject(descriptorIndex);
                        UUID descriptorUuid = UUID.fromString(descriptorRecord.getString("uuid"));
                        if (CCCD.equals(descriptorUuid)) continue;
                        int permission = 0;
                        if (descriptorRecord.optBoolean("readable", false)) permission |= BluetoothGattDescriptor.PERMISSION_READ;
                        if (descriptorRecord.optBoolean("writable", false)) permission |= BluetoothGattDescriptor.PERMISSION_WRITE;
                        characteristic.addDescriptor(new BluetoothGattDescriptor(descriptorUuid, permission));
                    }
                    if (canNotify(characteristic)) characteristic.addDescriptor(new BluetoothGattDescriptor(CCCD,
                        BluetoothGattDescriptor.PERMISSION_READ | BluetoothGattDescriptor.PERMISSION_WRITE));
                    service.addCharacteristic(characteristic);
                }
                services.add(service);
            }
            return services;
        }
    }
}
