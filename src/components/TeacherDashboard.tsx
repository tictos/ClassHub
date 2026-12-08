import React, { useState } from 'react';
import {
  Download,
  Inbox,
  Search,
  Trash2,
} from 'lucide-react';
import type {
  DropboxState,
  HomeworkSubmission,
  SessionInfo,
  SharedFileMeta,
  SwarmTelemetry,
  TargetOS,
} from '../types/mesh.ts';
import { formatBytes, formatTimeShort } from '../utils/formatters.ts';
import {
  getCategoryLabel,
  getOSLabel,
} from '../utils/osDetect.ts';
import { hubUrl } from '../utils/hubOrigin.ts';
import { shouldShowTopologyView } from '../utils/swarmTopologyLayout.ts';
import { ResourceUploader } from './ResourceUploader.tsx';
import { SwarmVisualizer } from './SwarmVisualizer.tsx';

interface TeacherDashboardProps {
  session: SessionInfo;
  files: SharedFileMeta[];
  dropbox: DropboxState;
  submissions: HomeworkSubmission[];
  telemetry: SwarmTelemetry;
  isDark: boolean;
  clientOs: TargetOS;
  isNativeApp?: boolean;
  onFileUploaded: (file: SharedFileMeta) => void;
  onDeleteFile: (fileId: string) => Promise<void>;
  onUpdateDropbox: (patch: Partial<Pick<DropboxState, 'isOpen' | 'title' | 'instructions'>>) => Promise<void>;
}

const OS_OPTIONS: TargetOS[] = ['all', 'windows', 'macos', 'linux', 'android', 'ios'];

