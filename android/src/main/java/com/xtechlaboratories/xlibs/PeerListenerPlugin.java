package com.xtechlaboratories.xlibs;

import android.content.Context;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.net.wifi.WifiManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;

import org.json.JSONArray;

// Finding the app's daemons and servers on the local network through Android's NsdManager (mDNS), which the page cannot
// do itself. Each service found is resolved to an address and sent to the page as a "found" event with its TXT record,
// and each one gone as a "lost" event. The page's own libp2p node does the rest: a phone no longer listens on a port.
@CapacitorPlugin(name = "XLibsPeerListener")
public class PeerListenerPlugin extends Plugin {

    private final List<NsdManager.DiscoveryListener> discoveries = Collections.synchronizedList(new ArrayList<>());
    private WifiManager.MulticastLock multicast;

    private NsdManager nsd() {
        return (NsdManager) getContext().getSystemService(Context.NSD_SERVICE);
    }

    // Looks for services of each type given, sending each one found, once resolved to an address, as a "found" event.
    @PluginMethod
    public void discover(PluginCall call) {
        stop_discovering();
        Context context = getContext();
        WifiManager wifi = (WifiManager) context.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        if (wifi != null) {
            try {
                multicast = wifi.createMulticastLock("x-app-discovery");
                multicast.setReferenceCounted(false);
                multicast.acquire();
            } catch (SecurityException missing) {
                // Without the multicast permission, services are found only while the screen is on.
                multicast = null;
            }
        }
        JSONArray types = call.getArray("types", new com.getcapacitor.JSArray());
        for (int at = 0; at < types.length(); at++) {
            String type = types.optString(at);
            NsdManager.DiscoveryListener listener = new NsdManager.DiscoveryListener() {
                @Override public void onStartDiscoveryFailed(String failed, int code) {}
                @Override public void onStopDiscoveryFailed(String failed, int code) {}
                @Override public void onDiscoveryStarted(String started) {}
                @Override public void onDiscoveryStopped(String stopped) {}
                @Override public void onServiceFound(NsdServiceInfo service) {
                    resolve(service);
                }
                @Override public void onServiceLost(NsdServiceInfo service) {
                    JSObject event = new JSObject();
                    event.put("name", service.getServiceName());
                    event.put("type", service.getServiceType());
                    notifyListeners("lost", event);
                }
            };
            discoveries.add(listener);
            nsd().discoverServices(type, NsdManager.PROTOCOL_DNS_SD, listener);
        }
        call.resolve();
    }

    // Before Android 14 NsdManager resolves one service at a time, so found services wait their turn.
    private final java.util.ArrayDeque<NsdServiceInfo> to_resolve = new java.util.ArrayDeque<>();
    private boolean resolving = false;

    private void resolve(NsdServiceInfo service) {
        synchronized (to_resolve) {
            to_resolve.add(service);
            if (resolving) return;
            resolving = true;
        }
        resolve_next();
    }

    @SuppressWarnings("deprecation")
    private void resolve_next() {
        NsdServiceInfo service;
        synchronized (to_resolve) {
            service = to_resolve.poll();
            if (service == null) {
                resolving = false;
                return;
            }
        }
        nsd().resolveService(service, new NsdManager.ResolveListener() {
            @Override public void onResolveFailed(NsdServiceInfo failed, int code) {
                resolve_next();
            }
            @Override public void onServiceResolved(NsdServiceInfo resolved) {
                InetAddress host = resolved.getHost();
                if (host != null) {
                    JSObject event = new JSObject();
                    event.put("name", resolved.getServiceName());
                    event.put("type", resolved.getServiceType());
                    event.put("host", host.getHostAddress());
                    event.put("port", resolved.getPort());
                    JSObject txt = new JSObject();
                    for (Map.Entry<String, byte[]> attribute : resolved.getAttributes().entrySet()) {
                        txt.put(attribute.getKey(), attribute.getValue() == null ? "" : new String(attribute.getValue(), StandardCharsets.UTF_8));
                    }
                    event.put("txt", txt);
                    notifyListeners("found", event);
                }
                resolve_next();
            }
        });
    }

    @PluginMethod
    public void stop_discovering(PluginCall call) {
        stop_discovering();
        call.resolve();
    }

    private void stop_discovering() {
        synchronized (discoveries) {
            for (NsdManager.DiscoveryListener listener : discoveries) {
                try {
                    nsd().stopServiceDiscovery(listener);
                } catch (IllegalArgumentException ignored) {
                    // Stopped already.
                }
            }
            discoveries.clear();
        }
        if (multicast != null && multicast.isHeld()) multicast.release();
        multicast = null;
    }

    @Override
    protected void handleOnDestroy() {
        stop_discovering();
    }
}
