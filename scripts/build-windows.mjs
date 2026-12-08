import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const ROOT = process.cwd();
const STAGE_DIR = path.join(ROOT, 'dist-win-stage');
const RELEASES_DIR = path.join(ROOT, 'releases');
const VERSION =
  JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || '1.0.0';

function toFourPartVersion(v) {
  const parts = String(v)
    .split('.')
    .map((p) => Number.parseInt(p, 10))
    .filter((n) => Number.isFinite(n) && n >= 0);
  while (parts.length < 4) parts.push(0);
  return parts.slice(0, 4).join('.');
}

function run(cmd, args, opts = {}) {
  console.log(`[build-windows] $ ${cmd} ${args.join(' ')}`);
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

async function resolveMakeNsis() {
  try {
    const { getMakeNsisPath } = require('app-builder-lib/out/toolsets/windows.js');
    const tool = await getMakeNsisPath(undefined, undefined);
    if (tool?.path && fs.existsSync(tool.path)) {
      return tool;
    }
  } catch (err) {
    console.warn('[build-windows] app-builder-lib getMakeNsisPath fallback:', err?.message || err);
  }

  // Fallback to cached electron-builder nsis binary if installed locally
  const cacheRoot = '/root/.cache/electron-builder';
  if (fs.existsSync(cacheRoot)) {
    for (const dirName of fs.readdirSync(cacheRoot)) {
      if (!dirName.startsWith('nsis-')) continue;
      const base = path.join(cacheRoot, dirName);
      for (const sub of fs.readdirSync(base)) {
        const candidateDir = path.join(base, sub);
        const makensisBin = path.join(candidateDir, 'linux', 'makensis');
        if (fs.existsSync(makensisBin)) {
          return { path: makensisBin, env: { NSISDIR: candidateDir } };
        }
      }
    }
  }

  throw new Error(
    'Impossible de trouver makensis pour générer les installateurs Windows Setup (.exe).'
  );
}

function buildNsisScript({ archLabel, unpackedDir, outputExe, iconPath, version }) {
  const fourPartVersion = toFourPartVersion(version);
  const srcFilesGlob = path.join(unpackedDir, '*').replace(/\\/g, '/');
  const nsiIcon = iconPath.replace(/\\/g, '/');
  const outExe = outputExe.replace(/\\/g, '/');

  return `\uFEFF; ClassMesh P2P — Installateur Windows Setup (${archLabel})
Unicode True
!include "MUI2.nsh"
!include "FileFunc.nsh"

Name "ClassMesh P2P"
OutFile "${outExe}"
InstallDir "$LOCALAPPDATA\\Programs\\ClassMesh P2P"
InstallDirRegKey HKCU "Software\\ClassMeshP2P" "InstallLocation"
RequestExecutionLevel user
SetCompressor /SOLID zlib
ShowInstDetails show
ShowUnInstDetails show

VIProductVersion "${fourPartVersion}"
VIAddVersionKey "ProductName" "ClassMesh P2P"
VIAddVersionKey "CompanyName" "ClassMesh P2P"
VIAddVersionKey "FileDescription" "Installateur ClassMesh P2P (${archLabel})"
VIAddVersionKey "FileVersion" "${version}"
VIAddVersionKey "ProductVersion" "${version}"
VIAddVersionKey "LegalCopyright" "Copyright (c) 2026 ClassMesh P2P"

!define MUI_ABORTWARNING
!define MUI_ICON "${nsiIcon}"
!define MUI_UNICON "${nsiIcon}"
!define MUI_HEADERIMAGE
!define MUI_FINISHPAGE_RUN "$INSTDIR\\ClassMesh P2P.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Lancer ClassMesh P2P maintenant"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_UNPAGE_FINISH

!insertmacro MUI_LANGUAGE "French"

Section "ClassMesh P2P (Requis)" SecMain
  SectionIn RO

  ; Fermer proprement une instance déjà en cours avant mise à jour
  nsExec::ExecToStack 'taskkill /F /IM "ClassMesh P2P.exe"'
  Pop $0
  Pop $1

  ; Nettoyer uniquement les sous-dossiers techniques d'une version précédente
  RMDir /r "$INSTDIR\\locales"
  RMDir /r "$INSTDIR\\resources"
  RMDir /r "$INSTDIR\\swiftshader"

  SetOutPath "$INSTDIR"
  SetOverwrite on
  File /r "${srcFilesGlob}"

  WriteUninstaller "$INSTDIR\\Uninstall.exe"

  ; Raccourci Bureau avec icône officielle ClassMesh P2P
  SetOutPath "$INSTDIR"
  CreateShortCut "$DESKTOP\\ClassMesh P2P.lnk" "$INSTDIR\\ClassMesh P2P.exe" "" "$INSTDIR\\resources\\icon.ico" 0

  ; Raccourcis Menu Démarrer
  CreateDirectory "$SMPROGRAMS\\ClassMesh P2P"
  CreateShortCut "$SMPROGRAMS\\ClassMesh P2P\\ClassMesh P2P.lnk" "$INSTDIR\\ClassMesh P2P.exe" "" "$INSTDIR\\resources\\icon.ico" 0
  CreateShortCut "$SMPROGRAMS\\ClassMesh P2P\\Configurer Pare-feu Windows.lnk" "$INSTDIR\\Autoriser-Pare-Feu-ClassMesh.bat" "" "$INSTDIR\\resources\\icon.ico" 0
  CreateShortCut "$SMPROGRAMS\\ClassMesh P2P\\Désinstaller ClassMesh P2P.lnk" "$INSTDIR\\Uninstall.exe" "" "$INSTDIR\\resources\\icon.ico" 0

  ; Enregistrement Applications Windows (Ajout/Suppression de programmes)
  WriteRegStr HKCU "Software\\ClassMeshP2P" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\ClassMeshP2P" "DisplayName" "ClassMesh P2P"
  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\ClassMeshP2P" "DisplayVersion" "${version}"
  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\ClassMeshP2P" "Publisher" "ClassMesh P2P"
  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\ClassMeshP2P" "UninstallString" '"$INSTDIR\\Uninstall.exe"'
  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\ClassMeshP2P" "QuietUninstallString" '"$INSTDIR\\Uninstall.exe" /S'
  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\ClassMeshP2P" "DisplayIcon" "$INSTDIR\\resources\\icon.ico"
  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\ClassMeshP2P" "InstallLocation" "$INSTDIR"
  WriteRegDWORD HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\ClassMeshP2P" "NoModify" 1
  WriteRegDWORD HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\ClassMeshP2P" "NoRepair" 1

  \${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\ClassMeshP2P" "EstimatedSize" "$0"
SectionEnd

Section "Uninstall"
  nsExec::ExecToStack 'taskkill /F /IM "ClassMesh P2P.exe"'
  Pop $0
  Pop $1

  Delete "$DESKTOP\\ClassMesh P2P.lnk"
  RMDir /r "$SMPROGRAMS\\ClassMesh P2P"

  RMDir /r "$INSTDIR"

  DeleteRegKey HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\ClassMeshP2P"
  DeleteRegKey HKCU "Software\\ClassMeshP2P"
SectionEnd
`;
}

function verifyPeInstaller(exePath) {
  const stat = fs.statSync(exePath);
  if (stat.size < 40 * 1024 * 1024) {
    throw new Error(
      `Installateur Windows invalide ou incomplet (${exePath} = ${(stat.size / (1024 * 1024)).toFixed(1)} Mo).`
    );
  }
  const fd = fs.openSync(exePath, 'r');
  try {
    const header = Buffer.alloc(2);
    fs.readSync(fd, header, 0, 2, 0);
    if (header.toString('ascii') !== 'MZ') {
      throw new Error(`En-tête PE/MZ invalide dans ${exePath}.`);
    }
  } finally {
    fs.closeSync(fd);
  }
}

async function main() {
  fs.rmSync(STAGE_DIR, { recursive: true, force: true });
  fs.mkdirSync(STAGE_DIR, { recursive: true });
  fs.mkdirSync(RELEASES_DIR, { recursive: true });

  // 0. Ensure multi-resolution Windows icon.ico exists
  const iconPath = path.join(ROOT, 'build', 'icon.ico');
  if (!fs.existsSync(iconPath)) {
    run('node', ['scripts/generate-icons.mjs']);
  }

  // 1. Build production Vite frontend + standalone embedded Express/Socket.io offline server
  run('npm', ['run', 'build']);
  run('npm', ['run', 'build:server']);

  // 2. Compile unpacked Windows x64 (AMD/Intel) and Windows ARM64 Electron bundles into private STAGE_DIR
  run('npx', [
    'electron-builder',
    '--config',
    'electron-builder.yml',
    `-c.directories.output=${STAGE_DIR}`,
    '--dir',
    '--win',
    '--x64',
    '--arm64',
    '--publish',
    'never',
  ]);

  const nsisTool = await resolveMakeNsis();
  console.log(`[build-windows] Using native makensis: ${nsisTool.path}`);

  const firewallBat = `@echo off\r\nsetlocal\r\nset "APP_EXE=%~dp0ClassMesh P2P.exe"\r\necho Suppression des regles de blocage et ouverture du port TCP 3000 (Prive + Public)...\r\npowershell -NoProfile -Command "$script = \\"Get-NetFirewallApplicationFilter | Where-Object { \\\\\\$_.Program -like '*ClassMesh P2P*' -or \\\\\\$_.Program -like '*electron.exe' } | Get-NetFirewallRule | Where-Object { \\\\\\$_.Direction -eq 'Inbound' -and \\\\\\$_.Action -eq 'Block' } | Remove-NetFirewallRule; netsh advfirewall firewall delete rule name='ClassMesh P2P Hub TCP 3000'; netsh advfirewall firewall delete rule name='ClassMesh P2P App'; netsh advfirewall firewall add rule name='ClassMesh P2P Hub TCP 3000' dir=in action=allow protocol=TCP localport=3000 profile=any; netsh advfirewall firewall add rule name='ClassMesh P2P App' dir=in action=allow program='%~dp0ClassMesh P2P.exe' enable=yes profile=any\\"; Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -ArgumentList '-NoProfile','-Command',$script"\r\necho.\r\necho Pare-feu Windows configure ! Vous pouvez maintenant lancer ClassMesh P2P.\r\npause\r\n`;

  const targets = [
    {
      archLabel: '64 bits x64 (AMD / Intel)',
      unpackedDir: path.join(STAGE_DIR, 'win-unpacked'),
      installerName: `ClassMesh-P2P-${VERSION}-win-x64-Setup.exe`,
      nsiName: 'installer-x64.nsi',
    },
    {
      archLabel: 'ARM64 (Snapdragon / Surface ARM)',
      unpackedDir: path.join(STAGE_DIR, 'win-arm64-unpacked'),
      installerName: `ClassMesh-P2P-${VERSION}-win-arm64-Setup.exe`,
      nsiName: 'installer-arm64.nsi',
    },
  ];

  const builtFiles = [];

  for (const target of targets) {
    if (!fs.existsSync(path.join(target.unpackedDir, 'ClassMesh P2P.exe'))) {
      throw new Error(`Exécutable manquant dans ${target.unpackedDir}`);
    }
    const bundledIcon = path.join(target.unpackedDir, 'resources', 'icon.ico');
    if (!fs.existsSync(bundledIcon)) {
      fs.mkdirSync(path.dirname(bundledIcon), { recursive: true });
      fs.copyFileSync(iconPath, bundledIcon);
    }
    fs.writeFileSync(
      path.join(target.unpackedDir, 'Autoriser-Pare-Feu-ClassMesh.bat'),
      firewallBat,
      'utf8'
    );

    const tmpOut = path.join(STAGE_DIR, target.installerName);
    const nsiPath = path.join(STAGE_DIR, target.nsiName);
    fs.writeFileSync(
      nsiPath,
      buildNsisScript({
        archLabel: target.archLabel,
        unpackedDir: target.unpackedDir,
        outputExe: tmpOut,
        iconPath,
        version: VERSION,
      }),
      'utf8'
    );

    run(nsisTool.path, ['-V2', nsiPath], {
      env: { ...process.env, ...(nsisTool.env || {}) },
    });
    verifyPeInstaller(tmpOut);
    builtFiles.push({ name: target.installerName, tmpOut });
  }

  // Remove stale legacy Windows ZIPs so the catalog serves clean Setup.exe installers
  for (const existing of fs.readdirSync(RELEASES_DIR)) {
    if (/^ClassMesh-P2P-.*-win-(x64|arm64)\.zip$/i.test(existing)) {
      fs.rmSync(path.join(RELEASES_DIR, existing), { force: true });
    }
  }

  // Publish both verified Windows Setup.exe installers into releases/ (preserving Android Studio ZIP)
  for (const item of builtFiles) {
    const dest = path.join(RELEASES_DIR, item.name);
    fs.rmSync(dest, { force: true });
    fs.renameSync(item.tmpOut, dest);
  }

  // Rebuild releases/manifest.json with exact SHA-256 for every verified artifact in releases/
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
      `[build-windows] VERIFIED ${name} (${(stat.size / (1024 * 1024)).toFixed(1)} Mo) sha256=${sha256.slice(0, 12)}...`
    );
  }

  fs.writeFileSync(path.join(RELEASES_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));
  fs.rmSync(STAGE_DIR, { recursive: true, force: true });
  console.log('[build-windows] Windows x64 and ARM64 Setup (.exe) installers published in releases/.');
}

main().catch((err) => {
  console.error('[build-windows] Failed:', err);
  process.exit(1);
});
