// The page's side of DaemonService: whether the X-Tech Node runtime is installed and usable, installing or updating
// it, starting and stopping the daemon, the daemon's port and token once it listens, and the run-time permissions the app
// declares.
package com.xtechlaboratories.xlibs;

import android.Manifest;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;

import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONObject;

import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.util.ArrayDeque;
import java.util.Collections;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(
    name = "XLibsPhoneDaemon",
    permissions = { @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS }) }
)
public class PhoneDaemonPlugin extends Plugin {

    private static final String TAG = "XAppDaemon";
    private static final String INSTALL_STATUS = "com.xtechlaboratories.xlibs.NODE_RUNTIME_INSTALL_STATUS";
    private final ExecutorService work = Executors.newCachedThreadPool();
    private BroadcastReceiver install_receiver;

    @Override
    public void load() {
        permission_dialog = bridge.registerForActivityResult(new ActivityResultContracts.RequestMultiplePermissions(), this::after_permissions);
        install_receiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
                if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                    // Android asks the user to confirm the install on a screen of its own.
                    Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
                    if (confirm != null) {
                        confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        context.startActivity(confirm);
                    }
                    return;
                }
                JSObject event = new JSObject();
                event.put("status", status == PackageInstaller.STATUS_SUCCESS ? "installed" : "failed");
                event.put("message", intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
                notifyListeners("install", event);
            }
        };
        // Heard only from this app and the system; the installer answers through this app's own PendingIntent.
        ContextCompat.registerReceiver(getContext(), install_receiver, new IntentFilter(INSTALL_STATUS), ContextCompat.RECEIVER_NOT_EXPORTED);
    }

    @Override
    protected void handleOnDestroy() {
        if (install_receiver != null) getContext().unregisterReceiver(install_receiver);
        work.shutdownNow();
    }

    // ========================================================================
    // The runtime
    // ========================================================================

    @PluginMethod
    public void runtime_state(PluginCall call) {
        NodeRuntime.Status status = NodeRuntime.check(getContext());
        JSObject state = new JSObject();
        state.put("state", status.state.name().toLowerCase());
        state.put("detail", status.detail);
        state.put("version_code", status.version_code);
        state.put("min_version_code", status.min_version_code);
        state.put("node_version", status.node_version);
        state.put("declared", daemon_declared());
        call.resolve(state);
    }

    // Whether the app's manifest declares the daemon's service, which x-app-android adds for an app that opts in.
    private boolean daemon_declared() {
        try {
            getContext().getPackageManager().getServiceInfo(new ComponentName(getContext(), DaemonService.class), 0);
            return true;
        } catch (PackageManager.NameNotFoundException missing) {
            return false;
        }
    }

    // Downloads the runtime's APK and hands it to Android's installer, which asks the user to confirm. Resolves with "needs_permission" after opening the setting that lets this app install apps, when the user has not allowed it. Progress comes as "install" events: {status: "downloading", received, total}, then "installed" or "failed".
    @PluginMethod
    public void install_runtime(PluginCall call) {
        Context context = getContext();
        if (Build.VERSION.SDK_INT >= 26 && !context.getPackageManager().canRequestPackageInstalls()) {
            Intent allow = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + context.getPackageName()));
            allow.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                context.startActivity(allow);
            } catch (RuntimeException no_setting) {
                // Some phones have no such screen; the page says where to find the setting.
            }
            JSObject result = new JSObject();
            result.put("result", "needs_permission");
            call.resolve(result);
            return;
        }
        String url = call.getString("url", NodeRuntime.DOWNLOAD_URL);
        work.execute(() -> {
            try {
                install_from(url);
                JSObject result = new JSObject();
                result.put("result", "confirming");
                call.resolve(result);
            } catch (Exception error) {
                call.reject("the Node runtime could not be downloaded: " + error.getMessage());
            }
        });
    }

    private void install_from(String url) throws Exception {
        Context context = getContext();
        PackageInstaller installer = context.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(NodeRuntime.PACKAGE);
        int id = installer.createSession(params);
        try (PackageInstaller.Session session = installer.openSession(id)) {
            HttpURLConnection connection = (HttpURLConnection) URI.create(url).toURL().openConnection();
            connection.setInstanceFollowRedirects(true);
            connection.setConnectTimeout(30_000);
            connection.setReadTimeout(60_000);
            if (connection.getResponseCode() != 200) throw new Exception("the server answered " + connection.getResponseCode());
            long total = connection.getContentLengthLong();
            try (InputStream in = connection.getInputStream(); OutputStream out = session.openWrite("runtime.apk", 0, total)) {
                byte[] buffer = new byte[256 * 1024];
                long received = 0;
                long told = 0;
                for (int read; (read = in.read(buffer)) > 0; ) {
                    out.write(buffer, 0, read);
                    received += read;
                    if (received - told >= 1024 * 1024 || received == total) {
                        told = received;
                        JSObject event = new JSObject();
                        event.put("status", "downloading");
                        event.put("received", received);
                        event.put("total", total);
                        notifyListeners("install", event);
                    }
                }
                session.fsync(out);
            }
            Intent status = new Intent(INSTALL_STATUS).setPackage(context.getPackageName());
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
            session.commit(PendingIntent.getBroadcast(context, id, status, flags).getIntentSender());
        } catch (Exception error) {
            installer.abandonSession(id);
            throw error;
        }
    }

    // ========================================================================
    // The daemon
    // ========================================================================

    // Whether this start of the app has asked to show notifications, as the page calls start several times.
    private boolean asked_for_notifications;

    @PluginMethod
    public void start(PluginCall call) {
        // Android 13 and later shows the service's notification only with leave, asked for once each time the app starts.
        if (Build.VERSION.SDK_INT >= 33 && !asked_for_notifications && getPermissionState("notifications") != PermissionState.GRANTED) {
            asked_for_notifications = true;
            requestPermissionForAlias("notifications", call, "after_notifications");
            return;
        }
        start_now(call);
    }

    @PermissionCallback
    private void after_notifications(PluginCall call) {
        // The service runs either way; without leave its notification is only hidden.
        start_now(call);
    }

    private void start_now(PluginCall call) {
        Context context = getContext();
        // Running in the background is on unless the app turns it off.
        DaemonService.preferences(context).edit()
            .putString(DaemonService.TITLE_KEY, call.getString("title", ""))
            .putString(DaemonService.TEXT_KEY, call.getString("text", ""))
            .putBoolean(DaemonService.START_AT_BOOT_KEY, !Boolean.FALSE.equals(call.getBoolean("start_at_boot", true)))
            .apply();
        try {
            DaemonService.start(context);
            call.resolve();
        } catch (RuntimeException error) {
            call.reject("the daemon could not start: " + error.getMessage());
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        Context context = getContext();
        DaemonService.preferences(context).edit().putBoolean(DaemonService.RUNNING_KEY, false).apply();
        context.stopService(new Intent(context, DaemonService.class));
        call.resolve();
    }

    // Asks the daemon itself, so it runs off the plugin's thread.
    @PluginMethod
    public void get_state(PluginCall call) {
        Context context = getContext();
        work.execute(() -> {
            StringBuilder problem = new StringBuilder();
            boolean running = DaemonService.read_handshake(context, problem) != null;
            if (!running) Log.i(TAG, "the daemon is not answering: " + problem);
            JSObject state = new JSObject();
            state.put("running", running);
            state.put("start_at_boot", DaemonService.preferences(context).getBoolean(DaemonService.START_AT_BOOT_KEY, true));
            state.put("log", DaemonService.read_log(context));
            JSONObject exit = DaemonService.read_last_exit(context);
            if (exit != null) state.put("last_exit", as_js(exit));
            call.resolve(state);
        });
    }

    // The daemon's port and token, waiting up to wait_ms for it to listen; fails with why not and how it last ended if it does not.
    @PluginMethod
    public void get_daemon(PluginCall call) {
        // Any number: getLong gives its default for a value JSON read as an Integer.
        Object asked = call.getData().opt("wait_ms");
        long wait_ms = asked instanceof Number ? ((Number) asked).longValue() : 0L;
        Context context = getContext();
        work.execute(() -> {
            long until = System.currentTimeMillis() + wait_ms;
            StringBuilder problem = new StringBuilder();
            String told = "";
            while (true) {
                JSONObject handshake = DaemonService.read_handshake(context, problem);
                if (handshake != null) {
                    call.resolve(as_js(handshake));
                    return;
                }
                // Each new reason once, not every round.
                if (!told.equals(problem.toString())) {
                    told = problem.toString();
                    Log.i(TAG, "waiting for the daemon: " + told);
                }
                if (System.currentTimeMillis() >= until) break;
                try {
                    Thread.sleep(100);
                } catch (InterruptedException stop) {
                    Log.w(TAG, "stopped waiting for the daemon");
                    break;
                }
            }
            JSONObject exit = DaemonService.read_last_exit(context);
            String reason = "the daemon is not listening: " + told + (exit == null ? "" : "; it last ended with code " + exit.optInt("code") + (exit.has("error") ? ": " + exit.optString("error") : ""));
            Log.w(TAG, reason);
            call.reject(reason);
        });
    }

    // ========================================================================
    // Permissions
    // ========================================================================

    // One request of the page's: what it asked for and, once Android is asked, how each of those stood before.
    private static final class PermissionRequest {
        final PluginCall call;
        final List<String> names;
        final Map<String, String> asked = new LinkedHashMap<>();

        PermissionRequest(PluginCall call, List<String> names) {
            this.call = call;
            this.names = names;
        }
    }

    // Android asks about one set at a time, so later requests wait; all of this runs on the main thread.
    private ActivityResultLauncher<String[]> permission_dialog;
    private final ArrayDeque<PermissionRequest> permission_requests = new ArrayDeque<>();
    private PermissionRequest asking;
    // The states last told to the daemon and the page.
    private String told_permissions = "";

    // The declared names the call is about, or null once it was refused for one the app does not declare.
    private List<String> permission_names(PluginCall call) {
        try {
            return PhonePermissions.named(getContext(), call.getArray("names", null));
        } catch (IllegalArgumentException undeclared) {
            call.reject(undeclared.getMessage());
            return null;
        }
    }

    private JSObject permission_states_of(List<String> names) {
        return new JSObject().put("states", PhonePermissions.states(getContext(), names, getActivity()));
    }

    @PluginMethod
    public void permission_states(PluginCall call) {
        List<String> names = permission_names(call);
        if (names != null) call.resolve(permission_states_of(names));
    }

    // Asks for the named permissions not granted yet and resolves with how each then stands; Android shows no dialog for one refused for good.
    @PluginMethod
    public void request_permissions(PluginCall call) {
        List<String> names = permission_names(call);
        if (names == null) return;
        getActivity().runOnUiThread(() -> {
            permission_requests.add(new PermissionRequest(call, names));
            if (asking == null) ask_next();
        });
    }

    private void ask_next() {
        asking = permission_requests.poll();
        if (asking == null) return;
        for (String name : asking.names) {
            String state = PhonePermissions.state(getContext(), name, getActivity());
            if (!state.equals(PhonePermissions.GRANTED) && !state.equals(PhonePermissions.NOT_NEEDED)) asking.asked.put(name, state);
        }
        if (asking.asked.isEmpty()) after_permissions(Collections.emptyMap());
        else permission_dialog.launch(asking.asked.keySet().toArray(new String[0]));
    }

    private void after_permissions(Map<String, Boolean> answers) {
        PermissionRequest request = asking;
        // An answer to a window Android has since made anew has no request here.
        if (request == null) return;
        for (Map.Entry<String, String> asked : request.asked.entrySet()) {
            if (Boolean.FALSE.equals(answers.get(asked.getKey()))) PhonePermissions.keep_refusal(getContext(), asked.getKey(), asked.getValue(), getActivity());
        }
        request.call.resolve(permission_states_of(request.names));
        tell_permissions(true);
        ask_next();
    }

    // Tells the daemon and the page how every declared permission stands, when that changed or a request just finished.
    private void tell_permissions(boolean finished) {
        List<String> declared = PhonePermissions.declared(getContext());
        if (declared.isEmpty()) return;
        JSObject event = permission_states_of(declared);
        String now = event.toString();
        if (!finished && now.equals(told_permissions)) return;
        told_permissions = now;
        PhonePermissions.tell_daemon(getContext());
        notifyListeners("permissions", event);
    }

    // Back from Android's settings, where the user may have changed them.
    @Override
    protected void handleOnResume() {
        tell_permissions(false);
    }

    // The app's own page in Android's settings, for a permission refused for good.
    @PluginMethod
    public void open_app_settings(PluginCall call) {
        Intent settings = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", getContext().getPackageName(), null));
        settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(settings);
            call.resolve();
        } catch (RuntimeException no_screen) {
            call.reject("Android's settings for this app did not open: " + no_screen.getMessage());
        }
    }

    private static JSObject as_js(JSONObject json) {
        JSObject object = new JSObject();
        for (Iterator<String> keys = json.keys(); keys.hasNext(); ) {
            String key = keys.next();
            object.put(key, json.opt(key));
        }
        return object;
    }
}
