import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const STAGE_DIR = path.join(ROOT, 'dist-electron-stage');
const RELEASES_DIR = path.join(ROOT, 'releases');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || '1.0.0';

function run(cmd, args, opts = {}) {
  console.log(`[build-releases] $ ${cmd} ${args.join(' ')}`);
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

function zipDirWithPython(sourceDir, folderPrefix, outputZipPath) {
  const pyScript = `
import os, sys, zipfile
src, prefix, out_zip = sys.argv[1], sys.argv[2], sys.argv[3]
with zipfile.ZipFile(out_zip, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
    for root, dirs, files in os.walk(src):
        dirs.sort()
        files.sort()
        for f in files:
            full = os.path.join(root, f)
            rel = os.path.relpath(full, src)
            arcname = os.path.join(prefix, rel)
            zf.write(full, arcname)
`;
  run('python3', ['-c', pyScript, sourceDir, folderPrefix, outputZipPath]);
  // Verify archive integrity with unzip -t
  run('unzip', ['-tqq', outputZipPath]);
}

function tarGzDir(parentDir, targetName, outputTarGzPath) {
  run('tar', ['-czf', outputTarGzPath, '-C', parentDir, targetName]);
  // Verify archive integrity with tar -tzf
  execFileSync('tar', ['-tzf', outputTarGzPath], { stdio: 'ignore' });
}

function tarGzPaths(paths, outputTarGzPath) {
  run('tar', ['-czf', outputTarGzPath, ...paths]);
  execFileSync('tar', ['-tzf', outputTarGzPath], { stdio: 'ignore' });
}

async function main() {
  fs.rmSync(STAGE_DIR, { recursive: true, force: true });
  fs.rmSync(path.join(ROOT, 'dist-electron'), { recursive: true, force: true });
  fs.mkdirSync(STAGE_DIR, { recursive: true });
  fs.mkdirSync(RELEASES_DIR, { recursive: true });

  // 1. Build production Vite frontend + standalone esbuild offline server + sync Capacitor
  run('npm', ['run', 'build']);
  run('npm', ['run', 'build:server']);
  if (fs.existsSync(path.join(ROOT, 'android')) || fs.existsSync(path.join(ROOT, 'ios'))) {
    run('npx', ['cap', 'sync']);
  }

  // 2. Build unpacked Electron bundles into STAGE_DIR (never exposes half-written archives)
  const commonFlags = [
    'electron-builder',
    '--config',
    'electron-builder.yml',
    `-c.directories.output=${STAGE_DIR}`,
    '--dir',
    '--publish',
    'never',
  ];

  // Build macOS arm64 + x64 and Windows x64 + arm64 unpacked apps
  run('npx', [...commonFlags, '--mac', '--arm64', '--x64', '--win', '--x64', '--arm64']);

  const builtFiles = [];

  // 3. Package macOS .app bundles as POSIX .tar.gz (preserves Apple Framework symlinks so Finder never fails!)
  const macArmDir = path.join(STAGE_DIR, 'mac-arm64');
  if (fs.existsSync(path.join(macArmDir, 'ClassMesh P2P.app'))) {
    const name = `ClassMesh-P2P-${VERSION}-mac-arm64.tar.gz`;
    const tmpOut = path.join(STAGE_DIR, name);
    tarGzDir(macArmDir, 'ClassMesh P2P.app', tmpOut);
    builtFiles.push({ name, tmpOut });
  }

  const macX64Dir = path.join(STAGE_DIR, 'mac');
  if (fs.existsSync(path.join(macX64Dir, 'ClassMesh P2P.app'))) {
    const name = `ClassMesh-P2P-${VERSION}-mac-x64.tar.gz`;
    const tmpOut = path.join(STAGE_DIR, name);
    tarGzDir(macX64Dir, 'ClassMesh P2P.app', tmpOut);
    builtFiles.push({ name, tmpOut });
  }

  // 4. Package Windows x64 + ARM64 as standard verified ZIPs (Windows has no symlinks)
  const winX64Dir = path.join(STAGE_DIR, 'win-unpacked');
  if (fs.existsSync(winX64Dir)) {
    const name = `ClassMesh-P2P-${VERSION}-win-x64.zip`;
    const tmpOut = path.join(STAGE_DIR, name);
    zipDirWithPython(winX64Dir, `ClassMesh-P2P-${VERSION}-win-x64`, tmpOut);
    builtFiles.push({ name, tmpOut });
  }

  const winArmDir = path.join(STAGE_DIR, 'win-arm64-unpacked');
  if (fs.existsSync(winArmDir)) {
    const name = `ClassMesh-P2P-${VERSION}-win-arm64.zip`;
    const tmpOut = path.join(STAGE_DIR, name);
    zipDirWithPython(winArmDir, `ClassMesh-P2P-${VERSION}-win-arm64`, tmpOut);
    builtFiles.push({ name, tmpOut });
  }

  // 5. Package verified Capacitor Android & iOS source kits (.tar.gz)
  if (fs.existsSync(path.join(ROOT, 'android'))) {
    const name = `ClassMesh-P2P-${VERSION}-android-project.tar.gz`;
    const tmpOut = path.join(STAGE_DIR, name);
    tarGzPaths(['android', 'capacitor.config.ts', 'package.json'], tmpOut);
    builtFiles.push({ name, tmpOut });
  }

  if (fs.existsSync(path.join(ROOT, 'ios'))) {
    const name = `ClassMesh-P2P-${VERSION}-ios-project.tar.gz`;
    const tmpOut = path.join(STAGE_DIR, name);
    tarGzPaths(['ios', 'capacitor.config.ts', 'package.json'], tmpOut);
    builtFiles.push({ name, tmpOut });
  }

  // 6. Atomically publish verified artifacts + SHA-256 manifest into releases/
  const manifest = {
    version: VERSION,
    generatedAt: new Date().toISOString(),
    files: {},
  };

  // Clear stale non-APK/IPA archives from releases/
  for (const existing of fs.readdirSync(RELEASES_DIR)) {
    if (!/\.(apk|ipa|dmg)$/i.test(existing)) {
      fs.rmSync(path.join(RELEASES_DIR, existing), { force: true });
    }
  }

  for (const item of builtFiles) {
    const dest = path.join(RELEASES_DIR, item.name);
    fs.renameSync(item.tmpOut, dest);
    const stat = fs.statSync(dest);
    const sha256 = await sha256File(dest);
    manifest.files[item.name] = { sizeBytes: stat.size, sha256 };
    console.log(`[build-releases] VERIFIED ${item.name} (${(stat.size / (1024 * 1024)).toFixed(1)} Mo) sha256=${sha256.slice(0, 12)}...`);
  }

  fs.writeFileSync(path.join(RELEASES_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));
  fs.rmSync(STAGE_DIR, { recursive: true, force: true });
  console.log('[build-releases] All artifacts built, verified, and published into releases/.');
}

main().catch((err) => {
  console.error('[build-releases] Failed:', err);
  process.exit(1);
});
