package com.simats.crispr26;

import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "AppUpdater")
public class AppUpdaterPlugin extends Plugin {
    private static final int MAX_REDIRECTS = 5;
    private static final int CONNECT_TIMEOUT_MS = 20000;
    private static final int READ_TIMEOUT_MS = 60000;
    private static final long MAX_APK_BYTES = 120L * 1024L * 1024L; // 120 MB safety cap
    private static final String UPDATES_DIR = "updates";

    private static final Set<String> ALLOWED_HOSTS = new HashSet<>(Arrays.asList(
            "github.com",
            "objects.githubusercontent.com",
            "release-assets.githubusercontent.com",
            "synorahackathon.netlify.app",
            "kkxhnsqtigeqgcbljniu.supabase.co"
    ));

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean downloadRunning = new AtomicBoolean(false);

    @Override
    protected void handleOnDestroy() {
        executor.shutdownNow();
        super.handleOnDestroy();
    }

    private static boolean isAllowedHttpsUrl(URL url) {
        if (url == null) return false;
        if (!"https".equalsIgnoreCase(url.getProtocol())) return false;
        String host = url.getHost() == null ? "" : url.getHost().toLowerCase(Locale.ROOT);
        return ALLOWED_HOSTS.contains(host);
    }

    private static String sanitizeFileName(String raw) {
        String cleaned = (raw == null ? "crispr26-update.apk" : raw)
                .replaceAll("[^a-zA-Z0-9._-]", "_");
        if (!cleaned.toLowerCase(Locale.ROOT).endsWith(".apk")) {
            cleaned = cleaned + ".apk";
        }
        if (cleaned.length() > 80) {
            cleaned = "crispr26-update.apk";
        }
        return cleaned;
    }

