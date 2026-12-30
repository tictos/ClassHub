import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import type {
  ClientArch,
  HotspotShareState,
  HubLockStatus,
  NetworkDiagnosticSummary,
  SessionInfo,
  SharedFileMeta,
  SwarmTelemetry,
  TransferProgressState,
} from './types/mesh.ts';
import { APP_DISTRIBUTION } from './config/appDistribution.ts';
import { useTheme } from './hooks/useTheme.ts';
import {
  detectClientArchAsync,
  detectClientArchSync,
  detectClientOS,
} from './utils/osDetect.ts';
import {
  resolveDynamicDownloadCTA,
  type MinimalReleaseArtifact,
} from './utils/dynamicDownloads.ts';
import {
  getHubSocketOrigin,
  getSavedHubOrigin,
  hubUrl,
  isNativeCapacitorApp,
  setSavedHubOrigin,
} from './utils/hubOrigin.ts';
import { detectAppInstalledAsync, isAppInstalledSync } from './utils/appRuntime.ts';
import {
  computeCatalogPollIntervalMs,
  hasFileCatalogChanged,
} from './utils/catalogSync.ts';
import { HybridTransferEngine } from './utils/hybridTransferEngine.ts';
import {
  buildRelayHubName,
  requiresHotspotCreationForRelay,
  type RelayNetworkMode,
} from './utils/cascadeRelay.ts';
import {
  DEFAULT_ANDROID_RELAY_PORT,
  clearAndroidRelayFiles,
  configureAndroidMobileHub,
  getAndroidRelayServerStatus,
  hasAndroidRelayStatusChanged,
  pickAndStageAndroidRelayFiles,
  removeAndroidRelayFile,
  stageAndroidRelayFile,
  stageAndroidRelayUri,
  startAndroidLocalHotspot,
  startAndroidRelayServer,
  stopAndroidLocalHotspot,
  stopAndroidRelayServer,
  type AndroidRelayServerStatus,
} from './utils/localOnlyHotspot.ts';
import {
  generateMobileHubPin,
  normalizeMobileHubName,
  type MobileHubNetworkMode,
  type MobileHubSessionState,
} from './utils/mobileHub.ts';
import { TopBar, type TopBarNavItem } from './components/TopBar.tsx';
import { LandingView } from './components/LandingView.tsx';
import { MobileHubDashboard } from './components/MobileHubDashboard.tsx';
import {
  HostDashboard,
  type HostNetworkSelfTest,
  type HostTabId,
} from './components/HostDashboard.tsx';
import { TeacherDashboard } from './components/TeacherDashboard.tsx';
import { StudentDashboard } from './components/StudentDashboard.tsx';
import { DownloadsModal } from './components/DownloadsModal.tsx';
import { SmartQrScannerModal } from './components/SmartQrScannerModal.tsx';
import {
  probeHubReachability,
  type HubProbeResult,
  type SmartJoinPayload,
} from './utils/smartJoin.ts';
import type {
  ActiveAndroidRelayInfo,
  RelayActivationResult,
} from './components/CascadeRelayPanel.tsx';

const EMPTY_TELEMETRY: SwarmTelemetry = {
  totalPeers: 0,
  studentCount: 0,
  teacherCount: 0,
  activeP2PLinks: 0,
  bytesServedByHost: 0,
  bytesSharedByPeers: 0,
  bandwidthSavedPercent: 0,
  diskUsedBytes: 0,
  diskLimitBytes: 0,
  peers: [],
  activeLinks: [],
};

const EMPTY_HUB_LOCK: HubLockStatus = {
  hostActive: false,
  activeHostName: null,
  claimedAt: null,
  openAccess: false,
  filesCount: 0,
};

const HOST_NAV: TopBarNavItem[] = [
  { id: 'overview', label: 'Tableau de bord' },
  { id: 'files', label: 'Fichiers partagés' },
  { id: 'swarm', label: 'Essaim P2P' },
  { id: 'hotspot', label: 'Assistant Hotspot' },
];

const DEVICE_ID_STORAGE_KEY = 'classmesh-device-id';
let memoryFallbackDeviceId = '';

