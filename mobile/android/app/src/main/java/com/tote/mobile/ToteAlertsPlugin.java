package com.tote.mobile;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.provider.Settings;
import android.service.notification.StatusBarNotification;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.LinkedHashSet;
import java.util.Set;

@CapacitorPlugin(name="ToteAlerts", permissions={
    @Permission(alias="alerts", strings={ Manifest.permission.POST_NOTIFICATIONS })
})
public class ToteAlertsPlugin extends Plugin {
    private static final String CHANNEL = "agent_activity";
    private static final String OPEN = "com.tote.mobile.OPEN_AGENT";
    private static final String PREFIX = "tote-agent-";
    private final Set<String> issued = new LinkedHashSet<>();
    private NotificationManager manager() {
        return getContext().getSystemService(NotificationManager.class);
    }
    static boolean canNotify(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        NotificationChannel channel = manager.getNotificationChannel(CHANNEL);
        return context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
            && manager.areNotificationsEnabled()
            && (channel == null || channel.getImportance() != NotificationManager.IMPORTANCE_NONE);
    }
    private void status(PluginCall call) {
        JSObject result = new JSObject();
        result.put("granted",canNotify(getContext()));
        call.resolve(result);
    }
    @PluginMethod public void current(PluginCall call) { status(call); }
    @PluginMethod public void enable(PluginCall call) {
        NotificationChannel channel = new NotificationChannel(CHANNEL,"Agent activity",NotificationManager.IMPORTANCE_DEFAULT);
        channel.setDescription("Private alerts for agent requests and results");
        channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        manager().createNotificationChannel(channel);
        if (getContext().checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissionForAlias("alerts",call,"permissionResult");
        } else status(call);
    }
    @PermissionCallback private void permissionResult(PluginCall call) { status(call); }

    @PluginMethod public void settings(PluginCall call) {
        try {
            Intent settings = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE,getContext().getPackageName());
            getActivity().startActivity(settings);
            call.resolve();
        } catch (Exception error) { call.reject("Open notification settings for Tote in Android Settings."); }
    }
    @PluginMethod public synchronized void show(PluginCall call) {
        String token = call.getString("token");
        String type = call.getString("type");
        if (token == null || !token.matches("[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}") ||
            !("review".equals(type) || "attention".equals(type))) {
            call.reject("Unknown notification.");
            return;
        }
        // No peer, session, address, task title or prompt in Android extras.
        // The token is usable once, inside this process, and opens a view only.
        if (post(getContext(),token,type)) {
            issued.add(token);
            while (issued.size()>32) {
                String old = issued.iterator().next();
                issued.remove(old);
                cancel(getContext(),old);
            }
        }
        status(call);
    }
    static void cancel(Context context,String token) {
        context.getSystemService(NotificationManager.class).cancel(PREFIX+token,1);
    }
    static boolean post(Context context,String token,String type) {
        if (!canNotify(context)) return false;
        try {
            Intent intent = new Intent(context,MainActivity.class).setAction(OPEN).setIdentifier(token)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            PendingIntent tap = PendingIntent.getActivity(context,0,intent,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_ONE_SHOT);
            Notification notice = new Notification.Builder(context,CHANNEL)
                .setSmallIcon(R.drawable.tote_alert)
                .setContentTitle("Tote")
                .setContentText("review".equals(type) ? "A result is ready for review." : "An agent needs your attention.")
                .setContentIntent(tap).setAutoCancel(true).setOnlyAlertOnce(true)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setTimeoutAfter(60L * 60L * 1000L)
                .build();
            if (context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
                return false;
            context.getSystemService(NotificationManager.class).notify(PREFIX+token,1,notice);
            return true;
        } catch (RuntimeException error) { return false; }
    }
    @PluginMethod public synchronized void clear(PluginCall call) {
        String token = call.getString("token");
        if (token != null) {
            if (issued.remove(token)) manager().cancel(PREFIX+token,1);
        } else {
            issued.clear();
            for (StatusBarNotification row: manager().getActiveNotifications())
                if (row.getTag()!=null && row.getTag().startsWith(PREFIX)) manager().cancel(row.getTag(),row.getId());
        }
        call.resolve();
    }
    @PluginMethod public void watch(PluginCall call) {
        getActivity().runOnUiThread(()->ToteAlertService.command(getContext(),call));
    }
    @Override protected void handleOnResume() { ToteAlertService.visibility(true); }
    @Override protected void handleOnPause() { ToteAlertService.visibility(false); }
    @Override protected synchronized void handleOnNewIntent(Intent intent) {
        if (!OPEN.equals(intent.getAction())) return;
        String token = intent.getIdentifier();
        if (token==null) return;
        JSObject event = ToteAlertService.take(token);
        if (event==null) {
            if (!issued.remove(token)) return;
            event=new JSObject();
            event.put("token",token);
        }
        notifyListeners("open",event,true);
    }
}
