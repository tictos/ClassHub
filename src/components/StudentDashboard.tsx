import React, { useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FileArchive,
  FileText,
  HardDriveDownload,
  KeyRound,
  Laptop,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import type {
  DropboxState,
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
  dropbox: DropboxState;
  telemetry: SwarmTelemetry;
  transfers: Record<string, TransferProgressState>;
  webrtcSupported: boolean;
  forceHttpFallback: boolean;
  activeAndroidRelay?: ActiveAndroidRelayInfo | null;
  onToggleHttpFallback: (enabled: boolean) => void;
  onDownloadFile: (file: SharedFileMeta) => Promise<void>;
  onSubmitHomework: (file: File, note: string) => Promise<void>;
  onActivateRelay?: (readyFiles: SharedFileMeta[]) => Promise<RelayActivationResult>;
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
  dropbox,
  telemetry,
  transfers,
  webrtcSupported,
  forceHttpFallback,
  activeAndroidRelay = null,
  onToggleHttpFallback,
  onDownloadFile,
  onSubmitHomework,
  onActivateRelay,
  onStopAndroidRelay,
  onUpgradeToTeacher,
  onOpenDownloads,
  dynamicDownloadLabel,
}) => {
  const canShowTopology = shouldShowTopologyView({ isNativeApp, clientOs });
  const [filterMode, setFilterMode] = useState<TargetOS | 'recommended'>('recommended');
  const hwInputRef = useRef<HTMLInputElement | null>(null);
  const [hwFile, setHwFile] = useState<File | null>(null);
  const [hwNote, setHwNote] = useState('');
  const [hwStatus, setHwStatus] = useState<'idle' | 'submitting' | 'sent' | 'error'>('idle');
  const [hwMessage, setHwMessage] = useState<string | null>(null);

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

  const handleHomeworkSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hwFile) {
      setHwStatus('error');
      setHwMessage('Sélectionnez le fichier de votre devoir avant d’envoyer.');
      return;
    }
    setHwStatus('submitting');
    setHwMessage(null);
    try {
      await onSubmitHomework(hwFile, hwNote);
      setHwStatus('sent');
      setHwMessage(`Devoir « ${hwFile.name} » déposé avec succès.`);
      setHwFile(null);
      setHwNote('');
      if (hwInputRef.current) hwInputRef.current.value = '';
    } catch (err) {
      setHwStatus('error');
      setHwMessage(err instanceof Error ? err.message : 'Erreur lors du dépôt.');
    }
  };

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

    return (
      <article
        key={file.id}
        data-testid={`file-card-${file.id}`}
        className={`rounded-xl border bg-white dark:bg-slate-900 p-4 sm:p-5 transition-colors ${
          highlighted
            ? 'border-blue-500/50 dark:border-blue-500/40'
            : 'border-slate-200 dark:border-slate-800'
        }`}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="rounded-lg bg-slate-100 dark:bg-slate-800 p-2.5 text-slate-700 dark:text-slate-200 shrink-0">
              <Icon className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h3 className="text-[15px] sm:text-base font-bold text-slate-950 dark:text-white [overflow-wrap:anywhere]">
                {file.name}
              </h3>
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600 dark:text-slate-400">
                <span>{getCategoryLabel(file.category)}</span>
                <span aria-hidden="true">·</span>
                <span>{getOSLabel(file.targetOs)}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{formatBytes(file.size)}</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isDone && progress?.downloadUrl ? (
              <a
                href={progress.downloadUrl}
                download={file.name}
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-emerald-600/40 bg-emerald-50 dark:bg-emerald-950/50 px-4 py-2.5 text-xs font-semibold text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 transition-colors min-h-[44px] w-full sm:w-auto"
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
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 px-4 py-2.5 text-xs font-semibold text-white transition-colors cursor-pointer min-h-[44px] w-full sm:w-auto whitespace-nowrap"
              >
                <Download className="w-4 h-4" aria-hidden="true" />
                {isDownloading ? 'Transfert en cours…' : 'Télécharger'}
              </button>
            )}
          </div>
        </div>

        {/* Clean Transfer Progress Bar */}
        {progress && progress.status !== 'idle' && (
          <div className="mt-4 pt-3.5 border-t border-slate-200 dark:border-slate-800 space-y-2">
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

              <span className="inline-flex items-center gap-2 font-mono text-slate-600 dark:text-slate-400 tabular-nums">
                {progress.integrityVerified && (
                  <span className="inline-flex items-center gap-1 font-sans font-semibold text-emerald-700 dark:text-emerald-400">
                    <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                    Vérifié
                  </span>
                )}
                <span>{isDone ? '100 %' : `${pct} %`}</span>
              </span>
            </div>

            <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-150 ${
                  progress.status === 'error'
                    ? 'bg-red-600'
                    : isDone
                      ? 'bg-emerald-600'
                      : progress.mode === 'http_fallback'
                        ? 'bg-amber-500'
                        : 'bg-blue-600'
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
    <main className="mx-auto max-w-5xl px-4 sm:px-6 py-6 sm:py-8 space-y-6">
      {/* Compact Mobile-First Header + OS Detection Banner */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-xl sm:text-2xl font-extrabold text-slate-950 dark:text-white">
              Bonjour, {session.displayName}
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="inline-flex items-center gap-1.5 font-medium text-slate-800 dark:text-slate-200">
                <Laptop className="w-4 h-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                Système détecté : {getOSLabel(clientOs)}
              </span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                {Math.max(0, telemetry.totalPeers - 1)} autre(s) appareil(s) en salle
              </span>
            </p>
          </div>

          <div className="flex flex-col items-start sm:items-end gap-1.5">
            <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
              {webrtcSupported && !forceHttpFallback ? 'Transfert rapide actif' : 'Téléchargement HTTP direct'}
            </span>

            <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 cursor-pointer">
              <input
                type="checkbox"
                checked={forceHttpFallback}
                onChange={(e) => onToggleHttpFallback(e.target.checked)}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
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
              className="text-sm font-bold text-blue-700 dark:text-blue-400"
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
      <section aria-labelledby="student-files-heading" className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h2
            id="student-files-heading"
            className="text-lg font-bold text-slate-950 dark:text-white"
          >
            Cours et ressources de la séance ({visibleFiles.length})
          </h2>

          <div
            role="tablist"
            aria-label="Filtrer par système"
            className="flex items-center gap-1 max-w-full overflow-x-auto p-1 rounded-lg bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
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
                  className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-white dark:bg-slate-800 text-slate-950 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-950 dark:hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {visibleFiles.length === 0 ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-sm text-slate-500 dark:text-slate-400">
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

      {/* Homework Submission Box */}
      <section
        aria-labelledby="student-dropbox-heading"
        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2
            id="student-dropbox-heading"
            className="text-base font-bold text-slate-950 dark:text-white"
          >
            Boîte de dépôt — {dropbox.title}
          </h2>
          <span
            className={`text-xs font-semibold ${
              dropbox.isOpen
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            {dropbox.isOpen ? 'Ouverte' : 'Fermée par le professeur'}
          </span>
        </div>

        {!dropbox.isOpen ? (
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
            Le professeur n’a pas encore ouvert la collecte des devoirs pour cette séance.
          </p>
        ) : (
          <form onSubmit={handleHomeworkSubmit} className="mt-3 space-y-4">
            <p className="text-sm text-slate-600 dark:text-slate-300">
              {dropbox.instructions}
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Fichier à rendre (max 100 Mo)
                </span>
                <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
                  <label
                    htmlFor="student-homework-file"
                    className="inline-flex items-center gap-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-900 dark:text-slate-100 cursor-pointer shrink-0 transition-colors"
                  >
                    Choisir un fichier
                  </label>
                  <span className="text-xs text-slate-600 dark:text-slate-400 truncate min-w-0">
                    {hwFile ? `${hwFile.name} (${formatBytes(hwFile.size)})` : 'Aucun fichier sélectionné'}
                  </span>
                </div>
                <input
                  ref={hwInputRef}
                  id="student-homework-file"
                  type="file"
                  onChange={(e) => {
                    setHwFile(e.target.files?.[0] ?? null);
                    setHwStatus('idle');
                    setHwMessage(null);
                  }}
                  className="sr-only"
                />
              </div>

              <div>
                <label
                  htmlFor="student-homework-note"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Commentaire (optionnel)
                </label>
                <input
                  id="student-homework-note"
                  type="text"
                  value={hwNote}
                  onChange={(e) => setHwNote(e.target.value)}
                  maxLength={200}
                  placeholder="Ex. Binôme avec Alex"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-950 dark:text-white focus:border-blue-600 focus:outline-none"
                />
              </div>
            </div>

            {hwMessage && (
              <div
                role={hwStatus === 'error' ? 'alert' : 'status'}
                className={`rounded-lg border px-3.5 py-2.5 text-xs font-medium ${
                  hwStatus === 'error'
                    ? 'border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/50 text-red-800 dark:text-red-200'
                    : 'border-emerald-300 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-200'
                }`}
              >
                {hwMessage}
              </div>
            )}

            <button
              type="submit"
              disabled={hwStatus === 'submitting'}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 px-5 py-2.5 text-sm font-semibold text-white transition-colors cursor-pointer min-h-[44px] w-full sm:w-auto"
            >
              <Upload className="w-4 h-4" aria-hidden="true" />
              {hwStatus === 'submitting' ? 'Envoi en cours…' : 'Déposer mon devoir'}
            </button>
          </form>
        )}
      </section>

      {/* Discreet In-Session Teacher Elevation (publish resources from a second device) */}
      {onUpgradeToTeacher && (
        <section
          aria-labelledby="student-teacher-switch-heading"
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <h2
                id="student-teacher-switch-heading"
                className="text-sm font-bold text-slate-950 dark:text-white"
              >
                Publier des ressources depuis cet appareil
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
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
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-800 dark:text-slate-200 whitespace-nowrap shrink-0 cursor-pointer w-full sm:w-auto"
            >
              <KeyRound className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
              {teacherUnlockOpen ? 'Fermer' : 'Passer en mode Professeur'}
            </button>
          </div>

          {teacherUnlockOpen && (
            <form
              onSubmit={handleTeacherUnlockSubmit}
              data-testid="student-teacher-unlock-form"
              className="mt-4 pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="student-teacher-pin-input"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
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
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono font-bold tracking-widest text-slate-950 dark:text-white focus:border-amber-600 focus:outline-none focus:ring-2 focus:ring-amber-600/20"
                  />
                </div>
                <div>
                  <label
                    htmlFor="student-teacher-name-input"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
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
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-950 dark:text-white focus:border-amber-600 focus:outline-none focus:ring-2 focus:ring-amber-600/20"
                  />
                </div>
              </div>

              {teacherUnlockError && (
                <div
                  role="alert"
                  className="rounded-lg border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/50 px-3 py-2 text-xs font-medium text-red-800 dark:text-red-200"
                >
                  {teacherUnlockError}
                </div>
              )}

              <button
                type="submit"
                data-testid="student-upgrade-teacher-btn"
                disabled={teacherUnlockBusy}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-60 px-4 py-2.5 text-xs sm:text-sm font-semibold text-white transition-colors cursor-pointer min-h-[40px] w-full sm:w-auto"
              >
                <KeyRound className="w-4 h-4" aria-hidden="true" />
                {teacherUnlockBusy ? 'Vérification…' : 'Activer le mode Professeur'}
              </button>
            </form>
          )}
        </section>
      )}
    </main>
  );
};