function getOrCreateClientDeviceId(): string {
  try {
    const existing = window.localStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (existing && /^[a-zA-Z0-9_-]{6,64}$/.test(existing)) {
      return existing;
    }
    const bytes = new Uint8Array(8);
    if (window.crypto?.getRandomValues) {
      window.crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    const generated = `dev_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
    window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, generated);
    return generated;
  } catch {
    if (!memoryFallbackDeviceId) {
      memoryFallbackDeviceId = `dev_${Math.random().toString(36).slice(2, 12)}`;
    }
    return memoryFallbackDeviceId;
  }
}

export default function App() {
  const { theme, toggleTheme } = useTheme();
  const clientOs = useMemo(() => detectClientOS(), []);
  const [clientArch, setClientArch] = useState<ClientArch>(() => detectClientArchSync());
  const [releaseItems, setReleaseItems] = useState<MinimalReleaseArtifact[]>([]);
  const webrtcSupported =
    typeof window !== 'undefined' && typeof window.RTCPeerConnection !== 'undefined';

  const [session, setSession] = useState<SessionInfo | null>(null);
  const [joinUrl, setJoinUrl] = useState<string>('');
  const [diagnostic, setDiagnostic] = useState<NetworkDiagnosticSummary | null>(null);
  const [hotspot, setHotspot] = useState<HotspotShareState | null>(null);
  const [hubLock, setHubLock] = useState<HubLockStatus>(EMPTY_HUB_LOCK);
  const [files, setFiles] = useState<SharedFileMeta[]>([]);
  const [telemetry, setTelemetry] = useState<SwarmTelemetry>(EMPTY_TELEMETRY);
  const [transfers, setTransfers] = useState<Record<string, TransferProgressState>>({});

  const [hostTab, setHostTab] = useState<HostTabId>('overview');
  const [isBusy, setIsBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [socketConnected, setSocketConnected] = useState(false);
  const [isRefreshingFiles, setIsRefreshingFiles] = useState(false);
  const [forceHttpFallback, setForceHttpFallback] = useState(false);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const [downloadsOpen, setDownloadsOpen] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannedPin, setScannedPin] = useState<string>('');
  const isNativeApp = useMemo(() => isNativeCapacitorApp(), []);
  const hasWinOverlay = useMemo(
    () =>
      typeof window !== 'undefined' &&
      Boolean(
        (window as unknown as { classMeshDesktop?: { hasWinTitleBarOverlay?: boolean } })
          .classMeshDesktop?.hasWinTitleBarOverlay
      ),
    []
  );
  const [isAppInstalled, setIsAppInstalled] = useState<boolean>(() => isAppInstalledSync());
  const [nativeHubOrigin, setNativeHubOrigin] = useState<string>(() => getSavedHubOrigin());
  const [activeAndroidRelay, setActiveAndroidRelay] = useState<ActiveAndroidRelayInfo | null>(null);
  const [mobileHub, setMobileHub] = useState<MobileHubSessionState | null>(null);
  const [mobileHubStatus, setMobileHubStatus] = useState<
    (AndroidRelayServerStatus & { urlQrDataUrl: string | null }) | null
  >(null);
  const [mobileHubBusy, setMobileHubBusy] = useState(false);
  const [mobileHubError, setMobileHubError] = useState<string | null>(null);

  useEffect(() => {
    void detectClientArchAsync().then((arch) => setClientArch(arch));
  }, []);

  useEffect(() => {
    let active = true;
    void detectAppInstalledAsync().then((installed) => {
      if (active && installed) setIsAppInstalled(true);
    });
    const onInstalled = () => setIsAppInstalled(true);
    window.addEventListener('appinstalled', onInstalled);
    const mq =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(display-mode: standalone)')
        : null;
    const onDisplayChange = (ev: MediaQueryListEvent) => {
      if (ev.matches) setIsAppInstalled(true);
    };
    mq?.addEventListener?.('change', onDisplayChange);
    return () => {
      active = false;
      window.removeEventListener('appinstalled', onInstalled);
      mq?.removeEventListener?.('change', onDisplayChange);
    };
  }, []);

  useEffect(() => {
    if (isAppInstalled) return;
    fetch('/api/releases')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (Array.isArray(data?.items)) {
          setReleaseItems(data.items as MinimalReleaseArtifact[]);
        }
      })
      .catch(() => undefined);
  }, [isAppInstalled]);

  const dynamicDownload = useMemo(
    () => resolveDynamicDownloadCTA(clientOs, clientArch, releaseItems, APP_DISTRIBUTION),
    [clientOs, clientArch, releaseItems]
  );

  const openDownloadsHandler = isAppInstalled ? undefined : () => setDownloadsOpen(true);

  const socketRef = useRef<Socket | null>(null);
  const engineRef = useRef<HybridTransferEngine | null>(null);
  const refreshFilesInFlightRef = useRef(false);
  const activeSessionTokenRef = useRef<string | null>(null);

  const urlParams = useMemo(() => {
    if (typeof window === 'undefined') return new URLSearchParams();
    return new URLSearchParams(window.location.search);
  }, []);

  const initialPin = scannedPin || urlParams.get('pin') || '';

  const refreshPublicStatus = useCallback(() => {
    if (isNativeApp && !getSavedHubOrigin()) return;
    fetch(hubUrl('/api/hub/status'))
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.diagnostic) {
          setDiagnostic(data.diagnostic as NetworkDiagnosticSummary);
        }
        if (data?.hubLock) {
          setHubLock(data.hubLock as HubLockStatus);
        }
      })
      .catch(() => undefined);
  }, [isNativeApp]);

  const handleSaveNativeHubOrigin = useCallback(
    async (rawOrigin: string) => {
      const saved = setSavedHubOrigin(rawOrigin);
      setNativeHubOrigin(saved);
      setAuthError(null);
      if (!saved) return;

      const probe = await probeHubReachability(saved, 2200);
      if (probe === 'http_relay') {
        window.location.href = saved;
        return;
      }
      if (probe === 'classmesh_hub') {
        refreshPublicStatus();
        return;
      }

      setAuthError(
        `Impossible de joindre ${saved}. Vérifiez que ce téléphone est connecté au Wi-Fi partagé (acceptez « Rester connecté » si Android signale l’absence d’internet).`
      );
    },
    [refreshPublicStatus]
  );

  // Load initial public Hub diagnostic + subscribe to live /lobby lock updates while unsigned
  useEffect(() => {
    refreshPublicStatus();

    if (session) return;
    if (isNativeApp && !nativeHubOrigin) return;
    const lobbySocket = io(`${getHubSocketOrigin()}/lobby`, {
      reconnection: true,
      reconnectionDelay: 1500,
    });
    lobbySocket.on('hub:lock-changed', (nextLock: HubLockStatus) => {
      if (nextLock) setHubLock(nextLock);
    });
    return () => {
      lobbySocket.disconnect();
    };
  }, [session, refreshPublicStatus, isNativeApp, nativeHubOrigin]);

  const handleStartHost = useCallback(
    async (hubName: string) => {
      setIsBusy(true);
      setAuthError(null);
      try {
        const res = await fetch(hubUrl('/api/host/claim'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            displayName: hubName,
            os: clientOs,
            deviceId: getOrCreateClientDeviceId(),
            originHint: window.location.origin,
          }),
        });
        const data = await res.json();
        if (data?.hubLock) {
          setHubLock(data.hubLock as HubLockStatus);
        }
        if (!res.ok) {
          setAuthError(data.error || 'Impossible de lancer le Hub.');
          return;
        }
        setSession(data.session as SessionInfo);
        setJoinUrl(data.joinUrl || '');
        if (data.diagnostic) setDiagnostic(data.diagnostic);
        if (data.hotspot) setHotspot(data.hotspot as HotspotShareState);
        if (Array.isArray(data.files)) setFiles(data.files);
        if (data.telemetry) setTelemetry(data.telemetry);
        setHostTab('overview');
      } catch {
        setAuthError('Serveur local injoignable. Vérifiez que le Hub est démarré.');
      } finally {
        setIsBusy(false);
      }
    },
    [clientOs]
  );

  const handleJoinOpen = useCallback(
    async (displayName: string) => {
      setIsBusy(true);
      setAuthError(null);
      try {
        const res = await fetch(hubUrl('/api/auth/join-open'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            displayName,
            os: clientOs,
            deviceId: getOrCreateClientDeviceId(),
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          setAuthError(data.error || 'Accès libre indisponible.');
          return;
        }
        setSession(data.session as SessionInfo);
        if (data.diagnostic) setDiagnostic(data.diagnostic);
        if (Array.isArray(data.files)) setFiles(data.files);
        if (data.telemetry) setTelemetry(data.telemetry);
      } catch {
        setAuthError('Connexion au Hub local impossible.');
      } finally {
        setIsBusy(false);
      }
    },
    [clientOs]
  );

  // Support Electron auto-launch (?role=host), ?autostart=1, or instant QR open-access join (?join=auto)
  const autoStartedRef = useRef(false);
  useEffect(() => {
    if (autoStartedRef.current) return;
    if (urlParams.get('role') === 'host' || urlParams.get('autostart') === '1') {
      autoStartedRef.current = true;
      void handleStartHost('Hub Salle de Classe');
    } else if (urlParams.get('join') === 'auto') {
      autoStartedRef.current = true;
      if (typeof window !== 'undefined') {
        window.history.replaceState({}, '', window.location.pathname);
      }
      void handleJoinOpen('');
    }
  }, [urlParams, handleStartHost, handleJoinOpen]);

  const handleJoinSession = useCallback(
    async (pin: string, displayName: string) => {
      setIsBusy(true);
      setAuthError(null);
      try {
        const res = await fetch(hubUrl('/api/auth/join'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pin,
            displayName,
            os: clientOs,
            deviceId: getOrCreateClientDeviceId(),
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          setAuthError(data.error || 'Code PIN invalide.');
          return;
        }
        setSession(data.session as SessionInfo);
        if (data.diagnostic) setDiagnostic(data.diagnostic);
        if (Array.isArray(data.files)) setFiles(data.files);
        if (data.telemetry) setTelemetry(data.telemetry);
      } catch {
        setAuthError('Connexion au Hub local impossible.');
      } finally {
        setIsBusy(false);
      }
    },
    [clientOs]
  );

  const handleUpgradeToTeacher = useCallback(
    async (pin: string, displayName?: string) => {
      if (!session) return;
      const res = await fetch(hubUrl('/api/auth/upgrade-teacher'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify({ pin, displayName }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Code PIN Professeur invalide.');
      }
      setSession(data.session as SessionInfo);
      if (data.diagnostic) setDiagnostic(data.diagnostic);
      if (Array.isArray(data.files)) setFiles(data.files);
      if (data.telemetry) setTelemetry(data.telemetry);
    },
    [session]
  );

  // Establish Socket.io signaling + HybridTransferEngine when authenticated
  // CRITICAL: Depend strictly on token/peerId/nativeHubOrigin — never on the full `session` object — so QR/PIN/network updates
  // never tear down the active socket or start the 15s Host auto-release timer.
  const sessionToken = session?.token ?? null;
  const sessionPeerId = session?.peerId ?? null;

  useEffect(() => {
    activeSessionTokenRef.current = sessionToken;
  }, [sessionToken]);

  const refreshFiles = useCallback(
    async (options?: { manual?: boolean; tokenOverride?: string }) => {
      const token = options?.tokenOverride ?? activeSessionTokenRef.current;
      if (!token) return;
      if (refreshFilesInFlightRef.current && !options?.manual) return;

      refreshFilesInFlightRef.current = true;
      if (options?.manual) setIsRefreshingFiles(true);
      try {
        const res = await fetch(hubUrl('/api/files'), {
          method: 'GET',
          cache: 'no-store',
          headers: {
            Authorization: `Bearer ${token}`,
            'Cache-Control': 'no-cache',
            Pragma: 'no-cache',
          },
        });
        if (!res.ok) return;
        const data = (await res.json().catch(() => null)) as { files?: SharedFileMeta[] } | null;
        if (
          activeSessionTokenRef.current === token &&
          Array.isArray(data?.files)
        ) {
          const nextFiles = data.files;
          setFiles((prev) => (hasFileCatalogChanged(prev, nextFiles) ? nextFiles : prev));
        }
      } catch {
        // Silent background retry; next Socket.IO event or poll interval will re-attempt
      } finally {
        refreshFilesInFlightRef.current = false;
        if (options?.manual) setIsRefreshingFiles(false);
      }
    },
    []
  );

  useEffect(() => {
    if (!sessionToken || !sessionPeerId) {
      engineRef.current?.destroy();
      engineRef.current = null;
      socketRef.current?.disconnect();
      socketRef.current = null;
      setSocketConnected(false);
      return;
    }

    const socketOrigin = isNativeApp && nativeHubOrigin ? nativeHubOrigin : getHubSocketOrigin();
    const socket = io(socketOrigin, {
      auth: {
        token: sessionToken,
        webrtcCapable: webrtcSupported && !forceHttpFallback,
      },
      transports: ['websocket', 'polling'],
      timeout: 10_000,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 800,
      reconnectionDelayMax: 4000,
    });
    socketRef.current = socket;

    const engine = new HybridTransferEngine({
      socket,
      token: sessionToken,
      localPeerId: sessionPeerId,
      onProgress: (fileId, progressState) => {
        setTransfers((prev) => ({
          ...prev,
          [fileId]: progressState,
        }));
      },
    });
    engine.setForceHttpFallback(forceHttpFallback);
    engineRef.current = engine;

    const syncNow = () => {
      void refreshFiles({ tokenOverride: sessionToken });
      if (!socket.connected) {
        socket.connect();
      } else {
        socket.emit('peer:heartbeat');
        socket.emit('swarm:sync');
      }
    };

    socket.on('connect', () => {
      setSocketConnected(true);
      socket.emit('peer:heartbeat');
      socket.emit('swarm:sync');
      void refreshFiles({ tokenOverride: sessionToken });
    });
    socket.on('disconnect', () => setSocketConnected(false));
    socket.on('connect_error', () => {
      setSocketConnected(false);
      void refreshFiles({ tokenOverride: sessionToken });
    });

    socket.on('catalog:updated', (nextFiles: SharedFileMeta[]) => {
      if (Array.isArray(nextFiles)) {
        setFiles((prev) => (hasFileCatalogChanged(prev, nextFiles) ? nextFiles : prev));
      }
    });

    socket.on('swarm:telemetry', (nextTelemetry: SwarmTelemetry) => {
      if (nextTelemetry) setTelemetry(nextTelemetry);
    });

    socket.on('session:purged', () => {
      setTransfers({});
      void engine.storage.clearAll();
      setSessionNotice('L’Hôte Réseau a purgé les fichiers temporaires de la session.');
      setTimeout(() => setSessionNotice(null), 6000);
    });

    socket.on('hub:ended', (payload: { reason?: string }) => {
      engine.destroy();
      void engine.storage.clearAll();
      socket.disconnect();
      setSession(null);
      setFiles([]);
      setTransfers({});
      setHubLock(EMPTY_HUB_LOCK);
      setSessionNotice(
        payload?.reason || 'La session du Hub a été fermée par l’Hôte. Vous pouvez maintenant héberger un nouveau Hub.'
      );
      setTimeout(() => setSessionNotice(null), 8000);
    });

    // Reconnect & fetch latest catalog immediately when a phone unlocks / returns to foreground / regains Wi-Fi
    const handleVisibilityWake = () => {
      if (document.visibilityState === 'visible') {
        syncNow();
      }
    };
    const handleNetworkOnline = () => syncNow();
    const handleWindowFocus = () => syncNow();
    const handlePageShow = () => syncNow();

    document.addEventListener('visibilitychange', handleVisibilityWake);
    window.addEventListener('online', handleNetworkOnline);
    window.addEventListener('focus', handleWindowFocus);
    window.addEventListener('pageshow', handlePageShow);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityWake);
      window.removeEventListener('online', handleNetworkOnline);
      window.removeEventListener('focus', handleWindowFocus);
      window.removeEventListener('pageshow', handlePageShow);
      engine.destroy();
      socket.disconnect();
      if (engineRef.current === engine) engineRef.current = null;
      if (socketRef.current === socket) socketRef.current = null;
    };
  }, [sessionToken, sessionPeerId, webrtcSupported, isNativeApp, nativeHubOrigin, refreshFiles]);

  // Guaranteed HTTP catalog sync fallback so mobile apps & flaky Wi-Fi sessions
  // always receive newly published/deleted resources without disconnecting.
  useEffect(() => {
    if (!sessionToken) return;
    const intervalMs = computeCatalogPollIntervalMs({ socketConnected, isNativeApp });
    const intervalId = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void refreshFiles({ tokenOverride: sessionToken });
    }, intervalMs);
    return () => window.clearInterval(intervalId);
  }, [sessionToken, socketConnected, isNativeApp, refreshFiles]);

  useEffect(() => {
    engineRef.current?.setForceHttpFallback(forceHttpFallback);
  }, [forceHttpFallback]);

  const handleLeaveSession = async () => {
    const currentSession = session;
    if (currentSession?.role === 'host') {
      try {
        const res = await fetch(hubUrl('/api/host/release'), {
          method: 'POST',
          headers: { Authorization: `Bearer ${currentSession.token}` },
        });
        if (res.ok) {
          const data = await res.json();
          if (data?.hubLock) setHubLock(data.hubLock as HubLockStatus);
        }
      } catch {
        // Proceed with local cleanup even if network call fails
      }
    }

    if (isNativeApp && activeAndroidRelay) {
      await stopAndroidRelayServer().catch(() => undefined);
      await stopAndroidLocalHotspot().catch(() => undefined);
      setActiveAndroidRelay(null);
    }

    engineRef.current?.destroy();
    if (socketRef.current?.connected) {
      socketRef.current.emit('session:leave');
    }
    socketRef.current?.disconnect();
    setSession(null);
    setHotspot(null);
    setFiles([]);
    setTransfers({});
    setAuthError(null);
    setSessionNotice(
      currentSession?.role === 'host'
        ? 'Hub libéré et fichiers temporaires effacés. Un autre appareil peut maintenant héberger la session.'
        : null
    );
    if (currentSession?.role === 'host') {
      setTimeout(() => setSessionNotice(null), 6000);
    }
    refreshPublicStatus();
  };

  const handleToggleOpenAccess = async (enabled: boolean) => {
    if (!session) return;
    const res = await fetch(hubUrl('/api/host/access-mode'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.token}`,
      },
      body: JSON.stringify({
        openAccess: enabled,
        originHint: window.location.origin,
      }),
    });
    if (!res.ok) return;
    const data = await res.json();
    if (data.hubLock) setHubLock(data.hubLock as HubLockStatus);
    if (data.joinUrl) setJoinUrl(data.joinUrl);
    if (data.qrDataUrl) {
      setSession((prev) => (prev ? { ...prev, qrDataUrl: data.qrDataUrl } : prev));
    }
  };

  const handleRefreshHotspot = async () => {
    if (!session) return;
    const res = await fetch(hubUrl('/api/host/hotspot/refresh'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.token}`,
      },
      body: JSON.stringify({ originHint: window.location.origin }),
    });
    if (!res.ok) return;
    const data = await res.json();
    if (data.hotspot) setHotspot(data.hotspot as HotspotShareState);
    if (data.diagnostic) setDiagnostic(data.diagnostic as NetworkDiagnosticSummary);
    if (data.joinUrl) setJoinUrl(data.joinUrl);
    if (data.qrDataUrl) {
      setSession((prev) => (prev ? { ...prev, qrDataUrl: data.qrDataUrl } : prev));
    }
  };

  const handleRotateHotspot = async () => {
    if (!session) return;
    const res = await fetch(hubUrl('/api/host/hotspot/rotate'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.token}`,
      },
      body: JSON.stringify({ originHint: window.location.origin }),
    });
    if (!res.ok) return;
    const data = await res.json();
    if (data.hotspot) setHotspot(data.hotspot as HotspotShareState);
    if (data.diagnostic) setDiagnostic(data.diagnostic as NetworkDiagnosticSummary);
    if (data.joinUrl) setJoinUrl(data.joinUrl);
    if (data.qrDataUrl) {
      setSession((prev) => (prev ? { ...prev, qrDataUrl: data.qrDataUrl } : prev));
    }
  };

  const handleRefreshNetwork = useCallback(
    async (preferredIp?: string) => {
      if (!session || session.role !== 'host') return;
      try {
        const res = await fetch(hubUrl('/api/host/network/refresh'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session.token}`,
          },
          body: JSON.stringify({
            originHint: window.location.origin,
            preferredIp,
          }),
        });
        if (!res.ok) return;
        const data = await res.json();
        if (data.diagnostic) setDiagnostic(data.diagnostic as NetworkDiagnosticSummary);
        if (data.hotspot) setHotspot(data.hotspot as HotspotShareState);
        if (data.joinUrl) setJoinUrl(data.joinUrl);
        if (data.qrDataUrl) {
          setSession((prev) => (prev ? { ...prev, qrDataUrl: data.qrDataUrl } : prev));
        }
      } catch {
        // Ignore transient offline errors during polling
      }
    },
    [session]
  );

  // Auto-detect when an offline Host connects to a Wi-Fi / Hotspot OR when Windows Wi-Fi Direct AP assigns 192.168.137.1 after the first device joins
  const shouldPollHostNetwork =
    session?.role === 'host' &&
    (diagnostic?.hasReachableLan === false ||
      diagnostic?.hotspotIpPending === true ||
      (hotspot?.status === 'hotspot_active' && diagnostic?.interfaces?.[0]?.kind !== 'hotspot'));

  useEffect(() => {
    if (!shouldPollHostNetwork) return;
    const timer = setInterval(() => {
      void handleRefreshNetwork();
    }, 2500);
    return () => clearInterval(timer);
  }, [shouldPollHostNetwork, handleRefreshNetwork]);

  const handleOpenOsHotspotSettings = async (): Promise<string | null> => {
    if (!session) return null;
    try {
      const res = await fetch(hubUrl('/api/host/hotspot/open-os-settings'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.token}` },
      });
      const data = await res.json();
      return typeof data?.message === 'string' ? data.message : null;
    } catch {
      return null;
    }
  };

  const handleConfigureWindowsFirewall = async (): Promise<string | null> => {
    if (!session) return null;
    try {
      const res = await fetch(hubUrl('/api/host/hotspot/firewall'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.token}` },
      });
      const data = await res.json();
      if (data?.hotspot) setHotspot(data.hotspot as HotspotShareState);
      return typeof data?.message === 'string' ? data.message : null;
    } catch {
      return 'Impossible de contacter le Hub local pour configurer le Pare-feu Windows.';
    }
  };

  const handleRunNetworkSelfTest = useCallback(async (): Promise<HostNetworkSelfTest | null> => {
    if (!session || session.role !== 'host') return null;
    try {
      const res = await fetch(hubUrl('/api/host/network/self-test'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.token}` },
      });
      if (!res.ok) return null;
      return (await res.json()) as HostNetworkSelfTest;
    } catch {
      return null;
    }
  }, [session]);

  const handleGenerateWifiQr = async (ssid: string, password: string) => {
    if (!session) throw new Error('Session Hôte inactive.');
    const res = await fetch(hubUrl('/api/host/hotspot/wifi-qr'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.token}`,
      },
      body: JSON.stringify({ ssid, password, originHint: window.location.origin }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(
        typeof data?.error === 'string'
          ? data.error
          : `Impossible de générer le QR Code Wi-Fi (HTTP ${res.status}).`
      );
    }
    if (data.hotspot) setHotspot(data.hotspot as HotspotShareState);
    if (data.joinUrl) setJoinUrl(data.joinUrl);
    if (data.qrDataUrl) {
      setSession((prev) => (prev ? { ...prev, qrDataUrl: data.qrDataUrl } : prev));
    }
  };

  const handleRegeneratePins = async () => {
    if (!session) return;
    const res = await fetch(hubUrl('/api/host/regenerate-pins'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.token}`,
      },
      body: JSON.stringify({ originHint: window.location.origin }),
    });
    if (!res.ok) return;
    const data = await res.json();
    setSession((prev) =>
      prev
        ? {
            ...prev,
            classPin: data.classPin,
            teacherPin: data.teacherPin,
            qrDataUrl: data.qrDataUrl,
          }
        : prev
    );
    if (data.joinUrl) setJoinUrl(data.joinUrl);
  };

  const handlePurgeSession = async () => {
    if (!session) return;
    const res = await fetch(hubUrl('/api/session/purge'), {
      method: 'POST',
      headers: { Authorization: `Bearer ${session.token}` },
    });
    if (res.ok) {
      const data = await res.json();
      setFiles(data.files ?? []);
      if (data.telemetry) setTelemetry(data.telemetry);
      setTransfers({});
    }
  };

  const handleFileUploaded = (uploadedFile: SharedFileMeta) => {
    setFiles((prev) =>
      prev.some((f) => f.id === uploadedFile.id) ? prev : [uploadedFile, ...prev]
    );
  };

  const handleDeleteFile = async (fileId: string) => {
    if (!session) return;
    const res = await fetch(hubUrl(`/api/files/${encodeURIComponent(fileId)}`), {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${session.token}` },
    });
    if (res.ok) {
      setFiles((prev) => prev.filter((f) => f.id !== fileId));
    }
  };

  const handleDownloadFile = async (file: SharedFileMeta) => {
    const engine = engineRef.current;
    if (!engine) return;
    await engine.downloadFile(file);
  };

  const handleStopAndroidRelay = async () => {
    await stopAndroidRelayServer().catch(() => undefined);
    await stopAndroidLocalHotspot().catch(() => undefined);
    setActiveAndroidRelay(null);
  };

  useEffect(() => {
    if (!isNativeApp || !activeAndroidRelay) return;
    const wifiCreds = activeAndroidRelay.ssid
      ? {
          ssid: activeAndroidRelay.ssid,
          password: activeAndroidRelay.password,
        }
      : undefined;
    const intervalId = window.setInterval(() => {
      void getAndroidRelayServerStatus(wifiCreds)
        .then((fresh) => {
          if (!fresh?.running) return;
          setActiveAndroidRelay((prev) => {
            if (!prev) return prev;
            if (
              prev.relayUrl === fresh.url &&
              prev.urlQrDataUrl === fresh.urlQrDataUrl &&
              prev.filesCount === fresh.filesCount
            ) {
              return prev;
            }
            return {
              ...prev,
              relayUrl: fresh.url,
              urlQrDataUrl: fresh.urlQrDataUrl,
              filesCount: fresh.filesCount,
            };
          });
        })
        .catch(() => undefined);
    }, 1500);
    return () => {
      window.clearInterval(intervalId);
    };
  }, [isNativeApp, activeAndroidRelay]);

  // Live telemetry/status polling while hosting a Mobile Hub on Android
  useEffect(() => {
    if (!isNativeApp || !mobileHub) return;
    const qrOpts = {
      ssid: mobileHub.mode === 'ephemeral_wifi' ? mobileHub.ssid : null,
      password: mobileHub.mode === 'ephemeral_wifi' ? mobileHub.password : null,
      pin: mobileHub.pin,
    };
    const intervalId = window.setInterval(() => {
      void getAndroidRelayServerStatus(qrOpts)
        .then((fresh) => {
          if (!fresh?.running) return;
          setMobileHubStatus((prev) =>
            hasAndroidRelayStatusChanged(prev, fresh) ? fresh : prev
          );
        })
        .catch(() => undefined);
    }, 1500);
    return () => window.clearInterval(intervalId);
  }, [isNativeApp, mobileHub]);

  const handleStartMobileHub = useCallback(
    async (options: {
      hubName: string;
      mode: MobileHubNetworkMode;
      requirePin: boolean;
    }) => {
      const normalizedName = normalizeMobileHubName(options.hubName);
      const pin = options.requirePin ? generateMobileHubPin() : null;
      setMobileHubBusy(true);
      setMobileHubError(null);
      try {
        let ssid: string | null = null;
        let password: string | null = null;
        let wifiQrDataUrl: string | null = null;

        if (options.mode === 'ephemeral_wifi') {
          const hotspotRes = await startAndroidLocalHotspot();
          if (hotspotRes.active) {
            ssid = hotspotRes.ssid || null;
            password = hotspotRes.password || null;
            wifiQrDataUrl = hotspotRes.wifiQrDataUrl;
          }
        } else {
          await stopAndroidLocalHotspot().catch(() => undefined);
        }

        const serverRes = await startAndroidRelayServer(
          DEFAULT_ANDROID_RELAY_PORT,
          { ssid, password, pin },
          { hubName: normalizedName, pin }
        );
        setMobileHub({
          hubName: normalizedName,
          mode: options.mode,
          pin,
          ssid,
          password,
          wifiQrDataUrl,
        });
        setMobileHubStatus(serverRes);
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Impossible de démarrer le Hub sur ce téléphone.';
        setMobileHubError(msg);
        throw err;
      } finally {
        setMobileHubBusy(false);
      }
    },
    []
  );

  const handleStopMobileHub = useCallback(async () => {
    setMobileHubBusy(true);
    try {
      await stopAndroidRelayServer().catch(() => undefined);
      await stopAndroidLocalHotspot().catch(() => undefined);
    } finally {
      setMobileHub(null);
      setMobileHubStatus(null);
      setMobileHubError(null);
      setMobileHubBusy(false);
    }
  }, []);

  const handleMobileHubPickFiles = useCallback(async () => {
    if (!mobileHub) return;
    setMobileHubBusy(true);
    setMobileHubError(null);
    try {
      const next = await pickAndStageAndroidRelayFiles({
        ssid: mobileHub.mode === 'ephemeral_wifi' ? mobileHub.ssid : null,
        password: mobileHub.mode === 'ephemeral_wifi' ? mobileHub.password : null,
        pin: mobileHub.pin,
      });
      setMobileHubStatus(next);
    } catch (err) {
      setMobileHubError(
        err instanceof Error ? err.message : 'Impossible d’ajouter ces fichiers.'
      );
    } finally {
      setMobileHubBusy(false);
    }
  }, [mobileHub]);

  const handleMobileHubRemoveFile = useCallback(
    async (fileId: string) => {
      if (!mobileHub) return;
      setMobileHubBusy(true);
      setMobileHubError(null);
      try {
        const next = await removeAndroidRelayFile(fileId, {
          ssid: mobileHub.mode === 'ephemeral_wifi' ? mobileHub.ssid : null,
          password: mobileHub.mode === 'ephemeral_wifi' ? mobileHub.password : null,
          pin: mobileHub.pin,
        });
        setMobileHubStatus(next);
      } catch (err) {
        setMobileHubError(
          err instanceof Error ? err.message : 'Impossible de retirer ce fichier.'
        );
      } finally {
        setMobileHubBusy(false);
      }
    },
    [mobileHub]
  );

  const handleMobileHubClearFiles = useCallback(async () => {
    if (!mobileHub) return;
    setMobileHubBusy(true);
    setMobileHubError(null);
    try {
      const next = await clearAndroidRelayFiles({
        ssid: mobileHub.mode === 'ephemeral_wifi' ? mobileHub.ssid : null,
        password: mobileHub.mode === 'ephemeral_wifi' ? mobileHub.password : null,
        pin: mobileHub.pin,
      });
      setMobileHubStatus(next);
    } catch (err) {
      setMobileHubError(
        err instanceof Error ? err.message : 'Impossible de vider les fichiers.'
      );
    } finally {
      setMobileHubBusy(false);
    }
  }, [mobileHub]);

  const handleMobileHubRename = useCallback(
    async (nextName: string) => {
      if (!mobileHub) return;
      const normalized = normalizeMobileHubName(nextName);
      setMobileHubBusy(true);
      setMobileHubError(null);
      try {
        const next = await configureAndroidMobileHub({
          hubName: normalized,
          pin: mobileHub.pin,
          ssid: mobileHub.mode === 'ephemeral_wifi' ? mobileHub.ssid : null,
          password: mobileHub.mode === 'ephemeral_wifi' ? mobileHub.password : null,
        });
        setMobileHub((prev) => (prev ? { ...prev, hubName: normalized } : prev));
        setMobileHubStatus(next);
      } catch (err) {
        setMobileHubError(
          err instanceof Error ? err.message : 'Impossible de renommer le Hub.'
        );
      } finally {
        setMobileHubBusy(false);
      }
    },
    [mobileHub]
  );

  const handleMobileHubTogglePin = useCallback(
    async (enabled: boolean) => {
      if (!mobileHub) return;
      const nextPin = enabled ? generateMobileHubPin() : null;
      setMobileHubBusy(true);
      setMobileHubError(null);
      try {
        const next = await configureAndroidMobileHub({
          hubName: mobileHub.hubName,
          pin: nextPin,
          ssid: mobileHub.mode === 'ephemeral_wifi' ? mobileHub.ssid : null,
          password: mobileHub.mode === 'ephemeral_wifi' ? mobileHub.password : null,
        });
        setMobileHub((prev) => (prev ? { ...prev, pin: nextPin } : prev));
        setMobileHubStatus(next);
      } catch (err) {
        setMobileHubError(
          err instanceof Error ? err.message : 'Impossible de modifier le code PIN.'
        );
      } finally {
        setMobileHubBusy(false);
      }
    },
    [mobileHub]
  );

  const handleMobileHubRegeneratePin = useCallback(async () => {
    if (!mobileHub) return;
    const nextPin = generateMobileHubPin();
    setMobileHubBusy(true);
    setMobileHubError(null);
    try {
      const next = await configureAndroidMobileHub({
        hubName: mobileHub.hubName,
        pin: nextPin,
        ssid: mobileHub.mode === 'ephemeral_wifi' ? mobileHub.ssid : null,
        password: mobileHub.mode === 'ephemeral_wifi' ? mobileHub.password : null,
      });
      setMobileHub((prev) => (prev ? { ...prev, pin: nextPin } : prev));
      setMobileHubStatus(next);
    } catch (err) {
      setMobileHubError(
        err instanceof Error ? err.message : 'Impossible de régénérer le code PIN.'
      );
    } finally {
      setMobileHubBusy(false);
    }
  }, [mobileHub]);

  const handleMobileHubSwitchMode = useCallback(
    async (nextMode: MobileHubNetworkMode) => {
      if (!mobileHub || mobileHub.mode === nextMode) return;
      setMobileHubBusy(true);
      setMobileHubError(null);
      try {
        let ssid: string | null = null;
        let password: string | null = null;
        let wifiQrDataUrl: string | null = null;

        if (nextMode === 'ephemeral_wifi') {
          const hotspotRes = await startAndroidLocalHotspot();
          if (hotspotRes.active) {
            ssid = hotspotRes.ssid || null;
            password = hotspotRes.password || null;
            wifiQrDataUrl = hotspotRes.wifiQrDataUrl;
          }
        } else {
          await stopAndroidLocalHotspot().catch(() => undefined);
        }

        const fresh = await getAndroidRelayServerStatus({
          ssid,
          password,
          pin: mobileHub.pin,
        });
        setMobileHub((prev) =>
          prev
            ? {
                ...prev,
                mode: nextMode,
                ssid,
                password,
                wifiQrDataUrl,
              }
            : prev
        );
        setMobileHubStatus(fresh);
      } catch (err) {
        setMobileHubError(
          err instanceof Error
            ? err.message
            : 'Impossible de changer de mode réseau.'
        );
      } finally {
        setMobileHubBusy(false);
      }
    },
    [mobileHub]
  );

  const handleActivateRelay = async (
    readyFiles: SharedFileMeta[],
    relayMode: RelayNetworkMode = 'same_wifi'
  ): Promise<RelayActivationResult> => {
    if (!session || readyFiles.length === 0) {
      return {
        status: 'error',
        message: 'Téléchargez au moins un fichier complet avant d’activer le Hub Relais.',
      };
    }

    const useEphemeralHotspot = requiresHotspotCreationForRelay(relayMode);

    // Path 1: Native Android App -> stage files (prefer zero-copy from Téléchargements URI if already saved) + HTTP Relay Server
    if (isNativeApp) {
      let stagedCount = 0;
      for (const file of readyFiles) {
        const nativeUri = transfers[file.id]?.nativeUri || engineRef.current?.getNativeUri(file.id);
        let stagedFromNative = false;
        if (nativeUri) {
          try {
            await stageAndroidRelayUri({
              uri: nativeUri,
              name: file.name,
              mimeType: file.mimeType,
              sha256: file.sha256,
            });
            stagedFromNative = true;
          } catch {
            stagedFromNative = false;
          }
        }
        if (!stagedFromNative) {
          const streamUrl = hubUrl(`/api/files/${encodeURIComponent(file.id)}/stream`);
          await stageAndroidRelayFile({
            url: streamUrl,
            token: session.token,
            name: file.name,
            mimeType: file.mimeType,
            sha256: file.sha256,
          });
        }
        stagedCount += 1;
      }

      if (useEphemeralHotspot) {
        const hotspotRes = await startAndroidLocalHotspot();
        const relayWifi = { ssid: hotspotRes.ssid, password: hotspotRes.password };
        const serverRes = await startAndroidRelayServer(DEFAULT_ANDROID_RELAY_PORT, relayWifi);

        const androidRelay: ActiveAndroidRelayInfo = {
          mode: 'ephemeral_wifi',
          ssid: hotspotRes.ssid || 'Wi-Fi Éphémère Android',
          password: hotspotRes.password || null,
          wifiQrDataUrl: hotspotRes.wifiQrDataUrl,
          relayUrl: serverRes.url,
          urlQrDataUrl: serverRes.urlQrDataUrl,
          filesCount: stagedCount,
          wave: 2,
        };
        setActiveAndroidRelay(androidRelay);

        return {
          status: 'android_relay_active',
          message: `Hub Relais Android + Wi-Fi éphémère actif (${stagedCount} fichier(s) SHA-256).`,
          androidRelay,
        };
      }

      // Default: relay on the current shared Wi-Fi without forcing anyone to switch networks
      await stopAndroidLocalHotspot().catch(() => undefined);
      const serverRes = await startAndroidRelayServer(DEFAULT_ANDROID_RELAY_PORT);

      const androidRelay: ActiveAndroidRelayInfo = {
        mode: 'same_wifi',
        ssid: null,
        password: null,
        wifiQrDataUrl: null,
        relayUrl: serverRes.url,
        urlQrDataUrl: serverRes.urlQrDataUrl,
        filesCount: stagedCount,
        wave: 2,
      };
      setActiveAndroidRelay(androidRelay);

      return {
        status: 'android_relay_active',
        message: `Relais Android actif sur le Wi-Fi actuel (${stagedCount} fichier(s) SHA-256).`,
        androidRelay,
      };
    }

    // Path 2: Desktop / Windows PC -> collect verified blobs and hand off to local ClassMesh Hub (127.0.0.1:3000)
    const engine = engineRef.current;
    const verifiedBlobs: Array<{ meta: SharedFileMeta; blob: Blob }> = [];
    if (engine) {
      for (const file of readyFiles) {
        const blob = await engine.getDownloadedBlob(file);
        if (blob) {
          verifiedBlobs.push({ meta: file, blob });
        }
      }
    }

    if (verifiedBlobs.length === 0) {
      return {
        status: 'needs_local_app',
        message: useEphemeralHotspot
          ? 'Vos fichiers lourds ont été enregistrés directement dans votre dossier Téléchargements. Pour diffuser la Vague 2 sur un Wi-Fi éphémère, ouvrez l’application ClassMesh P2P sur ce PC, lancez le Hub et glissez-déposez les fichiers téléchargés.'
          : 'Vos fichiers lourds ont été enregistrés directement dans votre dossier Téléchargements. Pour relayer sur le même Wi-Fi, ouvrez l’application ClassMesh P2P sur ce PC, lancez le Hub et glissez-déposez les fichiers téléchargés.',
      };
    }

    const localOrigin = 'http://127.0.0.1:3000';
    const isRemoteHost =
      window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1';

    try {
      const statusRes = await fetch(`${localOrigin}/api/hub/status`, {
        signal: AbortSignal.timeout(2500),
      });
      if (!statusRes.ok) throw new Error('local_unreachable');
      const statusData = (await statusRes.json()) as { hubLock?: HubLockStatus };

      if (statusData.hubLock?.hostActive) {
        return {
          status: 'needs_local_app',
          message: isRemoteHost
            ? `Un Hub est déjà actif sur votre PC local (« ${statusData.hubLock.activeHostName || 'Hub'} »). Libérez-le ou ajoutez vos fichiers dans sa fenêtre ClassMesh P2P.`
            : 'Vous êtes sur le même serveur local que l’Hôte principal. Pour tester ou diffuser une Vague 2 sur un 2e appareil, ouvrez l’application Windows ou Android sur l’appareil élève et cliquez sur « Devenir Hub Relais ».',
        };
      }

      const relayName = buildRelayHubName(session.displayName, 2);
      const claimRes = await fetch(`${localOrigin}/api/host/claim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          displayName: relayName,
          os: clientOs,
          openAccess: true,
          isRelay: true,
          skipHotspot: !useEphemeralHotspot,
          relayWave: 2,
          relayOriginHub: hubLock.activeHostName || 'Hub Principal',
          originHint: localOrigin,
        }),
      });
      if (!claimRes.ok) {
        return {
          status: 'needs_local_app',
          message: 'Impossible de réserver votre Hub local pour la Vague 2. Vérifiez que ClassMesh P2P est ouvert sur ce PC.',
        };
      }
      const claimData = await claimRes.json();
      const relayToken = claimData.session?.token as string;

      // Auto-upload verified files straight into the student's new Wave 2 Relay Hub vault
      const uploadedMetas: SharedFileMeta[] = [];
      for (const item of verifiedBlobs) {
        const fd = new FormData();
        fd.append('file', item.blob, item.meta.name);
        fd.append('category', item.meta.category);
        fd.append('targetOs', item.meta.targetOs);
        const upRes = await fetch(`${localOrigin}/api/files`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${relayToken}` },
          body: fd,
        });
        if (upRes.ok) {
          const upJson = await upRes.json();
          if (upJson.file) uploadedMetas.push(upJson.file as SharedFileMeta);
        }
      }

      if (!isRemoteHost) {
        // Same-origin transition directly into HostDashboard (Wave 2 Relay mode)
        engineRef.current?.destroy();
        socketRef.current?.disconnect();
        setSession(claimData.session as SessionInfo);
        setJoinUrl(claimData.joinUrl || '');
        if (claimData.diagnostic) setDiagnostic(claimData.diagnostic);
        if (claimData.hotspot) setHotspot(claimData.hotspot as HotspotShareState);
        setFiles(uploadedMetas);
        setHostTab('overview');
        return {
          status: 'switched_to_relay_host',
          message: `Hub Relais (Vague 2) démarré avec ${uploadedMetas.length} fichier(s) vérifié(s).`,
        };
      }

      return {
        status: 'switched_to_relay_host',
        message: useEphemeralHotspot
          ? `Hub Relais local prêt sur votre PC (${uploadedMetas.length} fichier(s) transféré(s) avec SHA-256 vérifié). Basculez sur votre fenêtre ClassMesh P2P (http://127.0.0.1:3000) pour afficher le QR Code Wi-Fi éphémère à vos camarades de Vague 2.`
          : `Hub Relais actif sur votre Wi-Fi actuel (${uploadedMetas.length} fichier(s) transféré(s) avec SHA-256 vérifié). Basculez sur votre fenêtre ClassMesh P2P (http://127.0.0.1:3000) pour afficher le QR Code de téléchargement sans faire changer de Wi-Fi.`,
      };
    } catch {
      return {
        status: 'needs_local_app',
        message: useEphemeralHotspot
          ? 'Un navigateur web seul ne peut pas créer de point d’accès Wi-Fi éphémère. Lancez l’application Windows « ClassMesh P2P » sur cet ordinateur (ou utilisez l’application Android) puis cliquez à nouveau sur « Réessayer la détection du Hub local ».'
          : 'Un navigateur web seul ne peut pas ouvrir de serveur relais HTTP sur le réseau local. Lancez l’application Windows « ClassMesh P2P » sur cet ordinateur (ou utilisez l’application Android) puis cliquez à nouveau sur « Réessayer la détection du Hub local ».',
      };
    }
  };

  const handleResolvedSmartHub = useCallback(
    async (
      payload: Extract<SmartJoinPayload, { kind: 'hub_url' }>,
      probeResult: Exclude<HubProbeResult, 'unreachable'>
    ) => {
      setScannerOpen(false);
      setAuthError(null);

      // Direct HTTP Relay page (e.g., Android LocalRelayServer on port 33455) or another Hub origin in Web browser
      if (
        probeResult === 'http_relay' ||
        (!isNativeApp && payload.hubOrigin !== window.location.origin)
      ) {
        window.location.href = payload.cleanUrl;
        return;
      }

      if (isNativeApp) {
        const saved = setSavedHubOrigin(payload.hubOrigin);
        setNativeHubOrigin(saved);
      }

      if (payload.joinMode === 'auto') {
        await handleJoinOpen('');
        return;
      }

      if (payload.pin) {
        setScannedPin(payload.pin);
        refreshPublicStatus();
        return;
      }

      // Direct hub origin without ?join=auto: try instant open access first if enabled, otherwise show lobby
      try {
        const statusRes = await fetch(`${payload.hubOrigin}/api/hub/status`, {
          cache: 'no-store',
        });
        if (statusRes.ok) {
          const statusData = await statusRes.json();
          if (statusData?.diagnostic) setDiagnostic(statusData.diagnostic);
          if (statusData?.hubLock) {
            setHubLock(statusData.hubLock as HubLockStatus);
            if (statusData.hubLock.hostActive && statusData.hubLock.openAccess) {
              await handleJoinOpen('');
              return;
            }
          }
        }
      } catch {
        // Fallback to standard landing lobby
      }
      refreshPublicStatus();
    },
    [handleJoinOpen, isNativeApp, refreshPublicStatus]
  );

  return (
    <div className="min-h-screen flex flex-col cm-canvas text-slate-950 dark:text-[#eef3fb]">
      {hasWinOverlay && (
        <div className="sticky top-0 z-40 h-9 electron-drag flex items-center gap-2 px-3 pr-36 border-b border-slate-200 dark:border-[#1e3056]/80 bg-slate-50/95 dark:bg-[#081022]/95 backdrop-blur-sm text-xs font-semibold text-slate-700 dark:text-slate-300 select-none">
          <img
            src="/icon.svg"
            alt=""
            aria-hidden="true"
            className="w-4 h-4 rounded-sm shrink-0"
          />
          <span className="truncate">ClassMesh P2P — Hub Local Hors-Ligne</span>
        </div>
      )}

      <TopBar
        session={session}
        theme={theme}
        onToggleTheme={toggleTheme}
        onLeaveSession={() => void handleLeaveSession()}
        navItems={session?.role === 'host' ? HOST_NAV : []}
        activeNavId={hostTab}
        onSelectNav={(id) => setHostTab(id as HostTabId)}
        socketConnected={socketConnected}
        onOpenDownloads={openDownloadsHandler}
        dynamicDownloadLabel={dynamicDownload.topBarLabel}
        hasWinOverlay={hasWinOverlay}
      />

      {sessionNotice && (
        <div
          role="status"
          className="border-b border-amber-300 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/60 px-4 py-2.5 text-center text-xs font-semibold text-amber-900 dark:text-amber-200"
        >
          {sessionNotice}
        </div>
      )}

      <div className="flex-1 min-w-0">
        {!session && mobileHub && (
          <MobileHubDashboard
            hubState={mobileHub}
            status={mobileHubStatus}
            busy={mobileHubBusy}
            errorMessage={mobileHubError}
            onPickFiles={handleMobileHubPickFiles}
            onRemoveFile={handleMobileHubRemoveFile}
            onClearAllFiles={handleMobileHubClearFiles}
            onRenameHub={handleMobileHubRename}
            onTogglePinProtection={handleMobileHubTogglePin}
            onRegeneratePin={handleMobileHubRegeneratePin}
            onSwitchNetworkMode={handleMobileHubSwitchMode}
            onStopHub={handleStopMobileHub}
          />
        )}

        {!session && !mobileHub && (
          <LandingView
            diagnostic={diagnostic}
            hubLock={hubLock}
            clientOs={clientOs}
            initialPin={initialPin}
            isNativeApp={isNativeApp}
            nativeHubOrigin={nativeHubOrigin}
            onSaveNativeHubOrigin={handleSaveNativeHubOrigin}
            onStartHost={handleStartHost}
            onStartMobileHub={handleStartMobileHub}
            onJoinSession={handleJoinSession}
            onJoinOpen={handleJoinOpen}
            onOpenSmartScanner={() => setScannerOpen(true)}
            onOpenDownloads={openDownloadsHandler}
            dynamicDownload={dynamicDownload}
            isBusy={isBusy}
            errorMessage={authError}
          />
        )}

        {session?.role === 'host' && (
          <HostDashboard
            session={session}
            joinUrl={joinUrl}
            openAccess={hubLock.openAccess}
            diagnostic={diagnostic}
            hotspot={hotspot}
            files={files}
            telemetry={telemetry}
            activeTab={hostTab}
            onChangeTab={setHostTab}
            onRegeneratePins={handleRegeneratePins}
            onToggleOpenAccess={handleToggleOpenAccess}
            onRefreshHotspot={handleRefreshHotspot}
            onRotateHotspot={handleRotateHotspot}
            onRefreshNetwork={handleRefreshNetwork}
            onOpenOsHotspotSettings={handleOpenOsHotspotSettings}
            onConfigureFirewall={handleConfigureWindowsFirewall}
            onRunNetworkSelfTest={handleRunNetworkSelfTest}
            onGenerateWifiQr={handleGenerateWifiQr}
            onPurgeSession={handlePurgeSession}
            onFileUploaded={handleFileUploaded}
            onDeleteFile={handleDeleteFile}
            isDark={theme === 'dark'}
            clientOs={clientOs}
            isNativeApp={isNativeApp}
          />
        )}

        {session?.role === 'teacher' && (
          <TeacherDashboard
            session={session}
            files={files}
            telemetry={telemetry}
            isDark={theme === 'dark'}
            clientOs={clientOs}
            isNativeApp={isNativeApp}
            onFileUploaded={handleFileUploaded}
            onDeleteFile={handleDeleteFile}
          />
        )}

        {session?.role === 'student' && (
          <StudentDashboard
            session={session}
            clientOs={clientOs}
            isNativeApp={isNativeApp}
            isDark={theme === 'dark'}
            files={files}
            telemetry={telemetry}
            transfers={transfers}
            webrtcSupported={webrtcSupported}
            forceHttpFallback={forceHttpFallback}
            activeAndroidRelay={activeAndroidRelay}
            onToggleHttpFallback={setForceHttpFallback}
            onDownloadFile={handleDownloadFile}
            onRefreshFiles={() => refreshFiles({ manual: true })}
            isRefreshingFiles={isRefreshingFiles}
            onActivateRelay={handleActivateRelay}
            onStopAndroidRelay={handleStopAndroidRelay}
            onUpgradeToTeacher={handleUpgradeToTeacher}
            onOpenDownloads={openDownloadsHandler}
            dynamicDownloadLabel={dynamicDownload.primaryLabel}
          />
        )}
      </div>

      <footer className="border-t border-slate-200/80 dark:border-[#1b2b4d]/70 bg-white/80 dark:bg-[#070f1f]/75 backdrop-blur-sm">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
          <span>ClassMesh P2P</span>
          <span>Partage local hors-ligne pour la classe</span>
        </div>
      </footer>

      <SmartQrScannerModal
        open={scannerOpen}
        isNativeApp={isNativeApp}
        onClose={() => setScannerOpen(false)}
        onResolvedHub={handleResolvedSmartHub}
      />

      {!isAppInstalled && (
        <DownloadsModal
          open={downloadsOpen}
          clientOs={clientOs}
          clientArch={clientArch}
          onClose={() => setDownloadsOpen(false)}
        />
      )}
    </div>
  );
}
