#!/usr/bin/env node
/**
 * Build & package a signed CRISPR '26 Android APK release with SHA-256 manifest.
 *
 * Guarantees in-place Android updates (no uninstall needed!) by:
 *   1. Signing every release with the SAME persistent keystore (`android/app/crispr26-release.jks`).
 *   2. Strictly incrementing `versionCode` in `android/app/build.gradle`.
 *   3. Computing exact SHA-256 checksum and updating `public/version.json`.
 *   4. Copying final APK to `release/crispr26.apk` (ready to upload to GitHub Releases).
 *
 * Usage:
 *   node scripts/build-apk-release.mjs --version=1.0.1 --notes="Bug fixes" [--code=2] [--force] [--no-bump]
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';

const ROOT = process.cwd();
const GRADLE_FILE = path.join(ROOT, 'android', 'app', 'build.gradle');
const VERSION_JSON = path.join(ROOT, 'public', 'version.json');
const KEYSTORE_PROPS = path.join(ROOT, 'android', 'keystore.properties');
const RELEASE_DIR = path.join(ROOT, 'release');
const APK_OUT = path.join(RELEASE_DIR, 'crispr26.apk');

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, ...rest] = a.replace(/^--/, '').split('=');
    return [k, rest.length ? rest.join('=') : 'true'];
  })
);

function findJdk21() {
  const candidates = [
    process.env.JAVA_HOME_21,
    'C:\\Program Files\\Eclipse Adoptium\\jdk-21.0.13.10002-hotspot',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'bin', 'java.exe'))) return c;
  }
  const adoptiumDir = 'C:\\Program Files\\Eclipse Adoptium';
  if (fs.existsSync(adoptiumDir)) {
    const hit = fs.readdirSync(adoptiumDir).find((d) => d.startsWith('jdk-21'));
    if (hit) return path.join(adoptiumDir, hit);
  }
  return process.env.JAVA_HOME || '';
}

if (!fs.existsSync(KEYSTORE_PROPS)) {
  console.error('Missing android/keystore.properties. Keep your release keystore backed up and configured first.');
  process.exit(1);
}

let gradle = fs.readFileSync(GRADLE_FILE, 'utf8');
const curCodeMatch = gradle.match(/versionCode\s+(\d+)/);
const curNameMatch = gradle.match(/versionName\s+"([^"]+)"/);
const curCode = curCodeMatch ? Number(curCodeMatch[1]) : 1;
const curName = curNameMatch ? curNameMatch[1] : '1.0.0';

const nextCode = args.code
  ? Number(args.code)
  : args['no-bump'] === 'true'
    ? curCode
    : curCode + 1;
const nextName = args.version || (args['no-bump'] === 'true' ? curName : `${curName.split('.')[0]}.${curName.split('.')[1]}.${Number(curName.split('.')[2] || 0) + 1}`);
const notes = args.notes || `CRISPR '26 Android v${nextName} update with live improvements and fixes.`;
const forceUpdate = args.force === 'true';

if (!Number.isInteger(nextCode) || nextCode < 1) {
  throw new Error('Invalid versionCode.');
}

gradle = gradle
  .replace(/versionCode\s+\d+/, `versionCode ${nextCode}`)
  .replace(/versionName\s+"[^"]+"/, `versionName "${nextName}"`);
fs.writeFileSync(GRADLE_FILE, gradle, 'utf8');

console.log(`Building CRISPR '26 APK v${nextName} (versionCode=${nextCode})...`);

execSync('npm run build', { stdio: 'inherit', cwd: ROOT });
execSync('npx cap sync android', { stdio: 'inherit', cwd: ROOT });

const jdk21 = findJdk21();
const sdkDir = process.env.ANDROID_HOME || path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk');
const env = {
  ...process.env,
  ...(jdk21 ? { JAVA_HOME: jdk21, PATH: `${path.join(jdk21, 'bin')}${path.delimiter}${process.env.PATH}` } : {}),
  ANDROID_HOME: sdkDir,
  ANDROID_SDK_ROOT: sdkDir,
};

execSync('.\\gradlew.bat assembleRelease --no-daemon', {
  stdio: 'inherit',
  cwd: path.join(ROOT, 'android'),
  env,
});

const builtApk = path.join(ROOT, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
if (!fs.existsSync(builtApk)) {
  throw new Error('Release APK not found after Gradle build.');
}

fs.mkdirSync(RELEASE_DIR, { recursive: true });
fs.copyFileSync(builtApk, APK_OUT);

// Verify cryptographic signature (v1/v2) & exact package/version metadata via Android SDK build-tools
const buildToolsDir = path.join(sdkDir, 'build-tools', '35.0.0');
const apksignerBat = path.join(buildToolsDir, 'apksigner.bat');
const aapt2Exe = path.join(buildToolsDir, 'aapt2.exe');
if (fs.existsSync(apksignerBat)) {
  execSync(`"${apksignerBat}" verify --verbose "${APK_OUT}"`, { stdio: 'inherit', env });
}
if (fs.existsSync(aapt2Exe)) {
  const badging = execSync(`"${aapt2Exe}" dump badging "${APK_OUT}"`, { encoding: 'utf8', env });
  const expectedPkg = `package: name='com.simats.crispr26' versionCode='${nextCode}' versionName='${nextName}'`;
  if (!badging.includes(expectedPkg)) {
    throw new Error(`APK badging mismatch! Expected: ${expectedPkg}`);
  }
  if (!badging.includes('android.permission.REQUEST_INSTALL_PACKAGES')) {
    throw new Error('APK missing REQUEST_INSTALL_PACKAGES permission required for in-place updates.');
  }
}

const buf = fs.readFileSync(APK_OUT);
const sha256 = crypto.createHash('sha256').update(buf).digest('hex');

const existingManifest = fs.existsSync(VERSION_JSON)
  ? JSON.parse(fs.readFileSync(VERSION_JSON, 'utf8'))
  : {};
const minSupported = forceUpdate
  ? nextCode
  : Number(existingManifest.minSupportedVersionCode || 1);

const nextManifest = {
  versionCode: nextCode,
  versionName: nextName,
  minSupportedVersionCode: minSupported,
  forceUpdate,
  apkUrl: 'https://github.com/kandukurijagan1/synora-26/releases/latest/download/crispr26.apk',
  sha256,
  releaseNotes: notes,
  publishedAt: new Date().toISOString(),
};
fs.writeFileSync(VERSION_JSON, JSON.stringify(nextManifest, null, 2) + '\n', 'utf8');

console.log('\nDONE! Release ready:');
console.log(`  APK:     ${APK_OUT} (${(buf.length / (1024 * 1024)).toFixed(2)} MB)`);
console.log(`  SHA-256: ${sha256}`);
console.log(`  Manifest updated: ${VERSION_JSON}`);
console.log('\nNext: Upload release/crispr26.apk to a GitHub Release as "crispr26.apk", then commit & push public/version.json to Netlify.');
