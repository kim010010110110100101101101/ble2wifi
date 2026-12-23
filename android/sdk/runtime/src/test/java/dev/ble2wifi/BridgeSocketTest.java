package dev.ble2wifi;

import static dev.ble2wifi.TestSupport.advanceMain;
import static dev.ble2wifi.TestSupport.await;
import static dev.ble2wifi.TestSupport.awaitMain;
import static dev.ble2wifi.TestSupport.pumpMain;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.os.Handler;
import android.os.Looper;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;
import okhttp3.Request;
import okio.ByteString;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

/**
 * Local JVM tests for BridgeSocket's wire protocol: v1 request frames, ok/error results,
 * optional gattStatus routing, events, malformed-frame handling, 128-pending cap, local close and
 * the 8 s per-request timeout (which must fail only the timed-out request, not close the session).
 * A real local WebSocket server runs inside MockWebServer; the Robolectric main looper delivers
 * callbacks and delayed timeout tasks deterministically.
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public final class BridgeSocketTest {
    private ScriptedWebSocketServer server;
    private BridgeSocket socket;
    private final List<JSONObject> events = Collections.synchronizedList(new ArrayList<>());
    private final List<String> legacyFails = Collections.synchronizedList(new ArrayList<>());
    private final List<String> statusFails = Collections.synchronizedList(new ArrayList<>());
    private final List<JSONObject> accepted = Collections.synchronizedList(new ArrayList<>());

    /** Records which Reply overload the socket calls; fail(String, int) is NOT forwarded to fail(String). */
    private final class RecordingReply implements BridgeSocket.Reply {
        @Override public void accept(JSONObject result) { accepted.add(result); }
        @Override public void fail(String error) { legacyFails.add(error); }
        @Override public void fail(String error, int gattStatus) { statusFails.add(error + "#" + gattStatus); }
    }

    @Before public void setUp() throws Exception {
        server = new ScriptedWebSocketServer();
        socket = new BridgeSocket(new Handler(Looper.getMainLooper()),
            new Request.Builder().url(server.url()).build(), events::add);
    }

    @After public void tearDown() {
        if (socket != null) socket.close();
        pumpMain();
        if (server != null) server.shutdown();
        pumpMain();
    }

    @Test public void requestSendsV1FrameAndDeliversSuccessResult() throws Exception {
        server.onText((request, webSocket) -> {
            try {
                webSocket.send(ScriptedWebSocketServer.ok(request.getString("id"),
                    new JSONObject().put("value", 86).put("maxWriteLength", 1024)).toString());
            } catch (Exception error) { throw new RuntimeException(error); }
        });
        socket.request("read", BridgeSocket.fields("connectionId", "c1", "count", 7, "flag", true), new RecordingReply());
        awaitMain(() -> accepted.size() == 1, 4000);

        assertEquals(1, server.requests.size());
        JSONObject request = server.requests.get(0);
        assertEquals(1, request.getInt("v"));
        assertEquals("request", request.getString("kind"));
        assertEquals("read", request.getString("op"));
        assertEquals("c1", request.getString("connectionId"));
        assertEquals(7, request.getInt("count"));
        assertTrue(request.getBoolean("flag"));
        assertNotNull(request.getString("id"));
        assertEquals(86, accepted.get(0).getInt("value"));
        assertTrue(legacyFails.isEmpty());
        assertTrue(statusFails.isEmpty());
        assertTrue(events.isEmpty());
        assertFalse(socket.isClosed());
        assertTrue("server handler errors: " + server.handlerErrors, server.handlerErrors.isEmpty());
    }

    @Test public void failureWithoutGattStatusUsesLegacyFailOnly() {
        server.onText((request, webSocket) -> ScriptedWebSocketServer.replyFail(webSocket, request, "Link is not paired", null));
        socket.request("read", BridgeSocket.fields("x", 1), new RecordingReply());
        awaitMain(() -> !legacyFails.isEmpty(), 4000);
        assertEquals(List.of("Link is not paired"), legacyFails);
        assertTrue(statusFails.isEmpty());
        assertTrue(accepted.isEmpty());
        assertFalse(socket.isClosed());
    }

    @Test public void gattStatusOnlyRoutesForStatuses1To255() {
        int[] statuses = { 2, 255, 0, 256, -1 };
        server.onText((request, webSocket) -> {
            int index = request.optInt("index", 0);
            ScriptedWebSocketServer.replyFail(webSocket, request, "fail-" + statuses[index], statuses[index]);
        });
        for (int index = 0; index < statuses.length; index++) {
            socket.request("read", BridgeSocket.fields("index", index), new RecordingReply());
        }
        awaitMain(() -> legacyFails.size() + statusFails.size() == statuses.length, 5000);
        List<String> sortedStatus = new ArrayList<>(statusFails);
        Collections.sort(sortedStatus);
        assertEquals(List.of("fail-2#2", "fail-255#255"), sortedStatus);
        List<String> sortedLegacy = new ArrayList<>(legacyFails);
        Collections.sort(sortedLegacy);
        assertEquals(List.of("fail--1", "fail-0", "fail-256"), sortedLegacy);
        assertTrue(accepted.isEmpty());
        assertFalse(socket.isClosed());
    }

    @Test public void eventsAreDispatchedAndUnknownResultIdsAreIgnored() throws Exception {
        server.onText((request, webSocket) -> {
            try {
                webSocket.send(ScriptedWebSocketServer.event("scan.result",
                    new JSONObject().put("scanId", "s1").put("address", "02:00:00:00:00:B1")).toString());
                webSocket.send(ScriptedWebSocketServer.ok("not-the-request-id", new JSONObject().put("value", 1)).toString());
                webSocket.send(ScriptedWebSocketServer.ok(request.getString("id"), new JSONObject().put("value", 2)).toString());
            } catch (Exception error) { throw new RuntimeException(error); }
        });
        socket.request("scan.start", BridgeSocket.fields("scanId", "s1"), new RecordingReply());
        awaitMain(() -> accepted.size() == 1, 4000);
        assertEquals(1, events.size());
        assertEquals("scan.result", events.get(0).getString("event"));
        assertEquals("s1", events.get(0).getString("scanId"));
        assertEquals(2, accepted.get(0).getInt("value"));
        assertTrue(legacyFails.isEmpty());
        assertFalse(socket.isClosed());
    }

    @Test public void malformedJsonClosesSocketAndFailsPendingRequests() {
        server.onText((request, webSocket) -> webSocket.send("this is not json"));
        socket.request("read", BridgeSocket.fields("x", 1), new RecordingReply());
        awaitMain(() -> socket.isClosed(), 4000);
        awaitMain(() -> !legacyFails.isEmpty() && !events.isEmpty(), 4000);
        assertEquals(1, legacyFails.size());
        assertNull(legacyFails.get(0));
        assertEquals(1, events.size());
        assertNull(events.get(0));
        assertTrue(accepted.isEmpty());
        assertTrue(statusFails.isEmpty());
    }

    @Test public void unsupportedProtocolVersionClosesSocket() throws Exception {
        server.onText((request, webSocket) -> {
            try {
                webSocket.send(new JSONObject().put("v", 2).put("kind", "event").put("event", "scan.result").toString());
            } catch (Exception error) { throw new RuntimeException(error); }
        });
        socket.request("read", BridgeSocket.fields("x", 1), new RecordingReply());
        awaitMain(() -> socket.isClosed(), 4000);
        awaitMain(() -> legacyFails.size() == 1 && events.size() == 1, 4000);
        assertNull(legacyFails.get(0));
        assertNull(events.get(0));
        assertTrue(accepted.isEmpty());
    }

    @Test public void binaryServerFrameClosesSocket() {
        server.onText((request, webSocket) -> {
            assertTrue(webSocket.send(ByteString.of((byte) 1, (byte) 2, (byte) 3)));
        });
        socket.request("read", BridgeSocket.fields("x", 1), new RecordingReply());
        awaitMain(() -> socket.isClosed(), 4000);
        awaitMain(() -> legacyFails.size() == 1 && events.size() == 1, 4000);
        assertNull(legacyFails.get(0));
        assertNull(events.get(0));
    }

    @Test public void closeFailsPendingRequestsAndRejectsLaterOnesLocally() {
        server.onText((request, webSocket) -> { /* hold the request open */ });
        socket.request("read", BridgeSocket.fields("x", 1), new RecordingReply());
        awaitMain(() -> server.requests.size() == 1, 4000);
        assertTrue(legacyFails.isEmpty());

        socket.close();
        assertTrue(socket.isClosed());
        assertEquals(1, legacyFails.size());
        assertNull(legacyFails.get(0));
        assertEquals(1, events.size());
        assertNull(events.get(0));
        socket.close(); // idempotent: no duplicate fail/event
        assertEquals(1, legacyFails.size());
        assertEquals(1, events.size());

        socket.request("read", BridgeSocket.fields("x", 2), new RecordingReply());
        assertEquals(1, accepted.size());
        assertNull(accepted.get(0));
        pumpMain();
        assertEquals(1, server.requests.size());
    }

    @Test public void oversizedOutboundRequestIsRejectedLocally() throws Exception {
        server.onText((request, webSocket) -> ScriptedWebSocketServer.replyOk(webSocket, request, null));
        char[] huge = new char[70000];
        Arrays.fill(huge, 'x');
        socket.request("write", BridgeSocket.fields("value", new String(huge)), new RecordingReply());
        assertEquals(1, accepted.size());
        assertNull(accepted.get(0));
        assertFalse(socket.isClosed());
        assertTrue(server.requests.isEmpty());

        socket.request("read", BridgeSocket.fields("x", 1), new RecordingReply());
        awaitMain(() -> accepted.size() == 2, 4000);
        assertNotNull(accepted.get(1));
        assertEquals(1, server.requests.size());
        assertEquals("read", server.requests.get(0).getString("op"));
    }

    @Test public void pendingRequestCapRejectsOverflow() {
        server.onText((request, webSocket) -> { /* never reply */ });
        for (int index = 0; index < 128; index++) {
            socket.request("hold", BridgeSocket.fields("index", index), new RecordingReply());
        }
        awaitMain(() -> server.requests.size() == 128, 8000);
        assertTrue(accepted.isEmpty());
        socket.request("hold", BridgeSocket.fields("index", 128), new RecordingReply());
        assertEquals(1, accepted.size());
        assertNull(accepted.get(0));
        assertFalse(socket.isClosed());
        pumpMain();
        assertEquals(128, server.requests.size());
        socket.close();
        assertEquals(128, legacyFails.size());
        for (String failure : legacyFails) assertNull(failure);
        assertEquals(1, events.size());
        assertNull(events.get(0));
    }

    /**
     * Regression test for the 8 s request timeout: it used to call close(), tearing down the
     * WebSocket and failing every other pending request. Now only the timed-out request fails,
     * the socket stays open for new requests, and a late reply for the timed-out id is ignored.
     */
    @Test public void requestTimeoutFailsOnlyTimedOutRequestAndKeepsSocketOpen() throws Exception {
        AtomicReference<JSONObject> slow = new AtomicReference<>();
        server.onText((request, webSocket) -> {
            if ("slow".equals(request.optString("op"))) { slow.set(request); return; }
            try {
                webSocket.send(ScriptedWebSocketServer.ok(request.getString("id"), new JSONObject().put("value", 1)).toString());
            } catch (Exception error) { throw new RuntimeException(error); }
        });
        socket.request("slow", BridgeSocket.fields("x", 1), new RecordingReply());
        awaitMain(() -> slow.get() != null, 4000);

        advanceMain(7900);
        assertFalse(socket.isClosed());
        assertTrue(legacyFails.isEmpty());
        assertTrue(events.isEmpty());

        // A fast request issued while the slow one is still pending (and just before its timeout)
        // completes normally; only the slow request's clock is near its deadline.
        socket.request("fast", BridgeSocket.fields("x", 2), new RecordingReply());
        awaitMain(() -> accepted.size() == 1, 4000);
        assertEquals(1, accepted.get(0).getInt("value"));

        advanceMain(200); // now past 8000 ms for the slow request only (fast is due at ~15.9 s)
        awaitMain(() -> !legacyFails.isEmpty(), 4000);
        assertEquals(1, legacyFails.size());
        assertTrue(legacyFails.get(0), legacyFails.get(0).contains("timed out"));
        assertTrue(legacyFails.get(0), legacyFails.get(0).contains("slow"));
        assertTrue(statusFails.isEmpty());
        assertFalse("timeout must not close the shared session", socket.isClosed());
        assertTrue("timeout must not emit a null close event", events.isEmpty());
        assertEquals(1, accepted.size());

        // A late reply for the timed-out id is ignored and must not corrupt the socket.
        server.send(ScriptedWebSocketServer.ok(slow.get().getString("id"), new JSONObject().put("value", 99)));
        pumpMain();
        try { Thread.sleep(80); } catch (InterruptedException interrupted) { Thread.currentThread().interrupt(); }
        pumpMain();
        assertEquals(1, accepted.size());
        assertEquals(1, legacyFails.size());
        assertFalse(socket.isClosed());

        // The same WebSocket is still usable for subsequent requests.
        socket.request("fast", BridgeSocket.fields("x", 3), new RecordingReply());
        awaitMain(() -> accepted.size() == 2, 4000);
        assertEquals(1, accepted.get(1).getInt("value"));
        assertEquals(3, server.requests.size());
        assertTrue(events.isEmpty());
    }

    @Test public void multipleSlowRequestsTimeOutIndependently() {
        server.onText((request, webSocket) -> { /* never reply */ });
        socket.request("slow-a", BridgeSocket.fields("x", 1), new RecordingReply());
        awaitMain(() -> server.requests.size() == 1, 4000);
        advanceMain(4000);
        socket.request("slow-b", BridgeSocket.fields("x", 2), new RecordingReply());
        awaitMain(() -> server.requests.size() == 2, 4000);
        advanceMain(4000); // t=8000: only slow-a times out; slow-b is due at t=12000
        awaitMain(() -> legacyFails.size() == 1, 4000);
        assertTrue(legacyFails.get(0).contains("slow-a"));
        assertFalse(socket.isClosed());
        advanceMain(4000); // t=12000: slow-b times out too
        awaitMain(() -> legacyFails.size() == 2, 4000);
        assertTrue(legacyFails.get(1).contains("slow-b"));
        assertFalse(socket.isClosed());
        assertTrue(events.isEmpty());
        assertEquals(0, accepted.size());
    }
}
