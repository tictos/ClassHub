/**
 * Pure runtime detector for whether ClassMesh P2P is already running as an installed app
 * (Windows/Desktop Electron binary, Android Capacitor APK, or installed standalone PWA),
 * so the "Télécharger l'app" button is ONLY displayed when the user does not yet have the app installed.
 */

export interface AppInstallRuntimeEnv {
  isElectronBridge?: boolean;
  isCapacitorNative?: boolean;
  userAgent?: string;
  displayModeStandalone?: boolean;
  iosStandalone?: boolean;
  getInstalledRelatedApps?: () => Promise<Array<{ id?: string; platform?: string; url?: string }>>;
}

declare global {
  interface Window {
    classMeshDesktop?: {
      isElectron?: boolean;
      platform?: string;
    };
  }
}

function readBrowserEnv(): AppInstallRuntimeEnv {
  if (typeof window === 'undefined') return {};
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  const navAny = nav as (Navigator & {
    standalone?: boolean;
    getInstalledRelatedApps?: () => Promise<Array<{ id?: string; platform?: string; url?: string }>>;
  }) | undefined;

  let displayModeStandalone = false;
  try {
    if (typeof window.matchMedia === 'function') {
      displayModeStandalone =
        window.matchMedia('(display-mode: standalone)').matches ||
        window.matchMedia('(display-mode: window-controls-overlay)').matches ||
        window.matchMedia('(display-mode: minimal-ui)').matches;
    }
  } catch {
    displayModeStandalone = false;
  }

  return {
    isElectronBridge: Boolean(window.classMeshDesktop?.isElectron),
    isCapacitorNative: Boolean(window.Capacitor?.isNativePlatform?.()),
    userAgent: nav?.userAgent || '',
    displayModeStandalone,
    iosStandalone: Boolean(navAny?.standalone),
    getInstalledRelatedApps:
      typeof navAny?.getInstalledRelatedApps === 'function'
        ? () => navAny.getInstalledRelatedApps!()
        : undefined,
  };
}

/**
 * Synchronous check: returns true if running inside Electron desktop app,
 * Capacitor Android/iOS native app, or an installed standalone PWA.
 */
export function isAppInstalledSync(envOverride?: AppInstallRuntimeEnv): boolean {
  const env = envOverride ?? readBrowserEnv();
  if (env.isElectronBridge) return true;
  if (env.isCapacitorNative) return true;
  if (env.displayModeStandalone) return true;
  if (env.iosStandalone) return true;
  if (env.userAgent && /\bElectron\/\d+/i.test(env.userAgent)) return true;
  return false;
}

/**
 * Asynchronous check: extends synchronous detection with the browser's
 * `navigator.getInstalledRelatedApps()` API (detects installed Android APK / PWA from Chrome).
 */
export async function detectAppInstalledAsync(
  envOverride?: AppInstallRuntimeEnv
): Promise<boolean> {
  const env = envOverride ?? readBrowserEnv();
  if (isAppInstalledSync(env)) return true;

  if (typeof env.getInstalledRelatedApps === 'function') {
    try {
      const related = await env.getInstalledRelatedApps();
      if (Array.isArray(related) && related.length > 0) {
        return true;
      }
    } catch {
      // Ignore permission or unsupported browser errors
    }
  }

  return false;
}
