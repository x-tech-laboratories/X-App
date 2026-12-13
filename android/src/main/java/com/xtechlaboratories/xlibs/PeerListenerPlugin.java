package com.xtechlaboratories.xlibs;

import android.content.Context;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.net.wifi.WifiManager;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.cert.Certificate;
import java.security.cert.CertificateFactory;
import java.security.spec.PKCS8EncodedKeySpec;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SSLContext;

import org.json.JSONArray;

// A phone's side of the mesh: other devices reach the app's sync on a port of the phone's own, and the phone finds
// them, and is found, on the local network through Android's NsdManager (mDNS). Each HTTP request is handed to the
// page as a "request" event and answered when the page calls reply(). It listens over https only, with the certificate
// the page made once and keeps, as every device does; the page's sync peer also seals each call between the two
// devices. Found services come as "found" and "lost" events.
@CapacitorPlugin(name = "XLibsPeerListener")
public class PeerListenerPlugin extends Plugin {

    private static final int MOST_BODY_BYTES = 256 * 1024 * 1024;
    private static final int MOST_HEAD_BYTES = 64 * 1024;
    // A waiting call is held for up to 30 seconds, so the page gets a little longer to answer.
    private static final long ANSWER_SECONDS = 75;

    private final ExecutorService work = Executors.newCachedThreadPool();
    private final AtomicInteger next_id = new AtomicInteger(1);
    private final Map<Integer, Pending> pending = new ConcurrentHashMap<>();
    private final List<NsdManager.DiscoveryListener> discoveries = Collections.synchronizedList(new ArrayList<>());
    private ServerSocket server;
    private NsdManager.RegistrationListener registration;
    private WifiManager.MulticastLock multicast;

    private static final class Pending {
        final CountDownLatch done = new CountDownLatch(1);
        int status = 500;
        byte[] body = new byte[0];
        String type = "text/plain; charset=utf-8";
    }

    // ========================================================================
    // Listening
    // ========================================================================

    @PluginMethod
    public void start(PluginCall call) {
        int port = call.getInt("port", 0);
        String cert = call.getString("cert", "");
        String key = call.getString("key", "");
        if (cert.isEmpty() || key.isEmpty()) {
            call.reject("listening needs the https certificate and its key");
            return;
        }
        try {
            stop_listening();
            server = tls_context(cert, key).getServerSocketFactory().createServerSocket();
            server.setReuseAddress(true);
            server.bind(new InetSocketAddress(port));
        } catch (IOException | GeneralSecurityException | IllegalArgumentException error) {
            call.reject("the port could not be opened: " + error.getMessage());
            return;
        }
        final ServerSocket listening = server;
        work.execute(() -> {
            while (!listening.isClosed()) {
                try {
                    Socket socket = listening.accept();
                    work.execute(() -> serve(socket));
                } catch (IOException closed) {
                    return;
                }
            }
        });
        JSObject answer = new JSObject();
        answer.put("port", listening.getLocalPort());
        answer.put("addresses", addresses(listening.getLocalPort()));
        call.resolve(answer);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        stop_listening();
        call.resolve();
    }

    @PluginMethod
    public void addresses(PluginCall call) {
        JSObject answer = new JSObject();
        answer.put("addresses", server == null || server.isClosed() ? new JSONArray() : addresses(server.getLocalPort()));
        call.resolve(answer);
    }

    // The phone's own IPv4 addresses, listening or not, for the certificate to cover.
    @PluginMethod
    public void network_addresses(PluginCall call) {
        JSONArray found = new JSONArray();
        for (String address : ipv4_addresses()) found.put(address);
        JSObject answer = new JSObject();
        answer.put("addresses", found);
        call.resolve(answer);
    }

