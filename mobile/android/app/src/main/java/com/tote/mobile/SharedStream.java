package com.tote.mobile;

import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.regex.Pattern;

/** A source is consumed once, sequentially. Never trust a provider's byte count. */
final class SharedStream implements Closeable {
    static final int MAX_FILES = 16;
    static final int CHUNK = 256 * 1024;
    static final long MAX_BYTES = 2L * 1024 * 1024 * 1024;
    static final long STAGING_LIMIT = 64L * 1024 * 1024;
    private static final Pattern INVALID = Pattern.compile("[\\\\/:*?\"<>|\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}]");
    private static final Pattern RESERVED = Pattern.compile("(?i)(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\\..*)?");
    private final InputStream in;
    private final long size;
    private long offset;
    private boolean closed;

    static boolean safeName(String name) {
        return name != null && !name.isBlank() && !name.endsWith(".") && !name.endsWith(" ") &&
            name.length() <= 240 && name.getBytes(StandardCharsets.UTF_8).length <= 240 &&
            !INVALID.matcher(name).find() && !RESERVED.matcher(name).matches();
    }

    SharedStream(InputStream in, long size) throws IOException {
        if (size < 0 || size > MAX_BYTES || in == null) throw new IOException();
        this.in = in;
        this.size = size;
        if (size == 0 && in.read() != -1) throw new IOException();
    }

    byte[] read(long expected) throws IOException {
        if (closed || expected != offset || offset >= size) throw new IOException();
        byte[] data = new byte[(int) Math.min(CHUNK, size - offset)];
        int pos = 0;
        while (pos < data.length) {
            int n = in.read(data, pos, data.length - pos);
            if (n <= 0) throw new IOException();
            pos += n;
        }
        offset += data.length;
        if (offset == size && in.read() != -1) throw new IOException();
        return data;
    }

    @Override public void close() throws IOException {
        closed = true;
        in.close();
    }
}
