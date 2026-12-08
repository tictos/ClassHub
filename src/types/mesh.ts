export type UserRole = 'host' | 'teacher' | 'student';

export type TargetOS = 'all' | 'windows' | 'macos' | 'linux' | 'android' | 'ios';

export type ResourceCategory = 'course' | 'software' | 'archive';

export type WifiBandType = '5ghz' | '2.4ghz' | 'ethernet' | 'unknown';

export interface NetworkInterfaceDiagnostic {
  name: string;
  address: string;
  mac: string;
  kind: 'wifi' | 'ethernet' | 'hotspot' | 'other';
  band: WifiBandType;
  estimatedMbps: number;
  recommended: boolean;
}

export interface NetworkDiagnosticSummary {
  primaryIp: string;
  port: number;
  hubUrl: string;
  hasReachableLan: boolean;
  hotspotIpPending?: boolean;
  apIsolationRisk?: boolean;
  band: WifiBandType;
  headline: string;
  recommendation: string;
  p2pReinforced: boolean;
  interfaces: NetworkInterfaceDiagnostic[];
  hostname: string;
  platform: string;
}

export interface SharedFileMeta {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  category: ResourceCategory;
  targetOs: TargetOS;
  chunkSize: number;
  totalChunks: number;
  isChunkedP2P: boolean;
  uploadedBy: string;
  uploadedAt: string;
  downloadsCount: number;
  sha256Short: string;
  sha256?: string;
}

export interface HomeworkSubmission {
  id: string;
  studentName: string;
  fileName: string;
  size: number;
  submittedAt: string;
  note: string;
}

export interface DropboxState {
  isOpen: boolean;
  title: string;
  instructions: string;
  submissionsCount: number;
}

export type ClientArch = 'x64' | 'arm64' | 'unknown';

export type PeerConnectionState = 'active' | 'sleeping';

export interface PeerPresence {
  peerId: string;
  displayName: string;
  role: UserRole;
  os: TargetOS;
  joinedAt: string;
  connectionState?: PeerConnectionState;
  sleepingSince?: string | null;
  webrtcCapable: boolean;
  activeFiles: string[];
  seedingChunksCount: number;
  bytesFromHost: number;
  bytesFromPeers: number;
  bytesUploadedToPeers: number;
}

export interface SwarmTelemetry {
  totalPeers: number;
  studentCount: number;
  teacherCount: number;
  activeP2PLinks: number;
  bytesServedByHost: number;
  bytesSharedByPeers: number;
  bandwidthSavedPercent: number;
  diskUsedBytes: number;
  diskLimitBytes: number;
  peers: PeerPresence[];
  activeLinks: Array<{
    fromPeerId: string;
    toPeerId: string;
    fileId: string;
    chunkIndex: number;
    transport?: 'http' | 'p2p';
    updatedAt: number;
  }>;
}

export interface SessionInfo {
  role: UserRole;
  token: string;
  peerId: string;
  displayName: string;
  os: TargetOS;
  classPin?: string;
  teacherPin?: string;
  qrDataUrl?: string;
  isRelay?: boolean;
  relayWave?: number;
  relayOriginHub?: string;
}

export interface HubLockStatus {
  hostActive: boolean;
  activeHostName: string | null;
  claimedAt: string | null;
  openAccess: boolean;
  filesCount: number;
  isRelay?: boolean;
  relayWave?: number;
  relayOriginHub?: string;
}

export type HotspotStatusCode =
  | 'hotspot_active'
  | 'lan_ready'
  | 'manual_os_required'
  | 'error';

export interface HotspotShareState {
  status: HotspotStatusCode;
  mode: 'wifi_direct_ap' | 'os_hotspot' | 'lan_existing' | 'manual_required';
  ssid: string | null;
  password: string | null;
  bandHint: string;
  message: string;
  canAutoToggle: boolean;
  canOpenOsSettings: boolean;
  startedByApp: boolean;
  ephemeral?: boolean;
  firewallReady?: boolean;
  firewallIssueDetail?: string | null;
  publicProfileDetected?: boolean;
  wifiQrDataUrl: string | null;
  platform: string;
  updatedAt: string;
}

export interface ChunkAssignmentPlan {
  fileId: string;
  initialHostChunks: number[];
  peerSources: Record<number, string[]>;
  chunkSize: number;
  totalChunks: number;
}

export interface TransferProgressState {
  fileId: string;
  status: 'idle' | 'downloading' | 'assembling' | 'seeding' | 'completed' | 'fallback_http' | 'error';
  totalChunks: number;
  completedChunks: number;
  bytesReceived: number;
  bytesFromHost: number;
  bytesFromPeers: number;
  totalBytes: number;
  speedBytesPerSec: number;
  connectedPeersCount: number;
  mode: 'hybrid_p2p' | 'http_fallback' | 'direct_http';
  integrityVerified?: boolean;
  integrityRetried?: boolean;
  errorMessage?: string;
  downloadUrl?: string;
}
