package com.xtechlaboratories.xlibs;

import android.graphics.Outline;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.View;
import android.view.ViewOutlineProvider;
import android.view.Window;

import androidx.activity.OnBackPressedCallback;

import com.getcapacitor.BridgeActivity;

// A home-screen widget's own page, over the home screen, where it is edited: the app's page as the app itself opens it,
// on the widget's route, in a window that leaves the home screen in sight.
public class HomeSheet extends BridgeActivity {

    private static final double HEIGHT = 0.6;
    private static final int MARGIN_DP = 8;
    private static final int CORNER_DP = 16;

    // How long the page keeps saving after the sheet is put away.
    private static final long SAVING_MS = 1_500;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable close = super::finishAndRemoveTask;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Window window = getWindow();
        DisplayMetrics screen = getResources().getDisplayMetrics();
        window.setLayout(screen.widthPixels - Math.round(2 * MARGIN_DP * screen.density), (int) (screen.heightPixels * HEIGHT));
        // The page would otherwise cover the window's rounded corners.
        View content = findViewById(android.R.id.content);
        content.setOutlineProvider(new ViewOutlineProvider() {
            @Override
            public void getOutline(View view, Outline outline) {
                outline.setRoundRect(0, 0, view.getWidth(), view.getHeight(), CORNER_DP * screen.density);
            }
        });
        content.setClipToOutline(true);
        window.setGravity(Gravity.BOTTOM);
        setFinishOnTouchOutside(true);
        // Capacitor's own answer to Back stays on a page that has nowhere to go back to.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                finish();
            }
        });
    }

    // Capacitor sets a theme that fills the screen as it starts.
    @Override
    public void setTheme(int theme) {
        super.setTheme(R.style.XAppHomeSheet);
    }

    // A tap outside and Back put the sheet away at once, its page closing only after it saved.
    @Override
    public void finish() {
        if (!moveTaskToBack(true)) super.finish();
    }

    @Override
    public void onStart() {
        super.onStart();
        main.removeCallbacks(close);
    }

    @Override
    public void onStop() {
        super.onStop();
        main.postDelayed(close, SAVING_MS);
    }
}
