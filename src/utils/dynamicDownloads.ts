import type { AppDistributionConfig } from '../config/appDistribution.ts';
import type { ClientArch, TargetOS } from '../types/mesh.ts';

export interface MinimalReleaseArtifact {
  id: 'android' | 'win-x64' | 'win-arm64' | 'mac-arm64';
  platform: 'android' | 'windows' | 'macos';
  title: string;
  archLabel: string;
  kind: 'binary' | 'android_studio' | 'unavailable';
  filename: string | null;
  downloadUrl: string | null;
  sizeBytes: number | null;
  sha256: string | null;
}

export interface DynamicDownloadCTA {
  /** Short button text for the header/top bar */
  topBarLabel: string;
  /** Detailed primary CTA label for Landing/Modal/Relay */
  primaryLabel: string;
  /** Subtitle explaining why this package matches the user's device */
  deviceSummary: string;
  /** Target platform badge */
  badge: string;
  /** Resolved action kind */
  action:
    | { type: 'catalog_item'; itemId: 'android' | 'win-x64' | 'win-arm64' | 'mac-arm64' }
    | { type: 'external_url'; url: string; label: string; isPlayStore: boolean }
    | { type: 'open_modal' };
  /** Optional secondary link (e.g. Play Store Testing opt-in alongside GitHub APK) */
  secondaryAction?: {
    url: string;
    label: string;
    isPlayStore: boolean;
  };
}

/**
 * Resolves the exact download CTA adapted to the visitor's OS & CPU architecture.
 * - Windows x64 -> direct Windows AMD/Intel binary
 * - Windows ARM64 -> direct Windows ARM64 binary
 * - Android -> direct signed APK (local releases/ APK OR external GitHub Releases URL) + optional Play Store test opt-in
 * - Other OS (macOS / Linux / iOS) -> opens catalog modal with compatible guidance
 */
