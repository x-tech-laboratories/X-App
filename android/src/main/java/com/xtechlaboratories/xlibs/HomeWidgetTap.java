package com.xtechlaboratories.xlibs;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;

// A tap on a home-screen widget's row, which shows nothing itself: a tick is kept and saved in place, an item opens in
// the app, and anything else opens the widget's page in a sheet. A list's rows share one intent, so all come through here.
public class HomeWidgetTap extends Activity {

    static final String WIDGET = "widget";
    static final String TICK = "tick";
    static final String DONE = "done";

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Intent tap = getIntent();
        String tick = tap.getStringExtra(TICK);
        if (tick != null) {
            HomeWidget.edit(this, tap.getStringExtra(WIDGET), tick, tap.getBooleanExtra(DONE, false));
            HomeWidget.draw_all(this);
            HomeEdits.save(this);
        } else if (tap.getData() != null) {
            Class<?> sheet = tap.getBooleanExtra(HomeWidgetRows.IN_APP, false) ? null : HomeSheet.class;
            Intent open = HomeWidget.open_intent(this, tap.getData().toString(), sheet);
            if (open != null) startActivity(open);
        }
        finish();
    }
}
