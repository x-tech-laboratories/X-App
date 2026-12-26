package com.xtechlaboratories.xlibs;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONException;

import java.io.IOException;

// The page's side of HomeWidget (app/web/home_screen.ts): keeps what the app's home-screen widgets show, and hands over the ticks changed on them.
@CapacitorPlugin(name = "XLibsHomeWidgets")
public class HomeWidgetsPlugin extends Plugin {

    private static HomeWidgetsPlugin open;

    // Tells the page, when one is open, that a tick was changed; the next page to open asks by itself.
    static void tell_page() {
        if (open != null) open.notifyListeners("edited", new JSObject());
    }

    @Override
    public void load() {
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
        try {
            HomeWidget.set(getContext(), widgets, call.getData().optLong("saved"));
            call.resolve();
        } catch (IOException error) {
            call.reject("the widgets could not be kept: " + error.getMessage());
        }
    }

    @PluginMethod
    public void get_edits(PluginCall call) {
        try {
            call.resolve(new JSObject().put("edits", new JSArray(HomeWidget.edits(getContext()).toString())));
        } catch (JSONException error) {
            call.reject("the edits could not be read: " + error.getMessage());
        }
    }
}
