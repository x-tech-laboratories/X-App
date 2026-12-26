package com.xtechlaboratories.xlibs;

// One of the app's widgets on the home screen, drawn from the rows the page last handed over (HomeWidgetsPlugin), so it
// shows them while the app is closed. x-app-android writes a class for each widget that names its id, since Android
// tells widgets apart by their class.

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.appwidget.AppWidgetProviderInfo;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.view.View;
import android.widget.RemoteViews;

import org.json.JSONException;
import org.json.JSONObject;

public abstract class HomeWidget extends AppWidgetProvider {

    private static final String PREFERENCES = "x-app-home-widgets";
    private static final String WIDGETS_KEY = "widgets";

    private final String id;

    protected HomeWidget(String id) {
        this.id = id;
    }

    // ========================================================================
    // What they show
    // ========================================================================

    static void keep(Context context, String widgets) {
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
        Intent open = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        if (open == null) return views;
        String link = shown == null ? "" : shown.optString("link");
        views.setOnClickPendingIntent(R.id.x_app_widget, PendingIntent.getActivity(context, widget, link.isEmpty() ? open : link_intent(open).setData(Uri.parse(link)), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
        // Each row fills in its own link, so this one stays changeable; it names the app's own activity, as Android asks of such.
        int changeable = Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0;
        views.setPendingIntentTemplate(R.id.x_app_widget_rows, PendingIntent.getActivity(context, -1 - widget, link_intent(open), changeable | PendingIntent.FLAG_UPDATE_CURRENT));
        return views;
    }

    // An intent that opens a link in the app's own activity.
    private static Intent link_intent(Intent open) {
        return new Intent(Intent.ACTION_VIEW).setComponent(open.getComponent()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    }
}
