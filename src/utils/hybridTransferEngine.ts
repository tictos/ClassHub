import type { Socket } from 'socket.io-client';
import type {
  ChunkAssignmentPlan,
  SharedFileMeta,
  TransferProgressState,
} from '../types/mesh.ts';
import { ChunkStorage } from './chunkStorage.ts';
import { hubUrl, isNativeCapacitorApp } from './hubOrigin.ts';
import {
  downloadFileToAndroidDownloads,
  isAndroidNativeDownloadAvailable,
} from './nativeDownload.ts';
import {
  DEFAULT_HTTP_CHUNK_TIMEOUT_MS,
  DEFAULT_HTTP_MAX_RETRIES,
  PeerHealthTracker,
  executeWithTimeoutAndRetry,
  getExpectedChunkLength,
  isEndgamePhase,
  shouldUseImmediateStreamDownload,
} from './transferReliability.ts';

/**
 * Moteur de transfert Hybride (HTTP Range + WebRTC Mesh P2P 100% hors-ligne)
 * - Utilise strictement `iceServers: []` (aucune dépendance STUN/TURN internet)
 * - Découpe les échanges DataChannel en trames de 16 Ko avec backpressure SCTP sécurisé
 * - Anti-blocage 97% : cooldown des pairs en veille/injoignables, mode Endgame HTTP rapide,
 *   timeout + retry automatique sur chaque chunk HTTP, et passe de vérification avant assemblage
 */
const DC_SLICE_SIZE = 16 * 1024;
const P2P_CONNECT_TIMEOUT_MS = 2200;
const P2P_REQUEST_TIMEOUT_MS = 3200;

interface ControlRequestMessage {
  type: 'chunk-req';
  requestId: string;
  fileId: string;
  chunkIndex: number;
}

interface ControlMetaMessage {
  type: 'chunk-meta';
  requestId: string;
  fileId: string;
  chunkIndex: number;
  totalBytes: number;
  slices: number;
}

interface ControlErrorMessage {
  type: 'chunk-err';
  requestId: string;
  reason: string;
}

type ControlMessage = ControlRequestMessage | ControlMetaMessage | ControlErrorMessage;