export function resolveDynamicDownloadCTA(
  clientOs: TargetOS,
  clientArch: ClientArch,
  catalogItems: MinimalReleaseArtifact[],
  distribution: AppDistributionConfig
): DynamicDownloadCTA {
  const byId = new Map(catalogItems.map((item) => [item.id, item]));

  if (clientOs === 'windows') {
    const isArm = clientArch === 'arm64';
    const preferredId: 'win-arm64' | 'win-x64' = isArm ? 'win-arm64' : 'win-x64';
    const fallbackId: 'win-x64' | 'win-arm64' = isArm ? 'win-x64' : 'win-arm64';
    const preferred = byId.get(preferredId);
    const fallback = byId.get(fallbackId);
    const matched =
      preferred?.kind === 'binary' && preferred.downloadUrl
        ? preferred
        : fallback?.kind === 'binary' && fallback.downloadUrl
          ? fallback
          : undefined;

    const externalWinUrl = (
      isArm ? distribution.windowsArm64Url || '' : distribution.windowsX64Url || ''
    ).trim();

    const hasExe = Boolean(matched?.filename?.toLowerCase().endsWith('.exe'));

    if (isArm) {
      return {
        topBarLabel: 'Télécharger (Windows ARM)',
        primaryLabel: hasExe ? 'Installateur Windows ARM64 (.exe)' : 'Télécharger pour Windows ARM64',
        deviceSummary: hasExe
          ? 'Appareil détecté : PC Windows ARM64 — Installateur Setup (.exe) avec icône sur le Bureau.'
          : 'Appareil détecté : PC Windows ARM64 (Snapdragon / Surface ARM).',
        badge: 'Compatible avec votre PC (ARM64)',
        action: matched
          ? { type: 'catalog_item', itemId: matched.id }
          : externalWinUrl
            ? {
                type: 'external_url',
                url: externalWinUrl,
                label: 'Télécharger l’installateur Windows ARM64 (.exe)',
                isPlayStore: false,
              }
            : { type: 'open_modal' },
      };
    }

    return {
      topBarLabel: 'Télécharger (Windows PC)',
      primaryLabel: hasExe ? 'Installateur Windows (.exe)' : 'Télécharger pour Windows (AMD / Intel)',
      deviceSummary: hasExe
        ? 'Appareil détecté : PC Windows 64 bits — Installateur Setup (.exe) avec icône sur le Bureau.'
        : 'Appareil détecté : PC Windows 64 bits (AMD / Intel).',
      badge: 'Compatible avec votre PC (x64)',
      action: matched
        ? { type: 'catalog_item', itemId: matched.id }
        : externalWinUrl
          ? {
              type: 'external_url',
              url: externalWinUrl,
              label: 'Télécharger l’installateur Windows (.exe)',
              isPlayStore: false,
            }
          : { type: 'open_modal' },
    };
  }

  if (clientOs === 'android') {
    const localAndroidItem = byId.get('android');
    const hasLocalApk = localAndroidItem?.kind === 'binary' && Boolean(localAndroidItem.downloadUrl);
    const externalApkUrl = distribution.androidSignedApkUrl.trim();
    const playStoreUrl = distribution.playStoreTestingUrl.trim();
    const testerGroupUrl = (
      distribution.playStoreTestersGroupUrl ||
      distribution.playStoreTesterSignupUrl ||
      ''
    ).trim();

    if (hasLocalApk) {
      return {
        topBarLabel: 'Télécharger l’APK',
        primaryLabel: 'Télécharger l’app Android (APK)',
        deviceSummary: 'Appareil détecté : Smartphone / Tablette Android — APK hors-ligne prêt.',
        badge: 'Compatible avec votre Android',
        action: { type: 'catalog_item', itemId: 'android' },
        secondaryAction: playStoreUrl
          ? { url: playStoreUrl, label: 'Rejoindre le test Google Play', isPlayStore: true }
          : undefined,
      };
    }

    if (externalApkUrl) {
      return {
        topBarLabel: 'Télécharger l’APK',
        primaryLabel: 'Télécharger l’APK Android signé',
        deviceSummary: 'Appareil détecté : Android — Téléchargement direct de votre APK signé (GitHub).',
        badge: 'APK signé · Compatible Android',
        action: {
          type: 'external_url',
          url: externalApkUrl,
          label: 'Télécharger l’APK Android signé',
          isPlayStore: false,
        },
        secondaryAction: playStoreUrl
          ? { url: playStoreUrl, label: 'Accès Testeur Google Play', isPlayStore: true }
          : undefined,
      };
    }

    if (playStoreUrl) {
      return {
        topBarLabel: 'Accès anticipé Android',
        primaryLabel: 'Tester sur Google Play (Android)',
        deviceSummary: testerGroupUrl
          ? 'Application en accès anticipé : rejoignez d’abord le Google Group des testeurs, puis ouvrez le lien Google Play.'
          : 'Appareil détecté : Android — Inscription et installation via le canal Test Google Play.',
        badge: 'Accès anticipé · Google Play',
        action: {
          type: 'external_url',
          url: playStoreUrl,
          label: 'Installer via Google Play (Test)',
          isPlayStore: true,
        },
        secondaryAction: testerGroupUrl
          ? {
              url: testerGroupUrl,
              label: '1. Rejoindre le Google Group testeurs',
              isPlayStore: false,
            }
          : undefined,
      };
    }

    return {
      topBarLabel: 'App Android',
      primaryLabel: 'Télécharger l’app Android',
      deviceSummary: 'Appareil détecté : Android — Application mobile disponible via le programme de test Google Play.',
      badge: 'Android détecté',
      action: { type: 'open_modal' },
    };
  }

  if (clientOs === 'macos') {
    const macItem = byId.get('mac-arm64');
    const hasLocalMac = macItem?.kind === 'binary' && Boolean(macItem.downloadUrl);
    const hasDmg = Boolean(macItem?.filename?.toLowerCase().endsWith('.dmg'));
    const externalMacUrl = (distribution.macosArm64Url || '').trim();

    return {
      topBarLabel: 'Télécharger (macOS)',
      primaryLabel: hasLocalMac
        ? hasDmg
          ? 'Installateur macOS Apple Silicon (.dmg)'
          : 'Télécharger macOS Apple Silicon (.tar.gz)'
        : 'Télécharger pour macOS (M1–M5)',
      deviceSummary: hasLocalMac
        ? hasDmg
          ? 'Appareil détecté : Mac Apple Silicon (M1–M5) — Installateur natif (.dmg).'
          : 'Appareil détecté : Mac Apple Silicon (M1–M5) — Bundle .app (.tar.gz) prêt à copier dans Applications.'
        : 'Appareil détecté : macOS Apple Silicon (M1–M5).',
      badge: 'Compatible MacBook M1–M5',
      action: hasLocalMac
        ? { type: 'catalog_item', itemId: 'mac-arm64' }
        : externalMacUrl
          ? {
              type: 'external_url',
              url: externalMacUrl,
              label: 'Télécharger l’installateur macOS (.dmg)',
              isPlayStore: false,
            }
          : { type: 'open_modal' },
    };
  }

  return {
    topBarLabel: 'Télécharger l’app',
    primaryLabel: 'Télécharger l’application (Windows, macOS & Android)',
    deviceSummary:
      'Choisissez la version adaptée à vos appareils (Windows x64/ARM64, macOS M1–M5 ou Android).',
    badge: 'Windows, macOS & Android',
    action: { type: 'open_modal' },
  };
}
