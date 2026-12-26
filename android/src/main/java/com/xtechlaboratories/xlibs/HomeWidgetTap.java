package com.xtechlaboratories.xlibs;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;

// A tap on a home-screen widget's row, which shows nothing itself: a tick is changed in place, anything else opens the app on the row's item. A list's rows share one intent, so both come through here.
public class HomeWidgetTap extends Activity {

    static final String LINK = "link";
    static final String WIDGET = "widget";
    static final String TICK = "tick";
    static final String DONE = "done";

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Intent tap = getIntent();
        String tick = tap.getStringExtra(TICK);
        if (tick != null) {
            HomeWidget.edit(getApplicationContext(), tap.getStringExtra(WIDGET), tick, tap.getBooleanExtra(DONE, false));
        } else {
            String link = tap.getStringExtra(LINK);
            Intent open = HomeWidget.open_intent(this, link == null ? "" : link);
            if (open != null) startActivity(open);
        }
        finish();
    }
}
