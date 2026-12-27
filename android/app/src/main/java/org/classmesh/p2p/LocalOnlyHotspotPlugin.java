package org.classmesh.p2p;

import android.Manifest;
import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.wifi.SoftApConfiguration;
import android.net.wifi.WifiConfiguration;
import android.net.wifi.WifiManager;
import android.net.wifi.WifiNetworkSpecifier;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;

import androidx.annotation.NonNull;

import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.util.Collections;
import java.util.Enumeration;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * Native Android LocalOnlyHotspot plugin (Xender / Nearby Share style).
 * Uses Android's official WifiManager.startLocalOnlyHotspot() (API 26+) to create a
 * 100% offline, temporary, single-use Wi-Fi network with a system-generated random SSID
 * and one-time passphrase:
 * - Never exposes the user's personal Mobile Hotspot SSID or password.
 * - Never shares cellular data (strictly local LAN bridge).
 * - Permanently destroyed the instant stop() is called or the app exits (no later auto-reconnect).
 */
@CapacitorPlugin(
    name = "LocalOnlyHotspot",
    permissions = {
        @Permission(
            alias = "nearbyWifi",
            strings = { Manifest.permission.NEARBY_WIFI_DEVICES }
        ),
        @Permission(
            alias = "fineLocation",
            strings = { Manifest.permission.ACCESS_FINE_LOCATION }
        )
    }
)
public class LocalOnlyHotspotPlugin extends Plugin {

    private static volatile boolean hotspotRunning = false;
    private static final Set<String> preHotspotInterfaceIps = Collections.synchronizedSet(new HashSet<>());

    private WifiManager.LocalOnlyHotspotReservation activeReservation;
    private String currentSsid;
    private String currentPassword;
    private ConnectivityManager.NetworkCallback activeClientWifiCallback;
    private String connectedClientSsid;

    static boolean isHotspotRunning() {
        return hotspotRunning;
    }

    static boolean isNewlyCreatedHotspotInterfaceIp(String ifaceName, String ip) {
        if (!hotspotRunning || ifaceName == null || ip == null) return false;
        String key = ifaceName.toLowerCase(java.util.Locale.ROOT) + "|" + ip;
        synchronized (preHotspotInterfaceIps) {
            return !preHotspotInterfaceIps.contains(key);
        }
    }

    private static void capturePreHotspotSnapshot() {
        Set<String> snap = new HashSet<>();
        try {
            Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
            while (ifaces != null && ifaces.hasMoreElements()) {
                NetworkInterface iface = ifaces.nextElement();
                if (!iface.isUp() || iface.isLoopback()) continue;
                String name = iface.getName().toLowerCase(java.util.Locale.ROOT);
                for (InetAddress addr : Collections.list(iface.getInetAddresses())) {
                    if (addr instanceof Inet4Address && !addr.isLoopbackAddress()) {
                        String ip = addr.getHostAddress();
                        if (ip != null) {
                            snap.add(name + "|" + ip);
                        }
                    }
                }
            }
        } catch (Exception ignored) {
            // Best-effort snapshot
        }
        synchronized (preHotspotInterfaceIps) {
            preHotspotInterfaceIps.clear();
            preHotspotInterfaceIps.addAll(snap);
        }
    }