    private static String bytesToHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format(Locale.ROOT, "%02x", b));
        }
        return sb.toString();
    }

    private static boolean hasApkZipMagic(File file) {
        if (!file.exists() || file.length() < 4) return false;
        try (FileInputStream fis = new FileInputStream(file)) {
            byte[] header = new byte[4];
            if (fis.read(header) != 4) return false;
            return header[0] == 0x50 && header[1] == 0x4b && (header[2] == 0x03 || header[2] == 0x05 || header[2] == 0x07);
        } catch (Exception e) {
            return false;
        }
    }

    private static long getLongVersionCodeCompat(PackageInfo info) {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? info.getLongVersionCode()
                : info.versionCode;
    }

    @SuppressWarnings("deprecation")
    private static Set<String> extractCertFingerprints(PackageInfo info) {
        Set<String> fps = new HashSet<>();
        if (info == null) return fps;
        try {
            Signature[] sigs = null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && info.signingInfo != null) {
                sigs = info.signingInfo.hasMultipleSigners()
                        ? info.signingInfo.getApkContentsSigners()
                        : info.signingInfo.getSigningCertificateHistory();
            } else {
                sigs = info.signatures;
            }
            if (sigs == null) return fps;
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            for (Signature sig : sigs) {
                if (sig != null) {
                    fps.add(bytesToHex(md.digest(sig.toByteArray())));
                    md.reset();
                }
            }
        } catch (Exception ignored) {}
        return fps;
    }

    /**
     * Verifies the downloaded APK is valid for a safe in-place upgrade BEFORE
     * handing it to Android's Package Installer (same packageId, strictly newer
     * versionCode, and matching signing certificate).
     */
    @SuppressWarnings("deprecation")
    private void verifyArchiveReadyForUpgrade(File apkFile) throws Exception {
        PackageManager pm = getContext().getPackageManager();
        int sigFlag = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? PackageManager.GET_SIGNING_CERTIFICATES
                : PackageManager.GET_SIGNATURES;

        PackageInfo installed = pm.getPackageInfo(getContext().getPackageName(), sigFlag);
        PackageInfo archive = pm.getPackageArchiveInfo(apkFile.getAbsolutePath(), sigFlag);

        if (archive == null || archive.packageName == null) {
            throw new IllegalStateException("Downloaded APK could not be parsed by Android.");
        }
        if (!getContext().getPackageName().equals(archive.packageName)) {
            throw new SecurityException("Update APK package name does not match this app.");
        }
        long installedCode = getLongVersionCodeCompat(installed);
        long archiveCode = getLongVersionCodeCompat(archive);
        if (archiveCode <= installedCode) {
            throw new IllegalStateException(
                    "Update APK version (" + archiveCode + ") is not newer than installed (" + installedCode + ")."
            );
        }

        Set<String> installedCerts = extractCertFingerprints(installed);
        Set<String> archiveCerts = extractCertFingerprints(archive);
        if (!installedCerts.isEmpty() && !archiveCerts.isEmpty()) {
            boolean matches = false;
            for (String fp : archiveCerts) {
                if (installedCerts.contains(fp)) {
                    matches = true;
                    break;
                }
            }
            if (!matches) {
                throw new SecurityException(
                        "Update APK signature does not match the installed app. Rebuild with the same release keystore to update in-place."
                );
            }
        }
    }

    private File getUpdatesDir() {
        File dir = new File(getContext().getCacheDir(), UPDATES_DIR);
        if (!dir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
        }
        return dir;
    }

    private void cleanupOldApks(File keepFile) {
        File dir = getUpdatesDir();
        File[] files = dir.listFiles();
        if (files == null) return;
        for (File f : files) {
            if (keepFile == null || !f.getAbsolutePath().equals(keepFile.getAbsolutePath())) {
                //noinspection ResultOfMethodCallIgnored
                f.delete();
            }
        }
    }

    private void moveOrCopyFile(File src, File dst) throws Exception {
        if (dst.exists()) {
            //noinspection ResultOfMethodCallIgnored
            dst.delete();
        }
        if (src.renameTo(dst)) return;
        try (FileInputStream in = new FileInputStream(src);
             FileOutputStream out = new FileOutputStream(dst)) {
            byte[] buf = new byte[16384];
            int len;
            while ((len = in.read(buf)) > 0) {
                out.write(buf, 0, len);
            }
            out.flush();
        }
        //noinspection ResultOfMethodCallIgnored
        src.delete();
    }

    private void launchPackageInstaller(File apkFile) {
        Uri apkUri = FileProvider.getUriForFile(
                getContext(),
                getContext().getPackageName() + ".fileprovider",
                apkFile
        );
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(apkUri, "application/vnd.android.package-archive");
        intent.setClipData(ClipData.newRawUri("APK Update", apkUri));
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(intent);
    }

    private boolean canInstallPackagesInternal() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            return getContext().getPackageManager().canRequestPackageInstalls();
        }
        return true;
    }

    @PluginMethod
    public void getAppVersion(PluginCall call) {
        try {
            PackageManager pm = getContext().getPackageManager();
            PackageInfo pInfo = pm.getPackageInfo(getContext().getPackageName(), 0);
            JSObject ret = new JSObject();
            ret.put("versionCode", getLongVersionCodeCompat(pInfo));
            ret.put("versionName", pInfo.versionName != null ? pInfo.versionName : "1.0.0");
            ret.put("packageName", getContext().getPackageName());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Could not read app version: " + e.getMessage());
        }
    }

    @PluginMethod
    public void canInstallPackages(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("allowed", canInstallPackagesInternal());
        call.resolve(ret);
    }

    @PluginMethod
    public void openInstallPermissionSettings(PluginCall call) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Intent intent = new Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + getContext().getPackageName())
                );
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
            }
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not open Install unknown apps settings: " + e.getMessage());
        }
    }

    @PluginMethod
    public void installCachedApk(PluginCall call) {
        String fileName = sanitizeFileName(call.getString("fileName", "crispr26-update.apk"));
        File apkFile = new File(getUpdatesDir(), fileName);
        if (!apkFile.exists() || !hasApkZipMagic(apkFile)) {
            call.reject("Cached update APK not found or invalid. Please download again.");
            return;
        }
        try {
            verifyArchiveReadyForUpgrade(apkFile);
        } catch (Exception e) {
            //noinspection ResultOfMethodCallIgnored
            apkFile.delete();
            call.reject(e.getMessage() != null ? e.getMessage() : "Cached APK failed verification.");
            return;
        }
        if (!canInstallPackagesInternal()) {
            JSObject ret = new JSObject();
            ret.put("needsPermission", true);
            ret.put("startedInstaller", false);
            call.resolve(ret);
            return;
        }
        try {
            launchPackageInstaller(apkFile);
            JSObject ret = new JSObject();
            ret.put("needsPermission", false);
            ret.put("startedInstaller", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Could not launch Android installer: " + e.getMessage());
        }
    }

    @PluginMethod
    public void downloadAndInstallApk(PluginCall call) {
        String urlStr = call.getString("url", "");
        String expectedSha = call.getString("sha256", "");
        String cleanExpectedSha = expectedSha == null ? "" : expectedSha.trim().toLowerCase(Locale.ROOT);
        String fileName = sanitizeFileName(call.getString("fileName", "crispr26-update.apk"));

        if (urlStr == null || urlStr.trim().isEmpty()) {
            call.reject("Missing update APK URL.");
            return;
        }
        if (!cleanExpectedSha.matches("^[0-9a-f]{64}$")) {
            call.reject("Update manifest is missing a valid SHA-256 checksum.");
            return;
        }

        if (!downloadRunning.compareAndSet(false, true)) {
            call.reject("An update download is already in progress.");
            return;
        }

        executor.execute(() -> {
            HttpURLConnection conn = null;
            File tempFile = new File(getUpdatesDir(), fileName + ".part");
            File targetFile = new File(getUpdatesDir(), fileName);
            try {
                URL currentUrl = new URL(urlStr.trim());
                if (!isAllowedHttpsUrl(currentUrl)) {
                    throw new SecurityException("Update URL host is not in the trusted HTTPS allowlist.");
                }

                // Follow redirects manually and validate HTTPS + allowlist on EVERY hop
                int redirects = 0;
                while (true) {
                    conn = (HttpURLConnection) currentUrl.openConnection();
                    conn.setInstanceFollowRedirects(false);
                    conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
                    conn.setReadTimeout(READ_TIMEOUT_MS);
                    conn.setRequestProperty("User-Agent", "CRISPR26-Android-Updater/1.0");
                    int code = conn.getResponseCode();
                    if (code == HttpURLConnection.HTTP_MOVED_PERM
                            || code == HttpURLConnection.HTTP_MOVED_TEMP
                            || code == HttpURLConnection.HTTP_SEE_OTHER
                            || code == 307
                            || code == 308) {
                        if (++redirects > MAX_REDIRECTS) {
                            throw new IllegalStateException("Too many redirects downloading update.");
                        }
                        String location = conn.getHeaderField("Location");
                        conn.disconnect();
                        conn = null;
                        if (location == null || location.trim().isEmpty()) {
                            throw new IllegalStateException("Redirect missing Location header.");
                        }
                        URL nextUrl = new URL(currentUrl, location.trim());
                        if (!isAllowedHttpsUrl(nextUrl)) {
                            throw new SecurityException("Redirected update URL host is not allowed.");
                        }
                        currentUrl = nextUrl;
                        continue;
                    }
                    if (code < 200 || code >= 300) {
                        throw new IllegalStateException("Update server returned HTTP " + code);
                    }
                    break;
                }

                long totalBytes = conn.getContentLengthLong();
                if (totalBytes > MAX_APK_BYTES) {
                    throw new IllegalStateException("APK exceeds maximum safe size (120 MB).");
                }

                cleanupOldApks(null);
                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                long downloaded = 0L;
                long lastEmitAt = 0L;

                try (InputStream in = new BufferedInputStream(conn.getInputStream());
                     FileOutputStream out = new FileOutputStream(tempFile)) {
                    byte[] buffer = new byte[16384];
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        downloaded += read;
                        if (downloaded > MAX_APK_BYTES) {
                            throw new IllegalStateException("APK download exceeded maximum safe size.");
                        }
                        out.write(buffer, 0, read);
                        digest.update(buffer, 0, read);

                        long now = System.currentTimeMillis();
                        if (now - lastEmitAt >= 120 || (totalBytes > 0 && downloaded >= totalBytes)) {
                            lastEmitAt = now;
                            JSObject progress = new JSObject();
                            progress.put("downloadedBytes", downloaded);
                            progress.put("totalBytes", Math.max(totalBytes, 0));
                            int pct = totalBytes > 0 ? (int) Math.min(100, (downloaded * 100L) / totalBytes) : -1;
                            progress.put("percent", pct);
                            progress.put("phase", "downloading");
                            notifyListeners("downloadProgress", progress);
                        }
                    }
                    out.flush();
                }

                if (!hasApkZipMagic(tempFile)) {
                    throw new IllegalStateException("Downloaded file is not a valid Android APK package.");
                }

                String actualSha = bytesToHex(digest.digest());
                if (!actualSha.equals(cleanExpectedSha)) {
                    throw new SecurityException("Update integrity check failed (SHA-256 mismatch).");
                }

                moveOrCopyFile(tempFile, targetFile);
                verifyArchiveReadyForUpgrade(targetFile);

                JSObject verifyEvt = new JSObject();
                verifyEvt.put("downloadedBytes", downloaded);
                verifyEvt.put("totalBytes", downloaded);
                verifyEvt.put("percent", 100);
                verifyEvt.put("phase", "verified");
                notifyListeners("downloadProgress", verifyEvt);

                boolean allowed = canInstallPackagesInternal();
                JSObject ret = new JSObject();
                ret.put("fileName", fileName);
                ret.put("sha256", actualSha);
                ret.put("bytes", downloaded);

                if (!allowed) {
                    ret.put("needsPermission", true);
                    ret.put("startedInstaller", false);
                    call.resolve(ret);
                    return;
                }

                launchPackageInstaller(targetFile);
                ret.put("needsPermission", false);
                ret.put("startedInstaller", true);
                call.resolve(ret);
            } catch (Exception e) {
                if (tempFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    tempFile.delete();
                }
                if (targetFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    targetFile.delete();
                }
                call.reject(e.getMessage() != null ? e.getMessage() : "Update download failed.");
            } finally {
                if (conn != null) conn.disconnect();
                downloadRunning.set(false);
            }
        });
    }
}
