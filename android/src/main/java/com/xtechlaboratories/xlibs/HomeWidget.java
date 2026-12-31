package com.xtechlaboratories.xlibs;

// One of the app's widgets on the home screen, drawn from the rows the app last handed over (app/home_widgets.ts), so it shows them while the app is closed.

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.appwidget.AppWidgetProviderInfo;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.util.Log;
import android.view.View;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.util.Arrays;
import java.util.stream.LongStream;

// x-app-android writes a class for each widget that names its id, since Android tells widgets apart by their class.
public abstract class HomeWidget extends AppWidgetProvider {

    private final String id;

    protected HomeWidget(String id) {
        this.id = id;
    }

    // ========================================================================
    // What they show
    // ========================================================================

    // Kept in files, since the app's daemon writes them from a process of its own: the widgets as last handed over, and a file for each tick changed and not saved yet.
    private static File folder(Context context) {
        return new File(context.getFilesDir(), "x-app-home-widgets");
    }

    private static File widgets_file(Context context) {
        return new File(folder(context), "widgets.json");
    }

    private static File edits_folder(Context context) {
        return new File(folder(context), "edits");
    }

    // The widgets as they stand with every edit up to the one named saved, which are forgotten; then draws them.
    static void set(Context context, JSONObject widgets, long saved) throws IOException {
        folder(context).mkdirs();
        DaemonService.write_text_atomically(widgets_file(context), widgets.toString());
        for (long edit : edit_ids(context)) if (edit <= saved) new File(edits_folder(context), String.valueOf(edit)).delete();
        draw_all(context);
    }

    // The widget as it was last handed over with the ticks changed since, or null before the app first opened.
    static JSONObject read(Context context, String id) {
        try {
            JSONObject widget = new JSONObject(DaemonService.read_text(widgets_file(context))).optJSONObject(id);
            JSONArray rows = widget == null ? null : widget.optJSONArray("rows");
            JSONArray edits = edits(context);
            for (int at = 0; rows != null && at < edits.length(); at++) {
                JSONObject edit = edits.getJSONObject(at);
                for (int row = 0; id.equals(edit.getString("widget")) && row < rows.length(); row++) {
                    if (edit.getString("tick").equals(rows.getJSONObject(row).optString("tick"))) rows.getJSONObject(row).put("done", edit.getBoolean("done"));
                }
            }
            return widget;
        } catch (IOException | JSONException missing) {
            return null;
        }
    }

    // ========================================================================
    // Edits
    // ========================================================================

    // The id in an edit's file name, or none when the number is too long to be one.
    private static LongStream edit_id(String name) {
        try {
            return LongStream.of(Long.parseLong(name));
        } catch (NumberFormatException too_long) {
            return LongStream.empty();
        }
    }

    private static long[] edit_ids(Context context) {
        String[] names = edits_folder(context).list((folder, name) -> name.matches("\\d+"));
        return names == null ? new long[0] : Arrays.stream(names).flatMapToLong(HomeWidget::edit_id).sorted().toArray();
    }

    // The ticks changed and not saved yet, oldest first, as HomeEdit in app/home_widgets.ts.
    static JSONArray edits(Context context) {
        JSONArray edits = new JSONArray();
        for (long id : edit_ids(context)) {
            try {
                edits.put(new JSONObject(DaemonService.read_text(new File(edits_folder(context), String.valueOf(id)))).put("id", id));
            } catch (IOException | JSONException saved_meanwhile) {
                // Forgotten since its name was read.
            }
        }
        return edits;
    }

    // Keeps a changed tick, shows it at once, and tells whoever keeps the app's data: its daemon, or its page when one is open.
    static void edit(Context context, String widget, String tick, boolean done) {
        edits_folder(context).mkdirs();
        long[] waiting = edit_ids(context);
        long id = Math.max(System.currentTimeMillis(), waiting.length == 0 ? 0 : waiting[waiting.length - 1] + 1);
        try {
            DaemonService.write_text_atomically(new File(edits_folder(context), String.valueOf(id)), new JSONObject().put("widget", widget).put("tick", tick).put("done", done).toString());
        } catch (IOException | JSONException error) {
            Log.w("XAppHomeWidget", "a tick could not be kept", error);
            return;
        }
        draw_all(context);
        if (DaemonService.declared(context)) DaemonService.start(context);
        else HomeWidgetsPlugin.tell_page();
    }

    // What the app's daemon reaches over its bridge.
    static void register(DaemonBridge bridge) {
        bridge.handle("home_widgets.set", (context, args) -> {
            set(context, args.getJSONObject("widgets"), args.optLong("saved"));
            return true;
        });
        bridge.handle("home_widgets.edits", (context, args) -> new JSONObject().put("edits", edits(context)));
    }

    // ========================================================================
    // Drawing
    // ========================================================================

    // Asks each of the app's widgets on the home screen to draw itself again.
    static void draw_all(Context context) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        // A phone without home-screen widgets, such as some tablets for work, has no manager.
        if (manager == null) return;
        for (AppWidgetProviderInfo info : manager.getInstalledProvidersForPackage(context.getPackageName(), null)) {
            int[] placed = manager.getAppWidgetIds(info.provider);
            if (placed.length == 0) continue;
            context.sendBroadcast(new Intent(AppWidgetManager.ACTION_APPWIDGET_UPDATE).setComponent(info.provider).putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, placed));
        }
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] placed) {
        for (int widget : placed) manager.updateAppWidget(widget, views(context, widget));
        manager.notifyAppWidgetViewDataChanged(placed, R.id.x_app_widget_rows);
    }

    private RemoteViews views(Context context, int widget) {
        JSONObject shown = read(context, id);
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.x_app_widget);
        String name = shown == null ? "" : shown.optString("name");
        views.setTextViewText(R.id.x_app_widget_name, name);
        views.setViewVisibility(R.id.x_app_widget_name, name.isEmpty() ? View.GONE : View.VISIBLE);
        views.setTextViewText(R.id.x_app_widget_empty, shown == null ? context.getString(R.string.x_app_widget_unopened) : shown.optString("empty"));
        // The data sets one widget's rows apart from another's, since Android compares intents without their extras.
        Intent rows = new Intent(context, HomeWidgetRows.class).setData(Uri.fromParts("x-app-widget", id, String.valueOf(widget)));
        views.setRemoteAdapter(R.id.x_app_widget_rows, rows);
        views.setEmptyView(R.id.x_app_widget_rows, R.id.x_app_widget_empty);
        Intent open = open_intent(context, shown == null ? "" : shown.optString("link"));
        if (open == null) return views;
        views.setOnClickPendingIntent(R.id.x_app_widget, PendingIntent.getActivity(context, widget, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
        // Each row fills in what its tap does, so this one stays changeable; it names the class, as Android asks of such.
        int changeable = Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0;
        views.setPendingIntentTemplate(R.id.x_app_widget_rows, PendingIntent.getActivity(context, -1 - widget, new Intent(context, HomeWidgetTap.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), changeable | PendingIntent.FLAG_UPDATE_CURRENT));
        return views;
    }

    // Opens the app on a link, or as its icon does without one; null for an app with no window.
    static Intent open_intent(Context context, String link) {
        Intent launch = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        if (launch == null || link.isEmpty()) return launch;
        return new Intent(Intent.ACTION_VIEW, Uri.parse(link)).setComponent(launch.getComponent()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    }
}
