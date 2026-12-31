package com.xtechlaboratories.xlibs;

// The notices the daemon sets ahead of time: Android wakes the phone at each one's moment and this receiver shows it, with
// no Node running. The set is kept on disk with what was already shown, so a restart of the phone or an update of the app
// sets it again and nothing shows twice. One alarm is set at a time, for the soonest notice; the receiver runs in the
// daemon's process, so the file has one writer.

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.util.AtomicFile;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;

public final class NoticeAlarms extends BroadcastReceiver {
    private static final String TAG = "NoticeAlarms";
    private static final String RING = "com.xtechlaboratories.xlibs.NOTICE_ALARM";
    // As late as the daemon itself still shows a missed notice, such as after the phone was off.
    private static final long MOST_LATE_MS = 12L * 60 * 60 * 1000;
    // Longer than MOST_LATE_MS, so the daemon never asks for one that was forgotten here.
    private static final long REMEMBERED_MS = 2L * 24 * 60 * 60 * 1000;
    private static final Object LOCK = new Object();

    // ── Alarms ───────────────────────────────────────────────────────────────

    // The soonest notice's alarm, a restart of the phone, an update of the app, or exact alarms being allowed.
    @Override
    public void onReceive(Context context, Intent intent) {
        try {
            synchronized (LOCK) {
                JSONObject state = read_state(context);
                show_due(context, state);
                // The next alarm is set even when the file cannot be written, such as on a full disk.
                try {
                    write_state(context, state);
                } finally {
                    set_alarm(context, state);
                }
            }
        } catch (IOException | JSONException | RuntimeException error) {
            Log.e(TAG, "could not show the notices set ahead", error);
        }
    }

    // Shows what fell due, leaves out what is too late, and keeps the rest waiting.
    private static void show_due(Context context, JSONObject state) throws JSONException {
        long now = System.currentTimeMillis();
        JSONArray waiting = new JSONArray();
        for (int index = 0; index < state.getJSONArray("waiting").length(); index++) {
            JSONObject notice = state.getJSONArray("waiting").getJSONObject(index);
            long at = notice.getLong("at");
            if (at > now) {
                waiting.put(notice);
            } else if (at >= now - MOST_LATE_MS && !was_shown(state, notice)) {
                PhoneNotices.show(context, notice);
                remember(state, notice);
            }
        }
        state.put("waiting", waiting);
    }

