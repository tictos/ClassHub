import type { Socket } from 'socket.io-client';
import type {
  ChunkAssignmentPlan,
  SharedFileMeta,
  TransferProgressState,
} from '../types/mesh.ts';
import { ChunkStorage } from './chunkStorage.ts';

/**
 * Moteur de transfert Hybride (HTTP Range + WebRTC Mesh P2P 100% hors-ligne)
 * - Utilise strictement `iceServers: []` (aucune dépendance STUN/TURN internet)
 * - Découpe les échanges DataChannel en trames de 16 Ko pour compatibilité multi-navigateurs
 * - Bascule automatiquement sur le streaming HTTP `Range` si WebRTC échoue ou est indisponible
 */
const DC_SLICE_SIZE = 16 * 1024;
const P2P_REQUEST_TIMEOUT_MS = 3500;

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

export class HybridTransferEngine {
  readonly storage = new ChunkStorage();
  readonly webrtcSupported: boolean;

  private socket: Socket;
  private token: string;
  private localPeerId: string;
  private onProgress: (fileId: string, state: TransferProgressState) => void;

  private peers = new Map<string, PeerLink>();
  private pendingRequests = new Map<string, PendingPeerChunk>();
  // fileId -> chunkIndex -> Set<peerId>
  private knownPeerChunks = new Map<string, Map<number, Set<string>>>();
  private activeDownloads = new Map<string, TransferProgressState>();
  private forceHttpFallback = false;
  private destroyed = false;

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

  private bindSignalingEvents(): void {
    this.socket.on('swarm:peer-has-chunk', this.handlePeerHasChunk);
    this.socket.on('swarm:peer-left', this.handlePeerLeft);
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

  private handlePeerLeft = (payload: { peerId: string }) => {
    if (!payload?.peerId) return;
    this.closePeer(payload.peerId);
    for (const fileMap of this.knownPeerChunks.values()) {
      for (const owners of fileMap.values()) {
        owners.delete(payload.peerId);
      }
    }
  };

  private createPeerLink(remotePeerId: string, initiator: boolean): PeerLink {
    const existing = this.peers.get(remotePeerId);
    if (existing && existing.pc.connectionState !== 'failed' && existing.pc.connectionState !== 'closed') {
      return existing;
    }

    // Strictement hors-ligne : aucun serveur STUN/TURN externe
    const pc = new RTCPeerConnection({ iceServers: [] });
    let resolveReady!: (dc: RTCDataChannel) => void;
    let rejectReady!: (err: Error) => void;
    const readyPromise = new Promise<RTCDataChannel>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });

