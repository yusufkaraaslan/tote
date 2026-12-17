package com.tote.mobile;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ProviderInfo;
import android.database.Cursor;
import android.net.Uri;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.Looper;
import android.os.Process;
import android.provider.OpenableColumns;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;

/** Android owns the grants. A WebView can ask about the current batch and
 * read its opaque file IDs in order, but can never supply a path or URI. */
@CapacitorPlugin(name = "ToteShare")
public final class ToteSharePlugin extends Plugin {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final ExecutorService cleanup = Executors.newSingleThreadExecutor();
    private volatile Batch batch;
    private String problem;
    private static final int READ = Intent.FLAG_GRANT_READ_URI_PERMISSION;

    private static final class Item {
        final String id = UUID.randomUUID().toString();
        final Uri uri;
        String name;
        long size = -1;
        boolean consumed;
        Item(Uri uri) { this.uri = uri; }
    }

    private static final class Batch {
        final String token = UUID.randomUUID().toString();
        final List<Item> items = new ArrayList<>();
        final CancellationSignal signal = new CancellationSignal();
        final AtomicBoolean busy = new AtomicBoolean();
        volatile InputStream input;
        SharedStream stream;
        volatile Item current;

        void release() {
            InputStream in = input;
            input = null;
            if (in != null) try { in.close(); } catch (IOException ignored) {}
            current = null;
            stream = null;
        }
        void dispose() {
            signal.cancel();
            release();
        }
    }

