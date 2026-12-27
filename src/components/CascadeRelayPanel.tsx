import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  GitBranch,
  Radio,
  ShieldCheck,
  Square,
  Users,
  Wifi,
} from 'lucide-react';
import type { SharedFileMeta, TransferProgressState } from '../types/mesh.ts';
import {
  computeCascadeWavePlan,
  isTransferRelayReady,
  type RelayNetworkMode,
} from '../utils/cascadeRelay.ts';

export interface ActiveAndroidRelayInfo {
  mode?: RelayNetworkMode;
  ssid: string | null;
  password: string | null;
  wifiQrDataUrl: string | null;
  relayUrl: string;
  urlQrDataUrl: string | null;
  filesCount: number;
  wave: number;
}

export interface RelayActivationResult {
  status: 'switched_to_relay_host' | 'android_relay_active' | 'needs_local_app' | 'error';
  message: string;
  androidRelay?: ActiveAndroidRelayInfo;
}

interface CascadeRelayPanelProps {
  mode: 'host' | 'student';
  isNativeApp?: boolean;
  files?: SharedFileMeta[];
  transfers?: Record<string, TransferProgressState>;
  activeRelayWave?: number;
  activeAndroidRelay?: ActiveAndroidRelayInfo | null;
  onActivateRelay?: (
    readyFiles: SharedFileMeta[],
    relayMode: RelayNetworkMode
  ) => Promise<RelayActivationResult>;
  onStopAndroidRelay?: () => Promise<void>;
  onOpenDownloads?: () => void;
  dynamicDownloadLabel?: string;
}

const CLASS_SIZE_PRESETS = [16, 25, 30, 40, 50];

