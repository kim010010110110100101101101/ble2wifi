package dev.ble2wifi;

import android.os.Handler;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okio.ByteString;
import org.json.JSONException;
import org.json.JSONObject;

final class BridgeSocket extends WebSocketListener {
    interface Reply {
        void accept(JSONObject result);
        /** Called for {"ok":false,"error":...} replies; legacy single-argument callers see accept(null). */
        default void fail(String error) { accept(null); }
        /**
         * Called instead of {@link #fail(String)} when the failure result carries a GATT/ATT
         * status (1..255). Legacy callers that only override the single-argument form keep working.
         */
        default void fail(String error, int gattStatus) { fail(error); }
    }
    interface Events { void accept(JSONObject event); }

    private static final int LIMIT = 65536;
    private static final long REQUEST_TIMEOUT_MS = 8000;
    private static final OkHttpClient CLIENT = new OkHttpClient.Builder()
        .followRedirects(false).followSslRedirects(false).pingInterval(15, TimeUnit.SECONDS).build();
    private final Handler queue;
    private final Request endpoint;
    private final Events events;
    private final Map<String, Pending> pending = new LinkedHashMap<>();
    private final ArrayDeque<String> outbound = new ArrayDeque<>();
    private WebSocket socket;
    private boolean open;
    private volatile boolean closed;

    private record Pending(Reply reply, Runnable timeout) {}

    BridgeSocket(Handler queue, Request endpoint, Events events) {
        this.queue = queue;
        this.endpoint = endpoint;
        this.events = events;
    }

    void request(String operation, JSONObject fields, Reply reply) {
        if (closed || pending.size() >= 128) {
            reply.accept(null);
            return;
        }
        String id = UUID.randomUUID().toString();
        put(fields, "v", 1, "kind", "request", "op", operation, "id", id);
        String text = fields.toString();
        if (text.getBytes(StandardCharsets.UTF_8).length > LIMIT) {
            reply.accept(null);
            return;
        }
        Runnable timeout = () -> timeout(id, operation);
        pending.put(id, new Pending(reply, timeout));
        queue.postDelayed(timeout, REQUEST_TIMEOUT_MS);
        if (socket == null) socket = CLIENT.newWebSocket(endpoint, this);
        if (!open) outbound.addLast(text);
        else if (!socket.send(text)) close();
    }

    /**
     * Fires on the main queue when a request has been pending for REQUEST_TIMEOUT_MS. Fails only
     * that request (legacy fail(String) => accept(null) for callers that do not override it) and
     * leaves the WebSocket, other pending requests and events untouched, so one slow or lost reply
     * cannot tear down the shared session. A late reply for the timed-out id is ignored.
     */
    private void timeout(String id, String operation) {
        if (closed) return;
        Pending request = pending.remove(id);
        if (request == null) return;
        request.reply().fail("Request timed out after " + REQUEST_TIMEOUT_MS + " ms: " + operation);
    }

    boolean isClosed() { return closed; }

    void close() {
        if (closed) return;
        closed = true;
        if (socket != null) socket.cancel();
        outbound.clear();
        var outstanding = new LinkedHashMap<>(pending);
        pending.clear();
        outstanding.values().forEach(request -> {
            queue.removeCallbacks(request.timeout());
            request.reply().fail(null);
        });
        events.accept(null);
    }

    @Override public void onOpen(WebSocket socket, Response response) {
        queue.post(() -> {
            if (closed) return;
            open = true;
            while (!outbound.isEmpty()) {
                if (!socket.send(outbound.removeFirst())) { close(); return; }
            }
        });
    }

    @Override public void onMessage(WebSocket socket, String text) {
        queue.post(() -> {
            if (closed) return;
            if (text.getBytes(StandardCharsets.UTF_8).length > LIMIT) { close(); return; }
            try {
                JSONObject frame = new JSONObject(text);
                if (frame.optInt("v") != 1) { close(); return; }
                if ("event".equals(frame.optString("kind"))) events.accept(frame);
                else if ("result".equals(frame.optString("kind"))) {
                    Pending request = pending.remove(frame.getString("id"));
                    if (request == null) return;
                    queue.removeCallbacks(request.timeout());
                    if (Boolean.TRUE.equals(frame.opt("ok"))) request.reply().accept(frame);
                    else {
                        Object error = frame.opt("error");
                        String message = error instanceof String ? (String) error : null;
                        // Optional GATT/ATT status: only integers 1..255 are meaningful; legacy
                        // failures without the field keep the single-argument fail() path.
                        int gattStatus = frame.optInt("gattStatus", 0);
                        if (gattStatus >= 1 && gattStatus <= 255) request.reply().fail(message, gattStatus);
                        else request.reply().fail(message);
                    }
                }
            } catch (JSONException error) { close(); }
        });
    }

    @Override public void onMessage(WebSocket socket, ByteString data) { queue.post(this::close); }
    @Override public void onClosing(WebSocket socket, int code, String reason) { queue.post(this::close); }
    @Override public void onFailure(WebSocket socket, Throwable error, Response response) { queue.post(this::close); }

    static JSONObject fields(Object... pairs) { return put(new JSONObject(), pairs); }

    private static JSONObject put(JSONObject target, Object... pairs) {
        try {
            for (int index = 0; index < pairs.length; index += 2) target.put((String) pairs[index], pairs[index + 1]);
            return target;
        } catch (JSONException error) { throw new IllegalArgumentException(error); }
    }
}
