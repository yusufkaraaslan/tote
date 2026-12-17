package com.tote.mobile;

import static org.junit.Assert.*;
import android.content.*;
import android.graphics.*;
import android.graphics.pdf.PdfDocument;
import android.net.Uri;
import android.util.Base64;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import com.getcapacitor.*;
import java.io.ByteArrayOutputStream;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Disposable emulator only. Uses the actual bridge, URI grants and isolated
 * PDF process. The test source provider serves a constant two-byte fixture. */
@RunWith(AndroidJUnit4.class)
public class CompanionTest {
    private static JSObject request(Object... fields) {
        JSObject data = new JSObject();
        for (int i=0;i<fields.length;i+=2) data.put((String)fields[i],fields[i+1]);
        return data;
    }

    static JSObject invoke(Consumer<PluginCall> method, Object... fields) throws Exception {
        CompletableFuture<JSObject> result = new CompletableFuture<>();
        method.accept(new PluginCall(null,"fixture","0","fixture",request(fields)) {
            @Override public void resolve(JSObject data) { result.complete(data); }
            @Override public void resolve() { result.complete(new JSObject()); }
            @Override public void reject(String message) { result.completeExceptionally(new Exception(message)); }
        });
        return result.get(20,TimeUnit.SECONDS);
    }

    private static Plugin get(ActivityScenario<MainActivity> s,String name) {
        AtomicReference<Plugin> plugin = new AtomicReference<>();
        s.onActivity(a->plugin.set(a.getBridge().getPlugin(name).getInstance()));
        return plugin.get();
    }

    @Test public void backgroundChecksRequireConsentAndStopFromNotification() throws Exception {
        // No network access during this test. The activity remains visible.
        try (ActivityScenario<MainActivity> s = ActivityScenario.launch(MainActivity.class)) {
            ToteAlertsPlugin alerts = (ToteAlertsPlugin)get(s,"ToteAlerts");
            Context context = alerts.getContext();
            android.app.NotificationManager notifications = context.getSystemService(android.app.NotificationManager.class);
            Object[] args = {"op","start","device","fixture","address","100.64.1.2","port",47821,
                "recent",new JSArray().put("run:earlier"),"muted",new JSArray()};
            assertFalse(invoke(alerts::watch,"op","state").getBoolean("watching"));
            if (!ToteAlertsPlugin.canNotify(context)) {
                try {
                    invoke(alerts::watch,args);
                    fail("Should require notifications permission");
                } catch (ExecutionException expected) {
                    assertTrue(expected.getMessage().contains("Cannot start"));
                }
                InstrumentationRegistry.getInstrumentation().getUiAutomation().grantRuntimePermission(
                    context.getPackageName(),android.Manifest.permission.POST_NOTIFICATIONS);
            }
            assertTrue(invoke(alerts::enable).getBoolean("granted"));
            try {
                JSObject started = invoke(alerts::watch,args);
                assertTrue(started.getBoolean("watching"));
                assertTrue(started.getLong("remaining")<=3600000L && started.getLong("remaining")>3500000L);
                assertEquals("run:earlier",started.getJSONArray("seen").getString(0));
                assertFalse(started.has("address"));
                android.app.Notification indicator = null;
                for (int i=0;i<50 && indicator==null;i++) {
                    for (android.service.notification.StatusBarNotification n : notifications.getActiveNotifications())
                        if (n.getId()==ToteAlertService.ONGOING) indicator=n.getNotification();
                    if (indicator==null) Thread.sleep(100);
                }
                assertNotNull(indicator);
                assertEquals(android.app.Notification.VISIBILITY_PRIVATE,indicator.visibility);
                assertEquals(ToteAlertService.CHANNEL,indicator.getGroup());
                assertFalse(indicator.extras.toString().contains("100.64."));
                assertEquals("Stop",indicator.actions[0].title.toString());
                indicator.actions[0].actionIntent.send();
                for (int i=0;i<50 && invoke(alerts::watch,"op","state").getBoolean("watching");i++) Thread.sleep(100);
                assertFalse(invoke(alerts::watch,"op","state").getBoolean("watching"));
            } finally { invoke(alerts::watch,"op","stop"); }
        }
    }

