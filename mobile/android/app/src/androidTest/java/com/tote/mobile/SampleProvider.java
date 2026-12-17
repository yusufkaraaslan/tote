package com.tote.mobile;

import android.content.*;
import android.database.*;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.*;

/** Only in the instrumentation APK, always serves the same two bytes. */
public final class SampleProvider extends ContentProvider {
    @Override public boolean onCreate() { return true; }
    @Override public String getType(Uri uri) { return "application/octet-stream"; }
    @Override public Cursor query(Uri uri,String[] p,String s,String[] a,String order) {
        MatrixCursor c = new MatrixCursor(new String[]{OpenableColumns.DISPLAY_NAME,OpenableColumns.SIZE});
        if ("/unknown".equals(uri.getPath())) c.addRow(new Object[]{"../unsafe.pdf",null});
        else c.addRow(new Object[]{"Example.bin",2L});
        return c;
    }
    @Override public ParcelFileDescriptor openFile(Uri uri,String mode) throws FileNotFoundException {
        if (!"r".equals(mode)) throw new FileNotFoundException();
        try {
            ParcelFileDescriptor[] pipe = ParcelFileDescriptor.createPipe();
            try (OutputStream out = new ParcelFileDescriptor.AutoCloseOutputStream(pipe[1])) {
                out.write(new byte[]{72,105});
            }
            return pipe[0];
        } catch (IOException e) { throw new FileNotFoundException(); }
    }
    @Override public Uri insert(Uri uri,ContentValues data) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri,String where,String[] args) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri,ContentValues v,String where,String[] args) { throw new UnsupportedOperationException(); }
}
