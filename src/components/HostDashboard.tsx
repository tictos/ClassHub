import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  FileArchive,
  FileText,
  FolderOpen,
  HardDriveDownload,
  Lock,
  Maximize2,
  QrCode,
  Radio,
  RefreshCw,
  Shield,
  ShieldCheck,
  Trash2,
  Users,
  Wifi,
  X,
} from 'lucide-react';
import type {
  HotspotShareState,
  NetworkDiagnosticSummary,
  SessionInfo,
  SharedFileMeta,
  SwarmTelemetry,
  TargetOS,
} from '../types/mesh.ts';
import { formatBytes, formatPinDisplay } from '../utils/formatters.ts';
import { getCategoryLabel, getOSLabel } from '../utils/osDetect.ts';
import { shouldShowTopologyView } from '../utils/swarmTopologyLayout.ts';
import { CascadeRelayPanel } from './CascadeRelayPanel.tsx';
import { HotspotAssistant } from './HotspotAssistant.tsx';
import { ResourceUploader } from './ResourceUploader.tsx';
import { SwarmVisualizer } from './SwarmVisualizer.tsx';

export type HostTabId = 'overview' | 'files' | 'swarm' | 'hotspot';

export interface HostNetworkSelfTest {
  port: number;
  primaryIp: string;
  apIsolationRisk: boolean;
  firewall: {
    ready: boolean;
    hasBlockRule: boolean;
    publicProfile: boolean;
    detail: string | null;
  };
  probes: Array<{
    ip: string;
    url: string;
    reachable: boolean;
  }>;
}

interface HostDashboardProps {
  session: SessionInfo;
  joinUrl: string;
  openAccess: boolean;
  diagnostic: NetworkDiagnosticSummary | null;
  hotspot: HotspotShareState | null;
  files: SharedFileMeta[];
  telemetry: SwarmTelemetry;
  activeTab: HostTabId;
  onChangeTab: (tab: HostTabId) => void;
  onRegeneratePins: () => Promise<void>;
  onToggleOpenAccess: (enabled: boolean) => Promise<void>;
  onRefreshHotspot: () => Promise<void>;
  onRotateHotspot: () => Promise<void>;
  onRefreshNetwork: (preferredIp?: string) => Promise<void>;
  onOpenOsHotspotSettings: () => Promise<string | null>;
  onConfigureFirewall?: () => Promise<string | null>;
  onRunNetworkSelfTest?: () => Promise<HostNetworkSelfTest | null>;
  onGenerateWifiQr: (ssid: string, password: string) => Promise<void>;
  onPurgeSession: () => Promise<void>;
  onFileUploaded: (file: SharedFileMeta) => void;
  onDeleteFile: (fileId: string) => Promise<void>;
  isDark: boolean;
  clientOs: TargetOS;
  isNativeApp?: boolean;
}

