// Starts the phone service again once the phone has booted, if the app asked for that and it was running; and the
// app's daemon (DaemonService) the same way, for an app that declares it.
package com.xtechlaboratories.xlibs;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ComponentInfo;
import android.content.pm.PackageManager;
import android.content.ComponentName;

public class PhoneServiceBoot extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (!Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction()) && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(intent.getAction())) return;
        if (was_running(PhoneService.preferences(context), PhoneService.START_AT_BOOT_KEY, false, PhoneService.RUNNING_KEY) && declared(context, PhoneService.class)) PhoneService.start(context);
        if (was_running(DaemonService.preferences(context), DaemonService.START_AT_BOOT_KEY, true, DaemonService.RUNNING_KEY) && declared(context, DaemonService.class)) DaemonService.start(context);
    }

    private static boolean was_running(SharedPreferences settings, String at_boot_key, boolean at_boot_default, String running_key) {
        return settings.getBoolean(at_boot_key, at_boot_default) && settings.getBoolean(running_key, false);
    }

    private static boolean declared(Context context, Class<?> service) {
        try {
            ComponentInfo info = context.getPackageManager().getServiceInfo(new ComponentName(context, service), 0);
            return info != null;
        } catch (PackageManager.NameNotFoundException missing) {
            return false;
        }
    }
}
