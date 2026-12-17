package com.tote.mobile;

import android.app.Service;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.pdf.PdfRenderer;
import android.os.*;
import java.nio.ByteBuffer;

/** Runs as an isolated UID. Input is one read-only descriptor, output is a
 * bounded pixel buffer. There is no browser, script interface or URL handler. */
public final class PdfPageService extends Service {
    private final HandlerThread worker = new HandlerThread("TotePdfPage");
    private Messenger messenger;

    @Override public void onCreate() {
        super.onCreate();
        worker.start();
        messenger = new Messenger(new Handler(worker.getLooper(), this::render));
    }
    @Override public IBinder onBind(Intent intent) { return messenger.getBinder(); }
    @Override public void onDestroy() {
        worker.quitSafely();
        super.onDestroy();
    }

    private boolean render(Message request) {
        Message reply = Message.obtain(null,request.what);
        try (ParcelFileDescriptor file = request.getData().getParcelable("file",ParcelFileDescriptor.class);
             SharedMemory pixels = request.getData().getParcelable("pixels",SharedMemory.class);
             PdfRenderer pdf = new PdfRenderer(file)) {
            int count = pdf.getPageCount();
            if (count < 1 || count > PdfLimits.MAX_PAGES || request.arg1 < 0 || request.arg1 >= count)
                throw new IllegalArgumentException();
            try (PdfRenderer.Page page = pdf.openPage(request.arg1)) {
                int[] size = PdfLimits.raster(page.getWidth(),page.getHeight());
                if (!PdfLimits.valid(request.arg1,count,size[0],size[1])) throw new IllegalArgumentException();
                Bitmap bitmap = Bitmap.createBitmap(size[0],size[1], Bitmap.Config.ARGB_8888);
                try {
                    bitmap.eraseColor(Color.WHITE);
                    page.render(bitmap,null,null,PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                    ByteBuffer out = pixels.mapReadWrite();
                    try { bitmap.copyPixelsToBuffer(out); } finally { SharedMemory.unmap(out); }
                    reply.arg1 = count;
                    reply.arg2 = (size[0] << 16) | size[1];
                } finally { bitmap.recycle(); }
            }
        } catch (Exception | OutOfMemoryError invalid) { reply.arg1 = 0; }
        try { request.replyTo.send(reply); } catch (RemoteException ignored) {}
        return true;
    }
}
