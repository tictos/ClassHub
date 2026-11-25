import type {
  ChunkAssignmentPlan,
  PeerPresence,
  SwarmTelemetry,
  TargetOS,
  UserRole,
} from '../src/types/mesh.ts';

export const STREAMING_ONLY_THRESHOLD_BYTES = 500 * 1024 * 1024; // > 500 Mo -> direct native HTTP Range streaming (avoids browser RAM/IndexedDB OOM on 5-7 Go files)
export const HEAVY_FILE_THRESHOLD_BYTES = 50 * 1024 * 1024; // 50 Mo
export const HEAVY_CHUNK_SIZE_BYTES = 1024 * 1024; // 1 Mo
export const MEDIUM_FILE_THRESHOLD_BYTES = 512 * 1024; // 512 Ko
export const MEDIUM_CHUNK_SIZE_BYTES = 256 * 1024; // 256 Ko

export interface ChunkGeometry {
  chunkSize: number;
  totalChunks: number;
  isChunkedP2P: boolean;
}

export function computeChunkGeometry(fileSize: number): ChunkGeometry {
  if (fileSize <= 0) {
    return { chunkSize: 1, totalChunks: 1, isChunkedP2P: false };
  }
  if (fileSize > STREAMING_ONLY_THRESHOLD_BYTES) {
    return {
      chunkSize: fileSize,
      totalChunks: 1,
      isChunkedP2P: false,
    };
  }
  if (fileSize >= HEAVY_FILE_THRESHOLD_BYTES) {
    return {
      chunkSize: HEAVY_CHUNK_SIZE_BYTES,
      totalChunks: Math.ceil(fileSize / HEAVY_CHUNK_SIZE_BYTES),
      isChunkedP2P: true,
    };
  }
  if (fileSize >= MEDIUM_FILE_THRESHOLD_BYTES) {
    return {
      chunkSize: MEDIUM_CHUNK_SIZE_BYTES,
      totalChunks: Math.ceil(fileSize / MEDIUM_CHUNK_SIZE_BYTES),
      isChunkedP2P: true,
    };
  }
  return {
    chunkSize: fileSize,
    totalChunks: 1,
    isChunkedP2P: false,
  };
}

export function computeBandwidthSavedPercent(bytesHost: number, bytesPeers: number): number {
  const total = bytesHost + bytesPeers;
  if (total <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((bytesPeers / total) * 100)));
}

interface ActiveLink {
  fromPeerId: string;
  toPeerId: string;
  fileId: string;
  chunkIndex: number;
  updatedAt: number;
}

export class SwarmCoordinator {
  private peers = new Map<string, PeerPresence>();
  // fileId -> chunkIndex -> Set<peerId>
  private chunkOwners = new Map<string, Map<number, Set<string>>>();
  // fileId -> round-robin cursor for disjoint host chunk distribution
  private seedCursors = new Map<string, number>();
  private bytesServedByHost = 0;
  private bytesSharedByPeers = 0;
  private activeLinks = new Map<string, ActiveLink>();

  registerPeer(input: {
    peerId: string;
    displayName: string;
    role: UserRole;
    os: TargetOS;
    webrtcCapable: boolean;
  }): PeerPresence {
    const existing = this.peers.get(input.peerId);
    const peer: PeerPresence = {
      peerId: input.peerId,
      displayName: input.displayName,
      role: input.role,
      os: input.os,
      joinedAt: existing?.joinedAt ?? new Date().toISOString(),
      webrtcCapable: input.webrtcCapable,
      activeFiles: existing?.activeFiles ?? [],
      seedingChunksCount: existing?.seedingChunksCount ?? 0,
      bytesFromHost: existing?.bytesFromHost ?? 0,
      bytesFromPeers: existing?.bytesFromPeers ?? 0,
      bytesUploadedToPeers: existing?.bytesUploadedToPeers ?? 0,
    };
    this.peers.set(input.peerId, peer);
    return peer;
  }

  removePeer(peerId: string): void {
    this.peers.delete(peerId);
    for (const fileMap of this.chunkOwners.values()) {
      for (const owners of fileMap.values()) {
        owners.delete(peerId);
      }
    }
    for (const [linkKey, link] of this.activeLinks.entries()) {
      if (link.fromPeerId === peerId || link.toPeerId === peerId) {
        this.activeLinks.delete(linkKey);
      }
    }
  }

  getPeer(peerId: string): PeerPresence | undefined {
    return this.peers.get(peerId);
  }

  announceChunk(peerId: string, fileId: string, chunkIndex: number): void {
    if (chunkIndex < 0) return;
    let fileMap = this.chunkOwners.get(fileId);
    if (!fileMap) {
      fileMap = new Map();
      this.chunkOwners.set(fileId, fileMap);
    }
    let owners = fileMap.get(chunkIndex);
    if (!owners) {
      owners = new Set();
      fileMap.set(chunkIndex, owners);
    }
    const hadChunk = owners.has(peerId);
    owners.add(peerId);

    const peer = this.peers.get(peerId);
    if (peer) {
      if (!peer.activeFiles.includes(fileId)) {
        peer.activeFiles.push(fileId);
      }
      if (!hadChunk) {
        peer.seedingChunksCount += 1;
      }
    }
  }

