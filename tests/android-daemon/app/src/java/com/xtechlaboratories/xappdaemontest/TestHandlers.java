package com.xtechlaboratories.xappdaemontest;

// The emulator test app's own bridge handler, as an app adds its own: named in capacitor.config.json, copied by x-app-android from src/java.
import com.xtechlaboratories.xlibs.DaemonBridge;

import org.json.JSONObject;

public final class TestHandlers implements DaemonBridge.Handlers {
    @Override
    public void register(DaemonBridge bridge) {
        bridge.handle("test.greet", (context, args) -> new JSONObject().put("greeting", "hello " + args.optString("name", "nobody")).put("package", context.getPackageName()));
    }
}
