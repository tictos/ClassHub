package org.classmesh.p2p;

import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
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
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Zero-dependency embedded local HTTP/1.1 Relay Server for Android Cascade Wave 2+.
 * Pairs with LocalOnlyHotspotPlugin so any Android student phone that finished downloading
 * Wave 1 files can immediately serve them to 8–12 Wave 2 classmates over its own ephemeral
 * Xender-style Wi-Fi — with full RFC 7233 HTTP Range streaming & SHA-256 verification.
 * Wave 2 classmates only need a regular browser (or the ClassMesh Android app) — zero router required!
 */
@CapacitorPlugin(name = "LocalRelayServer")
public class LocalRelayServerPlugin extends Plugin {

    private static final int DEFAULT_PORT = 8088;
    private static final Pattern RANGE_PATTERN = Pattern.compile("^bytes=(\\d*)-(\\d*)$");

    private static final class RelayEntry {
        final String id;
        final String name;
        final String mimeType;
        final String sha256;
        final long size;
        final File diskFile;

        RelayEntry(String id, String name, String mimeType, String sha256, long size, File diskFile) {
            this.id = id;
            this.name = name;
            this.mimeType = mimeType;
            this.sha256 = sha256;
            this.size = size;
            this.diskFile = diskFile;
        }
    }