    // Wakes the phone at the soonest notice's moment: to the minute where Android allows it, else as soon as it lets a sleeping phone wake.
    private static void set_alarm(Context context, JSONObject state) throws JSONException {
        AlarmManager alarms = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        PendingIntent ring = PendingIntent.getBroadcast(context, 0, new Intent(context, NoticeAlarms.class).setAction(RING), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        long soonest = Long.MAX_VALUE;
        JSONArray waiting = state.getJSONArray("waiting");
        for (int index = 0; index < waiting.length(); index++) soonest = Math.min(soonest, waiting.getJSONObject(index).getLong("at"));
        if (soonest == Long.MAX_VALUE) {
            alarms.cancel(ring);
            return;
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || alarms.canScheduleExactAlarms()) {
            try {
                alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, soonest, ring);
                return;
            } catch (SecurityException error) {
                Log.w(TAG, "no exact alarm: " + error.getMessage());
            }
        }
        alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, soonest, ring);
    }

    // ── The daemon's calls ───────────────────────────────────────────────────

    // Replaces the whole set with the notices given, each {key, title, body, url, urgency, at}; answers how many wait.
    static Object schedule(Context context, JSONArray notices) throws IOException, JSONException {
        synchronized (LOCK) {
            JSONObject state = read_state(context);
            JSONArray waiting = new JSONArray();
            for (int index = 0; index < notices.length(); index++) {
                if (!was_shown(state, notices.getJSONObject(index))) waiting.put(notices.getJSONObject(index));
            }
            state.put("waiting", waiting);
            if (!state.optBoolean("plugin_alarms_cleared")) {
                clear_plugin_alarms(context);
                state.put("plugin_alarms_cleared", true);
            }
            write_state(context, state);
            set_alarm(context, state);
            return waiting.length();
        }
    }

    // Shows a notice that fell due at `at` unless its alarm did; answers whether Android lets the app show notifications at all.
    static boolean show_once(Context context, JSONObject notice) throws IOException, JSONException {
        synchronized (LOCK) {
            JSONObject state = read_state(context);
            if (was_shown(state, notice)) return PhoneNotices.manager(context).areNotificationsEnabled();
            boolean allowed = PhoneNotices.show(context, notice);
            remember(state, notice);
            JSONArray waiting = new JSONArray();
            for (int index = 0; index < state.getJSONArray("waiting").length(); index++) {
                JSONObject other = state.getJSONArray("waiting").getJSONObject(index);
                if (!is_same(other, notice)) waiting.put(other);
            }
            state.put("waiting", waiting);
            write_state(context, state);
            set_alarm(context, state);
            return allowed;
        }
    }

    // ── What is kept ─────────────────────────────────────────────────────────

    private static boolean is_same(JSONObject first, JSONObject second) {
        return first.optLong("at") == second.optLong("at") && first.optString("key").equals(second.optString("key"));
    }

    private static boolean was_shown(JSONObject state, JSONObject notice) throws JSONException {
        JSONArray shown = state.getJSONArray("shown");
        for (int index = 0; index < shown.length(); index++) {
            if (is_same(shown.getJSONObject(index), notice)) return true;
        }
        return false;
    }

    // Notes the notice as shown, and forgets those from long ago.
    private static void remember(JSONObject state, JSONObject notice) throws JSONException {
        JSONArray shown = new JSONArray();
        for (int index = 0; index < state.getJSONArray("shown").length(); index++) {
            JSONObject other = state.getJSONArray("shown").getJSONObject(index);
            if (other.getLong("at") > System.currentTimeMillis() - REMEMBERED_MS) shown.put(other);
        }
        shown.put(new JSONObject().put("key", notice.getString("key")).put("at", notice.getLong("at")));
        state.put("shown", shown);
    }

    // Left out of Android's backups, since another phone has its own set.
    private static AtomicFile state_file(Context context) {
        return new AtomicFile(new File(context.getNoBackupFilesDir(), "x-app-notices.json"));
    }

    // The set, what was shown, and whether the plugin's alarms are gone; a damaged file counts as empty, and the daemon hands the set over again when it next starts.
    private static JSONObject read_state(Context context) throws JSONException {
        JSONObject state = new JSONObject();
        try {
            state = new JSONObject(new String(state_file(context).readFully(), StandardCharsets.UTF_8));
        } catch (FileNotFoundException none) {
            // Nothing was handed over yet.
        } catch (IOException | JSONException error) {
            Log.w(TAG, "could not read the notices set ahead", error);
        }
        state.put("waiting", usable(state.optJSONArray("waiting")));
        state.put("shown", usable(state.optJSONArray("shown")));
        return state;
    }

    // The entries that name a key and a moment, so a damaged one never stops the rest.
    private static JSONArray usable(JSONArray entries) {
        JSONArray kept = new JSONArray();
        for (int index = 0; entries != null && index < entries.length(); index++) {
            JSONObject entry = entries.optJSONObject(index);
            if (entry != null && entry.has("key") && entry.optLong("at") > 0) kept.put(entry);
        }
        return kept;
    }

    private static void write_state(Context context, JSONObject state) throws IOException {
        // Reaches the disk before it takes the old file's place, so a power loss leaves one or the other.
        AtomicFile file = state_file(context);
        FileOutputStream out = file.startWrite();
        try {
            out.write(state.toString().getBytes(StandardCharsets.UTF_8));
            file.finishWrite(out);
        } catch (IOException error) {
            file.failWrite(out);
            throw error;
        }
    }

    // ── Capacitor's plugin ───────────────────────────────────────────────────

    // Takes back the alarms @capacitor/local-notifications set for a version of the app that had no daemon, and the store it would set them again from.
    private static void clear_plugin_alarms(Context context) {
        SharedPreferences store = context.getSharedPreferences("NOTIFICATION_STORE", Context.MODE_PRIVATE);
        AlarmManager alarms = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        Intent publisher = new Intent().setClassName(context.getPackageName(), "com.capacitorjs.plugins.localnotifications.TimedNotificationPublisher");
        int flags = PendingIntent.FLAG_NO_CREATE | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? PendingIntent.FLAG_MUTABLE : 0);
        for (String id : store.getAll().keySet()) {
            try {
                PendingIntent alarm = PendingIntent.getBroadcast(context, Integer.parseInt(id), publisher, flags);
                if (alarm == null) continue;
                alarms.cancel(alarm);
                alarm.cancel();
            } catch (NumberFormatException error) {
                Log.w(TAG, "not an alarm of the plugin's: " + id);
            }
        }
        store.edit().clear().apply();
    }
}