export const HostDashboard: React.FC<HostDashboardProps> = ({
  session,
  joinUrl,
  openAccess,
  diagnostic,
  hotspot,
  files,
  telemetry,
  activeTab,
  onChangeTab,
  onRegeneratePins,
  onToggleOpenAccess,
  onRefreshHotspot,
  onRotateHotspot,
  onRefreshNetwork,
  onOpenOsHotspotSettings,
  onConfigureFirewall,
  onRunNetworkSelfTest,
  onGenerateWifiQr,
  onPurgeSession,
  onFileUploaded,
  onDeleteFile,
  isDark,
  clientOs,
  isNativeApp = false,
}) => {
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [projectorModal, setProjectorModal] = useState(false);
  const [projectorQrFocus, setProjectorQrFocus] = useState<'both' | 'wifi' | 'hub'>('both');
  const [confirmPurge, setConfirmPurge] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [showWifiQrForm, setShowWifiQrForm] = useState(false);
  const [wifiSsid, setWifiSsid] = useState(hotspot?.ssid || '');
  const [wifiPassword, setWifiPassword] = useState(hotspot?.password || '');
  const [wifiQrError, setWifiQrError] = useState<string | null>(null);
  const [osSettingsNotice, setOsSettingsNotice] = useState<string | null>(null);
  const [allowExistingWifi, setAllowExistingWifi] = useState(false);
  const [selfTestResult, setSelfTestResult] = useState<HostNetworkSelfTest | null>(null);
  const isMacPlatform = hotspot?.platform === 'darwin' || clientOs === 'macos';
  const wifiSsidInputRef = React.useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (showWifiQrForm) {
      requestAnimationFrame(() => wifiSsidInputRef.current?.focus());
    }
  }, [showWifiQrForm]);

  const isHostWifiActive = hotspot?.status === 'hotspot_active';
  const isStep2Unlocked =
    isHostWifiActive ||
    allowExistingWifi ||
    Boolean(session.isRelay && hotspot?.mode === 'lan_existing');
  const hasEmbeddedWifiInQr = Boolean(hotspot?.ssid);
  const canShowTopology = shouldShowTopologyView({ isNativeApp, clientOs });

  useEffect(() => {
    if (!projectorModal) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setProjectorQrFocus('both');
        setProjectorModal(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [projectorModal]);

  const copyValue = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(key);
      setTimeout(() => setCopiedField(null), 1800);
    } catch {
      // Clipboard blocked in non-HTTPS iframe; ignore gracefully
    }
  };

  const handleRegenerate = async () => {
    setBusyAction('pins');
    try {
      await onRegeneratePins();
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirmPurge = async () => {
    setBusyAction('purge');
    try {
      await onPurgeSession();
      setConfirmPurge(false);
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleAccessMode = async () => {
    setBusyAction('access');
    try {
      await onToggleOpenAccess(!openAccess);
    } finally {
      setBusyAction(null);
    }
  };

  const handleHotspotRetry = async () => {
    setBusyAction('hotspot');
    try {
      await onRefreshHotspot();
    } finally {
      setBusyAction(null);
    }
  };

  const handleHotspotRotate = async () => {
    setBusyAction('hotspot-rotate');
    try {
      await onRotateHotspot();
    } finally {
      setBusyAction(null);
    }
  };

  const handleNetworkRefresh = async (preferredIp?: string) => {
    setBusyAction('network');
    try {
      await onRefreshNetwork(preferredIp);
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenOsSettings = async () => {
    setBusyAction('ossettings');
    try {
      const msg = await onOpenOsHotspotSettings();
      if (msg) {
        setOsSettingsNotice(msg);
        setTimeout(() => setOsSettingsNotice(null), 9000);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfigureFirewallClick = async () => {
    if (!onConfigureFirewall) return;
    setBusyAction('firewall');
    try {
      const msg = await onConfigureFirewall();
      if (msg) {
        setOsSettingsNotice(msg);
        setTimeout(() => setOsSettingsNotice(null), 9000);
      }
      if (onRunNetworkSelfTest) {
        const res = await onRunNetworkSelfTest();
        if (res) setSelfTestResult(res);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunSelfTestClick = async () => {
    if (!onRunNetworkSelfTest) return;
    setBusyAction('selftest');
    try {
      const res = await onRunNetworkSelfTest();
      if (res) setSelfTestResult(res);
    } finally {
      setBusyAction(null);
    }
  };

  const handleWifiQrSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!wifiSsid.trim()) {
      setWifiQrError('Veuillez saisir le nom du réseau Wi-Fi (SSID).');
      return;
    }
    setWifiQrError(null);
    setBusyAction('wifiqr');
    try {
      await onGenerateWifiQr(wifiSsid.trim(), wifiPassword);
      setShowWifiQrForm(false);
      setAllowExistingWifi(true);
    } catch (err) {
      setWifiQrError(
        err instanceof Error ? err.message : 'Impossible de générer le QR Code Wi-Fi.'
      );
    } finally {
      setBusyAction(null);
    }
  };

  const renderWifiQrForm = () => (
    <form
      onSubmit={handleWifiQrSubmit}
      data-testid="wifi-qr-form"
      className="mt-4 pt-4 border-t border-slate-200 dark:border-[#24417f]/70 space-y-3"
    >
      <p className="text-xs leading-relaxed text-slate-600 dark:text-[#b6c6e3]">
        <strong className="text-slate-900 dark:text-white">À quoi ça sert :</strong>{' '}
        ce formulaire ne crée pas de réseau Wi-Fi. Il ajoute simplement le nom et le mot de passe de votre routeur ou partage téléphone existant dans le QR Code pour que les élèves rejoignent le Wi-Fi et le Hub en un scan.
      </p>
      {wifiQrError && (
        <div
          role="alert"
          className="rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-xs font-medium text-red-800 dark:text-red-200"
        >
          {wifiQrError}
        </div>
      )}
      <div className="flex flex-col sm:flex-row sm:items-end gap-3">
        <div className="flex-1">
          <label
            htmlFor="wifi-ssid-input"
            className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
          >
            Nom du Wi-Fi existant (SSID)
          </label>
          <input
            ref={wifiSsidInputRef}
            id="wifi-ssid-input"
            type="text"
            value={wifiSsid}
            onChange={(e) => setWifiSsid(e.target.value)}
            maxLength={32}
            placeholder="Ex. Box-Maison ou iPhone-Prof"
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-950 dark:text-white focus:border-blue-600 focus:outline-none"
          />
        </div>
        <div className="flex-1">
          <label
            htmlFor="wifi-pass-input"
            className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
          >
            Mot de passe Wi-Fi (facultatif si ouvert)
          </label>
          <input
            id="wifi-pass-input"
            type="text"
            value={wifiPassword}
            onChange={(e) => setWifiPassword(e.target.value)}
            maxLength={63}
            placeholder="Mot de passe du routeur / partage"
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-950 dark:text-white focus:border-blue-600 focus:outline-none"
          />
        </div>
        <div className="flex items-center gap-2">
          <button
            type="submit"
            disabled={busyAction === 'wifiqr' || !wifiSsid.trim()}
            className="inline-flex items-center justify-center rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-60 px-4 py-2 text-xs font-bold text-white whitespace-nowrap cursor-pointer min-h-[38px]"
          >
            {busyAction === 'wifiqr' ? 'Génération…' : 'Générer le QR Wi-Fi'}
          </button>
          <button
            type="button"
            onClick={() => {
              setWifiQrError(null);
              setShowWifiQrForm(false);
            }}
            className="inline-flex items-center justify-center rounded-lg border cm-inset px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 whitespace-nowrap cursor-pointer min-h-[38px]"
          >
            Annuler
          </button>
        </div>
      </div>
    </form>
  );

  const diskPercent = Math.min(
    100,
    Math.round((telemetry.diskUsedBytes / Math.max(1, telemetry.diskLimitBytes)) * 100)
  );

  const totalSharedBytes = files.reduce((sum, f) => sum + f.size, 0);
  const connectedOsSummary = Array.from(
    new Set(telemetry.peers.map((p) => getOSLabel(p.os)))
  )
    .slice(0, 3)
    .join(', ');
  const hubBaseUrl = joinUrl ? joinUrl.replace(/\/\?join=.*$/, '') : diagnostic?.hubUrl || '';

  const renderPublishedFilesTable = () => (
    <section
      aria-labelledby="host-shared-files-heading"
      className="rounded-2xl border cm-card-blue p-4 sm:p-6 space-y-4 h-full flex flex-col"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <FolderOpen className="w-5 h-5 text-blue-600 dark:text-[#6ea8ff] shrink-0" aria-hidden="true" />
          <h2
            id="host-shared-files-heading"
            className="text-base sm:text-lg font-bold text-slate-950 dark:text-white truncate"
          >
            Ressources partagées avec la classe
          </h2>
        </div>
        <span className="text-xs font-medium text-slate-500 dark:text-[#9cb0d4] tabular-nums shrink-0">
          {files.length} fichier{files.length > 1 ? 's' : ''} actif{files.length > 1 ? 's' : ''}
        </span>
      </div>

      {files.length === 0 ? (
        <div className="rounded-xl border cm-inset p-6 text-center text-sm text-slate-500 dark:text-[#9cb0d4] flex-1 flex items-center justify-center">
          Aucun fichier partagé pour l’instant. Seuls les éléments déposés ci-dessus sont visibles par la classe.
        </div>
      ) : (
        <ul className="space-y-2.5">
          {files.map((file) => {
            const Icon =
              file.category === 'software'
                ? HardDriveDownload
                : file.category === 'archive'
                  ? FileArchive
                  : FileText;
            const iconTint =
              file.category === 'software'
                ? 'bg-amber-100/80 dark:bg-[#3a2508] text-amber-700 dark:text-[#fbbf24]'
                : file.category === 'archive'
                  ? 'bg-emerald-100/80 dark:bg-[#0b3b2c] text-emerald-700 dark:text-[#34d399]'
                  : 'bg-blue-100/80 dark:bg-[#173268] text-blue-700 dark:text-[#86b6ff]';

            return (
              <li
                key={file.id}
                className="rounded-xl border cm-inset px-4 py-3 flex items-center justify-between gap-3"
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <div className={`rounded-lg p-2 shrink-0 ${iconTint}`}>
                    <Icon className="w-4 h-4" aria-hidden="true" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="font-bold text-sm text-slate-950 dark:text-white truncate">
                      {file.name}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-[#9cb0d4]">
                      <span>{getCategoryLabel(file.category)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{getOSLabel(file.targetOs)}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{formatBytes(file.size)}</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        {file.downloadsCount} téléch.
                      </span>
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void onDeleteFile(file.id)}
                  aria-label={`Retirer '${file.name}' du réseau`}
                  className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-slate-300/80 dark:border-[#344b74] bg-white dark:bg-[#0f1d38] text-slate-600 dark:text-slate-300 hover:text-red-600 dark:hover:text-red-400 hover:border-red-400/60 dark:hover:border-red-500/60 transition-colors shrink-0 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );

  const renderConnectedDevicesCard = () => (
    <section
      aria-labelledby="host-devices-heading"
      className="rounded-2xl border cm-card-emerald p-4 sm:p-6 space-y-4 h-full flex flex-col"
    >
      <div className="flex items-center justify-between gap-2">
        <h2
          id="host-devices-heading"
          className="text-base sm:text-lg font-bold text-slate-950 dark:text-white"
        >
          Appareils connectés
        </h2>
        <span className="inline-flex items-center justify-center min-w-[28px] h-6 px-2 rounded-full bg-emerald-100/90 dark:bg-[#0f3d2f] border border-emerald-300/70 dark:border-[#1f8a66] text-xs font-bold text-emerald-800 dark:text-[#6ee7b7] tabular-nums">
          {telemetry.totalPeers}
        </span>
      </div>

      {telemetry.peers.length === 0 ? (
        <div className="text-xs text-slate-600 dark:text-[#96b8ab] flex-1 flex items-center">
          En attente des connexions de la classe.
        </div>
      ) : (
        <ul className="divide-y divide-emerald-200/70 dark:divide-[#154536] flex-1">
          {telemetry.peers.slice(0, 6).map((peer) => (
            <li
              key={peer.peerId}
              className="py-2.5 flex items-center justify-between gap-3 text-sm"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span
                  className={`h-2.5 w-2.5 rounded-full shrink-0 ${
                    peer.connectionState === 'sleeping'
                      ? 'bg-amber-400'
                      : peer.role === 'teacher'
                        ? 'bg-amber-500'
                        : 'bg-[#34d399]'
                  }`}
                  aria-hidden="true"
                />
                <span className="font-semibold text-slate-950 dark:text-white truncate">
                  {peer.displayName}
                </span>
              </div>
              <span className="text-xs text-slate-600 dark:text-[#96b8ab] shrink-0">
                {getOSLabel(peer.os)}
              </span>
            </li>
          ))}
        </ul>
      )}

      <div className="pt-2 border-t border-emerald-200/70 dark:border-[#154536] flex items-center justify-between">
        <span className="text-xs text-slate-600 dark:text-[#96b8ab]">
          {telemetry.peers.length > 6 ? `+${telemetry.peers.length - 6} autre(s)` : 'Temps réel'}
        </span>
        <button
          type="button"
          onClick={() => onChangeTab('swarm')}
          className="text-xs font-bold text-emerald-700 dark:text-[#34d399] hover:underline cursor-pointer"
        >
          Voir l’essaim →
        </button>
      </div>
    </section>
  );

  return (
    <main className="mx-auto max-w-7xl px-4 sm:px-6 py-6 sm:py-8 space-y-6 sm:space-y-8">
      {activeTab === 'overview' && (
        <>
          {/* 3-Card Color-Coded KPI Strip (matching Host reference screenshot) */}
          <section
            aria-label="Indicateurs de session"
            className="grid grid-cols-1 sm:grid-cols-3 gap-4"
          >
            <div className="rounded-2xl border cm-card-emerald p-4 sm:p-5">
              <div className="text-xs font-bold text-emerald-700 dark:text-[#34d399]">
                Appareils connectés
              </div>
              <div className="mt-2 text-3xl sm:text-4xl font-extrabold font-mono text-slate-950 dark:text-white tabular-nums">
                {telemetry.totalPeers}
              </div>
              <div className="mt-1.5 text-xs text-slate-600 dark:text-[#96b8ab] truncate">
                {connectedOsSummary || 'En attente de connexion'}
              </div>
            </div>

            <div className="rounded-2xl border cm-card-blue p-4 sm:p-5">
              <div className="text-xs font-bold text-blue-700 dark:text-[#6ea8ff]">
                Ressources diffusées
              </div>
              <div className="mt-2 text-3xl sm:text-4xl font-extrabold font-mono text-slate-950 dark:text-white tabular-nums">
                {files.length}
              </div>
              <div className="mt-1.5 text-xs text-slate-600 dark:text-[#9cb0d4] tabular-nums">
                {formatBytes(totalSharedBytes)} au total
              </div>
            </div>

            <div className="rounded-2xl border cm-card-amber p-4 sm:p-5">
              <div className="text-xs font-bold text-amber-700 dark:text-[#fbbf24]">
                Économie P2P
              </div>
              <div className="mt-2 text-3xl sm:text-4xl font-extrabold font-mono text-slate-950 dark:text-white tabular-nums">
                {telemetry.bandwidthSavedPercent} %
              </div>
              <div className="mt-1.5 text-xs text-slate-600 dark:text-[#d9be93] tabular-nums">
                {formatBytes(telemetry.bytesSharedByPeers)} partagés entre pairs
              </div>
            </div>
          </section>

          {/* Automatic Network Sharing & Access Control Banner */}
          <section
            aria-labelledby="auto-share-heading"
            data-testid="host-auto-share-banner"
            className="rounded-2xl border cm-card-slate p-4 sm:p-5"
          >
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex items-start gap-3 sm:gap-3.5 min-w-0">
                <div
                  className={`mt-0.5 rounded-xl p-2.5 shrink-0 ${
                    openAccess
                      ? 'bg-emerald-50 dark:bg-[#0b3b2c] text-emerald-700 dark:text-[#34d399]'
                      : 'bg-amber-50 dark:bg-[#3a2508] text-amber-700 dark:text-[#fbbf24]'
                  }`}
                >
                  {openAccess ? (
                    <Radio className="w-5 h-5" aria-hidden="true" />
                  ) : (
                    <Lock className="w-5 h-5" aria-hidden="true" />
                  )}
                </div>

                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <h2
                      id="auto-share-heading"
                      className="text-base font-bold text-slate-950 dark:text-white"
                    >
                      {openAccess ? 'Accès libre sans PIN' : 'Accès protégé par PIN Classe'}
                    </h2>
                    <span
                      className={`text-xs font-semibold ${
                        hotspot?.status === 'hotspot_active'
                          ? 'text-emerald-700 dark:text-[#34d399]'
                          : 'text-blue-700 dark:text-[#6ea8ff]'
                      }`}
                    >
                      {hotspot?.status === 'hotspot_active'
                        ? hotspot.ephemeral
                          ? `Wi-Fi éphémère : ${hotspot.ssid}`
                          : `QR Wi-Fi : ${hotspot.ssid}`
                        : hotspot?.status === 'manual_os_required'
                          ? 'Réseau local · Hotspot manuel'
                          : 'Réseau local prêt'}
                    </span>
                    {hotspot?.ephemeral && (
                      <span
                        data-testid="ephemeral-wifi-badge"
                        className="text-xs font-medium text-emerald-700 dark:text-[#34d399]"
                      >
                        · Wi-Fi jetable actif
                      </span>
                    )}
                  </div>

                  {!(diagnostic && !diagnostic.hasReachableLan) && (
                    <p className="mt-1 text-xs text-slate-500 dark:text-[#9cb0d4] max-w-2xl break-words">
                      {hotspot?.message ||
                        'Hub actif sur le réseau local. Seuls les fichiers publiés ci-dessous sont accessibles.'}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleToggleAccessMode()}
                  disabled={busyAction === 'access'}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60 ${
                    openAccess
                      ? 'border border-amber-300 dark:border-[#c27803]/80 bg-amber-50 dark:bg-[#2c1b06] hover:bg-amber-100 dark:hover:bg-[#3a2508] text-amber-900 dark:text-[#fbbf24]'
                      : 'bg-[#2fb37c] hover:bg-[#3cc98f] text-[#031812]'
                  }`}
                >
                  {openAccess ? (
                    <>
                      <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      Exiger PIN
                    </>
                  ) : (
                    <>
                      <Radio className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      Accès libre
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => void handleNetworkRefresh()}
                  disabled={busyAction === 'network'}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border cm-inset hover:border-slate-400 dark:hover:border-[#3c598c] px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 shrink-0 ${busyAction === 'network' ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  Actualiser IP
                </button>

                {hotspot?.canAutoToggle ? (
                  <button
                    type="button"
                    onClick={() =>
                      void (hotspot.status === 'hotspot_active'
                        ? handleHotspotRotate()
                        : handleHotspotRetry())
                    }
                    disabled={busyAction === 'hotspot' || busyAction === 'hotspot-rotate'}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 px-3.5 py-2 text-xs font-bold text-white transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60"
                  >
                    <Wifi className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    {hotspot.status === 'hotspot_active'
                      ? 'Nouveau Wi-Fi'
                      : 'Créer Wi-Fi éphémère'}
                  </button>
                ) : hotspot?.canOpenOsSettings ? (
                  <button
                    type="button"
                    onClick={() => void handleOpenOsSettings()}
                    disabled={busyAction === 'ossettings'}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 px-3.5 py-2 text-xs font-bold text-white transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60"
                  >
                    <Wifi className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    {hotspot.platform === 'darwin' ? 'Partage macOS (câble)' : 'Hotspot Windows'}
                  </button>
                ) : null}
              </div>
            </div>

            {osSettingsNotice && (
              <div
                role="status"
                className="mt-3 rounded-lg border border-blue-200 dark:border-blue-900 bg-blue-50 dark:bg-blue-950/40 px-3.5 py-2.5 text-xs font-medium text-blue-900 dark:text-blue-200"
              >
                {osSettingsNotice}
              </div>
            )}

            {hotspot?.firewallReady === false && (hotspot.platform === 'win32' || hotspot.platform === 'darwin') && (
              <div
                data-testid="windows-firewall-warning"
                role="alert"
                className="mt-4 rounded-xl border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/40 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-red-950 dark:text-red-200"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2 font-bold text-sm">
                    <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>
                      {hotspot.platform === 'win32'
                        ? `Pare-feu Windows : port ${diagnostic?.port ?? 3000} bloqué`
                        : `Coupe-feu macOS : port ${diagnostic?.port ?? 3000} peut être bloqué`}
                    </span>
                  </div>
                  <p className="leading-relaxed">
                    {hotspot.firewallIssueDetail ||
                      `Débloquez le port ${diagnostic?.port ?? 3000} pour que les autres appareils accèdent au lien du Hub.`}
                  </p>
                </div>
                {hotspot.platform === 'win32' && onConfigureFirewall && (
                  <button
                    type="button"
                    onClick={() => void handleConfigureFirewallClick()}
                    disabled={busyAction === 'firewall'}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-60 px-4 py-2.5 text-xs font-bold text-white transition-colors whitespace-normal sm:whitespace-nowrap text-center shrink-0 cursor-pointer w-full sm:w-auto"
                  >
                    <ShieldCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
                    {busyAction === 'firewall'
                      ? 'Déblocage…'
                      : `Débloquer (port ${diagnostic?.port ?? 3000})`}
                  </button>
                )}
              </div>
            )}

            {diagnostic?.apIsolationRisk && (
              <div
                data-testid="ap-isolation-warning"
                role="alert"
                className="mt-4 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-3.5 text-xs text-amber-950 dark:text-amber-200 space-y-1"
              >
                <div className="flex items-center gap-2 font-bold">
                  <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Réseau {diagnostic.primaryIp} : isolation client possible</span>
                </div>
                <p className="leading-relaxed break-words">
                  Si les téléphones ne joignent pas <span className="font-mono font-semibold break-all">{diagnostic.hubUrl}</span>, utilisez le Wi-Fi éphémère de ce PC ou le point d’accès d’un smartphone.
                </p>
              </div>
            )}

            {diagnostic?.hotspotIpPending && (
              <div
                role="status"
                className="mt-3 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/35 px-3.5 py-2.5 text-xs text-emerald-900 dark:text-emerald-200"
              >
                Wi-Fi éphémère prêt sur{' '}
                <span className="font-mono font-semibold">{diagnostic.hubUrl}</span> dès qu’un premier élève s’y connecte.
              </div>
            )}

            {diagnostic && !diagnostic.hasReachableLan && (
              <div
                data-testid="no-lan-warning"
                role="alert"
                className="mt-4 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-amber-950 dark:text-amber-200"
              >
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2 font-bold">
                    <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>Aucun réseau Wi-Fi local détecté pour les élèves</span>
                  </div>
                  <p className="text-amber-900/90 dark:text-amber-200/90">
                    Activez le Wi-Fi éphémère ou connectez ce poste et les élèves au même point d’accès.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onChangeTab('hotspot')}
                  className="rounded-lg border border-amber-400 dark:border-amber-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-amber-900 dark:text-amber-200 whitespace-nowrap shrink-0 cursor-pointer self-start sm:self-auto"
                >
                  Guide Hotspot →
                </button>
              </div>
            )}

            {showWifiQrForm && isStep2Unlocked && renderWifiQrForm()}
          </section>

          {/* Mandatory Step 1 Gate: Host Shares Ephemeral Wi-Fi First (or Explicitly Confirms Shared LAN) */}
          {!isStep2Unlocked ? (
            <section
              aria-labelledby="host-step1-wifi-heading"
              data-testid="host-step1-wifi-gate"
              className="rounded-2xl border cm-card-blue p-5 sm:p-7 space-y-5"
            >
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="flex items-start gap-3 sm:gap-3.5 min-w-0">
                  <div className="mt-0.5 rounded-xl bg-blue-600 text-white p-2.5 sm:p-3 shrink-0">
                    <Wifi className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div className="space-y-1 min-w-0">
                    <div className="text-xs font-bold text-blue-700 dark:text-[#6ea8ff]">
                      Étape 1 · Réseau Wi-Fi de la salle
                    </div>
                    <h1
                      id="host-step1-wifi-heading"
                      className="text-lg sm:text-xl font-extrabold text-slate-950 dark:text-white"
                    >
                      Activez d’abord le Wi-Fi pour afficher le QR Code
                    </h1>
                    <p className="text-xs sm:text-sm text-slate-600 dark:text-[#b6c6e3] max-w-2xl leading-relaxed">
                      {isMacPlatform && !hotspot?.canAutoToggle
                        ? 'Sur macOS (M1–M5), Apple interdit aux applications de créer un Wi-Fi éphémère autonome sans câble Ethernet ou partage USB actif. Si ce Mac et vos appareils sont déjà sur le même routeur ou partage téléphone, affichez directement le QR Code.'
                        : 'Les élèves scannent un seul QR Code pour rejoindre le réseau et ouvrir vos fichiers.'}
                    </p>
                  </div>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2.5 sm:gap-3 pt-1">
                {hotspot?.canAutoToggle && (
                  <button
                    type="button"
                    onClick={() => void handleHotspotRetry()}
                    disabled={busyAction === 'hotspot'}
                    className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-60 px-4 sm:px-5 py-3 text-xs sm:text-sm font-bold text-white transition-colors cursor-pointer min-h-[44px] w-full sm:w-auto text-center whitespace-normal sm:whitespace-nowrap"
                  >
                    <Wifi className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>
                      {busyAction === 'hotspot'
                        ? 'Démarrage du Wi-Fi éphémère…'
                        : 'Activer le Wi-Fi éphémère de cet appareil'}
                    </span>
                  </button>
                )}

                {diagnostic?.hasReachableLan && !hotspot?.canAutoToggle && (
                  <button
                    type="button"
                    data-testid="host-use-existing-wifi-btn"
                    onClick={() => setAllowExistingWifi(true)}
                    className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#2fb37c] hover:bg-[#3cc98f] px-4 sm:px-5 py-3 text-xs sm:text-sm font-bold text-[#031812] transition-colors cursor-pointer min-h-[44px] w-full sm:w-auto text-center whitespace-normal sm:whitespace-nowrap"
                  >
                    Déjà sur un Wi-Fi / Routeur commun → Afficher le QR Code
                  </button>
                )}

                {hotspot?.canOpenOsSettings && (
                  <button
                    type="button"
                    onClick={() => void handleOpenOsSettings()}
                    disabled={busyAction === 'ossettings'}
                    className={`inline-flex items-center justify-center gap-2 rounded-xl px-4 sm:px-5 py-3 text-xs sm:text-sm font-bold transition-colors cursor-pointer min-h-[44px] w-full sm:w-auto text-center whitespace-normal sm:whitespace-nowrap disabled:opacity-60 ${
                      diagnostic?.hasReachableLan && !hotspot?.canAutoToggle
                        ? 'border cm-inset text-slate-800 dark:text-slate-100 hover:border-slate-400 dark:hover:border-[#3c598c]'
                        : 'bg-blue-600 hover:bg-blue-500 text-white'
                    }`}
                  >
                    <Wifi className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>
                      {hotspot.platform === 'darwin'
                        ? 'Partage Internet macOS (câble requis)'
                        : 'Activer le Point d’accès sans fil'}
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  data-testid="toggle-wifi-qr-form-btn"
                  onClick={() => {
                    setWifiQrError(null);
                    setShowWifiQrForm((prev) => !prev);
                  }}
                  className="inline-flex items-center justify-center gap-2 rounded-xl border border-blue-300 dark:border-[#3465c8] bg-blue-50 dark:bg-[#0d2250] hover:bg-blue-100 dark:hover:bg-[#13306d] px-4 py-3 text-xs sm:text-sm font-semibold text-blue-800 dark:text-[#cfe1ff] transition-colors cursor-pointer min-h-[44px] w-full sm:w-auto text-center whitespace-normal sm:whitespace-nowrap"
                >
                  <QrCode className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Intégrer le Wi-Fi au QR (optionnel)</span>
                </button>

                {!(diagnostic?.hasReachableLan && !hotspot?.canAutoToggle) && (
                  <button
                    type="button"
                    data-testid="host-use-existing-wifi-btn"
                    onClick={() => setAllowExistingWifi(true)}
                    className="inline-flex items-center justify-center gap-2 rounded-xl border cm-inset hover:border-slate-400 dark:hover:border-[#3c598c] px-4 py-3 text-xs sm:text-sm font-semibold text-slate-800 dark:text-white transition-colors cursor-pointer min-h-[44px] w-full sm:w-auto text-center whitespace-normal sm:whitespace-nowrap"
                  >
                    Déjà sur un Wi-Fi commun → Afficher le QR Code
                  </button>
                )}

                {isMacPlatform && !hotspot?.canAutoToggle && (
                  <button
                    type="button"
                    onClick={() => onChangeTab('hotspot')}
                    className="inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-blue-700 dark:text-[#6ea8ff] hover:underline cursor-pointer px-2 py-2"
                  >
                    Guide macOS (M1–M5) →
                  </button>
                )}
              </div>

              {showWifiQrForm && renderWifiQrForm()}
            </section>
          ) : (
            /* Primary Host Connection & Smart Hybrid QR Block (Step 2 — Projector-Ready) */
            <section
              aria-labelledby="host-hub-heading"
              data-testid="host-step2-share-panel"
              className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch"
            >
            {/* Left: PINs + LAN URL */}
            <div className="lg:col-span-8 min-w-0 rounded-2xl border cm-card-blue p-5 sm:p-6 flex flex-col justify-between">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h1
                      id="host-hub-heading"
                      className="text-xl sm:text-2xl font-extrabold tracking-tight text-slate-950 dark:text-white [overflow-wrap:anywhere]"
                    >
                      {session.displayName}
                    </h1>
                    {session.isRelay && (
                      <span
                        data-testid="host-relay-badge"
                        className="inline-flex items-center gap-1 rounded-full bg-emerald-100 dark:bg-[#0e4a38] border border-emerald-300/70 dark:border-[#1f8a66] px-2.5 py-0.5 text-xs font-bold text-emerald-800 dark:text-[#5eead4]"
                      >
                        Hub Relais · Vague {session.relayWave || 2}
                      </span>
                    )}
                  </div>
                  <p className="mt-1.5 text-xs sm:text-sm text-slate-600 dark:text-[#9cb0d4]">
                    Lien du Hub :{' '}
                    <span className="font-mono font-semibold text-emerald-700 dark:text-[#34d399] tabular-nums break-all">
                      {hubBaseUrl}
                    </span>
                  </p>
                  <details className="mt-2.5 text-xs text-slate-500 dark:text-[#8fa3c7]">
                    <summary className="cursor-pointer font-medium hover:text-slate-800 dark:hover:text-white select-none">
                      Options réseau avancées
                    </summary>
                    <div className="mt-2.5 flex flex-wrap items-center gap-2.5">
                      {diagnostic && diagnostic.interfaces.length > 1 && (
                        <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-2">
                          <label
                            htmlFor="host-interface-select"
                            className="text-xs font-medium text-slate-500 dark:text-[#9cb0d4] shrink-0"
                          >
                            Interface :
                          </label>
                          <select
                            id="host-interface-select"
                            onChange={(e) => void handleNetworkRefresh(e.target.value)}
                            value={diagnostic.primaryIp}
                            className="w-full sm:w-auto max-w-full rounded-lg border cm-inset px-2 py-1.5 text-xs font-mono text-slate-800 dark:text-slate-100"
                          >
                            {diagnostic.interfaces.map((iface) => (
                              <option key={`${iface.name}-${iface.address}`} value={iface.address}>
                                {iface.name} — {iface.address}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={() => setShowWifiQrForm((prev) => !prev)}
                        className="inline-flex items-center gap-1.5 rounded-lg border cm-inset hover:border-slate-400 dark:hover:border-[#3c598c] px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
                      >
                        <QrCode className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        {hotspot?.wifiQrDataUrl ? 'Modifier QR Wi-Fi' : 'Ajouter un QR Wi-Fi'}
                      </button>

                      {onRunNetworkSelfTest && (
                        <>
                          <button
                            type="button"
                            data-testid="host-self-test-btn"
                            onClick={() => void handleRunSelfTestClick()}
                            disabled={busyAction === 'selftest'}
                            className="inline-flex items-center gap-1.5 rounded-lg border cm-inset hover:border-slate-400 dark:hover:border-[#3c598c] px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer disabled:opacity-60"
                          >
                            <ShieldCheck className="w-3.5 h-3.5 text-blue-600 dark:text-[#6ea8ff] shrink-0" aria-hidden="true" />
                            {busyAction === 'selftest'
                              ? 'Vérification…'
                              : 'Tester l’accessibilité'}
                          </button>
                          {selfTestResult && (
                            <span className="text-xs text-slate-600 dark:text-[#b6c6e3] break-all">
                              {selfTestResult.probes
                                .filter((p) => p.ip !== '127.0.0.1')
                                .map((p) => `${p.url} : ${p.reachable ? 'OK' : 'Injoignable'}`)
                                .join(' · ')}
                            </span>
                          )}
                        </>
                      )}
                    </div>
                  </details>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0 w-full sm:w-auto">
                  <button
                    type="button"
                    data-testid="open-projector-modal-btn"
                    onClick={() => {
                      setProjectorQrFocus('both');
                      setProjectorModal(true);
                    }}
                    className="inline-flex flex-1 sm:flex-initial items-center justify-center gap-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 px-3.5 py-2 text-xs font-bold text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
                    Mode Vidéoprojecteur
                  </button>
                  <button
                    type="button"
                    onClick={handleRegenerate}
                    disabled={busyAction === 'pins'}
                    className="inline-flex flex-1 sm:flex-initial items-center justify-center gap-1.5 rounded-xl border cm-inset hover:border-slate-400 dark:hover:border-[#3c598c] px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${busyAction === 'pins' ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    Nouveaux PINs
                  </button>
                </div>
              </div>

              {/* Dual PIN Inset Grid */}
              <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="rounded-xl border cm-inset p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-emerald-700 dark:text-[#34d399]">
                      {openAccess ? 'PIN Classe (facultatif)' : 'PIN Classe (Étudiants)'}
                    </span>
                    <button
                      type="button"
                      onClick={() => session.classPin && copyValue('classPin', session.classPin)}
                      aria-label="Copier le PIN Classe"
                      className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 dark:text-[#9cb0d4] hover:text-slate-950 dark:hover:text-white cursor-pointer"
                    >
                      {copiedField === 'classPin' ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-500" aria-hidden="true" />
                          Copié
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                          Copier
                        </>
                      )}
                    </button>
                  </div>
                  <div
                    data-testid="host-class-pin"
                    className="mt-2 text-3xl sm:text-4xl font-extrabold font-mono tracking-wider text-slate-950 dark:text-white tabular-nums"
                  >
                    {session.classPin ? formatPinDisplay(session.classPin) : '------'}
                  </div>
                  <p className="mt-2 text-xs text-slate-500 dark:text-[#8fa3c7]">
                    {openAccess
                      ? 'Accès ouvert actif : connexion directe via le QR Code.'
                      : 'Requis pour accéder aux ressources et au téléchargement P2P.'}
                  </p>
                </div>

                <div className="rounded-xl border cm-inset p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-amber-700 dark:text-[#fbbf24]">
                      PIN Professeur (Publication)
                    </span>
                    <button
                      type="button"
                      onClick={() => session.teacherPin && copyValue('teacherPin', session.teacherPin)}
                      aria-label="Copier le PIN Professeur"
                      className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 dark:text-[#9cb0d4] hover:text-slate-950 dark:hover:text-white cursor-pointer"
                    >
                      {copiedField === 'teacherPin' ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-500" aria-hidden="true" />
                          Copié
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                          Copier
                        </>
                      )}
                    </button>
                  </div>
                  <div
                    data-testid="host-teacher-pin"
                    className="mt-2 text-3xl sm:text-4xl font-extrabold font-mono tracking-wider text-slate-950 dark:text-white tabular-nums"
                  >
                    {session.teacherPin ? formatPinDisplay(session.teacherPin) : '------'}
                  </div>
                  <p className="mt-2 text-xs text-slate-500 dark:text-[#8fa3c7]">
                    Toujours requis pour publier des fichiers à distance
                  </p>
                </div>
              </div>
            </div>

            {/* Right: Quick Access QR Card (matching Image 3 right card) */}
            <div className="lg:col-span-4 min-w-0 rounded-2xl border cm-card-blue p-5 sm:p-6 flex flex-col items-center justify-between text-center gap-4">
              <div className="w-full flex items-center justify-between">
                <h2 className="text-base font-bold text-slate-950 dark:text-white">
                  Accès rapide
                </h2>
                <QrCode className="w-4 h-4 text-slate-500 dark:text-[#9cb0d4]" aria-hidden="true" />
              </div>

              {session.qrDataUrl ? (
                <div className="rounded-2xl bg-white p-3.5 border border-slate-200 shadow-sm">
                  <img
                    src={session.qrDataUrl}
                    alt="QR Code de connexion rapide au Hub ClassMesh"
                    className="w-36 h-36 sm:w-40 sm:h-40 object-contain"
                  />
                </div>
              ) : (
                <div className="w-36 h-36 sm:w-40 sm:h-40 rounded-2xl bg-slate-100 dark:bg-[#091224] flex items-center justify-center text-xs text-slate-500 dark:text-[#9cb0d4]">
                  QR indisponible
                </div>
              )}

              <div className="space-y-1 w-full">
                <p className="text-xs text-slate-500 dark:text-[#9cb0d4]">
                  {hasEmbeddedWifiInQr
                    ? 'QR Code Wi-Fi + Hub'
                    : openAccess
                      ? 'Accès direct sans PIN'
                      : 'Code PIN de la salle'}
                </p>
                <div className="text-2xl font-extrabold font-mono tracking-widest text-slate-950 dark:text-white tabular-nums">
                  {session.classPin ? formatPinDisplay(session.classPin) : '------'}
                </div>
                <p className="text-xs font-mono font-medium text-emerald-700 dark:text-[#34d399] break-all">
                  {hubBaseUrl}
                </p>
              </div>

              <button
                type="button"
                onClick={() => {
                  setProjectorQrFocus('both');
                  setProjectorModal(true);
                }}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 dark:bg-[#e2e8f0] hover:bg-slate-800 dark:hover:bg-white text-white dark:text-[#081122] px-4 py-2.5 text-xs sm:text-sm font-bold transition-colors cursor-pointer min-h-[42px]"
              >
                <Maximize2 className="w-4 h-4" aria-hidden="true" />
                Afficher en plein écran
              </button>

              {hotspot?.wifiQrDataUrl && hotspot.ssid && (
                <div className="pt-3 border-t border-slate-200 dark:border-[#24407a] w-full flex items-center justify-center gap-3 text-left">
                  <img
                    src={hotspot.wifiQrDataUrl}
                    alt={`QR Code Wi-Fi ${hotspot.ssid}`}
                    className="w-14 h-14 rounded-lg border border-slate-200 bg-white p-1 shrink-0"
                  />
                  <div className="min-w-0 text-xs">
                    <div className="font-semibold text-slate-900 dark:text-white break-all">
                      Wi-Fi : {hotspot.ssid}
                    </div>
                    {hotspot.password && (
                      <div className="font-mono text-slate-500 dark:text-[#9cb0d4] break-all">
                        Clé : {hotspot.password}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </section>
          )}

          {/* Direct Host File & Folder Upload (Signature Amber Dropzone) */}
          <ResourceUploader
            token={session.token}
            inputId="host-overview-file-input"
            heading="Partager des fichiers ou un dossier"
            subtitle="Déposez ici les éléments à partager avec la classe."
            onFileUploaded={onFileUploaded}
          />

          {/* Main 2-column Resources + Connected Devices row matching Image 3 */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
            <div className="lg:col-span-8 min-w-0">
              {renderPublishedFilesTable()}
            </div>
            <div className="lg:col-span-4 min-w-0">
              {renderConnectedDevicesCard()}
            </div>
          </div>

          {canShowTopology && (
            <div className="hidden md:block">
              <SwarmVisualizer
                telemetry={telemetry}
                isDark={isDark}
                showKpiStrip={false}
                showDevicesTable={false}
                compact
                currentPeerId={session.peerId}
              />
            </div>
          )}

          {/* Slim Footer Bar: Temp Disk + Session Purge */}
          <section
            aria-labelledby="storage-heading"
            className="rounded-2xl border cm-card-slate px-4 sm:px-6 py-4"
          >
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="flex-1 min-w-0 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                    <h2 id="storage-heading" className="font-bold text-slate-950 dark:text-white">
                      Session &amp; stockage
                    </h2>
                    <span className="text-slate-500 dark:text-[#9cb0d4] tabular-nums">
                      {telemetry.diskLimitBytes > 0
                        ? `${formatBytes(telemetry.diskUsedBytes)} / ${formatBytes(telemetry.diskLimitBytes)}`
                        : `${formatBytes(telemetry.diskUsedBytes)} · Sans limite`} · {files.length} fichier(s)
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onChangeTab('swarm')}
                    className="text-xs font-semibold text-blue-600 dark:text-[#6ea8ff] hover:underline cursor-pointer tabular-nums"
                  >
                    {telemetry.totalPeers} appareil(s) en salle · Voir l’essaim →
                  </button>
                </div>
                <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-[#091224] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-blue-600 dark:bg-[#3b82f6] transition-all duration-200"
                    style={{ width: `${Math.max(diskPercent, files.length > 0 ? 3 : 0)}%` }}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                {!confirmPurge ? (
                  <button
                    type="button"
                    onClick={() => setConfirmPurge(true)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-red-300 dark:border-red-800/80 bg-red-50 dark:bg-red-950/45 hover:bg-red-100 dark:hover:bg-red-950/75 px-3.5 py-2 text-xs font-semibold text-red-700 dark:text-red-300 transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    Purger la session
                  </button>
                ) : (
                  <div className="flex items-center gap-2 rounded-xl border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/60 px-3 py-1.5">
                    <span className="text-xs font-semibold text-red-800 dark:text-red-200">
                      Tout supprimer ?
                    </span>
                    <button
                      type="button"
                      onClick={handleConfirmPurge}
                      disabled={busyAction === 'purge'}
                      className="rounded-lg bg-red-600 hover:bg-red-500 px-3 py-1 text-xs font-bold text-white cursor-pointer"
                    >
                      Confirmer
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmPurge(false)}
                      className="rounded-lg border cm-inset px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
                    >
                      Annuler
                    </button>
                  </div>
                )}
              </div>
            </div>
          </section>
        </>
      )}

      {activeTab === 'files' && (
        <section className="space-y-6">
          <div>
            <h1 className="text-2xl font-extrabold text-slate-950 dark:text-white">
              Fichiers partagés
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              Ajoutez et gérez les fichiers visibles par la classe.
            </p>
          </div>
          <ResourceUploader
            token={session.token}
            inputId="host-tab-file-input"
            onFileUploaded={onFileUploaded}
          />
          {renderPublishedFilesTable()}
        </section>
      )}

      {activeTab === 'swarm' && (
        <section className="space-y-6">
          <div>
            <h1 className="text-2xl font-extrabold text-slate-950 dark:text-white">
              Essaim &amp; Relais de la classe
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              Appareils connectés en direct et répartition de la charge.
            </p>
          </div>
          <SwarmVisualizer
            telemetry={telemetry}
            isDark={isDark}
            showTopologyCanvas={canShowTopology}
            currentPeerId={session.peerId}
          />
          <CascadeRelayPanel mode="host" activeRelayWave={session.relayWave} />
        </section>
      )}

      {activeTab === 'hotspot' && (
        <section className="space-y-4">
          <div>
            <h1 className="text-2xl font-extrabold text-slate-950 dark:text-white">
              Diagnostic Wi-Fi & Guide Hotspot
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              Optimisez la couverture locale de votre salle sans accès internet.
            </p>
          </div>
          <HotspotAssistant diagnostic={diagnostic} />
        </section>
      )}

      {/* Fullscreen Projector Modal for Classroom Board (matching Image 4 reference) */}
      {projectorModal && (
        <div
          data-testid="projector-modal"
          className="fixed inset-0 z-50 flex flex-col cm-canvas overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-labelledby="projector-modal-title"
        >
          {/* Minimal Projector Top Header */}
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-8 py-4 border-b border-slate-200 dark:border-[#1e3056]/80 bg-white/80 dark:bg-[#081022]/85 backdrop-blur-md">
            <div className="flex items-center gap-3 min-w-0">
              <img
                src="/icon.svg"
                alt=""
                aria-hidden="true"
                className="w-8 h-8 rounded-lg shrink-0"
              />
              <span className="text-base sm:text-lg font-extrabold tracking-tight text-slate-950 dark:text-white">
                ClassMesh
              </span>
              <span className="hidden sm:inline text-sm text-slate-500 dark:text-[#9cb0d4] truncate">
                {session.displayName}
              </span>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100/90 dark:bg-[#1f9d6d] px-3 py-1 text-xs font-bold text-emerald-900 dark:text-[#031812] tabular-nums">
                <Users className="w-3.5 h-3.5" aria-hidden="true" />
                {telemetry.totalPeers} connecté{telemetry.totalPeers > 1 ? 's' : ''}
              </span>
              <button
                type="button"
                onClick={() => {
                  setProjectorQrFocus('both');
                  setProjectorModal(false);
                }}
                aria-label="Quitter le plein écran"
                className="inline-flex items-center gap-1.5 rounded-xl border border-blue-300 dark:border-[#3465c8] bg-blue-50 dark:bg-[#0d2250] hover:bg-blue-100 dark:hover:bg-[#14306b] px-3.5 py-2 text-xs sm:text-sm font-bold text-blue-900 dark:text-white cursor-pointer"
              >
                <X className="w-4 h-4" aria-hidden="true" />
                Quitter le plein écran
              </button>
            </div>
          </div>

          {/* Centered Spotlight Card */}
          <div className="flex-1 flex items-center justify-center p-4 sm:p-8">
            <div className="w-full max-w-5xl rounded-3xl border cm-card-blue p-6 sm:p-10 lg:p-12 shadow-2xl">
              {hotspot?.wifiQrDataUrl && hotspot.ssid && session.qrDataUrl ? (
                <div className="space-y-6">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-600 px-3 py-1 text-xs font-bold text-white">
                        <Wifi className="w-3.5 h-3.5" aria-hidden="true" />
                        100% Hors-ligne
                      </span>
                      <h2
                        id="projector-modal-title"
                        className="mt-3 text-2xl sm:text-4xl font-extrabold tracking-tight text-slate-950 dark:text-white"
                      >
                        Rejoignez {session.displayName}
                      </h2>
                    </div>

                    <div className="inline-flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        data-testid="projector-focus-both"
                        onClick={() => setProjectorQrFocus('both')}
                        className={`rounded-xl px-3 py-1.5 text-xs font-bold cursor-pointer ${
                          projectorQrFocus === 'both'
                            ? 'bg-slate-900 dark:bg-[#e2e8f0] text-white dark:text-[#081122]'
                            : 'border cm-inset text-slate-700 dark:text-[#cbd7ee]'
                        }`}
                      >
                        Les 2 QR
                      </button>
                      <button
                        type="button"
                        data-testid="projector-focus-wifi"
                        onClick={() => setProjectorQrFocus('wifi')}
                        className={`rounded-xl px-3 py-1.5 text-xs font-bold cursor-pointer ${
                          projectorQrFocus === 'wifi'
                            ? 'bg-[#2fb37c] text-[#031812]'
                            : 'border cm-inset text-slate-700 dark:text-[#cbd7ee]'
                        }`}
                      >
                        1. Wi-Fi seul
                      </button>
                      <button
                        type="button"
                        data-testid="projector-focus-hub"
                        onClick={() => setProjectorQrFocus('hub')}
                        className={`rounded-xl px-3 py-1.5 text-xs font-bold cursor-pointer ${
                          projectorQrFocus === 'hub'
                            ? 'bg-blue-600 text-white'
                            : 'border cm-inset text-slate-700 dark:text-[#cbd7ee]'
                        }`}
                      >
                        2. Hub seul
                      </button>
                    </div>
                  </div>

                  {projectorQrFocus === 'both' ? (
                    <div
                      data-testid="projector-dual-qr-grid"
                      className="grid grid-cols-1 md:grid-cols-2 gap-10 lg:gap-16 items-center justify-items-center py-2"
                    >
                      <div
                        data-testid="projector-qr-wifi-card"
                        className="flex flex-col items-center text-center"
                      >
                        <div className="rounded-3xl bg-white p-5 sm:p-6 shadow-md">
                          <img
                            src={hotspot.wifiQrDataUrl}
                            alt={`QR Code Wi-Fi ${hotspot.ssid}`}
                            className="w-48 h-48 sm:w-56 sm:h-56 object-contain"
                          />
                        </div>
                        <span className="mt-3 text-sm font-bold text-emerald-700 dark:text-[#34d399] break-all">
                          1. Wi-Fi : {hotspot.ssid}
                        </span>
                      </div>

                      <div
                        data-testid="projector-qr-hub-card"
                        className="flex flex-col items-center text-center"
                      >
                        <div className="rounded-3xl bg-white p-5 sm:p-6 shadow-md">
                          <img
                            src={session.qrDataUrl}
                            alt="QR Code vidéoprojecteur"
                            className="w-48 h-48 sm:w-56 sm:h-56 object-contain"
                          />
                        </div>
                        <span className="mt-3 text-sm font-bold text-blue-700 dark:text-[#6ea8ff]">
                          2. Scannez pour accéder aux cours
                        </span>
                      </div>
                    </div>
                  ) : projectorQrFocus === 'wifi' ? (
                    <div
                      data-testid="projector-qr-wifi-solo"
                      className="flex flex-col items-center justify-center py-2 text-center"
                    >
                      <div className="rounded-3xl bg-white p-6 sm:p-8 shadow-lg">
                        <img
                          src={hotspot.wifiQrDataUrl}
                          alt={`QR Code Wi-Fi ${hotspot.ssid}`}
                          className="w-60 h-60 sm:w-72 sm:h-72 object-contain"
                        />
                      </div>
                      <span className="mt-4 text-lg font-bold text-emerald-700 dark:text-[#34d399] break-all">
                        1. Wi-Fi : {hotspot.ssid}
                      </span>
                      <button
                        type="button"
                        onClick={() => setProjectorQrFocus('hub')}
                        className="mt-3 rounded-xl bg-blue-600 hover:bg-blue-500 px-4 py-2 text-xs sm:text-sm font-bold text-white cursor-pointer"
                      >
                        Passer au QR suivant : 2. Ouvrir le Hub
                      </button>
                    </div>
                  ) : (
                    <div
                      data-testid="projector-qr-hub-solo"
                      className="flex flex-col items-center justify-center py-2 text-center"
                    >
                      <div className="rounded-3xl bg-white p-6 sm:p-8 shadow-lg">
                        <img
                          src={session.qrDataUrl}
                          alt="QR Code vidéoprojecteur"
                          className="w-60 h-60 sm:w-72 sm:h-72 object-contain"
                        />
                      </div>
                      <span className="mt-4 text-lg font-bold text-blue-700 dark:text-[#6ea8ff]">
                        2. Ouvrir le Hub ClassMesh
                      </span>
                      <button
                        type="button"
                        onClick={() => setProjectorQrFocus('wifi')}
                        className="mt-3 rounded-xl border cm-inset px-4 py-2 text-xs sm:text-sm font-semibold text-slate-800 dark:text-white cursor-pointer"
                      >
                        Revenir au QR 1. Wi-Fi
                      </button>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
                    <div className="rounded-2xl border cm-inset p-4 sm:p-5">
                      <div className="text-xs font-medium text-slate-500 dark:text-[#9cb0d4]">
                        {openAccess ? 'Accès libre' : 'Code PIN'}
                      </div>
                      <div className="mt-1.5 text-3xl sm:text-5xl font-extrabold font-mono tracking-widest text-slate-950 dark:text-white tabular-nums">
                        {openAccess ? 'Libre' : session.classPin ? formatPinDisplay(session.classPin) : '------'}
                      </div>
                    </div>

                    <div className="rounded-2xl border cm-inset p-4 sm:p-5 flex flex-col justify-center">
                      <div className="text-xs font-medium text-slate-500 dark:text-[#9cb0d4]">
                        Réseau Wi-Fi local
                      </div>
                      <div className="mt-1 text-lg sm:text-xl font-bold text-slate-950 dark:text-white break-all">
                        {hotspot.ssid}
                      </div>
                      <div className="mt-1 text-xs sm:text-sm font-mono font-semibold text-emerald-700 dark:text-[#34d399] break-all">
                        {hubBaseUrl}
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center">
                  {/* Left: Large Crisp White QR Frame */}
                  <div className="lg:col-span-5 flex flex-col items-center text-center">
                    {session.qrDataUrl ? (
                      <div className="rounded-3xl bg-white p-6 sm:p-7 shadow-lg">
                        <img
                          src={session.qrDataUrl}
                          alt="QR Code vidéoprojecteur"
                          className="w-56 h-56 sm:w-68 sm:h-68 object-contain"
                        />
                      </div>
                    ) : (
                      <div className="w-56 h-56 sm:w-68 sm:h-68 rounded-3xl bg-slate-100 dark:bg-[#091224] flex items-center justify-center text-sm text-slate-500">
                        QR indisponible
                      </div>
                    )}
                    <p className="mt-4 text-sm font-bold text-slate-900 dark:text-white">
                      Scannez pour accéder aux cours
                    </p>
                  </div>

                  {/* Right: Join Title + 2 Inset Cards */}
                  <div className="lg:col-span-7 space-y-5">
                    <div>
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-600 px-3 py-1 text-xs font-bold text-white">
                        <Wifi className="w-3.5 h-3.5" aria-hidden="true" />
                        100% Hors-ligne
                      </span>
                      <h2
                        id="projector-modal-title"
                        className="mt-4 text-3xl sm:text-5xl font-extrabold tracking-tight text-slate-950 dark:text-white leading-tight [overflow-wrap:anywhere]"
                      >
                        Rejoignez {session.displayName}
                      </h2>
                      <p className="mt-3 text-sm sm:text-base text-slate-600 dark:text-[#b6c6e3] leading-relaxed">
                        Connectez votre téléphone ou PC au réseau local puis scannez le QR Code ou saisissez le code PIN.
                      </p>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="rounded-2xl border cm-inset p-5">
                        <div className="text-xs font-medium text-slate-500 dark:text-[#9cb0d4]">
                          {openAccess ? 'Mode d’accès' : 'Code PIN'}
                        </div>
                        <div className="mt-2 text-3xl sm:text-4xl font-extrabold font-mono tracking-widest text-slate-950 dark:text-white tabular-nums">
                          {openAccess ? 'Libre' : session.classPin ? formatPinDisplay(session.classPin) : '------'}
                        </div>
                      </div>

                      <div className="rounded-2xl border cm-inset p-5 flex flex-col justify-center">
                        <div className="text-xs font-medium text-slate-500 dark:text-[#9cb0d4]">
                          Réseau Wi-Fi local
                        </div>
                        <div className="mt-1.5 text-base sm:text-lg font-bold text-slate-950 dark:text-white break-all">
                          {hotspot?.ssid || 'Réseau de la salle'}
                        </div>
                        <div className="mt-1 text-xs sm:text-sm font-mono font-semibold text-emerald-700 dark:text-[#34d399] break-all">
                          {hubBaseUrl}
                        </div>
                      </div>
                    </div>

                    <div className="pt-4 border-t border-slate-200 dark:border-[#24407a] flex items-center gap-2 text-xs sm:text-sm text-slate-600 dark:text-[#9cb0d4]">
                      <Shield className="w-4 h-4 text-emerald-600 dark:text-[#34d399] shrink-0" aria-hidden="true" />
                      <span>Aucun compte ni connexion internet requis · Partage local sécurisé.</span>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </main>
  );
};
