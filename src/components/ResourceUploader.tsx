import React, { useRef, useState } from 'react';
import { FolderOpen, ShieldCheck, Upload, X } from 'lucide-react';
import type { ResourceCategory, SharedFileMeta, TargetOS } from '../types/mesh.ts';
import { formatBytes, formatSpeed } from '../utils/formatters.ts';
import {
  getCategoryLabel,
  getOSLabel,
  inferCategoryFromFilename,
  inferTargetOSFromFilename,
} from '../utils/osDetect.ts';

interface ResourceUploaderProps {
  token: string;
  inputId: string;
  heading?: string;
  subtitle?: string;
  onFileUploaded: (file: SharedFileMeta) => void;
}

const OS_OPTIONS: TargetOS[] = ['all', 'windows', 'macos', 'linux', 'android', 'ios'];
const CATEGORY_OPTIONS: ResourceCategory[] = ['course', 'software', 'archive'];
const CHUNKED_UPLOAD_THRESHOLD_BYTES = 16 * 1024 * 1024; // > 16 Mo -> 16 Mo streaming chunks (handles 5 Go, 7 Go, 50 Go safely)
const DEFAULT_UPLOAD_CHUNK_BYTES = 16 * 1024 * 1024;

interface UploadProgressInfo {
  percent: number;
  uploadedBytes: number;
  totalBytes: number;
  speedBytesPerSec: number;
}

