package dev.ble2wifi;

import static dev.ble2wifi.BridgeSocket.fields;

import android.annotation.SuppressLint;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.BluetoothStatusCodes;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelUuid;
import android.security.NetworkSecurityPolicy;
import android.util.Base64;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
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
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final Adapter ADAPTER = new Adapter();
    private static final Manager MANAGER = new Manager();
    private static volatile Session configured;

    private BridgeBle() {}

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
        return type == Manager.class ? type.cast(MANAGER) : context.getSystemService(type);
    }

    private static final class Session {
        final BridgeSocket socket;
        final Map<String, Gatt> links = new LinkedHashMap<>();
        Scan scan;

        Session(Request endpoint) { socket = new BridgeSocket(MAIN, endpoint, this::event); }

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
    }

    public static final class Adapter {
        public static final int STATE_ON = 12;
        public static final int STATE_OFF = 10;

        private final Scanner scanner = new Scanner();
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
            return new Device(address, null);
        }
        public static boolean checkBluetoothAddress(String address) { return address != null && address.matches("[0-9A-F]{2}(:[0-9A-F]{2}){5}"); }
    }

    public static final class Device {
        public static final int TRANSPORT_AUTO = 0;
        public static final int TRANSPORT_LE = 2;
        private final String address;
        private final String name;

        Device(String address, String name) { this.address = address; this.name = name; }
        public String getAddress() { return address; }
        public String getName() { return name; }
        @Override public int hashCode() { return address.hashCode(); }
        @Override public boolean equals(Object other) { return other instanceof Device device && address.equals(device.address); }
        @Override public String toString() { return address; }

        public Gatt connectGatt(Context context, boolean autoConnect, GattCallback callback) {
            return connectGatt(context, autoConnect, callback, TRANSPORT_LE);
        }

        public Gatt connectGatt(Context context, boolean autoConnect, GattCallback callback, int transport) {
            Objects.requireNonNull(context);
            Gatt gatt = new Gatt(configured, this, Objects.requireNonNull(callback));
            MAIN.post(() -> gatt.connect(transport));
            return gatt;
        }
    }

    private record Scan(String id, ScanCallback callback, List<ScanFilter> filters) {}

    public static final class Scanner {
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
        public static final int SCAN_FAILED_INTERNAL_ERROR = 3;
        public static final int SCAN_FAILED_FEATURE_UNSUPPORTED = 4;
        public void onScanResult(int callbackType, ScanResult result) {}
        public void onBatchScanResults(List<ScanResult> results) {}
        public void onScanFailed(int errorCode) {}
    }

    public static final class ScanResult {
        private final Device device;
        private final int rssi;
        private final ScanRecord record;

        ScanResult(Device device, int rssi, ScanRecord record) { this.device = device; this.rssi = rssi; this.record = record; }
        public Device getDevice() { return device; }
        public int getRssi() { return rssi; }
        public ScanRecord getScanRecord() { return record; }
        public boolean isConnectable() { return true; }
    }

    public static final class ScanRecord {
        private final String name;
        private final List<ParcelUuid> uuids;

        ScanRecord(String name, List<ParcelUuid> uuids) { this.name = name; this.uuids = uuids; }
        public String getDeviceName() { return name; }
        public List<ParcelUuid> getServiceUuids() { return new ArrayList<>(uuids); }

        static ScanRecord parse(JSONObject frame) {
            var uuids = new ArrayList<ParcelUuid>();
            JSONArray values = frame.optJSONArray("serviceUuids");
            if (values != null) for (int index = 0; index < values.length(); index++) {
                try { uuids.add(ParcelUuid.fromString(values.getString(index))); }
                catch (JSONException | IllegalArgumentException ignored) {}
            }
            return new ScanRecord(frame.optString("name", null), uuids);
        }
    }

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
        public void onDescriptorWrite(Gatt gatt, BluetoothGattDescriptor descriptor, int status) {}
    }

    @SuppressWarnings("deprecation")
    public static final class Gatt {
        public static final int GATT_SUCCESS = SUCCESS;
        public static final int GATT_FAILURE = FAILURE;

        private final Session session;
        private final Device device;
        private final GattCallback callback;
        private final String id = UUID.randomUUID().toString();
        private final java.util.HashSet<BluetoothGattCharacteristic> notifications = new java.util.HashSet<>();
        private volatile List<BluetoothGattService> services = java.util.Collections.emptyList();
        private volatile boolean connected;
        private volatile boolean ended;

        Gatt(Session session, Device device, GattCallback callback) {
            this.session = session;
            this.device = device;
            this.callback = callback;
        }

        void connect(int transport) {
            if (ended) return;
            if (session == null || (transport != Device.TRANSPORT_LE && transport != Device.TRANSPORT_AUTO)) {
                end(FAILURE, true);
                return;
            }
            session.links.put(id, this);
            session.socket.request("connect", fields("connectionId", id, "address", device.address), result -> {
                if (ended) return;
                if (result == null) end(FAILURE, true);
                else {
                    connected = true;
                    callback.onConnectionStateChange(this, SUCCESS, BluetoothProfile.STATE_CONNECTED);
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
            submit("discover", fields("connectionId", id), result -> {
                int status = FAILURE;
                if (result != null) try {
                    services = parseServices(result.getJSONArray("services"));
                    status = SUCCESS;
                } catch (JSONException | IllegalArgumentException ignored) {}
                callback.onServicesDiscovered(this, status);
            });
            return true;
        }

        public boolean readCharacteristic(BluetoothGattCharacteristic characteristic) {
            if (!owns(characteristic)) return false;
            submit("read", key(characteristic), result -> {
                byte[] bytes = decode(result);
                if (bytes != null) characteristic.setValue(bytes.clone());
                callback.onCharacteristicRead(this, characteristic, bytes == null ? new byte[0] : bytes, bytes == null ? FAILURE : SUCCESS);
            });
            return true;
        }

        public boolean writeCharacteristic(BluetoothGattCharacteristic characteristic) {
            return characteristic != null && writeCharacteristic(characteristic, characteristic.getValue(), characteristic.getWriteType()) == SUCCESS;
        }

        public int writeCharacteristic(BluetoothGattCharacteristic characteristic, byte[] value, int type) {
            if (!owns(characteristic)) return WRITE_ERROR;
            if (value == null || value.length > 512 ||
                (type != BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT && type != BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE)) {
                return WRITE_ERROR;
            }
            submit("write", key(characteristic, "value", Base64.encodeToString(value, Base64.NO_WRAP),
                "withResponse", type == BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT), result ->
                    callback.onCharacteristicWrite(this, characteristic, result == null ? FAILURE : SUCCESS));
            return SUCCESS;
        }

        public boolean setCharacteristicNotification(BluetoothGattCharacteristic characteristic, boolean enabled) {
            if (!owns(characteristic) || !canNotify(characteristic)) return false;
            subscribe(characteristic, enabled, result -> {});
            return true;
        }

        public boolean writeDescriptor(BluetoothGattDescriptor descriptor) {
            return descriptor != null && writeDescriptor(descriptor, descriptor.getValue()) == SUCCESS;
        }

        public int writeDescriptor(BluetoothGattDescriptor descriptor, byte[] value) {
            if (descriptor == null || !CCCD.equals(descriptor.getUuid())) return WRITE_ERROR;
            BluetoothGattCharacteristic characteristic = descriptor.getCharacteristic();
            if (!owns(characteristic)) return WRITE_ERROR;
            boolean enabled = Arrays.equals(value, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE) ||
                Arrays.equals(value, BluetoothGattDescriptor.ENABLE_INDICATION_VALUE);
            if (!enabled && !Arrays.equals(value, BluetoothGattDescriptor.DISABLE_NOTIFICATION_VALUE)) return WRITE_ERROR;
            subscribe(characteristic, enabled, result -> callback.onDescriptorWrite(this, descriptor, result == null ? FAILURE : SUCCESS));
            return SUCCESS;
        }

        private void subscribe(BluetoothGattCharacteristic characteristic, boolean enabled, BridgeSocket.Reply reply) {
            submit("subscribe", key(characteristic, "enabled", enabled), result -> {
                if (result != null) {
                    if (enabled) notifications.add(characteristic); else notifications.remove(characteristic);
                }
                reply.accept(result);
            });
        }

        public void disconnect() { MAIN.post(() -> disconnect(true)); }
        public void close() { MAIN.post(() -> disconnect(false)); }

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
            if (session != null) session.links.remove(id);
            services = java.util.Collections.emptyList();
            notifications.clear();
            if (notify) callback.onConnectionStateChange(this, status, BluetoothProfile.STATE_DISCONNECTED);
        }

        void notify(JSONObject frame) {
            if (!connected) return;
            try {
                BluetoothGattService service = getService(UUID.fromString(frame.getString("serviceUuid")));
                if (service == null) return;
                BluetoothGattCharacteristic characteristic = service.getCharacteristic(UUID.fromString(frame.getString("characteristicUuid")));
                byte[] bytes = decode(frame);
                if (characteristic == null || !notifications.contains(characteristic) || bytes == null) return;
                characteristic.setValue(bytes.clone());
                callback.onCharacteristicChanged(this, characteristic, bytes);
            } catch (JSONException | IllegalArgumentException ignored) {}
        }

        private boolean owns(BluetoothGattCharacteristic characteristic) {
            if (!connected || characteristic == null) return false;
            BluetoothGattService service = characteristic.getService();
            return service != null && getService(service.getUuid()) == service && service.getCharacteristic(characteristic.getUuid()) == characteristic;
        }

        private JSONObject key(BluetoothGattCharacteristic characteristic, Object... extras) {
            JSONObject fields = fields(extras);
            try {
                return fields.put("connectionId", id)
                    .put("serviceUuid", characteristic.getService().getUuid().toString())
                    .put("characteristicUuid", characteristic.getUuid().toString());
            } catch (JSONException error) { throw new IllegalArgumentException(error); }
        }

        private void submit(String op, JSONObject fields, BridgeSocket.Reply response) {
            MAIN.post(() -> {
                if (!connected) return;
                session.socket.request(op, fields, result -> { if (connected) response.accept(result); });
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
