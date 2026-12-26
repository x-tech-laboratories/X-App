package com.xtechlaboratories.xlibs;

// The rows of a home-screen widget, handed to the launcher one at a time as it scrolls.

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.text.Html;
import android.view.View;
import android.widget.RemoteViews;
import android.widget.RemoteViewsService;

import org.json.JSONArray;
import org.json.JSONObject;

public class HomeWidgetRows extends RemoteViewsService {

    // Whether a row's link opens in the app rather than the widget's sheet.
    static final String IN_APP = "in_app";

    @Override
    public RemoteViewsFactory onGetViewFactory(Intent intent) {
        Uri data = intent.getData();
        return new Rows(getApplicationContext(), data == null ? "" : data.getSchemeSpecificPart());
    }

    private static final class Rows implements RemoteViewsFactory {

        private static final int INDENT_DP = 20;

        private final Context context;
        private final String id;
        private JSONArray rows = new JSONArray();
        private String sheet = "";

        Rows(Context context, String id) {
            this.context = context;
            this.id = id;
        }

        @Override
        public void onCreate() {}

        @Override
        public void onDataSetChanged() {
            JSONObject shown = HomeWidget.read(context, id);
            JSONArray kept = shown == null ? null : shown.optJSONArray("rows");
            rows = kept == null ? new JSONArray() : kept;
            sheet = shown == null ? "" : shown.optString("sheet");
        }

        @Override
        public void onDestroy() {}

        @Override
        public int getCount() {
            return rows.length();
        }

        @Override
        public RemoteViews getViewAt(int position) {
            RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.x_app_widget_row);
            // The rows may have changed since the launcher counted them.
            JSONObject row = rows.optJSONObject(position);
            if (row == null) return views;
            boolean done = row.optBoolean("done");
            String html = row.optString("html");
            // A thing done is struck through and quieter, as it is in the app's own text.
            views.setTextViewText(R.id.x_app_widget_row_text, Html.fromHtml(done ? "<s>" + html + "</s>" : html, Html.FROM_HTML_MODE_COMPACT));
            int color = done ? R.color.x_app_widget_quiet : R.color.x_app_widget_text;
            // By its name the color follows the phone's theme by itself, which older versions cannot take.
            if (Build.VERSION.SDK_INT >= 31) views.setColor(R.id.x_app_widget_row_text, "setTextColor", color);
            else views.setTextColor(R.id.x_app_widget_row_text, context.getColor(color));
            String detail = row.optString("detail");
            views.setTextViewText(R.id.x_app_widget_row_detail, detail);
            views.setViewVisibility(R.id.x_app_widget_row_detail, detail.isEmpty() ? View.GONE : View.VISIBLE);
            views.setViewVisibility(R.id.x_app_widget_row_done, row.has("done") ? View.VISIBLE : View.GONE);
            views.setImageViewResource(R.id.x_app_widget_row_done, done ? R.drawable.x_app_widget_done : R.drawable.x_app_widget_not_done);
            views.setContentDescription(R.id.x_app_widget_row_done, context.getString(done ? R.string.x_app_widget_done : R.string.x_app_widget_not_done));
            int indent = Math.round(row.optInt("depth") * INDENT_DP * context.getResources().getDisplayMetrics().density);
            views.setViewPadding(R.id.x_app_widget_row, indent, 0, 0, 0);
            // An item opens in the app, any other row in the widget's sheet.
            boolean in_app = row.has("link");
            Intent open = new Intent().putExtra(IN_APP, in_app);
            String opens = in_app ? row.optString("link") : sheet;
            if (!opens.isEmpty()) open.setData(Uri.parse(opens));
            views.setOnClickFillInIntent(R.id.x_app_widget_row, open);
            Intent change = row.has("tick") ? new Intent().putExtra(HomeWidgetTap.WIDGET, id).putExtra(HomeWidgetTap.TICK, row.optString("tick")).putExtra(HomeWidgetTap.DONE, !done) : open;
            views.setOnClickFillInIntent(R.id.x_app_widget_row_done, change);
            return views;
        }

        @Override
        public RemoteViews getLoadingView() {
            return null;
        }

        @Override
        public int getViewTypeCount() {
            return 1;
        }

        @Override
        public long getItemId(int position) {
            return position;
        }

        @Override
        public boolean hasStableIds() {
            return false;
        }
    }
}
