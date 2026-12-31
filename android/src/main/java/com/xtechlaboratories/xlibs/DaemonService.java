// The app's daemon on the phone: Node, loaded from the X-Tech Node runtime package, running the daemon entry the app
// ships, in a foreground service of its own process (":daemon"), so it keeps running after the app's window closes.
// Node starts once per process, so when it ends the service stops and its process ends with it; the next start gets a
// fresh process. The page reaches the daemon over http on 127.0.0.1, at a port Node picks and with a token made at each
// start, both of which the service writes to daemon.json for XLibsPhoneDaemon to hand the page.
//
// What the entry is given, in x-app-daemon-run/start.json, which the app's real daemon keeps to:
//   argv: node <filesDir>/x-app-daemon/main.mjs <start.json>
//   X_APP_DAEMON_TOKEN       the token every request must carry as "Authorization: Bearer <token>"
//   X_APP_DAEMON_PORT_FILE   where it writes {"port": n} once it listens on 127.0.0.1
//   X_APP_DATA_DIR           the folder its data lives in
//   X_APP_ID                 the app's package name
//   X_APP_BRIDGE_FD          the fd of Node's end of the bridge to Java (DaemonBridge)
package com.xtechlaboratories.xlibs;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.content.res.AssetManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.Process;
import android.system.Os;
import android.util.Log;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.ConnectException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.SecureRandom;

public class DaemonService extends Service {

    private static final String TAG = "XAppDaemon";

    // ========================================================================
    // Settings kept for the next start
    // ========================================================================

    static final String PREFERENCES_NAME = "x_libs_phone_daemon";
    static final String TITLE_KEY = "title";
    static final String TEXT_KEY = "text";
    static final String START_AT_BOOT_KEY = "start_at_boot";
    static final String RUNNING_KEY = "running";

    private static final String CHANNEL_ID = "x_libs_phone_daemon";
    private static final int NOTIFICATION_ID = 0x5844;