    // TLS with the page's self-signed certificate and its PKCS #8 EC key, both PEM, held in memory only.
    private static SSLContext tls_context(String cert_pem, String key_pem) throws IOException, GeneralSecurityException {
        Certificate certificate = CertificateFactory.getInstance("X.509").generateCertificate(new ByteArrayInputStream(cert_pem.getBytes(StandardCharsets.US_ASCII)));
        String body = key_pem.replaceAll("-----[A-Z ]+-----", "").replaceAll("\\s", "");
        PrivateKey private_key = KeyFactory.getInstance("EC").generatePrivate(new PKCS8EncodedKeySpec(Base64.decode(body, Base64.DEFAULT)));
        char[] password = new char[0];
        KeyStore store = KeyStore.getInstance("PKCS12");
        store.load(null, null);
        store.setKeyEntry("peer", private_key, password, new Certificate[] { certificate });
        KeyManagerFactory keys = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
        keys.init(store, password);
        SSLContext context = SSLContext.getInstance("TLS");
        context.init(keys.getKeyManagers(), null, null);
        return context;
    }

    // The page's answer to one request, by the id its "request" event carried.
    @PluginMethod
    public void reply(PluginCall call) {
        Pending waiting = pending.get(call.getInt("id", -1));
        if (waiting == null) {
            call.reject("no request with that id waits");
            return;
        }
        waiting.status = call.getInt("status", 200);
        String body = call.getString("body", "");
        waiting.body = Boolean.TRUE.equals(call.getBoolean("base64", false)) ? Base64.decode(body, Base64.NO_WRAP) : body.getBytes(StandardCharsets.UTF_8);
        waiting.type = call.getString("content_type", "text/plain; charset=utf-8");
        waiting.done.countDown();
        call.resolve();
    }

    private void stop_listening() {
        if (server != null) {
            try {
                server.close();
            } catch (IOException ignored) {
                // Closed already.
            }
            server = null;
        }
        for (Pending waiting : pending.values()) waiting.done.countDown();
    }

    // One request: a request line, headers and a body of Content-Length bytes; one answer, then the socket closes.
    private void serve(Socket socket) {
        try (Socket open = socket) {
            open.setSoTimeout(30_000);
            InputStream input = open.getInputStream();
            String head = read_head(input);
            if (head == null) return;
            String[] lines = head.split("\r\n");
            String[] request_line = lines[0].split(" ");
            if (request_line.length < 2) return;
            Map<String, String> headers = new HashMap<>();
            for (int at = 1; at < lines.length; at++) {
                int colon = lines[at].indexOf(':');
                if (colon > 0) headers.put(lines[at].substring(0, colon).trim().toLowerCase(Locale.ROOT), lines[at].substring(colon + 1).trim());
            }
            int length = 0;
            try {
                length = Integer.parseInt(headers.getOrDefault("content-length", "0"));
            } catch (NumberFormatException ignored) {
                // No body.
            }
            if (length < 0 || length > MOST_BODY_BYTES) {
                write(open.getOutputStream(), 413, "text/plain; charset=utf-8", "too large".getBytes(StandardCharsets.UTF_8));
                return;
            }
            // A phone's page calling with the sync headers asks first; the answer lets any page send them.
            if (request_line[0].equals("OPTIONS")) {
                write_preflight(open.getOutputStream());
                return;
            }
            byte[] body = new byte[length];
            int read = 0;
            while (read < length) {
                int got = input.read(body, read, length - read);
                if (got < 0) return;
                read += got;
            }

            int id = next_id.getAndIncrement();
            Pending waiting = new Pending();
            pending.put(id, waiting);
            JSObject event = new JSObject();
            event.put("id", id);
            event.put("method", request_line[0]);
            event.put("path", request_line[1]);
            JSObject sent_headers = new JSObject();
            for (Map.Entry<String, String> header : headers.entrySet()) sent_headers.put(header.getKey(), header.getValue());
            event.put("headers", sent_headers);
            event.put("body", Base64.encodeToString(body, Base64.NO_WRAP));
            notifyListeners("request", event);
            boolean answered = waiting.done.await(ANSWER_SECONDS, TimeUnit.SECONDS);
            pending.remove(id);
            if (!answered) waiting.status = 503;
            open.setSoTimeout(0);
            write(open.getOutputStream(), waiting.status, waiting.type, waiting.body);
        } catch (IOException | InterruptedException ignored) {
            // The other device went away.
        }
    }

