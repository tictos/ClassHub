package org.classmesh.p2p;

import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.res.AssetFileDescriptor;
import android.database.Cursor;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.BufferedInputStream;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.BindException;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicLong;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Zero-dependency embedded local HTTP/1.1 Relay Server for Android sharing & Cascade Wave 2+.
 * Uses fixed Xender-standard port 33455 while always resolving this device's real, unique
 * connection-specific IPv4 address (never a static hardcoded placeholder IP across phones).
 * Supports zero-copy content:// URI streaming + RFC 7233 HTTP Range up to multi-TB (1 To+) files.
 */
@CapacitorPlugin(name = "LocalRelayServer")
public class LocalRelayServerPlugin extends Plugin {

    private static final int DEFAULT_PORT = 33455;
    private static final long SYNC_HASH_THRESHOLD_BYTES = 256L * 1024L * 1024L;
    private static final int STREAM_BUFFER_BYTES = 256 * 1024;
    private static final Pattern RANGE_PATTERN = Pattern.compile("^bytes=(\\d*)-(\\d*)$");

    private static final class RelayEntry {
        final String id;
        final String name;
        final String mimeType;
        volatile String sha256;
        final long size;
        final File diskFile;
        final Uri contentUri;

        RelayEntry(
            String id,
            String name,
            String mimeType,
            String sha256,
            long size,
            File diskFile,
            Uri contentUri
        ) {
            this.id = id;
            this.name = name;
            this.mimeType = mimeType;
            this.sha256 = sha256 != null ? sha256 : "";
            this.size = size;
            this.diskFile = diskFile;
            this.contentUri = contentUri;
        }
    }

    private final Map<String, RelayEntry> files = new ConcurrentHashMap<>();
    private final Map<String, Integer> downloadsByFile = new ConcurrentHashMap<>();
    private final Set<String> connectedClientIps = ConcurrentHashMap.newKeySet();
    private final AtomicLong totalDownloads = new AtomicLong(0L);
    private final AtomicLong totalBytesServed = new AtomicLong(0L);
    private final ExecutorService backgroundHasher = Executors.newSingleThreadExecutor();
    private volatile ServerSocket serverSocket;
    private volatile boolean running = false;
    private volatile int activePort = DEFAULT_PORT;
    private volatile String hubName = "Hub Mobile ClassMesh";
    private volatile String accessPin = "";
    private ExecutorService serverExecutor;

    private File getRelayCacheDir() {
        File dir = new File(getContext().getCacheDir(), "classmesh-relay");
        if (!dir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
        }
        return dir;
    }

    private static String sanitizeName(String raw) {
        if (raw == null) return "fichier-classmesh.bin";
        String base = raw.replaceAll("[\\r\\n\"\\\\/:*?<>|]", "_").trim();
        return base.isEmpty() ? "fichier-classmesh.bin" : base.substring(0, Math.min(base.length(), 140));
    }

    private static String escapeHtml(String s) {
        if (s == null) return "";
        return s.replace("&", "&amp;")
            .replace("<", "&lt;")
            .replace(">", "&gt;")
            .replace("\"", "&quot;");
    }

    private static String formatBytes(long bytes) {
        if (bytes >= 1024L * 1024L * 1024L * 1024L) {
            return String.format(
                java.util.Locale.FRANCE,
                "%.2f To",
                bytes / (1024.0 * 1024.0 * 1024.0 * 1024.0)
            );
        }
        if (bytes >= 1024L * 1024L * 1024L) {
            return String.format(java.util.Locale.FRANCE, "%.2f Go", bytes / (1024.0 * 1024.0 * 1024.0));
        }
        if (bytes >= 1024L * 1024L) {
            return String.format(java.util.Locale.FRANCE, "%.1f Mo", bytes / (1024.0 * 1024.0));
        }
        return Math.max(1, bytes / 1024L) + " Ko";
    }

    private static boolean isExcludedInterface(String lowerName) {
        if (lowerName == null) return false;
        return lowerName.startsWith("rmnet")
            || lowerName.startsWith("v4-rmnet")
            || lowerName.startsWith("ccmni")
            || lowerName.startsWith("pdp")
            || lowerName.startsWith("clat")
            || lowerName.startsWith("tun")
            || lowerName.startsWith("tap")
            || lowerName.startsWith("wg")
            || lowerName.startsWith("tailscale")
            || lowerName.startsWith("ipsec")
            || lowerName.startsWith("ppp")
            || lowerName.startsWith("dummy")
            || lowerName.startsWith("lo");
    }

    private static boolean isPrivateIpv4(String ip) {
        return ip.startsWith("192.168.")
            || ip.startsWith("10.")
            || ip.matches("^172\\.(1[6-9]|2\\d|3[0-1])\\..*");
    }

    private static boolean isSoftApInterfaceName(String lowerName) {
        if (lowerName == null) return false;
        return lowerName.contains("swlan")
            || lowerName.contains("softap")
            || lowerName.contains("bridged_ap")
            || lowerName.contains("ap_br")
            || lowerName.contains("wifi_ap")
            || lowerName.startsWith("sap")
            || lowerName.startsWith("ap")
            || lowerName.contains("_ap")
            || lowerName.contains("-ap")
            || lowerName.startsWith("p2p")
            || lowerName.equals("wlan1")
            || lowerName.equals("wlan2")
            || lowerName.equals("wlan3")
            || lowerName.contains("tether");
    }

    private static int scoreLocalIp(String lowerName, String ip) {
        if (ip == null || !isPrivateIpv4(ip) || isExcludedInterface(lowerName)) return -1;

        boolean hotspotRunning = LocalOnlyHotspotPlugin.isHotspotRunning();
        boolean newlyCreatedForHotspot = LocalOnlyHotspotPlugin.isNewlyCreatedHotspotInterfaceIp(lowerName, ip);
        boolean isSoftApName = isSoftApInterfaceName(lowerName);
        boolean isGatewayOne = ip.endsWith(".1");

        // Top priority: the exact dynamic interface/IP that appeared after starting LocalOnlyHotspot
        if (newlyCreatedForHotspot && isSoftApName) return 240;
        if (newlyCreatedForHotspot) return 210;

        if (hotspotRunning && isSoftApName && isGatewayOne) return 150;
        if (isSoftApName && isGatewayOne) return 130;
        if (isSoftApName) return 110;
        if ((ip.startsWith("192.168.") || ip.startsWith("10.")) && isGatewayOne) return 80;
        if (lowerName.startsWith("wlan") || lowerName.contains("wifi")) return 50;
        if (lowerName.startsWith("eth")) return 40;
        return 25;
    }

