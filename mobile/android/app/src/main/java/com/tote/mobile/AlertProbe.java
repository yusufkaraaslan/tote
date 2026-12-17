package com.tote.mobile;

import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;
import okhttp3.*;
import okio.ByteString;

/** One authenticated host probe per check. No device calls or viewer.
 * The service owns the deadline and invalidates callbacks on pause/stop. */
final class AlertProbe extends WebSocketListener {
    private static final String HELLO =
        "{\"t\":\"hello\",\"v\":1,\"role\":\"probe\",\"device\":\"Tote Android\",\"alerts\":1}";
    private final AtomicBoolean ended = new AtomicBoolean();
    private final Consumer<AttentionLedger.Snapshot> complete;
    private final WebSocket socket;

    AlertProbe(OkHttpClient client,Request target,Consumer<AttentionLedger.Snapshot> complete) {
        this.complete = complete;
        socket = client.newWebSocket(target,this);
    }

    static Request target(String address,int port) {
        if (!TailnetAddress.valid(address) || port<1 || port>65535) throw new IllegalArgumentException();
        return new Request.Builder().url("ws://"+address+":"+port).build();
    }

    void cancel() {
        ended.set(true);
        socket.cancel();
    }

    private void finish(WebSocket ws,AttentionLedger.Snapshot data) {
        if (!ended.compareAndSet(false,true)) return;
        ws.cancel();
        complete.accept(data);
    }

    @Override public void onOpen(WebSocket ws,Response response) {
        if (ended.get() || !ws.send(HELLO)) finish(ws,null);
    }

    @Override public void onMessage(WebSocket ws,String text) {
        AttentionLedger.Snapshot snapshot = null;
        try { snapshot = new AttentionLedger.Snapshot(text); }
        catch (Exception ignored) { /* Unavailable. No message content in logs. */ }
        finish(ws,snapshot);
    }

    @Override public void onMessage(WebSocket ws,ByteString bytes) { finish(ws,null); }
    @Override public void onClosing(WebSocket ws,int code,String reason) { finish(ws,null); }
    @Override public void onFailure(WebSocket ws,Throwable error,Response response) { finish(ws,null); }
}
