import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import type {
  DropboxState,
  HomeworkSubmission,
  NetworkDiagnosticSummary,
  SessionInfo,
  SharedFileMeta,
  SwarmTelemetry,
  TransferProgressState,
} from './types/mesh.ts';
import { useTheme } from './hooks/useTheme.ts';
import { detectClientOS } from './utils/osDetect.ts';
import { HybridTransferEngine } from './utils/hybridTransferEngine.ts';
import { TopBar, type TopBarNavItem } from './components/TopBar.tsx';
import { LandingView } from './components/LandingView.tsx';
import { HostDashboard, type HostTabId } from './components/HostDashboard.tsx';
import { TeacherDashboard } from './components/TeacherDashboard.tsx';
import { StudentDashboard } from './components/StudentDashboard.tsx';

const EMPTY_TELEMETRY: SwarmTelemetry = {
  totalPeers: 0,
  studentCount: 0,
  teacherCount: 0,
  activeP2PLinks: 0,
  bytesServedByHost: 0,
  bytesSharedByPeers: 0,
  bandwidthSavedPercent: 0,
  diskUsedBytes: 0,
  diskLimitBytes: 4 * 1024 * 1024 * 1024,
  peers: [],
  activeLinks: [],
};

const EMPTY_DROPBOX: DropboxState = {
  isOpen: false,
  title: 'TP — Compte-rendu Réseaux Locaux',
  instructions: 'Déposez votre fichier avant la fin de la séance.',
  submissionsCount: 0,
};

const HOST_NAV: TopBarNavItem[] = [
  { id: 'overview', label: 'Tableau de bord' },
  { id: 'swarm', label: 'Essaim P2P' },
  { id: 'hotspot', label: 'Assistant Hotspot' },
];