    private static final class ScoredIp {
        final String ip;
        final int score;

        ScoredIp(String ip, int score) {
            this.ip = ip;
            this.score = score;
        }
    }

    private static List<String> detectCandidateLocalIps(Context ctx) {
        Map<String, Integer> bestScoreByIp = new LinkedHashMap<>();

        // 1. Standard Java NetworkInterface enumeration (includes SoftAP / bridge / wlan / p2p)
        try {
            Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
            while (ifaces != null && ifaces.hasMoreElements()) {
                NetworkInterface iface = ifaces.nextElement();
                if (!iface.isUp() || iface.isLoopback()) continue;
                String name = iface.getName().toLowerCase(java.util.Locale.ROOT);
                for (InetAddress addr : Collections.list(iface.getInetAddresses())) {
                    if (!(addr instanceof Inet4Address) || addr.isLoopbackAddress()) continue;
                    String ip = addr.getHostAddress();
                    if (ip == null) continue;
                    int score = scoreLocalIp(name, ip);
                    if (score > 0) {
                        Integer prev = bestScoreByIp.get(ip);
                        if (prev == null || score > prev) {
                            bestScoreByIp.put(ip, score);
                        }
                    }
                }
            }
        } catch (Exception ignored) {
            // Continue with ConnectivityManager discovery
        }

        // 2. Android ConnectivityManager LinkProperties discovery (excludes Cellular & VPN explicitly)
        if (ctx != null) {
            try {
                ConnectivityManager cm = (ConnectivityManager) ctx.getApplicationContext()
                    .getSystemService(Context.CONNECTIVITY_SERVICE);
                if (cm != null) {
                    for (Network network : cm.getAllNetworks()) {
                        NetworkCapabilities caps = cm.getNetworkCapabilities(network);
                        if (caps == null) continue;
                        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)
                            || caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
                            continue;
                        }
                        if (!caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                            && !caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
                            && !caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI_AWARE)) {
                            continue;
                        }
                        LinkProperties lp = cm.getLinkProperties(network);
                        if (lp == null) continue;
                        String ifaceName = lp.getInterfaceName() != null
                            ? lp.getInterfaceName().toLowerCase(java.util.Locale.ROOT)
                            : "wlan";
                        for (LinkAddress la : lp.getLinkAddresses()) {
                            InetAddress addr = la.getAddress();
                            if (!(addr instanceof Inet4Address) || addr.isLoopbackAddress()) continue;
                            String ip = addr.getHostAddress();
                            if (ip == null) continue;
                            int score = scoreLocalIp(ifaceName, ip);
                            if (score > 0) {
                                Integer prev = bestScoreByIp.get(ip);
                                if (prev == null || score > prev) {
                                    bestScoreByIp.put(ip, score);
                                }
                            }
                        }
                    }
                }
            } catch (Exception ignored) {
                // Ignore restricted OEM ConnectivityManager calls
            }
        }

        List<ScoredIp> candidates = new ArrayList<>(bestScoreByIp.size());
        for (Map.Entry<String, Integer> entry : bestScoreByIp.entrySet()) {
            candidates.add(new ScoredIp(entry.getKey(), entry.getValue()));
        }
        Collections.sort(candidates, (a, b) -> Integer.compare(b.score, a.score));

        List<String> ordered = new ArrayList<>(candidates.size());
        for (ScoredIp item : candidates) {
            ordered.add(item.ip);
        }
        return ordered;
    }

    private static boolean hasPreferredHotspotOrLanIp(Context ctx) {
        List<String> ips = detectCandidateLocalIps(ctx);
        if (ips.isEmpty()) return false;
        if (!LocalOnlyHotspotPlugin.isHotspotRunning()) return true;

        try {
            Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
            while (ifaces != null && ifaces.hasMoreElements()) {
                NetworkInterface iface = ifaces.nextElement();
                if (!iface.isUp() || iface.isLoopback()) continue;
                String name = iface.getName().toLowerCase(java.util.Locale.ROOT);
                for (InetAddress addr : Collections.list(iface.getInetAddresses())) {
                    if (!(addr instanceof Inet4Address) || addr.isLoopbackAddress()) continue;
                    String ip = addr.getHostAddress();
                    if (ip != null && scoreLocalIp(name, ip) >= 110) {
                        return true;
                    }
                }
            }
        } catch (Exception ignored) {
            // ignore
        }
        return false;
    }

    /**
     * Streams a file directly from the Wave 1 Hub into Android's temporary relay cache
     * while computing SHA-256 on the fly (zero WebView RAM overhead, works for heavy files).
     */
    @PluginMethod
    public void stageFromUrl(PluginCall call) {
        String sourceUrl = call.getString("url", "");
        String token = call.getString("token", "");
        String name = sanitizeName(call.getString("name", "fichier.bin"));
        String mimeType = call.getString("mimeType", "application/octet-stream");
        String expectedSha = call.getString("sha256", "");

        if (sourceUrl == null || (!sourceUrl.startsWith("http://") && !sourceUrl.startsWith("https://"))) {
            call.reject("URL source invalide pour la mise en cache relais.");
            return;
        }

        Executors.newSingleThreadExecutor().execute(() -> {
            HttpURLConnection conn = null;
            String id = UUID.randomUUID().toString();
            File outFile = new File(getRelayCacheDir(), id + ".bin");
            try {
                URL url = new URL(sourceUrl);
                Network wifiNet = MainActivity.getBoundWifiNetwork();
                conn = wifiNet != null
                    ? (HttpURLConnection) wifiNet.openConnection(url)
                    : (HttpURLConnection) url.openConnection();
                conn.setConnectTimeout(12_000);
                conn.setReadTimeout(45_000);
                conn.setRequestProperty("Accept-Encoding", "identity");
                conn.setRequestProperty("Connection", "close");
                if (token != null && !token.isEmpty()) {
                    conn.setRequestProperty("Authorization", "Bearer " + token);
                }
                int status = conn.getResponseCode();
                if (status < 200 || status >= 300) {
                    call.reject("Impossible de récupérer le fichier source (HTTP " + status + ").");
                    return;
                }

                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                long total = 0;
                byte[] buf = new byte[STREAM_BUFFER_BYTES];
                try (InputStream in = new BufferedInputStream(conn.getInputStream());
                     FileOutputStream fos = new FileOutputStream(outFile)) {
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        fos.write(buf, 0, n);
                        digest.update(buf, 0, n);
                        total += n;
                    }
                }

                StringBuilder hex = new StringBuilder();
                for (byte b : digest.digest()) {
                    hex.append(String.format("%02x", b));
                }
                String actualSha = hex.toString();

                if (expectedSha != null && expectedSha.length() == 64 &&
                    !expectedSha.equalsIgnoreCase(actualSha)) {
                    //noinspection ResultOfMethodCallIgnored
                    outFile.delete();
                    call.reject("Échec SHA-256 : le fichier reçu du Hub ne correspond pas à son empreinte.");
                    return;
                }

                RelayEntry entry = new RelayEntry(id, name, mimeType, actualSha, total, outFile, null);
                files.put(id, entry);

                JSObject res = new JSObject();
                res.put("id", id);
                res.put("name", name);
                res.put("size", total);
                res.put("sha256", actualSha);
                res.put("stagedCount", files.size());
                call.resolve(res);
            } catch (Exception ex) {
                //noinspection ResultOfMethodCallIgnored
                outFile.delete();
                call.reject("Erreur de mise en cache relais : " + ex.getMessage());
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    private String resolveUriDisplayName(ContentResolver cr, Uri uri) {
        String result = null;
        if ("content".equals(uri.getScheme())) {
            try (Cursor cursor = cr.query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
                if (cursor != null && cursor.moveToFirst()) {
                    int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                    if (idx >= 0) {
                        result = cursor.getString(idx);
                    }
                }
            } catch (Exception ignored) {
                // Fallback to URI segment
            }
        }
        if (result == null || result.trim().isEmpty()) {
            result = uri.getLastPathSegment();
        }
        return sanitizeName(result != null ? result : "fichier-android.bin");
    }

    private long resolveUriSize(ContentResolver cr, Uri uri) {
        if ("content".equals(uri.getScheme())) {
            try (Cursor cursor = cr.query(uri, new String[]{OpenableColumns.SIZE}, null, null, null)) {
                if (cursor != null && cursor.moveToFirst()) {
                    int idx = cursor.getColumnIndex(OpenableColumns.SIZE);
                    if (idx >= 0 && !cursor.isNull(idx)) {
                        long reported = cursor.getLong(idx);
                        if (reported >= 0) return reported;
                    }
                }
            } catch (Exception ignored) {
                // Try AssetFileDescriptor fallback
            }
        }
        try (AssetFileDescriptor afd = cr.openAssetFileDescriptor(uri, "r")) {
            if (afd != null && afd.getLength() >= 0) {
                return afd.getLength();
            }
        } catch (Exception ignored) {
            // Unknown length (virtual/stream provider)
        }
        return -1L;
    }

    private static String computeStreamSha256(InputStream in) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        byte[] buf = new byte[STREAM_BUFFER_BYTES];
        int n;
        while ((n = in.read(buf)) != -1) {
            digest.update(buf, 0, n);
        }
        StringBuilder hex = new StringBuilder();
        for (byte b : digest.digest()) {
            hex.append(String.format("%02x", b));
        }
        return hex.toString();
    }

    @PluginMethod
    public void stageFromUri(PluginCall call) {
        String uriString = call.getString("uri", "");
        String nameOverride = call.getString("name", "");
        String mimeOverride = call.getString("mimeType", "");
        String shaOverride = call.getString("sha256", "");

        if (uriString == null || uriString.trim().isEmpty()) {
            call.reject("URI locale manquante pour la mise en cache relais.");
            return;
        }

        Executors.newSingleThreadExecutor().execute(() -> {
            try {
                Uri uri = Uri.parse(uriString.trim());
                RelayEntry entry = stageSingleUriWithOverrides(
                    uri,
                    nameOverride,
                    mimeOverride,
                    shaOverride
                );
                JSObject res = new JSObject();
                res.put("id", entry.id);
                res.put("name", entry.name);
                res.put("size", entry.size);
                res.put("sha256", entry.sha256);
                res.put("stagedCount", files.size());
                call.resolve(res);
            } catch (Exception ex) {
                call.reject("Impossible de relayer le fichier depuis Téléchargements : " + ex.getMessage());
            }
        });
    }

    private void stageSingleUri(Uri uri) throws Exception {
        stageSingleUriWithOverrides(uri, null, null, null);
    }

    private RelayEntry stageSingleUriWithOverrides(
        Uri uri,
        String nameOverride,
        String mimeOverride,
        String shaOverride
    ) throws Exception {
        ContentResolver cr = getContext().getContentResolver();
        try {
            cr.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } catch (Exception ignored) {
            // Session URI permission remains active for the lifetime of this activity
        }

        String name = (nameOverride != null && !nameOverride.trim().isEmpty())
            ? sanitizeName(nameOverride)
            : resolveUriDisplayName(cr, uri);
        String mimeType = (mimeOverride != null && !mimeOverride.trim().isEmpty())
            ? mimeOverride.trim()
            : cr.getType(uri);
        if (mimeType == null || mimeType.trim().isEmpty()) {
            mimeType = "application/octet-stream";
        }
        String id = UUID.randomUUID().toString();
        long knownSize = resolveUriSize(cr, uri);
        String cleanShaOverride = (shaOverride != null && shaOverride.trim().length() == 64)
            ? shaOverride.trim()
            : "";

        // Zero-copy path: serve any size (even 100 Go / 1 To+ on SD/OTG) directly via ContentResolver without duplicating cache storage
        if (knownSize >= 0) {
            try (ParcelFileDescriptor pfd = cr.openFileDescriptor(uri, "r")) {
                if (pfd != null) {
                    String initialSha = cleanShaOverride;
                    if (initialSha.isEmpty() && knownSize <= SYNC_HASH_THRESHOLD_BYTES) {
                        try (InputStream hashIn = cr.openInputStream(uri)) {
                            if (hashIn != null) {
                                initialSha = computeStreamSha256(hashIn);
                            }
                        }
                    }

                    RelayEntry entry = new RelayEntry(id, name, mimeType, initialSha, knownSize, null, uri);
                    files.put(id, entry);

                    if (initialSha.isEmpty() && knownSize > 0) {
                        backgroundHasher.execute(() -> {
                            try (InputStream hashIn = cr.openInputStream(uri)) {
                                if (hashIn != null) {
                                    entry.sha256 = computeStreamSha256(hashIn);
                                }
                            } catch (Exception ignored) {
                                // Optional hash computation failed or entry removed
                            }
                        });
                    }
                    return entry;
                }
            } catch (Exception ignored) {
                // Fall back to stream copy into relay cache below if FileDescriptor is unsupported
            }
        }

        // Fallback copy path only for virtual/unseekable DocumentProviders without FileDescriptor or size
        File outFile = new File(getRelayCacheDir(), id + ".bin");
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            long total = 0;
            byte[] buf = new byte[STREAM_BUFFER_BYTES];
            try (InputStream in = cr.openInputStream(uri);
                 FileOutputStream fos = new FileOutputStream(outFile)) {
                if (in == null) {
                    throw new IOException("Flux de lecture indisponible pour " + name);
                }
                int n;
                while ((n = in.read(buf)) != -1) {
                    fos.write(buf, 0, n);
                    digest.update(buf, 0, n);
                    total += n;
                }
            }

            StringBuilder hex = new StringBuilder();
            for (byte b : digest.digest()) {
                hex.append(String.format("%02x", b));
            }
            RelayEntry fallbackEntry = new RelayEntry(
                id,
                name,
                mimeType,
                cleanShaOverride.isEmpty() ? hex.toString() : cleanShaOverride,
                total,
                outFile,
                null
            );
            files.put(id, fallbackEntry);
            return fallbackEntry;
        } catch (Exception ex) {
            //noinspection ResultOfMethodCallIgnored
            outFile.delete();
            throw ex;
        }
    }

    @PluginMethod
    public void pickAndStageFiles(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        startActivityForResult(call, intent, "onPickFilesResult");
    }

    @ActivityCallback
    private void onPickFilesResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null) {
            call.resolve(buildStatusPayload());
            return;
        }

        List<Uri> uris = new ArrayList<>();
        ClipData clip = data.getClipData();
        if (clip != null) {
            for (int i = 0; i < clip.getItemCount(); i++) {
                Uri u = clip.getItemAt(i).getUri();
                if (u != null) uris.add(u);
            }
        } else if (data.getData() != null) {
            uris.add(data.getData());
        }

        if (uris.isEmpty()) {
            call.resolve(buildStatusPayload());
            return;
        }

        Executors.newSingleThreadExecutor().execute(() -> {
            try {
                for (Uri uri : uris) {
                    stageSingleUri(uri);
                }
                call.resolve(buildStatusPayload());
            } catch (Exception ex) {
                call.reject("Impossible de préparer le fichier sélectionné : " + ex.getMessage());
            }
        });
    }

    @PluginMethod
    public void removeFile(PluginCall call) {
        String id = call.getString("id", "");
        if (id != null && !id.isEmpty()) {
            RelayEntry removed = files.remove(id);
            downloadsByFile.remove(id);
            if (removed != null && removed.diskFile != null && removed.diskFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                removed.diskFile.delete();
            }
        }
        call.resolve(buildStatusPayload());
    }

    @PluginMethod
    public void configureHub(PluginCall call) {
        String rawName = call.getString("hubName", null);
        if (rawName != null) {
            String cleaned = rawName.replaceAll("[\\r\\n]+", " ").trim();
            hubName = cleaned.isEmpty()
                ? "Hub Mobile ClassMesh"
                : cleaned.substring(0, Math.min(cleaned.length(), 48));
        }
        if (call.hasOption("pin")) {
            String rawPin = call.getString("pin", "");
            String digits = rawPin == null ? "" : rawPin.replaceAll("[^0-9]", "");
            accessPin = digits.length() >= 4 ? digits.substring(0, Math.min(digits.length(), 6)) : "";
        }
        call.resolve(buildStatusPayload());
    }

    @PluginMethod
    public void clearFiles(PluginCall call) {
        for (RelayEntry entry : files.values()) {
            if (entry.diskFile != null && entry.diskFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                entry.diskFile.delete();
            }
        }
        files.clear();
        downloadsByFile.clear();
        totalDownloads.set(0L);
        totalBytesServed.set(0L);
        call.resolve(buildStatusPayload());
    }

    @PluginMethod
    public void startServer(PluginCall call) {
        int requestedPort = call.getInt("port", DEFAULT_PORT);
        String rawName = call.getString("hubName", null);
        if (rawName != null) {
            String cleaned = rawName.replaceAll("[\\r\\n]+", " ").trim();
            if (!cleaned.isEmpty()) {
                hubName = cleaned.substring(0, Math.min(cleaned.length(), 48));
            }
        }
        if (call.hasOption("pin")) {
            String rawPin = call.getString("pin", "");
            String digits = rawPin == null ? "" : rawPin.replaceAll("[^0-9]", "");
            accessPin = digits.length() >= 4 ? digits.substring(0, Math.min(digits.length(), 6)) : "";
        }
        if (running && serverSocket != null && !serverSocket.isClosed()) {
            call.resolve(buildStatusPayload());
            return;
        }

        Executors.newSingleThreadExecutor().execute(() -> {
            try {
                // Wait briefly (up to 4.5s) for Android LocalOnlyHotspot SoftAP interface to receive its dynamic IPv4 address
                long deadline = System.currentTimeMillis() + 4500L;
                while (System.currentTimeMillis() < deadline && !hasPreferredHotspotOrLanIp(getContext())) {
                    try {
                        Thread.sleep(200L);
                    } catch (InterruptedException ie) {
                        Thread.currentThread().interrupt();
                        break;
                    }
                }

                ServerSocket ss = new ServerSocket();
                ss.setReuseAddress(true);
                try {
                    ss.bind(new InetSocketAddress(InetAddress.getByName("0.0.0.0"), requestedPort), 50);
                } catch (BindException portBusy) {
                    if (requestedPort == 0) throw portBusy;
                    ss.close();
                    ss = new ServerSocket();
                    ss.setReuseAddress(true);
                    ss.bind(new InetSocketAddress(InetAddress.getByName("0.0.0.0"), 0), 50);
                }
                serverSocket = ss;
                activePort = ss.getLocalPort();
                running = true;
                serverExecutor = Executors.newCachedThreadPool();

                final ServerSocket acceptedSocket = ss;
                serverExecutor.execute(() -> {
                    while (running && !acceptedSocket.isClosed()) {
                        try {
                            Socket client = acceptedSocket.accept();
                            serverExecutor.execute(() -> handleClient(client));
                        } catch (IOException ignored) {
                            if (!running) break;
                        }
                    }
                });

                call.resolve(buildStatusPayload());
            } catch (IOException ex) {
                call.reject("Impossible de démarrer le serveur relais local : " + ex.getMessage());
            }
        });
    }

    @PluginMethod
    public void stopServer(PluginCall call) {
        shutdownServerAndCleanCache();
        call.resolve(buildStatusPayload());
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        call.resolve(buildStatusPayload());
    }

    private JSObject buildStatusPayload() {
        return buildStatusPayload(true);
    }

    private JSObject buildStatusPayload(boolean includeFiles) {
        List<String> candidates = detectCandidateLocalIps(getContext());
        String ip = candidates.isEmpty() ? "" : candidates.get(0);
        boolean ipPending = ip.isEmpty();

        JSObject res = new JSObject();
        res.put("running", running);
        res.put("hubName", hubName);
        res.put("pinRequired", accessPin != null && !accessPin.isEmpty());
        res.put("ip", ip);
        res.put("port", activePort);
        res.put("url", ipPending ? "" : ("http://" + ip + ":" + activePort));
        res.put("ipPending", ipPending);
        res.put("connectedClientsCount", connectedClientIps.size());
        res.put("totalDownloads", totalDownloads.get());
        res.put("totalBytesServed", totalBytesServed.get());

        JSArray candidateUrls = new JSArray();
        for (String candIp : candidates) {
            candidateUrls.put("http://" + candIp + ":" + activePort);
        }
        res.put("candidateUrls", candidateUrls);
        res.put("filesCount", includeFiles ? files.size() : 0);

        JSArray list = new JSArray();
        if (includeFiles) {
            for (RelayEntry entry : files.values()) {
                JSObject item = new JSObject();
                item.put("id", entry.id);
                item.put("name", entry.name);
                item.put("size", entry.size);
                item.put("sha256", entry.sha256);
                Integer count = downloadsByFile.get(entry.id);
                item.put("downloadsCount", count != null ? count : 0);
                list.put(item);
            }
        }
        res.put("files", list);
        return res;
    }

    private static String extractQueryParam(String query, String key) {
        if (query == null || query.isEmpty() || key == null) return "";
        String[] pairs = query.split("&");
        for (String pair : pairs) {
            int eq = pair.indexOf('=');
            if (eq <= 0) continue;
            String k = Uri.decode(pair.substring(0, eq));
            if (key.equals(k)) {
                return Uri.decode(pair.substring(eq + 1));
            }
        }
        return "";
    }

    private boolean isAuthorizedPin(String queryPin, String headerPin) {
        if (accessPin == null || accessPin.isEmpty()) return true;
        if (accessPin.equals(queryPin)) return true;
        return accessPin.equals(headerPin);
    }

    private void handleClient(Socket socket) {
        try (Socket s = socket;
             BufferedReader reader = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.UTF_8));
             OutputStream out = s.getOutputStream()) {

            s.setSoTimeout(60_000);
            String requestLine = reader.readLine();
            if (requestLine == null || requestLine.isEmpty()) return;

            String[] parts = requestLine.split(" ");
            if (parts.length < 2) return;
            String method = parts[0];
            String rawPath = parts[1];
            int qIdx = rawPath.indexOf('?');
            String path = qIdx >= 0 ? rawPath.substring(0, qIdx) : rawPath;
            String query = qIdx >= 0 ? rawPath.substring(qIdx + 1) : "";

            String rangeHeader = null;
            String pinHeader = "";
            String line;
            while ((line = reader.readLine()) != null && !line.isEmpty()) {
                String lower = line.toLowerCase(java.util.Locale.ROOT);
                if (lower.startsWith("range:")) {
                    rangeHeader = line.substring(6).trim();
                } else if (lower.startsWith("x-classmesh-pin:")) {
                    pinHeader = line.substring(16).trim();
                }
            }

            if ("OPTIONS".equalsIgnoreCase(method)) {
                String hdr = "HTTP/1.1 204 No Content\r\n"
                    + "Access-Control-Allow-Origin: *\r\n"
                    + "Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n"
                    + "Access-Control-Allow-Headers: Range, X-ClassMesh-Pin\r\n"
                    + "Connection: close\r\n\r\n";
                out.write(hdr.getBytes(StandardCharsets.US_ASCII));
                out.flush();
                return;
            }

            if (!"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method)) {
                sendSimpleText(out, 405, "Method Not Allowed", "Méthode non autorisée");
                return;
            }

            InetAddress remoteAddr = s.getInetAddress();
            if (remoteAddr != null && !remoteAddr.isLoopbackAddress()) {
                String clientIp = remoteAddr.getHostAddress();
                if (clientIp != null && !clientIp.isEmpty()) {
                    connectedClientIps.add(clientIp);
                }
            }

            String queryPin = extractQueryParam(query, "pin");
            boolean authorized = isAuthorizedPin(queryPin, pinHeader);

            if ("/api/relay/status".equals(path)) {
                JSObject payload = buildStatusPayload(authorized);
                payload.put("authorized", authorized);
                byte[] body = payload.toString().getBytes(StandardCharsets.UTF_8);
                String headers = "HTTP/1.1 200 OK\r\n"
                    + "Content-Type: application/json; charset=utf-8\r\n"
                    + "Access-Control-Allow-Origin: *\r\n"
                    + "Content-Length: " + body.length + "\r\n"
                    + "Cache-Control: no-store, no-cache, must-revalidate\r\n"
                    + "Pragma: no-cache\r\n"
                    + "Connection: close\r\n\r\n";
                out.write(headers.getBytes(StandardCharsets.US_ASCII));
                if (!"HEAD".equalsIgnoreCase(method)) {
                    out.write(body);
                }
                out.flush();
                return;
            }

            if ("/".equals(path) || "/index.html".equals(path)) {
                sendLandingHtml(out, "HEAD".equalsIgnoreCase(method));
                return;
            }

            if (path.startsWith("/download/")) {
                if (!authorized) {
                    sendSimpleText(out, 401, "Unauthorized", "Code PIN requis pour télécharger ce fichier.");
                    return;
                }
                String id = path.substring("/download/".length());
                RelayEntry entry = files.get(id);
                boolean missingDisk = entry == null
                    || (entry.diskFile != null && !entry.diskFile.exists())
                    || (entry.diskFile == null && entry.contentUri == null);
                if (missingDisk) {
                    sendSimpleText(out, 404, "Not Found", "Fichier introuvable sur ce Hub Mobile.");
                    return;
                }
                long sentBytes = streamFileWithRange(out, entry, rangeHeader, "HEAD".equalsIgnoreCase(method));
                if (!"HEAD".equalsIgnoreCase(method) && sentBytes > 0) {
                    totalBytesServed.addAndGet(sentBytes);
                    if (rangeHeader == null || rangeHeader.startsWith("bytes=0-")) {
                        totalDownloads.incrementAndGet();
                        downloadsByFile.merge(entry.id, 1, Integer::sum);
                    }
                }
                return;
            }

            sendSimpleText(out, 404, "Not Found", "Page introuvable");
        } catch (Exception ignored) {
            // Client disconnected mid-transfer
        }
    }

    private void sendLandingHtml(OutputStream out, boolean headOnly) throws IOException {
        boolean pinLocked = accessPin != null && !accessPin.isEmpty();
        StringBuilder rows = new StringBuilder();
        if (!pinLocked) {
            for (RelayEntry entry : files.values()) {
                String sha = entry.sha256;
                String metaSub = (sha != null && !sha.isEmpty())
                    ? formatBytes(entry.size) + " · SHA-256 : <code>" + escapeHtml(sha.substring(0, Math.min(12, sha.length()))) + "</code>"
                    : formatBytes(entry.size);
                rows.append("<div style='background:#102247;border:1px solid #223e73;border-radius:14px;padding:14px;margin-bottom:12px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;'>")
                    .append("<div><div style='font-weight:700;font-size:15px;color:#f8fafc;word-break:break-all;'>")
                    .append(escapeHtml(entry.name))
                    .append("</div><div style='font-size:12px;color:#9cb0d4;margin-top:4px;'>")
                    .append(metaSub)
                    .append("</div></div>")
                    .append("<a href='/download/")
                    .append(escapeHtml(entry.id))
                    .append("' style='background:#2fb37c;color:#031812;text-decoration:none;padding:10px 16px;border-radius:10px;font-weight:700;font-size:13px;'>Télécharger</a>")
                    .append("</div>");
            }
            if (files.isEmpty()) {
                rows.append("<div style='background:#0d1c3a;border:1px dashed #2a477d;border-radius:14px;padding:18px;text-align:center;color:#9cb0d4;font-size:13px;'>")
                    .append("Aucun fichier n’a encore été ajouté sur le téléphone Hôte.<br/>Dès qu’une ressource est ajoutée, elle apparaît automatiquement ici.")
                    .append("</div>");
            }
        }

        String modeBadge = LocalOnlyHotspotPlugin.isHotspotRunning()
            ? "ClassMesh P2P · Hub Mobile (Wi-Fi éphémère)"
            : "ClassMesh P2P · Hub Mobile (Wi-Fi local)";

        String html = "<!doctype html><html lang='fr'><head><meta charset='utf-8'/>"
            + "<meta name='viewport' content='width=device-width,initial-scale=1'/>"
            + "<title>" + escapeHtml(hubName) + " — ClassMesh P2P</title></head>"
            + "<body style='margin:0;background:#070f1f;color:#eef3fb;font-family:system-ui,-apple-system,sans-serif;padding:20px;max-width:720px;margin-inline:auto;'>"
            + "<div style='margin-bottom:18px;display:flex;justify-content:space-between;align-items:flex-end;gap:12px;flex-wrap:wrap;'>"
            + "<div><span style='background:#0b3b2c;border:1px solid #1f8a66;color:#5eead4;font-size:12px;font-weight:700;padding:4px 10px;border-radius:999px;'>" + modeBadge + "</span>"
            + "<h1 style='margin:12px 0 4px;font-size:24px;color:#ffffff;'>" + escapeHtml(hubName) + "</h1>"
            + "<p style='margin:0;font-size:13px;color:#9cb0d4;'>Téléchargement direct sans limite de taille, sans internet · Mise à jour automatique.</p></div>"
            + "<button type='button' id='cm-refresh-btn' style='background:#2563eb;color:#fff;border:0;padding:10px 14px;border-radius:10px;font-weight:700;font-size:13px;cursor:pointer;'>Actualiser</button>"
            + "</div>"
            + "<div id='cm-pin-gate' style='display:none;background:#1a1509;border:1px solid #9a6004;border-radius:14px;padding:16px;margin-bottom:16px;'>"
            + "<div style='font-weight:700;font-size:14px;color:#fbbf24;margin-bottom:6px;'>Code PIN requis</div>"
            + "<p style='margin:0 0 10px;font-size:12px;color:#e3c9a6;'>Entrez le code affiché sur le téléphone Hôte pour accéder aux fichiers.</p>"
            + "<form id='cm-pin-form' style='display:flex;gap:8px;flex-wrap:wrap;'>"
            + "<input id='cm-pin-input' inputmode='numeric' placeholder='Ex. 482910' style='flex:1;min-width:140px;background:#091224;border:1px solid #35548b;color:#fff;border-radius:10px;padding:10px 12px;font-family:monospace;font-size:15px;letter-spacing:0.15em;'/>"
            + "<button type='submit' style='background:#e88c0d;color:#140b02;border:0;border-radius:10px;padding:10px 16px;font-weight:700;cursor:pointer;'>Déverrouiller</button>"
            + "</form><div id='cm-pin-err' style='margin-top:8px;font-size:12px;color:#fca5a5;display:none;'>Code PIN incorrect.</div></div>"
            + "<div id='cm-relay-files'>" + rows + "</div>"
            + "<script>(function(){"
            + "var box=document.getElementById('cm-relay-files');var gate=document.getElementById('cm-pin-gate');var pinErr=document.getElementById('cm-pin-err');var pinInput=document.getElementById('cm-pin-input');var pinForm=document.getElementById('cm-pin-form');var btn=document.getElementById('cm-refresh-btn');"
            + "var params=new URLSearchParams(location.search);var currentPin=params.get('pin')||'';var lastSig='';"
            + "if(pinInput&&currentPin)pinInput.value=currentPin;"
            + "function esc(s){return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\"/g,'&quot;');}"
            + "function fmt(b){b=Number(b)||0;if(b>=1099511627776)return (b/1099511627776).toFixed(2).replace('.',',')+' To';if(b>=1073741824)return (b/1073741824).toFixed(2).replace('.',',')+' Go';if(b>=1048576)return (b/1048576).toFixed(1).replace('.',',')+' Mo';return Math.max(1,Math.round(b/1024))+' Ko';}"
            + "function sig(list){return currentPin+'#'+list.map(function(f){return [f.id,f.name,f.size,f.sha256].join('|');}).join('\\n');}"
            + "function dlHref(id){return '/download/'+encodeURIComponent(id)+(currentPin?'?pin='+encodeURIComponent(currentPin):'');}"
            + "function render(list){"
            + "if(!list.length){box.innerHTML=\"<div style='background:#0d1c3a;border:1px dashed #2a477d;border-radius:14px;padding:18px;text-align:center;color:#9cb0d4;font-size:13px;'>Aucun fichier n’a encore été ajouté sur le téléphone Hôte.<br/>Dès qu’une ressource est ajoutée, elle apparaît automatiquement ici.</div>\";return;}"
            + "box.innerHTML=list.map(function(f){var sha=f.sha256?\" · SHA-256 : <code>\"+esc(f.sha256.slice(0,12))+\"</code>\":'';"
            + "return \"<div style='background:#102247;border:1px solid #223e73;border-radius:14px;padding:14px;margin-bottom:12px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;'>\"+"
            + "\"<div><div style='font-weight:700;font-size:15px;color:#f8fafc;word-break:break-all;'>\"+esc(f.name)+\"</div>\"+"
            + "\"<div style='font-size:12px;color:#9cb0d4;margin-top:4px;'>\"+fmt(f.size)+sha+\"</div></div>\"+"
            + "\"<a href='\"+dlHref(f.id)+\"' style='background:#2fb37c;color:#031812;text-decoration:none;padding:10px 16px;border-radius:10px;font-weight:700;font-size:13px;'>Télécharger</a></div>\";}).join('');}"
            + "function poll(manual){var q=currentPin?'?pin='+encodeURIComponent(currentPin):'';fetch('/api/relay/status'+q,{cache:'no-store'}).then(function(r){return r.ok?r.json():null;}).then(function(d){if(!d)return;if(d.pinRequired&&!d.authorized){if(gate)gate.style.display='block';if(box)box.innerHTML='';if(pinErr&&(manual||currentPin))pinErr.style.display='block';lastSig='';return;}if(gate)gate.style.display='none';if(pinErr)pinErr.style.display='none';if(!Array.isArray(d.files))return;var s=sig(d.files);if(s!==lastSig){lastSig=s;render(d.files);}}).catch(function(){});}"
            + "if(pinForm)pinForm.addEventListener('submit',function(e){e.preventDefault();currentPin=(pinInput.value||'').replace(/\\D+/g,'');poll(true);});"
            + "if(btn)btn.addEventListener('click',function(){poll(true);});"
            + "poll(false);setInterval(function(){poll(false);},3000);document.addEventListener('visibilitychange',function(){if(!document.hidden)poll(false);});"
            + "})();</script>"
            + "</body></html>";

        byte[] body = html.getBytes(StandardCharsets.UTF_8);
        String headers = "HTTP/1.1 200 OK\r\n"
            + "Content-Type: text/html; charset=utf-8\r\n"
            + "Access-Control-Allow-Origin: *\r\n"
            + "Content-Length: " + body.length + "\r\n"
            + "Cache-Control: no-store, no-cache, must-revalidate\r\n"
            + "Connection: close\r\n\r\n";
        out.write(headers.getBytes(StandardCharsets.US_ASCII));
        if (!headOnly) {
            out.write(body);
        }
        out.flush();
    }

    private void copyRemainingStream(InputStream in, OutputStream out, long remaining) throws IOException {
        byte[] buffer = new byte[STREAM_BUFFER_BYTES];
        while (remaining > 0) {
            int toRead = (int) Math.min(buffer.length, remaining);
            int read = in.read(buffer, 0, toRead);
            if (read == -1) break;
            out.write(buffer, 0, read);
            remaining -= read;
        }
    }

    private long streamFileWithRange(OutputStream out, RelayEntry entry, String rangeHeader, boolean headOnly)
        throws IOException {
        long fileSize = entry.size;
        long start = 0;
        long end = Math.max(0, fileSize - 1);
        boolean isPartial = false;

        if (rangeHeader != null && fileSize > 0) {
            Matcher m = RANGE_PATTERN.matcher(rangeHeader);
            if (m.matches()) {
                String g1 = m.group(1);
                String g2 = m.group(2);
                start = (g1 != null && !g1.isEmpty()) ? Long.parseLong(g1) : 0;
                end = (g2 != null && !g2.isEmpty()) ? Math.min(Long.parseLong(g2), fileSize - 1) : fileSize - 1;
                if (start > end || start >= fileSize) {
                    String err = "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */" + fileSize + "\r\nConnection: close\r\n\r\n";
                    out.write(err.getBytes(StandardCharsets.US_ASCII));
                    out.flush();
                    return 0L;
                }
                isPartial = true;
            }
        }

        long contentLength = fileSize == 0 ? 0 : (end - start + 1);
        String asciiFallback = entry.name.replaceAll("[^\\x20-\\x7E]", "_").replace("\"", "_");
        String utf8Name = Uri.encode(entry.name);
        StringBuilder hdr = new StringBuilder();
        hdr.append(isPartial ? "HTTP/1.1 206 Partial Content\r\n" : "HTTP/1.1 200 OK\r\n");
        hdr.append("Accept-Ranges: bytes\r\n");
        hdr.append("Access-Control-Allow-Origin: *\r\n");
        hdr.append("Content-Type: ").append(entry.mimeType).append("\r\n");
        hdr.append("Content-Disposition: attachment; filename=\"").append(asciiFallback).append("\"; filename*=UTF-8''").append(utf8Name).append("\r\n");
        if (entry.sha256 != null && !entry.sha256.isEmpty()) {
            hdr.append("X-SHA256: ").append(entry.sha256).append("\r\n");
        }
        hdr.append("Content-Length: ").append(contentLength).append("\r\n");
        if (isPartial) {
            hdr.append("Content-Range: bytes ").append(start).append("-").append(end).append("/").append(fileSize).append("\r\n");
        }
        hdr.append("Cache-Control: no-store\r\n");
        hdr.append("Connection: close\r\n\r\n");
        out.write(hdr.toString().getBytes(StandardCharsets.US_ASCII));

        if (!headOnly && contentLength > 0) {
            if (entry.diskFile != null) {
                try (RandomAccessFile raf = new RandomAccessFile(entry.diskFile, "r")) {
                    raf.seek(start);
                    byte[] buffer = new byte[STREAM_BUFFER_BYTES];
                    long remaining = contentLength;
                    while (remaining > 0) {
                        int toRead = (int) Math.min(buffer.length, remaining);
                        int read = raf.read(buffer, 0, toRead);
                        if (read == -1) break;
                        out.write(buffer, 0, read);
                        remaining -= read;
                    }
                }
            } else if (entry.contentUri != null) {
                ContentResolver cr = getContext().getContentResolver();
                boolean streamedViaSeek = false;
                try (ParcelFileDescriptor pfd = cr.openFileDescriptor(entry.contentUri, "r")) {
                    if (pfd != null) {
                        try (FileInputStream fis = new FileInputStream(pfd.getFileDescriptor())) {
                            if (start > 0) {
                                FileChannel ch = fis.getChannel();
                                ch.position(start);
                            }
                            copyRemainingStream(fis, out, contentLength);
                            streamedViaSeek = true;
                        }
                    }
                } catch (IOException ignored) {
                    // Fallback below if provider descriptor is non-seekable
                }

                if (!streamedViaSeek) {
                    try (InputStream in = cr.openInputStream(entry.contentUri)) {
                        if (in != null) {
                            long toSkip = start;
                            while (toSkip > 0) {
                                long skipped = in.skip(toSkip);
                                if (skipped <= 0) {
                                    if (in.read() == -1) break;
                                    toSkip -= 1;
                                } else {
                                    toSkip -= skipped;
                                }
                            }
                            copyRemainingStream(in, out, contentLength);
                        }
                    }
                }
            }
        }
        out.flush();
        return headOnly ? 0L : contentLength;
    }

    private void sendSimpleText(OutputStream out, int code, String reason, String text) throws IOException {
        byte[] body = text.getBytes(StandardCharsets.UTF_8);
        String headers = "HTTP/1.1 " + code + " " + reason + "\r\n"
            + "Content-Type: text/plain; charset=utf-8\r\n"
            + "Content-Length: " + body.length + "\r\n"
            + "Connection: close\r\n\r\n";
        out.write(headers.getBytes(StandardCharsets.US_ASCII));
        out.write(body);
        out.flush();
    }

    private synchronized void shutdownServerAndCleanCache() {
        running = false;
        if (serverSocket != null) {
            try {
                serverSocket.close();
            } catch (IOException ignored) {
                // ignore
            }
            serverSocket = null;
        }
        if (serverExecutor != null) {
            serverExecutor.shutdownNow();
            serverExecutor = null;
        }
        for (RelayEntry entry : files.values()) {
            if (entry.diskFile != null && entry.diskFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                entry.diskFile.delete();
            }
        }
        files.clear();
        downloadsByFile.clear();
        connectedClientIps.clear();
        totalDownloads.set(0L);
        totalBytesServed.set(0L);
        accessPin = "";
    }

    @Override
    protected void handleOnDestroy() {
        shutdownServerAndCleanCache();
        backgroundHasher.shutdownNow();
        super.handleOnDestroy();
    }
}
