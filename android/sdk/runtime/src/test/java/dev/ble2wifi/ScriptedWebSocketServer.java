package dev.ble2wifi;

import static org.junit.Assert.fail;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.function.BiConsumer;
import java.util.function.Consumer;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okhttp3.mockwebserver.MockResponse;
import okhttp3.mockwebserver.MockWebServer;
import okio.ByteString;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Real local WebSocket server (OkHttp MockWebServer) that captures client JSON frames and lets
 * each test script replies/events. Runs on its own threads; tests pump the Robolectric main looper
 * to deliver replies into BridgeSocket/BridgeBle.
 */
final class ScriptedWebSocketServer {
    private final MockWebServer server = new MockWebServer();
    private final CountDownLatch opened = new CountDownLatch(1);
    final List<JSONObject> requests = Collections.synchronizedList(new ArrayList<>());
    final List<String> rawFrames = Collections.synchronizedList(new ArrayList<>());
    final List<Throwable> handlerErrors = Collections.synchronizedList(new ArrayList<>());
    private volatile WebSocket socket;
    private volatile BiConsumer<JSONObject, WebSocket> textHandler;
    private volatile Consumer<WebSocket> binaryHandler;
    private volatile Consumer<String> rawTextHandler;

    ScriptedWebSocketServer() {
        try {
            server.enqueue(new MockResponse().withWebSocketUpgrade(new WebSocketListener() {
                @Override public void onOpen(WebSocket webSocket, Response response) {
                    socket = webSocket;
                    opened.countDown();
                }

                @Override public void onMessage(WebSocket webSocket, String text) {
                    rawFrames.add(text);
                    Consumer<String> rawHandler = rawTextHandler;
                    if (rawHandler != null) {
                        try { rawHandler.accept(text); } catch (Throwable error) { handlerErrors.add(error); }
                        return;
                    }
                    try {
                        JSONObject frame = new JSONObject(text);
                        requests.add(frame);
                        BiConsumer<JSONObject, WebSocket> handler = textHandler;
                        if (handler != null) handler.accept(frame, webSocket);
                    } catch (Throwable error) {
                        handlerErrors.add(error);
                        try { webSocket.close(1000, "handler error"); } catch (RuntimeException ignored) {}
                    }
                }

                @Override public void onMessage(WebSocket webSocket, ByteString bytes) {
                    Consumer<WebSocket> handler = binaryHandler;
                    if (handler != null) handler.accept(webSocket);
                }

                @Override public void onClosing(WebSocket webSocket, int code, String reason) {
                    webSocket.close(1000, null);
                }

                @Override public void onFailure(WebSocket webSocket, Throwable error, Response response) {
                    // Expected when the client cancels/closes the connection.
                }
            }));
            server.start(java.net.InetAddress.getByName("127.0.0.1"), 0);
        } catch (java.io.IOException error) {
            throw new RuntimeException(error);
        }
    }

    String url() { return "ws://127.0.0.1:" + server.getPort() + "/ble"; }

    int port() { return server.getPort(); }

    void onText(BiConsumer<JSONObject, WebSocket> handler) { this.textHandler = handler; }

    void onBinary(Consumer<WebSocket> handler) { this.binaryHandler = handler; }

    void onRawText(Consumer<String> handler) { this.rawTextHandler = handler; }

    WebSocket awaitOpen() {
        try {
            if (!opened.await(5, TimeUnit.SECONDS)) fail("WebSocket server never received the upgrade");
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            fail("Interrupted waiting for WebSocket upgrade");
        }
        return socket;
    }

    void send(String text) {
        WebSocket open = awaitOpen();
        if (!open.send(text)) fail("Server WebSocket.send failed (client closed?)");
    }

    void send(JSONObject frame) { send(frame.toString()); }

    void sendBinary(ByteString bytes) {
        WebSocket open = awaitOpen();
        if (!open.send(bytes)) fail("Server WebSocket.send(binary) failed");
    }

    private static void copyInto(JSONObject target, JSONObject source) throws JSONException {
        java.util.Iterator<String> keys = source.keys();
        while (keys.hasNext()) {
            String key = keys.next();
            target.put(key, source.get(key));
        }
    }

    static JSONObject ok(String id, JSONObject fields) throws JSONException {
        JSONObject result = new JSONObject().put("v", 1).put("kind", "result").put("id", id).put("ok", true);
        if (fields != null) copyInto(result, fields);
        return result;
    }

    static JSONObject ok(String id) throws JSONException { return ok(id, null); }

    static JSONObject errorResult(String id, String error, Integer gattStatus) throws JSONException {
        JSONObject result = new JSONObject().put("v", 1).put("kind", "result").put("id", id).put("ok", false).put("error", error);
        if (gattStatus != null) result.put("gattStatus", gattStatus.intValue());
        return result;
    }

    static JSONObject event(String name, JSONObject fields) throws JSONException {
        JSONObject event = new JSONObject().put("v", 1).put("kind", "event").put("event", name);
        if (fields != null) copyInto(event, fields);
        return event;
    }

    /** Replies to the request as ok with extra fields (none when fields is null). */
    static void replyOk(WebSocket webSocket, JSONObject request, JSONObject fields) {
        try {
            webSocket.send(ok(request.getString("id"), fields).toString());
        } catch (JSONException error) { throw new RuntimeException(error); }
    }

    static void replyFail(WebSocket webSocket, JSONObject request, String error, Integer gattStatus) {
        try {
            webSocket.send(errorResult(request.getString("id"), error, gattStatus).toString());
        } catch (JSONException failure) { throw new RuntimeException(failure); }
    }

    void shutdown() {
        try { server.shutdown(); } catch (java.io.IOException ignored) {}
    }
}
