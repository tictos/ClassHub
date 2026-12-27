import type { SharedFileMeta } from '../types/mesh.ts';

export function buildFileCatalogSignature(files: readonly SharedFileMeta[]): string {
  return files
    .map((f) =>
      [
        f.id,
        f.name,
        f.size,
        f.sha256,
        f.targetOs,
        f.category,
        f.downloadsCount,
        f.uploadedAt,
      ].join('|')
    )
    .join('\n');
}

export function hasFileCatalogChanged(
  prev: readonly SharedFileMeta[],
  next: readonly SharedFileMeta[]
): boolean {
  if (prev.length !== next.length) return true;
  return buildFileCatalogSignature(prev) !== buildFileCatalogSignature(next);
}

export function computeCatalogPollIntervalMs(options: {
  socketConnected: boolean;
  isNativeApp: boolean;
}): number {
  if (!options.socketConnected) {
    // Fast HTTP fallback while Socket.IO is disconnected, blocked, or stalled on a mobile LAN/hotspot
    return 2500;
  }
  if (options.isNativeApp) {
    // Native Android/iOS WebViews can hold half-open sockets briefly after screen lock or Wi-Fi roaming
    return 6000;
  }
  return 10000;
}
