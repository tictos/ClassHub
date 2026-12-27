import fs from 'node:fs';
import path from 'node:path';

export type ReleasePlatformId = 'android' | 'win-x64' | 'win-arm64' | 'mac-arm64';

export type ReleaseArtifactKind = 'binary' | 'android_studio' | 'unavailable';

export interface ReleaseArtifactItem {
  id: ReleasePlatformId;
  platform: 'android' | 'windows' | 'macos';
  title: string;
  archLabel: string;
  kind: ReleaseArtifactKind;
  filename: string | null;
  downloadUrl: string | null;
  sizeBytes: number | null;
  sha256: string | null;
  offlineCapable: boolean;
  canHostHub: boolean;
  summary: string;
  installSteps: string[];
  firstLaunchCommand?: string;
  buildCommand?: string;
}

export interface ReleaseCatalogResponse {
  version: string;
  generatedAt: string;
  items: ReleaseArtifactItem[];
}

interface ManifestData {
  version?: string;
  files?: Record<string, { sizeBytes: number; sha256: string }>;
}

const SAFE_RELEASE_FILENAME = /^[a-zA-Z0-9._-]{3,160}$/;

function readManifest(dir: string): ManifestData | null {
  const manifestPath = path.join(dir, 'manifest.json');
  try {
    if (!fs.existsSync(manifestPath)) return null;
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as ManifestData;
  } catch {
    return null;
  }
}

function findFirstMatch(
  dir: string,
  patterns: RegExp[],
  manifest: ManifestData | null
): { filename: string; sizeBytes: number; sha256: string | null } | null {
  if (!fs.existsSync(dir)) return null;
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return null;
  }

  for (const pattern of patterns) {
    const matched = entries.find((name) => SAFE_RELEASE_FILENAME.test(name) && pattern.test(name));
    if (matched) {
      const fullPath = path.join(dir, matched);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.isFile() && stat.size > 0) {
          const manifestEntry = manifest?.files?.[matched];
          const sha256 =
            manifestEntry && manifestEntry.sizeBytes === stat.size ? manifestEntry.sha256 : null;
          return { filename: matched, sizeBytes: stat.size, sha256 };
        }
      } catch {
        // continue
      }
    }
  }
  return null;
}

export function getReleasesDirectory(projectRoot: string = process.cwd()): string {
  const releasesDir = path.resolve(projectRoot, 'releases');
  if (fs.existsSync(releasesDir)) return releasesDir;
  return path.resolve(projectRoot, 'dist-electron');
}

export function resolveSafeReleasePath(
  filename: string,
  releasesDir: string = getReleasesDirectory()
): { filePath: string; sizeBytes: number } | null {
  if (
    !SAFE_RELEASE_FILENAME.test(filename) ||
    filename.includes('..') ||
    filename === 'manifest.json' ||
    /android[-_]project\.tar\.gz$/i.test(filename)
  ) {
    return null;
  }
  const normalizedRoot = path.resolve(releasesDir);
  const candidate = path.resolve(normalizedRoot, filename);
  if (!candidate.startsWith(normalizedRoot + path.sep)) {
    return null;
  }
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile() || stat.size <= 0) return null;
    return { filePath: candidate, sizeBytes: stat.size };
  } catch {
    return null;
  }
}

