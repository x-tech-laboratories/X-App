package com.xtechlaboratories.xlibs;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// The page's side of HomeWidget (app/web/home_screen.ts): keeps what the app's home-screen widgets show and draws them again.
@CapacitorPlugin(name = "XLibsHomeWidgets")
public class HomeWidgetsPlugin extends Plugin {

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
}
