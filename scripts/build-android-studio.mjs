import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const STAGE_DIR = path.join(ROOT, 'dist-android-stage');
const RELEASES_DIR = path.join(ROOT, 'releases');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || '1.0.0';
const PROJECT_FOLDER_NAME = 'ClassMesh-P2P-Android-Studio';
const OUTPUT_ZIP_NAME = `ClassMesh-P2P-${VERSION}-Android-Studio.zip`;

function run(cmd, args, opts = {}) {
  console.log(`[build-android-studio] $ ${cmd} ${args.join(' ')}`);
  execFileSync(cmd, args, {
    cwd: ROOT,
    stdio: 'inherit',
    ...opts,
  });
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

const SKIP_DIRS = new Set(['build', '.gradle', '.idea', 'captures', '.cxx', 'node_modules']);
const SKIP_FILES = new Set(['local.properties', '.DS_Store', 'Thumbs.db']);

function copyTreeFiltered(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue;
    if (entry.isFile() && SKIP_FILES.has(entry.name)) continue;

    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);

    if (entry.isDirectory()) {
      copyTreeFiltered(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
      const stat = fs.statSync(srcPath);
      fs.chmodSync(destPath, stat.mode);
    }
  }
}

function updateLauncherIconsIfPossible(androidProjectDir) {
  const srcIcon = path.join(ROOT, 'public', 'pwa-512x512.png');
  if (!fs.existsSync(srcIcon)) return;

  const pyScript = `
import os, sys
try:
    from PIL import Image
except ImportError:
    sys.exit(0)

src_icon, android_dir = sys.argv[1], sys.argv[2]
res_dir = os.path.join(android_dir, 'app', 'src', 'main', 'res')
sizes = {
    'mipmap-mdpi': 48,
    'mipmap-hdpi': 72,
    'mipmap-xhdpi': 96,
    'mipmap-xxhdpi': 144,
    'mipmap-xxxhdpi': 192,
}
img = Image.open(src_icon).convert('RGBA')
for folder, px in sizes.items():
    out_dir = os.path.join(res_dir, folder)
    if not os.path.isdir(out_dir):
        continue
    resized = img.resize((px, px), Image.Resampling.LANCZOS)
    for name in ('ic_launcher.png', 'ic_launcher_round.png'):
        resized.save(os.path.join(out_dir, name), 'PNG')
print('[build-android-studio] Updated Android mipmap launcher icons from public/pwa-512x512.png')
`;
  try {
    execFileSync('python3', ['-c', pyScript, srcIcon, androidProjectDir], { stdio: 'inherit' });
  } catch {
    // Keep Capacitor default icons if Pillow is not installed
  }
}

function zipStandaloneAndroidProject(sourceProjectDir, folderName, outputZipPath) {
  const pyScript = `
import os, stat, sys, zipfile
src, prefix, out_zip = sys.argv[1], sys.argv[2], sys.argv[3]
with zipfile.ZipFile(out_zip, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
    for root, dirs, files in os.walk(src):
        dirs.sort()
        files.sort()
        for f in files:
            full = os.path.join(root, f)
            rel = os.path.relpath(full, src)
            arcname = os.path.join(prefix, rel)
            st = os.stat(full)
            zinfo = zipfile.ZipInfo.from_file(full, arcname)
            zinfo.compress_type = zipfile.ZIP_DEFLATED
            # Preserve Unix executable permissions (critical for ./gradlew on macOS/Linux)
            mode = st.st_mode
            if os.path.basename(full) == 'gradlew':
                mode |= 0o755
            zinfo.external_attr = (mode & 0xFFFF) << 16
            with open(full, 'rb') as fp:
                zf.writestr(zinfo, fp.read())
`;
  run('python3', ['-c', pyScript, sourceProjectDir, folderName, outputZipPath]);
  run('unzip', ['-tqq', outputZipPath]);
}

