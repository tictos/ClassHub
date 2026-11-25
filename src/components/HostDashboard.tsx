import React, { useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Globe,
  HardDrive,
  Lock,
  Maximize2,
  QrCode,
  Radio,
  RefreshCw,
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
} from '../types/mesh.ts';
import { formatBytes, formatPinDisplay } from '../utils/formatters.ts';
import { getCategoryLabel, getOSLabel } from '../utils/osDetect.ts';
import { HotspotAssistant } from './HotspotAssistant.tsx';
import { ResourceUploader } from './ResourceUploader.tsx';
import { SwarmVisualizer } from './SwarmVisualizer.tsx';

export type HostTabId = 'overview' | 'files' | 'swarm' | 'hotspot';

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
  onRefreshNetwork: (preferredIp?: string) => Promise<void>;
  onOpenOsHotspotSettings: () => Promise<string | null>;
  onGenerateWifiQr: (ssid: string, password: string) => Promise<void>;
  onPurgeSession: () => Promise<void>;
  onFileUploaded: (file: SharedFileMeta) => void;
  onDeleteFile: (fileId: string) => Promise<void>;
  isDark: boolean;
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
  onRefreshNetwork,
  onOpenOsHotspotSettings,
  onGenerateWifiQr,
  onPurgeSession,
  onFileUploaded,
  onDeleteFile,
  isDark,
}) => {
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [projectorModal, setProjectorModal] = useState(false);
  const [confirmPurge, setConfirmPurge] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [showWifiQrForm, setShowWifiQrForm] = useState(false);
  const [wifiSsid, setWifiSsid] = useState(hotspot?.ssid || '');
  const [wifiPassword, setWifiPassword] = useState(hotspot?.password || '');
  const [osSettingsNotice, setOsSettingsNotice] = useState<string | null>(null);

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

  const handleWifiQrSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!wifiSsid.trim()) return;
    setBusyAction('wifiqr');
    try {
      await onGenerateWifiQr(wifiSsid.trim(), wifiPassword);
      setShowWifiQrForm(false);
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
      <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h2
            id="host-shared-files-heading"
            className="text-base font-bold text-slate-950 dark:text-white"
          >
            Fichiers visibles sur le réseau ({files.length})
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Les étudiants connectés ne voient et ne téléchargent strictement que les fichiers listés ci-dessous.
          </p>
        </div>
      </div>

      {files.length === 0 ? (
        <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
          Aucun fichier publié pour l’instant. Déposez un fichier depuis votre ordinateur ci-dessus pour le rendre visible à la classe.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-xs font-semibold text-slate-600 dark:text-slate-400">
                <th className="px-6 py-3">Fichier</th>
                <th className="px-6 py-3">OS cible</th>
                <th className="px-6 py-3 text-right">Taille</th>
                <th className="px-6 py-3 text-right">Découpage P2P</th>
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
                      {getCategoryLabel(file.category)} · Publié par {file.uploadedBy}
                    </div>
                  </td>
                  <td className="px-6 py-3.5 text-slate-700 dark:text-slate-300">
                    {getOSLabel(file.targetOs)}
                  </td>
                  <td className="px-6 py-3.5 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200">
                    {formatBytes(file.size)}
                  </td>
                  <td className="px-6 py-3.5 text-right font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400">
                    {file.isChunkedP2P
                      ? `${file.totalChunks} chunks (${formatBytes(file.chunkSize)})`
                      : file.size > 500 * 1024 * 1024
                        ? 'Flux direct HTTP Range (gros fichier)'
                        : 'Flux direct HTTP'}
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
      )}
    </section>
  );

  return (
    <main className="mx-auto max-w-7xl px-4 sm:px-6 py-8 space-y-8">
      {activeTab === 'overview' && (
        <>
          {/* Automatic Network Sharing & Access Control Banner */}
          <section
            aria-labelledby="auto-share-heading"
            data-testid="host-auto-share-banner"
            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5"
          >
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex items-start gap-3.5">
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

                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2
                      id="auto-share-heading"
                      className="text-base font-bold text-slate-950 dark:text-white"
                    >
                      {openAccess
                        ? 'Partage réseau actif — Accès libre sans PIN'
                        : 'Partage réseau actif — Protégé par PIN Classe'}
                    </h2>
                    <span
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                        hotspot?.status === 'hotspot_active'
                          ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300'
                          : 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300'
                      }`}
                    >
                      <Globe className="w-3 h-3" aria-hidden="true" />
                      {hotspot?.status === 'hotspot_active'
                        ? `Hotspot Wi-Fi : ${hotspot.ssid}`
                        : hotspot?.status === 'manual_os_required'
                          ? 'LAN 0.0.0.0 · Hotspot OS manuel'
                          : 'LAN 0.0.0.0 partagé'}
                    </span>
                  </div>

                  <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300 max-w-3xl">
                    {hotspot?.message ||
                      'Le Hub est automatiquement accessible sur tout le réseau local. Les appareils connectés ne voient uniquement les fichiers publiés ci-dessous.'}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleToggleAccessMode()}
                  disabled={busyAction === 'access'}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60 ${
                    openAccess
                      ? 'border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-950/70 text-amber-900 dark:text-amber-200'
                      : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                  }`}
                >
                  {openAccess ? (
                    <>
                      <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                      Exiger le PIN Classe
                    </>
                  ) : (
                    <>
                      <Radio className="w-3.5 h-3.5" aria-hidden="true" />
                      Ouvrir l’accès sans PIN
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => setShowWifiQrForm((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-200 transition-colors whitespace-nowrap cursor-pointer"
                >
                  <QrCode className="w-3.5 h-3.5" aria-hidden="true" />
                  {hotspot?.wifiQrDataUrl ? 'Modifier QR Wi-Fi' : 'QR Code Wi-Fi'}
                </button>

                <button
                  type="button"
                  onClick={() => void handleNetworkRefresh()}
                  disabled={busyAction === 'network'}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-200 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${busyAction === 'network' ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  Actualiser l’IP
                </button>

                {hotspot?.canAutoToggle && (
                  <button
                    type="button"
                    onClick={() => void handleHotspotRetry()}
                    disabled={busyAction === 'hotspot'}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 px-3 py-2 text-xs font-semibold text-white transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60"
                  >
                    <Wifi className="w-3.5 h-3.5" aria-hidden="true" />
                    {hotspot.status === 'hotspot_active' ? 'Relancer le Wi-Fi autonome' : 'Créer le Wi-Fi sans box'}
                  </button>
                )}

                {hotspot?.canOpenOsSettings && (
                  <button
                    type="button"
                    onClick={() => void handleOpenOsSettings()}
                    disabled={busyAction === 'ossettings'}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-blue-300 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 hover:bg-blue-100 dark:hover:bg-blue-950/70 px-3 py-2 text-xs font-semibold text-blue-800 dark:text-blue-200 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60"
                  >
                    <Wifi className="w-3.5 h-3.5" aria-hidden="true" />
                    {hotspot.platform === 'darwin' ? 'Ouvrir Partage macOS' : 'Réglages Hotspot PC'}
                  </button>
                )}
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

            {diagnostic && !diagnostic.hasReachableLan && (
              <div
                data-testid="no-lan-warning"
                role="alert"
                className="mt-4 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-4 text-xs text-amber-950 dark:text-amber-200 space-y-2"
              >
                <div className="flex items-center gap-2 font-bold text-sm">
                  <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Créer un réseau Wi-Fi autonome depuis ce PC (sans box ni internet)</span>
                </div>
                <p className="leading-relaxed">
                  Le serveur fonctionne bien sur votre PC (<span className="font-mono">localhost:{diagnostic.port}</span>), mais votre carte Wi-Fi ne diffuse pas encore son propre point d’accès pour que les autres appareils puissent s’y connecter sans box.
                </p>
                <ol className="list-decimal list-inside space-y-1 text-amber-900 dark:text-amber-200/90">
                  <li>
                    <strong>Sur macOS (100 % hors-ligne, sans box) :</strong> coupez les <strong>données mobiles</strong> d’un smartphone, activez son <strong>Partage de connexion Wi-Fi</strong> et connectez ce Mac + les élèves dessus (0 Mo d’internet utilisé). Pour que le Mac diffuse lui-même le Wi-Fi (<span className="font-mono">192.168.2.1</span>), branchez d’abord un téléphone en <strong>USB</strong> avant d’activer <em>Partage Internet → Wi-Fi</em> (un Pont Thunderbolt sans câble n’émet pas de signal Wi-Fi sur macOS).
                  </li>
                  <li>
                    <strong>Sur Windows 10/11 &amp; Linux :</strong> cliquez sur <strong>Créer le Wi-Fi sans box</strong> pour diffuser directement un réseau Wi-Fi autonome depuis la carte Wi-Fi du PC (aucune box ni internet requis).
                  </li>
                  <li>
                    Dès qu’un réseau local est actif, l’adresse IP (<span className="font-mono">192.168.x.x</span> / <span className="font-mono">172.20.x.x</span> / <span className="font-mono">10.42.0.1</span>) et le QR Code se mettent à jour automatiquement.
                  </li>
                </ol>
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

          {/* Primary Host Connection & QR Block (Projector-Ready) */}
          <section
            aria-labelledby="host-hub-heading"
            className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch"
          >
            {/* Left: PINs + LAN URL */}
            <div className="lg:col-span-8 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 flex flex-col justify-between">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <h1
                    id="host-hub-heading"
                    className="text-2xl font-extrabold text-slate-950 dark:text-white"
                  >
                    {session.displayName}
                  </h1>
                  <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                    Adresse locale du Hub :{' '}
                    <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                      {joinUrl ? joinUrl.replace(/\/\?join=.*$/, '') : diagnostic?.hubUrl}
                    </span>
                  </p>
                  {diagnostic && diagnostic.interfaces.length > 1 && (
                    <div className="mt-2 flex items-center gap-2">
                      <label
                        htmlFor="host-interface-select"
                        className="text-xs font-medium text-slate-500 dark:text-slate-400"
                      >
                        Interface réseau :
                      </label>
                      <select
                        id="host-interface-select"
                        onChange={(e) => void handleNetworkRefresh(e.target.value)}
                        defaultValue={diagnostic.primaryIp}
                        className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs font-mono text-slate-800 dark:text-slate-200"
                      >
                        {diagnostic.interfaces.map((iface) => (
                          <option key={`${iface.name}-${iface.address}`} value={iface.address}>
                            {iface.name} — {iface.address} ({iface.kind})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setProjectorModal(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
                    Mode Vidéoprojecteur
                  </button>
                  <button
                    type="button"
                    onClick={handleRegenerate}
                    disabled={busyAction === 'pins'}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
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
                    className="mt-2 text-4xl font-extrabold font-mono tracking-wider text-slate-950 dark:text-white tabular-nums"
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
                    className="mt-2 text-4xl font-extrabold font-mono tracking-wider text-slate-950 dark:text-white tabular-nums"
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
            <div className="lg:col-span-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 flex flex-col items-center justify-center text-center">
              {session.qrDataUrl ? (
                <div className="rounded-xl bg-white p-3 border border-slate-200">
                  <img
                    src={session.qrDataUrl}
                    alt="QR Code de connexion rapide au Hub ClassMesh"
                    className="w-44 h-44 object-contain"
                  />
                </div>
              ) : (
                <div className="w-44 h-44 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-xs text-slate-500">
                  QR indisponible
                </div>
              )}
              <p className="mt-3 text-sm font-semibold text-slate-900 dark:text-slate-100">
                {openAccess
                  ? 'Scan direct — Accès instantané sans PIN'
                  : 'Scan direct Étudiant (PIN pré-rempli)'}
              </p>
              <p className="mt-1 text-xs font-mono text-slate-500 dark:text-slate-400 break-all">
                {joinUrl || diagnostic?.hubUrl}
              </p>
              {hotspot?.wifiQrDataUrl && hotspot.ssid && (
                <div className="mt-3 pt-3 border-t border-slate-200 dark:border-slate-800 w-full flex items-center justify-center gap-3 text-left">
                  <img
                    src={hotspot.wifiQrDataUrl}
                    alt={`QR Code Wi-Fi ${hotspot.ssid}`}
                    className="w-16 h-16 rounded-lg border border-slate-200 bg-white p-1 shrink-0"
                  />
                  <div className="min-w-0 text-xs">
                    <div className="font-semibold text-slate-900 dark:text-white truncate">
                      Wi-Fi : {hotspot.ssid}
                    </div>
                    {hotspot.password && (
                      <div className="font-mono text-slate-500 dark:text-slate-400 truncate">
                        Clé : {hotspot.password}
                      </div>
                    )}
                    <div className="text-[11px] text-emerald-700 dark:text-emerald-400">
                      Scanner d’abord pour le Wi-Fi
                    </div>
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* Direct Host File Upload (Strict Network Vault Isolation) */}
          <ResourceUploader
            token={session.token}
            inputId="host-overview-file-input"
            heading="Partager des fichiers depuis votre ordinateur"
            subtitle="Les étudiants ne voient uniquement les fichiers que vous déposez ici sur le réseau — aucun accès aux autres dossiers de votre PC."
            onFileUploaded={onFileUploaded}
          />

          {renderPublishedFilesTable()}

          {/* Wi-Fi Hardware Diagnostic Banner */}
          {diagnostic && (
            <section
              aria-labelledby="wifi-diag-heading"
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6"
            >
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="flex items-start gap-3.5">
                  <div
                    className={`mt-0.5 rounded-lg p-2.5 shrink-0 ${
                      diagnostic.p2pReinforced
                        ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-400'
                        : 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-400'
                    }`}
                  >
                    <Wifi className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div>
                    <h2
                      id="wifi-diag-heading"
                      className="text-base font-bold text-slate-950 dark:text-white"
                    >
                      {diagnostic.headline}
                    </h2>
                    <p className="mt-1 text-sm text-slate-600 dark:text-slate-300 max-w-3xl">
                      {diagnostic.recommendation}
                    </p>
                    {diagnostic.interfaces.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                        {diagnostic.interfaces.slice(0, 3).map((iface) => (
                          <span key={`${iface.name}-${iface.address}`}>
                            {iface.name} ({iface.address}) · ~{iface.estimatedMbps} Mbps
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => onChangeTab('hotspot')}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 px-4 py-2.5 text-xs font-semibold text-slate-900 dark:text-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Ouvrir l’Assistant Hotspot (3 étapes)
                </button>
              </div>
            </section>
          )}

          {/* Swarm KPI + Visualizer Preview */}
          <SwarmVisualizer telemetry={telemetry} isDark={isDark} />

          {/* Storage Space & Session Purge Control */}
          <section
            aria-labelledby="storage-heading"
            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6"
          >
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
              <div className="flex-1">
                <div className="flex items-center gap-2">
                  <HardDrive className="w-4 h-4 text-slate-600 dark:text-slate-400" aria-hidden="true" />
                  <h2
                    id="storage-heading"
                    className="text-base font-bold text-slate-950 dark:text-white"
                  >
                    Espace disque temporaire de la session
                  </h2>
                </div>
                <p className="mt-1 text-sm text-slate-600 dark:text-slate-400 tabular-nums">
                  {formatBytes(telemetry.diskUsedBytes)} utilisés sur {formatBytes(telemetry.diskLimitBytes)} ({files.length} fichier(s) partagé(s))
                </p>
                <div className="mt-3 h-2.5 w-full max-w-xl rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-blue-600 transition-all duration-200"
                    style={{ width: `${Math.max(diskPercent, files.length > 0 ? 3 : 0)}%` }}
                  />
                </div>
                {files.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                    {files.slice(0, 4).map((f) => (
                      <span key={f.id}>
                        {f.name} ({getOSLabel(f.targetOs)} · {formatBytes(f.size)})
                      </span>
                    ))}
                    {files.length > 4 && <span>+{files.length - 4} autre(s)</span>}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3 shrink-0">
                {!confirmPurge ? (
                  <button
                    type="button"
                    onClick={() => setConfirmPurge(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 hover:bg-red-100 dark:hover:bg-red-950/70 px-4 py-2.5 text-xs font-semibold text-red-700 dark:text-red-300 transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    Purger la session
                  </button>
                ) : (
                  <div className="flex items-center gap-2 rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/60 px-3 py-2">
                    <span className="text-xs font-semibold text-red-800 dark:text-red-200">
                      Supprimer tous les fichiers ?
                    </span>
                    <button
                      type="button"
                      onClick={handleConfirmPurge}
                      disabled={busyAction === 'purge'}
                      className="rounded-md bg-red-600 hover:bg-red-700 px-3 py-1 text-xs font-semibold text-white cursor-pointer"
                    >
                      Confirmer la purge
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
              Fichiers partagés sur le réseau
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              Ajoutez des fichiers depuis votre ordinateur. Ils sont isolés dans un espace temporaire et immédiatement distribués en P2P à la classe.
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
        <section className="space-y-4">
          <div>
            <h1 className="text-2xl font-extrabold text-slate-950 dark:text-white">
              Monitoring de l’essaim P2P
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              Suivi en direct du volume servi par votre PC par rapport au volume redistribué entre étudiants en WebRTC.
            </p>
          </div>
          <SwarmVisualizer telemetry={telemetry} isDark={isDark} />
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
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/95 p-6"
          role="dialog"
          aria-modal="true"
          aria-labelledby="projector-modal-title"
        >
          <div className="relative w-full max-w-4xl rounded-2xl bg-white p-8 sm:p-12 text-slate-950 shadow-2xl">
            <button
              type="button"
              onClick={() => setProjectorModal(false)}
              aria-label="Fermer le mode vidéoprojecteur"
              className="absolute right-6 top-6 rounded-lg border border-slate-300 p-2 text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>

            <h2 id="projector-modal-title" className="text-3xl font-extrabold tracking-tight">
              Rejoindre ClassMesh P2P
            </h2>
            <p className="mt-2 text-lg text-slate-600">
              1. Connectez-vous au Wi-Fi de la salle · 2. Scannez le QR Code ou ouvrez l’adresse ci-dessous
            </p>

            <div className="mt-8 grid grid-cols-1 md:grid-cols-2 gap-8 items-center">
              <div className="space-y-6">
                <div>
                  <div className="text-sm font-semibold text-slate-500">Adresse locale</div>
                  <div className="mt-1 text-2xl sm:text-3xl font-mono font-bold text-blue-700 break-all">
                    {diagnostic?.hubUrl || joinUrl}
                  </div>
                </div>

                <div className="rounded-xl border-2 border-emerald-600 bg-emerald-50 p-5">
                  <div className="text-sm font-bold text-emerald-900">
                    {openAccess ? 'Accès libre activé (sans PIN)' : 'PIN Classe (Étudiants)'}
                  </div>
                  {openAccess ? (
                    <div className="mt-1 text-xl sm:text-2xl font-bold text-slate-950">
                      Scannez le QR Code ou ouvrez l’adresse pour télécharger directement.
                    </div>
                  ) : (
                    <div className="mt-1 text-5xl sm:text-6xl font-mono font-extrabold tracking-widest text-slate-950 tabular-nums">
                      {session.classPin ? formatPinDisplay(session.classPin) : '------'}
                    </div>
                  )}
                </div>

                <div className="text-sm text-slate-600">
                  PIN Professeur :{' '}
                  <strong className="font-mono text-base text-slate-950 tabular-nums">
                    {session.teacherPin ? formatPinDisplay(session.teacherPin) : '------'}
                  </strong>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-center gap-6">
                {hotspot?.wifiQrDataUrl && hotspot.ssid && (
                  <div className="flex flex-col items-center">
                    <img
                      src={hotspot.wifiQrDataUrl}
                      alt={`QR Code Wi-Fi ${hotspot.ssid}`}
                      className="w-52 h-52 object-contain border-2 border-slate-200 rounded-2xl p-2 bg-white"
                    />
                    <span className="mt-2 text-xs font-bold text-slate-700">
                      1. Wi-Fi : {hotspot.ssid}
                    </span>
                  </div>
                )}
                {session.qrDataUrl && (
                  <div className="flex flex-col items-center">
                    <img
                      src={session.qrDataUrl}
                      alt="QR Code vidéoprojecteur"
                      className={`${
                        hotspot?.wifiQrDataUrl ? 'w-52 h-52' : 'w-72 h-72'
                      } object-contain border-2 border-slate-200 rounded-2xl p-3 bg-white`}
                    />
                    {hotspot?.wifiQrDataUrl && (
                      <span className="mt-2 text-xs font-bold text-blue-700">
                        2. Ouvrir le Hub
                      </span>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </main>
  );
};
