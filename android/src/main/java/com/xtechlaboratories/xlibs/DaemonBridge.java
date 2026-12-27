package com.xtechlaboratories.xlibs;

// The daemon's bridge to Java in the :daemon process: a socket pair, one JSON line per message ({id, call, args} in; {id, result|error} or {event, data} out).

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.ParcelFileDescriptor;
import android.util.Log;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class DaemonBridge {
    private static final String TAG = "XAppBridge";
    public static final String HANDLERS_META = "com.xtechlaboratories.xlibs.BRIDGE_HANDLERS";

    // One call from the daemon: its arguments in, a JSON value (JSONObject, JSONArray, String, Number, Boolean or null) out.
    public interface Handler {
        Object call(Context context, JSONObject args) throws Exception;
    }

    // An app's own handlers, registered when the daemon's service starts.
    public interface Handlers {
        void register(DaemonBridge bridge);
    }

    private static volatile DaemonBridge current;

    private final Context context;
    private final Map<String, Handler> handlers = new ConcurrentHashMap<>();
    private final ExecutorService calls = Executors.newCachedThreadPool();
    private final ParcelFileDescriptor own_end;
    private final int node_fd;
    private final OutputStream out;
    private WifiManager.MulticastLock multicast;

    private DaemonBridge(Context context) throws IOException {
        this.context = context.getApplicationContext();
        ParcelFileDescriptor[] pair = ParcelFileDescriptor.createSocketPair();
        own_end = pair[0];
        // Node's end stays open for the life of the process; Node reads and writes it by its number.
        node_fd = pair[1].detachFd();
        out = new FileOutputStream(own_end.getFileDescriptor());
    }

    // The bridge of this process, made with the daemon's start; null before.
    public static DaemonBridge current() {
        return current;
    }

    static synchronized DaemonBridge open(Context context) throws IOException {
        if (current != null) return current;
        DaemonBridge bridge = new DaemonBridge(context);
        bridge.register_own();
        bridge.register_app_handlers();
        bridge.read();
        current = bridge;
        return bridge;
    }

    int node_fd() {
        return node_fd;
    }

    // Registers a handler by name, replacing one of that name.
    public void handle(String name, Handler handler) {
        handlers.put(name, handler);
    }

    // Sends an event to the daemon, which hands it to every listener of that name.
    public void emit(String event, Object data) {
        try {
            send(new JSONObject().put("event", event).put("data", data == null ? JSONObject.NULL : data));
        } catch (Exception error) {
            Log.w(TAG, "could not send " + event, error);
        }
    }

    private synchronized void send(JSONObject message) throws IOException {
        out.write((message.toString() + "\n").getBytes(StandardCharsets.UTF_8));
        out.flush();
    }

    private void read() {
        Thread reader = new Thread(() -> {
            try (BufferedReader lines = new BufferedReader(new InputStreamReader(new FileInputStream(own_end.getFileDescriptor()), StandardCharsets.UTF_8))) {
                String line;
                while ((line = lines.readLine()) != null) {
                    if (!line.isEmpty()) dispatch(line);
                }
            } catch (IOException error) {
                Log.w(TAG, "the bridge closed", error);
            }
        }, "x-app-bridge");
        reader.setDaemon(true);
        reader.start();
    }

    private void dispatch(String line) {
        final JSONObject message;
        try {
            message = new JSONObject(line);
        } catch (Exception error) {
            Log.w(TAG, "not a message: " + line);
            return;
        }
        final long id = message.optLong("id", -1);
        final String name = message.optString("call", "");
        final JSONObject args = message.optJSONObject("args") != null ? message.optJSONObject("args") : new JSONObject();
        calls.execute(() -> {
            JSONObject answer = new JSONObject();
            try {
                answer.put("id", id);
                Handler handler = handlers.get(name);
                if (handler == null) throw new IllegalArgumentException("no handler named " + name);
                Object result = handler.call(context, args);
                answer.put("result", result == null ? JSONObject.NULL : result);
            } catch (Throwable failure) {
                try {
                    answer.put("error", failure.getMessage() == null ? failure.toString() : failure.getMessage());
                } catch (Exception ignored) {
                    // A JSONObject refuses only a null name.
                }
            }
            try {
                send(answer);
            } catch (IOException error) {
                Log.w(TAG, "could not answer " + name, error);
            }
        });
    }

    // ========================================================================
    // X-App's own handlers
    // ========================================================================

    private void register_own() {
        handle("bridge.echo", (context, args) -> args);
        // Sends an event back, so a test sees events reach the daemon.
        handle("bridge.emit", (context, args) -> {
            emit(args.optString("event", "bridge.test"), args.opt("data"));
            return true;
        });
        handle("bridge.handlers", (context, args) -> new org.json.JSONArray(handlers.keySet()));
        handle("device.info", (context, args) -> new JSONObject()
            .put("sdk", Build.VERSION.SDK_INT)
            .put("release", Build.VERSION.RELEASE)
            .put("manufacturer", Build.MANUFACTURER)
            .put("model", Build.MODEL)
            .put("package", context.getPackageName()));
        // Android drops multicast to save power unless an app holds this lock; sync's mDNS needs it.
        handle("wifi.multicast_lock", (context, args) -> set_multicast(args.optBoolean("held", true)));
        PhoneNotices.register(this);
        HomeWidget.register(this);
        PhonePermissions.register(this, context);
    }

    private synchronized boolean set_multicast(boolean held) {
        if (held) {
            if (multicast == null) {
                WifiManager wifi = (WifiManager) context.getSystemService(Context.WIFI_SERVICE);
                if (wifi == null) return false;
                multicast = wifi.createMulticastLock("x-app:sync-discovery");
                multicast.setReferenceCounted(false);
            }
            multicast.acquire();
            return multicast.isHeld();
        }
        if (multicast != null && multicast.isHeld()) multicast.release();
        return false;
    }

    private void register_app_handlers() {
        String names;
        try {
            ApplicationInfo info = context.getPackageManager().getApplicationInfo(context.getPackageName(), PackageManager.GET_META_DATA);
            names = info.metaData == null ? null : info.metaData.getString(HANDLERS_META);
        } catch (Exception error) {
            names = null;
        }
        if (names == null || names.trim().isEmpty()) return;
        for (String name : names.split(",")) {
            String class_name = name.trim();
            if (class_name.isEmpty()) continue;
            try {
                Handlers own = (Handlers) Class.forName(class_name).getDeclaredConstructor().newInstance();
                own.register(this);
                Log.i(TAG, "registered the handlers of " + class_name);
            } catch (Throwable failure) {
                Log.e(TAG, "could not register the handlers of " + class_name, failure);
            }
        }
    }
}
