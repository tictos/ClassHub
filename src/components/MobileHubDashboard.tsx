import React, { useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Edit3,
  FileArchive,
  KeyRound,
  Link2,
  Lock,
  LockOpen,
  Maximize2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  Users,
  Wifi,
  X,
} from 'lucide-react';
import { formatBytes } from '../utils/formatters.ts';
import {
  collectSecondaryRelayUrls,
  formatAndroidRelayUrlOrPending,
  type AndroidRelayServerStatus,
} from '../utils/localOnlyHotspot.ts';
import type { MobileHubNetworkMode, MobileHubSessionState } from '../utils/mobileHub.ts';

interface MobileHubDashboardProps {
  hubState: MobileHubSessionState;
  status: (AndroidRelayServerStatus & { urlQrDataUrl: string | null }) | null;
  busy?: boolean;
  errorMessage?: string | null;
  onPickFiles: () => Promise<void>;
  onRemoveFile: (fileId: string) => Promise<void>;
  onClearAllFiles: () => Promise<void>;
  onRenameHub: (nextName: string) => Promise<void>;
  onTogglePinProtection: (enabled: boolean) => Promise<void>;
  onRegeneratePin: () => Promise<void>;
  onSwitchNetworkMode: (nextMode: MobileHubNetworkMode) => Promise<void>;
  onStopHub: () => Promise<void>;
}