function writeReadme(projectDir) {
  const readme = `ClassMesh P2P v${VERSION} — Projet Android Studio autonome (APK & AAB)
======================================================================

Ce dossier est 100 % autonome : le module Capacitor Android (:capacitor-android)
et l'interface web compilée sont déjà intégrés à l'intérieur.
Aucun "npm install" ni Node.js n'est nécessaire pour compiler l'application.

1. OUVRIR DANS ANDROID STUDIO
-----------------------------
- Décompressez le fichier ZIP.
- Ouvrez Android Studio → File → Open (Ouvrir).
- Sélectionnez directement le dossier « ${PROJECT_FOLDER_NAME} ».
- Laissez Gradle synchroniser le projet (Gradle 8.14.8-bin, AGP 8.13.2, SDK 36, Java 21 inclus dans Android Studio, timeout réseau réglé à 120s).

2. COMPILER UN FICHIER APK (Installation directe sur téléphones Android)
------------------------------------------------------------------------
Option A — Interface Android Studio :
  Menu Build → Generate App Bundles or APKs → Generate APKs
  (ou Build → Build Bundle(s) / APK(s) → Build APK(s))
  Fichier généré : app/build/outputs/apk/debug/app-debug.apk

Option B — Terminal dans Android Studio :
  ./gradlew assembleDebug
  (ou ./gradlew assembleRelease pour un APK release)

3. COMPILER UN FICHIER AAB (Google Play Store)
----------------------------------------------
Option A — Interface Android Studio (recommandé pour signer votre AAB) :
  Menu Build → Generate Signed App Bundle or APK → Android App Bundle
  Créez ou sélectionnez votre keystore (.jks), choisissez "release" puis Finish.
  Fichier généré : app/build/outputs/bundle/release/app-release.aab

Option B — Terminal :
  ./gradlew bundleRelease

4. CONNEXION AU HUB, MODE WI-FI ÉPHÉMÈRE & HUB RELAIS CASCADE (VAGUE 2)
-----------------------------------------------------------------------
- Mode Pont Wi-Fi éphémère (LocalOnlyHotspotPlugin.java) :
  Utilise WifiManager.startLocalOnlyHotspot() (Android 8+) pour créer un réseau
  Wi-Fi jetable à clé aléatoire unique (zéro mot de passe personnel, zéro 4G/5G),
  détruit automatiquement dès l'arrêt.
- Mode Hub Relais Cascade Vague 2 (LocalRelayServerPlugin.java) :
  Une fois ses fichiers téléchargés, un élève peut cliquer sur « Activer le Relais
  Android » : l'application met en cache les fichiers avec contrôle SHA-256, ouvre
  son propre Wi-Fi éphémère + serveur HTTP Range local (port 8088) et affiche 2 QR
  Codes pour servir 8 à 12 camarades supplémentaires sans routeur !
- Connexion au PC Hôte :
  Dans l'application ClassMesh P2P, saisissez l'adresse IP affichée sur le PC Hôte
  (ex. 192.168.137.1:3000, ou 10.0.2.2:3000 dans l'émulateur Android Studio).
- L'application autorise le trafic HTTP local (cleartext LAN) et utilise le
  gestionnaire de téléchargements natif Android (dossier Téléchargements).
`;
  fs.writeFileSync(path.join(projectDir, 'README-ANDROID-STUDIO.txt'), readme, 'utf8');
}

