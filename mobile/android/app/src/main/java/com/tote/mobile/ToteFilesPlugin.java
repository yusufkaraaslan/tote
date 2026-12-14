package com.tote.mobile;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.UUID;

@CapacitorPlugin(name = "ToteFiles")
public class ToteFilesPlugin extends Plugin {
    private static final int CHUNK = 256 * 1024;
    private File staged;
    private String token;
    private String name;
    private long size;
    private long offset;
    private boolean saving;
    private FolderArchive archive;

    @Override public void load() {
        // A process death can leave a private partial download behind.
        File[] stale = directory().listFiles();
        if (stale != null) for (File file : stale) file.delete();
    }
    private File directory() { return new File(getContext().getCacheDir(), "file-transfers"); }
    private synchronized void clear() {
        if (archive != null) {
            try { archive.close(); } catch (IOException ignored) {}
            archive = null;
        }
        if (staged != null) staged.delete();
        staged = null; token = null; saving = false;
    }
    @PluginMethod public synchronized void save(PluginCall call) {
        String op = call.getString("op", "");
        if ("open".equals(op)) {
            if (staged != null) { call.reject("Another download is active"); return; }
            long length = call.getData().optLong("size", -1L);
            String filename = call.getString("name", "");
            if (length < 0 || length > 2L * 1024 * 1024 * 1024 || filename.isEmpty() ||
                filename.equals(".") || filename.equals("..") || filename.contains("/") || filename.contains("\\")) {
                call.reject("Invalid download"); return;
            }
            try {
                File dir = directory();
                if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException();
                staged = File.createTempFile("download-", ".part", dir);
                if (call.getBoolean("archive", false)) archive = new FolderArchive(new FileOutputStream(staged));
                token = UUID.randomUUID().toString(); name = filename; size = length; offset = 0;
                JSObject result = new JSObject(); result.put("id", token); call.resolve(result);
            } catch (IOException error) { clear(); call.reject("Could not stage the download on this phone"); }
            return;
        }
        if (token == null || !token.equals(call.getString("id")) || saving) { call.reject("Unknown or busy download"); return; }
        try {
            if ("abort".equals(op)) { clear(); call.resolve(); return; }
            if ("entry".equals(op) && archive != null && offset == size) {
                size = call.getData().optLong("size", -1L);
                archive.entry(call.getString("path"), call.getBoolean("directory", false), size);
                offset = 0;
                call.resolve(); return;
            }
            if ("finish".equals(op) && offset == size) {
                boolean zipped = archive != null;
                if (zipped) { archive.finish(); archive = null; }
                saving = true;
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType(zipped ? "application/zip" : "application/octet-stream");
                intent.putExtra(Intent.EXTRA_TITLE, name);
                startActivityForResult(call, intent, "destinationChosen");
                return;
            }
            int length = (int)Math.min(CHUNK, size - offset);
            String b64 = call.getString("b64", "");
            if (!"write".equals(op) || length == 0 || call.getData().optLong("offset", -1L) != offset ||
                b64.length() != 4 * ((length + 2) / 3)) throw new IOException();
            byte[] data = Base64.decode(b64, Base64.DEFAULT);
            if (data.length != length) throw new IOException();
            if (archive != null) archive.write(data);
            else try (FileOutputStream stream = new FileOutputStream(staged, true)) { stream.write(data); }
            offset += length; call.resolve();
        } catch (Exception error) { clear(); call.reject("Could not write the download on this phone"); }
    }
    @ActivityCallback private void destinationChosen(PluginCall call, ActivityResult result) {
        if (call == null) { clear(); return; }
        Uri uri = result.getData() == null ? null : result.getData().getData();
        if (result.getResultCode() != Activity.RESULT_OK || uri == null) {
            clear(); JSObject answer = new JSObject(); answer.put("saved", false); call.resolve(answer); return;
        }
        getBridge().execute(() -> {
            try {
                if (staged == null || !token.equals(call.getString("id"))) throw new IOException();
                try (FileInputStream in = new FileInputStream(staged);
                     OutputStream out = getContext().getContentResolver().openOutputStream(uri, "wt")) {
                    if (out == null) throw new IOException();
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
                }
                JSObject answer = new JSObject(); answer.put("saved", true); call.resolve(answer);
            } catch (Exception error) { call.reject("Could not save the complete file to the selected destination"); }
            finally { clear(); }
        });
    }
    @Override protected void handleOnDestroy() { clear(); }
}