    @Test public void rendersTwoPagesAndRejectsInvalidBytes() throws Exception {
        try (ActivityScenario<MainActivity> s = ActivityScenario.launch(MainActivity.class)) {
            TotePdfPlugin pdf = (TotePdfPlugin)get(s,"TotePdf");
            ByteArrayOutputStream data = new ByteArrayOutputStream();
            PdfDocument document = new PdfDocument();
            try {
                for (int i=0;i<2;i++) {
                    PdfDocument.Page page = document.startPage(new PdfDocument.PageInfo.Builder(210,297,i+1).create());
                    page.getCanvas().drawColor(i==0?Color.BLUE:Color.RED);
                    document.finishPage(page);
                }
                document.writeTo(data);
            } finally { document.close(); }
            String id = invoke(pdf::preview,"op","open","size",data.size()).getString("id");
            invoke(pdf::preview,"op","write","id",id,"offset",0,"b64",Base64.encodeToString(data.toByteArray(),Base64.NO_WRAP));
            for (int i=0;i<2;i++) {
                JSObject page = invoke(pdf::preview,"op","page","id",id,"index",i);
                assertEquals(2,page.getInt("pages"));
                byte[] bytes = Base64.decode(page.getString("jpeg"),Base64.NO_WRAP);
                Bitmap image = BitmapFactory.decodeByteArray(bytes,0,bytes.length);
                int center = image.getPixel(image.getWidth()/2,image.getHeight()/2);
                assertTrue((i==0 ? Color.blue(center) : Color.red(center))>245);
                assertTrue((i==0 ? Color.red(center) : Color.blue(center))<10);
                image.recycle();
            }
            invoke(pdf::preview,"op","close","id",id);
            String invalid = invoke(pdf::preview,"op","open","size",2).getString("id");
            invoke(pdf::preview,"op","write","id",invalid,"offset",0,"b64","SGk=");
            try {
                invoke(pdf::preview,"op","page","id",invalid,"index",0);
                fail("Invalid PDF accepted");
            } catch (ExecutionException expected) {
                assertTrue(expected.getMessage().contains("Cannot preview"));
            }
        }
    }

    @Test public void sharingRequiresAReadGrantAndOpaqueBatch() throws Exception {
        try (ActivityScenario<MainActivity> s = ActivityScenario.launch(MainActivity.class)) {
            ToteSharePlugin share = (ToteSharePlugin)get(s,"ToteShare");
            Uri sample = Uri.parse("content://com.tote.fixture.incoming/sample");
            for (String value : new String[]{"file:///not-a-file","content://com.tote.mobile.fileprovider/document",
                    "content://com.tote.mobile.updates/test",sample.toString()}) {
                Intent incoming = new Intent(Intent.ACTION_SEND).setType("application/octet-stream")
                    .putExtra(Intent.EXTRA_STREAM,Uri.parse(value)).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                s.onActivity(a->share.handleOnNewIntent(incoming));
                assertFalse(invoke(share::pending).has("token"));
            }
            String sender = InstrumentationRegistry.getInstrumentation().getContext().getPackageName();
            for (boolean pair : new boolean[]{false,true}) {
                s.onActivity(a->a.startActivity(new Intent().setClassName(sender,"com.tote.mobile.GrantActivity")
                    .putExtra("pair",pair)));
                String token = null;
                for (int i=0;i<70 && token==null;i++) {
                    Thread.sleep(100);
                    token = invoke(share::pending).getString("token");
                }
                assertNotNull(token);
                // The production WebView also inspects a new share before inviting selection.
                JSObject inventory = null;
                for (int i=0;i<50 && inventory==null;i++) {
                    try { inventory = invoke(share::transfer,"op","inspect","token",token); }
                    catch (ExecutionException error) {
                        if (!error.getMessage().contains("in progress")) throw error;
                        Thread.sleep(40);
                    }
                }
                assertNotNull(inventory);
                assertFalse(inventory.toString().contains("content://"));
                org.json.JSONArray rows = inventory.getJSONArray("files");
                assertEquals(pair?2:1,rows.length());
                if (pair) {
                    assertEquals("Shared file 2",rows.getJSONObject(1).getString("name"));
                    assertEquals(-1,rows.getJSONObject(1).getLong("size"));
                }
                for(int index=0;index<rows.length();index++) {
                    String id=rows.getJSONObject(index).getString("id");
                    assertEquals(2,invoke(share::transfer,"op","open","token",token,"id",id).getLong("size"));
                    assertEquals("SGk=",invoke(share::transfer,"op","read","token",token,"id",id,"offset",0).getString("b64"));
                    invoke(share::transfer,"op","close","token",token,"id",id);
                    try {
                        invoke(share::transfer,"op","open","token",token,"id",id);
                        fail("Should not re-open a consumed source");
                    } catch (ExecutionException expected) {
                        assertTrue(expected.getMessage().contains("Could not read"));
                    }
                }
                invoke(share::transfer,"op","discard","token",token);
                assertFalse(invoke(share::pending).has("token"));
            }
        }
    }
}