async function main() {
  const capAndroidSrc = path.join(ROOT, 'node_modules', '@capacitor', 'android', 'capacitor');
  if (!fs.existsSync(capAndroidSrc)) {
    throw new Error('node_modules/@capacitor/android/capacitor introuvable.');
  }

  // 1. Build latest frontend bundle & sync into android/app/src/main/assets/public
  run('npm', ['run', 'build']);
  run('npx', ['cap', 'sync', 'android']);

  // 2. Stage clean standalone Android Studio project (zero external node_modules dependency!)
  fs.rmSync(STAGE_DIR, { recursive: true, force: true });
  fs.mkdirSync(STAGE_DIR, { recursive: true });
  fs.mkdirSync(RELEASES_DIR, { recursive: true });

  const stagedProjectDir = path.join(STAGE_DIR, PROJECT_FOLDER_NAME);
  copyTreeFiltered(path.join(ROOT, 'android'), stagedProjectDir);

  // Embed @capacitor/android/capacitor directly inside ./capacitor-android
  const embeddedCapDir = path.join(stagedProjectDir, 'capacitor-android');
  copyTreeFiltered(capAndroidSrc, embeddedCapDir);

  // Keep embedded capacitor-android & cordova-plugins AGP aligned with root build.gradle (8.13.2)
  // and guard all rootProject.ext lookups against null values in Android Studio
  const hardenGradleFile = (gradlePath) => {
    if (!fs.existsSync(gradlePath)) return;
    const content = fs
      .readFileSync(gradlePath, 'utf8')
      .replace(/com\.android\.tools\.build:gradle:8\.13\.0/g, 'com.android.tools.build:gradle:8.13.2')
      .replace(/\bminSdkVersion\s+project\.hasProperty/g, 'minSdk = project.hasProperty')
      .replace(/\btargetSdkVersion\s+project\.hasProperty/g, 'targetSdk = project.hasProperty')
      .replace(
        /project\.hasProperty\('([^']+)'\)\s*\?\s*rootProject\.ext\.([A-Za-z0-9_]+)\s*:/g,
        "(rootProject.ext.has('$1') && rootProject.ext.$2 != null) ? rootProject.ext.$2 :"
      );
    fs.writeFileSync(gradlePath, content, 'utf8');
  };

  hardenGradleFile(path.join(embeddedCapDir, 'build.gradle'));
  hardenGradleFile(path.join(stagedProjectDir, 'capacitor-cordova-android-plugins', 'build.gradle'));

  // Point capacitor.settings.gradle to the local ./capacitor-android folder
  fs.writeFileSync(
    path.join(stagedProjectDir, 'capacitor.settings.gradle'),
    `// Standalone Android Studio configuration (self-contained, no node_modules required)\ninclude ':capacitor-android'\nproject(':capacitor-android').projectDir = new File('./capacitor-android')\n`,
    'utf8'
  );

  // Ensure gradlew is executable
  const gradlewPath = path.join(stagedProjectDir, 'gradlew');
  if (fs.existsSync(gradlewPath)) {
    fs.chmodSync(gradlewPath, 0o755);
  }

  updateLauncherIconsIfPossible(stagedProjectDir);
  writeReadme(stagedProjectDir);

  // 3. Package & verify standard ZIP archive (zero symlinks -> extracts cleanly on Mac & Windows!)
  const tmpZip = path.join(STAGE_DIR, OUTPUT_ZIP_NAME);
  zipStandaloneAndroidProject(stagedProjectDir, PROJECT_FOLDER_NAME, tmpZip);

  // 4. Clean out Apple/macOS/iOS/old Android tar.gz archives per user request, keep verified Windows zips
  for (const existing of fs.readdirSync(RELEASES_DIR)) {
    if (
      /mac-|ios-project|android-project\.tar\.gz/i.test(existing)
    ) {
      fs.rmSync(path.join(RELEASES_DIR, existing), { force: true });
    }
  }

  const destZip = path.join(RELEASES_DIR, OUTPUT_ZIP_NAME);
  fs.renameSync(tmpZip, destZip);

  // 5. Rebuild releases/manifest.json for all files currently in releases/
  const manifest = {
    version: VERSION,
    generatedAt: new Date().toISOString(),
    files: {},
  };

  for (const name of fs.readdirSync(RELEASES_DIR).sort()) {
    if (name === 'manifest.json') continue;
    const fullPath = path.join(RELEASES_DIR, name);
    const stat = fs.statSync(fullPath);
    if (!stat.isFile() || stat.size <= 0) continue;
    const sha256 = await sha256File(fullPath);
    manifest.files[name] = { sizeBytes: stat.size, sha256 };
    console.log(
      `[build-android-studio] VERIFIED ${name} (${(stat.size / (1024 * 1024)).toFixed(2)} Mo) sha256=${sha256.slice(0, 12)}...`
    );
  }

  fs.writeFileSync(path.join(RELEASES_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));
  fs.rmSync(STAGE_DIR, { recursive: true, force: true });
  console.log(`[build-android-studio] Standalone Android Studio project ready: releases/${OUTPUT_ZIP_NAME}`);
}

main().catch((err) => {
  console.error('[build-android-studio] Failed:', err);
  process.exit(1);
});
