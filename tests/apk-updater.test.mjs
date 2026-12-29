import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const root = process.cwd();
const readText = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('AndroidManifest configures OAuth deep link, camera, in-place updater permission, and HTTPS-only security', () => {
  const manifest = readText('android/app/src/main/AndroidManifest.xml');
  assert.match(manifest, /android:allowBackup="false"/);
  assert.match(manifest, /android:usesCleartextTraffic="false"/);
  assert.match(manifest, /android\.permission\.CAMERA/);
  assert.match(manifest, /android\.permission\.REQUEST_INSTALL_PACKAGES/);
  assert.match(manifest, /android:scheme="com\.simats\.crispr26"/);
  assert.match(manifest, /android:pathPrefix="\/callback"/);
});

test('AppUpdaterPlugin enforces trusted HTTPS allowlist, redirect validation, SHA-256, archive package/version/cert checks, and cleanup', () => {
  const java = readText('android/app/src/main/java/com/simats/crispr26/AppUpdaterPlugin.java');
  assert.match(java, /ALLOWED_HOSTS/);
  assert.match(java, /"github\.com"/);
  assert.match(java, /"synorahackathon\.netlify\.app"/);
  assert.match(java, /setInstanceFollowRedirects\(false\)/);
  assert.match(java, /if \(!isAllowedHttpsUrl\(nextUrl\)\)/);
  assert.match(java, /MessageDigest\.getInstance\("SHA-256"\)/);
  assert.match(java, /if \(!cleanExpectedSha\.matches\("\^\[0-9a-f\]\{64\}\$"\)\)/);
  assert.match(java, /hasApkZipMagic/);
  assert.match(java, /getPackageArchiveInfo/);
  assert.match(java, /extractCertFingerprints/);
  assert.match(java, /archiveCode <= installedCode/);
  assert.match(java, /ClipData\.newRawUri/);
  assert.match(java, /executor\.shutdownNow\(\)/);
  assert.match(java, /ACTION_MANAGE_UNKNOWN_APP_SOURCES/);
  assert.match(java, /application\/vnd\.android\.package-archive/);
  assert.match(java, /FLAG_GRANT_READ_URI_PERMISSION/);

  const mainActivity = readText('android/app/src/main/java/com/simats/crispr26/MainActivity.java');
  assert.match(mainActivity, /registerPlugin\(AppUpdaterPlugin\.class\)/);
});

test('version.json manifest, Netlify headers, CSP, UpdateBanner guards, and release APK SHA-256 match', () => {
  const manifest = JSON.parse(readText('public/version.json'));
  assert.ok(Number.isInteger(manifest.versionCode) && manifest.versionCode >= 1);
  assert.match(manifest.versionName, /^\d+\.\d+\.\d+$/);
  assert.match(manifest.apkUrl, /^https:\/\/github\.com\/kandukurijagan1\/synora-26\/releases\/latest\/download\/crispr26\.apk$/);
  assert.match(manifest.sha256, /^[0-9a-f]{64}$/);

  const localApk = path.join(root, 'release', 'crispr26.apk');
  if (fs.existsSync(localApk)) {
    const actualSha = crypto.createHash('sha256').update(fs.readFileSync(localApk)).digest('hex');
    assert.equal(actualSha, manifest.sha256, 'public/version.json sha256 does not match release/crispr26.apk!');
  }

  const netlify = readText('netlify.toml');
  assert.match(netlify, /for = "\/version\.json"/);
  assert.match(netlify, /https:\/\/synorahackathon\.netlify\.app/);

  const headers = readText('public/_headers');
  assert.match(headers, /\/version\.json/);
  assert.match(headers, /https:\/\/synorahackathon\.netlify\.app/);

  const idx = readText('index.html');
  assert.match(idx, /https:\/\/synorahackathon\.netlify\.app/);

  const app = readText('src/App.tsx');
  assert.match(app, /<UpdateBanner \/>/);
  assert.match(app, /<PullToRefresh \/>/);

  const styles = readText('android/app/src/main/res/values/styles.xml');
  assert.match(styles, /windowNoTitle">true/);
  assert.match(styles, /windowActionBar">false/);

  const native = readText('src/utils/nativeApp.ts');
  assert.match(native, /!\/?\^\[0-9a-f\]\{64\}\$\/\.test\(sha256\)/);
  assert.match(native, /export const NATIVE_OAUTH_VIEW_KEY = 'synora_native_oauth_view'/);
  assert.match(native, /return NATIVE_OAUTH_REDIRECT_URL;/);
  assert.doesNotMatch(native, /return `\$\{NATIVE_OAUTH_REDIRECT_URL\}\?view=/);
  assert.match(native, /toolbarColor:\s*'#090514'/);
  assert.match(native, /if \(code === lastHandledCode\) return;/);

  const banner = readText('src/components/common/UpdateBanner.tsx');
  assert.match(banner, /downloadAndInstallApkUpdate/);
  assert.match(banner, /retryInstallCachedUpdate/);
  assert.match(banner, /openInstallUnknownAppsSettings/);
  assert.match(banner, /remoteRef\.current/);
  assert.match(banner, /updateInFlightRef\.current/);
  assert.match(banner, /\}, \[runCheck\]\);/);

  const releaseScript = readText('scripts/build-apk-release.mjs');
  assert.match(releaseScript, /apksigner\.bat/);
  assert.match(releaseScript, /aapt2\.exe/);

  const gitignore = readText('.gitignore');
  assert.match(gitignore, /android\/keystore\.properties/);
  assert.match(gitignore, /android\/app\/\*\.jks/);
  assert.match(gitignore, /release\/\*\.apk/);
});
