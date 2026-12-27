import React, { useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  FileUp,
  FolderArchive,
  FolderOpen,
  FolderUp,
  Upload,
  X,
} from 'lucide-react';
import type { ResourceCategory, SharedFileMeta, TargetOS } from '../types/mesh.ts';
import { formatBytes, formatSpeed } from '../utils/formatters.ts';
import {
  getCategoryLabel,
  getOSLabel,
  inferCategoryFromFilename,
  inferTargetOSFromFilename,
} from '../utils/osDetect.ts';
import { hubUrl } from '../utils/hubOrigin.ts';
import {
  buildStoreZipBlob,
  entriesFromFolderFileList,
  extractDroppedSelection,
  extractFolderSummary,
  type FolderZipEntry,
} from '../utils/folderArchive.ts';

interface ResourceUploaderProps {
  token: string;
  inputId: string;
  heading?: string;
  subtitle?: string;
  onFileUploaded: (file: SharedFileMeta) => void;
}

const OS_OPTIONS: TargetOS[] = ['all', 'windows', 'macos', 'linux', 'android', 'ios'];
const CATEGORY_OPTIONS: ResourceCategory[] = ['course', 'software', 'archive'];
const CHUNKED_UPLOAD_THRESHOLD_BYTES = 16 * 1024 * 1024; // > 16 Mo -> 16 Mo streaming chunks
const DEFAULT_UPLOAD_CHUNK_BYTES = 16 * 1024 * 1024;

type UploadSelection =
  | { kind: 'files'; files: File[] }
  | { kind: 'folder'; entries: FolderZipEntry[] };

interface UploadProgressInfo {
  phase: 'packing' | 'uploading';
  label: string;
  percent: number;
  uploadedBytes: number;
  totalBytes: number;
  speedBytesPerSec: number;
}

// Type helper for non-standard but universally supported folder picker attributes
const FOLDER_INPUT_ATTRS = {
  webkitdirectory: '',
  directory: '',
} as unknown as React.InputHTMLAttributes<HTMLInputElement>;

