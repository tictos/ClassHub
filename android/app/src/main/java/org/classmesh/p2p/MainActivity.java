package org.classmesh.p2p;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.os.Bundle;
import android.webkit.DownloadListener;
import android.webkit.WebView;

import androidx.annotation.NonNull;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private ConnectivityManager connectivityManager;
    private ConnectivityManager.NetworkCallback wifiNetworkCallback;
    private static volatile Network boundWifiNetwork;

    static Network getBoundWifiNetwork() {
        return boundWifiNetwork;
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(LocalOnlyHotspotPlugin.class);
        registerPlugin(LocalRelayServerPlugin.class);
        registerPlugin(NativeDownloadPlugin.class);
        super.onCreate(savedInstanceState);

        registerOfflineWifiBinding();

        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView != null) {
            webView.setDownloadListener(new DownloadListener() {
                @Override
                public void onDownloadStart(
                        String url,
                        String userAgent,
                        String contentDisposition,
                        String mimetype,
                        long contentLength
                ) {
                    if (url == null || (!url.startsWith("http://") && !url.startsWith("https://"))) {
                        return;
                    }
                    NativeDownloadPlugin.startBackgroundWebViewDownload(
                            MainActivity.this,
                            url,
                            userAgent,
                            contentDisposition,
                            mimetype,
                            contentLength
                    );
                }
            });
        }
    }

    /**
     * Critical offline LAN fix for Android 10+:
     * When the phone connects to an offline temporary Wi-Fi (Windows DIRECT-CM-* or Android LocalOnlyHotspot),
     * Android keeps 4G/5G cellular as the default internet route and fails to reach 192.168.x.x Hub links.
     * Binding this offline LAN app's process to TRANSPORT_WIFI (without requiring NET_CAPABILITY_INTERNET)
     * ensures WebView fetch(), Socket.io, and downloads always route through the classroom Wi-Fi.
     */
    private void registerOfflineWifiBinding() {
        try {
            connectivityManager = (ConnectivityManager) getApplicationContext()
                    .getSystemService(Context.CONNECTIVITY_SERVICE);
            if (connectivityManager == null) return;

            NetworkRequest wifiRequest = new NetworkRequest.Builder()
                    .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                    .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                    .build();

            wifiNetworkCallback = new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(@NonNull Network network) {
                    boundWifiNetwork = network;
                    if (connectivityManager != null) {
                        connectivityManager.bindProcessToNetwork(network);
                    }
                }

                @Override
                public void onLost(@NonNull Network network) {
                    if (network.equals(boundWifiNetwork)) {
                        boundWifiNetwork = null;
                        if (connectivityManager != null) {
                            connectivityManager.bindProcessToNetwork(null);
                        }
                    }
                }
            };

            connectivityManager.registerNetworkCallback(wifiRequest, wifiNetworkCallback);
        } catch (Exception ignored) {
            // Best-effort binding; ignore on restricted OEM builds
        }
    }

    @Override
    public void onDestroy() {
        try {
            if (connectivityManager != null) {
                if (wifiNetworkCallback != null) {
                    connectivityManager.unregisterNetworkCallback(wifiNetworkCallback);
                }
                connectivityManager.bindProcessToNetwork(null);
            }
        } catch (Exception ignored) {
            // ignore
        } finally {
            wifiNetworkCallback = null;
            boundWifiNetwork = null;
        }
        super.onDestroy();
    }
}