export const MobileHubDashboard: React.FC<MobileHubDashboardProps> = ({
  hubState,
  status,
  busy = false,
  errorMessage = null,
  onPickFiles,
  onRemoveFile,
  onClearAllFiles,
  onRenameHub,
  onTogglePinProtection,
  onRegeneratePin,
  onSwitchNetworkMode,
  onStopHub,
}) => {
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(hubState.hubName);
  const [copiedField, setCopiedField] = useState<'url' | 'pass' | 'pin' | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [fullscreenQr, setFullscreenQr] = useState(false);

  const files = status?.files ?? [];
  const connectedClients = status?.connectedClientsCount ?? 0;
  const totalDownloads = status?.totalDownloads ?? 0;
  const totalBytesServed = status?.totalBytesServed ?? 0;
  const secondaryUrls = collectSecondaryRelayUrls(status?.url, status?.candidateUrls);

  const handleCopy = async (value: string, field: 'url' | 'pass' | 'pin') => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      window.setTimeout(() => {
        setCopiedField((prev) => (prev === field ? null : prev));
      }, 1800);
    } catch {
      // Clipboard may be restricted in some WebViews
    }
  };

  const handleSaveName = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = nameDraft.trim();
    if (cleaned) {
      await onRenameHub(cleaned);
    }
    setEditingName(false);
  };

  return (
    <main className="mx-auto max-w-5xl px-4 sm:px-6 py-5 sm:py-8 space-y-5 pb-12">
      {/* Top Hub Header & Live Counters */}
      <section className="rounded-2xl border cm-card-blue p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100/90 dark:bg-[#0e4a38] border border-emerald-300/70 dark:border-[#1f8a66] px-2.5 py-0.5 text-[11px] font-bold text-emerald-800 dark:text-[#5eead4]">
                <Smartphone className="w-3 h-3" aria-hidden="true" />
                Hub Mobile actif
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-100/80 dark:bg-[#142c5c] border border-blue-200 dark:border-[#2a4e93] px-2.5 py-0.5 text-[11px] font-semibold text-blue-800 dark:text-[#8eb9ff]">
                <Wifi className="w-3 h-3" aria-hidden="true" />
                {hubState.mode === 'ephemeral_wifi' ? 'Wi-Fi éphémère' : 'Même Wi-Fi'}
              </span>
            </div>

            {editingName ? (
              <form onSubmit={handleSaveName} className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  maxLength={48}
                  autoFocus
                  aria-label="Nom de la salle"
                  className="flex-1 min-w-[180px] rounded-xl border cm-inset px-3 py-2 text-base font-bold text-slate-950 dark:text-white focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/25"
                />
                <button
                  type="submit"
                  className="rounded-xl bg-blue-600 hover:bg-blue-500 px-3.5 py-2 text-xs font-bold text-white cursor-pointer"
                >
                  Enregistrer
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setNameDraft(hubState.hubName);
                    setEditingName(false);
                  }}
                  className="rounded-xl border border-slate-300 dark:border-[#2c4575] px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  Annuler
                </button>
              </form>
            ) : (
              <div className="flex items-center gap-2 min-w-0">
                <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-950 dark:text-white truncate">
                  {hubState.hubName}
                </h1>
                <button
                  type="button"
                  onClick={() => {
                    setNameDraft(hubState.hubName);
                    setEditingName(true);
                  }}
                  aria-label="Renommer le Hub"
                  className="rounded-lg p-1.5 text-slate-500 dark:text-[#8fa3c7] hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-[#1a3466] transition-colors cursor-pointer shrink-0"
                >
                  <Edit3 className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
            )}

            <p className="text-xs sm:text-sm text-slate-600 dark:text-[#9cb0d4] font-mono break-all">
              {formatAndroidRelayUrlOrPending(status)}
            </p>
          </div>

          <button
            type="button"
            data-testid="mobile-hub-stop-btn"
            disabled={busy}
            onClick={() => void onStopHub()}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-red-600 hover:bg-red-500 disabled:opacity-60 px-4 py-2.5 text-xs sm:text-sm font-bold text-white transition-colors cursor-pointer shrink-0 min-h-[42px] w-full sm:w-auto"
          >
            <X className="w-4 h-4" aria-hidden="true" />
            Arrêter le Hub
          </button>
        </div>

        {/* 4 Live Counters */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-3">
          <div className="rounded-xl border cm-inset px-3.5 py-3">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 dark:text-[#8fa3c7]">
              <Users className="w-3.5 h-3.5 text-blue-600 dark:text-[#6ea8ff]" aria-hidden="true" />
              Appareils vus
            </div>
            <div className="mt-1 text-xl font-extrabold text-slate-950 dark:text-white tabular-nums">
              {connectedClients}
            </div>
          </div>

          <div className="rounded-xl border cm-inset px-3.5 py-3">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 dark:text-[#8fa3c7]">
              <FileArchive className="w-3.5 h-3.5 text-amber-600 dark:text-[#fbbf24]" aria-hidden="true" />
              Fichiers
            </div>
            <div className="mt-1 text-xl font-extrabold text-slate-950 dark:text-white tabular-nums">
              {files.length}
            </div>
          </div>

          <div className="rounded-xl border cm-inset px-3.5 py-3">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 dark:text-[#8fa3c7]">
              <Download className="w-3.5 h-3.5 text-emerald-600 dark:text-[#34d399]" aria-hidden="true" />
              Téléchargements
            </div>
            <div className="mt-1 text-xl font-extrabold text-slate-950 dark:text-white tabular-nums">
              {totalDownloads}
            </div>
          </div>

          <div className="rounded-xl border cm-inset px-3.5 py-3">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 dark:text-[#8fa3c7]">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-[#34d399]" aria-hidden="true" />
              Volume diffusé
            </div>
            <div className="mt-1 text-xl font-extrabold text-slate-950 dark:text-white tabular-nums">
              {formatBytes(totalBytesServed)}
            </div>
          </div>
        </div>
      </section>

      {errorMessage && (
        <div
          role="alert"
          className="rounded-xl border border-red-300 dark:border-red-800/80 bg-red-50 dark:bg-red-950/50 px-4 py-3 text-xs sm:text-sm font-medium text-red-800 dark:text-red-200"
        >
          {errorMessage}
        </div>
      )}

      {/* Connection, Network Mode & PIN Security */}
      <section className="rounded-2xl border cm-card-emerald p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-base sm:text-lg font-extrabold text-slate-950 dark:text-white">
              Connexion des appareils
            </h2>
            <p className="text-xs text-slate-600 dark:text-[#b2d8c9]">
              Les appareils connectés reçoivent automatiquement vos nouveaux fichiers sans se reconnecter.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="mobile-hub-fullscreen-qr-btn"
              disabled={!status?.urlQrDataUrl}
              onClick={() => setFullscreenQr(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/50 dark:border-[#1f9d6d] bg-white/80 dark:bg-[#093326] hover:bg-emerald-50 dark:hover:bg-[#0e4433] disabled:opacity-50 px-3 py-2 text-xs font-bold text-emerald-800 dark:text-[#5eead4] cursor-pointer"
            >
              <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
              Agrandir le QR
            </button>
          </div>
        </div>

        {/* Network Mode Switch + PIN Control */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="rounded-xl border cm-inset p-3.5 space-y-2.5">
            <div className="text-xs font-bold text-slate-900 dark:text-white">
              Réseau utilisé
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void onSwitchNetworkMode('same_wifi')}
                className={`rounded-lg border px-2.5 py-2 text-[11px] font-bold transition-colors cursor-pointer disabled:opacity-60 ${
                  hubState.mode === 'same_wifi'
                    ? 'border-emerald-500 bg-emerald-50 dark:bg-[#0b3b2c] text-emerald-800 dark:text-[#5eead4]'
                    : 'border-slate-300 dark:border-[#2a4370] text-slate-600 dark:text-[#9cb0d4] hover:border-slate-400'
                }`}
              >
                Même Wi-Fi
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void onSwitchNetworkMode('ephemeral_wifi')}
                className={`rounded-lg border px-2.5 py-2 text-[11px] font-bold transition-colors cursor-pointer disabled:opacity-60 ${
                  hubState.mode === 'ephemeral_wifi'
                    ? 'border-blue-500 bg-blue-50 dark:bg-[#102958] text-blue-800 dark:text-[#8eb9ff]'
                    : 'border-slate-300 dark:border-[#2a4370] text-slate-600 dark:text-[#9cb0d4] hover:border-slate-400'
                }`}
              >
                Wi-Fi éphémère
              </button>
            </div>
          </div>

          <div className="rounded-xl border cm-inset p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-white">
                {hubState.pin ? (
                  <Lock className="w-3.5 h-3.5 text-amber-600 dark:text-[#fbbf24]" aria-hidden="true" />
                ) : (
                  <LockOpen className="w-3.5 h-3.5 text-emerald-600 dark:text-[#34d399]" aria-hidden="true" />
                )}
                {hubState.pin ? 'Protection par PIN active' : 'Accès libre sans PIN'}
              </span>
              <button
                type="button"
                data-testid="mobile-hub-toggle-pin-btn"
                disabled={busy}
                onClick={() => void onTogglePinProtection(!hubState.pin)}
                className="rounded-lg border border-slate-300 dark:border-[#2c4575] px-2.5 py-1 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#163063] whitespace-nowrap shrink-0 cursor-pointer"
              >
                {hubState.pin ? 'Retirer PIN' : 'Exiger un PIN'}
              </button>
            </div>

            {hubState.pin && (
              <div className="flex flex-wrap items-center gap-2">
                <span
                  data-testid="mobile-hub-pin-value"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-100/90 dark:bg-[#2f2009] border border-amber-300 dark:border-[#8f5805] px-3 py-1.5 font-mono text-base font-extrabold tracking-[0.2em] text-amber-950 dark:text-[#fbbf24] tabular-nums"
                >
                  <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                  {hubState.pin}
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopy(hubState.pin || '', 'pin')}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-[#2c4575] px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  {copiedField === 'pin' ? (
                    <Check className="w-3 h-3 text-emerald-500" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3 h-3" aria-hidden="true" />
                  )}
                  {copiedField === 'pin' ? 'Copié' : 'Copier'}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void onRegeneratePin()}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-[#2c4575] px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" aria-hidden="true" />
                  Nouveau
                </button>
              </div>
            )}
          </div>
        </div>

        {/* QR Code Cards */}
        <div
          className={`grid grid-cols-1 ${
            hubState.mode === 'ephemeral_wifi' && hubState.ssid ? 'sm:grid-cols-2' : ''
          } gap-4`}
        >
          {hubState.mode === 'ephemeral_wifi' && hubState.ssid && (
            <div className="rounded-xl border cm-inset p-4 flex items-start gap-3.5">
              {hubState.wifiQrDataUrl && (
                <img
                  src={hubState.wifiQrDataUrl}
                  alt={`QR Code Wi-Fi ${hubState.ssid}`}
                  className="w-24 h-24 rounded-lg border border-slate-200 bg-white p-1 shrink-0"
                />
              )}
              <div className="min-w-0 flex-1 space-y-1.5 text-xs">
                <div className="font-bold text-emerald-700 dark:text-[#34d399]">
                  1. Wi-Fi éphémère
                </div>
                <div className="font-bold text-slate-950 dark:text-white break-all">
                  {hubState.ssid}
                </div>
                {hubState.password && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-slate-700 dark:text-[#d8f3e9] break-all">
                      {hubState.password}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopy(hubState.password || '', 'pass')}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-[#2a4a40] px-1.5 py-0.5 text-[11px] font-medium text-slate-600 dark:text-slate-200 cursor-pointer"
                    >
                      {copiedField === 'pass' ? (
                        <Check className="w-3 h-3 text-emerald-500" aria-hidden="true" />
                      ) : (
                        <Copy className="w-3 h-3" aria-hidden="true" />
                      )}
                      {copiedField === 'pass' ? 'Copié' : 'Copier'}
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="rounded-xl border cm-inset p-4 flex flex-col items-center text-center sm:flex-row sm:items-start sm:text-left gap-3.5">
            {status?.urlQrDataUrl && (
              <img
                src={status.urlQrDataUrl}
                alt={`QR Code d’accès ${status.url}`}
                className="w-28 h-28 sm:w-24 sm:h-24 rounded-lg border border-slate-200 bg-white p-1 shrink-0"
              />
            )}
            <div className="min-w-0 flex-1 space-y-1.5 text-xs flex flex-col items-center sm:items-start">
              <div className="inline-flex items-center gap-1 font-bold text-blue-700 dark:text-[#6ea8ff]">
                <Link2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {hubState.mode === 'ephemeral_wifi' && hubState.ssid
                    ? '2. Lien du Hub'
                    : 'Lien direct du Hub'}
                </span>
              </div>
              <div className="font-mono text-[12px] font-bold text-slate-950 dark:text-[#34d399] break-words">
                {formatAndroidRelayUrlOrPending(status)}
              </div>
              {status?.url && (
                <button
                  type="button"
                  onClick={() => void handleCopy(status.url, 'url')}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-[#2c4575] px-2.5 py-1 text-[11px] font-semibold text-slate-700 dark:text-slate-200 whitespace-nowrap cursor-pointer"
                >
                  {copiedField === 'url' ? (
                    <Check className="w-3 h-3 text-emerald-500" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3 h-3" aria-hidden="true" />
                  )}
                  {copiedField === 'url' ? 'Lien copié' : 'Copier le lien'}
                </button>
              )}
              {secondaryUrls.length > 0 && (
                <div className="text-[11px] text-slate-500 dark:text-[#8fa3c7] break-all">
                  Autre adresse : <span className="font-mono">{secondaryUrls.join(' · ')}</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Shared Files Section */}
      <section className="rounded-2xl border cm-card-amber p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-base sm:text-lg font-extrabold text-slate-950 dark:text-white">
              Fichiers partagés ({files.length})
            </h2>
            <p className="text-xs text-slate-600 dark:text-[#e3c9a6]">
              Aucune limite artificielle de taille : vos fichiers sont diffusés directement depuis le stockage du téléphone.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {files.length > 0 && !confirmClear && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmClear(true)}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-400/60 dark:border-red-800/80 px-3 py-2 text-xs font-semibold text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer min-h-[40px]"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                Tout retirer
              </button>
            )}
            {confirmClear && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    setConfirmClear(false);
                    await onClearAllFiles();
                  }}
                  className="rounded-xl bg-red-600 hover:bg-red-500 px-3 py-2 text-xs font-bold text-white cursor-pointer min-h-[40px]"
                >
                  Confirmer
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className="rounded-xl border border-slate-300 dark:border-[#3c4f75] px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer min-h-[40px]"
                >
                  Annuler
                </button>
              </div>
            )}
            <button
              type="button"
              data-testid="mobile-hub-add-files-btn"
              disabled={busy}
              onClick={() => void onPickFiles()}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#e88c0d] hover:bg-[#f59e0b] disabled:opacity-60 px-4 py-2.5 text-xs sm:text-sm font-bold text-[#140b02] transition-colors cursor-pointer min-h-[42px] w-full sm:w-auto"
            >
              <Plus className="w-4 h-4 stroke-[2.5]" aria-hidden="true" />
              {busy ? 'Préparation…' : 'Ajouter des fichiers'}
            </button>
          </div>
        </div>

        {files.length === 0 ? (
          <div className="rounded-xl border border-dashed border-amber-400/60 dark:border-[#7a4d09] bg-amber-50/40 dark:bg-[#1a1307]/60 p-6 text-center text-xs sm:text-sm text-slate-700 dark:text-[#e3c9a6]">
            Aucun fichier publié pour le moment. Appuyez sur <strong>Ajouter des fichiers</strong> pour diffuser cours, vidéos, logiciels ou archives de toute taille.
          </div>
        ) : (
          <ul className="space-y-2.5">
            {files.map((file) => (
              <li
                key={file.id}
                className="flex items-center justify-between gap-3 rounded-xl border cm-inset px-3.5 py-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-bold text-slate-950 dark:text-white [overflow-wrap:anywhere]">
                    {file.name}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 dark:text-[#9cb0d4] tabular-nums">
                    <span className="font-mono">{formatBytes(file.size)}</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {file.downloadsCount ?? 0} téléchargement{(file.downloadsCount ?? 0) > 1 ? 's' : ''}
                    </span>
                    {file.sha256 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono">SHA-256 : {file.sha256.slice(0, 10)}</span>
                      </>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void onRemoveFile(file.id)}
                  aria-label={`Retirer ${file.name}`}
                  className="inline-flex items-center justify-center rounded-lg p-2 text-slate-500 dark:text-slate-300 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors cursor-pointer shrink-0"
                >
                  <Trash2 className="w-4 h-4" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Fullscreen QR Overlay */}
      {fullscreenQr && status?.urlQrDataUrl && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="QR Code du Hub en plein écran"
          className="fixed inset-0 z-50 bg-[#050b18]/95 backdrop-blur-sm flex flex-col items-center justify-center p-6 gap-5"
        >
          <button
            type="button"
            onClick={() => setFullscreenQr(false)}
            aria-label="Fermer le plein écran"
            className="absolute top-4 right-4 rounded-xl border border-slate-600 bg-slate-900/90 p-2.5 text-white hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>

          <div className="text-center space-y-1">
            <div className="text-xs font-bold uppercase tracking-wider text-[#34d399]">
              {hubState.mode === 'ephemeral_wifi' ? 'Wi-Fi éphémère' : 'Même Wi-Fi'}
            </div>
            <h2 className="text-2xl font-extrabold text-white">{hubState.hubName}</h2>
          </div>

          <div className="rounded-3xl bg-white p-5 shadow-2xl">
            <img
              src={status.urlQrDataUrl}
              alt={`QR Code du Hub ${hubState.hubName}`}
              className="w-64 h-64 sm:w-80 sm:h-80"
            />
          </div>

          <div className="text-center space-y-2">
            <div className="font-mono text-base sm:text-lg font-bold text-[#34d399] break-all">
              {status.url}
            </div>
            {hubState.pin && (
              <div className="inline-flex items-center gap-2 rounded-xl bg-[#2f2009] border border-[#8f5805] px-4 py-1.5 font-mono text-lg font-extrabold tracking-[0.2em] text-[#fbbf24]">
                PIN : {hubState.pin}
              </div>
            )}
          </div>
        </div>
      )}
    </main>
  );
};