export const TeacherDashboard: React.FC<TeacherDashboardProps> = ({
  session,
  files,
  dropbox,
  submissions,
  telemetry,
  isDark,
  clientOs,
  isNativeApp = false,
  onFileUploaded,
  onDeleteFile,
  onUpdateDropbox,
}) => {
  const canShowTopology = shouldShowTopologyView({ isNativeApp, clientOs });
  const [searchQuery, setSearchQuery] = useState('');
  const [osFilter, setOsFilter] = useState<TargetOS | 'filter_all'>('filter_all');

  const [dropboxTitle, setDropboxTitle] = useState(dropbox.title);
  const [dropboxInstructions, setDropboxInstructions] = useState(dropbox.instructions);
  const [savingDropbox, setSavingDropbox] = useState(false);

  const handleToggleDropbox = async () => {
    setSavingDropbox(true);
    try {
      await onUpdateDropbox({
        isOpen: !dropbox.isOpen,
        title: dropboxTitle,
        instructions: dropboxInstructions,
      });
    } finally {
      setSavingDropbox(false);
    }
  };

  const handleSaveDropboxMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingDropbox(true);
    try {
      await onUpdateDropbox({
        title: dropboxTitle,
        instructions: dropboxInstructions,
      });
    } finally {
      setSavingDropbox(false);
    }
  };

  const filteredFiles = files.filter((file) => {
    const matchesSearch =
      !searchQuery.trim() ||
      file.name.toLowerCase().includes(searchQuery.trim().toLowerCase());
    const matchesOs = osFilter === 'filter_all' || file.targetOs === osFilter;
    return matchesSearch && matchesOs;
  });

  return (
    <main className="mx-auto max-w-7xl px-4 sm:px-6 py-6 sm:py-8 space-y-6 sm:space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl font-extrabold text-slate-950 dark:text-white [overflow-wrap:anywhere]">
            {session.displayName} — Professeur
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Publiez vos cours et collectez les devoirs de la classe.
          </p>
        </div>
        <div className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
          {files.length} ressource(s) · {submissions.length} devoir(s)
        </div>
      </div>

      {/* Upload + Dropbox 2-column layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Drag-and-Drop File & Complete Folder Publisher */}
        <div className="lg:col-span-7 min-w-0">
          <ResourceUploader
            token={session.token}
            inputId="teacher-file-input"
            heading="Publier des fichiers ou un dossier"
            subtitle="Partagez vos cours, logiciels ou dossiers complets avec la classe."
            onFileUploaded={onFileUploaded}
          />
        </div>

        {/* Right: Homework Dropzone Control */}
        <section
          aria-labelledby="dropbox-section-heading"
          className="lg:col-span-5 min-w-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6"
        >
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2
                id="dropbox-section-heading"
                className="text-lg font-bold text-slate-950 dark:text-white"
              >
                Boîte de dépôt des devoirs
              </h2>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Statut actuel :{' '}
                <strong
                  data-testid="dropbox-status-text"
                  className={
                    dropbox.isOpen
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-slate-700 dark:text-slate-300'
                  }
                >
                  {dropbox.isOpen ? 'Ouverte aux étudiants' : 'Fermée'}
                </strong>
              </p>
            </div>

            <button
              type="button"
              onClick={handleToggleDropbox}
              disabled={savingDropbox}
              className={`rounded-lg px-4 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                dropbox.isOpen
                  ? 'border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/70'
                  : 'bg-emerald-600 hover:bg-emerald-700 text-white'
              }`}
            >
              {dropbox.isOpen ? 'Fermer le dépôt' : 'Ouvrir le dépôt'}
            </button>
          </div>

          <form onSubmit={handleSaveDropboxMeta} className="mt-5 space-y-3">
            <div>
              <label
                htmlFor="dropbox-title-input"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
              >
                Intitulé du rendu
              </label>
              <input
                id="dropbox-title-input"
                type="text"
                value={dropboxTitle}
                onChange={(e) => setDropboxTitle(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-950 dark:text-white focus:border-blue-600 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="dropbox-instructions-input"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
              >
                Consignes aux étudiants
              </label>
              <textarea
                id="dropbox-instructions-input"
                rows={2}
                value={dropboxInstructions}
                onChange={(e) => setDropboxInstructions(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-950 dark:text-white focus:border-blue-600 focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={savingDropbox}
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-800 dark:text-slate-200 cursor-pointer"
            >
              Mettre à jour les consignes
            </button>
          </form>

          {/* Received Homework Submissions */}
          <div className="mt-6 pt-5 border-t border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-300">
              <span className="inline-flex items-center gap-1.5">
                <Inbox className="w-4 h-4 text-slate-400" aria-hidden="true" />
                Copies reçues ({submissions.length})
              </span>
            </div>

            {submissions.length === 0 ? (
              <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
                Aucun devoir déposé pour l’instant. Ouvrez la boîte pour permettre aux élèves d’envoyer leurs fichiers.
              </p>
            ) : (
              <ul className="mt-3 divide-y divide-slate-200 dark:divide-slate-800 max-h-60 overflow-y-auto">
                {submissions.map((sub) => (
                  <li key={sub.id} className="py-2.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-950 dark:text-white truncate">
                        {sub.studentName}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                        {sub.fileName} · {formatBytes(sub.size)} · {formatTimeShort(sub.submittedAt)}
                      </div>
                      {sub.note && (
                        <div className="text-xs text-slate-600 dark:text-slate-300 mt-0.5 truncate">
                          « {sub.note} »
                        </div>
                      )}
                    </div>
                    <a
                      href={hubUrl(`/api/dropbox/submissions/${encodeURIComponent(sub.id)}/download?token=${encodeURIComponent(session.token)}`)}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
                      aria-label={`Télécharger le devoir de ${sub.studentName}`}
                    >
                      <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      Récupérer
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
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

      {/* Published Resources Catalog */}
      <section
        aria-labelledby="catalog-heading"
        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 px-4 sm:px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 id="catalog-heading" className="text-base sm:text-lg font-bold text-slate-950 dark:text-white">
            Ressources publiées sur le Hub
          </h2>
          <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2.5 sm:gap-3">
            <div className="relative">
              <Search
                className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filtrer par nom..."
                aria-label="Filtrer les ressources par nom"
                className="w-full sm:w-48 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-8 pr-3 py-1.5 text-xs text-slate-900 dark:text-white focus:border-blue-600 focus:outline-none"
              />
            </div>

            <select
              value={osFilter}
              onChange={(e) => setOsFilter(e.target.value as TargetOS | 'filter_all')}
              aria-label="Filtrer par système d'exploitation"
              className="w-full sm:w-auto rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-200"
            >
              <option value="filter_all">Tous les OS</option>
              {OS_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {getOSLabel(opt)}
                </option>
              ))}
            </select>
          </div>
        </div>

        {filteredFiles.length === 0 ? (
          <div className="p-8 sm:p-10 text-center text-sm text-slate-500 dark:text-slate-400">
            Aucune ressource ne correspond à votre filtre. Publiez un fichier ci-dessus.
          </div>
        ) : (
          <>
            <ul className="md:hidden divide-y divide-slate-200 dark:divide-slate-800">
              {filteredFiles.map((file) => (
                <li key={file.id} className="p-4 space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-semibold text-sm text-slate-950 dark:text-white [overflow-wrap:anywhere]">
                        {file.name}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        {getCategoryLabel(file.category)} · {getOSLabel(file.targetOs)} · {file.uploadedBy}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void onDeleteFile(file.id)}
                      aria-label={`Supprimer '${file.name}'`}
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
                  {filteredFiles.map((file) => (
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
                          aria-label={`Supprimer '${file.name}'`}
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
    </main>
  );
};
