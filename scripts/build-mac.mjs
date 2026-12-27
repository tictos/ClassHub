import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const STAGE_DIR = path.join(ROOT, 'dist-mac-stage');
const RELEASES_DIR = path.join(ROOT, 'releases');
const VERSION =
  JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || '1.0.0';

function run(cmd, args, opts = {}) {
  console.log(`[build-mac] $ ${cmd} ${args.join(' ')}`);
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

async function rebuildManifest() {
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
      `[build-mac] VERIFIED ${name} (${(stat.size / (1024 * 1024)).toFixed(1)} Mo) sha256=${sha256.slice(0, 12)}...`
    );
  }

  fs.writeFileSync(path.join(RELEASES_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));
}

async function main() {
  fs.rmSync(STAGE_DIR, { recursive: true, force: true });
  fs.mkdirSync(STAGE_DIR, { recursive: true });
  fs.mkdirSync(RELEASES_DIR, { recursive: true });

  // 1. Build production frontend + embedded offline server
  run('npm', ['run', 'build']);
  run('npm', ['run', 'build:server']);

  if (process.platform === 'darwin') {
    // Native macOS build produces genuine Apple-mountable .dmg installers (arm64 M1-M5 + x64)
    run('npx', [
      'electron-builder',
      '--config',
      'electron-builder.yml',
      `-c.directories.output=${STAGE_DIR}`,
      '--mac',
      'dmg',
      'zip',
      '--arm64',
      '--x64',
      '--publish',
      'never',
    ]);

    const generated = fs
      .readdirSync(STAGE_DIR)
      .filter((name) => /^ClassMesh-P2P-.*-mac-(arm64|x64)\.(dmg|zip)$/i.test(name));

    if (generated.length === 0) {
      throw new Error('Aucun installateur macOS (.dmg/.zip) généré dans dist-mac-stage.');
    }

    for (const file of generated) {
      const dest = path.join(RELEASES_DIR, file);
      fs.rmSync(dest, { force: true });
      fs.renameSync(path.join(STAGE_DIR, file), dest);
    }

    await rebuildManifest();
    fs.rmSync(STAGE_DIR, { recursive: true, force: true });
    console.log('[build-mac] Native macOS .dmg/.zip installers published in releases/.');
    return;
  }

  // On Linux, macOS hdiutil does not exist, so NEVER fabricate a fake/corrupt .dmg.
  // Build a genuine Apple Silicon (arm64) Electron .app bundle and package it as a POSIX .tar.gz preserving all macOS symlinks.
  console.log(
    '[build-mac] Non-macOS host detected (hdiutil unavailable): building verified Apple Silicon (arm64) .app POSIX .tar.gz.'
  );
  run('npx', [
    'electron-builder',
    '--config',
    'electron-builder.yml',
    `-c.directories.output=${STAGE_DIR}`,
    '--dir',
    '--mac',
    '--arm64',
    '--publish',
    'never',
  ]);

  const macUnpackedDir = path.join(STAGE_DIR, 'mac-arm64');
  const appDirName = 'ClassMesh P2P.app';
  const appPath = path.join(macUnpackedDir, appDirName);
  const plistPath = path.join(appPath, 'Contents', 'Info.plist');

  if (!fs.existsSync(appPath) || !fs.existsSync(plistPath)) {
    throw new Error(`Bundle macOS Apple Silicon incomplet (${plistPath} introuvable).`);
  }

  const plistContent = fs.readFileSync(plistPath, 'utf8');
  if (!plistContent.includes('NSLocalNetworkUsageDescription')) {
    throw new Error('Info.plist ne contient pas NSLocalNetworkUsageDescription (requis sur macOS 15/26).');
  }

  // Write a short macOS launch & network guide next to the .app inside the tar.gz
  const guidePath = path.join(macUnpackedDir, 'LIRE-MOI-macOS-M1-M5.txt');
  fs.writeFileSync(
    guidePath,
    [
      'ClassMesh P2P — macOS Apple Silicon (M1 / M2 / M3 / M4 / M5)',
      '================================================================',
      '',
      '1. Installation de l’application :',
      '   - Glissez « ClassMesh P2P.app » dans le dossier /Applications.',
      '   - Cette build n’est pas signée par un certificat Apple Developer payant.',
      '   - Au premier lancement, exécutez dans Terminal :',
      '       xattr -cr "/Applications/ClassMesh P2P.app"',
      '     puis ouvrez l’application normalement.',
      '',
      '2. Autoriser le réseau local (macOS Sequoia 15 / Tahoe 26) :',
      '   - Réglages Système → Confidentialité et sécurité → Réseau local',
      '   - Activez « ClassMesh P2P ».',
      '   - Si le Coupe-feu est activé (Réglages Système → Réseau → Coupe-feu → Options…),',
      '     autorisez les connexions entrantes pour « ClassMesh P2P ».',
      '',
      '3. Partager la connexion avec la classe sur MacBook Pro M5 :',
      '   - Option A (la plus fiable hors-ligne) : activez le Partage de connexion sur un',
      '     téléphone (données mobiles coupées possible) et connectez le Mac + les élèves.',
      '   - Option B (Partage Internet macOS) : branchez un câble Ethernet/USB-C ou un',
      '     téléphone en partage USB, puis activez Partage Internet → Wi-Fi (bridge100/101).',
      '   - Option C (30+ élèves) : petit routeur de poche sans SIM branché en USB/Ethernet.',
      '',
      '4. Générer un vrai installateur .dmg natif depuis ce Mac :',
      '   - Dans le dossier source du projet : npm run build:mac:dmg',
      '',
    ].join('\n'),
    'utf8'
  );

  const archiveName = `ClassMesh-P2P-${VERSION}-mac-arm64.tar.gz`;
  const tmpArchive = path.join(STAGE_DIR, archiveName);

  run('tar', ['-czf', tmpArchive, '-C', macUnpackedDir, appDirName, 'LIRE-MOI-macOS-M1-M5.txt']);

  // Verify archive integrity & critical bundle entries
  const listing = execFileSync('tar', ['-tzf', tmpArchive], { encoding: 'utf8' });
  if (
    !listing.includes(`${appDirName}/Contents/Info.plist`) ||
    !listing.includes(`${appDirName}/Contents/MacOS/ClassMesh P2P`)
  ) {
    throw new Error('Archive macOS .tar.gz invalide : exécutable ou Info.plist manquant.');
  }

  // Remove older mac-arm64 tar.gz (keep any real .dmg if present)
  for (const existing of fs.readdirSync(RELEASES_DIR)) {
    if (/^ClassMesh-P2P-.*-mac-arm64\.tar\.gz$/i.test(existing) && existing !== archiveName) {
      fs.rmSync(path.join(RELEASES_DIR, existing), { force: true });
    }
  }

  const destArchive = path.join(RELEASES_DIR, archiveName);
  fs.rmSync(destArchive, { force: true });
  fs.renameSync(tmpArchive, destArchive);

  await rebuildManifest();
  fs.rmSync(STAGE_DIR, { recursive: true, force: true });
  console.log(`[build-mac] Verified Apple Silicon archive ready: releases/${archiveName}`);
}

main().catch((err) => {
  console.error('[build-mac] Failed:', err);
  process.exit(1);
});