interface PendingPeerChunk {
  remotePeerId: string;
  fileId: string;
  chunkIndex: number;
  expectedBytes: number;
  expectedSlices: number;
  receivedSlices: Map<number, Uint8Array>;
  resolve: (data: ArrayBuffer) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PeerLink {
  peerId: string;
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
  readyPromise: Promise<RTCDataChannel>;
  resolveReady: (dc: RTCDataChannel) => void;
  rejectReady: (err: Error) => void;
  settled: boolean;
}

interface WakeLockSentinelLike {
  release: () => Promise<void>;
}

function encodeBinarySlice(requestId: string, sliceIndex: number, payload: Uint8Array): ArrayBuffer {
  const headerBytes = new TextEncoder().encode(JSON.stringify({ r: requestId, s: sliceIndex }));
  const frame = new Uint8Array(4 + headerBytes.length + payload.length);
  const view = new DataView(frame.buffer);
  view.setUint32(0, headerBytes.length, false);
  frame.set(headerBytes, 4);
  frame.set(payload, 4 + headerBytes.length);
  return frame.buffer;
}

function decodeBinarySlice(buffer: ArrayBuffer): { requestId: string; sliceIndex: number; payload: Uint8Array } | null {
  if (buffer.byteLength < 6) return null;
  const view = new DataView(buffer);
  const headerLen = view.getUint32(0, false);
  if (headerLen <= 0 || 4 + headerLen > buffer.byteLength) return null;
  try {
    const headerStr = new TextDecoder().decode(new Uint8Array(buffer, 4, headerLen));
    const parsed = JSON.parse(headerStr) as { r?: string; s?: number };
    if (typeof parsed.r !== 'string' || typeof parsed.s !== 'number') return null;
    return {
      requestId: parsed.r,
      sliceIndex: parsed.s,
      payload: new Uint8Array(buffer, 4 + headerLen),
    };
  } catch {
    return null;
  }
}

async function verifyBlobSha256(blob: Blob, expectedHex: string): Promise<boolean> {
  if (
    !expectedHex ||
    expectedHex.length !== 64 ||
    typeof crypto === 'undefined' ||
    !crypto.subtle
  ) {
    return true;
  }
  const buffer = await blob.arrayBuffer();
  const digestBuf = await crypto.subtle.digest('SHA-256', buffer);
  const actualHex = Array.from(new Uint8Array(digestBuf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return actualHex.toLowerCase() === expectedHex.toLowerCase();
}

export class HybridTransferEngine {
  readonly storage = new ChunkStorage();
  readonly webrtcSupported: boolean;

  private socket: Socket;
  private token: string;
  private localPeerId: string;
  private onProgress: (fileId: string, state: TransferProgressState) => void;

  private peers = new Map<string, PeerLink>();
  private pendingRequests = new Map<string, PendingPeerChunk>();
  private peerHealth = new PeerHealthTracker();
  // fileId -> chunkIndex -> Set<peerId>
  private knownPeerChunks = new Map<string, Map<number, Set<string>>>();
  private activeDownloads = new Map<string, TransferProgressState>();
  private inProgressFileIds = new Set<string>();
  private downloadedBlobs = new Map<string, Blob>();
  private nativeDownloadedUris = new Map<string, string>();
  private forceHttpFallback = false;
  private destroyed = false;
  private wakeLockSentinel: WakeLockSentinelLike | null = null;

  constructor(opts: {
    socket: Socket;
    token: string;
    localPeerId: string;
    onProgress: (fileId: string, state: TransferProgressState) => void;
  }) {
    this.socket = opts.socket;
    this.token = opts.token;
    this.localPeerId = opts.localPeerId;
    this.onProgress = opts.onProgress;
    this.webrtcSupported =
      typeof window !== 'undefined' && typeof window.RTCPeerConnection !== 'undefined';

    this.bindSignalingEvents();
  }

  setForceHttpFallback(enabled: boolean): void {
    this.forceHttpFallback = enabled;
  }

  getConnectedPeerCount(): number {
    let count = 0;
    for (const link of this.peers.values()) {
      if (link.dc && link.dc.readyState === 'open') count += 1;
    }
    return count;
  }

  /**
   * Returns a verified Blob for a completed download so a student can immediately
   * republish it when becoming a Wave 2+ Cascade Relay Hub.
   */
  async getDownloadedBlob(file: SharedFileMeta): Promise<Blob | null> {
    const cached = this.downloadedBlobs.get(file.id);
    if (cached) return cached;
    if (file.isChunkedP2P) {
      try {
        return await this.storage.assembleBlob(file.id, file.totalChunks, file.mimeType);
      } catch {
        return null;
      }
    }
    return null;
  }

  getNativeUri(fileId: string): string | null {
    return this.nativeDownloadedUris.get(fileId) ?? null;
  }

  private async acquireWakeLock(): Promise<void> {
    if (typeof navigator === 'undefined') return;
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
    };
    if (!nav.wakeLock || this.wakeLockSentinel) return;
    try {
      this.wakeLockSentinel = await nav.wakeLock.request('screen');
    } catch {
      // WakeLock unsupported or denied by power-saver mode
    }
  }

  private async releaseWakeLockIfIdle(): Promise<void> {
    if (this.inProgressFileIds.size > 0 || !this.wakeLockSentinel) return;
    const sentinel = this.wakeLockSentinel;
    this.wakeLockSentinel = null;
    try {
      await sentinel.release();
    } catch {
      // ignore
    }
  }

  private bindSignalingEvents(): void {
    this.socket.on('swarm:peer-has-chunk', this.handlePeerHasChunk);
    this.socket.on('swarm:peer-left', this.handlePeerLeft);
    this.socket.on('swarm:peer-sleeping', this.handlePeerSleeping);
    this.socket.on('webrtc:offer', this.handleRemoteOffer);
    this.socket.on('webrtc:answer', this.handleRemoteAnswer);
    this.socket.on('webrtc:ice', this.handleRemoteIce);
  }

  private handlePeerHasChunk = (payload: { peerId: string; fileId: string; chunkIndex: number }) => {
    if (!payload || payload.peerId === this.localPeerId) return;
    let fileMap = this.knownPeerChunks.get(payload.fileId);
    if (!fileMap) {
      fileMap = new Map();
      this.knownPeerChunks.set(payload.fileId, fileMap);
    }
    let set = fileMap.get(payload.chunkIndex);
    if (!set) {
      set = new Set();
      fileMap.set(payload.chunkIndex, set);
    }
    set.add(payload.peerId);
  };

  private handlePeerSleeping = (payload: { peerId: string }) => {
    if (!payload?.peerId) return;
    // Peer locked its screen -> close stalled DataChannel and cooldown so downloads don't hang on it
    this.peerHealth.recordFailure(payload.peerId);
    this.closePeer(payload.peerId, 'Appareil passé en veille');
  };

  private handlePeerLeft = (payload: { peerId: string }) => {
    if (!payload?.peerId) return;
    this.peerHealth.clearPeer(payload.peerId);
    this.closePeer(payload.peerId, 'Pair déconnecté');
    for (const fileMap of this.knownPeerChunks.values()) {
      for (const owners of fileMap.values()) {
        owners.delete(payload.peerId);
      }
    }
  };

  private createPeerLink(remotePeerId: string, initiator: boolean): PeerLink {
    const existing = this.peers.get(remotePeerId);
    if (
      existing &&
      existing.pc.connectionState !== 'failed' &&
      existing.pc.connectionState !== 'closed' &&
      existing.pc.connectionState !== 'disconnected'
    ) {
      return existing;
    }

    if (existing) {
      this.closePeer(remotePeerId, 'Réinitialisation de la connexion P2P');
    }

    // Strictement hors-ligne : aucun serveur STUN/TURN externe
    const pc = new RTCPeerConnection({ iceServers: [] });
    let resolveReady!: (dc: RTCDataChannel) => void;
    let rejectReady!: (err: Error) => void;
    const readyPromise = new Promise<RTCDataChannel>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    // Prevent unhandled rejection warnings when a background link closes cleanly
    readyPromise.catch(() => undefined);

    const link: PeerLink = {
      peerId: remotePeerId,
      pc,
      dc: null,
      readyPromise,
      resolveReady: (dc) => {
        if (!link.settled) {
          link.settled = true;
          resolveReady(dc);
        }
      },
      rejectReady: (err) => {
        if (!link.settled) {
          link.settled = true;
          rejectReady(err);
        }
      },
      settled: false,
    };
    this.peers.set(remotePeerId, link);

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.socket.emit('webrtc:ice', {
          targetPeerId: remotePeerId,
          candidate: event.candidate.toJSON(),
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (
        pc.connectionState === 'failed' ||
        pc.connectionState === 'closed' ||
        pc.connectionState === 'disconnected'
      ) {
        this.closePeer(remotePeerId, `Connexion WebRTC ${pc.connectionState}`);
      }
    };

    pc.ondatachannel = (event) => {
      this.attachDataChannel(link, event.channel);
    };

    if (initiator) {
      const dc = pc.createDataChannel('classmesh-chunks', { ordered: true });
      this.attachDataChannel(link, dc);

      pc.createOffer()
        .then((offer) => pc.setLocalDescription(offer))
        .then(() => {
          this.socket.emit('webrtc:offer', {
            targetPeerId: remotePeerId,
            sdp: pc.localDescription,
          });
        })
        .catch((err) => {
          link.rejectReady(err instanceof Error ? err : new Error('Offre WebRTC échouée'));
          this.closePeer(remotePeerId, 'Offre WebRTC échouée');
        });
    }

    return link;
  }

  private attachDataChannel(link: PeerLink, dc: RTCDataChannel): void {
    link.dc = dc;
    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = 128 * 1024;

    dc.onopen = () => {
      link.resolveReady(dc);
    };

    dc.onerror = () => {
      link.rejectReady(new Error('Canal WebRTC interrompu'));
      this.closePeer(link.peerId, 'Erreur DataChannel');
    };

    dc.onclose = () => {
      this.closePeer(link.peerId, 'DataChannel fermé');
    };

    dc.onmessage = (event) => {
      if (typeof event.data === 'string') {
        void this.handleControlMessage(link, event.data);
      } else if (event.data instanceof ArrayBuffer) {
        this.handleBinaryFrame(event.data);
      }
    };
  }

  private handleRemoteOffer = async (payload: { fromPeerId: string; sdp: RTCSessionDescriptionInit }) => {
    if (!this.webrtcSupported || this.destroyed || !payload?.fromPeerId || !payload?.sdp) return;
    try {
      const link = this.createPeerLink(payload.fromPeerId, false);
      await link.pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
      const answer = await link.pc.createAnswer();
      await link.pc.setLocalDescription(answer);
      this.socket.emit('webrtc:answer', {
        targetPeerId: payload.fromPeerId,
        sdp: link.pc.localDescription,
      });
    } catch {
      this.closePeer(payload.fromPeerId, 'Réponse offre WebRTC échouée');
    }
  };

  private handleRemoteAnswer = async (payload: { fromPeerId: string; sdp: RTCSessionDescriptionInit }) => {
    const link = this.peers.get(payload?.fromPeerId);
    if (!link || !payload?.sdp) return;
    try {
      if (link.pc.signalingState === 'have-local-offer') {
        await link.pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
      }
    } catch {
      this.closePeer(payload.fromPeerId, 'Réponse WebRTC invalide');
    }
  };

  private handleRemoteIce = async (payload: { fromPeerId: string; candidate: RTCIceCandidateInit }) => {
    const link = this.peers.get(payload?.fromPeerId);
    if (!link || !payload?.candidate) return;
    try {
      await link.pc.addIceCandidate(new RTCIceCandidate(payload.candidate));
    } catch {
      // Ignore late or duplicate ICE candidates
    }
  };

  private async handleControlMessage(link: PeerLink, raw: string): Promise<void> {
    let msg: ControlMessage;
    try {
      msg = JSON.parse(raw) as ControlMessage;
    } catch {
      return;
    }

    if (msg.type === 'chunk-req') {
      const dc = link.dc;
      if (!dc || dc.readyState !== 'open') return;
      const chunkBuf = await this.storage.getChunk(msg.fileId, msg.chunkIndex);
      if (!chunkBuf) {
        try {
          dc.send(
            JSON.stringify({
              type: 'chunk-err',
              requestId: msg.requestId,
              reason: 'Chunk non disponible localement',
            } satisfies ControlErrorMessage)
          );
        } catch {
          // ignore send error on closing channel
        }
        return;
      }

      const bytes = new Uint8Array(chunkBuf);
      const totalSlices = Math.max(1, Math.ceil(bytes.length / DC_SLICE_SIZE));
      try {
        dc.send(
          JSON.stringify({
            type: 'chunk-meta',
            requestId: msg.requestId,
            fileId: msg.fileId,
            chunkIndex: msg.chunkIndex,
            totalBytes: bytes.length,
            slices: totalSlices,
          } satisfies ControlMetaMessage)
        );

        for (let s = 0; s < totalSlices; s++) {
          if (dc.readyState !== 'open' || this.destroyed) return;
          // Backpressure control so we never overflow mobile SCTP buffers
          if (dc.bufferedAmount > 512 * 1024) {
            await new Promise<void>((resolve) => {
              let done = false;
              const finish = () => {
                if (done) return;
                done = true;
                dc.removeEventListener('bufferedamountlow', finish);
                resolve();
              };
              dc.addEventListener('bufferedamountlow', finish);
              setTimeout(finish, 120);
            });
          }
          if (dc.readyState !== 'open' || this.destroyed) return;
          const slice = bytes.subarray(s * DC_SLICE_SIZE, (s + 1) * DC_SLICE_SIZE);
          dc.send(encodeBinarySlice(msg.requestId, s, slice));
        }
      } catch {
        // Channel saturated or closed mid-send; close cleanly so receiver falls back immediately
        this.closePeer(link.peerId, 'Saturation DataChannel');
      }
      return;
    }

    if (msg.type === 'chunk-meta') {
      const pending = this.pendingRequests.get(msg.requestId);
      if (pending) {
        pending.expectedBytes = msg.totalBytes;
        pending.expectedSlices = msg.slices;
      }
      return;
    }

    if (msg.type === 'chunk-err') {
      const pending = this.pendingRequests.get(msg.requestId);
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingRequests.delete(msg.requestId);
        pending.reject(new Error(msg.reason));
      }
    }
  }

  private handleBinaryFrame(buffer: ArrayBuffer): void {
    const decoded = decodeBinarySlice(buffer);
    if (!decoded) return;
    const pending = this.pendingRequests.get(decoded.requestId);
    if (!pending) return;

    pending.receivedSlices.set(decoded.sliceIndex, decoded.payload);

    if (pending.expectedSlices > 0 && pending.receivedSlices.size >= pending.expectedSlices) {
      clearTimeout(pending.timer);
      this.pendingRequests.delete(decoded.requestId);

      const merged = new Uint8Array(pending.expectedBytes);
      let offset = 0;
      for (let i = 0; i < pending.expectedSlices; i++) {
        const part = pending.receivedSlices.get(i);
        if (!part || offset + part.length > merged.length) {
          pending.reject(new Error('Trame WebRTC corrompue ou manquante'));
          return;
        }
        merged.set(part, offset);
        offset += part.length;
      }
      if (offset !== pending.expectedBytes) {
        pending.reject(new Error('Taille de chunk WebRTC incohérente'));
        return;
      }
      pending.resolve(merged.buffer);
    }
  }

  private async fetchChunkFromPeer(
    remotePeerId: string,
    file: SharedFileMeta,
    chunkIndex: number
  ): Promise<ArrayBuffer> {
    if (!this.webrtcSupported || this.forceHttpFallback) {
      throw new Error('WebRTC désactivé');
    }

    const expectedLen = getExpectedChunkLength(file, chunkIndex);
    const link = this.createPeerLink(remotePeerId, true);

    let dc: RTCDataChannel;
    try {
      dc = await Promise.race([
        link.readyPromise,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Délai de connexion WebRTC dépassé')), P2P_CONNECT_TIMEOUT_MS)
        ),
      ]);
    } catch (err) {
      // Crucial: tear down stalled/zombie PeerLink immediately so we never hang on it again
      this.peerHealth.recordFailure(remotePeerId);
      this.closePeer(remotePeerId, 'Connexion P2P expirée');
      throw err;
    }

    if (dc.readyState !== 'open') {
      this.peerHealth.recordFailure(remotePeerId);
      this.closePeer(remotePeerId, 'DataChannel non ouvert');
      throw new Error('DataChannel non ouvert');
    }

    const requestId = `${file.id.slice(0, 6)}-${chunkIndex}-${Math.random().toString(36).slice(2, 8)}`;

    try {
      const data = await new Promise<ArrayBuffer>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pendingRequests.delete(requestId);
          reject(new Error('Délai de réception P2P dépassé'));
        }, P2P_REQUEST_TIMEOUT_MS);

        this.pendingRequests.set(requestId, {
          remotePeerId,
          fileId: file.id,
          chunkIndex,
          expectedBytes: 0,
          expectedSlices: 0,
          receivedSlices: new Map(),
          resolve,
          reject,
          timer,
        });

        try {
          dc.send(
            JSON.stringify({
              type: 'chunk-req',
              requestId,
              fileId: file.id,
              chunkIndex,
            } satisfies ControlRequestMessage)
          );
        } catch (err) {
          clearTimeout(timer);
          this.pendingRequests.delete(requestId);
          reject(err instanceof Error ? err : new Error('Envoi DataChannel impossible'));
        }
      });

      if (expectedLen > 0 && data.byteLength !== expectedLen) {
        throw new Error(`Chunk P2P incomplet (${data.byteLength}/${expectedLen} octets)`);
      }

      this.peerHealth.recordSuccess(remotePeerId);
      return data;
    } catch (err) {
      this.peerHealth.recordFailure(remotePeerId);
      // Tear down stalled link on timeout so next chunk doesn't inherit broken SCTP queue
      this.closePeer(remotePeerId, 'Réception P2P interrompue');
      throw err;
    }
  }

  private async fetchChunkFromHost(
    file: SharedFileMeta,
    chunkIndex: number,
    preferRangeEndpoint: boolean
  ): Promise<ArrayBuffer> {
    const expectedLen = getExpectedChunkLength(file, chunkIndex);
    const start = chunkIndex * file.chunkSize;
    const end = Math.min(file.size - 1, start + file.chunkSize - 1);

    return executeWithTimeoutAndRetry(
      async (signal, attempt) => {
        // Alternate between Range endpoint and /chunk/:index on retry for maximum resilience
        const useRange = attempt % 2 === 0 ? preferRangeEndpoint : !preferRangeEndpoint;

        const res = useRange
          ? await fetch(hubUrl(`/api/files/${encodeURIComponent(file.id)}/stream`), {
              headers: {
                Authorization: `Bearer ${this.token}`,
                Range: `bytes=${start}-${end}`,
              },
              cache: 'no-store',
              signal,
            })
          : await fetch(hubUrl(`/api/files/${encodeURIComponent(file.id)}/chunk/${chunkIndex}`), {
              headers: {
                Authorization: `Bearer ${this.token}`,
              },
              cache: 'no-store',
              signal,
            });

        if (!res.ok) {
          throw new Error(`Erreur HTTP ${useRange ? 'Range' : 'chunk'} (${res.status})`);
        }

        const buf = await res.arrayBuffer();
        if (expectedLen > 0 && buf.byteLength !== expectedLen) {
          throw new Error(
            `Bloc HTTP tronqué (chunk #${chunkIndex} : ${buf.byteLength}/${expectedLen} octets)`
          );
        }
        return buf;
      },
      {
        timeoutMs: DEFAULT_HTTP_CHUNK_TIMEOUT_MS,
        maxRetries: DEFAULT_HTTP_MAX_RETRIES,
        isAborted: () => this.destroyed,
      }
    );
  }

  private requestAssignment(fileId: string): Promise<ChunkAssignmentPlan> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Délai de coordination dépassé')), 4000);
      this.socket.emit(
        'swarm:request-assignment',
        { fileId },
        (response: { plan?: ChunkAssignmentPlan; error?: string }) => {
          clearTimeout(timeout);
          if (response?.error || !response?.plan) {
            reject(new Error(response?.error || 'Plan de chunks indisponible'));
            return;
          }
          resolve(response.plan);
        }
      );
    });
  }

  private emitProgress(state: TransferProgressState): void {
    this.activeDownloads.set(state.fileId, state);
    this.onProgress(state.fileId, { ...state });
  }

  private triggerBrowserDownload(blob: Blob, filename: string): string {
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    return objectUrl;
  }

  async downloadFile(file: SharedFileMeta): Promise<void> {
    if (this.inProgressFileIds.has(file.id)) return;
    this.inProgressFileIds.add(file.id);
    void this.acquireWakeLock();

    const startedAt = performance.now();
    const useHybrid = file.isChunkedP2P && this.webrtcSupported && !this.forceHttpFallback;

    const state: TransferProgressState = {
      fileId: file.id,
      status: 'downloading',
      totalChunks: file.totalChunks,
      completedChunks: 0,
      bytesReceived: 0,
      bytesFromHost: 0,
      bytesFromPeers: 0,
      totalBytes: file.size,
      speedBytesPerSec: 0,
      connectedPeersCount: this.getConnectedPeerCount(),
      mode: !file.isChunkedP2P ? 'direct_http' : useHybrid ? 'hybrid_p2p' : 'http_fallback',
    };
    this.emitProgress(state);

    const updateSpeed = () => {
      const elapsedSec = Math.max(0.05, (performance.now() - startedAt) / 1000);
      state.speedBytesPerSec = Math.round(state.bytesReceived / elapsedSec);
      state.connectedPeersCount = Math.max(
        this.getConnectedPeerCount(),
        this.countKnownPeersForFile(file.id)
      );
    };

    try {
      // Android Native App: stream directly over bound Wi-Fi socket into the phone's Downloads folder
      // (bypasses external DownloadManager which drops onto 4G/5G and stalls with "échec de téléchargement de stream").
      if (isNativeCapacitorApp() && isAndroidNativeDownloadAvailable()) {
        const streamUrl = hubUrl(`/api/files/${encodeURIComponent(file.id)}/stream`);
        state.mode = 'direct_http';
        this.emitProgress(state);

        const res = await downloadFileToAndroidDownloads({
          fileId: file.id,
          url: streamUrl,
          token: this.token,
          filename: file.name,
          mimeType: file.mimeType,
          size: file.size,
          sha256: file.sha256,
          onProgress: (ev) => {
            const total = Math.max(file.size, ev.totalBytes, 1);
            const chunks = Math.max(1, state.totalChunks);
            state.bytesReceived = Math.min(total, ev.bytesReceived);
            state.bytesFromHost = state.bytesReceived;
            state.totalBytes = Math.max(file.size, ev.totalBytes);
            state.speedBytesPerSec = ev.speedBytesPerSec;
            state.completedChunks = Math.min(chunks, Math.floor((state.bytesReceived / total) * chunks));
            this.emitProgress(state);
          },
        });

        const finalSize = res.size > 0 ? res.size : file.size;
        state.bytesReceived = finalSize;
        state.bytesFromHost = finalSize;
        state.totalBytes = Math.max(file.size, finalSize);
        state.completedChunks = Math.max(1, state.totalChunks);
        state.integrityVerified = res.shaVerified;
        state.nativeUri = res.uri || undefined;
        state.savedFilename = res.filename || file.name;
        state.status = 'completed';
        if (res.uri) {
          this.nativeDownloadedUris.set(file.id, res.uri);
        }
        updateSpeed();
        this.emitProgress(state);
        return;
      }

      // Synchronous native stream download BEFORE any `await` so user gesture is preserved
      // and browsers/Electron save straight into Téléchargements on the initial click.
      if (
        shouldUseImmediateStreamDownload({
          isChunkedP2P: file.isChunkedP2P,
          webrtcSupported: this.webrtcSupported,
          forceHttpFallback: this.forceHttpFallback,
          isNativeApp: isNativeCapacitorApp(),
        })
      ) {
        const streamUrl = hubUrl(
          `/api/files/${encodeURIComponent(file.id)}/stream?token=${encodeURIComponent(this.token)}`
        );
        const a = document.createElement('a');
        a.href = streamUrl;
        a.download = file.name;
        a.rel = 'noopener';
        document.body.appendChild(a);
        a.click();
        a.remove();

        state.bytesReceived = file.size;
        state.bytesFromHost = file.size;
        state.completedChunks = Math.max(1, state.totalChunks);
        state.downloadUrl = streamUrl;
        state.status = 'completed';
        this.emitProgress(state);
        return;
      }

      // Multi-chunk Hybrid P2P + HTTP Range Engine
      let plan: ChunkAssignmentPlan | null = null;
      if (useHybrid) {
        try {
          plan = await this.requestAssignment(file.id);
          for (const [chunkStr, peerIds] of Object.entries(plan.peerSources)) {
            const idx = Number(chunkStr);
            for (const pid of peerIds) {
              this.handlePeerHasChunk({ peerId: pid, fileId: file.id, chunkIndex: idx });
            }
          }
        } catch {
          state.mode = 'http_fallback';
          state.status = 'fallback_http';
          this.emitProgress(state);
        }
      }

      const initialHostSet = new Set(plan?.initialHostChunks ?? []);
      const orderedQueue: number[] = [];

      // Prioritize disjoint host seed chunks first so we quickly have unique chunks to share!
      for (const idx of initialHostSet) {
        orderedQueue.push(idx);
      }
      for (let i = 0; i < file.totalChunks; i++) {
        if (!initialHostSet.has(i)) orderedQueue.push(i);
      }

      const activePeerIds = new Set<string>();
      // 2 parallel workers avoids saturating consumer 2.4GHz Wi-Fi APs when 4+ devices download at once
      const concurrency = 2;
      let cursor = 0;

      const worker = async () => {
        while (cursor < orderedQueue.length && !this.destroyed) {
          const chunkIndex = orderedQueue[cursor++];
          const expectedLen = getExpectedChunkLength(file, chunkIndex);

          // Already cached and valid size in IndexedDB?
          const existing = await this.storage.getChunk(file.id, chunkIndex);
          if (existing && (expectedLen === 0 || existing.byteLength === expectedLen)) {
            state.completedChunks += 1;
            state.bytesReceived += existing.byteLength;
            updateSpeed();
            this.emitProgress(state);
            this.socket.emit('swarm:have-chunk', { fileId: file.id, chunkIndex });
            continue;
          }

          let chunkData: ArrayBuffer | null = null;
          let sourcePeerId: string | null = null;

          // Endgame Rescue: in the final 5% (or <= 3 chunks), skip slow P2P attempts so transfers NEVER freeze at 97%
          const inEndgame = isEndgamePhase(state.completedChunks, file.totalChunks);

          if (
            !initialHostSet.has(chunkIndex) &&
            !inEndgame &&
            useHybrid &&
            state.mode !== 'http_fallback'
          ) {
            const allOwners = this.getKnownPeersForChunk(file.id, chunkIndex);
            const healthyOwners = this.peerHealth.filterHealthyPeers(allOwners);
            // Try at most 2 healthy peers per chunk before immediately falling back to Hub HTTP
            const candidates = healthyOwners.slice(0, 2);
            for (const peerId of candidates) {
              try {
                chunkData = await this.fetchChunkFromPeer(peerId, file, chunkIndex);
                sourcePeerId = peerId;
                activePeerIds.add(peerId);
                break;
              } catch {
                // Cooldown already recorded; try next healthy classmate or fallback cleanly to HTTP
              }
            }
          }

          // Reliable Host HTTP Chunk / Range Streaming (with hard timeout + auto-retry)
          if (!chunkData) {
            const useRange = state.mode === 'http_fallback' || !useHybrid || inEndgame;
            chunkData = await this.fetchChunkFromHost(file, chunkIndex, useRange);
            state.bytesFromHost += chunkData.byteLength;
          } else if (sourcePeerId) {
            state.bytesFromPeers += chunkData.byteLength;
            this.socket.emit('swarm:p2p-chunk-received', {
              fromPeerId: sourcePeerId,
              fileId: file.id,
              chunkIndex,
              bytes: chunkData.byteLength,
            });
          }

          await this.storage.putChunk(file.id, chunkIndex, chunkData);
          this.socket.emit('swarm:have-chunk', { fileId: file.id, chunkIndex });

          state.completedChunks = Math.min(file.totalChunks, state.completedChunks + 1);
          state.bytesReceived = Math.min(file.size, state.bytesReceived + chunkData.byteLength);
          state.connectedPeersCount = Math.max(
            activePeerIds.size,
            this.getConnectedPeerCount(),
            this.countKnownPeersForFile(file.id)
          );
          updateSpeed();
          this.emitProgress(state);
        }
      };

      await Promise.all(
        Array.from({ length: Math.min(concurrency, orderedQueue.length) }, () => worker())
      );

      if (this.destroyed) return;

      // Final Endgame Integrity Sweep: verify every single chunk 0..totalChunks-1 exists & matches exact byte length
      for (let i = 0; i < file.totalChunks; i++) {
        const expectedLen = getExpectedChunkLength(file, i);
        const stored = await this.storage.getChunk(file.id, i);
        if (!stored || (expectedLen > 0 && stored.byteLength !== expectedLen)) {
          const repaired = await this.fetchChunkFromHost(file, i, true);
          await this.storage.putChunk(file.id, i, repaired);
          state.bytesFromHost += repaired.byteLength;
        }
      }
      state.completedChunks = file.totalChunks;
      state.bytesReceived = file.size;

      state.status = 'assembling';
      this.emitProgress(state);

      let assembledBlob = await this.storage.assembleBlob(file.id, file.totalChunks, file.mimeType);

      // End-to-end cryptographic SHA-256 integrity check (auto-recovers via Hub HTTP Range if a P2P chunk was corrupted)
      if (file.sha256) {
        const p2pValid = await verifyBlobSha256(assembledBlob, file.sha256);
        if (p2pValid) {
          state.integrityVerified = true;
        } else {
          await this.storage.clearFile(file.id, file.totalChunks);
          state.mode = 'http_fallback';
          state.status = 'fallback_http';
          state.integrityRetried = true;
          this.emitProgress(state);

          assembledBlob = await executeWithTimeoutAndRetry(
            async (signal) => {
              const repairRes = await fetch(hubUrl(`/api/files/${encodeURIComponent(file.id)}/stream`), {
                headers: { Authorization: `Bearer ${this.token}` },
                cache: 'no-store',
                signal,
              });
              if (!repairRes.ok) {
                throw new Error('Échec de réparation HTTP après erreur d’intégrité SHA-256.');
              }
              return repairRes.blob();
            },
            { timeoutMs: 60_000, maxRetries: 2, isAborted: () => this.destroyed }
          );

          const repairedValid = await verifyBlobSha256(assembledBlob, file.sha256);
          if (!repairedValid) {
            throw new Error('Intégrité SHA-256 invalide même après re-téléchargement depuis le Hub.');
          }
          state.bytesFromHost += assembledBlob.size;
          state.integrityVerified = true;
        }
      }

      if (assembledBlob.size <= 150 * 1024 * 1024) {
        this.downloadedBlobs.set(file.id, assembledBlob);
      }
      state.downloadUrl = this.triggerBrowserDownload(assembledBlob, file.name);
      state.status =
        this.webrtcSupported && !this.forceHttpFallback && !state.integrityRetried
          ? 'seeding'
          : 'completed';
      updateSpeed();
      this.emitProgress(state);

      // Notify server of finished download for classroom counter
      fetch(hubUrl(`/api/files/${encodeURIComponent(file.id)}/complete`), {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.token}` },
      }).catch(() => undefined);
    } catch (err) {
      state.status = 'error';
      state.errorMessage = err instanceof Error ? err.message : 'Erreur de transfert';
      this.emitProgress(state);
    } finally {
      this.inProgressFileIds.delete(file.id);
      void this.releaseWakeLockIfIdle();
    }
  }

  private getKnownPeersForChunk(fileId: string, chunkIndex: number): string[] {
    const fileMap = this.knownPeerChunks.get(fileId);
    const set = fileMap?.get(chunkIndex);
    if (!set) return [];
    return Array.from(set).filter((pid) => pid !== this.localPeerId);
  }

  private countKnownPeersForFile(fileId: string): number {
    const fileMap = this.knownPeerChunks.get(fileId);
    if (!fileMap) return 0;
    const unique = new Set<string>();
    for (const owners of fileMap.values()) {
      for (const pid of owners) {
        if (pid !== this.localPeerId) unique.add(pid);
      }
    }
    return unique.size;
  }

  private closePeer(remotePeerId: string, reason = 'Pair fermé'): void {
    const link = this.peers.get(remotePeerId);
    if (link) {
      this.peers.delete(remotePeerId);
      link.rejectReady(new Error(reason));
      try {
        link.dc?.close();
        link.pc.close();
      } catch {
        // ignore
      }
    }

    // Reject any in-flight chunk requests targeting this closed/sleeping peer immediately
    for (const [reqId, pending] of this.pendingRequests.entries()) {
      if (pending.remotePeerId === remotePeerId) {
        clearTimeout(pending.timer);
        this.pendingRequests.delete(reqId);
        pending.reject(new Error(reason));
      }
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.socket.off('swarm:peer-has-chunk', this.handlePeerHasChunk);
    this.socket.off('swarm:peer-left', this.handlePeerLeft);
    this.socket.off('swarm:peer-sleeping', this.handlePeerSleeping);
    this.socket.off('webrtc:offer', this.handleRemoteOffer);
    this.socket.off('webrtc:answer', this.handleRemoteAnswer);
    this.socket.off('webrtc:ice', this.handleRemoteIce);

    for (const pending of this.pendingRequests.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Session fermée'));
    }
    this.pendingRequests.clear();

    for (const peerId of Array.from(this.peers.keys())) {
      this.closePeer(peerId, 'Session fermée');
    }
    this.inProgressFileIds.clear();
    void this.releaseWakeLockIfIdle();
    this.downloadedBlobs.clear();
    this.nativeDownloadedUris.clear();
  }
}
