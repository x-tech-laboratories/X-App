# Keep rules every app that uses X-App's Android module gets with it, so a shrunk release build keeps what Java finds
# only by name. Capacitor's own rules keep the plugins, and Android's manifest rules keep the service and receivers.

# An app's own bridge handlers, which DaemonBridge loads by the names in the manifest's BRIDGE_HANDLERS.
-keep class * implements com.xtechlaboratories.xlibs.DaemonBridge$Handlers {
    public <init>();
    public void register(com.xtechlaboratories.xlibs.DaemonBridge);
}

# The glue in src/main/cpp is found by the JNI names of these methods and their classes.
-keepclasseswithmembernames,includedescriptorclasses class com.xtechlaboratories.xlibs.** {
    native <methods>;
}
