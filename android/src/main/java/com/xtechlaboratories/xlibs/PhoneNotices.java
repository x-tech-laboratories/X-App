package com.xtechlaboratories.xlibs;

// The daemon's notices on the phone, as notify-send shows them on a computer: one Android notification per key, a newer one with the same key replacing it.

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;

import org.json.JSONObject;

final class PhoneNotices {
    private static final String CHANNEL_PREFIX = "x-app-notices-";

    private PhoneNotices() {}

    static void register(DaemonBridge bridge) {
        // One with the moment it fell due may have been shown by its alarm already.
        bridge.handle("notice.show", (context, args) -> args.has("at") ? NoticeAlarms.show_once(context, args) : show(context, args));
        bridge.handle("notice.schedule", (context, args) -> NoticeAlarms.schedule(context, args.getJSONArray("notices")));
        bridge.handle("notice.cancel", (context, args) -> {
            manager(context).cancel(args.optString("key"), 0);
            return true;
        });
    }

    // Shows {key, title, body, url, urgency}; answers whether Android lets the app show notifications at all.
    static boolean show(Context context, JSONObject args) {
        NotificationManager manager = manager(context);
        String urgency = args.optString("urgency", "normal");
        Notification.Builder builder;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            String channel = CHANNEL_PREFIX + urgency;
            if (manager.getNotificationChannel(channel) == null) manager.createNotificationChannel(new NotificationChannel(channel, channel_name(urgency), importance(urgency)));
            builder = new Notification.Builder(context, channel);
        } else {
            builder = new Notification.Builder(context);
        }
        builder.setContentTitle(args.optString("title")).setContentText(args.optString("body")).setSmallIcon(context.getApplicationInfo().icon).setAutoCancel(true);
        if (!args.optString("body").isEmpty()) builder.setStyle(new Notification.BigTextStyle().bigText(args.optString("body")));
        Intent open = open_intent(context, args.optString("url"));
        if (open != null) builder.setContentIntent(PendingIntent.getActivity(context, args.optString("key").hashCode(), open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
        manager.notify(args.optString("key"), 0, builder.build());
        return manager.areNotificationsEnabled();
    }

    // The app's own link opens in the app; with none, a click opens the app.
    private static Intent open_intent(Context context, String url) {
        if (url.isEmpty()) return context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        return new Intent(Intent.ACTION_VIEW, Uri.parse(url)).setPackage(context.getPackageName()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    }

    private static String channel_name(String urgency) {
        if (urgency.equals("critical")) return "Urgent notices";
        if (urgency.equals("low")) return "Quiet notices";
        return "Notices";
    }

    private static int importance(String urgency) {
        if (urgency.equals("critical")) return NotificationManager.IMPORTANCE_HIGH;
        if (urgency.equals("low")) return NotificationManager.IMPORTANCE_LOW;
        return NotificationManager.IMPORTANCE_DEFAULT;
    }

    static NotificationManager manager(Context context) {
        return (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
    }
}
