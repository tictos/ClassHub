import React, { useRef, useState } from 'react';
import {
  Download,
  FolderOpen,
  Inbox,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  DropboxState,
  HomeworkSubmission,
  ResourceCategory,
  SessionInfo,
  SharedFileMeta,
  TargetOS,
} from '../types/mesh.ts';
import { formatBytes, formatTimeShort } from '../utils/formatters.ts';
import {
  getCategoryLabel,
  getOSLabel,
  inferCategoryFromFilename,
  inferTargetOSFromFilename,
} from '../utils/osDetect.ts';

interface TeacherDashboardProps {
  session: SessionInfo;
  files: SharedFileMeta[];
  dropbox: DropboxState;
  submissions: HomeworkSubmission[];
  onFileUploaded: (file: SharedFileMeta) => void;
  onDeleteFile: (fileId: string) => Promise<void>;
  onUpdateDropbox: (patch: Partial<Pick<DropboxState, 'isOpen' | 'title' | 'instructions'>>) => Promise<void>;
}

const OS_OPTIONS: TargetOS[] = ['all', 'windows', 'macos', 'linux', 'android', 'ios'];
const CATEGORY_OPTIONS: ResourceCategory[] = ['course', 'software', 'archive'];

export const TeacherDashboard: React.FC<TeacherDashboardProps> = ({
  session,
  files,
  dropbox,
  submissions,
  onFileUploaded,
  onDeleteFile,
  onUpdateDropbox,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [targetOs, setTargetOs] = useState<TargetOS>('all');
  const [category, setCategory] = useState<ResourceCategory>('course');
  const [isDragging, setIsDragging] = useState(false);
  const [uploadPercent, setUploadPercent] = useState<number | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [osFilter, setOsFilter] = useState<TargetOS | 'filter_all'>('filter_all');

  const [dropboxTitle, setDropboxTitle] = useState(dropbox.title);
  const [dropboxInstructions, setDropboxInstructions] = useState(dropbox.instructions);
  const [savingDropbox, setSavingDropbox] = useState(false);

  const pickFile = (file: File | null) => {
    setSelectedFile(file);
    setUploadError(null);
    setUploadSuccess(null);
    if (file) {
      setTargetOs(inferTargetOSFromFilename(file.name));
      setCategory(inferCategoryFromFilename(file.name));
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const dropped = e.dataTransfer.files?.[0];
    if (dropped) pickFile(dropped);
  };

  const handlePublish = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile) {
      setUploadError('Sélectionnez ou déposez un fichier avant de publier.');
      return;
    }

    setUploadError(null);
    setUploadSuccess(null);
    setUploadPercent(0);

    const formData = new FormData();
    formData.append('file', selectedFile);
    formData.append('targetOs', targetOs);
    formData.append('category', category);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/files');
    xhr.setRequestHeader('Authorization', `Bearer ${session.token}`);

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        setUploadPercent(Math.round((ev.loaded / ev.total) * 100));
      }
    };

    xhr.onload = () => {
      setUploadPercent(null);
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const parsed = JSON.parse(xhr.responseText) as { file?: SharedFileMeta };
          if (parsed.file) {
            onFileUploaded(parsed.file);
            setUploadSuccess(`« ${parsed.file.name} » publié sur le Hub et prêt pour l’essaim P2P.`);
          }
          setSelectedFile(null);
          if (fileInputRef.current) fileInputRef.current.value = '';
        } catch {
          setUploadError('Réponse invalide du serveur.');
        }
      } else {
        try {
          const errJson = JSON.parse(xhr.responseText) as { error?: string };
          setUploadError(errJson.error || `Échec de publication (${xhr.status}).`);
        } catch {
          setUploadError(`Échec de publication (${xhr.status}).`);
        }
      }
    };

    xhr.onerror = () => {
      setUploadPercent(null);
      setUploadError('Connexion au Hub interrompue pendant le transfert.');
    };

    xhr.send(formData);
  };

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
    <main className="mx-auto max-w-7xl px-4 sm:px-6 py-8 space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-950 dark:text-white">
            Espace Professeur — {session.displayName}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Publiez vos supports de cours et logiciels lourds par OS cible, puis collectez les devoirs de la classe.
          </p>
        </div>
        <div className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
          {files.length} ressource(s) · {submissions.length} devoir(s) reçu(s)
        </div>
      </div>

      {/* Upload + Dropbox 2-column layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Drag-and-Drop Publisher */}
        <section
          aria-labelledby="upload-section-heading"
          className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6"
        >
          <h2
            id="upload-section-heading"
            className="text-lg font-bold text-slate-950 dark:text-white"
          >
            Publier un support ou un logiciel lourd
          </h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Les fichiers volumineux sont découpés automatiquement en chunks (1 Mo au-delà de 50 Mo, 256 Ko dès 512 Ko) pour l’essaimage WebRTC.
          </p>

          <form onSubmit={handlePublish} className="mt-5 space-y-4">
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              className={`rounded-xl border-2 border-dashed p-6 text-center transition-colors ${
                isDragging
                  ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30'
                  : 'border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950/50'
              }`}
            >
              <Upload className="w-7 h-7 mx-auto text-slate-400" aria-hidden="true" />
              <p className="mt-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                {selectedFile
                  ? `${selectedFile.name} (${formatBytes(selectedFile.size)})`
                  : 'Glissez-déposez un fichier ici (.pdf, .pptx, .exe, .dmg, .deb, .apk)'}
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Jusqu’à 2 Go par fichier · Stockage local temporaire sur le Hub
              </p>
              <div className="mt-4">
                <label
                  htmlFor="teacher-file-input"
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 px-4 py-2 text-xs font-semibold text-slate-900 dark:text-slate-100 cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
                  Choisir un fichier
                </label>
                <input
                  ref={fileInputRef}
                  id="teacher-file-input"
                  type="file"
                  className="sr-only"
                  onChange={(e) => pickFile(e.target.files?.[0] ?? null)}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="resource-category"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Type de ressource
                </label>
                <select
                  id="resource-category"
                  value={category}
                  onChange={(e) => setCategory(e.target.value as ResourceCategory)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2.5 text-sm text-slate-950 dark:text-white focus:border-blue-600 focus:outline-none"
                >
                  {CATEGORY_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {getCategoryLabel(opt)}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="resource-os"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Système d’exploitation cible
                </label>
                <select
                  id="resource-os"
                  value={targetOs}
                  onChange={(e) => setTargetOs(e.target.value as TargetOS)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2.5 text-sm text-slate-950 dark:text-white focus:border-blue-600 focus:outline-none"
                >
                  {OS_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {getOSLabel(opt)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {uploadPercent !== null && (
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs font-medium text-slate-700 dark:text-slate-300 tabular-nums">
                  <span>Transfert vers le Hub local…</span>
                  <span>{uploadPercent} %</span>
                </div>
                <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-blue-600 transition-all duration-150"
                    style={{ width: `${uploadPercent}%` }}
                  />
                </div>
              </div>
            )}

            {uploadError && (
              <div
                role="alert"
                className="rounded-lg border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/50 px-3.5 py-2.5 text-xs font-medium text-red-800 dark:text-red-200"
              >
                {uploadError}
              </div>
            )}

            {uploadSuccess && (
              <div
                role="status"
                className="rounded-lg border border-emerald-300 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/50 px-3.5 py-2.5 text-xs font-medium text-emerald-800 dark:text-emerald-200"
              >
                {uploadSuccess}
              </div>
            )}

            <button
              type="submit"
              disabled={uploadPercent !== null}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 px-5 py-2.5 text-sm font-semibold text-white transition-colors cursor-pointer min-h-[42px]"
            >
              <Upload className="w-4 h-4" aria-hidden="true" />
              Publier pour toute la classe
            </button>
          </form>
        </section>

        {/* Right: Homework Dropzone Control */}
        <section
          aria-labelledby="dropbox-section-heading"
          className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6"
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
                      href={`/api/dropbox/submissions/${encodeURIComponent(sub.id)}/download?token=${encodeURIComponent(session.token)}`}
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

      {/* Published Resources Catalog */}
      <section
        aria-labelledby="catalog-heading"
        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 id="catalog-heading" className="text-lg font-bold text-slate-950 dark:text-white">
            Ressources publiées sur le Hub
          </h2>
          <div className="flex flex-wrap items-center gap-3">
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
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-8 pr-3 py-1.5 text-xs text-slate-900 dark:text-white focus:border-blue-600 focus:outline-none"
              />
            </div>

            <select
              value={osFilter}
              onChange={(e) => setOsFilter(e.target.value as TargetOS | 'filter_all')}
              aria-label="Filtrer par système d'exploitation"
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-200"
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
          <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
            Aucune ressource ne correspond à votre filtre. Publiez un fichier ci-dessus.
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
                    <td className="px-6 py-3.5 text-right font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400">
                      {file.isChunkedP2P
                        ? `${file.totalChunks} chunks (${formatBytes(file.chunkSize)})`
                        : 'Flux direct HTTP'}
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
        )}
      </section>
    </main>
  );
};