    private final Map<String, RelayEntry> files = new ConcurrentHashMap<>();
    private volatile ServerSocket serverSocket;
    private volatile boolean running = false;
    private volatile int activePort = DEFAULT_PORT;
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
        if (bytes >= 1024L * 1024L * 1024L) {
            return String.format(java.util.Locale.FRANCE, "%.2f Go", bytes / (1024.0 * 1024.0 * 1024.0));
        }
        if (bytes >= 1024L * 1024L) {
            return String.format(java.util.Locale.FRANCE, "%.1f Mo", bytes / (1024.0 * 1024.0));
        }
        return Math.max(1, bytes / 1024L) + " Ko";
    }

    private static boolean isExcludedInterface(String lowerName) {
        return lowerName.startsWith("rmnet")
            || lowerName.startsWith("ccmni")
            || lowerName.startsWith("pdp")
            || lowerName.startsWith("clat")
            || lowerName.startsWith("tun")
            || lowerName.startsWith("tap")
            || lowerName.startsWith("dummy")
            || lowerName.startsWith("lo");
    }

    private static boolean isPrivateIpv4(String ip) {
        return ip.startsWith("192.168.") || ip.startsWith("10.")
            || ip.matches("^172\\.(1[6-9]|2\\d|3[0-1])\\..*");
    }

    private static boolean isSoftApInterfaceName(String lowerName) {
        return lowerName.contains("swlan")
            || lowerName.contains("softap")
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
        if (!isPrivateIpv4(ip) || isExcludedInterface(lowerName)) return -1;

        boolean isSoftApName = isSoftApInterfaceName(lowerName);
        boolean isGatewayOne = ip.endsWith(".1");

        if (isSoftApName && isGatewayOne) return 120;
        if (isSoftApName) return 100;
        if (ip.equals("192.168.43.1") || ip.equals("192.168.49.1")) return 95;
        if ((ip.startsWith("192.168.") || ip.startsWith("10.")) && isGatewayOne) return 80;
        if (ip.startsWith("192.168.43.") || ip.startsWith("192.168.49.")) return 70;
        if (lowerName.startsWith("wlan") || lowerName.contains("wifi")) return 40;
        return 20;
    }

    private static final class ScoredIp {
        final String ip;
        final int score;

        ScoredIp(String ip, int score) {
            this.ip = ip;
            this.score = score;
        }
    }

    private static List<String> detectCandidateLocalIps() {
        List<ScoredIp> candidates = new ArrayList<>();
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
                        candidates.add(new ScoredIp(ip, score));
                    }
                }
            }
        } catch (Exception ignored) {
            // Fall through to default
        }
        Collections.sort(candidates, (a, b) -> Integer.compare(b.score, a.score));
        List<String> ordered = new ArrayList<>();
        for (ScoredIp item : candidates) {
            if (!ordered.contains(item.ip)) {
                ordered.add(item.ip);
            }
        }
        if (ordered.isEmpty()) {
            ordered.add("192.168.43.1");
        }
        return ordered;
    }

    /**
     * Prefers Android LocalOnlyHotspot / SoftAP gateway IP (swlan*, ap*, wlan1/2, 192.168.x.1),
     * excluding cellular/VPN interfaces (rmnet*, ccmni*, tun*) and falling back safely.
     */
    private static String detectBestLocalIp() {
        return detectCandidateLocalIps().get(0);
    }

    private static boolean hasSoftApGatewayIp() {
        try {
            Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
            while (ifaces != null && ifaces.hasMoreElements()) {
                NetworkInterface iface = ifaces.nextElement();
                if (!iface.isUp() || iface.isLoopback()) continue;
                String name = iface.getName().toLowerCase(java.util.Locale.ROOT);
                for (InetAddress addr : Collections.list(iface.getInetAddresses())) {
                    if (!(addr instanceof Inet4Address) || addr.isLoopbackAddress()) continue;
                    String ip = addr.getHostAddress();
                    if (ip != null && scoreLocalIp(name, ip) >= 80) {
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
                conn = (HttpURLConnection) url.openConnection();
                conn.setConnectTimeout(10_000);
                conn.setReadTimeout(30_000);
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
                byte[] buf = new byte[64 * 1024];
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

                RelayEntry entry = new RelayEntry(id, name, mimeType, actualSha, total, outFile);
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

    private void stageSingleUri(Uri uri) throws Exception {
        ContentResolver cr = getContext().getContentResolver();
        String name = resolveUriDisplayName(cr, uri);
        String mimeType = cr.getType(uri);
        if (mimeType == null || mimeType.trim().isEmpty()) {
            mimeType = "application/octet-stream";
        }
        String id = UUID.randomUUID().toString();
        File outFile = new File(getRelayCacheDir(), id + ".bin");
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            long total = 0;
            byte[] buf = new byte[64 * 1024];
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
            files.put(id, new RelayEntry(id, name, mimeType, hex.toString(), total, outFile));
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
            if (removed != null && removed.diskFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                removed.diskFile.delete();
            }
        }
        call.resolve(buildStatusPayload());
    }

    @PluginMethod
    public void startServer(PluginCall call) {
        int requestedPort = call.getInt("port", DEFAULT_PORT);
        if (running && serverSocket != null && !serverSocket.isClosed()) {
            call.resolve(buildStatusPayload());
            return;
        }

        Executors.newSingleThreadExecutor().execute(() -> {
            try {
                // Wait briefly (up to 4.0s) for Android LocalOnlyHotspot SoftAP interface to receive its IPv4 gateway address
                long deadline = System.currentTimeMillis() + 4000L;
                while (System.currentTimeMillis() < deadline && !hasSoftApGatewayIp()) {
                    try {
                        Thread.sleep(200L);
                    } catch (InterruptedException ie) {
                        Thread.currentThread().interrupt();
                        break;
                    }
                }

                ServerSocket ss = new ServerSocket();
                ss.setReuseAddress(true);
                ss.bind(new InetSocketAddress(InetAddress.getByName("0.0.0.0"), requestedPort), 50);
                serverSocket = ss;
                activePort = ss.getLocalPort();
                running = true;
                serverExecutor = Executors.newCachedThreadPool();

                serverExecutor.execute(() -> {
                    while (running && !ss.isClosed()) {
                        try {
                            Socket client = ss.accept();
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
        List<String> candidates = detectCandidateLocalIps();
        String ip = candidates.get(0);
        JSObject res = new JSObject();
        res.put("running", running);
        res.put("ip", ip);
        res.put("port", activePort);
        res.put("url", "http://" + ip + ":" + activePort);
        JSArray candidateUrls = new JSArray();
        for (String candIp : candidates) {
            candidateUrls.put("http://" + candIp + ":" + activePort);
        }
        res.put("candidateUrls", candidateUrls);
        res.put("filesCount", files.size());

        JSArray list = new JSArray();
        for (RelayEntry entry : files.values()) {
            JSObject item = new JSObject();
            item.put("id", entry.id);
            item.put("name", entry.name);
            item.put("size", entry.size);
            item.put("sha256", entry.sha256);
            list.put(item);
        }
        res.put("files", list);
        return res;
    }

    private void handleClient(Socket socket) {
        try (Socket s = socket;
             BufferedReader reader = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.UTF_8));
             OutputStream out = s.getOutputStream()) {

            s.setSoTimeout(30_000);
            String requestLine = reader.readLine();
            if (requestLine == null || requestLine.isEmpty()) return;

            String[] parts = requestLine.split(" ");
            if (parts.length < 2) return;
            String method = parts[0];
            String rawPath = parts[1];
            int qIdx = rawPath.indexOf('?');
            String path = qIdx >= 0 ? rawPath.substring(0, qIdx) : rawPath;

            String rangeHeader = null;
            String line;
            while ((line = reader.readLine()) != null && !line.isEmpty()) {
                if (line.toLowerCase(java.util.Locale.ROOT).startsWith("range:")) {
                    rangeHeader = line.substring(6).trim();
                }
            }

            if ("OPTIONS".equalsIgnoreCase(method)) {
                String hdr = "HTTP/1.1 204 No Content\r\n"
                    + "Access-Control-Allow-Origin: *\r\n"
                    + "Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n"
                    + "Connection: close\r\n\r\n";
                out.write(hdr.getBytes(StandardCharsets.US_ASCII));
                out.flush();
                return;
            }

            if (!"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method)) {
                sendSimpleText(out, 405, "Method Not Allowed", "Méthode non autorisée");
                return;
            }

            if ("/api/relay/status".equals(path)) {
                byte[] body = buildStatusPayload().toString().getBytes(StandardCharsets.UTF_8);
                String headers = "HTTP/1.1 200 OK\r\n"
                    + "Content-Type: application/json; charset=utf-8\r\n"
                    + "Access-Control-Allow-Origin: *\r\n"
                    + "Content-Length: " + body.length + "\r\n"
                    + "Cache-Control: no-store\r\n"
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
                String id = path.substring("/download/".length());
                RelayEntry entry = files.get(id);
                if (entry == null || !entry.diskFile.exists()) {
                    sendSimpleText(out, 404, "Not Found", "Fichier introuvable sur ce Hub Relais.");
                    return;
                }
                streamFileWithRange(out, entry, rangeHeader, "HEAD".equalsIgnoreCase(method));
                return;
            }

            sendSimpleText(out, 404, "Not Found", "Page introuvable");
        } catch (Exception ignored) {
            // Client disconnected mid-transfer
        }
    }

    private void sendLandingHtml(OutputStream out, boolean headOnly) throws IOException {
        StringBuilder rows = new StringBuilder();
        for (RelayEntry entry : files.values()) {
            rows.append("<div style='background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:14px;margin-bottom:12px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;'>")
                .append("<div><div style='font-weight:700;font-size:15px;color:#0f172a;word-break:break-all;'>")
                .append(escapeHtml(entry.name))
                .append("</div><div style='font-size:12px;color:#64748b;margin-top:4px;'>")
                .append(formatBytes(entry.size))
                .append(" · SHA-256 : <code>")
                .append(escapeHtml(entry.sha256.substring(0, Math.min(12, entry.sha256.length()))))
                .append("</code></div></div>")
                .append("<a href='/download/")
                .append(escapeHtml(entry.id))
                .append("' style='background:#059669;color:#fff;text-decoration:none;padding:10px 16px;border-radius:8px;font-weight:700;font-size:13px;'>Télécharger</a>")
                .append("</div>");
        }
        if (files.isEmpty()) {
            rows.append("<div style='background:#fff;border:1px dashed #cbd5e1;border-radius:12px;padding:18px;text-align:center;color:#475569;font-size:13px;'>")
                .append("Aucun fichier n’a encore été sélectionné sur le téléphone Hôte.<br/>Ajoutez des fichiers depuis l’application ClassMesh P2P du premier téléphone puis appuyez sur « Actualiser la liste ».")
                .append("</div>");
        }

        String html = "<!doctype html><html lang='fr'><head><meta charset='utf-8'/>"
            + "<meta name='viewport' content='width=device-width,initial-scale=1'/>"
            + "<title>ClassMesh P2P — Partage local Android</title></head>"
            + "<body style='margin:0;background:#f8fafc;font-family:system-ui,-apple-system,sans-serif;padding:20px;max-width:680px;margin-inline:auto;'>"
            + "<div style='margin-bottom:18px;display:flex;justify-content:space-between;align-items:flex-end;gap:12px;flex-wrap:wrap;'>"
            + "<div><span style='background:#d1fae5;color:#065f46;font-size:12px;font-weight:700;padding:4px 10px;border-radius:6px;'>ClassMesh P2P · Wi-Fi éphémère 100 % hors-ligne</span>"
            + "<h1 style='margin:10px 0 4px;font-size:22px;color:#0f172a;'>Fichiers partagés sur ce téléphone</h1>"
            + "<p style='margin:0;font-size:13px;color:#475569;'>Téléchargement direct en 1 clic avec vérification SHA-256, sans internet.</p></div>"
            + "<button type='button' onclick='location.reload()' style='background:#2563eb;color:#fff;border:0;padding:10px 14px;border-radius:8px;font-weight:700;font-size:13px;cursor:pointer;'>Actualiser la liste</button>"
            + "</div>"
            + rows
            + "</body></html>";

        byte[] body = html.getBytes(StandardCharsets.UTF_8);
        String headers = "HTTP/1.1 200 OK\r\n"
            + "Content-Type: text/html; charset=utf-8\r\n"
            + "Access-Control-Allow-Origin: *\r\n"
            + "Content-Length: " + body.length + "\r\n"
            + "Cache-Control: no-store\r\n"
            + "Connection: close\r\n\r\n";
        out.write(headers.getBytes(StandardCharsets.US_ASCII));
        if (!headOnly) {
            out.write(body);
        }
        out.flush();
    }

    private void streamFileWithRange(OutputStream out, RelayEntry entry, String rangeHeader, boolean headOnly)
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
                    return;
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
        hdr.append("X-SHA256: ").append(entry.sha256).append("\r\n");
        hdr.append("Content-Length: ").append(contentLength).append("\r\n");
        if (isPartial) {
            hdr.append("Content-Range: bytes ").append(start).append("-").append(end).append("/").append(fileSize).append("\r\n");
        }
        hdr.append("Cache-Control: no-store\r\n");
        hdr.append("Connection: close\r\n\r\n");
        out.write(hdr.toString().getBytes(StandardCharsets.US_ASCII));

        if (!headOnly && contentLength > 0) {
            try (RandomAccessFile raf = new RandomAccessFile(entry.diskFile, "r")) {
                raf.seek(start);
                byte[] buffer = new byte[64 * 1024];
                long remaining = contentLength;
                while (remaining > 0) {
                    int toRead = (int) Math.min(buffer.length, remaining);
                    int read = raf.read(buffer, 0, toRead);
                    if (read == -1) break;
                    out.write(buffer, 0, read);
                    remaining -= read;
                }
            }
        }
        out.flush();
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
            if (entry.diskFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                entry.diskFile.delete();
            }
        }
        files.clear();
    }

    @Override
    protected void handleOnDestroy() {
        shutdownServerAndCleanCache();
        super.handleOnDestroy();
    }
}
