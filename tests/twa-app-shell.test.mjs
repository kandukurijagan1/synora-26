import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('Digital Asset Links file matches com.simats.crispr26 release certificate and Netlify serves it without SPA rewrite', () => {
  const assetlinks = JSON.parse(read('public/.well-known/assetlinks.json'));
  assert.ok(Array.isArray(assetlinks) && assetlinks.length >= 1);
  const entry = assetlinks[0];
  assert.ok(entry.relation.includes('delegate_permission/common.handle_all_urls'));
  assert.equal(entry.target.namespace, 'android_app');
  assert.equal(entry.target.package_name, 'com.simats.crispr26');
  assert.match(
    entry.target.sha256_cert_fingerprints[0],
    /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/
  );
  assert.equal(
    entry.target.sha256_cert_fingerprints[0],
    'D9:56:BF:5E:F4:81:1D:E1:19:C6:2F:C9:DE:E4:77:37:71:39:F6:6D:8D:9C:26:78:2F:BC:E9:44:3E:B7:83:61'
  );

  const redirects = read('public/_redirects');
  assert.match(redirects, /^\/\.well-known\/assetlinks\.json\s+\/\.well-known\/assetlinks\.json\s+200/m);
  assert.ok(
    redirects.indexOf('/.well-known/assetlinks.json') < redirects.indexOf('/*'),
    'assetlinks.json rule must precede SPA catch-all'
  );

  const headers = read('public/_headers');
  assert.match(headers, /\/\.well-known\/assetlinks\.json[\s\S]*Content-Type:\s*application\/json/);

  const netlify = read('netlify.toml');
  assert.match(netlify, /from = "\/\.well-known\/assetlinks\.json"/);
  assert.match(netlify, /for = "\/\.well-known\/assetlinks\.json"[\s\S]*Content-Type = "application\/json"/);
});

test('TWA AndroidManifest, CrisprTwaActivity, and Gradle preserve package identity and upgrade compatibility', () => {
  const manifest = read('android/app/src/main/AndroidManifest.xml');
  assert.match(manifest, /android:name="\.CrisprTwaActivity"/);
  assert.match(manifest, /android\.intent\.category\.LAUNCHER/);
  assert.match(manifest, /android:autoVerify="true"/);
  assert.match(manifest, /asset_statements/);
  assert.match(manifest, /SPLASH_IMAGE_DRAWABLE/);
  assert.match(manifest, /FALLBACK_STRATEGY/);
  assert.match(manifest, /android:usesCleartextTraffic="false"/);
  assert.match(manifest, /android:allowBackup="false"/);

  const twaJava = read('android/app/src/main/java/com/simats/crispr26/CrisprTwaActivity.java');
  assert.match(twaJava, /extends LauncherActivity/);
  assert.match(twaJava, /setAppearanceLightStatusBars\(false\)/);

  const strings = read('android/app/src/main/res/values/strings.xml');
  assert.match(strings, /https:\/\/synorahackathon\.netlify\.app\/\?app=1/);
  assert.match(strings, /synorahackathon\.netlify\.app/);

  const gradle = read('android/app/build.gradle');
  assert.match(gradle, /applicationId "com\.simats\.crispr26"/);
  assert.match(gradle, /androidbrowserhelper:2\.5\.0/);
});

test('PWA manifest, SW v7, and presentation-only app shell UI are wired cleanly', () => {
  const pwa = JSON.parse(read('public/manifest.webmanifest'));
  assert.equal(pwa.start_url, '/?app=1');
  assert.equal(pwa.scope, '/');
  assert.equal(pwa.display, 'standalone');
  assert.equal(pwa.theme_color, '#090514');

  const sw = read('public/sw.js');
  assert.match(sw, /crispr26-pwa-v7/);
  assert.match(sw, /\/\.well-known\//);
  assert.match(sw, /SKIP_WAITING/);
  assert.match(sw, /firebaseapp\.com/);
  assert.match(sw, /identitytoolkit|googleapis\.com/);

  const appContext = read('src/utils/appContext.ts');
  assert.match(appContext, /android-app:\/\/com\.simats\.crispr26/);
  assert.match(appContext, /display-mode:\s*standalone/);

  const app = read('src/App.tsx');
  assert.match(app, /<AppSplash/);
  assert.match(app, /<NetworkStatusBar/);
  assert.match(app, /<WebUpdateToast/);
  assert.match(app, /<AppHeader/);
  assert.match(app, /<AppBottomNav/);
});