export default function App() {
  const { theme, toggleTheme } = useTheme();
  const clientOs = useMemo(() => detectClientOS(), []);
  const webrtcSupported =
    typeof window !== 'undefined' && typeof window.RTCPeerConnection !== 'undefined';

  const [session, setSession] = useState<SessionInfo | null>(null);
  const [joinUrl, setJoinUrl] = useState<string>('');
  const [diagnostic, setDiagnostic] = useState<NetworkDiagnosticSummary | null>(null);
  const [files, setFiles] = useState<SharedFileMeta[]>([]);
  const [dropbox, setDropbox] = useState<DropboxState>(EMPTY_DROPBOX);
  const [submissions, setSubmissions] = useState<HomeworkSubmission[]>([]);
  const [telemetry, setTelemetry] = useState<SwarmTelemetry>(EMPTY_TELEMETRY);
  const [transfers, setTransfers] = useState<Record<string, TransferProgressState>>({});

  const [hostTab, setHostTab] = useState<HostTabId>('overview');
  const [isBusy, setIsBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [socketConnected, setSocketConnected] = useState(false);
  const [forceHttpFallback, setForceHttpFallback] = useState(false);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);

  const socketRef = useRef<Socket | null>(null);
  const engineRef = useRef<HybridTransferEngine | null>(null);

  const urlParams = useMemo(() => {
    if (typeof window === 'undefined') return new URLSearchParams();
    return new URLSearchParams(window.location.search);
  }, []);

  const initialPin = urlParams.get('pin') || '';

  // Load initial public Hub diagnostic on landing screen
  useEffect(() => {
    fetch('/api/hub/status')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.diagnostic) {
          setDiagnostic(data.diagnostic as NetworkDiagnosticSummary);
        }
      })
      .catch(() => undefined);
  }, []);

  const handleStartHost = useCallback(
    async (hubName: string) => {
      setIsBusy(true);
      setAuthError(null);
      try {
        const res = await fetch('/api/host/claim', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            displayName: hubName,
            os: clientOs,
            originHint: window.location.origin,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          setAuthError(data.error || 'Impossible de lancer le Hub.');
          return;
        }
        setSession(data.session as SessionInfo);
        setJoinUrl(data.joinUrl || '');
        if (data.diagnostic) setDiagnostic(data.diagnostic);
        if (Array.isArray(data.files)) setFiles(data.files);
        if (data.dropbox) setDropbox(data.dropbox);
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

  // Support Electron auto-launch (?role=host) or ?autostart=1
  const autoStartedRef = useRef(false);
  useEffect(() => {
    if (autoStartedRef.current) return;
    if (urlParams.get('role') === 'host' || urlParams.get('autostart') === '1') {
      autoStartedRef.current = true;
      void handleStartHost('Hub Salle de Classe');
    }
  }, [urlParams, handleStartHost]);

  const handleJoinSession = useCallback(
    async (pin: string, displayName: string) => {
      setIsBusy(true);
      setAuthError(null);
      try {
        const res = await fetch('/api/auth/join', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pin,
            displayName,
            os: clientOs,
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
        if (data.dropbox) setDropbox(data.dropbox);
        if (Array.isArray(data.submissions)) setSubmissions(data.submissions);
        if (data.telemetry) setTelemetry(data.telemetry);
      } catch {
        setAuthError('Connexion au Hub local impossible.');
      } finally {
        setIsBusy(false);
      }
    },
    [clientOs]
  );

  // Establish Socket.io signaling + HybridTransferEngine when authenticated
  useEffect(() => {
    if (!session) {
      engineRef.current?.destroy();
      engineRef.current = null;
      socketRef.current?.disconnect();
      socketRef.current = null;
      setSocketConnected(false);
      return;
    }

    const socket = io(window.location.origin, {
      auth: {
        token: session.token,
        webrtcCapable: webrtcSupported && !forceHttpFallback,
      },
      reconnection: true,
      reconnectionDelay: 1000,
    });
    socketRef.current = socket;

    const engine = new HybridTransferEngine({
      socket,
      token: session.token,
      localPeerId: session.peerId,
      onProgress: (fileId, progressState) => {
        setTransfers((prev) => ({
          ...prev,
          [fileId]: progressState,
        }));
      },
    });
    engine.setForceHttpFallback(forceHttpFallback);
    engineRef.current = engine;

    socket.on('connect', () => setSocketConnected(true));
    socket.on('disconnect', () => setSocketConnected(false));

    socket.on('catalog:updated', (nextFiles: SharedFileMeta[]) => {
      if (Array.isArray(nextFiles)) setFiles(nextFiles);
    });

    socket.on('dropbox:updated', (nextDropbox: DropboxState) => {
      if (nextDropbox) setDropbox(nextDropbox);
    });

    socket.on('submissions:updated', (nextSubs: HomeworkSubmission[]) => {
      if (Array.isArray(nextSubs)) setSubmissions(nextSubs);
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

    return () => {
      engine.destroy();
      socket.disconnect();
      if (engineRef.current === engine) engineRef.current = null;
      if (socketRef.current === socket) socketRef.current = null;
    };
  }, [session, webrtcSupported]);

  useEffect(() => {
    engineRef.current?.setForceHttpFallback(forceHttpFallback);
  }, [forceHttpFallback]);

  const handleLeaveSession = () => {
    engineRef.current?.destroy();
    socketRef.current?.disconnect();
    setSession(null);
    setTransfers({});
    setSubmissions([]);
    setAuthError(null);
    setSessionNotice(null);
  };

  const handleRegeneratePins = async () => {
    if (!session) return;
    const res = await fetch('/api/host/regenerate-pins', {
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
    const res = await fetch('/api/session/purge', {
      method: 'POST',
      headers: { Authorization: `Bearer ${session.token}` },
    });
    if (res.ok) {
      const data = await res.json();
      setFiles(data.files ?? []);
      if (data.dropbox) setDropbox(data.dropbox);
      if (data.telemetry) setTelemetry(data.telemetry);
      setSubmissions([]);
      setTransfers({});
    }
  };

  const handleRestoreDemoPack = async () => {
    if (!session) return;
    const res = await fetch('/api/session/seed-demo', {
      method: 'POST',
      headers: { Authorization: `Bearer ${session.token}` },
    });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.files)) setFiles(data.files);
      if (data.telemetry) setTelemetry(data.telemetry);
    }
  };

  const handleDeleteFile = async (fileId: string) => {
    if (!session) return;
    const res = await fetch(`/api/files/${encodeURIComponent(fileId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${session.token}` },
    });
    if (res.ok) {
      setFiles((prev) => prev.filter((f) => f.id !== fileId));
    }
  };

  const handleUpdateDropbox = async (
    patch: Partial<Pick<DropboxState, 'isOpen' | 'title' | 'instructions'>>
  ) => {
    if (!session) return;
    const res = await fetch('/api/dropbox/config', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.token}`,
      },
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      const data = await res.json();
      if (data.dropbox) setDropbox(data.dropbox);
    }
  };

  const handleDownloadFile = async (file: SharedFileMeta) => {
    const engine = engineRef.current;
    if (!engine) return;
    await engine.downloadFile(file);
  };

  const handleSubmitHomework = async (file: File, note: string) => {
    if (!session) throw new Error('Session expirée');
    const formData = new FormData();
    formData.append('file', file);
    formData.append('note', note);

    const res = await fetch('/api/dropbox/submit', {
      method: 'POST',
      headers: { Authorization: `Bearer ${session.token}` },
      body: formData,
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Échec du dépôt de devoir.');
    }
    if (data.dropbox) setDropbox(data.dropbox);
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-950 dark:text-slate-100">
      <TopBar
        session={session}
        theme={theme}
        onToggleTheme={toggleTheme}
        onLeaveSession={handleLeaveSession}
        navItems={session?.role === 'host' ? HOST_NAV : []}
        activeNavId={hostTab}
        onSelectNav={(id) => setHostTab(id as HostTabId)}
        socketConnected={socketConnected}
      />

      {sessionNotice && (
        <div
          role="status"
          className="border-b border-amber-300 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/60 px-4 py-2.5 text-center text-xs font-semibold text-amber-900 dark:text-amber-200"
        >
          {sessionNotice}
        </div>
      )}

      <div className="flex-1">
        {!session && (
          <LandingView
            diagnostic={diagnostic}
            clientOs={clientOs}
            initialPin={initialPin}
            onStartHost={handleStartHost}
            onJoinSession={handleJoinSession}
            isBusy={isBusy}
            errorMessage={authError}
          />
        )}

        {session?.role === 'host' && (
          <HostDashboard
            session={session}
            joinUrl={joinUrl}
            diagnostic={diagnostic}
            files={files}
            telemetry={telemetry}
            activeTab={hostTab}
            onChangeTab={setHostTab}
            onRegeneratePins={handleRegeneratePins}
            onPurgeSession={handlePurgeSession}
            onRestoreDemoPack={handleRestoreDemoPack}
            isDark={theme === 'dark'}
          />
        )}

        {session?.role === 'teacher' && (
          <TeacherDashboard
            session={session}
            files={files}
            dropbox={dropbox}
            submissions={submissions}
            onFileUploaded={(uploadedFile) => {
              setFiles((prev) =>
                prev.some((f) => f.id === uploadedFile.id) ? prev : [uploadedFile, ...prev]
              );
            }}
            onDeleteFile={handleDeleteFile}
            onUpdateDropbox={handleUpdateDropbox}
          />
        )}

        {session?.role === 'student' && (
          <StudentDashboard
            session={session}
            clientOs={clientOs}
            files={files}
            dropbox={dropbox}
            telemetry={telemetry}
            transfers={transfers}
            webrtcSupported={webrtcSupported}
            forceHttpFallback={forceHttpFallback}
            onToggleHttpFallback={setForceHttpFallback}
            onDownloadFile={handleDownloadFile}
            onSubmitHomework={handleSubmitHomework}
          />
        )}
      </div>

      <footer className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
          <span>ClassMesh P2P · Partage local hors-ligne pour salles de classe</span>
          <span>WebRTC LAN (iceServers: []) · Repli HTTP Range intégré</span>
        </div>
      </footer>
    </div>
  );
}