    private static String read_head(InputStream input) throws IOException {
        ByteArrayOutputStream head = new ByteArrayOutputStream();
        int matched = 0;
        int next;
        while ((next = input.read()) >= 0) {
            head.write(next);
            if (head.size() > MOST_HEAD_BYTES) return null;
            matched = (next == '\r' && (matched == 0 || matched == 2)) || (next == '\n' && (matched == 1 || matched == 3)) ? matched + 1 : 0;
            if (matched == 4) return head.toString("ISO-8859-1").trim();
        }
        return null;
    }

    private static void write(OutputStream output, int status, String type, byte[] body) throws IOException {
        String head = "HTTP/1.1 " + status + " " + (status < 400 ? "OK" : "Error") + "\r\n"
            + "Content-Type: " + type + "\r\n"
            + "Content-Length: " + body.length + "\r\n"
            + "Access-Control-Allow-Origin: *\r\n"
            + "Connection: close\r\n\r\n";
        output.write(head.getBytes(StandardCharsets.ISO_8859_1));
        output.write(body);
        output.flush();
    }

    private static void write_preflight(OutputStream output) throws IOException {
        String head = "HTTP/1.1 204 No Content\r\n"
            + "Access-Control-Allow-Origin: *\r\n"
            + "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
            + "Access-Control-Allow-Headers: content-type, x-sync-device, x-sync-key\r\n"
            + "Access-Control-Max-Age: 600\r\n"
            + "Content-Length: 0\r\n"
            + "Connection: close\r\n\r\n";
        output.write(head.getBytes(StandardCharsets.ISO_8859_1));
        output.flush();
    }

    // Each IPv4 address of a network that is up, other than loopback and link-local.
    private static List<String> ipv4_addresses() {
        List<String> found = new ArrayList<>();
        try {
            for (NetworkInterface network : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!network.isUp() || network.isLoopback()) continue;
                for (InetAddress address : Collections.list(network.getInetAddresses())) {
                    if (address instanceof Inet4Address && !address.isLinkLocalAddress()) found.add(address.getHostAddress());
                }
            }
        } catch (IOException ignored) {
            // None then.
        }
        return found;
    }

    // Where other devices reach the phone, over https.
    private static JSONArray addresses(int port) {
        JSONArray found = new JSONArray();
        for (String address : ipv4_addresses()) found.put("https://" + address + ":" + port + "/");
        return found;
    }

    // ========================================================================
    // Finding and being found
    // ========================================================================

    private NsdManager nsd() {
        return (NsdManager) getContext().getSystemService(Context.NSD_SERVICE);
    }

    // Announces this phone as `type`, such as "_x-sync._tcp", with its app and device id, as a desktop's bonjour does.
    @PluginMethod
    public void announce(PluginCall call) {
        NsdServiceInfo info = new NsdServiceInfo();
        info.setServiceName(call.getString("name", "x-app"));
        info.setServiceType(call.getString("type", "_x-sync._tcp"));
        info.setPort(call.getInt("port", 0));
        JSObject txt = call.getObject("txt", new JSObject());
        for (java.util.Iterator<String> keys = txt.keys(); keys.hasNext(); ) {
            String key = keys.next();
            info.setAttribute(key, txt.optString(key, ""));
        }
        unannounce();
        registration = new NsdManager.RegistrationListener() {
            @Override public void onServiceRegistered(NsdServiceInfo registered) {}
            @Override public void onRegistrationFailed(NsdServiceInfo failed, int code) {}
            @Override public void onServiceUnregistered(NsdServiceInfo gone) {}
            @Override public void onUnregistrationFailed(NsdServiceInfo failed, int code) {}
        };
        nsd().registerService(info, NsdManager.PROTOCOL_DNS_SD, registration);
        call.resolve();
    }

    @PluginMethod
    public void unannounce(PluginCall call) {
        unannounce();
        call.resolve();
    }

    private void unannounce() {
        if (registration == null) return;
        try {
            nsd().unregisterService(registration);
        } catch (IllegalArgumentException ignored) {
            // Not registered any more.
        }
        registration = null;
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
        stop_listening();
        unannounce();
        stop_discovering();
        work.shutdownNow();
    }
}
