import React, { useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Download,
  FileArchive,
  FileText,
  FolderOpen,
  GitBranch,
  HardDriveDownload,
  KeyRound,
  Laptop,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import type {
  SessionInfo,
  SharedFileMeta,
  SwarmTelemetry,
  TargetOS,
  TransferProgressState,
} from '../types/mesh.ts';
import { formatBytes, formatSpeed } from '../utils/formatters.ts';
import {
  getCategoryLabel,
  getOSLabel,
  isFileRecommendedForOS,
} from '../utils/osDetect.ts';
import { shouldShowTopologyView } from '../utils/swarmTopologyLayout.ts';
import type { RelayNetworkMode } from '../utils/cascadeRelay.ts';
import {
  CascadeRelayPanel,
  type ActiveAndroidRelayInfo,
  type RelayActivationResult,
} from './CascadeRelayPanel.tsx';
import { SwarmVisualizer } from './SwarmVisualizer.tsx';

interface StudentDashboardProps {
  session: SessionInfo;
  clientOs: TargetOS;
  isNativeApp?: boolean;
  isDark: boolean;
  files: SharedFileMeta[];
  telemetry: SwarmTelemetry;
  transfers: Record<string, TransferProgressState>;
  webrtcSupported: boolean;
  forceHttpFallback: boolean;
  activeAndroidRelay?: ActiveAndroidRelayInfo | null;
  onToggleHttpFallback: (enabled: boolean) => void;
  onDownloadFile: (file: SharedFileMeta) => Promise<void>;
  onRefreshFiles?: () => Promise<void>;
  isRefreshingFiles?: boolean;
  onActivateRelay?: (readyFiles: SharedFileMeta[], relayMode: RelayNetworkMode) => Promise<RelayActivationResult>;
  onStopAndroidRelay?: () => Promise<void>;
  onUpgradeToTeacher?: (pin: string, displayName?: string) => Promise<void>;
  onOpenDownloads?: () => void;
  dynamicDownloadLabel?: string;
}

const OS_TABS: Array<{ id: TargetOS | 'recommended'; label: string }> = [
  { id: 'recommended', label: 'Adaptés à mon OS' },
  { id: 'all', label: 'Tous les fichiers' },
  { id: 'windows', label: 'Windows' },
  { id: 'macos', label: 'macOS' },
  { id: 'linux', label: 'Linux' },
  { id: 'android', label: 'Android' },
];

export const StudentDashboard: React.FC<StudentDashboardProps> = ({
  session,
  clientOs,
  isNativeApp = false,
  isDark,
  files,
  telemetry,
  transfers,
  webrtcSupported,
  forceHttpFallback,
  activeAndroidRelay = null,
  onToggleHttpFallback,
  onDownloadFile,
  onRefreshFiles,
  isRefreshingFiles = false,
  onActivateRelay,
  onStopAndroidRelay,
  onUpgradeToTeacher,
  onOpenDownloads,
  dynamicDownloadLabel,
}) => {
  const canShowTopology = shouldShowTopologyView({ isNativeApp, clientOs });
  const [filterMode, setFilterMode] = useState<TargetOS | 'recommended'>('recommended');

  const [teacherUnlockOpen, setTeacherUnlockOpen] = useState(false);
  const [teacherPinInput, setTeacherPinInput] = useState('');
  const [teacherNameInput, setTeacherNameInput] = useState('');
  const [teacherUnlockBusy, setTeacherUnlockBusy] = useState(false);
  const [teacherUnlockError, setTeacherUnlockError] = useState<string | null>(null);

  const recommendedInstallers = useMemo(
    () => files.filter((f) => f.category === 'software' && isFileRecommendedForOS(f, clientOs)),
    [files, clientOs]
  );

  const visibleFiles = useMemo(() => {
    if (filterMode === 'all') return files;
    if (filterMode === 'recommended') {
      return files.filter((f) => f.targetOs === 'all' || f.targetOs === clientOs);
    }
    return files.filter((f) => f.targetOs === filterMode || f.targetOs === 'all');
  }, [files, filterMode, clientOs]);

  const handleTeacherUnlockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onUpgradeToTeacher) return;
    const cleanedPin = teacherPinInput.replace(/\s+/g, '');
    if (!/^\d{4,8}$/.test(cleanedPin)) {
      setTeacherUnlockError(
        'Saisissez le code PIN Professeur numérique affiché sur l’appareil Hôte.'
      );
      return;
    }
    setTeacherUnlockBusy(true);
    setTeacherUnlockError(null);
    try {
      await onUpgradeToTeacher(cleanedPin, teacherNameInput.trim() || undefined);
    } catch (err) {
      setTeacherUnlockError(
        err instanceof Error ? err.message : 'Code PIN Professeur invalide.'
      );
    } finally {
      setTeacherUnlockBusy(false);
    }
  };

  const scrollToSection = (id: string) => {
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const renderFileCard = (file: SharedFileMeta, highlighted: boolean) => {
    const progress = transfers[file.id];
    const isDownloading =
      progress?.status === 'downloading' ||
      progress?.status === 'assembling' ||
      progress?.status === 'fallback_http';
    const isDone = progress?.status === 'completed' || progress?.status === 'seeding';
    const pct = progress
      ? Math.min(100, Math.round((progress.completedChunks / Math.max(1, progress.totalChunks)) * 100))
      : 0;

    const Icon =
      file.category === 'software'
        ? HardDriveDownload
        : file.category === 'archive'
          ? FileArchive
          : FileText;

    const iconTint = isDone
      ? 'bg-emerald-100/80 dark:bg-[#0b3b2c] text-emerald-700 dark:text-[#34d399]'
      : file.category === 'software' || highlighted
        ? 'bg-amber-100/80 dark:bg-[#3a2508] text-amber-700 dark:text-[#fbbf24]'
        : file.category === 'archive'
          ? 'bg-emerald-100/80 dark:bg-[#0b3b2c] text-emerald-700 dark:text-[#34d399]'
          : 'bg-blue-100/80 dark:bg-[#173268] text-blue-700 dark:text-[#86b6ff]';

    const cardSurface = isDone
      ? 'cm-card-emerald'
      : highlighted
        ? 'cm-card-amber'
        : 'cm-card-blue';

    return (
      <article
        key={file.id}
        data-testid={`file-card-${file.id}`}
        className={`rounded-2xl border p-4 sm:p-5 transition-colors ${cardSurface}`}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 sm:gap-4">
          <div className="flex items-center gap-3.5 min-w-0 flex-1">
            <div className={`rounded-xl p-2.5 shrink-0 ${iconTint}`}>
              <Icon className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1">
              <h3 className="text-[15px] sm:text-base font-bold text-slate-950 dark:text-white [overflow-wrap:anywhere]">
                {file.name}
              </h3>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-600 dark:text-[#9cb0d4]">
                <span>{getCategoryLabel(file.category)}</span>
                <span aria-hidden="true">·</span>
                <span>{getOSLabel(file.targetOs)}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{formatBytes(file.size)}</span>
                {isDone && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-semibold text-emerald-700 dark:text-[#34d399]">
                      Enregistré
                    </span>
                  </>
                )}
              </div>
            </div>

            {isDone && (
              <span
                className="inline-flex sm:hidden items-center justify-center w-9 h-9 rounded-full border-2 border-emerald-500/80 dark:border-[#34d399] text-emerald-600 dark:text-[#34d399] shrink-0"
                aria-hidden="true"
              >
                <Check className="w-4 h-4 stroke-[2.5]" />
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0 w-full sm:w-auto">
            {isDone && progress?.nativeUri ? (
              <button
                type="button"
                onClick={() => void onDownloadFile(file)}
                aria-label={`Retélécharger ${file.name} dans Téléchargements`}
                className="inline-flex items-center justify-center gap-2 rounded-xl border border-emerald-600/40 dark:border-[#1f9d6d]/80 bg-emerald-50 dark:bg-[#093326] px-4 py-2.5 text-xs font-bold text-emerald-800 dark:text-[#4ade80] hover:bg-emerald-100 dark:hover:bg-[#0d4232] transition-colors cursor-pointer min-h-[42px] w-full sm:w-auto whitespace-nowrap"
              >
                <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                Enregistré · Retélécharger
              </button>
            ) : isDone && progress?.downloadUrl ? (
              <a
                href={progress.downloadUrl}
                download={file.name}
                className="inline-flex items-center justify-center gap-2 rounded-xl border border-emerald-600/40 dark:border-[#1f9d6d]/80 bg-emerald-50 dark:bg-[#093326] px-4 py-2.5 text-xs font-bold text-emerald-800 dark:text-[#4ade80] hover:bg-emerald-100 dark:hover:bg-[#0d4232] transition-colors min-h-[42px] w-full sm:w-auto whitespace-nowrap"
              >
                <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                Retélécharger
              </a>
            ) : (
              <button
                type="button"
                disabled={isDownloading}
                onClick={() => void onDownloadFile(file)}
                aria-label={`Télécharger ${file.name}`}
                className={`inline-flex items-center justify-center gap-2 rounded-xl disabled:opacity-60 px-5 py-2.5 text-xs sm:text-sm font-bold transition-colors cursor-pointer min-h-[44px] w-full sm:w-auto whitespace-nowrap ${
                  highlighted
                    ? 'bg-[#e88c0d] hover:bg-[#f59e0b] text-[#140b02]'
                    : 'bg-[#2fb37c] hover:bg-[#3cc98f] text-[#031812]'
                }`}
              >
                <Download className="w-4 h-4 stroke-[2.25]" aria-hidden="true" />
                {isDownloading ? 'Transfert en cours…' : 'Télécharger'}
              </button>
            )}
          </div>
        </div>

        {/* Clean Transfer Progress Bar */}
        {progress && progress.status !== 'idle' && (
          <div className="mt-4 pt-3.5 border-t border-slate-200 dark:border-[#203864] space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                {progress.status === 'error'
                  ? progress.errorMessage || 'Erreur de téléchargement'
                  : progress.status === 'assembling'
                    ? 'Finalisation du fichier…'
                    : isDone
                      ? 'Enregistré dans Téléchargements'
                      : `Téléchargement · ${formatSpeed(progress.speedBytesPerSec)}`}
              </span>

              <span className="inline-flex items-center gap-2 font-mono text-slate-600 dark:text-[#9cb0d4] tabular-nums">
                {progress.integrityVerified && (
                  <span className="inline-flex items-center gap-1 font-sans font-semibold text-emerald-700 dark:text-[#34d399]">
                    <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                    Vérifié
                  </span>
                )}
                <span>{isDone ? '100 %' : `${pct} %`}</span>
              </span>
            </div>

            <div className="h-2 w-full rounded-full bg-slate-200/80 dark:bg-[#091224] overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-150 ${
                  progress.status === 'error'
                    ? 'bg-red-500'
                    : isDone
                      ? 'bg-[#2fb37c]'
                      : progress.mode === 'http_fallback'
                        ? 'bg-[#e88c0d]'
                        : 'bg-blue-500'
                }`}
                style={{ width: `${isDone ? 100 : Math.max(pct, 4)}%` }}
              />
            </div>
          </div>
        )}
      </article>
    );
  };

  return (
    <div className="pb-16 md:pb-0">
      <main className="mx-auto max-w-5xl px-4 sm:px-6 py-5 sm:py-8 space-y-6">
        {/* Compact Mobile-First Header + OS Detection Banner */}
        <section className="rounded-2xl border cm-card-blue p-5 sm:p-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="min-w-0">
              <p className="text-xs font-bold text-blue-700 dark:text-[#6ea8ff] tracking-wide">
                Session ClassMesh locale
              </p>
              <h1 className="mt-1 text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-950 dark:text-white [overflow-wrap:anywhere]">
                Bonjour, {session.displayName}
              </h1>
              <p className="mt-1.5 text-xs sm:text-sm text-slate-600 dark:text-[#9cb0d4] flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="inline-flex items-center gap-1.5 font-medium text-slate-800 dark:text-[#dbe6fb]">
                  <Laptop className="w-4 h-4 text-blue-600 dark:text-[#6ea8ff]" aria-hidden="true" />
                  {getOSLabel(clientOs)}
                </span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">
                  {files.length} ressource{files.length > 1 ? 's' : ''}
                </span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">
                  {Math.max(0, telemetry.totalPeers - 1)} autre(s) appareil(s)
                </span>
              </p>
            </div>

            <div className="flex flex-col items-start sm:items-end gap-1.5 shrink-0">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100/90 dark:bg-[#0e4a38] border border-emerald-300/70 dark:border-[#1f8a66] px-3 py-1 text-xs font-bold text-emerald-800 dark:text-[#5eead4]">
                {webrtcSupported && !forceHttpFallback ? 'Transfert P2P actif' : 'Mode HTTP direct'}
              </span>

              <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-[#9cb0d4] cursor-pointer mt-1">
                <input
                  type="checkbox"
                  checked={forceHttpFallback}
                  onChange={(e) => onToggleHttpFallback(e.target.checked)}
                  className="rounded border-slate-400 dark:border-[#345184] bg-white dark:bg-[#091224] text-blue-600 focus:ring-blue-500"
                />
                Mode compatibilité HTTP
              </label>
            </div>
          </div>
        </section>

        {/* Recommended Installer Spotlight for Auto-Detected OS */}
        {recommendedInstallers.length > 0 && (
          <section aria-labelledby="recommended-os-heading" className="space-y-3">
            <div className="flex items-center justify-between">
              <h2
                id="recommended-os-heading"
                className="text-sm font-bold text-amber-700 dark:text-[#fbbf24]"
              >
                Installateur recommandé pour votre {getOSLabel(clientOs)}
              </h2>
            </div>
            <div className="space-y-3">
              {recommendedInstallers.map((file) => renderFileCard(file, true))}
            </div>
          </section>
        )}

        {/* Main Classroom Files List with OS Segmented Filter */}
        <section
          id="student-courses-section"
          aria-labelledby="student-files-heading"
          className="space-y-4 scroll-mt-20"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center justify-between sm:justify-start gap-2.5">
              <div className="flex items-center gap-2.5">
                <h2
                  id="student-files-heading"
                  className="text-lg sm:text-xl font-extrabold text-slate-950 dark:text-white"
                >
                  Cours et logiciels
                </h2>
                <span className="inline-flex items-center justify-center min-w-[26px] h-6 px-2 rounded-full bg-blue-600 text-xs font-bold text-white tabular-nums">
                  {visibleFiles.length}
                </span>
              </div>

              {onRefreshFiles && (
                <button
                  type="button"
                  data-testid="student-refresh-files-btn"
                  disabled={isRefreshingFiles}
                  onClick={() => void onRefreshFiles()}
                  aria-label="Actualiser la liste des ressources"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-[#223a68] bg-white/90 dark:bg-[#0d1a33] hover:bg-slate-50 dark:hover:bg-[#14274c] disabled:opacity-60 px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-[#b9ccf0] transition-colors cursor-pointer shrink-0"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${isRefreshingFiles ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>Actualiser</span>
                </button>
              )}
            </div>

            <div
              role="tablist"
              aria-label="Filtrer par système"
              className="flex items-center gap-1 max-w-full overflow-x-auto p-1 rounded-xl bg-slate-100 dark:bg-[#091224] border border-slate-200 dark:border-[#1e335c]"
            >
              {OS_TABS.map((tab) => {
                const active = filterMode === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setFilterMode(tab.id)}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? 'bg-white dark:bg-[#1a3466] text-slate-950 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-[#9cb0d4] hover:text-slate-950 dark:hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          {filterMode !== 'all' && files.length > visibleFiles.length && visibleFiles.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200/80 dark:border-[#203c70] bg-blue-50/70 dark:bg-[#0c1a36] px-3.5 py-2 text-xs text-slate-700 dark:text-[#b8ccf2]">
              <span>
                {files.length - visibleFiles.length} autre
                {files.length - visibleFiles.length > 1 ? 's' : ''} ressource
                {files.length - visibleFiles.length > 1 ? 's' : ''} publiée
                {files.length - visibleFiles.length > 1 ? 's' : ''} pour d’autres systèmes.
              </span>
              <button
                type="button"
                onClick={() => setFilterMode('all')}
                className="font-bold text-blue-700 dark:text-[#7db3ff] hover:underline cursor-pointer"
              >
                Voir tout ({files.length})
              </button>
            </div>
          )}

          {visibleFiles.length === 0 ? (
            <div className="rounded-2xl border cm-card-blue p-8 text-center text-sm text-slate-600 dark:text-[#9cb0d4]">
              {files.length === 0
                ? 'Aucun fichier partagé sur le réseau pour le moment. Vous ne voyez ici uniquement les fichiers explicitement publiés par l’Hôte du Hub.'
                : 'Aucun fichier ne correspond à ce filtre OS. Essayez « Tous les fichiers ».'}
            </div>
          ) : (
            <div className="space-y-3">
              {visibleFiles.map((file) => renderFileCard(file, false))}
            </div>
          )}
        </section>

        {canShowTopology && (
          <div className="hidden md:block">
            <SwarmVisualizer
              telemetry={telemetry}
              isDark={isDark}
              showKpiStrip={false}
              showDevicesTable={false}
              compact
              title="Topologie des transferts en direct"
              currentPeerId={session.peerId}
            />
          </div>
        )}

        {/* 1-Click Wave 2 Cascade Relay Handover */}
        <div id="student-relay-section" className="scroll-mt-20">
          <CascadeRelayPanel
            mode="student"
            isNativeApp={isNativeApp}
            files={files}
            transfers={transfers}
            activeAndroidRelay={activeAndroidRelay}
            onActivateRelay={onActivateRelay}
            onStopAndroidRelay={onStopAndroidRelay}
            onOpenDownloads={onOpenDownloads}
            dynamicDownloadLabel={dynamicDownloadLabel}
          />
        </div>

        {/* Discreet In-Session Teacher Elevation (publish resources from a second device) */}
        {onUpgradeToTeacher && (
          <section
            id="student-teacher-section"
            aria-labelledby="student-teacher-switch-heading"
            className="rounded-2xl border cm-card-amber p-4 sm:p-5 scroll-mt-20"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="min-w-0">
                <h2
                  id="student-teacher-switch-heading"
                  className="text-sm sm:text-base font-bold text-slate-950 dark:text-white"
                >
                  Publier des ressources depuis cet appareil
                </h2>
                <p className="mt-0.5 text-xs text-slate-600 dark:text-[#d9be93]">
                  Si un autre poste héberge déjà le Hub, débloquez l’espace Professeur ici sans quitter la session.
                </p>
              </div>
              <button
                type="button"
                data-testid="student-open-teacher-unlock-btn"
                onClick={() => {
                  setTeacherUnlockOpen((prev) => !prev);
                  setTeacherUnlockError(null);
                }}
                aria-expanded={teacherUnlockOpen}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-amber-400/70 dark:border-[#c27803] bg-amber-50 dark:bg-[#2c1b06] hover:bg-amber-100 dark:hover:bg-[#3a2508] px-3.5 py-2 text-xs font-bold text-amber-900 dark:text-[#fbbf24] whitespace-nowrap shrink-0 cursor-pointer w-full sm:w-auto min-h-[40px]"
              >
                <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                {teacherUnlockOpen ? 'Fermer' : 'Passer en mode Professeur'}
              </button>
            </div>

            {teacherUnlockOpen && (
              <form
                onSubmit={handleTeacherUnlockSubmit}
                data-testid="student-teacher-unlock-form"
                className="mt-4 pt-4 border-t border-amber-200 dark:border-[#5e3b09] space-y-3"
              >
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="student-teacher-pin-input"
                      className="block text-xs font-semibold text-slate-700 dark:text-[#f4dbb2] mb-1"
                    >
                      PIN Professeur (affiché sur l’Hôte)
                    </label>
                    <input
                      id="student-teacher-pin-input"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      value={teacherPinInput}
                      onChange={(e) =>
                        setTeacherPinInput(e.target.value.replace(/[^\d\s]/g, '').slice(0, 8))
                      }
                      placeholder="Ex. 739204"
                      className="w-full rounded-xl border cm-inset px-3 py-2.5 text-sm font-mono font-bold tracking-widest text-slate-950 dark:text-white focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-500/25"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="student-teacher-name-input"
                      className="block text-xs font-semibold text-slate-700 dark:text-[#f4dbb2] mb-1"
                    >
                      Votre nom (facultatif)
                    </label>
                    <input
                      id="student-teacher-name-input"
                      type="text"
                      value={teacherNameInput}
                      onChange={(e) => setTeacherNameInput(e.target.value)}
                      maxLength={48}
                      placeholder="Ex. Prof. Martin"
                      className="w-full rounded-xl border cm-inset px-3 py-2.5 text-sm text-slate-950 dark:text-white focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-500/25"
                    />
                  </div>
                </div>

                {teacherUnlockError && (
                  <div
                    role="alert"
                    className="rounded-xl border border-red-300 dark:border-red-800/80 bg-red-50 dark:bg-red-950/50 px-3 py-2 text-xs font-medium text-red-800 dark:text-red-200"
                  >
                    {teacherUnlockError}
                  </div>
                )}

                <button
                  type="submit"
                  data-testid="student-upgrade-teacher-btn"
                  disabled={teacherUnlockBusy}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#e88c0d] hover:bg-[#f59e0b] disabled:opacity-60 px-4 py-2.5 text-xs sm:text-sm font-bold text-[#140b02] transition-colors cursor-pointer min-h-[42px] w-full sm:w-auto"
                >
                  <KeyRound className="w-4 h-4" aria-hidden="true" />
                  {teacherUnlockBusy ? 'Vérification…' : 'Activer le mode Professeur'}
                </button>
              </form>
            )}
          </section>
        )}
      </main>

      {/* Compact Mobile Anchor Bar (no homework tab, keeps <= 7% viewport height) */}
      <nav
        aria-label="Navigation rapide"
        className="md:hidden fixed bottom-0 inset-x-0 z-30 h-14 border-t border-slate-200 dark:border-[#1d3158] bg-white/95 dark:bg-[#081022]/95 backdrop-blur-md flex items-center justify-around px-2"
      >
        <button
          type="button"
          onClick={() => scrollToSection('student-courses-section')}
          className="flex flex-col items-center justify-center gap-0.5 px-4 py-1 text-[11px] font-semibold text-blue-700 dark:text-[#6ea8ff] cursor-pointer"
        >
          <FolderOpen className="w-4 h-4" aria-hidden="true" />
          <span>Cours</span>
        </button>
        <button
          type="button"
          onClick={() => scrollToSection('student-relay-section')}
          className="flex flex-col items-center justify-center gap-0.5 px-4 py-1 text-[11px] font-semibold text-emerald-700 dark:text-[#34d399] cursor-pointer"
        >
          <GitBranch className="w-4 h-4" aria-hidden="true" />
          <span>Relais</span>
        </button>
        {onUpgradeToTeacher && (
          <button
            type="button"
            onClick={() => {
              setTeacherUnlockOpen(true);
              scrollToSection('student-teacher-section');
            }}
            className="flex flex-col items-center justify-center gap-0.5 px-4 py-1 text-[11px] font-semibold text-amber-700 dark:text-[#fbbf24] cursor-pointer"
          >
            <KeyRound className="w-4 h-4" aria-hidden="true" />
            <span>Professeur</span>
          </button>
        )}
      </nav>
    </div>
  );
};
