const HUB_ORIGIN_STORAGE_KEY = 'classmesh_native_hub_origin';

declare global {
  interface Window {
    Capacitor?: {
      isNativePlatform?: () => boolean;
      getPlatform?: () => string;
    };
  }
}

export function isNativeCapacitorApp(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(window.Capacitor?.isNativePlatform?.());
}

export function normalizeHubOriginInput(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  let candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    // Default local classroom Hub port is 3000 when user types only a bare LAN IP like 192.168.1.25
    if (!parsed.port && /^\d{1,3}(\.\d{1,3}){3}$/.test(parsed.hostname)) {
      parsed.port = '3000';
    }
    candidate = parsed.origin;
  } catch {
    // Keep cleaned string
  }
  return candidate.replace(/\/+$/, '');
}

export function getInitialNativeHubOriginInput(savedOrigin: string): string {
  return normalizeHubOriginInput(savedOrigin);
}

export function getSavedHubOrigin(): string {
  if (typeof window === 'undefined') return '';
  try {
    return normalizeHubOriginInput(window.localStorage.getItem(HUB_ORIGIN_STORAGE_KEY) || '');
  } catch {
    return '';
  }
}

export function setSavedHubOrigin(origin: string): string {
  const normalized = normalizeHubOriginInput(origin);
  if (typeof window !== 'undefined') {
    try {
      if (normalized) {
        window.localStorage.setItem(HUB_ORIGIN_STORAGE_KEY, normalized);
      } else {
        window.localStorage.removeItem(HUB_ORIGIN_STORAGE_KEY);
      }
    } catch {
      // ignore storage errors
    }
  }
  return normalized;
}

export function getHubApiBase(): string {
  if (!isNativeCapacitorApp()) return '';
  return getSavedHubOrigin();
}

export function hubUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const base = getHubApiBase();
  if (!base) return path;
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

export function getHubSocketOrigin(): string {
  if (typeof window === 'undefined') return '';
  if (isNativeCapacitorApp()) {
    return getSavedHubOrigin() || window.location.origin;
  }
  return window.location.origin;
}