    static boolean isShare(Intent intent) {
        return intent != null && (Intent.ACTION_SEND.equals(intent.getAction()) ||
            Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction()));
    }

    private void checkGrant(Uri uri) throws IOException {
        if (uri == null || !ContentResolver.SCHEME_CONTENT.equals(uri.getScheme()) ||
            uri.getAuthority() == null || !uri.getAuthority().matches("[a-zA-Z0-9_.-]{1,255}") ||
            !uri.getAuthority().equals(uri.getEncodedAuthority()) || uri.toString().length() > 8192 ||
            uri.getAuthority().startsWith(getContext().getPackageName()+".") ||
            getContext().checkUriPermission(uri, Process.myPid(), Process.myUid(), READ) != PackageManager.PERMISSION_GRANTED)
            throw new IOException();
        ProviderInfo info = getContext().getPackageManager().resolveContentProvider(uri.getAuthority(), 0);
        if (info != null && (info.applicationInfo.uid == Process.myUid() ||
                getContext().getPackageName().equals(info.packageName))) throw new IOException();
    }

    private Batch collect(Intent intent) throws IOException {
        if ((intent.getFlags() & READ) == 0) throw new IOException();
        List<Uri> uris = new ArrayList<>();
        if (Intent.ACTION_SEND.equals(intent.getAction())) {
            Uri single = intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class);
            if (single != null) uris.add(single);
        } else {
            List<Uri> multiple = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri.class);
            if (multiple != null) uris.addAll(multiple);
        }
        ClipData clip = intent.getClipData();
        if (uris.isEmpty() && clip != null && clip.getItemCount() <= SharedStream.MAX_FILES)
            for (int i=0; i<clip.getItemCount(); i++) uris.add(clip.getItemAt(i).getUri());
        if (uris.isEmpty() || uris.size() > SharedStream.MAX_FILES ||
                (Intent.ACTION_SEND.equals(intent.getAction()) && uris.size() != 1)) throw new IOException();
        Batch incoming = new Batch();
        Set<Uri> seen = new HashSet<>();
        for (Uri uri : uris) {
            checkGrant(uri);
            if (!seen.add(uri)) throw new IOException();
            incoming.items.add(new Item(uri));
        }
        return incoming;
    }

    @Override protected synchronized void handleOnNewIntent(Intent intent) {
        if (!isShare(intent)) return;
        // Clear a cold launch's URI payload. Preserve the original launcher
        // intent when an existing activity receives another intent.
        if (isShare(getActivity().getIntent())) getActivity().setIntent(new Intent(Intent.ACTION_MAIN)
                .addCategory(Intent.CATEGORY_LAUNCHER).setClass(getContext(),MainActivity.class));
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        if (batch != null) {
            JSObject message = new JSObject();
            message.put("problem","Finish the current share first, then share the new files again.");
            notifyListeners("incoming", message);
            return;
        }
        problem = null;
        try {
            Batch next = collect(intent);
            batch = next;
            main.postDelayed(() -> expire(next), next, 15 * 60_000L);
        } catch (Exception error) {
            problem = "Choose up to 16 files with temporary read access. Text, links and private files cannot be imported.";
        }
        notifyListeners("incoming",new JSObject());
    }

    private synchronized void expire(Batch b) {
        if (batch != b) return;
        if (b.current != null || b.busy.get()) {
            main.postDelayed(() -> expire(b), b, 30_000L);
            return;
        }
        discard(b);
        notifyListeners("incoming",new JSObject());
    }

    private synchronized void discard(Batch b) {
        if (batch != b) return;
        batch = null;
        main.removeCallbacksAndMessages(b);
        cleanup.execute(b::dispose);
    }

    @PluginMethod public synchronized void pending(PluginCall call) {
        JSObject result = new JSObject();
        if (problem != null) { result.put("problem",problem); problem = null; }
        if (batch != null) result.put("token",batch.token);
        call.resolve(result);
    }

    private JSObject inspect(Batch b) throws IOException {
        JSArray files = new JSArray();
        int index = 0;
        for (Item item : b.items) {
            checkGrant(item.uri);
            if (item.name == null) {
                String[] columns = {OpenableColumns.DISPLAY_NAME,OpenableColumns.SIZE};
                String name = null;
                try (Cursor c = getContext().getContentResolver().query(item.uri, columns, null, null, null, b.signal)) {
                    if (c != null && c.moveToFirst()) {
                        int n = c.getColumnIndex(columns[0]), s = c.getColumnIndex(columns[1]);
                        if (n >= 0 && !c.isNull(n)) name = c.getString(n);
                        if (s >= 0 && !c.isNull(s)) item.size = c.getLong(s);
                    }
                }
                item.name = SharedStream.safeName(name) ? name : "Shared file " + (index+1);
            }
            JSObject row = new JSObject();
            row.put("id",item.id);
            row.put("name",item.name);
            row.put("size",Math.max(-1L,Math.min(item.size,SharedStream.MAX_BYTES+1)));
            files.put(row);
            index++;
        }
        JSObject result = new JSObject();
        result.put("files",files);
        return result;
    }
    // Some providers omit SIZE. Only after confirmation, spool this one
    // stream into an unlinked private file so a killed process leaves no copy.
    private long measure(Batch b) throws IOException {
        File path = File.createTempFile("incoming-", ".tmp", getContext().getCacheDir());
        FileInputStream reader = null;
        long size = 0;
        try {
            try (FileOutputStream out = new FileOutputStream(path)) {
                reader = new FileInputStream(path);
                if (!path.delete()) throw new IOException();
                byte[] block = new byte[65536];
                int n;
                while ((n=b.input.read(block)) != -1) {
                    size += n;
                    if (batch != b || size > SharedStream.STAGING_LIMIT || n == 0) throw new IOException();
                    out.write(block,0,n);
                }
            }
            b.input.close();
            b.input = reader;
            reader = null;
            return size;
        } finally {
            if (reader != null) reader.close();
            if (path.exists()) path.delete();
        }
    }

    private JSObject source(Batch b, PluginCall call) throws IOException {
        JSObject result = new JSObject();
        String id = call.getString("id");
        if ("open".equals(call.getString("op"))) {
            if (b.current != null) throw new IOException();
            for (Item item : b.items) if (item.id.equals(id) && item.name != null) {
                if (item.consumed || item.size > SharedStream.MAX_BYTES) throw new IOException();
                item.consumed = true;
                checkGrant(item.uri);
                b.current = item;
                android.content.res.AssetFileDescriptor file = getContext().getContentResolver()
                    .openAssetFileDescriptor(item.uri,"r",b.signal);
                if (file==null) throw new IOException();
                try { b.input = file.createInputStream(); }
                catch (IOException | RuntimeException failure) { file.close(); throw failure; }
                if (b.input == null || batch != b) throw new IOException();
                long size = item.size < 0 ? measure(b) : item.size;
                b.stream = new SharedStream(b.input,size);
                result.put("size",size);
                return result;
            }
            throw new IOException();
        }
        if (b.current == null || !b.current.id.equals(id)) throw new IOException();
        if ("read".equals(call.getString("op"))) {
            byte[] chunk = b.stream.read(call.getData().optLong("offset",-1));
            result.put("b64",Base64.encodeToString(chunk,Base64.NO_WRAP));
        } else if ("close".equals(call.getString("op"))) b.release();
        else throw new IOException();
        return result;
    }

    @PluginMethod public synchronized void transfer(PluginCall call) {
        Batch b = batch;
        if (b == null || !b.token.equals(call.getString("token"))) {
            call.reject("This share expired. Share the files again.");
            return;
        }
        String op = call.getString("op");
        if ("discard".equals(op)) { discard(b); call.resolve(); return; }
        if (!b.busy.compareAndSet(false,true)) { call.reject("Another file read is in progress."); return; }
        AtomicBoolean replied = new AtomicBoolean();
        Runnable timeout = () -> {
            if (!replied.compareAndSet(false,true)) return;
            discard(b);
            call.reject("The source app took too long. Share the files again.");
        };
        main.postDelayed(timeout,30_000);
        io.execute(() -> {
            JSObject result = null;
            try {
                if (batch == b) result = "inspect".equals(op) ? inspect(b) : source(b,call);
            } catch (Exception ignored) {
                b.release();
            } finally {
                main.removeCallbacks(timeout);
                b.busy.set(false);
            }
            if (batch != b) b.release();
            if (!replied.compareAndSet(false,true)) return;
            if (result == null || batch != b)
                call.reject("Could not read the shared file. Check read access, file size and whether it changed.");
            else call.resolve(result);
        });
    }

    @Override protected synchronized void handleOnDestroy() {
        if (batch != null) discard(batch);
        main.removeCallbacksAndMessages(null);
        io.shutdownNow();
        cleanup.shutdown();
    }
}
