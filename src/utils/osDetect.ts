import type { ResourceCategory, SharedFileMeta, TargetOS } from '../types/mesh.ts';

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
