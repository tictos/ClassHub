import type { SharedFileMeta } from '../types/mesh.ts';

/**
 * Pure reliability primitives for HybridTransferEngine.
 * Solves the classic P2P "97% endgame stall" when multiple devices download simultaneously
 * over a local Wi-Fi card or when one peer's screen turns off mid-transfer.
 */

export const PEER_COOLDOWN_MS = 25_000;
export const DEFAULT_HTTP_CHUNK_TIMEOUT_MS = 12_000;
export const DEFAULT_HTTP_MAX_RETRIES = 4;

/**
 * Exact expected byte length of a given chunk index for a file.
 * Used to detect truncated Wi-Fi HTTP/P2P transfers immediately.
 */
export function getExpectedChunkLength(
  file: Pick<SharedFileMeta, 'size' | 'chunkSize' | 'totalChunks'>,
  chunkIndex: number
): number {
  if (chunkIndex < 0 || chunkIndex >= file.totalChunks || file.size <= 0) return 0;
  const start = chunkIndex * file.chunkSize;
  const end = Math.min(file.size - 1, start + file.chunkSize - 1);
  return Math.max(0, end - start + 1);
}

/**
 * BitTorrent-style Endgame threshold: for the final 5% (or final 3 chunks),
 * bypass slow P2P retries and complete fast via HTTP Range so downloads never stall at 97%.
 */
export function isEndgamePhase(completedChunks: number, totalChunks: number): boolean {
  if (totalChunks <= 0) return false;
  const remaining = totalChunks - completedChunks;
  if (remaining <= 0) return false;
  return remaining <= Math.max(3, Math.ceil(totalChunks * 0.05));
}

/**
 * Tracks peer health so unresponsive or sleeping mobile devices are temporarily skipped
 * instead of causing repeated 6-second timeout loops on every single remaining chunk.
 */
export class PeerHealthTracker {
  private cooldownUntil = new Map<string, number>();
  private failureCounts = new Map<string, number>();

  recordFailure(peerId: string, nowMs = Date.now(), baseCooldownMs = PEER_COOLDOWN_MS): void {
    const count = (this.failureCounts.get(peerId) ?? 0) + 1;
    this.failureCounts.set(peerId, count);
    // Exponential cooldown capped at 90s so repeatedly dead/sleeping peers don't slow down the swarm
    const duration = Math.min(90_000, baseCooldownMs * Math.pow(1.6, Math.min(count - 1, 3)));
    this.cooldownUntil.set(peerId, nowMs + duration);
  }

  recordSuccess(peerId: string): void {
    this.failureCounts.delete(peerId);
    this.cooldownUntil.delete(peerId);
  }

  clearPeer(peerId: string): void {
    this.failureCounts.delete(peerId);
    this.cooldownUntil.delete(peerId);
  }

  isHealthy(peerId: string, nowMs = Date.now()): boolean {
    const until = this.cooldownUntil.get(peerId);
    if (!until) return true;
    if (nowMs >= until) {
      this.cooldownUntil.delete(peerId);
      return true;
    }
    return false;
  }

  filterHealthyPeers(peerIds: string[], nowMs = Date.now()): string[] {
    return peerIds.filter((id) => this.isHealthy(id, nowMs));
  }
}

/**
 * Runs an async fetch operation with a hard AbortController timeout and exponential backoff retries.
 * Guarantees that a single half-open Wi-Fi TCP connection can NEVER hang a download forever.
 */
export async function executeWithTimeoutAndRetry<T>(
  operation: (signal: AbortSignal, attempt: number) => Promise<T>,
  options: {
    timeoutMs?: number;
    maxRetries?: number;
    baseDelayMs?: number;
    isAborted?: () => boolean;
  } = {}
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_HTTP_CHUNK_TIMEOUT_MS;
  const maxRetries = Math.max(1, options.maxRetries ?? DEFAULT_HTTP_MAX_RETRIES);
  const baseDelayMs = options.baseDelayMs ?? 350;

  let lastError: Error = new Error('Erreur réseau pendant le transfert.');

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    if (options.isAborted?.()) {
      throw new Error('Transfert annulé.');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const result = await operation(controller.signal, attempt);
      clearTimeout(timer);
      return result;
    } catch (err) {
      clearTimeout(timer);
      if (options.isAborted?.()) {
        throw new Error('Transfert annulé.');
      }
      const isTimeout = err instanceof DOMException && err.name === 'AbortError';
      lastError = isTimeout
        ? new Error(`Délai HTTP dépassé (${Math.round(timeoutMs / 1000)}s)`)
        : err instanceof Error
          ? err
          : new Error('Échec de réception du bloc.');

      if (attempt < maxRetries - 1) {
        const waitMs = Math.min(2500, baseDelayMs * Math.pow(1.8, attempt));
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
    }
  }

  throw lastError;
}

/**
 * Safari (desktop and all iOS WebKit browsers) invalidates async programmatic blob downloads
 * after short awaits. Routing those browsers straight to synchronous HTTP Content-Disposition streams
 * guarantees 1-click downloads directly into the OS Downloads folder.
 */
export function isSafariOrIOS(userAgent?: string): boolean {
  const ua =
    userAgent ??
    (typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string'
      ? navigator.userAgent
      : '');
  if (!ua) return false;
  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  return (
    /Safari/i.test(ua) &&
    !/Chrome|Chromium|Edg|OPR|Firefox|Android|CriOS|FxiOS|EdgiOS/i.test(ua)
  );
}

/**
 * Decides whether downloadFile() should trigger an immediate synchronous native stream download
 * before any `await` so the file starts saving straight into Téléchargements on the first click.
 */
export function shouldUseImmediateStreamDownload(options: {
  isChunkedP2P: boolean;
  webrtcSupported: boolean;
  forceHttpFallback: boolean;
  isNativeApp: boolean;
  userAgent?: string;
}): boolean {
  if (options.isNativeApp) return true;
  if (!options.isChunkedP2P) return true;
  if (options.forceHttpFallback || !options.webrtcSupported) return true;
  if (isSafariOrIOS(options.userAgent)) return true;
  return false;
}

