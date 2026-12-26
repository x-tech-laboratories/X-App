package com.xtechlaboratories.xlibs;

// One of the app's widgets on the home screen, drawn from the rows the page last handed over (HomeWidgetsPlugin), so it shows them while the app is closed.

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.appwidget.AppWidgetProviderInfo;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.util.Log;
import android.view.View;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

// x-app-android writes a class for each widget that names its id, since Android tells widgets apart by their class.
public abstract class HomeWidget extends AppWidgetProvider {

    private static final String PREFERENCES = "x-app-home-widgets";
    private static final String WIDGETS_KEY = "widgets";
    private static final String EDITS_KEY = "edits";
    private static final String LAST_EDIT_KEY = "last_edit";

    private final String id;

    protected HomeWidget(String id) {
        this.id = id;
    }

    // ========================================================================
    // What they show
    // ========================================================================

    static synchronized void keep(Context context, String widgets) {
        preferences(context).edit().putString(WIDGETS_KEY, widgets).apply();
    }

    // The widget as the page last handed it over, or null before the app first opened.
    static JSONObject read(Context context, String id) {
        try {
            return new JSONObject(preferences(context).getString(WIDGETS_KEY, "{}")).optJSONObject(id);
        } catch (JSONException error) {
            return null;
        }
    }

    // ========================================================================
    // Edits
    // ========================================================================

    // The ticks changed on the home screen and not saved yet, as the page reads them (HomeEdit), oldest first.
    static synchronized JSONArray edits(Context context) {
        try {
            return new JSONArray(preferences(context).getString(EDITS_KEY, "[]"));
        } catch (JSONException error) {
            return new JSONArray();
        }
    }

    // Keeps a tick for a page to save and shows it on the widget now.
    static synchronized void edit(Context context, String widget, String tick, boolean done) {
        SharedPreferences kept = preferences(context);
        int edit = kept.getInt(LAST_EDIT_KEY, 0) + 1;
        try {
            JSONArray edits = edits(context).put(new JSONObject().put("id", edit).put("widget", widget).put("tick", tick).put("done", done));
            JSONObject widgets = new JSONObject(kept.getString(WIDGETS_KEY, "{}"));
            JSONObject shown = widgets.optJSONObject(widget);
            JSONArray rows = shown == null ? null : shown.optJSONArray("rows");
            for (int at = 0; rows != null && at < rows.length(); at++) {
                if (tick.equals(rows.getJSONObject(at).optString("tick"))) rows.getJSONObject(at).put("done", done);
            }
            kept.edit().putInt(LAST_EDIT_KEY, edit).putString(EDITS_KEY, edits.toString()).putString(WIDGETS_KEY, widgets.toString()).apply();
        } catch (JSONException error) {
            Log.w("XAppHomeWidget", "a tick could not be kept", error);
        }
    }

    static synchronized void forget_edits(Context context, int up_to) {
        JSONArray edits = edits(context);
        JSONArray left = new JSONArray();
        for (int at = 0; at < edits.length(); at++) {
            JSONObject edit = edits.optJSONObject(at);
            if (edit != null && edit.optInt("id") > up_to) left.put(edit);
        }
        preferences(context).edit().putString(EDITS_KEY, left.toString()).apply();
    }

    private static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE);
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
        String link = shown == null ? "" : shown.optString("link");
        String sheet = shown == null ? "" : shown.optString("sheet");
        PendingIntent open_app = pending(context, widget * 2, open_intent(context, link, null));
        views.setOnClickPendingIntent(R.id.x_app_widget_name, open_app);
        views.setOnClickPendingIntent(R.id.x_app_widget, sheet.isEmpty() ? open_app : pending(context, widget * 2 + 1, open_intent(context, sheet, HomeSheet.class)));
        // Each row fills in what its tap does, so this one stays changeable; it names the class, as Android asks of such.
        int changeable = Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0;
        Intent tap = new Intent(context, HomeWidgetTap.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        views.setPendingIntentTemplate(R.id.x_app_widget_rows, PendingIntent.getActivity(context, widget, tap, changeable | PendingIntent.FLAG_UPDATE_CURRENT));
        return views;
    }

    // Opens a link in the app's own window, or in the class given; without a link, the app as its icon does.
    static Intent open_intent(Context context, String link, Class<?> in) {
        Intent launch = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        if (launch == null || link.isEmpty()) return launch;
        Intent open = new Intent(Intent.ACTION_VIEW, Uri.parse(link)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return in == null ? open.setComponent(launch.getComponent()) : open.setClass(context, in);
    }

    private static PendingIntent pending(Context context, int request, Intent intent) {
        return intent == null ? null : PendingIntent.getActivity(context, request, intent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }
}