  /**
   * Computes a disjoint initial slice of chunks for this peer to fetch from the Host,
   * while returning a complete map of which chunks are already held by other WebRTC peers.
   * This prevents the "thundering herd" problem on a 2.4 GHz Host Wi-Fi card.
   */
  assignChunksForPeer(
    peerId: string,
    fileId: string,
    totalChunks: number,
    chunkSize: number,
    p2pReinforced: boolean
  ): ChunkAssignmentPlan {
    const fileMap = this.chunkOwners.get(fileId) ?? new Map<number, Set<string>>();
    const peerSources: Record<number, string[]> = {};
    const unseededChunks: number[] = [];

    for (let i = 0; i < totalChunks; i++) {
      const owners = fileMap.get(i);
      const validPeers = owners
        ? Array.from(owners).filter((ownerId) => {
            if (ownerId === peerId) return false;
            const ownerPeer = this.peers.get(ownerId);
            return Boolean(ownerPeer && ownerPeer.webrtcCapable);
          })
        : [];

      if (validPeers.length > 0) {
        peerSources[i] = validPeers;
      } else {
        unseededChunks.push(i);
      }
    }

    // Disjoint window size: smaller batches in 2.4GHz reinforced P2P mode so chunks fan out fast
    const baseWindow = p2pReinforced ? 4 : 8;
    const windowSize = Math.max(1, Math.min(baseWindow, Math.ceil(totalChunks / 3)));

    const cursor = this.seedCursors.get(fileId) ?? 0;
    const initialHostChunks: number[] = [];

    if (unseededChunks.length > 0) {
      // Pick disjoint unseeded chunks starting from cursor
      const rotated = [
        ...unseededChunks.filter((c) => c >= cursor),
        ...unseededChunks.filter((c) => c < cursor),
      ];
      for (let i = 0; i < Math.min(windowSize, rotated.length); i++) {
        initialHostChunks.push(rotated[i]);
      }
      const lastPicked = initialHostChunks[initialHostChunks.length - 1] ?? cursor;
      this.seedCursors.set(fileId, (lastPicked + 1) % Math.max(1, totalChunks));
    } else if (totalChunks > 0) {
      // Every chunk already exists in the classroom swarm!
      // Assign only 1 bootstrap chunk from Host (different per peer) if peer needs an immediate kick-start
      const bootstrapChunk = cursor % totalChunks;
      initialHostChunks.push(bootstrapChunk);
      this.seedCursors.set(fileId, (bootstrapChunk + 1) % totalChunks);
    }

    return {
      fileId,
      initialHostChunks,
      peerSources,
      chunkSize,
      totalChunks,
    };
  }

  recordHostTransfer(peerId: string | undefined, bytes: number): void {
    if (bytes <= 0) return;
    this.bytesServedByHost += bytes;
    if (peerId) {
      const peer = this.peers.get(peerId);
      if (peer) {
        peer.bytesFromHost += bytes;
      }
    }
  }

  recordPeerTransfer(input: {
    fromPeerId: string;
    toPeerId: string;
    fileId: string;
    chunkIndex: number;
    bytes: number;
  }): void {
    if (input.bytes <= 0) return;
    this.bytesSharedByPeers += input.bytes;

    const receiver = this.peers.get(input.toPeerId);
    if (receiver) {
      receiver.bytesFromPeers += input.bytes;
    }
    const sender = this.peers.get(input.fromPeerId);
    if (sender) {
      sender.bytesUploadedToPeers += input.bytes;
    }

    const linkKey = `${input.fromPeerId}->${input.toPeerId}:${input.fileId}`;
    this.activeLinks.set(linkKey, {
      fromPeerId: input.fromPeerId,
      toPeerId: input.toPeerId,
      fileId: input.fileId,
      chunkIndex: input.chunkIndex,
      updatedAt: Date.now(),
    });
  }

  removeFile(fileId: string): void {
    this.chunkOwners.delete(fileId);
    this.seedCursors.delete(fileId);
    for (const [key, link] of this.activeLinks.entries()) {
      if (link.fileId === fileId) {
        this.activeLinks.delete(key);
      }
    }
    for (const peer of this.peers.values()) {
      peer.activeFiles = peer.activeFiles.filter((id) => id !== fileId);
    }
  }

  resetSessionStats(): void {
    this.chunkOwners.clear();
    this.seedCursors.clear();
    this.activeLinks.clear();
    this.bytesServedByHost = 0;
    this.bytesSharedByPeers = 0;
    for (const peer of this.peers.values()) {
      peer.activeFiles = [];
      peer.seedingChunksCount = 0;
      peer.bytesFromHost = 0;
      peer.bytesFromPeers = 0;
      peer.bytesUploadedToPeers = 0;
    }
  }

  getTelemetry(diskUsedBytes: number, diskLimitBytes: number): SwarmTelemetry {
    const now = Date.now();
    for (const [key, link] of this.activeLinks.entries()) {
      if (now - link.updatedAt > 15_000) {
        this.activeLinks.delete(key);
      }
    }

    const peerList = Array.from(this.peers.values());
    const studentCount = peerList.filter((p) => p.role === 'student').length;
    const teacherCount = peerList.filter((p) => p.role === 'teacher').length;
    const activeLinks = Array.from(this.activeLinks.values());

    return {
      totalPeers: peerList.length,
      studentCount,
      teacherCount,
      activeP2PLinks: activeLinks.length,
      bytesServedByHost: this.bytesServedByHost,
      bytesSharedByPeers: this.bytesSharedByPeers,
      bandwidthSavedPercent: computeBandwidthSavedPercent(
        this.bytesServedByHost,
        this.bytesSharedByPeers
      ),
      diskUsedBytes,
      diskLimitBytes,
      peers: peerList,
      activeLinks,
    };
  }
}
