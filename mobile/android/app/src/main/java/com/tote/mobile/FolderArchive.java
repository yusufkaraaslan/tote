package com.tote.mobile;

import java.io.BufferedOutputStream;
import java.io.Closeable;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.zip.Deflater;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

// Only the phone assembles the ZIP. The computer serves regular transfers and
// never needs a temporary archive, an external archiver or another permission.
final class FolderArchive implements Closeable {
    private final ZipOutputStream out;
    private long total;
    private int entries, nameBytes;
    private long remaining;

    FolderArchive(OutputStream stream) {
        out = new ZipOutputStream(new BufferedOutputStream(stream));
        out.setLevel(Deflater.BEST_SPEED);
    }

    void entry(String path, boolean directory, long size) throws IOException {
        if (remaining != 0 || size < 0 || (directory && size != 0) || size > 2L * 1024 * 1024 * 1024 - total)
            throw new IOException("Invalid archive size");
        if (path == null || path.length() > 4096 || path.contains("\\"))
            throw new IOException("Invalid archive path");
        for (String part : path.split("/", -1)) {
            if (part.isEmpty() || part.equals(".") || part.equals("..") || part.matches("^[A-Za-z]:.*"))
                throw new IOException("Invalid archive path");
            for (int i = 0; i < part.length(); i++)
                if (part.charAt(i) < 32) throw new IOException("Invalid archive path");
        }
        // ZipOutputStream retains the central directory in memory until close.
        nameBytes += path.getBytes(StandardCharsets.UTF_8).length;
        if (++entries > 50000 || nameBytes > 8 * 1024 * 1024)
            throw new IOException("Too many archive entries");
        out.putNextEntry(new ZipEntry(directory ? path + "/" : path));
        remaining = size;
        total += size;
    }

    void write(byte[] data) throws IOException {
        if (data.length > remaining) throw new IOException("Invalid archive chunk");
        out.write(data);
        remaining -= data.length;
    }

    void finish() throws IOException {
        if (entries == 0 || remaining != 0) throw new IOException("Incomplete archive");
        close();
    }

    @Override public void close() throws IOException { out.close(); }
}