export function buildReleaseCatalog(
  releasesDir: string = getReleasesDirectory(),
  version = '1.0.0'
): ReleaseCatalogResponse {
  const manifest = readManifest(releasesDir);

  const androidApk = findFirstMatch(
    releasesDir,
    [/^ClassMesh-P2P-.*android.*\.apk$/i, /^app-(release|debug)\.apk$/i, /\.apk$/i],
    manifest
  );

  const androidStudioZip = findFirstMatch(
    releasesDir,
    [/^ClassMesh-P2P-.*-Android-Studio\.zip$/i, /android[-_]studio\.zip$/i],
    manifest
  );

  const winX64 = findFirstMatch(
    releasesDir,
    [/^ClassMesh-P2P-.*-win-x64(?:-Setup)?\.exe$/i, /^ClassMesh-P2P-.*-win-x64\.zip$/i],
    manifest
  );
  const winArm64 = findFirstMatch(
    releasesDir,
    [/^ClassMesh-P2P-.*-win-arm64(?:-Setup)?\.exe$/i, /^ClassMesh-P2P-.*-win-arm64\.zip$/i],
    manifest
  );
  const macArm64 = findFirstMatch(
    releasesDir,
    [/^ClassMesh-P2P-.*-mac-arm64\.dmg$/i, /^ClassMesh-P2P-.*-mac-arm64\.tar\.gz$/i],
    manifest
  );

  const toUrl = (match: { filename: string } | null) =>
    match ? `/api/releases/download/${encodeURIComponent(match.filename)}` : null;

  const androidMatch = androidApk ?? androidStudioZip;
  const androidKind: ReleaseArtifactKind = androidApk
    ? 'binary'
    : androidStudioZip
      ? 'android_studio'
      : 'unavailable';

  const items: ReleaseArtifactItem[] = [
    {
      id: 'android',
      platform: 'android',
      title: androidApk
        ? 'Android — Application Mobile (.apk)'
        : androidStudioZip
          ? 'Android Studio — Projet Mobile complet (.zip)'
          : 'Android Studio — Projet Mobile (.zip) · Compilation requise',
      archLabel: androidApk
        ? 'APK universel hors-ligne'
        : androidStudioZip
          ? 'Android 8+ · Projet autonome prêt à compiler (APK & Play Store AAB)'
          : 'Android 8+ · Archive Android Studio non générée',
      kind: androidKind,
      filename: androidMatch?.filename ?? null,
      downloadUrl: toUrl(androidMatch),
      sizeBytes: androidMatch?.sizeBytes ?? null,
      sha256: androidMatch?.sha256 ?? null,
      offlineCapable: true,
      canHostHub: false,
      summary: androidApk
        ? 'Fichier APK compilé prêt à transférer et installer directement sur vos téléphones Android.'
        : androidStudioZip
          ? 'Projet Android Studio complet et autonome (Capacitor + plugins Wi-Fi éphémère & Relais local inclus) pour compiler votre APK ou AAB en un clic.'
          : 'L’archive du projet Android Studio (.zip) n’est pas encore générée dans releases/. Exécutez « npm run build:android-studio » pour la créer.',
      installSteps: androidApk
        ? [
            'Transférez le fichier .apk sur vos téléphones Android puis ouvrez-le pour l’installer.',
            'Connectez-vous au Wi-Fi du Hub local pour récupérer les fichiers hors-ligne.',
          ]
        : androidStudioZip
          ? [
              'Téléchargez et décompressez le fichier .zip, puis ouvrez le dossier « ClassMesh-P2P-Android-Studio » dans Android Studio.',
              'Menu Build → Build APK(s) ou Generate Signed App Bundle (AAB) sans aucune installation npm requise.',
            ]
          : [
              'Exécutez « npm run build:android-studio » pour générer l’archive ClassMesh-P2P-1.0.0-Android-Studio.zip dans releases/.',
              'Vous pouvez aussi installer l’application mobile en accès anticipé via Google Play.',
            ],
      buildCommand: 'npm run build:android-studio',
    },
  ];

  const isWinX64Exe = Boolean(winX64?.filename.toLowerCase().endsWith('.exe'));
  items.push({
    id: 'win-x64',
    platform: 'windows',
    title: 'Windows PC — AMD / Intel (64 bits · x64)',
    archLabel: winX64
      ? isWinX64Exe
        ? 'x86_64 (AMD / Intel) · Installateur Setup (.exe) avec icône Bureau'
        : 'x86_64 (AMD / Intel) · ZIP vérifié (ClassMesh P2P.exe)'
      : 'x86_64 (AMD / Intel) · Installateur Setup (.exe) — Compilation requise',
    kind: winX64 ? 'binary' : 'unavailable',
    filename: winX64?.filename ?? null,
    downloadUrl: toUrl(winX64),
    sizeBytes: winX64?.sizeBytes ?? null,
    sha256: winX64?.sha256 ?? null,
    offlineCapable: true,
    canHostHub: true,
    summary: winX64
      ? isWinX64Exe
        ? 'Installateur Windows 10/11 (AMD & Intel) sans droit administrateur requis. Crée automatiquement l’icône ClassMesh P2P sur le Bureau avec serveur Hub hors-ligne intégré.'
        : 'Version autonome Windows 10/11 pour processeurs AMD et Intel (64 bits) avec serveur Hub local intégré + Wi-Fi Direct hors-ligne.'
      : 'L’installateur Windows x64 (.exe) n’est pas encore présent dans le dossier releases/ de cette instance. Compilez-le avec « npm run build:windows » ou configurez un lien GitHub Releases.',
    installSteps: winX64
      ? isWinX64Exe
        ? [
            'Ouvrez le fichier Setup (.exe) téléchargé puis cliquez sur Suivant → Installer (aucun droit administrateur requis).',
            'Une icône « ClassMesh P2P » est créée automatiquement sur votre Bureau et dans le Menu Démarrer.',
            'Autorisez l’accès sur les Réseaux privés si le pare-feu Windows affiche une alerte.',
          ]
        : [
            'Extrayez l’archive .zip puis double-cliquez sur « ClassMesh P2P.exe » (aucun Node.js ni droit administrateur requis).',
            'Autorisez l’accès sur les Réseaux privés si le pare-feu Windows affiche une alerte.',
          ]
      : [
          'Exécutez « npm run build:windows » sur ce serveur pour générer ClassMesh-P2P-win-x64-Setup.exe dans releases/.',
          'Ou renseignez VITE_WINDOWS_X64_URL vers votre fichier .exe publié sur GitHub Releases.',
        ],
    buildCommand: 'npm run build:windows',
  });

  const isWinArmExe = Boolean(winArm64?.filename.toLowerCase().endsWith('.exe'));
  items.push({
    id: 'win-arm64',
    platform: 'windows',
    title: 'Windows PC — Architecture ARM (ARM64)',
    archLabel: winArm64
      ? isWinArmExe
        ? 'ARM64 (Snapdragon / Surface ARM) · Installateur Setup (.exe) avec icône Bureau'
        : 'ARM64 (Snapdragon / Surface ARM) · ZIP vérifié (ClassMesh P2P.exe)'
      : 'ARM64 (Snapdragon / Surface ARM) · Installateur Setup (.exe) — Compilation requise',
    kind: winArm64 ? 'binary' : 'unavailable',
    filename: winArm64?.filename ?? null,
    downloadUrl: toUrl(winArm64),
    sizeBytes: winArm64?.sizeBytes ?? null,
    sha256: winArm64?.sha256 ?? null,
    offlineCapable: true,
    canHostHub: true,
    summary: winArm64
      ? isWinArmExe
        ? 'Installateur natif Windows 11 ARM64 (Snapdragon X, Surface Pro X) sans droit administrateur requis. Crée l’icône ClassMesh P2P sur le Bureau.'
        : 'Binaire natif Windows 11 ARM64 pour PC à processeur ARM (Snapdragon X, Surface Pro X) avec serveur Hub local intégré 100 % hors-ligne.'
      : 'L’installateur Windows ARM64 (.exe) n’est pas encore présent dans le dossier releases/ de cette instance. Compilez-le avec « npm run build:windows » ou configurez un lien GitHub Releases.',
    installSteps: winArm64
      ? isWinArmExe
        ? [
            'Ouvrez le fichier Setup (.exe) téléchargé puis suivez l’assistant d’installation.',
            'Lancez « ClassMesh P2P » depuis le raccourci créé sur votre Bureau.',
          ]
        : [
            'Extrayez l’archive .zip puis double-cliquez sur « ClassMesh P2P.exe ».',
            'Autorisez le port 3000 dans le pare-feu Windows pour les réseaux privés.',
          ]
      : [
          'Exécutez « npm run build:windows » sur ce serveur pour générer ClassMesh-P2P-win-arm64-Setup.exe dans releases/.',
          'Ou renseignez VITE_WINDOWS_ARM64_URL vers votre fichier .exe publié sur GitHub Releases.',
        ],
    buildCommand: 'npm run build:windows',
  });

  const isMacDmg = Boolean(macArm64?.filename.toLowerCase().endsWith('.dmg'));
  items.push({
    id: 'mac-arm64',
    platform: 'macos',
    title: 'macOS — Apple Silicon (M1 / M2 / M3 / M4 / M5)',
    archLabel: macArm64
      ? isMacDmg
        ? 'Apple Silicon (arm64) · Installateur natif (.dmg)'
        : 'Apple Silicon (arm64) · Bundle .app (.tar.gz) — .dmg compilable sur Mac'
      : 'Apple Silicon (arm64) · Installateur (.dmg) — Compilation requise',
    kind: macArm64 ? 'binary' : 'unavailable',
    filename: macArm64?.filename ?? null,
    downloadUrl: toUrl(macArm64),
    sizeBytes: macArm64?.sizeBytes ?? null,
    sha256: macArm64?.sha256 ?? null,
    offlineCapable: true,
    canHostHub: true,
    summary: macArm64
      ? isMacDmg
        ? 'Installateur macOS natif (.dmg) pour MacBook Air/Pro M1 à M5 avec serveur Hub hors-ligne intégré et autorisation Réseau local (macOS 15/26).'
        : 'Archive macOS Apple Silicon (M1 à M5) contenant « ClassMesh P2P.app » avec autorisation Réseau local (macOS 15/26). Un .dmg natif nécessite macOS (hdiutil) et se génère via « npm run build:mac:dmg ».'
      : 'L’archive macOS Apple Silicon (M1–M5) n’est pas encore présente dans releases/. Générez-la avec « npm run build:mac:dmg » (vrai .dmg sur macOS, .tar.gz vérifié sur Linux).',
    installSteps: macArm64
      ? isMacDmg
        ? [
            'Ouvrez le fichier .dmg puis glissez « ClassMesh P2P.app » dans Applications.',
            'Au premier lancement (app non signée Apple), exécutez la commande Terminal ci-dessous.',
            'Autorisez ClassMesh dans Réglages Système → Confidentialité et sécurité → Réseau local.',
          ]
        : [
            'Décompressez l’archive .tar.gz puis glissez « ClassMesh P2P.app » dans /Applications.',
            'Exécutez la commande Terminal ci-dessous pour lever la quarantaine macOS (app non signée).',
            'Activez ClassMesh dans Réglages Système → Confidentialité et sécurité → Réseau local.',
          ]
      : [
          'Sur macOS (M1–M5) : exécutez « npm run build:mac:dmg » pour générer un .dmg natif.',
          'Ou renseignez VITE_MACOS_ARM64_URL vers votre .dmg publié sur GitHub Releases.',
        ],
    firstLaunchCommand: 'xattr -cr "/Applications/ClassMesh P2P.app"',
    buildCommand: 'npm run build:mac:dmg',
  });

  return {
    version: manifest?.version || version,
    generatedAt: new Date().toISOString(),
    items,
  };
}
