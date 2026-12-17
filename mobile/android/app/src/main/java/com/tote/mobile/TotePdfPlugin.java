package com.tote.mobile;

import android.content.*;
import android.graphics.Bitmap;
import android.os.*;
import android.util.Base64;
import com.getcapacitor.*;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.*;
import java.nio.ByteBuffer;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** One preview document and one page in flight. Staging unlinks the file
 * immediately. The isolated decoder receives only a read-only descriptor. */
@CapacitorPlugin(name = "TotePdf")
public final class TotePdfPlugin extends Plugin {
    private static final String UNAVAILABLE =
        "Cannot preview this PDF. Check that it opens without a password and has at most 1,000 pages.";
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService encode = Executors.newSingleThreadExecutor();
    private Document document;
    private int sequence;

    private final class Document implements ServiceConnection {
        final String id = UUID.randomUUID().toString();
        final long size;
        long offset;
        int page;
        FileOutputStream writer;
        ParcelFileDescriptor file;
        SharedMemory pixels;
        PluginCall pending;
        boolean bound;
        Messenger decoder;
        final Runnable timeout = () -> fail(this,"PDF rendering timed out. You can still download the file.");

        Document(long length) throws IOException {
            size = length;
            if (size < 1 || size > PdfLimits.MAX_FILE) throw new IOException();
            File path = File.createTempFile("preview-", ".tmp", getContext().getCacheDir());
            try {
                writer = new FileOutputStream(path);
                file = ParcelFileDescriptor.open(path,ParcelFileDescriptor.MODE_READ_ONLY);
                if (!path.delete()) throw new IOException();
            } catch (IOException failure) {
                shutdown();
                if (path.exists()) path.delete();
                throw failure;
            }
        }
        void shutdown() {
            main.removeCallbacks(timeout);
            if (writer != null) try { writer.close(); } catch (IOException ignored) {}
            if (file != null) try { file.close(); } catch (IOException ignored) {}
            if (bound) {
                bound = false;
                try { getContext().unbindService(this); } catch (IllegalArgumentException ignored) {}
            }
            if (pixels != null) { pixels.close(); pixels = null; }
            decoder = null;
        }
        void write(PluginCall call) throws IOException {
            int n = (int)Math.min(SharedStream.CHUNK,size-offset);
            String b64 = call.getString("b64","");
            if (writer == null || n <= 0 || call.getData().optLong("offset",-1) != offset ||
                b64.length() != 4*((n+2)/3)) throw new IOException();
            byte[] bytes = Base64.decode(b64,Base64.NO_WRAP);
            if (bytes.length != n) throw new IOException();
            writer.write(bytes);
            offset += n;
        }
        void request(PluginCall call) throws IOException {
            if (offset != size) throw new IOException();
            if (writer != null) { writer.close(); writer = null; }
            page = call.getInt("index",-1);
            if (page < 0 || page >= PdfLimits.MAX_PAGES) throw new IOException();
            pending = call;
            main.postDelayed(timeout,15_000);
            if (decoder != null) { render(); return; }
            Context context = getContext();
            bound = context.bindIsolatedService(new Intent(context,PdfPageService.class),
                Context.BIND_AUTO_CREATE,"pdf_"+id.replace("-",""),context.getMainExecutor(),this);
            if (!bound) throw new IOException();
        }

        @Override public void onServiceConnected(ComponentName name, IBinder service) {
            synchronized (TotePdfPlugin.this) {
                if (document != this || pending == null) return;
                decoder = new Messenger(service);
                render();
            }
        }
        @Override public void onServiceDisconnected(ComponentName name) { fail(this,UNAVAILABLE); }
        @Override public void onBindingDied(ComponentName name) { fail(this,UNAVAILABLE); }
        @Override public void onNullBinding(ComponentName name) { fail(this,UNAVAILABLE); }

        void render() {
            try {
                int ticket = ++sequence;
                pixels = SharedMemory.create("pdf-page",PdfLimits.MAX_PIXELS*4);
                Message request = Message.obtain(null,ticket,page,0);
                request.getData().putParcelable("file",file);
                request.getData().putParcelable("pixels",pixels);
                request.replyTo = new Messenger(new Handler(main.getLooper(),reply->{
                    synchronized (TotePdfPlugin.this) {
                        if (document != this || pending == null || ticket != sequence ||
                            reply.what != ticket || pixels == null) return true;
                        int count = reply.arg1, w = reply.arg2 >>> 16, h = reply.arg2 & 65535;
                        if (!PdfLimits.valid(page,count,w,h)) { fail(this,UNAVAILABLE); return true; }
                        SharedMemory memory = pixels;
                        pixels = null;
                        encode.execute(()->encodePage(this,memory,w,h,count));
                    }
                    return true;
                }));
                decoder.send(request);
            } catch (Exception error) { fail(this,UNAVAILABLE); }
        }
    }

    private void encodePage(Document d, SharedMemory memory, int w, int h, int count) {
        try (memory) {
            Bitmap bitmap = Bitmap.createBitmap(w,h,Bitmap.Config.ARGB_8888);
            try {
                ByteBuffer input = memory.mapReadOnly();
                try { bitmap.copyPixelsFromBuffer(input); } finally { SharedMemory.unmap(input); }
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                if (!bitmap.compress(Bitmap.CompressFormat.JPEG,94,bytes)) throw new IOException();
                JSObject result = new JSObject();
                result.put("pages",count);
                result.put("jpeg",Base64.encodeToString(bytes.toByteArray(),Base64.NO_WRAP));
                synchronized (this) {
                    if (document != d || d.pending == null) return;
                    main.removeCallbacks(d.timeout);
                    PluginCall reply = d.pending;
                    d.pending = null;
                    reply.resolve(result);
                }
            } finally { bitmap.recycle(); }
        } catch (Exception | OutOfMemoryError error) { fail(d,UNAVAILABLE); }
    }

    private synchronized void fail(Document d,String reason) {
        if (d == null || document != d) return;
        document = null;
        d.shutdown();
        if (d.pending != null) { d.pending.reject(reason); d.pending = null; }
    }

    @PluginMethod public synchronized void preview(PluginCall call) {
        String op = call.getString("op");
        if ("open".equals(op)) {
            fail(document,"Preview closed.");
            try {
                document = new Document(call.getData().optLong("size",-1));
                JSObject result = new JSObject();
                result.put("id",document.id);
                call.resolve(result);
            } catch (Exception error) { call.reject("Could not open a private PDF preview on this phone."); }
            return;
        }
        Document d = document;
        if (d == null || !d.id.equals(call.getString("id"))) { call.reject("Preview closed."); return; }
        if ("close".equals(op)) { fail(d,"Preview closed."); call.resolve(); return; }
        if (d.pending != null) { call.reject("A page is already loading."); return; }
        try {
            if ("write".equals(op)) { d.write(call); call.resolve(); }
            else if ("page".equals(op)) d.request(call);
            else call.reject("Invalid preview operation.");
        } catch (Exception error) {
            boolean pending = d.pending == call;
            fail(d,UNAVAILABLE);
            if (!pending) call.reject(UNAVAILABLE);
        }
    }

    @Override protected synchronized void handleOnDestroy() {
        fail(document,"Preview closed.");
        encode.shutdown();
        main.removeCallbacksAndMessages(null);
    }
}
