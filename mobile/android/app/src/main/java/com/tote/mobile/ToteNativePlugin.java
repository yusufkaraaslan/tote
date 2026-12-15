package com.tote.mobile;

import android.content.Context;
import android.content.Intent;
import android.app.Activity;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.annotation.ActivityCallback;
import java.io.OutputStream;
import android.view.inputmethod.InputMethodManager;
import com.getcapacitor.*;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.nio.charset.StandardCharsets;
import okhttp3.*;

/** Native sockets avoid weakening the WebView's HTTPS/mixed-content policy.
 * Only literal Tailscale IPv4 addresses are accepted; redirects are disabled.
 * The host remains responsible for same-owner Tailscale whois authorization. */
@CapacitorPlugin(name = "ToteNative")
public class ToteNativePlugin extends Plugin {
    private final ConcurrentHashMap<String, WebSocket> sockets = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, SocketBudget> budgets = new ConcurrentHashMap<>();
    private final OkHttpClient http = NativeHttp.client();

    @PluginMethod public void connect(PluginCall call) {
        String id = call.getString("id"), address = call.getString("address", "");
        int port = call.getInt("port", 47821);
        if (id == null || !id.matches("(?:[0-9]{1,12}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})") || !TailnetAddress.valid(address) || port < 1 || port > 65535) {
            call.reject("Use a Tailscale IPv4 address and a valid port."); return;
        }
        Request request = new Request.Builder().url("ws://" + address + ":" + port).build();
        SocketBudget budget = new SocketBudget(72L * 1024 * 1024, 4096);
        SocketBudget previousBudget = budgets.put(id, budget); if (previousBudget != null) previousBudget.close();
        WebSocket socket = http.newWebSocket(request, new WebSocketListener() {
            @Override public void onOpen(WebSocket ws, Response response) { if (budgets.get(id) == budget) emit(id, "open", null, null); }
            @Override public void onMessage(WebSocket ws, String text) {
                if (budgets.get(id) != budget) return;
                if (text.length() > 64 * 1024 * 1024) { ws.cancel(); emit(id, "error", null, "Host frame exceeded the protocol limit."); return; }
                long token = budget.reserve(text.length() * 2L);
                if (token == 0) {
                    emit(id, "error", null, "Phone fell behind. Reconnecting for a fresh terminal replay.");
                    budget.close(); ws.cancel(); return;
                }
                emit(id, "message", text, null, token);
            }
            @Override public void onClosing(WebSocket ws, int code, String reason) { ws.close(code, reason); }
            @Override public void onClosed(WebSocket ws, int code, String reason) {
                sockets.remove(id, ws); budget.close();
                if (budgets.remove(id, budget)) emit(id, "close", null, reason);
            }
            @Override public void onFailure(WebSocket ws, Throwable t, Response response) {
                sockets.remove(id, ws);
                budget.close(); if (!budgets.remove(id, budget)) return;
                String message = response != null && response.code() == 403
                    ? "Computer refused this phone. Use the same Tailscale owner on both devices."
                    : "Cannot reach Tote. Check Tailscale, Share device and the address. " + t.getMessage();
                emit(id, "error", null, message); emit(id, "close", null, message);
            }
        });
        WebSocket previous = sockets.put(id, socket); if (previous != null) previous.cancel();
        call.resolve();
    }
    private void emit(String id, String type, String data, String message) {
        emit(id, type, data, message, null);
    }
    private void emit(String id, String type, String data, String message, Long sequence) {
        JSObject value = new JSObject(); value.put("id", id); value.put("type", type);
        if (data != null) value.put("data", data); if (message != null) value.put("message", message);
        if (sequence != null) value.put("seq", sequence);
        notifyListeners("socket", value);
    }
    @PluginMethod public void send(PluginCall call) {
        String id = call.getString("id", ""), data = call.getString("data");
        WebSocket socket = sockets.get(id);
        if (data != null && (data.length() > 8 * 1024 * 1024 ||
            (socket != null && socket.queueSize() + data.getBytes(StandardCharsets.UTF_8).length > 8L * 1024 * 1024))) {
            call.reject("Device send buffer is full. This call was not sent."); return;
        }
        if (socket == null || data == null || !socket.send(data)) { call.reject("Socket is disconnected or its send buffer is full."); return; }
        call.resolve();
    }
    @PluginMethod public void disconnect(PluginCall call) {
        String id = call.getString("id", "");
        SocketBudget budget = budgets.remove(id); if (budget != null) budget.close();
        WebSocket socket = sockets.remove(id);
        if (socket != null) socket.cancel();
        call.resolve();
    }
    @PluginMethod public void received(PluginCall call) {
        SocketBudget budget = budgets.get(call.getString("id", ""));
        if (budget != null) budget.release(call.getLong("seq", 0L));
        call.resolve();
    }
    private volatile JSObject cachedRelease;
    private volatile long checkedReleaseAt;
    @PluginMethod public void checkUpdates(PluginCall call) {
        if (cachedRelease != null && android.os.SystemClock.elapsedRealtime() - checkedReleaseAt < 900000) { call.resolve(cachedRelease); return; }
        OkHttpClient updates = http.newBuilder().callTimeout(10, TimeUnit.SECONDS).readTimeout(10, TimeUnit.SECONDS).build();
        Request request = new Request.Builder().url("https://api.github.com/repos/yusufkaraaslan/tote/releases/latest")
            .header("Accept", "application/vnd.github+json").header("User-Agent", "Tote-update-check").build();
        updates.newCall(request).enqueue(new Callback() {
            @Override public void onFailure(Call request, java.io.IOException error) { call.reject("Could not check releases. Check your connection and try later."); }
            @Override public void onResponse(Call request, Response response) {
                try (response) {
                    if (!response.isSuccessful() || response.body() == null) throw new java.io.IOException();
                    okio.BufferedSource source = response.body().source(); source.request(262145);
                    if (source.getBuffer().size() > 262144) throw new java.io.IOException();
                    JSObject data = new JSObject(source.readUtf8()), result = new JSObject();
                    String version = UpdateRelease.version(data);
                    result.put("tag_name", "v" + version); result.put("draft", false); result.put("prerelease", false);
                    cachedRelease = result; checkedReleaseAt = android.os.SystemClock.elapsedRealtime(); call.resolve(result);
                } catch (Exception error) { call.reject("Release information is unavailable. Try later."); }
            }
        });
    }
    @PluginMethod public void openUpdates(PluginCall call) {
        try {
            getActivity().startActivity(new Intent(Intent.ACTION_VIEW, android.net.Uri.parse(UpdateRelease.url(call.getString("version")))));
            call.resolve();
        } catch (Exception error) { call.reject("No browser is available."); }
    }
    @PluginMethod public void diagnostics(PluginCall call) {
        JSObject result = new JSObject();
        result.put("tailscaleInstalled", getContext().getPackageManager().getLaunchIntentForPackage("com.tailscale.ipn") != null);
        // Return only a hint for setup. A connected computer is still verified
        // with an authenticated probe, never by its network interface.
        try {
            boolean addressFound = false;
            java.util.Enumeration<java.net.NetworkInterface> networks = java.net.NetworkInterface.getNetworkInterfaces();
            while (networks != null && networks.hasMoreElements()) {
                java.net.NetworkInterface network = networks.nextElement();
                if (!network.isUp()) continue;
                java.util.Enumeration<java.net.InetAddress> addresses = network.getInetAddresses();
                while (addresses.hasMoreElements()) {
                    if (TailnetAddress.valid(addresses.nextElement().getHostAddress())) addressFound = true;
                }
            }
            result.put("tailnetActive", addressFound);
        } catch (java.net.SocketException | SecurityException ignored) { /* Visibility varies by device. */ }
        long bytes = 0, queued = 0; int frames = 0;
        for (SocketBudget budget : budgets.values()) { bytes += budget.bytes(); frames += budget.pendingFrames(); }
        for (WebSocket socket : sockets.values()) queued += socket.queueSize();
        result.put("pendingBytes", bytes); result.put("pendingFrames", frames); result.put("queuedBytes", queued);
        call.resolve(result);
    }
    @PluginMethod public void exportDiagnostics(PluginCall call) {
        String text = call.getString("text", "");
        if (text.getBytes(StandardCharsets.UTF_8).length > 65536) { call.reject("Diagnostic report is too large."); return; }
        try {
            if (!"tote-diagnostics-v1".equals(new JSObject(text).getString("format"))) throw new Exception("format");
        } catch (Exception e) { call.reject("Invalid diagnostic report."); return; }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE); intent.setType("application/json");
        intent.putExtra(Intent.EXTRA_TITLE, "tote-diagnostics.json");
        startActivityForResult(call, intent, "diagnosticsSaved");
    }
    @ActivityCallback private void diagnosticsSaved(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject response = new JSObject();
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            response.put("saved", false); call.resolve(response); return;
        }
        try (OutputStream stream = getContext().getContentResolver().openOutputStream(result.getData().getData(), "wt")) {
            if (stream == null) throw new java.io.IOException("No output stream");
            stream.write(call.getString("text", "").getBytes(StandardCharsets.UTF_8));
            response.put("saved", true); call.resolve(response);
        } catch (Exception e) { call.reject("Could not save the diagnostic report."); }
    }
    @PluginMethod public void showKeyboard(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            bridge.getWebView().requestFocus();
            InputMethodManager keyboard = (InputMethodManager) getContext().getSystemService(Context.INPUT_METHOD_SERVICE);
            keyboard.showSoftInput(bridge.getWebView(), InputMethodManager.SHOW_IMPLICIT);
            call.resolve();
        });
    }
    @Override protected void handleOnDestroy() {
        for (WebSocket socket : sockets.values()) socket.cancel(); sockets.clear();
        for (SocketBudget budget : budgets.values()) budget.close(); budgets.clear();
        http.dispatcher().executorService().shutdown(); http.connectionPool().evictAll();
    }
}
