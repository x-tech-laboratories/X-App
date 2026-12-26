package com.xtechlaboratories.xlibs;

import android.annotation.SuppressLint;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.webkit.WebViewAssetLoader;

import com.getcapacitor.CapConfig;

// Has a tick made on the home screen saved: by the app's page when one is open, or else by loading the page unseen, which
// opens the phone's copy of the data, saves the tick and closes (answer_home_host in app/web/home_screen.ts).
public class HomeEdits extends BroadcastReceiver {

    // Android gives a broadcast about ten seconds; an edit not saved by then waits for the next try or the app.
    private static final long LONGEST_MS = 9_000;

    private static WebView unseen;

    static void save(Context context) {
        context.sendBroadcast(new Intent(context, HomeEdits.class));
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        if (HomeWidgetsPlugin.tell_page()) return;
        PendingResult result = goAsync();
        // A page still saving an earlier edit is replaced by one that saves both.
        close();
        open(context.getApplicationContext(), result);
    }

    private static void close() {
        if (unseen != null) unseen.destroy();
        unseen = null;
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private static void open(Context context, PendingResult result) {
        Handler main = new Handler(Looper.getMainLooper());
        // The same address Capacitor serves the app's page at, so the page finds the same data.
        CapConfig config = CapConfig.loadDefault(context);
        String host = config.getHostname();
        Uri page = new Uri.Builder().scheme(config.getAndroidScheme()).authority(host).path("/index.html").build();
        WebViewAssetLoader.AssetsPathHandler assets = new WebViewAssetLoader.AssetsPathHandler(context);
        WebViewAssetLoader loader = new WebViewAssetLoader.Builder().setDomain(host).setHttpAllowed(true).addPathHandler("/", (path) -> assets.handle("public/" + path)).build();
        WebView view = new WebView(context);
        unseen = view;
        Runnable finish = new Runnable() {
            private boolean done = false;

            @Override
            public void run() {
                if (done) return;
                done = true;
                if (unseen == view) close();
                result.finish();
            }
        };
        main.postDelayed(finish, LONGEST_MS);
        view.getSettings().setJavaScriptEnabled(true);
        view.getSettings().setDomStorageEnabled(true);
        view.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return loader.shouldInterceptRequest(request.getUrl());
            }
        });
        view.addJavascriptInterface(new Host(context, () -> main.post(finish)), "XLibsHomeHost");
        view.resumeTimers();
        view.loadUrl(page.toString());
    }

    // What the unseen page reaches as window.XLibsHomeHost (HomeHost in app/web/home_screen.ts).
    private static final class Host {
        private final Context context;
        private final Runnable finish;

        Host(Context context, Runnable finish) {
            this.context = context;
            this.finish = finish;
        }

        @JavascriptInterface
        public String edits() {
            return HomeWidget.edits(context).toString();
        }

        @JavascriptInterface
        public void forget(int up_to) {
            HomeWidget.forget_edits(context, up_to);
        }

        @JavascriptInterface
        public void set(String widgets) {
            HomeWidget.keep(context, widgets);
            HomeWidget.draw_all(context);
        }

        @JavascriptInterface
        public void finished() {
            finish.run();
        }
    }
}
