import React, { useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Lock,
  Maximize2,
  QrCode,
  Radio,
  RefreshCw,
  ShieldCheck,
  Trash2,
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
  const [osSettingsNotice, setOsSettingsNotice] = useState<string | null>(null);
  const [allowExistingWifi, setAllowExistingWifi] = useState(false);
  const [selfTestResult, setSelfTestResult] = useState<HostNetworkSelfTest | null>(null);

  const isHostWifiActive = hotspot?.status === 'hotspot_active';
  const isStep2Unlocked = isHostWifiActive || allowExistingWifi;
  const hasEmbeddedWifiInQr = Boolean(hotspot?.ssid);
  const canShowTopology = shouldShowTopologyView({ isNativeApp, clientOs });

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
    if (!wifiSsid.trim()) return;
    setBusyAction('wifiqr');
    try {
      await onGenerateWifiQr(wifiSsid.trim(), wifiPassword);
      setShowWifiQrForm(false);
      setAllowExistingWifi(true);
    } finally {
      setBusyAction(null);
    }
  };

  const diskPercent = Math.min(
    100,
    Math.round((telemetry.diskUsedBytes / Math.max(1, telemetry.diskLimitBytes)) * 100)
  );

  const renderPublishedFilesTable = () => (
    <section
      aria-labelledby="host-shared-files-heading"
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-6 py-4 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h2
            id="host-shared-files-heading"
            className="text-base font-bold text-slate-950 dark:text-white"
          >
            Fichiers partagés ({files.length})
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Seuls les éléments listés ci-dessous sont visibles par la classe.
          </p>
        </div>
      </div>

      {files.length === 0 ? (
        <div className="p-6 text-center text-sm text-slate-500 dark:text-slate-400">
          Aucun fichier partagé pour l’instant.
        </div>
      ) : (
        <>
          <ul className="md:hidden divide-y divide-slate-200 dark:divide-slate-800">
            {files.map((file) => (
              <li key={file.id} className="p-4 space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-semibold text-sm text-slate-950 dark:text-white [overflow-wrap:anywhere]">
                      {file.name}
                    </div>
                    <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      {getCategoryLabel(file.category)} · {getOSLabel(file.targetOs)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void onDeleteFile(file.id)}
                    aria-label={`Retirer '${file.name}' du réseau`}
                    className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 shrink-0 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    Retirer
                  </button>
                </div>
                <div className="flex items-center justify-between gap-2 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400">
                  <span>{formatBytes(file.size)}</span>
                  <span>{file.downloadsCount} téléch.</span>
                </div>
              </li>
            ))}
          </ul>

          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-xs font-semibold text-slate-600 dark:text-slate-400">
                  <th className="px-6 py-3">Fichier</th>
                  <th className="px-6 py-3">Système</th>
                  <th className="px-6 py-3 text-right">Taille</th>
                  <th className="px-6 py-3 text-right">Téléchargements</th>
                  <th className="px-6 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {files.map((file) => (
                  <tr
                    key={file.id}
                    className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                  >
                    <td className="px-6 py-3.5">
                      <div className="font-semibold text-slate-950 dark:text-white">
                        {file.name}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        {getCategoryLabel(file.category)} · {file.uploadedBy}
                      </div>
                    </td>
                    <td className="px-6 py-3.5 text-slate-700 dark:text-slate-300">
                      {getOSLabel(file.targetOs)}
                    </td>
                    <td className="px-6 py-3.5 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200">
                      {formatBytes(file.size)}
                    </td>
                    <td className="px-6 py-3.5 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200">
                      {file.downloadsCount}
                    </td>
                    <td className="px-6 py-3.5 text-right">
                      <button
                        type="button"
                        onClick={() => void onDeleteFile(file.id)}
                        aria-label={`Retirer '${file.name}' du réseau`}
                        className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        Retirer
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );

  return (
    <main className="mx-auto max-w-7xl px-4 sm:px-6 py-6 sm:py-8 space-y-6 sm:space-y-8">
      {activeTab === 'overview' && (
        <>
          {/* Automatic Network Sharing & Access Control Banner */}
          <section
            aria-labelledby="auto-share-heading"
            data-testid="host-auto-share-banner"
            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5"
          >
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex items-start gap-3 sm:gap-3.5 min-w-0">
                <div
                  className={`mt-0.5 rounded-lg p-2.5 shrink-0 ${
                    openAccess
                      ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-400'
                      : 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-400'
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
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-blue-700 dark:text-blue-400'
                      }`}
                    >
                      {hotspot?.status === 'hotspot_active'
                        ? `Wi-Fi éphémère : ${hotspot.ssid}`
                        : hotspot?.status === 'manual_os_required'
                          ? 'Réseau local · Hotspot manuel'
                          : 'Réseau local prêt'}
                    </span>
                    {hotspot?.ephemeral && (
                      <span
                        data-testid="ephemeral-wifi-badge"
                        className="text-xs font-medium text-emerald-700 dark:text-emerald-400"
                      >
                        · Wi-Fi jetable actif
                      </span>
                    )}
                  </div>

                  {!(diagnostic && !diagnostic.hasReachableLan) && (
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 max-w-2xl break-words">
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
                  className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60 ${
                    openAccess
                      ? 'border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-950/70 text-amber-900 dark:text-amber-200'
                      : 'bg-emerald-600 hover:bg-emerald-700 text-white'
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
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-200 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60"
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
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 px-3 py-2 text-xs font-semibold text-white transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60"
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
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 px-3 py-2 text-xs font-semibold text-white transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60"
                  >
                    <Wifi className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    {hotspot.platform === 'darwin' ? 'Partage macOS' : 'Hotspot Windows'}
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

            {showWifiQrForm && (
              <form
                onSubmit={handleWifiQrSubmit}
                className="mt-4 pt-4 border-t border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-end gap-3"
              >
                <div className="flex-1">
                  <label
                    htmlFor="wifi-ssid-input"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Nom du Wi-Fi / Hotspot (SSID)
                  </label>
                  <input
                    id="wifi-ssid-input"
                    type="text"
                    value={wifiSsid}
                    onChange={(e) => setWifiSsid(e.target.value)}
                    maxLength={32}
                    placeholder="Ex. ClassMesh-Salle204"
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
                    placeholder="Mot de passe du point d’accès"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-950 dark:text-white focus:border-blue-600 focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busyAction === 'wifiqr' || !wifiSsid.trim()}
                  className="inline-flex items-center justify-center rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 px-4 py-2 text-xs font-semibold text-white whitespace-nowrap cursor-pointer min-h-[38px]"
                >
                  Générer le QR Wi-Fi
                </button>
              </form>
            )}
          </section>

          {/* Mandatory Step 1 Gate: Host Shares Ephemeral Wi-Fi First (or Explicitly Confirms Shared LAN) */}
          {!isStep2Unlocked ? (
            <section
              aria-labelledby="host-step1-wifi-heading"
              data-testid="host-step1-wifi-gate"
              className="rounded-xl border-2 border-blue-200 dark:border-blue-900 bg-white dark:bg-slate-900 p-4 sm:p-7 space-y-5"
            >
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="flex items-start gap-3 sm:gap-3.5 min-w-0">
                  <div className="mt-0.5 rounded-xl bg-blue-600 text-white p-2.5 sm:p-3 shrink-0">
                    <Wifi className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div className="space-y-1 min-w-0">
                    <div className="text-xs font-bold text-blue-700 dark:text-blue-400">
                      Étape 1 · Réseau Wi-Fi de la salle
                    </div>
                    <h1
                      id="host-step1-wifi-heading"
                      className="text-lg sm:text-xl font-extrabold text-slate-950 dark:text-white"
                    >
                      Activez d’abord le Wi-Fi pour afficher le QR Code
                    </h1>
                    <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 max-w-2xl leading-relaxed">
                      Les élèves scannent un seul QR Code pour rejoindre le réseau et ouvrir vos fichiers.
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
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 px-4 sm:px-5 py-3 text-xs sm:text-sm font-semibold text-white transition-colors cursor-pointer min-h-[44px] w-full sm:w-auto text-center whitespace-normal sm:whitespace-nowrap"
                  >
                    <Wifi className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>
                      {busyAction === 'hotspot'
                        ? 'Démarrage du Wi-Fi éphémère…'
                        : 'Activer le Wi-Fi éphémère de cet appareil'}
                    </span>
                  </button>
                )}

                {hotspot?.canOpenOsSettings && (
                  <button
                    type="button"
                    onClick={() => void handleOpenOsSettings()}
                    disabled={busyAction === 'ossettings'}
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 px-4 sm:px-5 py-3 text-xs sm:text-sm font-semibold text-white transition-colors cursor-pointer min-h-[44px] w-full sm:w-auto text-center whitespace-normal sm:whitespace-nowrap"
                  >
                    <Wifi className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>
                      {hotspot.platform === 'darwin'
                        ? 'Ouvrir Partage Internet macOS'
                        : 'Activer le Point d’accès sans fil'}
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setShowWifiQrForm(true)}
                  className="inline-flex items-center justify-center gap-2 rounded-lg border border-blue-300 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 hover:bg-blue-100 dark:hover:bg-blue-950/70 px-4 py-3 text-xs sm:text-sm font-semibold text-blue-800 dark:text-blue-200 transition-colors cursor-pointer min-h-[44px] w-full sm:w-auto text-center whitespace-normal sm:whitespace-nowrap"
                >
                  <QrCode className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Renseigner le nom / clé du Wi-Fi partagé</span>
                </button>

                <button
                  type="button"
                  data-testid="host-use-existing-wifi-btn"
                  onClick={() => setAllowExistingWifi(true)}
                  className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 px-4 py-3 text-xs sm:text-sm font-semibold text-slate-800 dark:text-slate-200 transition-colors cursor-pointer min-h-[44px] w-full sm:w-auto text-center whitespace-normal sm:whitespace-nowrap"
                >
                  Déjà sur un Wi-Fi commun → Afficher le QR Code
                </button>
              </div>
            </section>
          ) : (
            /* Primary Host Connection & Smart Hybrid QR Block (Step 2 — Projector-Ready) */
            <section
              aria-labelledby="host-hub-heading"
              data-testid="host-step2-share-panel"
              className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch"
            >
            {/* Left: PINs + LAN URL */}
            <div className="lg:col-span-8 min-w-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 flex flex-col justify-between">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h1
                      id="host-hub-heading"
                      className="text-xl sm:text-2xl font-extrabold text-slate-950 dark:text-white [overflow-wrap:anywhere]"
                    >
                      {session.displayName}
                    </h1>
                    {session.isRelay && (
                      <span
                        data-testid="host-relay-badge"
                        className="inline-flex items-center gap-1 rounded-md bg-emerald-100 dark:bg-emerald-950 px-2.5 py-0.5 text-xs font-bold text-emerald-800 dark:text-emerald-300"
                      >
                        Hub Relais · Vague {session.relayWave || 2}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs sm:text-sm text-slate-600 dark:text-slate-400">
                    Lien du Hub :{' '}
                    <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums break-all">
                      {joinUrl ? joinUrl.replace(/\/\?join=.*$/, '') : diagnostic?.hubUrl}
                    </span>
                  </p>
                  <details className="mt-2.5 text-xs text-slate-500 dark:text-slate-400">
                    <summary className="cursor-pointer font-medium hover:text-slate-800 dark:hover:text-slate-200 select-none">
                      Options réseau avancées
                    </summary>
                    <div className="mt-2.5 flex flex-wrap items-center gap-2.5">
                      {diagnostic && diagnostic.interfaces.length > 1 && (
                        <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-2">
                          <label
                            htmlFor="host-interface-select"
                            className="text-xs font-medium text-slate-500 dark:text-slate-400 shrink-0"
                          >
                            Interface :
                          </label>
                          <select
                            id="host-interface-select"
                            onChange={(e) => void handleNetworkRefresh(e.target.value)}
                            value={diagnostic.primaryIp}
                            className="w-full sm:w-auto max-w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 text-xs font-mono text-slate-800 dark:text-slate-200"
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
                        className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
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
                            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer disabled:opacity-60"
                          >
                            <ShieldCheck className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" aria-hidden="true" />
                            {busyAction === 'selftest'
                              ? 'Vérification…'
                              : 'Tester l’accessibilité'}
                          </button>
                          {selfTestResult && (
                            <span className="text-xs text-slate-600 dark:text-slate-300 break-all">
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
                    className="inline-flex flex-1 sm:flex-initial items-center justify-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
                    Mode Vidéoprojecteur
                  </button>
                  <button
                    type="button"
                    onClick={handleRegenerate}
                    disabled={busyAction === 'pins'}
                    className="inline-flex flex-1 sm:flex-initial items-center justify-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${busyAction === 'pins' ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    Nouveaux PINs
                  </button>
                </div>
              </div>

              {/* Dual PIN Grid (Single-Elevation Hairline Split) */}
              <div className="mt-6 pt-6 border-t border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 gap-6 sm:divide-x sm:divide-slate-200 dark:sm:divide-slate-800">
                <div className="sm:pr-6">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                      {openAccess ? 'PIN Classe (facultatif — accès libre)' : 'PIN Classe (Étudiants)'}
                    </span>
                    <button
                      type="button"
                      onClick={() => session.classPin && copyValue('classPin', session.classPin)}
                      aria-label="Copier le PIN Classe"
                      className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-950 dark:hover:text-white cursor-pointer"
                    >
                      {copiedField === 'classPin' ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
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
                  <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                    {openAccess
                      ? 'Accès ouvert actif : les élèves accèdent en 1 clic ou via le QR Code.'
                      : 'Requis pour le téléchargement P2P et le dépôt de devoirs.'}
                  </p>
                </div>

                <div className="sm:pl-6">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-amber-700 dark:text-amber-400">
                      PIN Professeur (Publication)
                    </span>
                    <button
                      type="button"
                      onClick={() => session.teacherPin && copyValue('teacherPin', session.teacherPin)}
                      aria-label="Copier le PIN Professeur"
                      className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-950 dark:hover:text-white cursor-pointer"
                    >
                      {copiedField === 'teacherPin' ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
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
                  <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                    Toujours requis pour publier des fichiers à distance
                  </p>
                </div>
              </div>
            </div>

            {/* Right: Dynamic QR Code (+ optional Wi-Fi QR) */}
            <div className="lg:col-span-4 min-w-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 flex flex-col items-center justify-center text-center">
              {session.qrDataUrl ? (
                <div className="rounded-xl bg-white p-3 border border-slate-200">
                  <img
                    src={session.qrDataUrl}
                    alt="QR Code de connexion rapide au Hub ClassMesh"
                    className="w-40 h-40 sm:w-44 sm:h-44 object-contain"
                  />
                </div>
              ) : (
                <div className="w-40 h-40 sm:w-44 sm:h-44 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-xs text-slate-500">
                  QR indisponible
                </div>
              )}
              <p className="mt-3 text-sm font-semibold text-slate-900 dark:text-slate-100">
                {hasEmbeddedWifiInQr
                  ? 'QR Code Wi-Fi + Hub'
                  : openAccess
                    ? 'Accès direct sans PIN'
                    : 'QR Code Étudiant'}
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {hasEmbeddedWifiInQr
                  ? 'Scannez pour rejoindre le Wi-Fi puis ouvrir les fichiers.'
                  : 'Scannez depuis un appareil sur le même réseau.'}
              </p>
              <p className="mt-1.5 text-xs font-mono text-slate-600 dark:text-slate-300 break-all">
                {joinUrl || diagnostic?.hubUrl}
              </p>
              {hotspot?.wifiQrDataUrl && hotspot.ssid && (
                <div className="mt-5 pt-4 border-t border-slate-200 dark:border-slate-800 w-full flex flex-col sm:flex-row items-center justify-center gap-4 text-center sm:text-left">
                  <img
                    src={hotspot.wifiQrDataUrl}
                    alt={`QR Code Wi-Fi ${hotspot.ssid}`}
                    className="w-16 h-16 rounded-lg border border-slate-200 bg-white p-1.5 shrink-0"
                  />
                  <div className="min-w-0 text-xs">
                    <div className="font-semibold text-slate-900 dark:text-white break-all">
                      Wi-Fi : {hotspot.ssid}
                    </div>
                    {hotspot.password && (
                      <div className="font-mono text-slate-500 dark:text-slate-400 break-all">
                        Clé : {hotspot.password}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </section>
          )}

          {/* Direct Host File & Folder Upload */}
          <ResourceUploader
            token={session.token}
            inputId="host-overview-file-input"
            heading="Partager des fichiers ou un dossier"
            subtitle="Déposez ici les éléments à partager avec la classe."
            onFileUploaded={onFileUploaded}
          />

          {renderPublishedFilesTable()}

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

          {/* Slim Footer Bar: Active Devices + Temp Disk + Session Purge */}
          <section
            aria-labelledby="storage-heading"
            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 sm:px-6 py-4"
          >
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="flex-1 min-w-0 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                    <h2 id="storage-heading" className="font-bold text-slate-950 dark:text-white">
                      Session &amp; stockage
                    </h2>
                    <span className="text-slate-500 dark:text-slate-400 tabular-nums">
                      {formatBytes(telemetry.diskUsedBytes)} / {formatBytes(telemetry.diskLimitBytes)} · {files.length} fichier(s)
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onChangeTab('swarm')}
                    className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer tabular-nums"
                  >
                    {telemetry.totalPeers} appareil(s) en salle · Voir l’essaim →
                  </button>
                </div>
                <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-blue-600 transition-all duration-200"
                    style={{ width: `${Math.max(diskPercent, files.length > 0 ? 3 : 0)}%` }}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                {!confirmPurge ? (
                  <button
                    type="button"
                    onClick={() => setConfirmPurge(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 hover:bg-red-100 dark:hover:bg-red-950/70 px-3.5 py-2 text-xs font-semibold text-red-700 dark:text-red-300 transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    Purger la session
                  </button>
                ) : (
                  <div className="flex items-center gap-2 rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/60 px-3 py-1.5">
                    <span className="text-xs font-semibold text-red-800 dark:text-red-200">
                      Tout supprimer ?
                    </span>
                    <button
                      type="button"
                      onClick={handleConfirmPurge}
                      disabled={busyAction === 'purge'}
                      className="rounded-md bg-red-600 hover:bg-red-700 px-3 py-1 text-xs font-semibold text-white cursor-pointer"
                    >
                      Confirmer
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmPurge(false)}
                      className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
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

      {/* Fullscreen Projector Modal for Classroom Board */}
      {projectorModal && (
        <div
          data-testid="projector-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/90 p-3 sm:p-6 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-labelledby="projector-modal-title"
        >
          <div className="relative w-full max-w-6xl max-h-[94vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-8 lg:p-10 text-slate-950 dark:text-slate-100 shadow-2xl">
            <button
              type="button"
              onClick={() => {
                setProjectorQrFocus('both');
                setProjectorModal(false);
              }}
              aria-label="Fermer le mode vidéoprojecteur"
              className="absolute right-4 top-4 sm:right-6 sm:top-6 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 p-2 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>

            <h2
              id="projector-modal-title"
              className="pr-12 text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-950 dark:text-white"
            >
              Rejoindre ClassMesh P2P
            </h2>
            <p className="mt-1.5 text-sm sm:text-base text-slate-600 dark:text-slate-300">
              1. Connectez-vous au Wi-Fi de la salle · 2. Scannez le QR Code ou ouvrez l’adresse ci-dessous
            </p>

            {/* Top Info Row: Address + PIN / Open Access */}
            <div className="mt-5 grid grid-cols-1 md:grid-cols-2 gap-4 items-stretch">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-4 flex flex-col justify-center min-w-0">
                <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  Adresse locale du Hub
                </div>
                <div className="mt-1 text-lg sm:text-2xl font-mono font-bold text-blue-700 dark:text-blue-400 break-all">
                  {diagnostic?.hubUrl || joinUrl}
                </div>
              </div>

              <div className="rounded-xl border-2 border-emerald-600 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 p-4 flex flex-col justify-center min-w-0">
                <div className="text-xs font-bold text-emerald-900 dark:text-emerald-300">
                  {openAccess ? 'Accès libre activé (sans PIN)' : 'PIN Classe (Étudiants)'}
                </div>
                {openAccess ? (
                  <div className="mt-1 text-base sm:text-lg font-bold text-slate-950 dark:text-white">
                    Scannez le QR Code ou ouvrez l’adresse pour télécharger directement.
                  </div>
                ) : (
                  <div className="mt-1 text-3xl sm:text-5xl font-mono font-extrabold tracking-widest text-slate-950 dark:text-white tabular-nums">
                    {session.classPin ? formatPinDisplay(session.classPin) : '------'}
                  </div>
                )}
              </div>
            </div>

            {/* Dual-QR Focus Controls & Widely Separated Display */}
            {hotspot?.wifiQrDataUrl && hotspot.ssid && session.qrDataUrl ? (
              <div className="mt-6 space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
                  <span className="text-xs sm:text-sm font-medium text-slate-600 dark:text-slate-300">
                    Isolez un QR Code à la fois si les téléphones captent les deux simultanément :
                  </span>
                  <div className="inline-flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid="projector-focus-both"
                      onClick={() => setProjectorQrFocus('both')}
                      className={`rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                        projectorQrFocus === 'both'
                          ? 'bg-slate-950 dark:bg-white text-white dark:text-slate-950'
                          : 'border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      Les 2 QR (espacés)
                    </button>
                    <button
                      type="button"
                      data-testid="projector-focus-wifi"
                      onClick={() => setProjectorQrFocus('wifi')}
                      className={`rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                        projectorQrFocus === 'wifi'
                          ? 'bg-emerald-600 text-white'
                          : 'border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      1. Wi-Fi uniquement
                    </button>
                    <button
                      type="button"
                      data-testid="projector-focus-hub"
                      onClick={() => setProjectorQrFocus('hub')}
                      className={`rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                        projectorQrFocus === 'hub'
                          ? 'bg-blue-600 text-white'
                          : 'border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      2. Ouvrir le Hub uniquement
                    </button>
                  </div>
                </div>

                {projectorQrFocus === 'both' ? (
                  <div
                    data-testid="projector-dual-qr-grid"
                    className="grid grid-cols-1 md:grid-cols-2 gap-12 md:gap-16 lg:gap-28 items-center justify-items-center py-2"
                  >
                    <div
                      data-testid="projector-qr-wifi-card"
                      className="flex flex-col items-center text-center"
                    >
                      <div className="rounded-2xl border-2 border-emerald-500/40 bg-white p-5 sm:p-6 shadow-sm">
                        <img
                          src={hotspot.wifiQrDataUrl}
                          alt={`QR Code Wi-Fi ${hotspot.ssid}`}
                          className="w-48 h-48 sm:w-52 sm:h-52 object-contain"
                        />
                      </div>
                      <span className="mt-3 text-sm font-bold text-emerald-700 dark:text-emerald-400 break-all">
                        1. Wi-Fi : {hotspot.ssid}
                      </span>
                      <button
                        type="button"
                        onClick={() => setProjectorQrFocus('wifi')}
                        className="mt-1 text-xs font-semibold text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white underline cursor-pointer"
                      >
                        Afficher ce QR seul en grand
                      </button>
                    </div>

                    <div
                      data-testid="projector-qr-hub-card"
                      className="flex flex-col items-center text-center"
                    >
                      <div className="rounded-2xl border-2 border-blue-500/40 bg-white p-5 sm:p-6 shadow-sm">
                        <img
                          src={session.qrDataUrl}
                          alt="QR Code vidéoprojecteur"
                          className="w-48 h-48 sm:w-52 sm:h-52 object-contain"
                        />
                      </div>
                      <span className="mt-3 text-sm font-bold text-blue-700 dark:text-blue-400">
                        2. Ouvrir le Hub ClassMesh
                      </span>
                      <button
                        type="button"
                        onClick={() => setProjectorQrFocus('hub')}
                        className="mt-1 text-xs font-semibold text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white underline cursor-pointer"
                      >
                        Afficher ce QR seul en grand
                      </button>
                    </div>
                  </div>
                ) : projectorQrFocus === 'wifi' ? (
                  <div
                    data-testid="projector-qr-wifi-solo"
                    className="flex flex-col items-center justify-center py-4 text-center"
                  >
                    <div className="rounded-3xl border-2 border-emerald-500/50 bg-white p-6 sm:p-8 shadow-sm">
                      <img
                        src={hotspot.wifiQrDataUrl}
                        alt={`QR Code Wi-Fi ${hotspot.ssid}`}
                        className="w-60 h-60 sm:w-72 sm:h-72 object-contain"
                      />
                    </div>
                    <span className="mt-4 text-base sm:text-lg font-bold text-emerald-700 dark:text-emerald-400 break-all">
                      1. Wi-Fi : {hotspot.ssid}
                    </span>
                    <button
                      type="button"
                      onClick={() => setProjectorQrFocus('hub')}
                      className="mt-3 rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-xs sm:text-sm font-semibold text-white transition-colors cursor-pointer"
                    >
                      Passer au QR suivant : 2. Ouvrir le Hub
                    </button>
                  </div>
                ) : (
                  <div
                    data-testid="projector-qr-hub-solo"
                    className="flex flex-col items-center justify-center py-4 text-center"
                  >
                    <div className="rounded-3xl border-2 border-blue-500/50 bg-white p-6 sm:p-8 shadow-sm">
                      <img
                        src={session.qrDataUrl}
                        alt="QR Code vidéoprojecteur"
                        className="w-60 h-60 sm:w-72 sm:h-72 object-contain"
                      />
                    </div>
                    <span className="mt-4 text-base sm:text-lg font-bold text-blue-700 dark:text-blue-400">
                      2. Ouvrir le Hub ClassMesh
                    </span>
                    <button
                      type="button"
                      onClick={() => setProjectorQrFocus('wifi')}
                      className="mt-3 rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs sm:text-sm font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                    >
                      Revenir au QR 1. Wi-Fi
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="mt-8 flex flex-wrap items-center justify-center gap-8">
                {hotspot?.wifiQrDataUrl && hotspot.ssid && (
                  <div className="flex flex-col items-center">
                    <div className="rounded-2xl border-2 border-slate-200 dark:border-slate-700 bg-white p-6">
                      <img
                        src={hotspot.wifiQrDataUrl}
                        alt={`QR Code Wi-Fi ${hotspot.ssid}`}
                        className="w-56 h-56 sm:w-64 sm:h-64 object-contain"
                      />
                    </div>
                    <span className="mt-3 text-sm font-bold text-slate-700 dark:text-slate-200 break-all text-center">
                      1. Wi-Fi : {hotspot.ssid}
                    </span>
                  </div>
                )}
                {session.qrDataUrl && (
                  <div className="flex flex-col items-center">
                    <div className="rounded-2xl border-2 border-slate-200 dark:border-slate-700 bg-white p-6">
                      <img
                        src={session.qrDataUrl}
                        alt="QR Code vidéoprojecteur"
                        className="w-56 h-56 sm:w-72 sm:h-72 object-contain"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </main>
  );
};
