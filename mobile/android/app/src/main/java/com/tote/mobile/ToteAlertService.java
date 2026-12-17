package com.tote.mobile;

import android.app.*;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.*;
import com.getcapacitor.*;
import java.util.*;
import okhttp3.*;

/** A single, explicitly started watch. Everything here runs on the main
 * thread except OkHttp's one-shot response parsing. No boot receiver,
 * rescheduling, persistent destinations or terminal connections. */
public final class ToteAlertService extends Service {
    static final String CHANNEL = "tote_watch";
    static final int ONGOING = 7;
    private static final String START = "com.tote.mobile.WATCH", STOP = "com.tote.mobile.STOP_WATCH";
    private static final Handler main = new Handler(Looper.getMainLooper());
    private static final OkHttpClient client = NativeHttp.client().newBuilder().retryOnConnectionFailure(false).build();
    private static Watch watch;
    private static boolean visible;
    // Make recent event keys available once on resume if the timer expired
    // while the WebView was asleep. No address, token or destination is kept.
    private static String lastDevice;
    private static List<String> lastSeen;
    private static final class Watch {
        final String nonce = UUID.randomUUID().toString();
        final long until = SystemClock.elapsedRealtime() + 60 * 60_000L;
        final String device;
        final Request target;
        final AttentionLedger ledger = new AttentionLedger();
        ToteAlertService service;
        AlertProbe probe;
        Watch(PluginCall call) throws Exception {
            device = call.getString("device");
            if (device==null || !device.matches("[a-zA-Z0-9_-]{1,80}")) throw new IllegalArgumentException();
            target = AlertProbe.target(call.getString("address"),call.getInt("port",0));
            ledger.sync(call.getArray("recent"),call.getArray("muted"));
        }
        void cancelProbe() {
            main.removeCallbacksAndMessages(this);
            if (probe!=null) { probe.cancel(); probe=null; }
        }
        void schedule() {
            cancelProbe();
            long left = until-SystemClock.elapsedRealtime();
            if (left<=0) { end(this); return; }
            main.postDelayed(() -> end(this),this,left);
            if (!visible && service!=null)
                main.postDelayed(this::check,this,1500);
        }
        void check() {
            if (watch!=this || visible || service==null) return;
            if (SystemClock.elapsedRealtime()>=until || !allowed(service)) { end(this); return; }
            final long attempt = ++generation;
            probe = new AlertProbe(client,target,data -> main.post(() -> result(attempt,data)));
            main.postDelayed(() -> result(attempt,null),this,12_000);
        }
        long generation;
        void result(long attempt,AttentionLedger.Snapshot data) {
            if (watch!=this || visible || service==null || probe==null || attempt!=generation) return;
            cancelProbe();
            long left = until-SystemClock.elapsedRealtime();
            if (left<=0 || !allowed(service)) { end(this); return; }
            if (data!=null) {
                cancelNotices(service,ledger.stale(data.partial ? null : data.events.keySet()));
                for (AttentionLedger.Entry item : ledger.accept(data)) {
                    String token = UUID.randomUUID().toString();
                    if (!ToteAlertsPlugin.post(service,token,item.type)) { end(this); return; }
                    ledger.posted.put(token,item);
                    if (ledger.posted.size()>AttentionLedger.PENDING) {
                        String old = ledger.posted.keySet().iterator().next();
                        ledger.posted.remove(old);
                        ToteAlertsPlugin.cancel(service,old);
                    }
                }
            }
            main.postDelayed(() -> end(this),this,left);
            main.postDelayed(this::check,this,30_000L);
        }
    }

    private static boolean allowed(Context context) {
        NotificationChannel channel = context.getSystemService(NotificationManager.class).getNotificationChannel(CHANNEL);
        return ToteAlertsPlugin.canNotify(context) &&
            (channel==null || channel.getImportance()!=NotificationManager.IMPORTANCE_NONE);
    }

    private static void cancelNotices(Context context,Collection<String> tokens) {
        for (String token:tokens) ToteAlertsPlugin.cancel(context,token);
    }

    private static void end(Watch current) {
        if (current==null || current!=watch) return;
        watch = null;
        current.cancelProbe();
        lastDevice = current.device;
        lastSeen = current.ledger.recent();
        if (current.service!=null) {
            cancelNotices(current.service,current.ledger.posted.keySet());
            current.service.stopForeground(STOP_FOREGROUND_REMOVE);
            current.service.stopSelf();
        }
    }

    static void visibility(boolean active) {
        visible = active;
        if (watch!=null) watch.schedule();
    }

