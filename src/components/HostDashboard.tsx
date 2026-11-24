import React, { useState } from 'react';
import {
  Check,
  Copy,
  HardDrive,
  Maximize2,
  RefreshCw,
  RotateCcw,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import type {
  NetworkDiagnosticSummary,
  SessionInfo,
  SharedFileMeta,
  SwarmTelemetry,
} from '../types/mesh.ts';
import { formatBytes, formatPinDisplay } from '../utils/formatters.ts';
import { getOSLabel } from '../utils/osDetect.ts';
import { HotspotAssistant } from './HotspotAssistant.tsx';
import { SwarmVisualizer } from './SwarmVisualizer.tsx';

export type HostTabId = 'overview' | 'swarm' | 'hotspot';

interface HostDashboardProps {
  session: SessionInfo;
  joinUrl: string;
  diagnostic: NetworkDiagnosticSummary | null;
  files: SharedFileMeta[];
  telemetry: SwarmTelemetry;
  activeTab: HostTabId;
  onChangeTab: (tab: HostTabId) => void;
  onRegeneratePins: () => Promise<void>;
  onPurgeSession: () => Promise<void>;
  onRestoreDemoPack: () => Promise<void>;
  isDark: boolean;
}

export const HostDashboard: React.FC<HostDashboardProps> = ({
  session,
  joinUrl,
  diagnostic,
  files,
  telemetry,
  activeTab,
  onChangeTab,
  onRegeneratePins,
  onPurgeSession,
  onRestoreDemoPack,
  isDark,
}) => {
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [projectorModal, setProjectorModal] = useState(false);
  const [confirmPurge, setConfirmPurge] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);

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

  const handleRestoreDemo = async () => {
    setBusyAction('demo');
    try {
      await onRestoreDemoPack();
    } finally {
      setBusyAction(null);
    }
  };

  const diskPercent = Math.min(
    100,
    Math.round((telemetry.diskUsedBytes / Math.max(1, telemetry.diskLimitBytes)) * 100)
  );

  return (
    <main className="mx-auto max-w-7xl px-4 sm:px-6 py-8 space-y-8">
      {activeTab === 'overview' && (
        <>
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
                      {diagnostic?.hubUrl || joinUrl}
                    </span>
                  </p>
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
                      PIN Classe (Étudiants)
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
                    Téléchargement hybride P2P + dépôt de devoirs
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
                    Upload de supports/logiciels + gestion des devoirs
                  </p>
                </div>
              </div>
            </div>

            {/* Right: Dynamic QR Code */}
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
                Scan direct Étudiant (PIN pré-rempli)
              </p>
              <p className="mt-1 text-xs font-mono text-slate-500 dark:text-slate-400 break-all">
                {diagnostic?.hubUrl || joinUrl}
              </p>
            </div>
          </section>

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
                {files.length === 0 && (
                  <button
                    type="button"
                    onClick={handleRestoreDemo}
                    disabled={busyAction === 'demo'}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 px-4 py-2.5 text-xs font-semibold text-slate-800 dark:text-slate-200 transition-colors cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                    Restaurer le pack initial
                  </button>
                )}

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
                  <div className="text-sm font-bold text-emerald-900">PIN Classe (Étudiants)</div>
                  <div className="mt-1 text-5xl sm:text-6xl font-mono font-extrabold tracking-widest text-slate-950 tabular-nums">
                    {session.classPin ? formatPinDisplay(session.classPin) : '------'}
                  </div>
                </div>

                <div className="text-sm text-slate-600">
                  PIN Professeur :{' '}
                  <strong className="font-mono text-base text-slate-950 tabular-nums">
                    {session.teacherPin ? formatPinDisplay(session.teacherPin) : '------'}
                  </strong>
                </div>
              </div>

              <div className="flex flex-col items-center justify-center">
                {session.qrDataUrl && (
                  <img
                    src={session.qrDataUrl}
                    alt="QR Code vidéoprojecteur"
                    className="w-72 h-72 object-contain border-2 border-slate-200 rounded-2xl p-3 bg-white"
                  />
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </main>
  );
};
