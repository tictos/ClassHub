import type { ClientArch, ResourceCategory, SharedFileMeta, TargetOS } from '../types/mesh.ts';

export function detectClientOS(userAgent?: string, platform?: string): TargetOS {
  const ua = (userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '')).toLowerCase();
  const plat = (platform ?? (typeof navigator !== 'undefined' ? navigator.platform : '')).toLowerCase();

  if (/iphone|ipad|ipod/.test(ua) || (plat === 'macintel' && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1)) {
    return 'ios';
  }
  if (/android/.test(ua)) {
    return 'android';
  }
  if (/win/.test(plat) || /windows/.test(ua)) {
    return 'windows';
  }
  if (/mac/.test(plat) || /macintosh|mac os x/.test(ua)) {
    return 'macos';
  }
  if (/linux|x11|ubuntu|debian|fedora/.test(ua) || /linux/.test(plat)) {
    return 'linux';
  }
  return 'all';
}

export function detectClientArchSync(userAgent?: string, platform?: string): ClientArch {
  const ua = (userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '')).toLowerCase();
  const plat = (platform ?? (typeof navigator !== 'undefined' ? navigator.platform : '')).toLowerCase();
  const combined = `${ua} ${plat}`;

  if (/\b(arm64|aarch64|armv8|woa|windows\s+arm)\b/.test(combined)) {
    return 'arm64';
  }
  if (/\b(win64|wow64|x86_64|x64|amd64|x86|intel)\b/.test(combined)) {
    return 'x64';
  }
  return 'unknown';
}

interface NavigatorUADataLike {
  getHighEntropyValues?: (hints: string[]) => Promise<{ architecture?: string; bitness?: string }>;
}

/**
 * Uses Chromium's modern User-Agent Client Hints API when available so Windows 11 ARM64
 * (which often freezes the legacy UA string to "Win64; x64") is detected accurately.
 */
export async function detectClientArchAsync(): Promise<ClientArch> {
  const fallback = detectClientArchSync();
  if (typeof navigator === 'undefined') return fallback;

  const uaData = (navigator as Navigator & { userAgentData?: NavigatorUADataLike }).userAgentData;
  if (uaData?.getHighEntropyValues) {
    try {
      const hints = await uaData.getHighEntropyValues(['architecture', 'bitness']);
      const arch = (hints.architecture || '').toLowerCase();
      if (arch.includes('arm')) return 'arm64';
      if (arch.includes('x86')) return 'x64';
    } catch {
      // Permission denied or unsupported browser; fall back to UA parsing
    }
  }
  return fallback;
}

export function getOSLabel(os: TargetOS): string {
  switch (os) {
    case 'windows':
      return 'Windows';
    case 'macos':
      return 'macOS';
    case 'linux':
      return 'Linux';
    case 'android':
      return 'Android';
    case 'ios':
      return 'iOS / iPadOS';
    default:
      return 'Tous OS';
  }
}

export function getCategoryLabel(category: ResourceCategory): string {
  switch (category) {
    case 'course':
      return 'Support de cours';
    case 'software':
      return 'Logiciel lourd';
    case 'archive':
      return 'Archive / TP';
  }
}

export function inferTargetOSFromFilename(filename: string): TargetOS {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.exe') || lower.endsWith('.msi')) return 'windows';
  if (lower.endsWith('.dmg') || lower.endsWith('.pkg')) return 'macos';
  if (lower.endsWith('.deb') || lower.endsWith('.rpm') || lower.endsWith('.appimage')) return 'linux';
  if (lower.endsWith('.apk')) return 'android';
  if (lower.endsWith('.ipa')) return 'ios';
  return 'all';
}

export function inferCategoryFromFilename(filename: string): ResourceCategory {
  const lower = filename.toLowerCase();
  if (/\.(exe|msi|dmg|pkg|deb|rpm|appimage|apk|ipa)$/.test(lower)) return 'software';
  if (/\.(zip|tar|gz|7z|rar)$/.test(lower)) return 'archive';
  return 'course';
}

export function isFileRecommendedForOS(
  file: Pick<SharedFileMeta, 'targetOs' | 'category'>,
  clientOs: TargetOS
): boolean {
  if (clientOs === 'all') return file.targetOs === 'all';
  if (file.targetOs === clientOs) return true;
  return false;
}
