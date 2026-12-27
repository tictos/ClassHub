package org.classmesh.p2p;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.MediaScannerConnection;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.webkit.CookieManager;
import android.webkit.URLUtil;
import android.widget.Toast;

import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Direct Wi-Fi-bound Android Downloader saving resources straight into the phone's
 * public Downloads / Téléchargements folder (MediaStore.Downloads on API 29+,
 * Environment.DIRECTORY_DOWNLOADS on API 24-28).
 *
 * Replaces external DownloadManager delegation on offline classroom LANs so 4G/5G
 * default routing never causes hours-long hangs or "échec de téléchargement de stream".
 */
@CapacitorPlugin(
    name = "NativeDownload",
    permissions = {
        @Permission(
            alias = "legacyStorage",
            strings = { Manifest.permission.WRITE_EXTERNAL_STORAGE }
        )
    }
)
public class NativeDownloadPlugin extends Plugin {

    private static final String NOTIFICATION_CHANNEL_ID = "classmesh_downloads";
    private static final int STREAM_BUFFER_BYTES = 256 * 1024;
    private static final Pattern UTF8_FILENAME_PATTERN =
        Pattern.compile("filename\\*\\s*=\\s*(?:UTF-8|utf-8)''([^;\\r\\n]+)");
    private static final Pattern QUOTED_FILENAME_PATTERN =
        Pattern.compile("filename\\s*=\\s*\"([^\"]+)\"");
    private static final Pattern UNQUOTED_FILENAME_PATTERN =
        Pattern.compile("filename\\s*=\\s*([^;\\r\\n]+)");

    private static final ExecutorService DOWNLOAD_EXECUTOR = Executors.newCachedThreadPool();

    public interface DownloadCallbacks {
        void onProgress(long bytesReceived, long totalBytes, long speedBytesPerSec);
        void onCompleted(Uri savedUri, String finalName, long totalBytes, String actualSha256, boolean shaVerified);
        void onFailed(String errorMessage);
    }

    @PluginMethod
    public void downloadToDownloads(PluginCall call) {
        String url = call.getString("url", "");
        if (url == null || (!url.startsWith("http://") && !url.startsWith("https://"))) {
            call.reject("URL de téléchargement invalide.");
            return;
        }

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
            && getPermissionState("legacyStorage") != PermissionState.GRANTED) {
            requestPermissionForAlias("legacyStorage", call, "onLegacyStoragePermissionResult");
            return;
        }