    const link: PeerLink = {
      peerId: remotePeerId,
      pc,
      dc: null,
      readyPromise,
      resolveReady,
      rejectReady,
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
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed' || pc.connectionState === 'disconnected') {
        this.closePeer(remotePeerId);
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
          rejectReady(err instanceof Error ? err : new Error('Offre WebRTC échouée'));
          this.closePeer(remotePeerId);
        });
    }

    return link;
  }

  private attachDataChannel(link: PeerLink, dc: RTCDataChannel): void {
    link.dc = dc;
    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = 256 * 1024;

    dc.onopen = () => {
      link.resolveReady(dc);
    };

    dc.onerror = () => {
      link.rejectReady(new Error('Canal WebRTC interrompu'));
    };

    dc.onclose = () => {
      this.closePeer(link.peerId);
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
      this.closePeer(payload.fromPeerId);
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
      this.closePeer(payload.fromPeerId);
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
        dc.send(
          JSON.stringify({
            type: 'chunk-err',
            requestId: msg.requestId,
            reason: 'Chunk non disponible localement',
          } satisfies ControlErrorMessage)
        );
        return;
      }

      const bytes = new Uint8Array(chunkBuf);
      const totalSlices = Math.max(1, Math.ceil(bytes.length / DC_SLICE_SIZE));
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
        if (dc.readyState !== 'open') return;
        // Backpressure control so we never overflow the WebRTC SCTP send buffer
        if (dc.bufferedAmount > 1024 * 1024) {
          await new Promise<void>((resolve) => {
            const onLow = () => {
              dc.removeEventListener('bufferedamountlow', onLow);
              resolve();
            };
            dc.addEventListener('bufferedamountlow', onLow);
            setTimeout(resolve, 150);
          });
        }
        const slice = bytes.subarray(s * DC_SLICE_SIZE, (s + 1) * DC_SLICE_SIZE);
        dc.send(encodeBinarySlice(msg.requestId, s, slice));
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
        if (!part) {
          pending.reject(new Error('Trame WebRTC manquante'));
          return;
        }
        merged.set(part, offset);
        offset += part.length;
      }
      pending.resolve(merged.buffer);
    }
  }

  private async fetchChunkFromPeer(
    remotePeerId: string,
    fileId: string,
    chunkIndex: number
  ): Promise<ArrayBuffer> {
    if (!this.webrtcSupported || this.forceHttpFallback) {
      throw new Error('WebRTC désactivé');
    }

    const link = this.createPeerLink(remotePeerId, true);
    const dc = await Promise.race([
      link.readyPromise,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Délai de connexion WebRTC dépassé')), 2500)
      ),
    ]);

    const requestId = `${fileId.slice(0, 6)}-${chunkIndex}-${Math.random().toString(36).slice(2, 8)}`;

    return new Promise<ArrayBuffer>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(requestId);
        reject(new Error('Délai de réception P2P dépassé'));
      }, P2P_REQUEST_TIMEOUT_MS);

      this.pendingRequests.set(requestId, {
        fileId,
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
            fileId,
            chunkIndex,
          } satisfies ControlRequestMessage)
        );
      } catch (err) {
        clearTimeout(timer);
        this.pendingRequests.delete(requestId);
        reject(err instanceof Error ? err : new Error('Envoi DataChannel impossible'));
      }
    });
  }

  private async fetchChunkFromHost(
    file: SharedFileMeta,
    chunkIndex: number,
    useRangeEndpoint: boolean
  ): Promise<ArrayBuffer> {
    if (useRangeEndpoint) {
      const start = chunkIndex * file.chunkSize;
      const end = Math.min(file.size - 1, start + file.chunkSize - 1);
      const res = await fetch(`/api/files/${encodeURIComponent(file.id)}/stream`, {
        headers: {
          Authorization: `Bearer ${this.token}`,
          Range: `bytes=${start}-${end}`,
        },
      });
      if (!res.ok) {
        throw new Error(`Erreur HTTP Range (${res.status})`);
      }
      return res.arrayBuffer();
    }

    const res = await fetch(`/api/files/${encodeURIComponent(file.id)}/chunk/${chunkIndex}`, {
      headers: {
        Authorization: `Bearer ${this.token}`,
      },
    });
    if (!res.ok) {
      throw new Error(`Erreur HTTP chunk (${res.status})`);
    }
    return res.arrayBuffer();
  }

  private requestAssignment(fileId: string): Promise<ChunkAssignmentPlan> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Délai de coordination dépassé')), 5000);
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
      // Direct HTTP Range stream for small files (< 512 Ko) OR ultra-heavy files (> 500 Mo)
      if (!file.isChunkedP2P) {
        // Ultra-heavy files (> 20 Mo direct): stream straight to disk via browser download manager (0 RAM buffering, pause/resume via RFC 7233 Range)
        if (file.size > 20 * 1024 * 1024) {
          const streamUrl = `/api/files/${encodeURIComponent(file.id)}/stream?token=${encodeURIComponent(this.token)}`;
          const a = document.createElement('a');
          a.href = streamUrl;
          a.download = file.name;
          a.rel = 'noopener';
          document.body.appendChild(a);
          a.click();
          a.remove();

          state.bytesReceived = file.size;
          state.bytesFromHost = file.size;
          state.completedChunks = 1;
          state.downloadUrl = streamUrl;
          state.status = 'completed';
          this.emitProgress(state);
          return;
        }

        const res = await fetch(`/api/files/${encodeURIComponent(file.id)}/stream`, {
          headers: { Authorization: `Bearer ${this.token}` },
        });
        if (!res.ok) throw new Error(`Téléchargement refusé (${res.status})`);
        const blob = await res.blob();
        state.bytesReceived = blob.size;
        state.bytesFromHost = blob.size;
        state.completedChunks = 1;
        updateSpeed();
        state.downloadUrl = this.triggerBrowserDownload(blob, file.name);
        state.status = 'completed';
        this.emitProgress(state);
        return;
      }

      // Multi-chunk Hybrid P2P + HTTP Range Engine
      let plan: ChunkAssignmentPlan | null = null;
      if (useHybrid) {
        try {
          plan = await this.requestAssignment(file.id);
          // Merge initial peer sources into local map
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
      const concurrency = 3;
      let cursor = 0;

      const worker = async () => {
        while (cursor < orderedQueue.length && !this.destroyed) {
          const chunkIndex = orderedQueue[cursor++];

          // Already cached in IndexedDB?
          const existing = await this.storage.getChunk(file.id, chunkIndex);
          if (existing) {
            state.completedChunks += 1;
            state.bytesReceived += existing.byteLength;
            updateSpeed();
            this.emitProgress(state);
            this.socket.emit('swarm:have-chunk', { fileId: file.id, chunkIndex });
            continue;
          }

          let chunkData: ArrayBuffer | null = null;
          let sourcePeerId: string | null = null;

          // If not in our disjoint host batch and WebRTC is active, try classmates first!
          if (!initialHostSet.has(chunkIndex) && useHybrid && state.mode !== 'http_fallback') {
            const owners = this.getKnownPeersForChunk(file.id, chunkIndex);
            for (const peerId of owners) {
              try {
                chunkData = await this.fetchChunkFromPeer(peerId, file.id, chunkIndex);
                sourcePeerId = peerId;
                activePeerIds.add(peerId);
                break;
              } catch {
                // Try next classmate or fallback cleanly to HTTP Range
              }
            }
          }

          // Fallback to Host HTTP Chunk / Range Streaming
          if (!chunkData) {
            const useRange = state.mode === 'http_fallback' || !useHybrid;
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

          state.completedChunks += 1;
          state.bytesReceived += chunkData.byteLength;
          state.connectedPeersCount = Math.max(
            activePeerIds.size,
            this.getConnectedPeerCount(),
            this.countKnownPeersForFile(file.id)
          );
          updateSpeed();
          this.emitProgress(state);
        }
      };

      await Promise.all(Array.from({ length: Math.min(concurrency, orderedQueue.length) }, () => worker()));

      state.status = 'assembling';
      this.emitProgress(state);

      const assembledBlob = await this.storage.assembleBlob(file.id, file.totalChunks, file.mimeType);
      state.downloadUrl = this.triggerBrowserDownload(assembledBlob, file.name);
      state.status = this.webrtcSupported && !this.forceHttpFallback ? 'seeding' : 'completed';
      updateSpeed();
      this.emitProgress(state);

      // Notify server of finished download for classroom counter
      fetch(`/api/files/${encodeURIComponent(file.id)}/complete`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.token}` },
      }).catch(() => undefined);
    } catch (err) {
      state.status = 'error';
      state.errorMessage = err instanceof Error ? err.message : 'Erreur de transfert';
      this.emitProgress(state);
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

  private closePeer(remotePeerId: string): void {
    const link = this.peers.get(remotePeerId);
    if (!link) return;
    this.peers.delete(remotePeerId);
    try {
      link.dc?.close();
      link.pc.close();
    } catch {
      // ignore
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.socket.off('swarm:peer-has-chunk', this.handlePeerHasChunk);
    this.socket.off('swarm:peer-left', this.handlePeerLeft);
    this.socket.off('webrtc:offer', this.handleRemoteOffer);
    this.socket.off('webrtc:answer', this.handleRemoteAnswer);
    this.socket.off('webrtc:ice', this.handleRemoteIce);

    for (const pending of this.pendingRequests.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Session fermée'));
    }
    this.pendingRequests.clear();

    for (const peerId of Array.from(this.peers.keys())) {
      this.closePeer(peerId);
    }
  }
}