    private String requiredPermissionAlias() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            ? "nearbyWifi"
            : "fineLocation";
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        JSObject result = new JSObject();
        boolean active = activeReservation != null && currentSsid != null;
        result.put("active", active);
        result.put("ssid", active ? currentSsid : null);
        result.put("password", active ? currentPassword : null);
        result.put("ephemeral", true);
        call.resolve(result);
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            call.reject("Le mode Wi-Fi éphémère nécessite Android 8.0 ou supérieur.");
            return;
        }

        if (activeReservation != null && currentSsid != null) {
            call.resolve(buildActivePayload());
            return;
        }

        String alias = requiredPermissionAlias();
        if (getPermissionState(alias) != PermissionState.GRANTED) {
            requestPermissionForAlias(alias, call, "onHotspotPermissionResult");
            return;
        }

        startLocalHotspotInternal(call);
    }

    @PermissionCallback
    private void onHotspotPermissionResult(PluginCall call) {
        String alias = requiredPermissionAlias();
        if (getPermissionState(alias) == PermissionState.GRANTED) {
            startLocalHotspotInternal(call);
        } else {
            call.reject(
                "Autorisation Wi-Fi à proximité refusée. Accordez-la pour créer un réseau local éphémère sans partager votre mot de passe personnel."
            );
        }
    }

    @SuppressWarnings("MissingPermission")
    private void startLocalHotspotInternal(PluginCall call) {
        Context ctx = getContext().getApplicationContext();
        WifiManager wifiManager = (WifiManager) ctx.getSystemService(Context.WIFI_SERVICE);
        if (wifiManager == null) {
            call.reject("Gestionnaire Wi-Fi indisponible sur cet appareil.");
            return;
        }

        capturePreHotspotSnapshot();

        try {
            wifiManager.startLocalOnlyHotspot(
                new WifiManager.LocalOnlyHotspotCallback() {
                    @Override
                    public void onStarted(WifiManager.LocalOnlyHotspotReservation reservation) {
                        super.onStarted(reservation);
                        activeReservation = reservation;
                        hotspotRunning = true;
                        extractCredentials(reservation);
                        call.resolve(buildActivePayload());
                    }

                    @Override
                    public void onStopped() {
                        super.onStopped();
                        releaseReservation();
                    }

                    @Override
                    public void onFailed(int reason) {
                        super.onFailed(reason);
                        releaseReservation();
                        String detail;
                        switch (reason) {
                            case ERROR_NO_CHANNEL:
                                detail = "Aucun canal Wi-Fi libre détecté (désactivez le point d'accès personnel s'il est déjà actif).";
                                break;
                            case ERROR_TETHERING_DISALLOWED:
                                detail = "Le point d'accès local est restreint par les réglages système.";
                                break;
                            case ERROR_INCOMPATIBLE_MODE:
                                detail = "Désactivez d'abord le Partage de connexion personnel Android avant d'activer le Wi-Fi éphémère.";
                                break;
                            default:
                                detail = "Impossible de démarrer le Wi-Fi éphémère local (code " + reason + ").";
                                break;
                        }
                        call.reject(detail);
                    }
                },
                new Handler(Looper.getMainLooper())
            );
        } catch (SecurityException sec) {
            call.reject("Permission Wi-Fi locale requise (activez la localisation / appareils Wi-Fi à proximité).");
        } catch (Exception ex) {
            call.reject("Erreur lors de la création du Wi-Fi éphémère : " + ex.getMessage());
        }
    }

    @SuppressWarnings("deprecation")
    private void extractCredentials(WifiManager.LocalOnlyHotspotReservation reservation) {
        currentSsid = null;
        currentPassword = null;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            SoftApConfiguration softAp = reservation.getSoftApConfiguration();
            if (softAp != null) {
                currentSsid = softAp.getSsid();
                currentPassword = softAp.getPassphrase();
            }
        }
        if (currentSsid == null) {
            WifiConfiguration cfg = reservation.getWifiConfiguration();
            if (cfg != null) {
                currentSsid = cfg.SSID;
                currentPassword = cfg.preSharedKey;
            }
        }
    }

    private JSObject buildActivePayload() {
        JSObject result = new JSObject();
        result.put("active", true);
        result.put("ssid", currentSsid);
        result.put("password", currentPassword);
        result.put("ephemeral", true);
        result.put(
            "message",
            "Wi-Fi éphémère actif (zéro mot de passe personnel, zéro données mobiles). Détruit dès l'arrêt."
        );
        return result;
    }

    @PluginMethod
    public void connectToWifi(PluginCall call) {
        String ssid = call.getString("ssid", "").trim();
        String password = call.getString("password", "");
        if (ssid.isEmpty()) {
            call.reject("Nom du réseau Wi-Fi (SSID) manquant.");
            return;
        }

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            call.reject(
                "Connexion Wi-Fi automatique requiert Android 10 ou supérieur. Rejoignez le Wi-Fi « "
                    + ssid
                    + " » dans les réglages."
            );
            return;
        }

        Context ctx = getContext().getApplicationContext();
        ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm == null) {
            call.reject("Gestionnaire réseau Android indisponible.");
            return;
        }

        releaseClientWifiRequest(cm);

        try {
            WifiNetworkSpecifier.Builder specBuilder = new WifiNetworkSpecifier.Builder()
                .setSsid(ssid);
            if (password != null && !password.isEmpty()) {
                specBuilder.setWpa2Passphrase(password);
            }

            NetworkRequest request = new NetworkRequest.Builder()
                .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                .setNetworkSpecifier(specBuilder.build())
                .build();

            final AtomicBoolean settled = new AtomicBoolean(false);
            final Handler mainHandler = new Handler(Looper.getMainLooper());
            final Runnable timeoutTask = () -> {
                if (settled.compareAndSet(false, true)) {
                    releaseClientWifiRequest(cm);
                    call.reject(
                        "Délai dépassé ou autorisation Wi-Fi annulée pour « " + ssid + " »."
                    );
                }
            };
            mainHandler.postDelayed(timeoutTask, 30000);

            ConnectivityManager.NetworkCallback callback = new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(@NonNull Network network) {
                    super.onAvailable(network);
                    cm.bindProcessToNetwork(network);
                    connectedClientSsid = ssid;
                    if (settled.compareAndSet(false, true)) {
                        mainHandler.removeCallbacks(timeoutTask);
                        JSObject result = new JSObject();
                        result.put("connected", true);
                        result.put("ssid", ssid);
                        call.resolve(result);
                    }
                }

                @Override
                public void onUnavailable() {
                    super.onUnavailable();
                    releaseClientWifiRequest(cm);
                    if (settled.compareAndSet(false, true)) {
                        mainHandler.removeCallbacks(timeoutTask);
                        call.reject(
                            "Connexion au Wi-Fi « "
                                + ssid
                                + " » refusée ou réseau introuvable à proximité."
                        );
                    }
                }

                @Override
                public void onLost(@NonNull Network network) {
                    super.onLost(network);
                    cm.bindProcessToNetwork(null);
                    connectedClientSsid = null;
                }
            };

            activeClientWifiCallback = callback;
            cm.requestNetwork(request, callback);
        } catch (SecurityException sec) {
            call.reject("Permission système requise pour demander la connexion au Wi-Fi.");
        } catch (Exception ex) {
            call.reject("Impossible de demander la connexion au Wi-Fi : " + ex.getMessage());
        }
    }

    @PluginMethod
    public void disconnectWifi(PluginCall call) {
        Context ctx = getContext().getApplicationContext();
        ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
        releaseClientWifiRequest(cm);
        JSObject result = new JSObject();
        result.put("disconnected", true);
        call.resolve(result);
    }

    private synchronized void releaseClientWifiRequest(ConnectivityManager cm) {
        if (cm != null && activeClientWifiCallback != null) {
            try {
                cm.unregisterNetworkCallback(activeClientWifiCallback);
            } catch (Exception ignored) {
                // Already unregistered
            }
            try {
                cm.bindProcessToNetwork(null);
            } catch (Exception ignored) {
                // ignore
            }
        }
        activeClientWifiCallback = null;
        connectedClientSsid = null;
    }

    @PluginMethod
    public void stop(PluginCall call) {
        releaseReservation();
        JSObject result = new JSObject();
        result.put("active", false);
        result.put("ephemeral", true);
        call.resolve(result);
    }

    private synchronized void releaseReservation() {
        hotspotRunning = false;
        synchronized (preHotspotInterfaceIps) {
            preHotspotInterfaceIps.clear();
        }
        if (activeReservation != null) {
            try {
                activeReservation.close();
            } catch (Exception ignored) {
                // Reservation already closed by OS
            }
            activeReservation = null;
        }
        currentSsid = null;
        currentPassword = null;
    }

    @Override
    protected void handleOnDestroy() {
        releaseReservation();
        Context ctx = getContext();
        if (ctx != null) {
            ConnectivityManager cm = (ConnectivityManager) ctx.getApplicationContext()
                .getSystemService(Context.CONNECTIVITY_SERVICE);
            releaseClientWifiRequest(cm);
        }
        super.handleOnDestroy();
    }
}
