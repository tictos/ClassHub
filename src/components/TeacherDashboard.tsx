import React, { useState } from 'react';
import {
  FileArchive,
  FileText,
  HardDriveDownload,
  Search,
  Trash2,
} from 'lucide-react';
import type {
  SessionInfo,
  SharedFileMeta,
  SwarmTelemetry,
  TargetOS,
} from '../types/mesh.ts';
import { formatBytes } from '../utils/formatters.ts';
import {
  getCategoryLabel,
  getOSLabel,
} from '../utils/osDetect.ts';
import { shouldShowTopologyView } from '../utils/swarmTopologyLayout.ts';
import { ResourceUploader } from './ResourceUploader.tsx';
import { SwarmVisualizer } from './SwarmVisualizer.tsx';

interface TeacherDashboardProps {
  session: SessionInfo;
  files: SharedFileMeta[];
  telemetry: SwarmTelemetry;
  isDark: boolean;
  clientOs: TargetOS;
  isNativeApp?: boolean;
  onFileUploaded: (file: SharedFileMeta) => void;
  onDeleteFile: (fileId: string) => Promise<void>;
}

const OS_OPTIONS: TargetOS[] = ['all', 'windows', 'macos', 'linux', 'android', 'ios'];

export const TeacherDashboard: React.FC<TeacherDashboardProps> = ({
  session,
  files,
  telemetry,
  isDark,
  clientOs,
  isNativeApp = false,
  onFileUploaded,
  onDeleteFile,
}) => {
  const canShowTopology = shouldShowTopologyView({ isNativeApp, clientOs });
  const [searchQuery, setSearchQuery] = useState('');
  const [osFilter, setOsFilter] = useState<TargetOS | 'filter_all'>('filter_all');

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
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-950 dark:text-white [overflow-wrap:anywhere]">
            {session.displayName} — Professeur
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-[#9cb0d4]">
            Publiez vos cours, logiciels et dossiers complets pour la classe.
          </p>
        </div>
        <div className="text-xs font-mono text-amber-700 dark:text-[#fbbf24] tabular-nums shrink-0 font-semibold">
          {files.length} ressource(s)
        </div>
      </div>

      {/* Drag-and-Drop File & Complete Folder Publisher */}
      <ResourceUploader
        token={session.token}
        inputId="teacher-file-input"
        heading="Publier des fichiers ou un dossier"
        subtitle="Partagez vos cours, logiciels ou dossiers complets avec la classe."
        onFileUploaded={onFileUploaded}
      />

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
        className="rounded-2xl border cm-card-blue p-4 sm:p-6 space-y-4"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <h2 id="catalog-heading" className="text-base sm:text-lg font-bold text-slate-950 dark:text-white">
            Ressources publiées sur le Hub
          </h2>
          <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2.5 sm:gap-3">
            <div className="relative">
              <Search
                className="w-3.5 h-3.5 text-slate-400 dark:text-[#8fa3c7] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filtrer par nom..."
                aria-label="Filtrer les ressources par nom"
                className="w-full sm:w-52 rounded-xl border cm-inset pl-8 pr-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
              />
            </div>

            <select
              value={osFilter}
              onChange={(e) => setOsFilter(e.target.value as TargetOS | 'filter_all')}
              aria-label="Filtrer par système d'exploitation"
              className="w-full sm:w-auto rounded-xl border cm-inset px-3 py-2 text-xs font-medium text-slate-800 dark:text-slate-100 focus:border-blue-500 focus:outline-none"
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
          <div className="rounded-xl border cm-inset p-8 text-center text-sm text-slate-500 dark:text-[#9cb0d4]">
            Aucune ressource ne correspond à votre filtre. Publiez un fichier ci-dessus.
          </div>
        ) : (
          <ul className="space-y-2.5">
            {filteredFiles.map((file) => {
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
                        <span className="tabular-nums">{file.downloadsCount} téléch.</span>
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void onDeleteFile(file.id)}
                    aria-label={`Supprimer '${file.name}'`}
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
    </main>
  );
};
