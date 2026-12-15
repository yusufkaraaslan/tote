package com.tote.mobile;

import java.util.concurrent.TimeUnit;
import okhttp3.OkHttpClient;

/** Shared transport configuration, exercised against real loopback sockets. */
final class NativeHttp {
    static OkHttpClient client() {
        return new OkHttpClient.Builder()
            // This socket always addresses a literal Tailscale IP. Never hand
            // its unencrypted application frames to a system HTTP proxy.
            .proxy(java.net.Proxy.NO_PROXY)
            .connectTimeout(8, TimeUnit.SECONDS).readTimeout(0, TimeUnit.SECONDS)
            .pingInterval(15, TimeUnit.SECONDS)
            .followRedirects(false).followSslRedirects(false).build();
    }
}