    static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences(PREFERENCES_NAME, Context.MODE_PRIVATE);
    }

    // Whether the app runs its daemon on the phone.
    static boolean declared(Context context) {
        try {
            context.getPackageManager().getServiceInfo(new ComponentName(context, DaemonService.class), 0);
            return true;
        } catch (PackageManager.NameNotFoundException missing) {
            return false;
        }
    }

    static void start(Context context) {
        Intent intent = new Intent(context, DaemonService.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(intent);
        else context.startService(intent);
    }

    // ========================================================================
    // Files
    // ========================================================================

    // The entry the app ships under assets/x-app-daemon, copied out whenever its version file changes.
    static final String ENTRY_ASSETS = "x-app-daemon";
    static final String ENTRY_FILE = "main.mjs";

    static File code_folder(Context context) {
        return new File(context.getFilesDir(), ENTRY_ASSETS);
    }

    static File run_folder(Context context) {
        return new File(context.getFilesDir(), "x-app-daemon-run");
    }

    static File data_folder(Context context) {
        return new File(context.getFilesDir(), "x-app-data");
    }

    static File handshake_file(Context context) {
        return new File(run_folder(context), "daemon.json");
    }

    static File exit_file(Context context) {
        return new File(run_folder(context), "last_exit.json");
    }

    static File log_file(Context context) {
        return new File(run_folder(context), "node.log");
    }

    // The daemon's port and token when the daemon that wrote daemon.json answers /health with its token, or null and why in problem. A file left by a daemon that died finds nothing on its port, and another program there lacks the token; /proc cannot tell, as a release build cannot see its own :daemon process there.
    static JSONObject read_handshake(Context context, StringBuilder problem) {
        File file = handshake_file(context);
        if (!file.exists()) return no_handshake(problem, "the daemon has not written daemon.json yet");
        JSONObject handshake;
        int port;
        String token;
        try {
            handshake = new JSONObject(read_text(file));
            port = handshake.getInt("port");
            token = handshake.getString("token");
        } catch (Exception error) {
            return no_handshake(problem, "daemon.json could not be read: " + error);
        }
        try {
            int status = health_status(port, token);
            if (status == 200) return handshake;
            return no_handshake(problem, "127.0.0.1:" + port + " answered /health with " + status);
        } catch (ConnectException refused) {
            // Its own message names a new source port every time.
            return no_handshake(problem, "nothing listens on 127.0.0.1:" + port + ", which daemon.json names");
        } catch (Exception error) {
            return no_handshake(problem, "nothing answered /health on 127.0.0.1:" + port + " (" + error + ")");
        }
    }

    private static JSONObject no_handshake(StringBuilder problem, String why) {
        problem.setLength(0);
        problem.append(why);
        return null;
    }

    // The status /health answers with the token, over a plain socket so no cleartext policy stands in the way.
    static int health_status(int port, String token) throws IOException {
        try (Socket socket = new Socket()) {
            socket.connect(new InetSocketAddress(InetAddress.getByAddress(new byte[] { 127, 0, 0, 1 }), port), 1000);
            socket.setSoTimeout(3000);
            OutputStream out = socket.getOutputStream();
            String request = "GET /health HTTP/1.1\r\nHost: 127.0.0.1:" + port + "\r\nAuthorization: Bearer " + token + "\r\nConnection: close\r\n\r\n";
            out.write(request.getBytes(StandardCharsets.US_ASCII));
            out.flush();
            String line;
            try (BufferedReader reader = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.US_ASCII))) {
                line = reader.readLine();
            }
            String[] parts = line == null ? new String[0] : line.split(" ");
            if (parts.length < 2 || !parts[0].startsWith("HTTP/")) throw new IOException("not an http answer: " + line);
            try {
                return Integer.parseInt(parts[1]);
            } catch (NumberFormatException error) {
                throw new IOException("not an http status: " + line);
            }
        }
    }

    // The end of what the daemon wrote since its last start, which holds its error when it ended its whole process.
    static String read_log(Context context) {
        return tail(log_file(context), 4000);
    }

    static JSONObject read_last_exit(Context context) {
        File file = exit_file(context);
        if (!file.exists()) return null;
        try {
            return new JSONObject(read_text(file));
        } catch (Exception error) {
            Log.w(TAG, "last_exit.json could not be read", error);
            return null;
        }
    }

    // ========================================================================
    // Service
    // ========================================================================

    private final Handler main = new Handler(Looper.getMainLooper());
    private Thread node;
    private PowerManager.WakeLock awake;

    private static native int start_node(String libnode, String[] args, String log_path);

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int start_id) {
        SharedPreferences settings = preferences(this);
        Notification notification = notification(settings.getString(TITLE_KEY, ""), settings.getString(TEXT_KEY, ""));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
        else startForeground(NOTIFICATION_ID, notification);
        settings.edit().putBoolean(RUNNING_KEY, true).apply();
        if (node == null) {
            keep_awake_a_moment();
            // Node's main thread, with room for V8's stack.
            node = new Thread(null, this::run_node, "x-app-node", 16L * 1024 * 1024);
            node.start();
        } else if (DaemonBridge.current() != null) {
            // Started again while it runs, as a tick changed on the home screen does; a daemon just starting asks by itself.
            DaemonBridge.current().emit("home_widgets.edited", null);
        }
        // Android starts the service again after it is killed, with the settings kept.
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        if (awake != null && awake.isHeld()) awake.release();
        handshake_file(this).delete();
        super.onDestroy();
        // Node cannot be stopped and started again in one process, so the process ends with the service.
        if (node != null) Process.killProcess(Process.myPid());
    }

    // Keeps the phone awake while Node starts, so a start at boot or from the background finishes.
    private void keep_awake_a_moment() {
        PowerManager power = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (power == null || checkSelfPermission(android.Manifest.permission.WAKE_LOCK) != PackageManager.PERMISSION_GRANTED) return;
        awake = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "x-libs:phone-daemon");
        awake.setReferenceCounted(false);
        awake.acquire(30_000);
    }

    // ========================================================================
    // Node
    // ========================================================================

    private void run_node() {
        File run = run_folder(this);
        run.mkdirs();
        handshake_file(this).delete();
        // Only an end since this start counts: a daemon that ends its whole process writes none.
        exit_file(this).delete();
        File port_file = new File(run, "port.json");
        port_file.delete();
        int code;
        String error = null;
        try {
            NodeRuntime.Status status = NodeRuntime.check(this);
            Log.i(TAG, "runtime " + status);
            String libnode = NodeRuntime.load(status);
            File entry = copy_entry();
            File data = data_folder(this);
            data.mkdirs();
            String token = new_token();
            // Handed in a file named after the entry: on an API 34 emulator Node did not see what Os.setenv set.
            JSONObject given = new JSONObject()
                .put("X_APP_DAEMON_TOKEN", token)
                .put("X_APP_DAEMON_PORT_FILE", port_file.getAbsolutePath())
                .put("X_APP_DATA_DIR", data.getAbsolutePath())
                .put("X_APP_ID", getPackageName())
                // Node's end of the bridge to this process's Java side (DaemonBridge).
                .put("X_APP_BRIDGE_FD", String.valueOf(DaemonBridge.open(this).node_fd()));
            File start_file = new File(run, "start.json");
            write_text_atomically(start_file, given.toString());
            Os.setenv("TMPDIR", getCacheDir().getAbsolutePath(), true);
            Os.setenv("HOME", getFilesDir().getAbsolutePath(), true);
            new FileOutputStream(log_file(this)).close();
            hand_over_when_listening(port_file, token, status);
            String[] args = { "node", entry.getAbsolutePath(), start_file.getAbsolutePath() };
            code = start_node(libnode, args, log_file(this).getAbsolutePath());
            Log.i(TAG, "Node ended with " + code);
            if (code != 0) for (String line : tail(log_file(this), 4000).split("\n")) Log.w(TAG, "node: " + line);
        } catch (Throwable failure) {
            code = -1;
            error = failure.toString();
            Log.e(TAG, "the daemon could not start", failure);
        }
        record_exit(code, error);
        main.post(this::stopSelf);
    }

    // Watches for the entry's port file and writes daemon.json, the page's handshake, once it is there.
    private void hand_over_when_listening(File port_file, String token, NodeRuntime.Status status) {
        Thread watcher = new Thread(() -> {
            long until = System.currentTimeMillis() + 120_000;
            while (System.currentTimeMillis() < until) {
                try {
                    if (port_file.exists()) {
                        int port = new JSONObject(read_text(port_file)).getInt("port");
                        JSONObject handshake = new JSONObject()
                            .put("port", port)
                            .put("token", token)
                            .put("pid", Process.myPid())
                            .put("started_at", System.currentTimeMillis())
                            .put("runtime_version_code", status.version_code)
                            .put("node_version", status.node_version == null ? "" : status.node_version);
                        write_text_atomically(handshake_file(this), handshake.toString());
                        Log.i(TAG, "listening on 127.0.0.1:" + port);
                        if (awake != null && awake.isHeld()) awake.release();
                        return;
                    }
                    Thread.sleep(50);
                } catch (InterruptedException stop) {
                    return;
                } catch (Exception partly_written) {
                    // Read again on the next round.
                }
            }
            Log.w(TAG, "the daemon entry wrote no port within two minutes");
        }, "x-app-node-handshake");
        watcher.setDaemon(true);
        watcher.start();
    }

    private void record_exit(int code, String error) {
        try {
            JSONObject exit = new JSONObject().put("code", code).put("at", System.currentTimeMillis()).put("log", tail(log_file(this), 4000));
            if (error != null) exit.put("error", error);
            write_text_atomically(exit_file(this), exit.toString());
        } catch (Exception ignored) {
            // Nothing to keep the exit in.
        }
    }

    private static final SecureRandom random = new SecureRandom();

    private static String new_token() {
        byte[] bytes = new byte[32];
        random.nextBytes(bytes);
        StringBuilder text = new StringBuilder();
        for (byte each : bytes) text.append(String.format("%02x", each));
        return text.toString();
    }

    // ========================================================================
    // The entry's files
    // ========================================================================

    // Copies assets/x-app-daemon to the files folder when its version file differs from the copy's, and returns main.mjs.
    private File copy_entry() throws IOException {
        AssetManager assets = getAssets();
        File folder = code_folder(this);
        String shipped = read_asset(assets, ENTRY_ASSETS + "/version");
        File kept = new File(folder, "version");
        if (!kept.exists() || !read_text(kept).equals(shipped)) {
            delete_tree(folder);
            copy_assets(assets, ENTRY_ASSETS, folder);
            Log.i(TAG, "copied the daemon entry, version " + shipped.trim());
        }
        File entry = new File(folder, ENTRY_FILE);
        if (!entry.exists()) throw new IOException("the app ships no " + ENTRY_ASSETS + "/" + ENTRY_FILE);
        return entry;
    }

    private static void copy_assets(AssetManager assets, String path, File target) throws IOException {
        String[] children = assets.list(path);
        if (children != null && children.length > 0) {
            target.mkdirs();
            for (String child : children) copy_assets(assets, path + "/" + child, new File(target, child));
            return;
        }
        try (InputStream in = assets.open(path); OutputStream out = new FileOutputStream(target)) {
            byte[] buffer = new byte[64 * 1024];
            for (int read; (read = in.read(buffer)) > 0; ) out.write(buffer, 0, read);
        }
    }

    private static void delete_tree(File file) {
        File[] children = file.listFiles();
        if (children != null) for (File child : children) delete_tree(child);
        file.delete();
    }

    private static String read_asset(AssetManager assets, String path) {
        try (InputStream in = assets.open(path)) {
            java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            for (int read; (read = in.read(buffer)) > 0; ) bytes.write(buffer, 0, read);
            return bytes.toString("UTF-8");
        } catch (IOException missing) {
            return "";
        }
    }

    static String read_text(File file) throws IOException {
        return new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8);
    }

    static void write_text_atomically(File file, String text) throws IOException {
        File part = new File(file.getPath() + ".part");
        try (OutputStream out = new FileOutputStream(part)) {
            out.write(text.getBytes(StandardCharsets.UTF_8));
        }
        if (!part.renameTo(file)) throw new IOException("could not write " + file);
    }

    private static String tail(File file, int length) {
        try {
            String text = read_text(file);
            return text.length() <= length ? text : text.substring(text.length() - length);
        } catch (IOException missing) {
            return "";
        }
    }

    // ========================================================================
    // Notification
    // ========================================================================

    private Notification notification(String title, String text) {
        String shown = title.isEmpty() ? getApplicationInfo().loadLabel(getPackageManager()).toString() : title;
        NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        Notification.Builder builder;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(CHANNEL_ID, "Running in the background", NotificationManager.IMPORTANCE_MIN);
            channel.setShowBadge(false);
            manager.createNotificationChannel(channel);
            builder = new Notification.Builder(this, CHANNEL_ID);
        } else {
            builder = new Notification.Builder(this);
        }
        builder.setContentTitle(shown).setContentText(text).setSmallIcon(getApplicationInfo().icon).setOngoing(true);
        Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
        if (open != null) builder.setContentIntent(PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE));
        return builder.build();
    }
}