export const ResourceUploader: React.FC<ResourceUploaderProps> = ({
  token,
  inputId,
  heading = 'Partager des fichiers ou un dossier complet',
  subtitle = 'Seuls les fichiers ou dossiers que vous déposez ici sont visibles sur le réseau local.',
  onFileUploaded,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const activeUploadIdRef = useRef<string | null>(null);
  const activeXhrRef = useRef<XMLHttpRequest | null>(null);

  const [selection, setSelection] = useState<UploadSelection | null>(null);
  const [targetOs, setTargetOs] = useState<TargetOS>('all');
  const [category, setCategory] = useState<ResourceCategory>('course');
  const [isDragging, setIsDragging] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<UploadProgressInfo | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null);

  const folderSummary = useMemo(
    () => (selection?.kind === 'folder' ? extractFolderSummary(selection.entries) : null),
    [selection]
  );

  const filesTotalBytes = useMemo(
    () =>
      selection?.kind === 'files'
        ? selection.files.reduce((sum, f) => sum + f.size, 0)
        : 0,
    [selection]
  );

  const clearInputs = () => {
    setSelection(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (folderInputRef.current) folderInputRef.current.value = '';
  };

  const pickFiles = (fileList: FileList | File[] | null) => {
    const list = fileList ? Array.from(fileList) : [];
    setUploadError(null);
    setUploadSuccess(null);
    if (list.length === 0) {
      setSelection(null);
      return;
    }
    setSelection({ kind: 'files', files: list });
    if (list.length === 1) {
      setTargetOs(inferTargetOSFromFilename(list[0].name));
      setCategory(inferCategoryFromFilename(list[0].name));
    } else {
      setTargetOs('all');
      setCategory('course');
    }
  };

  const pickFolderEntries = (entries: FolderZipEntry[]) => {
    setUploadError(null);
    setUploadSuccess(null);
    if (entries.length === 0) {
      setSelection(null);
      setUploadError('Le dossier sélectionné est vide (aucun fichier trouvé).');
      return;
    }
    setSelection({ kind: 'folder', entries });
    setTargetOs('all');
    setCategory('archive');
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    setUploadError(null);
    setUploadSuccess(null);
    try {
      const dropped = await extractDroppedSelection(e.dataTransfer);
      if (dropped.kind === 'folder') {
        pickFolderEntries(dropped.entries);
      } else if (dropped.files.length > 0) {
        pickFiles(dropped.files);
      }
    } catch {
      const fallback = Array.from(e.dataTransfer.files || []);
      if (fallback.length > 0) pickFiles(fallback);
    }
  };

  const handleCancelUpload = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    if (activeXhrRef.current) {
      activeXhrRef.current.abort();
      activeXhrRef.current = null;
    }
    const uploadId = activeUploadIdRef.current;
    activeUploadIdRef.current = null;
    if (uploadId) {
      fetch(hubUrl(`/api/files/upload/${encodeURIComponent(uploadId)}`), {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => undefined);
    }
    setUploadProgress(null);
    setUploadError('Transfert annulé.');
  };

  const uploadViaChunks = async (
    file: File,
    labelPrefix: string,
    overrideMeta?: { targetOs: TargetOS; category: ResourceCategory }
  ): Promise<SharedFileMeta> => {
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const startedAt = performance.now();

    const initRes = await fetch(hubUrl('/api/files/upload/init'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        name: file.name,
        size: file.size,
        mimeType: file.type || 'application/octet-stream',
        targetOs: overrideMeta?.targetOs ?? targetOs,
        category: overrideMeta?.category ?? category,
      }),
      signal: controller.signal,
    });

    const initData = (await initRes.json().catch(() => ({}))) as {
      uploadId?: string;
      chunkSize?: number;
      error?: string;
    };

    if (!initRes.ok || !initData.uploadId) {
      throw new Error(initData.error || `Impossible d’initialiser le transfert (${initRes.status}).`);
    }

    const uploadId = initData.uploadId;
    activeUploadIdRef.current = uploadId;
    const chunkSize = initData.chunkSize || DEFAULT_UPLOAD_CHUNK_BYTES;

    try {
      let offset = 0;
      while (offset < file.size) {
        if (controller.signal.aborted) {
          throw new DOMException('Transfert annulé', 'AbortError');
        }

        const end = Math.min(file.size, offset + chunkSize);
        const slice = file.slice(offset, end);

        let chunkOk = false;
        let lastErr = 'Erreur lors de l’envoi d’un bloc.';
        for (let attempt = 0; attempt < 3; attempt++) {
          if (controller.signal.aborted) {
            throw new DOMException('Transfert annulé', 'AbortError');
          }
          try {
            const putRes = await fetch(
              hubUrl(`/api/files/upload/${encodeURIComponent(uploadId)}/chunk`),
              {
                method: 'PUT',
                headers: {
                  Authorization: `Bearer ${token}`,
                  'Content-Type': 'application/octet-stream',
                  'X-Upload-Offset': String(offset),
                },
                body: slice,
                signal: controller.signal,
              }
            );
            if (putRes.ok) {
              chunkOk = true;
              break;
            }
            const errBody = (await putRes.json().catch(() => ({}))) as { error?: string };
            lastErr = errBody.error || `Échec d’écriture du bloc (${putRes.status}).`;
            if (putRes.status >= 400 && putRes.status < 500 && putRes.status !== 408) {
              throw new Error(lastErr);
            }
          } catch (err) {
            if (err instanceof DOMException && err.name === 'AbortError') throw err;
            lastErr = err instanceof Error ? err.message : lastErr;
            if (attempt < 2) {
              await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
            }
          }
        }

        if (!chunkOk) {
          throw new Error(lastErr);
        }

        offset = end;
        const elapsedSec = Math.max(0.05, (performance.now() - startedAt) / 1000);
        setUploadProgress({
          phase: 'uploading',
          label: labelPrefix,
          percent: Math.min(99, Math.round((offset / file.size) * 100)),
          uploadedBytes: offset,
          totalBytes: file.size,
          speedBytesPerSec: Math.round(offset / elapsedSec),
        });
      }

      const completeRes = await fetch(
        hubUrl(`/api/files/upload/${encodeURIComponent(uploadId)}/complete`),
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
        }
      );

      const completeData = (await completeRes.json().catch(() => ({}))) as {
        file?: SharedFileMeta;
        error?: string;
      };

      if (!completeRes.ok || !completeData.file) {
        throw new Error(completeData.error || `Échec de finalisation (${completeRes.status}).`);
      }

      activeUploadIdRef.current = null;
      abortControllerRef.current = null;
      return completeData.file;
    } catch (err) {
      const idToClean = activeUploadIdRef.current;
      activeUploadIdRef.current = null;
      abortControllerRef.current = null;
      if (idToClean) {
        fetch(hubUrl(`/api/files/upload/${encodeURIComponent(idToClean)}`), {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        }).catch(() => undefined);
      }
      throw err;
    }
  };

  const uploadViaSinglePost = (
    file: File,
    labelPrefix: string,
    overrideMeta?: { targetOs: TargetOS; category: ResourceCategory }
  ): Promise<SharedFileMeta> =>
    new Promise((resolve, reject) => {
      const startedAt = performance.now();
      const formData = new FormData();
      formData.append('file', file);
      formData.append('targetOs', overrideMeta?.targetOs ?? targetOs);
      formData.append('category', overrideMeta?.category ?? category);

      const xhr = new XMLHttpRequest();
      activeXhrRef.current = xhr;
      xhr.open('POST', hubUrl('/api/files'));
      xhr.setRequestHeader('Authorization', `Bearer ${token}`);

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable) {
          const elapsedSec = Math.max(0.05, (performance.now() - startedAt) / 1000);
          setUploadProgress({
            phase: 'uploading',
            label: labelPrefix,
            percent: Math.round((ev.loaded / ev.total) * 100),
            uploadedBytes: ev.loaded,
            totalBytes: ev.total,
            speedBytesPerSec: Math.round(ev.loaded / elapsedSec),
          });
        }
      };

      xhr.onload = () => {
        activeXhrRef.current = null;
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            const parsed = JSON.parse(xhr.responseText) as { file?: SharedFileMeta };
            if (parsed.file) {
              resolve(parsed.file);
            } else {
              reject(new Error('Réponse invalide du serveur.'));
            }
          } catch {
            reject(new Error('Réponse invalide du serveur.'));
          }
        } else {
          try {
            const errJson = JSON.parse(xhr.responseText) as { error?: string };
            reject(new Error(errJson.error || `Échec de publication (${xhr.status}).`));
          } catch {
            reject(new Error(`Échec de publication (${xhr.status}).`));
          }
        }
      };

      xhr.onerror = () => {
        activeXhrRef.current = null;
        reject(new Error('Connexion au Hub interrompue pendant le transfert.'));
      };

      xhr.onabort = () => {
        activeXhrRef.current = null;
        reject(new DOMException('Transfert annulé', 'AbortError'));
      };

      xhr.send(formData);
    });

  const uploadSingleFile = async (
    file: File,
    labelPrefix: string,
    overrideMeta?: { targetOs: TargetOS; category: ResourceCategory }
  ): Promise<SharedFileMeta> => {
    setUploadProgress({
      phase: 'uploading',
      label: labelPrefix,
      percent: 0,
      uploadedBytes: 0,
      totalBytes: file.size,
      speedBytesPerSec: 0,
    });
    if (file.size > CHUNKED_UPLOAD_THRESHOLD_BYTES) {
      return uploadViaChunks(file, labelPrefix, overrideMeta);
    }
    return uploadViaSinglePost(file, labelPrefix, overrideMeta);
  };

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selection) {
      setUploadError('Sélectionnez ou déposez un fichier ou un dossier complet avant de publier.');
      return;
    }

    setUploadError(null);
    setUploadSuccess(null);

    try {
      if (selection.kind === 'folder') {
        const summary = extractFolderSummary(selection.entries);
        const packController = new AbortController();
        abortControllerRef.current = packController;

        setUploadProgress({
          phase: 'packing',
          label: `Empaquetage du dossier « ${summary.folderName} » (0/${summary.fileCount} fichiers)…`,
          percent: 2,
          uploadedBytes: 0,
          totalBytes: summary.totalBytes,
          speedBytesPerSec: 0,
        });

        const zipBlob = await buildStoreZipBlob(selection.entries, {
          signal: packController.signal,
          onProgress: (processed, total) => {
            setUploadProgress({
              phase: 'packing',
              label: `Empaquetage du dossier « ${summary.folderName} » (${processed}/${total} fichiers)…`,
              percent: Math.min(99, Math.round((processed / Math.max(1, total)) * 100)),
              uploadedBytes: 0,
              totalBytes: summary.totalBytes,
              speedBytesPerSec: 0,
            });
          },
        });

        const archiveFile = new File([zipBlob], summary.archiveName, {
          type: 'application/zip',
        });

        const uploaded = await uploadSingleFile(
          archiveFile,
          `Envoi du dossier « ${summary.archiveName} »`,
          { targetOs, category }
        );

        setUploadProgress(null);
        onFileUploaded(uploaded);
        setUploadSuccess(
          `Dossier « ${summary.folderName} » (${summary.fileCount} fichier(s), arborescence complète) publié sous « ${uploaded.name} » et prêt pour l’essaim P2P.`
        );
        clearInputs();
        return;
      }

      // Single or multiple individual files
      const totalCount = selection.files.length;
      const uploadedFiles: SharedFileMeta[] = [];

      for (let i = 0; i < totalCount; i++) {
        const file = selection.files[i];
        const prefix =
          totalCount > 1
            ? `Envoi du fichier ${i + 1}/${totalCount} (${file.name})`
            : `Envoi vers le coffre temporaire du Hub`;
        const meta =
          totalCount > 1
            ? {
                targetOs:
                  targetOs === 'all' ? inferTargetOSFromFilename(file.name) : targetOs,
                category: inferCategoryFromFilename(file.name),
              }
            : { targetOs, category };
        const uploaded = await uploadSingleFile(file, prefix, meta);
        uploadedFiles.push(uploaded);
        onFileUploaded(uploaded);
      }

      setUploadProgress(null);
      if (uploadedFiles.length === 1) {
        const single = uploadedFiles[0];
        setUploadSuccess(
          single.isChunkedP2P
            ? `« ${single.name} » publié sur le réseau et prêt pour l’essaim P2P.`
            : `« ${single.name} » (${formatBytes(single.size)}) publié sur le réseau en flux direct HTTP Range.`
        );
      } else {
        setUploadSuccess(
          `${uploadedFiles.length} fichiers publiés sur le réseau et prêts pour l’essaim P2P.`
        );
      }
      clearInputs();
    } catch (err) {
      setUploadProgress(null);
      if (err instanceof DOMException && err.name === 'AbortError') {
        setUploadError('Transfert annulé.');
      } else {
        setUploadError(
          err instanceof Error
            ? err.message
            : 'Erreur lors de la publication sur le Hub.'
        );
      }
    }
  };

  const folderInputId = `${inputId}-folder`;

  return (
    <section
      aria-labelledby={`${inputId}-heading`}
      className="rounded-2xl border cm-card-amber p-5 sm:p-6"
    >
      <div>
        <h2
          id={`${inputId}-heading`}
          className="text-base sm:text-lg font-bold text-slate-950 dark:text-white"
        >
          {heading}
        </h2>
        <p className="mt-1 text-xs text-slate-600 dark:text-[#d9be93]">
          {subtitle}
        </p>
      </div>

      <form onSubmit={(e) => void handlePublish(e)} className="mt-5 space-y-4">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => void handleDrop(e)}
          className={`rounded-2xl border-2 border-dashed p-5 sm:p-7 text-center transition-colors ${
            isDragging
              ? 'border-amber-500 bg-amber-100/60 dark:bg-[#2d1e07]'
              : 'border-amber-500/70 dark:border-[#c27803]/85 bg-amber-50/45 dark:bg-[#1c1306]/85'
          }`}
        >
          {selection?.kind === 'folder' && folderSummary ? (
            <div
              data-testid="selected-folder-preview"
              className="rounded-xl border cm-card-emerald p-4 text-left space-y-2.5 max-w-2xl mx-auto"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="rounded-lg bg-emerald-100 dark:bg-[#0b3b2c] p-2 text-emerald-700 dark:text-[#34d399] shrink-0">
                    <FolderArchive className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-slate-950 dark:text-white truncate">
                      Dossier « {folderSummary.folderName}/ »
                    </p>
                    <p className="text-xs text-slate-600 dark:text-[#96b8ab] tabular-nums">
                      {folderSummary.fileCount} fichier(s) · {formatBytes(folderSummary.totalBytes)} · Prêt pour l’envoi
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={clearInputs}
                  aria-label="Retirer le dossier sélectionné"
                  className="inline-flex items-center gap-1 rounded-lg border cm-inset px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#10253a] cursor-pointer shrink-0"
                >
                  <X className="w-3 h-3" aria-hidden="true" />
                  Effacer
                </button>
              </div>
              <p className="text-xs text-slate-600 dark:text-[#b6dfd0]">
                Empaqueté automatiquement en{' '}
                <strong className="font-mono text-slate-900 dark:text-white">
                  {folderSummary.archiveName}
                </strong>{' '}
                en conservant toute l’arborescence.
              </p>
              {folderSummary.samplePaths.length > 0 && (
                <div className="flex flex-wrap gap-1.5 text-[11px] font-mono text-slate-600 dark:text-[#96b8ab]">
                  {folderSummary.samplePaths.map((p) => (
                    <span
                      key={p}
                      className="rounded-md bg-white/80 dark:bg-[#091c17] border border-emerald-200/70 dark:border-[#185943] px-2 py-0.5 max-w-[240px] truncate"
                    >
                      {p}
                    </span>
                  ))}
                  {folderSummary.fileCount > folderSummary.samplePaths.length && (
                    <span className="px-1.5 py-0.5">
                      +{folderSummary.fileCount - folderSummary.samplePaths.length} autre(s)
                    </span>
                  )}
                </div>
              )}
            </div>
          ) : selection?.kind === 'files' && selection.files.length > 0 ? (
            <div className="rounded-xl border cm-card-emerald p-4 text-left flex items-center justify-between gap-3 max-w-xl mx-auto">
              <div className="flex items-center gap-3 min-w-0">
                <div className="rounded-lg bg-emerald-100 dark:bg-[#0b3b2c] p-2 text-emerald-700 dark:text-[#34d399] shrink-0">
                  <FileUp className="w-5 h-5" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-bold text-slate-950 dark:text-white truncate">
                    {selection.files.length === 1
                      ? selection.files[0].name
                      : `${selection.files.length} fichiers sélectionnés`}
                  </p>
                  <p className="text-xs text-slate-600 dark:text-[#96b8ab] tabular-nums">
                    {selection.files.length === 1
                      ? `${formatBytes(selection.files[0].size)} · Prêt pour l’envoi`
                      : `${formatBytes(filesTotalBytes)} · Prêts pour l’envoi`}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={clearInputs}
                aria-label="Effacer la sélection"
                className="inline-flex items-center gap-1 rounded-lg border cm-inset px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#10253a] cursor-pointer shrink-0"
              >
                <X className="w-3 h-3" aria-hidden="true" />
                Effacer
              </button>
            </div>
          ) : (
            <>
              <Upload className="w-8 h-8 mx-auto text-amber-600 dark:text-[#f59e0b]" aria-hidden="true" />
              <p className="mt-2.5 text-sm sm:text-base font-bold text-slate-950 dark:text-white">
                Choisir un fichier ou un dossier sur l’appareil
              </p>
              <p className="mt-1 text-xs text-slate-600 dark:text-[#d9be93]">
                Transfert local instantané sans données mobiles · Tous formats
              </p>
            </>
          )}

          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            <label
              htmlFor={inputId}
              className="inline-flex items-center gap-2 rounded-xl border border-amber-400/70 dark:border-[#a3670c] bg-white dark:bg-[#2a1b07] hover:bg-amber-50 dark:hover:bg-[#3a260a] px-4 py-2 text-xs font-bold text-slate-900 dark:text-[#fde68a] cursor-pointer transition-colors"
            >
              <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
              Choisir des fichiers
            </label>
            <input
              ref={fileInputRef}
              id={inputId}
              type="file"
              multiple
              className="sr-only"
              onChange={(e) => pickFiles(e.target.files)}
            />

            <label
              htmlFor={folderInputId}
              className="inline-flex items-center gap-2 rounded-xl border border-blue-300 dark:border-[#3465c8] bg-blue-50 dark:bg-[#0d2250] hover:bg-blue-100 dark:hover:bg-[#14306b] px-4 py-2 text-xs font-bold text-blue-800 dark:text-[#cfe1ff] cursor-pointer transition-colors"
            >
              <FolderUp className="w-3.5 h-3.5" aria-hidden="true" />
              Choisir un dossier complet
            </label>
            <input
              ref={folderInputRef}
              id={folderInputId}
              data-testid={`${inputId}-folder-input`}
              type="file"
              multiple
              {...FOLDER_INPUT_ATTRS}
              className="sr-only"
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  pickFolderEntries(entriesFromFolderFileList(e.target.files));
                }
              }}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label
              htmlFor={`${inputId}-category`}
              className="block text-xs font-semibold text-slate-700 dark:text-[#f4dbb2] mb-1.5"
            >
              Type de ressource
            </label>
            <div className="relative">
              <select
                id={`${inputId}-category`}
                value={category}
                onChange={(e) => setCategory(e.target.value as ResourceCategory)}
                className="w-full appearance-none rounded-xl border cm-inset pl-3.5 pr-9 py-2.5 text-sm text-slate-950 dark:text-white focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-500/25 cursor-pointer"
              >
                {CATEGORY_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {getCategoryLabel(opt)}
                  </option>
                ))}
              </select>
              <ChevronDown
                className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500 dark:text-[#d9be93]"
                aria-hidden="true"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor={`${inputId}-os`}
              className="block text-xs font-semibold text-slate-700 dark:text-[#f4dbb2] mb-1.5"
            >
              Système d’exploitation cible
            </label>
            <div className="relative">
              <select
                id={`${inputId}-os`}
                value={targetOs}
                onChange={(e) => setTargetOs(e.target.value as TargetOS)}
                className="w-full appearance-none rounded-xl border cm-inset pl-3.5 pr-9 py-2.5 text-sm text-slate-950 dark:text-white focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-500/25 cursor-pointer"
              >
                {OS_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {getOSLabel(opt)}
                  </option>
                ))}
              </select>
              <ChevronDown
                className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500 dark:text-[#d9be93]"
                aria-hidden="true"
              />
            </div>
          </div>
        </div>

        {uploadProgress !== null && (
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-slate-700 dark:text-[#f4dbb2] tabular-nums">
              <span>
                {uploadProgress.phase === 'packing'
                  ? uploadProgress.label
                  : `${uploadProgress.label} (${formatBytes(uploadProgress.uploadedBytes)} / ${formatBytes(uploadProgress.totalBytes)}${
                      uploadProgress.speedBytesPerSec > 0
                        ? ` · ${formatSpeed(uploadProgress.speedBytesPerSec)}`
                        : ''
                    })`}
              </span>
              <span className="font-mono font-semibold">{uploadProgress.percent} %</span>
            </div>
            <div className="h-2.5 rounded-full bg-slate-200 dark:bg-[#091224] overflow-hidden">
              <div
                className={`h-full transition-all duration-150 ${
                  uploadProgress.phase === 'packing' ? 'bg-[#2fb37c]' : 'bg-[#e88c0d]'
                }`}
                style={{ width: `${Math.max(uploadProgress.percent, 2)}%` }}
              />
            </div>
          </div>
        )}

        {uploadError && (
          <div
            role="alert"
            className="rounded-xl border border-red-300 dark:border-red-800/80 bg-red-50 dark:bg-red-950/50 px-3.5 py-2.5 text-xs font-medium text-red-800 dark:text-red-200"
          >
            {uploadError}
          </div>
        )}

        {uploadSuccess && (
          <div
            role="status"
            className="rounded-xl border border-emerald-300 dark:border-[#1f9d6d] bg-emerald-50 dark:bg-[#082d22] px-3.5 py-2.5 text-xs font-medium text-emerald-800 dark:text-[#6ee7b7]"
          >
            {uploadSuccess}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={uploadProgress !== null}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#e88c0d] hover:bg-[#f59e0b] disabled:opacity-60 px-6 py-2.5 text-sm font-bold text-[#140b02] transition-colors cursor-pointer min-h-[44px] w-full sm:w-auto"
          >
            {selection?.kind === 'folder' ? (
              <FolderArchive className="w-4 h-4" aria-hidden="true" />
            ) : (
              <Upload className="w-4 h-4" aria-hidden="true" />
            )}
            {uploadProgress !== null
              ? uploadProgress.phase === 'packing'
                ? 'Empaquetage du dossier…'
                : 'Transfert en cours…'
              : selection?.kind === 'folder'
                ? 'Publier le dossier complet (.zip)'
                : selection?.kind === 'files' && selection.files.length > 1
                  ? `Publier les ${selection.files.length} fichiers`
                  : 'Publier sur le réseau local'}
          </button>

          {uploadProgress !== null && (
            <button
              type="button"
              onClick={handleCancelUpload}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-300 dark:border-red-800/80 bg-red-50 dark:bg-red-950/45 hover:bg-red-100 dark:hover:bg-red-950/75 px-4 py-2.5 text-xs font-semibold text-red-700 dark:text-red-300 transition-colors cursor-pointer min-h-[44px] w-full sm:w-auto"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
              Annuler le transfert
            </button>
          )}
        </div>
      </form>
    </section>
  );
};