        executePluginDownload(call);
    }

    @PermissionCallback
    private void onLegacyStoragePermissionResult(PluginCall call) {
        if (getPermissionState("legacyStorage") == PermissionState.GRANTED) {
            executePluginDownload(call);
        } else {
            call.reject("Autorisation de stockage refusée pour enregistrer dans Téléchargements.");
        }
    }

    private void executePluginDownload(PluginCall call) {
        String fileId = call.getString("fileId", "");
        String url = call.getString("url", "");
        String token = call.getString("token", "");
        String requestedName = call.getString("filename", "");
        String mimeType = call.getString("mimeType", "application/octet-stream");
        String expectedSha = call.getString("sha256", "");
        long expectedSize = 0L;
        Double sizeVal = call.getDouble("size", 0.0);
        if (sizeVal != null && sizeVal > 0) {
            expectedSize = sizeVal.longValue();
        }

        final Context appCtx = getContext().getApplicationContext();
        final String resolvedFileId = fileId != null ? fileId : "";

        performDirectDownloadToDownloads(
            appCtx,
            url,
            token,
            null,
            null,
            requestedName,
            mimeType,
            expectedSize,
            expectedSha,
            new DownloadCallbacks() {
                @Override
                public void onProgress(long bytesReceived, long totalBytes, long speedBytesPerSec) {
                    if (resolvedFileId.isEmpty()) return;
                    JSObject ev = new JSObject();
                    ev.put("fileId", resolvedFileId);
                    ev.put("bytesReceived", bytesReceived);
                    ev.put("totalBytes", totalBytes);
                    ev.put("speedBytesPerSec", speedBytesPerSec);
                    notifyListeners("downloadProgress", ev);
                }

                @Override
                public void onCompleted(
                    Uri savedUri,
                    String finalName,
                    long totalBytes,
                    String actualSha256,
                    boolean shaVerified
                ) {
                    showToast(appCtx, "Enregistré dans Téléchargements : " + finalName);
                    postCompletionNotification(appCtx, savedUri, finalName, mimeType);
                    JSObject res = new JSObject();
                    res.put("uri", savedUri != null ? savedUri.toString() : "");
                    res.put("filename", finalName);
                    res.put("size", totalBytes);
                    res.put("sha256", actualSha256);
                    res.put("shaVerified", shaVerified);
                    call.resolve(res);
                }

                @Override
                public void onFailed(String errorMessage) {
                    call.reject(errorMessage);
                }
            }
        );
    }

    /**
     * WebView DownloadListener fallback entry point: routes any HTML link / <a download> click
     * through the exact same Wi-Fi-bound downloader into Téléchargements (never external DownloadManager).
     */
    public static void startBackgroundWebViewDownload(
        Context context,
        String url,
        String userAgent,
        String contentDisposition,
        String mimeType,
        long contentLength
    ) {
        final Context appCtx = context.getApplicationContext();
        String fallbackName = parseFileName(null, contentDisposition, url, mimeType);
        showToast(appCtx, "Téléchargement démarré : " + fallbackName);

        performDirectDownloadToDownloads(
            appCtx,
            url,
            null,
            userAgent,
            contentDisposition,
            null,
            mimeType,
            contentLength > 0 ? contentLength : 0L,
            null,
            new DownloadCallbacks() {
                @Override
                public void onProgress(long bytesReceived, long totalBytes, long speedBytesPerSec) {
                    // Handled via completion notification
                }

                @Override
                public void onCompleted(
                    Uri savedUri,
                    String finalName,
                    long totalBytes,
                    String actualSha256,
                    boolean shaVerified
                ) {
                    showToast(appCtx, "Enregistré dans Téléchargements : " + finalName);
                    postCompletionNotification(appCtx, savedUri, finalName, mimeType);
                }

                @Override
                public void onFailed(String errorMessage) {
                    showToast(appCtx, "Échec du téléchargement : " + errorMessage);
                }
            }
        );
    }

    private static Network findActiveWifiNetwork(Context ctx) {
        Network bound = MainActivity.getBoundWifiNetwork();
        if (bound != null) return bound;

        try {
            ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return null;
            Network procBound = cm.getBoundNetworkForProcess();
            if (procBound != null) {
                NetworkCapabilities procCaps = cm.getNetworkCapabilities(procBound);
                if (procCaps != null && procCaps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
                    return procBound;
                }
            }
            for (Network net : cm.getAllNetworks()) {
                NetworkCapabilities caps = cm.getNetworkCapabilities(net);
                if (caps != null
                    && caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                    && !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
                    return net;
                }
            }
        } catch (Exception ignored) {
            // Fall back to default URL socket routing
        }
        return null;
    }

    private static HttpURLConnection openWifiBoundConnection(
        Context ctx,
        String rawUrl,
        String bearerToken,
        String userAgent
    ) throws IOException {
        String currentUrl = rawUrl;
        Network wifiNet = findActiveWifiNetwork(ctx);

        for (int redirect = 0; redirect < 4; redirect++) {
            URL url = new URL(currentUrl);
            HttpURLConnection conn = wifiNet != null
                ? (HttpURLConnection) wifiNet.openConnection(url)
                : (HttpURLConnection) url.openConnection();

            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(12_000);
            conn.setReadTimeout(45_000);
            conn.setRequestMethod("GET");
            conn.setRequestProperty("Accept-Encoding", "identity");
            conn.setRequestProperty("Connection", "close");

            if (bearerToken != null && !bearerToken.isEmpty()) {
                conn.setRequestProperty("Authorization", "Bearer " + bearerToken);
            }
            if (userAgent != null && !userAgent.isEmpty()) {
                conn.setRequestProperty("User-Agent", userAgent);
            }
            try {
                String cookies = CookieManager.getInstance().getCookie(currentUrl);
                if (cookies != null && !cookies.isEmpty()) {
                    conn.setRequestProperty("Cookie", cookies);
                }
            } catch (Exception ignored) {
                // CookieManager unavailable in background context
            }

            int status = conn.getResponseCode();
            if (status == HttpURLConnection.HTTP_MOVED_PERM
                || status == HttpURLConnection.HTTP_MOVED_TEMP
                || status == HttpURLConnection.HTTP_SEE_OTHER
                || status == 307
                || status == 308) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null || location.isEmpty()) {
                    throw new IOException("Redirection HTTP invalide (" + status + ").");
                }
                currentUrl = new URL(url, location).toString();
                continue;
            }
            return conn;
        }
        throw new IOException("Trop de redirections HTTP.");
    }

    public static void performDirectDownloadToDownloads(
        Context appCtx,
        String sourceUrl,
        String bearerToken,
        String userAgent,
        String initialDisposition,
        String requestedName,
        String requestedMime,
        long expectedSize,
        String expectedSha,
        DownloadCallbacks callbacks
    ) {
        DOWNLOAD_EXECUTOR.execute(() -> {
            HttpURLConnection conn = null;
            Uri mediaStoreUri = null;
            File legacyTargetFile = null;
            boolean transferCompleted = false;

            try {
                conn = openWifiBoundConnection(appCtx, sourceUrl, bearerToken, userAgent);
                int status = conn.getResponseCode();
                if (status < 200 || status >= 300) {
                    callbacks.onFailed("Réponse serveur HTTP " + status + " lors du téléchargement.");
                    return;
                }

                String serverDisposition = conn.getHeaderField("Content-Disposition");
                if (serverDisposition == null || serverDisposition.trim().isEmpty()) {
                    serverDisposition = initialDisposition;
                }
                String serverMime = conn.getContentType();
                String effectiveMime = resolveEffectiveMime(requestedMime, serverMime);
                String finalName = parseFileName(requestedName, serverDisposition, sourceUrl, effectiveMime);

                long contentLength = conn.getContentLengthLong();
                long totalExpected = contentLength > 0 ? contentLength : Math.max(0L, expectedSize);

                OutputStream targetOut;
                ContentResolver cr = appCtx.getContentResolver();

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Downloads.DISPLAY_NAME, finalName);
                    values.put(MediaStore.Downloads.MIME_TYPE, effectiveMime);
                    values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                    values.put(MediaStore.Downloads.IS_PENDING, 1);

                    mediaStoreUri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (mediaStoreUri == null) {
                        callbacks.onFailed("Impossible de créer le fichier dans Téléchargements.");
                        return;
                    }
                    targetOut = cr.openOutputStream(mediaStoreUri);
                    if (targetOut == null) {
                        callbacks.onFailed("Flux d’écriture MediaStore indisponible.");
                        return;
                    }
                } else {
                    File downloadsDir = Environment.getExternalStoragePublicDirectory(
                        Environment.DIRECTORY_DOWNLOADS
                    );
                    if (!downloadsDir.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        downloadsDir.mkdirs();
                    }
                    legacyTargetFile = resolveUniqueLegacyFile(downloadsDir, finalName);
                    finalName = legacyTargetFile.getName();
                    targetOut = new FileOutputStream(legacyTargetFile);
                }

                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                long startedAtMs = System.currentTimeMillis();
                long lastEmitAtMs = startedAtMs;
                long received = 0L;
                byte[] buffer = new byte[STREAM_BUFFER_BYTES];

                try (InputStream in = new BufferedInputStream(conn.getInputStream());
                     OutputStream out = targetOut) {
                    int n;
                    while ((n = in.read(buffer)) != -1) {
                        out.write(buffer, 0, n);
                        digest.update(buffer, 0, n);
                        received += n;

                        long now = System.currentTimeMillis();
                        if (now - lastEmitAtMs >= 160) {
                            lastEmitAtMs = now;
                            long elapsedMs = Math.max(50L, now - startedAtMs);
                            long speed = (received * 1000L) / elapsedMs;
                            callbacks.onProgress(received, totalExpected > 0 ? totalExpected : received, speed);
                        }
                    }
                    out.flush();
                }

                if (contentLength > 0 && received < contentLength) {
                    throw new IOException(
                        "Téléchargement incomplet (" + received + " / " + contentLength + " octets)."
                    );
                }

                StringBuilder hex = new StringBuilder();
                for (byte b : digest.digest()) {
                    hex.append(String.format("%02x", b));
                }
                String actualSha = hex.toString();

                boolean hasExpectedSha = expectedSha != null && expectedSha.trim().length() == 64;
                if (hasExpectedSha && !expectedSha.trim().equalsIgnoreCase(actualSha)) {
                    throw new IOException(
                        "Contrôle SHA-256 invalide : le fichier transféré est corrompu."
                    );
                }

                Uri finalUri;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && mediaStoreUri != null) {
                    ContentValues publishValues = new ContentValues();
                    publishValues.put(MediaStore.Downloads.IS_PENDING, 0);
                    cr.update(mediaStoreUri, publishValues, null, null);
                    finalUri = mediaStoreUri;
                } else {
                    MediaScannerConnection.scanFile(
                        appCtx,
                        new String[]{legacyTargetFile.getAbsolutePath()},
                        new String[]{effectiveMime},
                        null
                    );
                    try {
                        finalUri = FileProvider.getUriForFile(
                            appCtx,
                            appCtx.getPackageName() + ".fileprovider",
                            legacyTargetFile
                        );
                    } catch (Exception ignored) {
                        finalUri = Uri.fromFile(legacyTargetFile);
                    }
                }

                transferCompleted = true;
                long elapsedMs = Math.max(50L, System.currentTimeMillis() - startedAtMs);
                long finalSpeed = (received * 1000L) / elapsedMs;
                callbacks.onProgress(received, received, finalSpeed);
                callbacks.onCompleted(finalUri, finalName, received, actualSha, hasExpectedSha);
            } catch (Exception ex) {
                if (!transferCompleted) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && mediaStoreUri != null) {
                        try {
                            appCtx.getContentResolver().delete(mediaStoreUri, null, null);
                        } catch (Exception ignored) {
                            // Ignore cleanup error
                        }
                    }
                    if (legacyTargetFile != null && legacyTargetFile.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        legacyTargetFile.delete();
                    }
                }
                String msg = ex.getMessage();
                callbacks.onFailed(
                    (msg == null || msg.trim().isEmpty())
                        ? "Impossible de joindre le Hub sur le Wi-Fi local."
                        : msg
                );
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    private static String sanitizeFilename(String raw) {
        if (raw == null) return "";
        String cleaned = raw.replaceAll("[\\r\\n\"\\\\/:*?<>|]", "_").trim();
        if (cleaned.length() > 140) {
            cleaned = cleaned.substring(0, 140);
        }
        return cleaned;
    }

    static String parseFileName(
        String explicitName,
        String contentDisposition,
        String url,
        String mimeType
    ) {
        String safeExplicit = sanitizeFilename(explicitName);
        if (!safeExplicit.isEmpty()) {
            return safeExplicit;
        }

        if (contentDisposition != null && !contentDisposition.isEmpty()) {
            Matcher utf8 = UTF8_FILENAME_PATTERN.matcher(contentDisposition);
            if (utf8.find()) {
                try {
                    String decoded = URLDecoder.decode(utf8.group(1), StandardCharsets.UTF_8.name());
                    String safe = sanitizeFilename(decoded);
                    if (!safe.isEmpty()) return safe;
                } catch (Exception ignored) {
                    // Fallback below
                }
            }
            Matcher quoted = QUOTED_FILENAME_PATTERN.matcher(contentDisposition);
            if (quoted.find()) {
                String safe = sanitizeFilename(quoted.group(1));
                if (!safe.isEmpty()) return safe;
            }
            Matcher unquoted = UNQUOTED_FILENAME_PATTERN.matcher(contentDisposition);
            if (unquoted.find()) {
                String safe = sanitizeFilename(unquoted.group(1));
                if (!safe.isEmpty()) return safe;
            }
        }

        String guessed = URLUtil.guessFileName(url, contentDisposition, mimeType);
        String safeGuessed = sanitizeFilename(guessed);
        if (!safeGuessed.isEmpty() && !"stream".equalsIgnoreCase(safeGuessed) && !safeGuessed.startsWith("stream.")) {
            return safeGuessed;
        }
        return "ressource-classmesh-" + System.currentTimeMillis() + ".bin";
    }

    private static String resolveEffectiveMime(String requestedMime, String serverMime) {
        String cleanServer = serverMime != null ? serverMime.split(";")[0].trim() : "";
        if (!cleanServer.isEmpty() && !"application/octet-stream".equalsIgnoreCase(cleanServer)) {
            return cleanServer;
        }
        String cleanReq = requestedMime != null ? requestedMime.split(";")[0].trim() : "";
        if (!cleanReq.isEmpty()) {
            return cleanReq;
        }
        return "application/octet-stream";
    }

    private static File resolveUniqueLegacyFile(File dir, String desiredName) {
        File candidate = new File(dir, desiredName);
        if (!candidate.exists()) return candidate;

        int dot = desiredName.lastIndexOf('.');
        String stem = dot > 0 ? desiredName.substring(0, dot) : desiredName;
        String ext = dot > 0 ? desiredName.substring(dot) : "";
        for (int i = 1; i < 10_000; i++) {
            File next = new File(dir, stem + " (" + i + ")" + ext);
            if (!next.exists()) return next;
        }
        return new File(dir, stem + "-" + System.currentTimeMillis() + ext);
    }

    private static void showToast(Context ctx, String message) {
        new Handler(Looper.getMainLooper()).post(() ->
            Toast.makeText(ctx, message, Toast.LENGTH_SHORT).show()
        );
    }

    @SuppressWarnings("deprecation")
    private static void postCompletionNotification(
        Context ctx,
        Uri fileUri,
        String fileName,
        String mimeType
    ) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                return;
            }

            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                NotificationChannel channel = new NotificationChannel(
                    NOTIFICATION_CHANNEL_ID,
                    "Téléchargements ClassMesh P2P",
                    NotificationManager.IMPORTANCE_DEFAULT
                );
                channel.setDescription("Notifications des fichiers enregistrés dans Téléchargements");
                nm.createNotificationChannel(channel);
            }

            PendingIntent contentIntent = null;
            if (fileUri != null) {
                Intent viewIntent = new Intent(Intent.ACTION_VIEW);
                viewIntent.setDataAndType(
                    fileUri,
                    mimeType != null && !mimeType.isEmpty() ? mimeType : "*/*"
                );
                viewIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                int flags = PendingIntent.FLAG_UPDATE_CURRENT;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    flags |= PendingIntent.FLAG_IMMUTABLE;
                }
                contentIntent = PendingIntent.getActivity(ctx, fileName.hashCode(), viewIntent, flags);
            }

            Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(ctx, NOTIFICATION_CHANNEL_ID)
                : new Notification.Builder(ctx);

            builder
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle(fileName)
                .setContentText("Enregistré dans Téléchargements · Appuyez pour ouvrir")
                .setAutoCancel(true);

            if (contentIntent != null) {
                builder.setContentIntent(contentIntent);
            }

            nm.notify(Math.abs(fileName.hashCode()) + 1000, builder.build());
        } catch (Exception ignored) {
            // Notification is best-effort alongside live UI progress + Toast
        }
    }
}
