import React, { useRef, useState } from 'react';
import { FolderOpen, ShieldCheck, Upload } from 'lucide-react';
import type { ResourceCategory, SharedFileMeta, TargetOS } from '../types/mesh.ts';
import { formatBytes } from '../utils/formatters.ts';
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

export const ResourceUploader: React.FC<ResourceUploaderProps> = ({
  token,
  inputId,
  heading = 'Partager un fichier depuis votre ordinateur',
  subtitle = 'Seuls les fichiers que vous déposez ici sont visibles et téléchargeables sur le réseau local.',
  onFileUploaded,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [targetOs, setTargetOs] = useState<TargetOS>('all');
  const [category, setCategory] = useState<ResourceCategory>('course');
  const [isDragging, setIsDragging] = useState(false);
  const [uploadPercent, setUploadPercent] = useState<number | null>(null);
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

  const handlePublish = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile) {
      setUploadError('Sélectionnez ou déposez un fichier de votre ordinateur avant de publier.');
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
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);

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
      setUploadPercent(null);
      setUploadError('Connexion au Hub interrompue pendant le transfert.');
    };

    xhr.send(formData);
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
          <span>Disque local isolé</span>
        </div>
      </div>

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
              : 'Glissez-déposez un fichier depuis votre PC (.pdf, .pptx, .exe, .dmg, .deb, .apk, .zip)'}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Copié dans l’espace temporaire isolé de la session · Aucun accès aux autres fichiers de votre ordinateur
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

        {uploadPercent !== null && (
          <div className="space-y-1.5">
            <div className="flex justify-between text-xs font-medium text-slate-700 dark:text-slate-300 tabular-nums">
              <span>Envoi vers le coffre temporaire du Hub…</span>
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
          Publier sur le réseau local
        </button>
      </form>
    </section>
  );
};