    static JSObject take(String token) {
        Watch current = watch;
        if (current==null || current.until<=SystemClock.elapsedRealtime()) return null;
        AttentionLedger.Entry entry = current.ledger.posted.remove(token);
        if (entry==null) return null;
        JSObject destination = new JSObject();
        destination.put("id",entry.id);
        destination.put("wsId",entry.wsId);
        destination.put("runId",entry.runId);
        destination.put("attentionId",entry.attentionId);
        JSObject event = new JSObject();
        event.put("device",current.device);
        event.put("destination",destination);
        return event;
    }

    static void command(Context context,PluginCall call) {
        String op = call.getString("op");
        try {
            if (watch!=null && (!allowed(context) || watch.until<=SystemClock.elapsedRealtime())) end(watch);
            if ("start".equals(op)) {
                if (!visible || watch!=null || !allowed(context)) throw new IllegalStateException();
                Watch next = new Watch(call);
                context.getSystemService(NotificationManager.class).createNotificationChannel(
                    new NotificationChannel(CHANNEL,"Background checks",NotificationManager.IMPORTANCE_LOW));
                watch = next;
                lastSeen = null; lastDevice = null;
                try {
                    context.startForegroundService(new Intent(context,ToteAlertService.class)
                        .setAction(START).setIdentifier(next.nonce));
                    next.schedule();
                } catch (RuntimeException error) { end(next); throw error; }
            } else if ("stop".equals(op)) {
                end(watch);
            } else if ("sync".equals(op)) {
                if (watch!=null && watch.device.equals(call.getString("device"))) {
                    watch.ledger.sync(call.getArray("recent"),call.getArray("muted"));
                    Set<String> current = null;
                    JSArray now = call.getArray("current");
                    if (now!=null && now.length()<=128) {
                        current = new HashSet<>();
                        for (int i=0;i<now.length();i++) current.add(now.getString(i));
                    }
                    cancelNotices(context,watch.ledger.stale(current));
                }
            } else if (!"state".equals(op)) throw new IllegalArgumentException();
            JSObject result = new JSObject();
            result.put("watching",watch!=null);
            if (watch!=null) {
                result.put("device",watch.device);
                result.put("remaining",Math.max(0,watch.until-SystemClock.elapsedRealtime()));
                result.put("seen",new JSArray(watch.ledger.recent()));
            } else if (lastSeen!=null && !"sync".equals(op)) {
                result.put("device",lastDevice);
                result.put("seen",new JSArray(lastSeen));
                lastSeen=null; lastDevice=null;
            }
            call.resolve(result);
        } catch (Exception unavailable) {
            call.reject("Cannot start background checks. Keep Tote open and check Android notification settings.");
        }
    }

    @Override public int onStartCommand(Intent intent,int flags,int startId) {
        Watch current = watch;
        if (current==null) { stopSelf(startId); return START_NOT_STICKY; }
        if (intent==null || !current.nonce.equals(intent.getIdentifier())) return START_NOT_STICKY;
        if (STOP.equals(intent.getAction())) {
            end(current);
            return START_NOT_STICKY;
        }
        current.service=this;
        try {
            PendingIntent stop = PendingIntent.getService(this,0,new Intent(this,ToteAlertService.class)
                .setAction(STOP).setIdentifier(current.nonce),PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_ONE_SHOT);
            PendingIntent open = PendingIntent.getActivity(this,0,new Intent(this,MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),PendingIntent.FLAG_IMMUTABLE);
            Notification ongoing = new Notification.Builder(this,CHANNEL)
                .setContentTitle("Tote background checks")
                .setContentText("Checking for agent activity when you leave Tote.")
                .setSmallIcon(R.drawable.tote_alert)
                .setContentIntent(open)
                // Keep the service out of Android's automatic group of agent
                // alerts. A group summary opens the launcher and loses the
                // individual alert's one-use session destination.
                .setGroup(CHANNEL)
                .setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
                .setOngoing(true).setOnlyAlertOnce(true)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .addAction(new Notification.Action.Builder(null,"Stop",stop).build())
                .build();
            startForeground(ONGOING,ongoing,ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            current.schedule();
        } catch (RuntimeException unavailable) { end(current); }
        return START_NOT_STICKY;
    }

    @Override public void onTimeout(int startId,int type) {
        if (watch!=null && watch.service==this) end(watch);
        stopSelf();
    }
    @Override public void onDestroy() {
        if (watch!=null && watch.service==this) end(watch);
        super.onDestroy();
    }
    @Override public IBinder onBind(Intent intent) { return null; }
}