export const CascadeRelayPanel: React.FC<CascadeRelayPanelProps> = ({
  mode,
  isNativeApp = false,
  files = [],
  transfers = {},
  activeRelayWave,
  activeAndroidRelay = null,
  onActivateRelay,
  onStopAndroidRelay,
  onOpenDownloads,
  dynamicDownloadLabel = 'Télécharger l’app compatible',
}) => {
  const [classSize, setClassSize] = useState<number>(30);
  const [relayMode, setRelayMode] = useState<RelayNetworkMode>('same_wifi');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<RelayActivationResult | null>(null);

  const plan = useMemo(() => computeCascadeWavePlan(classSize, 8), [classSize]);

  const readyFiles = useMemo(
    () => files.filter((file) => isTransferRelayReady(file, transfers[file.id])),
    [files, transfers]
  );

  const handleActivateClick = async () => {
    if (!onActivateRelay || readyFiles.length === 0) return;
    setBusy(true);
    setFeedback(null);
    try {
      const result = await onActivateRelay(readyFiles, relayMode);
      setFeedback(result);
    } catch (err) {
      setFeedback({
        status: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Impossible de démarrer le mode Hub Relais.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleStopClick = async () => {
    if (!onStopAndroidRelay) return;
    setBusy(true);
    try {
      await onStopAndroidRelay();
      setFeedback(null);
    } finally {
      setBusy(false);
    }
  };

  if (mode === 'host') {
    return (
      <section
        aria-labelledby="cascade-host-heading"
        data-testid="cascade-wave-planner"
        className="rounded-2xl border cm-card-slate p-5 sm:p-6 space-y-4"
      >
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <div className="mt-0.5 rounded-xl bg-emerald-50 dark:bg-[#0b3b2c] p-2.5 text-emerald-700 dark:text-[#34d399] shrink-0">
              <GitBranch className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  id="cascade-host-heading"
                  className="text-base font-bold text-slate-950 dark:text-white"
                >
                  Relais multi-vagues
                </h2>
                {activeRelayWave && activeRelayWave >= 2 && (
                  <span className="text-xs font-semibold text-emerald-700 dark:text-[#34d399]">
                    · Vague {activeRelayWave}
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs text-slate-500 dark:text-[#9cb0d4] max-w-xl">
                Pour couvrir plus de 8 appareils, les élèves déjà servis peuvent relayer les fichiers en Vague 2.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <span className="text-xs font-medium text-slate-500 dark:text-[#9cb0d4] mr-1 flex items-center gap-1">
              <Users className="w-3.5 h-3.5" aria-hidden="true" />
              Classe :
            </span>
            {CLASS_SIZE_PRESETS.map((size) => (
              <button
                key={size}
                type="button"
                onClick={() => setClassSize(size)}
                className={`rounded-lg px-2.5 py-1 text-xs font-mono font-semibold transition-colors cursor-pointer ${
                  classSize === size
                    ? 'bg-blue-600 text-white'
                    : 'border cm-inset text-slate-700 dark:text-[#cbd7ee] hover:border-slate-400 dark:hover:border-[#3c598c]'
                }`}
              >
                {size}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {plan.steps.map((step) => (
            <div
              key={step.wave}
              className="rounded-xl border cm-inset p-3.5"
            >
              <div className="flex items-center justify-between text-xs font-semibold">
                <span className="text-blue-700 dark:text-[#6ea8ff] font-mono">
                  Vague {step.wave}
                </span>
                <span className="text-slate-500 dark:text-[#9cb0d4] font-mono tabular-nums">
                  {step.activeHubs} Hub{step.activeHubs > 1 ? 's' : ''} actif{step.activeHubs > 1 ? 's' : ''}
                </span>
              </div>
              <div className="mt-1.5 text-sm font-bold text-slate-950 dark:text-white tabular-nums">
                +{step.newlyCovered} élève{step.newlyCovered > 1 ? 's' : ''} ({step.cumulativeCovered}/{plan.totalStudents})
              </div>
              <p className="mt-1 text-[11px] text-slate-600 dark:text-[#9cb0d4]">
                {step.wave === 1
                  ? 'Téléchargement depuis ce PC Hôte + essaim WebRTC.'
                  : `${step.activeHubs} élève(s) déjà servi(s) activent leur relais local.`}
              </p>
            </div>
          ))}

          {plan.steps.length < 3 && (
            <div className="rounded-xl border cm-card-emerald p-3.5 flex flex-col justify-center">
              <div className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-800 dark:text-[#34d399]">
                <ShieldCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{plan.wavesNeeded} vagues suffisent</span>
              </div>
              <p className="mt-1 text-[11px] text-emerald-900/90 dark:text-[#b6dfd0] leading-relaxed">
                {plan.relaysNeededForWave2} élève(s) en mode Relais couvrent jusqu’à {plan.maxCapacityInTwoWaves} élèves en 2 vagues, avec vérification SHA-256 conservée.
              </p>
            </div>
          )}
        </div>
      </section>
    );
  }

  // Student Mode: 1-Click Relay Cascade Handover
  return (
    <section
      aria-labelledby="student-cascade-heading"
      data-testid="student-cascade-relay-panel"
      className="rounded-2xl border cm-card-emerald p-5 sm:p-6 space-y-4"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 rounded-xl bg-emerald-100/80 dark:bg-[#0b3b2c] p-2.5 text-emerald-700 dark:text-[#34d399] shrink-0">
            <GitBranch className="w-5 h-5" aria-hidden="true" />
          </div>
          <div>
            <h2
              id="student-cascade-heading"
              className="text-base font-bold text-slate-950 dark:text-white"
            >
              Partager avec vos camarades (Hub Relais)
            </h2>
            <p className="mt-1 text-xs text-slate-600 dark:text-[#96b8ab] max-w-xl">
              {readyFiles.length > 0
                ? relayMode === 'same_wifi'
                  ? `${readyFiles.length} fichier(s) prêt(s) à être relayé(s) directement sur le Wi-Fi actuel sans faire changer de réseau.`
                  : `${readyFiles.length} fichier(s) prêt(s) à être relayé(s) sur votre propre Wi-Fi éphémère.`
                : 'Téléchargez au moins un fichier ci-dessus pour devenir point de relais.'}
            </p>
          </div>
        </div>

        <div className="shrink-0">
          {activeAndroidRelay ? (
            <button
              type="button"
              onClick={() => void handleStopClick()}
              disabled={busy}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-red-600 hover:bg-red-500 disabled:opacity-60 px-4 py-2.5 text-xs font-bold text-white transition-colors cursor-pointer min-h-[44px] w-full sm:w-auto"
            >
              <Square className="w-3.5 h-3.5" aria-hidden="true" />
              {busy ? 'Arrêt…' : 'Arrêter le Relais'}
            </button>
          ) : (
            <button
              type="button"
              data-testid="activate-relay-btn"
              onClick={() => void handleActivateClick()}
              disabled={busy || readyFiles.length === 0}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#2fb37c] hover:bg-[#3cc98f] disabled:opacity-50 px-4 py-2.5 text-xs font-bold text-[#031812] transition-colors cursor-pointer min-h-[44px] w-full sm:w-auto text-center whitespace-normal sm:whitespace-nowrap"
            >
              <Radio className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>
                {busy
                  ? 'Activation du Hub Relais…'
                  : isNativeApp
                    ? relayMode === 'same_wifi'
                      ? 'Relayer sur ce Wi-Fi (sans changer)'
                      : 'Activer le Relais + Wi-Fi éphémère'
                    : relayMode === 'same_wifi'
                      ? 'Devenir Hub Relais (même Wi-Fi)'
                      : 'Devenir Hub Relais (Wi-Fi éphémère)'}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Relay Network Mode Selector: keep existing Wi-Fi by default so peers never have to switch */}
      {!activeAndroidRelay && (
        <div
          role="radiogroup"
          aria-label="Réseau du Hub Relais"
          className="grid grid-cols-1 sm:grid-cols-2 gap-2.5"
        >
          <button
            type="button"
            role="radio"
            aria-checked={relayMode === 'same_wifi'}
            data-testid="relay-mode-same-wifi"
            onClick={() => setRelayMode('same_wifi')}
            className={`text-left rounded-xl border p-3.5 transition-colors cursor-pointer ${
              relayMode === 'same_wifi'
                ? 'border-emerald-500 dark:border-[#1f9d6d] bg-emerald-50/80 dark:bg-[#083024]'
                : 'cm-inset hover:border-slate-400 dark:hover:border-[#345184]'
            }`}
          >
            <div className="flex items-center justify-between gap-2 text-xs font-bold text-slate-950 dark:text-white">
              <span>Même Wi-Fi (recommandé)</span>
              <span className="text-[11px] font-semibold text-emerald-700 dark:text-[#34d399]">
                Sans changer
              </span>
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-600 dark:text-[#96b8ab]">
              Vos camarades déjà sur ce Wi-Fi scannent juste le QR Code de téléchargement sans quitter leur connexion.
            </p>
          </button>

          <button
            type="button"
            role="radio"
            aria-checked={relayMode === 'ephemeral_wifi'}
            data-testid="relay-mode-ephemeral-wifi"
            onClick={() => setRelayMode('ephemeral_wifi')}
            className={`text-left rounded-xl border p-3.5 transition-colors cursor-pointer ${
              relayMode === 'ephemeral_wifi'
                ? 'border-blue-500 dark:border-[#356ce0] bg-blue-50/80 dark:bg-[#0e2350]'
                : 'cm-inset hover:border-slate-400 dark:hover:border-[#345184]'
            }`}
          >
            <div className="flex items-center justify-between gap-2 text-xs font-bold text-slate-950 dark:text-white">
              <span>Wi-Fi éphémère (Mode Xender)</span>
              <span className="text-[11px] font-semibold text-blue-700 dark:text-[#6ea8ff]">
                Hotspot séparé
              </span>
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-600 dark:text-[#9cb0d4]">
              Crée un hotspot temporaire distinct si le réseau principal est saturé ou hors de portée.
            </p>
          </button>
        </div>
      )}

      {/* Active Android Native Relay Card */}
      {activeAndroidRelay && (
        <div
          data-testid="android-relay-active-card"
          className="rounded-xl border border-emerald-300 dark:border-[#1f9d6d] bg-emerald-50/70 dark:bg-[#06241c] p-4 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-800 dark:text-[#34d399]">
              <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>
                Hub Relais Android actif (Vague {activeAndroidRelay.wave}) — {activeAndroidRelay.filesCount} fichier(s) SHA-256 prêt(s)
              </span>
            </div>
            <span className="text-[11px] font-semibold text-emerald-700 dark:text-[#6ee7b7]">
              {activeAndroidRelay.ssid
                ? 'Wi-Fi jetable · Zéro données mobiles'
                : 'Wi-Fi actuel partagé · Sans changer de réseau'}
            </span>
          </div>

          <div
            className={`grid grid-cols-1 ${
              activeAndroidRelay.ssid ? 'sm:grid-cols-2' : ''
            } gap-4`}
          >
            {activeAndroidRelay.ssid && (
              <div className="rounded-xl border cm-inset p-3.5 flex flex-col sm:flex-row sm:items-center gap-3">
                {activeAndroidRelay.wifiQrDataUrl && (
                  <img
                    src={activeAndroidRelay.wifiQrDataUrl}
                    alt={`QR Code Wi-Fi Relais ${activeAndroidRelay.ssid}`}
                    className="w-24 h-24 rounded-lg border border-slate-200 bg-white p-1 shrink-0"
                  />
                )}
                <div className="min-w-0 text-xs space-y-1">
                  <div className="font-bold text-slate-950 dark:text-white flex items-center gap-1">
                    <Wifi className="w-3.5 h-3.5 text-emerald-500" aria-hidden="true" />
                    1. Wi-Fi éphémère
                  </div>
                  <div className="font-mono text-slate-800 dark:text-white break-all">
                    {activeAndroidRelay.ssid}
                  </div>
                  {activeAndroidRelay.password && (
                    <div className="font-mono text-slate-600 dark:text-[#96b8ab] break-all">
                      Clé : {activeAndroidRelay.password}
                    </div>
                  )}
                </div>
              </div>
            )}

            <div className="rounded-xl border cm-inset p-3.5 flex flex-col sm:flex-row sm:items-center gap-3">
              {activeAndroidRelay.urlQrDataUrl && (
                <img
                  src={activeAndroidRelay.urlQrDataUrl}
                  alt="QR Code page de téléchargement du Hub Relais"
                  className="w-24 h-24 rounded-lg border border-slate-200 bg-white p-1 shrink-0"
                />
              )}
              <div className="min-w-0 text-xs space-y-1">
                <div className="font-bold text-slate-950 dark:text-white">
                  {activeAndroidRelay.ssid
                    ? '2. Ouvrir et télécharger'
                    : 'Ouvrir et télécharger (sur ce Wi-Fi)'}
                </div>
                <div className="font-mono text-blue-700 dark:text-[#34d399] break-all">
                  {activeAndroidRelay.relayUrl || 'Détection de l’adresse locale… (port 33455)'}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-[#9cb0d4]">
                  {activeAndroidRelay.ssid
                    ? 'Fonctionne dans n’importe quel navigateur (sans installer l’app).'
                    : 'Vos camarades déjà connectés à ce Wi-Fi ouvrent ce lien directement sans changer de Wi-Fi.'}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Ready files plain 1-line summary */}
      {readyFiles.length > 0 && !activeAndroidRelay && (
        <p className="text-xs text-slate-500 dark:text-[#96b8ab]">
          {readyFiles.length} fichier(s) prêt(s) à relayer :{' '}
          <span className="text-slate-700 dark:text-[#d8f3e9]">
            {readyFiles.slice(0, 3).map((f) => f.name).join(', ')}
            {readyFiles.length > 3 ? ` (+${readyFiles.length - 3})` : ''}
          </span>
        </p>
      )}

      {/* Feedback / Guided Local App Handover when student is in a remote browser */}
      {feedback && feedback.status !== 'android_relay_active' && (
        <div
          role={feedback.status === 'error' ? 'alert' : 'status'}
          className={`rounded-xl border p-3.5 text-xs space-y-2.5 ${
            feedback.status === 'error'
              ? 'border-red-300 dark:border-red-800/80 bg-red-50 dark:bg-red-950/45 text-red-800 dark:text-red-200'
              : 'border-blue-300 dark:border-[#3465c8] bg-blue-50/70 dark:bg-[#0d2250] text-blue-950 dark:text-[#cfe1ff]'
          }`}
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <p className="leading-relaxed">{feedback.message}</p>
          </div>
          {feedback.status === 'needs_local_app' && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {onOpenDownloads && (
                <button
                  type="button"
                  onClick={onOpenDownloads}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 px-3.5 py-2 text-xs font-bold text-white cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  {dynamicDownloadLabel}
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleActivateClick()}
                className="inline-flex items-center gap-1.5 rounded-xl border cm-inset px-3 py-2 text-xs font-semibold text-blue-800 dark:text-white cursor-pointer"
              >
                Réessayer la détection du Hub local
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
