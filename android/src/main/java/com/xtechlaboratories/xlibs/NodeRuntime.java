// The X-Tech Node runtime: one Android package, installed apart from the apps, that holds libnode.so for every X-app
// whose daemon runs on the phone. This finds it, checks that it is the one X-Tech signed and that it is new enough, and
// loads its libraries into this process straight from its APK, where they are stored uncompressed.
// Adapted from node-android's test/shared-runtime/client NodeRuntime.java (MIT, same organisation).
package com.xtechlaboratories.xlibs;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.os.Build;
import android.os.Bundle;

import java.security.MessageDigest;

public final class NodeRuntime {

    // ========================================================================
    // The package
    // ========================================================================

    public static final String PACKAGE = "com.xtechlaboratories.noderuntime";
    // SHA-256 of the X-Tech release key's certificate, which signs every runtime release.
    public static final String CERT_SHA256 = "744e1b3d45b346a1778f4af06291cb7489782e39e5907934354b211f3bfddbb7";
    // Where an app that has none of its own installs it from.
    public static final String DOWNLOAD_URL = "https://github.com/x-tech-laboratories/node-android/releases/latest/download/x-tech-node-runtime.apk";

    // The Node major X-App's glue and daemon entry are written for, and the oldest N-API their addons need.
    public static final int NODE_MAJOR = 24;
    public static final int MIN_NAPI_VERSION = 8;
    // The oldest runtime X-App works with: v24.22.1.14, the first release. An app asks for a newer one in its manifest.
    public static final long MIN_VERSION_CODE = 14;
    public static final String MIN_VERSION_META = "com.xtechlaboratories.xlibs.NODE_RUNTIME_MIN_VERSION";

    private static final String META_NODE_VERSION = "nodeandroid.NODE_VERSION";
    private static final String META_NODE_MAJOR = "nodeandroid.NODE_MAJOR";
    private static final String META_NAPI_VERSION = "nodeandroid.NAPI_VERSION";
    private static final String ABI = "arm64-v8a";

    public enum State { OK, NOT_INSTALLED, WRONG_SIGNER, TOO_OLD, INCOMPATIBLE }

    // What the check found; it never throws, since the page shows the state to the user.
    public static final class Status {
        public final State state;
        public final String detail;
        public final long version_code;
        public final long min_version_code;
        public final String node_version;
        final ApplicationInfo app;

        Status(State state, String detail, long version_code, long min_version_code, String node_version, ApplicationInfo app) {
            this.state = state;
            this.detail = detail;
            this.version_code = version_code;
            this.min_version_code = min_version_code;
            this.node_version = node_version;
            this.app = app;
        }

        @Override
        public String toString() {
            return state + " versionCode=" + version_code + " (need " + min_version_code + ") node=" + node_version + " (" + detail + ")";
        }
    }

    private NodeRuntime() {}

    // The oldest runtime this app works with: its manifest's, when it names one newer than X-App's own.
    public static long min_version_code(Context context) {
        try {
            ApplicationInfo info = context.getPackageManager().getApplicationInfo(context.getPackageName(), PackageManager.GET_META_DATA);
            Bundle meta = info.metaData;
            long asked = meta == null ? 0 : meta.getInt(MIN_VERSION_META, 0);
            return Math.max(asked, MIN_VERSION_CODE);
        } catch (PackageManager.NameNotFoundException error) {
            return MIN_VERSION_CODE;
        }
    }

    // ========================================================================
    // Check
    // ========================================================================

    public static Status check(Context context) {
        return check(context, min_version_code(context));
    }

    @SuppressWarnings("deprecation")
    static Status check(Context context, long min_version_code) {
        PackageManager manager = context.getPackageManager();
        PackageInfo info;
        try {
            int flags = PackageManager.GET_META_DATA | (Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES);
            info = manager.getPackageInfo(PACKAGE, flags);
        } catch (PackageManager.NameNotFoundException error) {
            return new Status(State.NOT_INSTALLED, PACKAGE + " is not installed", -1, min_version_code, null, null);
        }
        long version_code = Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
        Bundle meta = info.applicationInfo.metaData;
        String node_version = meta == null ? null : meta.getString(META_NODE_VERSION);
        int major = meta == null ? -1 : meta.getInt(META_NODE_MAJOR, -1);
        int napi = meta == null ? -1 : meta.getInt(META_NAPI_VERSION, -1);
        // The signer first: nothing else in a package someone else signed counts, and nothing is loaded from it.
        if (!signed_by_x_tech(manager, info)) return new Status(State.WRONG_SIGNER, "not signed with the X-Tech release key", version_code, min_version_code, node_version, null);
        if (version_code < min_version_code) return new Status(State.TOO_OLD, "need versionCode " + min_version_code + " or later", version_code, min_version_code, node_version, null);
        if (major != NODE_MAJOR || napi < MIN_NAPI_VERSION) {
            return new Status(State.INCOMPATIBLE, "Node " + major + " with N-API " + napi + ", need Node " + NODE_MAJOR + " with N-API " + MIN_NAPI_VERSION + " or later", version_code, min_version_code, node_version, null);
        }
        return new Status(State.OK, "Node " + node_version + " from " + info.applicationInfo.sourceDir, version_code, min_version_code, node_version, info.applicationInfo);
    }

    @SuppressWarnings("deprecation")
    private static boolean signed_by_x_tech(PackageManager manager, PackageInfo info) {
        byte[] want = unhex(CERT_SHA256);
        if (Build.VERSION.SDK_INT >= 28) return manager.hasSigningCertificate(info.packageName, want, PackageManager.CERT_INPUT_SHA256);
        Signature[] signatures = info.signatures;
        return signatures != null && signatures.length == 1 && MessageDigest.isEqual(want, sha256(signatures[0].toByteArray()));
    }

    // ========================================================================
    // Load
    // ========================================================================

    // Loads libc++_shared.so and libnode.so from inside the runtime's APK, then X-App's glue, and returns libnode.so's path for the glue to find Node's start in. Only after a check that said OK.
    static String load(Status status) {
        if (status.state != State.OK || status.app == null) throw new IllegalStateException("the Node runtime is not usable: " + status);
        String libraries = status.app.sourceDir + "!/lib/" + ABI + "/";
        System.load(libraries + "libc++_shared.so");
        System.load(libraries + "libnode.so");
        System.loadLibrary("xappnode");
        return libraries + "libnode.so";
    }

    // ========================================================================
    // Bytes
    // ========================================================================

    private static byte[] sha256(byte[] data) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(data);
        } catch (Exception error) {
            throw new IllegalStateException(error);
        }
    }

    private static byte[] unhex(String text) {
        byte[] bytes = new byte[text.length() / 2];
        for (int at = 0; at < bytes.length; at++) bytes[at] = (byte) (Character.digit(text.charAt(2 * at), 16) << 4 | Character.digit(text.charAt(2 * at + 1), 16));
        return bytes;
    }
}
