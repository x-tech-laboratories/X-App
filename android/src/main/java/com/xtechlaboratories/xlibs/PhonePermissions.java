package com.xtechlaboratories.xlibs;

// The run-time permissions an app declares under plugins.XLibsPhoneDaemon.permissions: how each stands, for the page and
// for the daemon, whose own process has no window to ask Android from. The page's process writes what a request taught
// it to a file, which the daemon's process reads.

import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;

final class PhonePermissions {
    private static final String TAG = "XAppPermissions";
    // The declared names, comma-separated, which x-app-android writes in the manifest.
    static final String DECLARED_META = "com.xtechlaboratories.xlibs.APP_PERMISSIONS";
    private static final String CHANGED = "com.xtechlaboratories.xlibs.PERMISSIONS_CHANGED";

    static final String GRANTED = "granted";
    static final String NOT_ASKED = "not_asked";
    static final String DENIED = "denied";
    static final String DENIED_FOR_GOOD = "denied_for_good";
    // This version of Android has no such permission.
    static final String NOT_NEEDED = "not_needed";

    private PhonePermissions() {}

    // ========================================================================
    // Names
    // ========================================================================

    static List<String> declared(Context context) {
        List<String> names = new ArrayList<>();
        try {
            ApplicationInfo info = context.getPackageManager().getApplicationInfo(context.getPackageName(), PackageManager.GET_META_DATA);
            String listed = info.metaData == null ? null : info.metaData.getString(DECLARED_META);
            if (listed != null) for (String name : listed.split(",")) if (!name.trim().isEmpty()) names.add(name.trim());
        } catch (PackageManager.NameNotFoundException missing) {
            Log.w(TAG, "the app's own package was not found", missing);
        }
        return names;
    }

    // The names asked about, each one declared; every declared one where none is named.
    static List<String> named(Context context, JSONArray names) {
        List<String> declared = declared(context);
        if (names == null) return declared;
        List<String> wanted = new ArrayList<>();
        for (int at = 0; at < names.length(); at++) {
            String name = names.optString(at);
            if (!declared.contains(name)) throw new IllegalArgumentException("the app does not declare " + name + " under plugins.XLibsPhoneDaemon.permissions");
            if (!wanted.contains(name)) wanted.add(name);
        }
        return wanted;
    }

    // ========================================================================
    // States
    // ========================================================================

    // With the app's window at hand Android also tells of a refusal it would let the app ask about again; without it, the file's word stands.
    static String state(Context context, String name, Activity window) {
        if (context.checkSelfPermission(name) == PackageManager.PERMISSION_GRANTED) return GRANTED;
        try {
            context.getPackageManager().getPermissionInfo(name, 0);
        } catch (PackageManager.NameNotFoundException unknown) {
            return NOT_NEEDED;
        }
        String kept = read_kept(context).optString(name, NOT_ASKED);
        if (window == null || !window.shouldShowRequestPermissionRationale(name) || kept.equals(DENIED)) return kept;
        keep(context, name, DENIED);
        return DENIED;
    }

    static JSONObject states(Context context, List<String> names, Activity window) {
        JSONObject states = new JSONObject();
        for (String name : names) put(states, name, state(context, name, window));
        return states;
    }

    // Keeps what a refused request taught: Android stops asking once it no longer offers a reason after an earlier refusal; a first dialog closed without an answer looks the same, so that counts as an ordinary refusal.
    static void keep_refusal(Context context, String name, String before, Activity window) {
        boolean asks_again = window.shouldShowRequestPermissionRationale(name);
        keep(context, name, !asks_again && !before.equals(NOT_ASKED) ? DENIED_FOR_GOOD : DENIED);
    }

    // ========================================================================
    // The file, written only by the page's process
    // ========================================================================

    private static File file(Context context) {
        return new File(DaemonService.run_folder(context), "permissions.json");
    }

    private static JSONObject read_kept(Context context) {
        try {
            return new JSONObject(DaemonService.read_text(file(context)));
        } catch (IOException | JSONException none_yet) {
            return new JSONObject();
        }
    }

    private static synchronized void keep(Context context, String name, String state) {
        JSONObject kept = read_kept(context);
        put(kept, name, state);
        DaemonService.run_folder(context).mkdirs();
        try {
            DaemonService.write_text_atomically(file(context), kept.toString());
        } catch (IOException error) {
            Log.w(TAG, "could not keep the state of " + name, error);
        }
    }

    private static void put(JSONObject object, String name, String value) {
        try {
            object.put(name, value);
        } catch (JSONException never) {
            // A JSONObject refuses only a null name.
        }
    }

    // ========================================================================
    // The daemon
    // ========================================================================

    // Tells a running daemon to look again; a stopped one asks when it starts.
    static void tell_daemon(Context context) {
        context.sendBroadcast(new Intent(CHANGED).setPackage(context.getPackageName()));
    }

    // In the daemon's process: answers permission.state, and passes the page's word on as permission.changed with every declared permission's state.
    static void register(DaemonBridge bridge, Context app) {
        bridge.handle("permission.state", (context, args) -> states(context, named(context, args.optJSONArray("names")), null));
        BroadcastReceiver receiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                bridge.emit("permission.changed", states(app, declared(app), null));
            }
        };
        IntentFilter filter = new IntentFilter(CHANGED);
        if (Build.VERSION.SDK_INT >= 33) app.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED);
        else app.registerReceiver(receiver, filter);
    }
}
