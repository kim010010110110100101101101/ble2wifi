package dev.ble2wifi;

import static org.junit.Assert.fail;

import android.os.Looper;
import java.time.Duration;
import java.util.function.BooleanSupplier;
import org.robolectric.Shadows;

/** Shared helpers for Robolectric looper pumping and real-time waits in local SDK tests. */
final class TestSupport {
    private TestSupport() {}

    /** Runs all tasks currently due on the main looper; never advances the Robolectric clock. */
    static void pumpMain() {
        Shadows.shadowOf(Looper.getMainLooper()).idle();
    }

    /** Advances the Robolectric main-looper clock, firing due delayed tasks (e.g. 8 s timeouts). */
    static void advanceMain(long millis) {
        Shadows.shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(millis));
    }

    /** Pumps the main looper until the condition holds. Real time only; the fake clock is frozen. */
    static void awaitMain(BooleanSupplier condition, long timeoutMs) {
        long deadline = System.nanoTime() + timeoutMs * 1_000_000L;
        while (!condition.getAsBoolean()) {
            if (System.nanoTime() > deadline) fail("Timed out after " + timeoutMs + " ms waiting for main-looper condition");
            pumpMain();
            try { Thread.sleep(5); } catch (InterruptedException interrupted) { Thread.currentThread().interrupt(); fail("Interrupted"); }
        }
        pumpMain();
    }

    /**
     * Clears BridgeBle static state between tests (configured session, app context, mock adapter
     * name, device aliases and receiver proxies) without adding test-only public API to the SDK.
     */
    static void resetBridge() {
        try {
            java.lang.reflect.Field configuredField = BridgeBle.class.getDeclaredField("configured");
            configuredField.setAccessible(true);
            Object session = configuredField.get(null);
            if (session != null) {
                java.lang.reflect.Field socketField = session.getClass().getDeclaredField("socket");
                socketField.setAccessible(true);
                BridgeSocket socket = (BridgeSocket) socketField.get(session);
                if (socket != null) socket.close();
                configuredField.set(null, null);
            }
            java.lang.reflect.Field contextField = BridgeBle.class.getDeclaredField("appContext");
            contextField.setAccessible(true);
            contextField.set(null, null);
            Object adapter = BridgeBle.Adapter.getDefaultAdapter();
            java.lang.reflect.Field nameField = adapter.getClass().getDeclaredField("localName");
            nameField.setAccessible(true);
            nameField.set(adapter, "BLE2WiFi Mock");
            java.lang.reflect.Field aliasesField = BridgeBle.Device.class.getDeclaredField("ALIASES");
            aliasesField.setAccessible(true);
            ((java.util.Map<?, ?>) aliasesField.get(null)).clear();
            java.lang.reflect.Field proxiesField = BridgeBle.class.getDeclaredField("PROXIES");
            proxiesField.setAccessible(true);
            ((java.util.Map<?, ?>) proxiesField.get(null)).clear();
        } catch (ReflectiveOperationException error) {
            throw new AssertionError("Unable to reset BridgeBle static state", error);
        }
        pumpMain();
    }

    /** Pumps the main looper for a real-time window so in-flight WebSocket frames are delivered. */
    static void settleMain(long millis) {
        long deadline = System.nanoTime() + millis * 1_000_000L;
        while (System.nanoTime() < deadline) {
            pumpMain();
            try { Thread.sleep(10); } catch (InterruptedException interrupted) { Thread.currentThread().interrupt(); fail("Interrupted"); }
        }
        pumpMain();
    }

    /** Real-time wait for conditions produced on background threads (server reader, OkHttp). */
    static void await(BooleanSupplier condition, long timeoutMs) {
        long deadline = System.nanoTime() + timeoutMs * 1_000_000L;
        while (!condition.getAsBoolean()) {
            if (System.nanoTime() > deadline) fail("Timed out after " + timeoutMs + " ms waiting for background condition");
            try { Thread.sleep(5); } catch (InterruptedException interrupted) { Thread.currentThread().interrupt(); fail("Interrupted"); }
        }
    }
}