export const ResourceUploader: React.FC<ResourceUploaderProps> = ({
  token,
  inputId,
  heading = 'Partager un fichier depuis votre ordinateur',
  subtitle = 'Seuls les fichiers que vous déposez ici sont visibles et téléchargeables sur le réseau local.',
  onFileUploaded,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const activeUploadIdRef = useRef<string | null>(null);
  const activeXhrRef = useRef<XMLHttpRequest | null>(null);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [targetOs, setTargetOs] = useState<TargetOS>('all');
  const [category, setCategory] = useState<ResourceCategory>('course');
  const [isDragging, setIsDragging] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<UploadProgressInfo | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null);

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
      fetch(`/api/files/upload/${encodeURIComponent(uploadId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => undefined);
    }
    setUploadProgress(null);
    setUploadError('Transfert annulé.');
  };

  const uploadViaChunks = async (file: File): Promise<void> => {
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const startedAt = performance.now();

    const initRes = await fetch('/api/files/upload/init', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        name: file.name,
        size: file.size,
        mimeType: file.type || 'application/octet-stream',
        targetOs,
        category,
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
            const putRes = await fetch(`/api/files/upload/${encodeURIComponent(uploadId)}/chunk`, {
              method: 'PUT',
              headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/octet-stream',
                'X-Upload-Offset': String(offset),
              },
              body: slice,
              signal: controller.signal,
            });
            if (putRes.ok) {
              chunkOk = true;
              break;
            }
            const errBody = (await putRes.json().catch(() => ({}))) as { error?: string };
            lastErr = errBody.error || `Échec d’écriture du bloc (${putRes.status}).`;
            // Do not retry client/capacity errors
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
          percent: Math.min(99, Math.round((offset / file.size) * 100)),
          uploadedBytes: offset,
          totalBytes: file.size,
          speedBytesPerSec: Math.round(offset / elapsedSec),
        });
      }

      const completeRes = await fetch(`/api/files/upload/${encodeURIComponent(uploadId)}/complete`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        signal: controller.signal,
      });

      const completeData = (await completeRes.json().catch(() => ({}))) as {
        file?: SharedFileMeta;
        error?: string;
      };

      if (!completeRes.ok || !completeData.file) {
        throw new Error(completeData.error || `Échec de finalisation (${completeRes.status}).`);
      }

      activeUploadIdRef.current = null;
      abortControllerRef.current = null;
      setUploadProgress(null);
      onFileUploaded(completeData.file);
      setUploadSuccess(
        completeData.file.isChunkedP2P
          ? `« ${completeData.file.name} » publié sur le réseau et prêt pour l’essaim P2P.`
          : `« ${completeData.file.name} » (${formatBytes(completeData.file.size)}) publié sur le réseau en flux direct HTTP Range.`
      );
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    } catch (err) {
      const idToClean = activeUploadIdRef.current;
      activeUploadIdRef.current = null;
      abortControllerRef.current = null;
      if (idToClean) {
        fetch(`/api/files/upload/${encodeURIComponent(idToClean)}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        }).catch(() => undefined);
      }
      throw err;
    }
  };

  const uploadViaSinglePost = (file: File): void => {
    const startedAt = performance.now();
    const formData = new FormData();
    formData.append('file', file);
    formData.append('targetOs', targetOs);
    formData.append('category', category);

    const xhr = new XMLHttpRequest();
    activeXhrRef.current = xhr;
    xhr.open('POST', '/api/files');
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        const elapsedSec = Math.max(0.05, (performance.now() - startedAt) / 1000);
        setUploadProgress({
          percent: Math.round((ev.loaded / ev.total) * 100),
          uploadedBytes: ev.loaded,
          totalBytes: ev.total,
          speedBytesPerSec: Math.round(ev.loaded / elapsedSec),
        });
      }
    };

    xhr.onload = () => {
      activeXhrRef.current = null;
      setUploadProgress(null);
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const parsed = JSON.parse(xhr.responseText) as { file?: SharedFileMeta };
          if (parsed.file) {
            onFileUploaded(parsed.file);
            setUploadSuccess(`« ${parsed.file.name} » publié sur le réseau et prêt pour l’essaim P2P.`);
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
      activeXhrRef.current = null;
      setUploadProgress(null);
      setUploadError('Connexion au Hub interrompue pendant le transfert.');
    };

    xhr.onabort = () => {
      activeXhrRef.current = null;
      setUploadProgress(null);
    };

    xhr.send(formData);
  };

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile) {
      setUploadError('Sélectionnez ou déposez un fichier de votre ordinateur avant de publier.');
      return;
    }

    setUploadError(null);
    setUploadSuccess(null);
    setUploadProgress({
      percent: 0,
      uploadedBytes: 0,
      totalBytes: selectedFile.size,
      speedBytesPerSec: 0,
    });

    if (selectedFile.size > CHUNKED_UPLOAD_THRESHOLD_BYTES) {
      try {
        await uploadViaChunks(selectedFile);
      } catch (err) {
        setUploadProgress(null);
        if (err instanceof DOMException && err.name === 'AbortError') {
          setUploadError('Transfert annulé.');
        } else {
          setUploadError(
            err instanceof Error
              ? err.message
              : 'Erreur lors de la publication du fichier volumineux.'
          );
        }
      }
      return;
    }

    uploadViaSinglePost(selectedFile);
  };

  return (
    <section
      aria-labelledby={`${inputId}-heading`}
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2
            id={`${inputId}-heading`}
            className="text-lg font-bold text-slate-950 dark:text-white"
          >
            {heading}
          </h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {subtitle}
          </p>
        </div>
        <div className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
          <ShieldCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>Disque local isolé · jusqu’à 50 Go</span>
        </div>
      </div>

      <form onSubmit={(e) => void handlePublish(e)} className="mt-5 space-y-4">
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
              : 'Glissez-déposez un fichier depuis votre PC (.pdf, .exe, .dmg, .iso, .zip, .mp4 — jusqu’à 50 Go)'}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Transfert par blocs de 16 Mo sans limite de taille navigateur · Aucun accès aux autres dossiers de votre ordinateur
          </p>
          <div className="mt-4">
            <label
              htmlFor={inputId}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 px-4 py-2 text-xs font-semibold text-slate-900 dark:text-slate-100 cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
              Choisir un fichier sur l’ordinateur
            </label>
            <input
              ref={fileInputRef}
              id={inputId}
              type="file"
              className="sr-only"
              onChange={(e) => pickFile(e.target.files?.[0] ?? null)}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label
              htmlFor={`${inputId}-category`}
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
            >
              Type de ressource
            </label>
            <select
              id={`${inputId}-category`}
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
              htmlFor={`${inputId}-os`}
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
            >
              Système d’exploitation cible
            </label>
            <select
              id={`${inputId}-os`}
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

        {uploadProgress !== null && (
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 tabular-nums">
              <span>
                Envoi vers le coffre temporaire du Hub ({formatBytes(uploadProgress.uploadedBytes)} /{' '}
                {formatBytes(uploadProgress.totalBytes)}
                {uploadProgress.speedBytesPerSec > 0
                  ? ` · ${formatSpeed(uploadProgress.speedBytesPerSec)}`
                  : ''}
                )
              </span>
              <span className="font-mono font-semibold">{uploadProgress.percent} %</span>
            </div>
            <div className="h-2.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-blue-600 transition-all duration-150"
                style={{ width: `${Math.max(uploadProgress.percent, 2)}%` }}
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

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={uploadProgress !== null}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 px-5 py-2.5 text-sm font-semibold text-white transition-colors cursor-pointer min-h-[42px]"
          >
            <Upload className="w-4 h-4" aria-hidden="true" />
            {uploadProgress !== null ? 'Transfert en cours…' : 'Publier sur le réseau local'}
          </button>

          {uploadProgress !== null && (
            <button
              type="button"
              onClick={handleCancelUpload}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 hover:bg-red-100 dark:hover:bg-red-950/70 px-4 py-2.5 text-xs font-semibold text-red-700 dark:text-red-300 transition-colors cursor-pointer min-h-[42px]"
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
