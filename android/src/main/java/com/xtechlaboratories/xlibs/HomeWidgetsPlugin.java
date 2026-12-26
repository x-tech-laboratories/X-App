package com.xtechlaboratories.xlibs;

import android.app.Activity;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONException;

// The page's side of HomeWidget (app/web/home_screen.ts): keeps what the app's home-screen widgets show, draws them again,
// and hands over the edits made on them.
@CapacitorPlugin(name = "XLibsHomeWidgets")
public class HomeWidgetsPlugin extends Plugin {

    // The one page open, in the app's window or the sheet's.
    private static HomeWidgetsPlugin open;

    // Whether a page is open to save the edits, told that there are some.
    static boolean tell_page() {
        if (open == null) return false;
        open.notifyListeners("edited", new JSObject());
        return true;
    }

    // The page holds the data in memory, so the app's own window closes as the sheet opens; the sheet closes by itself.
    @Override
    public void load() {
        Activity before = open == null ? null : open.getActivity();
        if (before != null && before != getActivity() && !(before instanceof HomeSheet)) before.finish();
        open = this;
    }

    @Override
    protected void handleOnDestroy() {
        if (open == this) open = null;
    }

    @PluginMethod
    public void set(PluginCall call) {
        JSObject widgets = call.getObject("widgets");
        if (widgets == null) {
            call.reject("widgets is missing");
            return;
        }
        HomeWidget.keep(getContext(), widgets.toString());
        HomeWidget.draw_all(getContext());
        call.resolve();
    }

    @PluginMethod
    public void get_edits(PluginCall call) {
        try {
            call.resolve(new JSObject().put("edits", new JSArray(HomeWidget.edits(getContext()).toString())));
        } catch (JSONException error) {
            call.reject("the edits could not be read: " + error.getMessage());
        }
    }

    @PluginMethod
    public void forget_edits(PluginCall call) {
        HomeWidget.forget_edits(getContext(), call.getInt("up_to", 0));
        call.resolve();
    }
}
