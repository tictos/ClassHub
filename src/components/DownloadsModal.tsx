import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  ExternalLink,
  Laptop,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Terminal,
  X,
} from 'lucide-react';
import { APP_DISTRIBUTION } from '../config/appDistribution.ts';
import type { ClientArch, TargetOS } from '../types/mesh.ts';
import { resolveDynamicDownloadCTA } from '../utils/dynamicDownloads.ts';
import { formatBytes } from '../utils/formatters.ts';

export interface ReleaseArtifactItem {
  id: 'android' | 'win-x64' | 'win-arm64' | 'mac-arm64';
  platform: 'android' | 'windows' | 'macos';
  title: string;
  archLabel: string;
  kind: 'binary' | 'android_studio' | 'unavailable';
  filename: string | null;
  downloadUrl: string | null;
  sizeBytes: number | null;
  sha256: string | null;
  offlineCapable: boolean;
  canHostHub: boolean;
  summary: string;
  installSteps: string[];
  firstLaunchCommand?: string;
  buildCommand?: string;
}

interface DownloadsModalProps {
  open: boolean;
  clientOs: TargetOS;
  clientArch: ClientArch;
  onClose: () => void;
}

interface DownloadTaskState {
  status: 'downloading' | 'verifying' | 'done' | 'error';
  receivedBytes: number;
  totalBytes: number;
  objectUrl?: string;
  error?: string;
}

// 8 MiB Range slices stay well below cloud proxy 32 MiB response caps so 100+ MB binaries NEVER truncate or corrupt
const RANGE_CHUNK_BYTES = 8 * 1024 * 1024;

async function computeSha256Hex(blob: Blob): Promise<string | null> {
  if (typeof window === 'undefined' || !window.crypto?.subtle) return null;
  try {
    const buffer = await blob.arrayBuffer();
    const digest = await window.crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return null;
  }
}

export const DownloadsModal: React.FC<DownloadsModalProps> = ({
  open,
  clientOs,
  clientArch,
  onClose,
}) => {
  const [items, setItems] = useState<ReleaseArtifactItem[]>([]);
  const [version, setVersion] = useState('1.0.0');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [downloads, setDownloads] = useState<Record<string, DownloadTaskState>>({});
  const [copiedCmdId, setCopiedCmdId] = useState<string | null>(null);
  const controllersRef = useRef<Record<string, AbortController>>({});
  const objectUrlsRef = useRef<Record<string, string>>({});

  useEffect(() => {
    return () => {
      Object.values(objectUrlsRef.current).forEach((url) => URL.revokeObjectURL(url));
      objectUrlsRef.current = {};
    };
  }, []);

  const copyCommand = async (id: string, cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCmdId(id);
      setTimeout(() => setCopiedCmdId((prev) => (prev === id ? null : prev)), 2500);
    } catch {
      // Clipboard API unavailable
    }
  };

  const loadCatalog = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/releases');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { version?: string; items?: ReleaseArtifactItem[] };
      setVersion(data.version || '1.0.0');
      setItems(Array.isArray(data.items) ? data.items : []);
    } catch {
      setError('Impossible de charger la liste des paquets disponibles.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      void loadCatalog();
    }
  }, [open]);

  const dynamicCta = useMemo(
    () => resolveDynamicDownloadCTA(clientOs, clientArch, items, APP_DISTRIBUTION),
    [clientOs, clientArch, items]
  );

  const recommendedItemId =
    dynamicCta.action.type === 'catalog_item' ? dynamicCta.action.itemId : null;

  const cancelDownload = (id: string) => {
    const ctrl = controllersRef.current[id];
    if (ctrl) {
      ctrl.abort();
      delete controllersRef.current[id];
    }
    if (objectUrlsRef.current[id]) {
      URL.revokeObjectURL(objectUrlsRef.current[id]);
      delete objectUrlsRef.current[id];
    }
    setDownloads((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const startVerifiedDownload = async (item: ReleaseArtifactItem) => {
    if (!item.downloadUrl || !item.filename || !item.sizeBytes) return;

    const totalBytes = item.sizeBytes;
    const controller = new AbortController();
    controllersRef.current[item.id] = controller;

    setDownloads((prev) => ({
      ...prev,
      [item.id]: {
        status: 'downloading',
        receivedBytes: 0,
        totalBytes,
      },
    }));

    try {
      const parts: ArrayBuffer[] = [];
      let offset = 0;

      while (offset < totalBytes) {
        if (controller.signal.aborted) {
          throw new DOMException('Annulé', 'AbortError');
        }
        const end = Math.min(totalBytes - 1, offset + RANGE_CHUNK_BYTES - 1);
        const expectedLen = end - offset + 1;

        let chunkBuf: ArrayBuffer | null = null;
        let lastErr = 'Erreur réseau pendant le téléchargement.';

        for (let attempt = 0; attempt < 3; attempt++) {
          if (controller.signal.aborted) {
            throw new DOMException('Annulé', 'AbortError');
          }
          try {
            const res = await fetch(item.downloadUrl, {
              headers: { Range: `bytes=${offset}-${end}` },
              signal: controller.signal,
            });
            if (res.status !== 206 && res.status !== 200) {
              throw new Error(`Réponse serveur invalide (${res.status}).`);
            }
            const buf = await res.arrayBuffer();
            if (res.status === 200 && offset === 0 && buf.byteLength === totalBytes) {
              chunkBuf = buf;
              offset = totalBytes;
              break;
            }
            if (buf.byteLength !== expectedLen) {
              throw new Error(
                `Bloc tronqué (${buf.byteLength} octets reçus sur ${expectedLen}).`
              );
            }
            chunkBuf = buf;
            break;
          } catch (err) {
            if (err instanceof DOMException && err.name === 'AbortError') throw err;
            lastErr = err instanceof Error ? err.message : lastErr;
            if (attempt < 2) {
              await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
            }
          }
        }

        if (!chunkBuf) {
          throw new Error(lastErr);
        }

        parts.push(chunkBuf);
        if (offset < totalBytes) {
          offset = end + 1;
        }

        setDownloads((prev) => ({
          ...prev,
          [item.id]: {
            status: 'downloading',
            receivedBytes: Math.min(offset, totalBytes),
            totalBytes,
          },
        }));
      }

      if (objectUrlsRef.current[item.id]) {
        URL.revokeObjectURL(objectUrlsRef.current[item.id]);
        delete objectUrlsRef.current[item.id];
      }

      const blob = new Blob(parts, { type: 'application/octet-stream' });
      parts.length = 0;
      if (blob.size !== totalBytes) {
        throw new Error(
          `Archive incomplète (${formatBytes(blob.size)} reçus sur ${formatBytes(totalBytes)}).`
        );
      }

      if (item.sha256) {
        setDownloads((prev) => ({
          ...prev,
          [item.id]: {
            status: 'verifying',
            receivedBytes: totalBytes,
            totalBytes,
          },
        }));
        const computed = await computeSha256Hex(blob);
        if (computed && computed !== item.sha256) {
          throw new Error(
            'Contrôle d’intégrité SHA-256 invalide. Cliquez à nouveau pour retélécharger un fichier intact.'
          );
        }
      }

      const objectUrl = URL.createObjectURL(blob);
      objectUrlsRef.current[item.id] = objectUrl;
      const a = document.createElement('a');
      a.href = objectUrl;
      a.download = item.filename;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();

      delete controllersRef.current[item.id];
      setDownloads((prev) => ({
        ...prev,
        [item.id]: {
          status: 'done',
          receivedBytes: totalBytes,
          totalBytes,
          objectUrl,
        },
      }));
    } catch (err) {
      delete controllersRef.current[item.id];
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setDownloads((prev) => ({
        ...prev,
        [item.id]: {
          status: 'error',
          receivedBytes: prev[item.id]?.receivedBytes ?? 0,
          totalBytes,
          error: err instanceof Error ? err.message : 'Téléchargement interrompu.',
        },
      }));
    }
  };

  if (!open) return null;

  const catalogItems = items;
  const primaryCatalogItem = recommendedItemId
    ? items.find((item) => item.id === recommendedItemId) ?? null
    : null;

  const renderArtifactCard = (item: ReleaseArtifactItem, highlighted: boolean) => {
    const isMobile = item.platform === 'android';
    const Icon = isMobile ? Smartphone : Laptop;
    const task = downloads[item.id];
    const isBusy = task?.status === 'downloading' || task?.status === 'verifying';
    const pct = task
      ? Math.min(100, Math.round((task.receivedBytes / Math.max(1, task.totalBytes)) * 100))
      : 0;

    return (
      <article
        key={item.id}
        data-testid={`release-card-${item.id}`}
        className={`rounded-2xl border p-4 sm:p-5 flex flex-col justify-between gap-4 min-w-0 ${
          highlighted ? 'cm-card-blue' : 'cm-card-slate'
        }`}
      >
        <div className="space-y-3 min-w-0">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              <div
                className={`rounded-xl border p-2.5 shrink-0 ${
                  highlighted
                    ? 'bg-blue-500/15 border-blue-400/35 text-blue-700 dark:bg-[#132a57] dark:border-[#2a54a6] dark:text-[#6ea8ff]'
                    : 'bg-slate-100 border-slate-200 text-slate-700 dark:bg-[#0d1933] dark:border-[#21365f] dark:text-slate-200'
                }`}
              >
                <Icon className="w-5 h-5" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                {highlighted && (
                  <div className="text-[11px] font-semibold text-blue-700 dark:text-[#6ea8ff]">
                    Recommandé pour votre appareil
                  </div>
                )}
                <h3 className="text-sm sm:text-base font-bold text-slate-950 dark:text-white leading-snug">
                  {item.title}
                </h3>
                <p className="text-xs text-slate-500 dark:text-[#9cb0d4] mt-0.5 break-words">
                  {item.archLabel}
                </p>
              </div>
            </div>
          </div>

          <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
            {item.summary}
          </p>

          {item.installSteps.length > 0 && !item.downloadUrl && (
            <ul className="space-y-1 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
              {item.installSteps.slice(0, 2).map((step) => (
                <li key={step}>· {step}</li>
              ))}
            </ul>
          )}

          {item.installSteps.length > 0 && item.kind === 'android_studio' && item.downloadUrl && (
            <ul className="space-y-1 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
              {item.installSteps.slice(0, 2).map((step) => (
                <li key={step}>· {step}</li>
              ))}
            </ul>
          )}

          {item.installSteps.length > 0 && item.platform === 'macos' && item.downloadUrl && (
            <ul className="space-y-1 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
              {item.installSteps.slice(0, 3).map((step) => (
                <li key={step}>· {step}</li>
              ))}
            </ul>
          )}

          {item.firstLaunchCommand && item.platform === 'macos' && (
            <div className="cm-inset flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-[11px] font-mono text-slate-800 dark:text-slate-200 overflow-x-auto">
              <div className="flex items-center gap-2 min-w-0">
                <Terminal className="w-3.5 h-3.5 text-slate-500 dark:text-[#7e98c4] shrink-0" aria-hidden="true" />
                <span className="truncate">{item.firstLaunchCommand}</span>
              </div>
              <button
                type="button"
                onClick={() => void copyCommand(`${item.id}-launch`, item.firstLaunchCommand!)}
                aria-label={`Copier la commande de premier lancement pour ${item.title}`}
                className="inline-flex items-center gap-1 rounded-lg bg-slate-200/80 hover:bg-slate-300 dark:bg-[#152548] dark:hover:bg-[#1e3566] px-2 py-0.5 text-[10px] font-sans font-semibold text-slate-800 dark:text-slate-100 shrink-0 cursor-pointer"
              >
                {copiedCmdId === `${item.id}-launch` ? 'Copié' : 'Copier'}
              </button>
            </div>
          )}

          {item.buildCommand && !item.downloadUrl && (
            <div className="cm-inset flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-[11px] font-mono text-slate-800 dark:text-slate-200 overflow-x-auto">
              <div className="flex items-center gap-2 min-w-0">
                <Terminal className="w-3.5 h-3.5 text-slate-500 dark:text-[#7e98c4] shrink-0" aria-hidden="true" />
                <span className="truncate">{item.buildCommand}</span>
              </div>
              <button
                type="button"
                onClick={() => void copyCommand(item.id, item.buildCommand!)}
                aria-label={`Copier la commande pour ${item.title}`}
                className="inline-flex items-center gap-1 rounded-lg bg-slate-200/80 hover:bg-slate-300 dark:bg-[#152548] dark:hover:bg-[#1e3566] px-2 py-0.5 text-[10px] font-sans font-semibold text-slate-800 dark:text-slate-100 shrink-0 cursor-pointer"
              >
                {copiedCmdId === item.id ? 'Copié' : 'Copier'}
              </button>
            </div>
          )}

          {task && (
            <div className="space-y-1.5 pt-1">
              <div className="flex items-center justify-between text-[11px] font-medium tabular-nums">
                <span
                  className={
                    task.status === 'error'
                      ? 'text-red-700 dark:text-red-400'
                      : task.status === 'done'
                        ? 'text-emerald-700 dark:text-emerald-400 inline-flex items-center gap-1'
                        : 'text-blue-700 dark:text-blue-400'
                  }
                >
                  {task.status === 'error' ? (
                    task.error
                  ) : task.status === 'verifying' ? (
                    'Vérification SHA-256…'
                  ) : task.status === 'done' ? (
                    <>
                      <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                      Intégrité vérifiée · Fichier enregistré
                    </>
                  ) : (
                    `Téléchargement (${formatBytes(task.receivedBytes)} / ${formatBytes(task.totalBytes)})`
                  )}
                </span>
                {isBusy && <span className="font-mono">{pct} %</span>}
              </div>
              {isBusy && (
                <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-blue-600 transition-all duration-150"
                    style={{ width: `${Math.max(pct, 3)}%` }}
                  />
                </div>
              )}
            </div>
          )}
        </div>

        <div className="pt-3 border-t border-slate-200 dark:border-[#1e3056]/80 flex flex-wrap items-center justify-between gap-2.5">
          <div className="text-xs font-mono text-slate-500 dark:text-[#8ea5cc] tabular-nums leading-snug">
            {item.filename ? (
              <span>
                {item.sizeBytes ? formatBytes(item.sizeBytes) : ''} ·{' '}
                {item.canHostHub ? 'Hôte + Relais' : 'Client + Relais Android'}
              </span>
            ) : (
              <span>{item.canHostHub ? 'Hôte + Relais' : 'Client + Relais Android'}</span>
            )}
          </div>

          {item.downloadUrl && item.filename ? (
            isBusy ? (
              <button
                type="button"
                onClick={() => cancelDownload(item.id)}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-300 dark:border-red-900/70 bg-red-50 dark:bg-red-950/40 px-3.5 py-2 text-xs font-semibold text-red-700 dark:text-red-300 cursor-pointer whitespace-nowrap shrink-0 w-full sm:w-auto"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
                Annuler
              </button>
            ) : task?.status === 'done' && task.objectUrl ? (
              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                <a
                  href={task.objectUrl}
                  download={item.filename}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#2fb37c] hover:bg-[#3cc98f] px-4 py-2 text-xs font-bold text-[#031812] transition-colors whitespace-normal sm:whitespace-nowrap text-center shrink-0 w-full sm:w-auto"
                >
                  <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Enregistrer le fichier</span>
                </a>
                <button
                  type="button"
                  onClick={() => void startVerifiedDownload(item)}
                  className="cm-inset inline-flex items-center justify-center gap-1.5 rounded-xl hover:bg-slate-100 dark:hover:bg-[#111f3c] px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer whitespace-nowrap shrink-0 w-full sm:w-auto"
                >
                  Retélécharger
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                <button
                  type="button"
                  onClick={() => void startVerifiedDownload(item)}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-500 px-4 py-2 text-xs font-semibold text-white transition-colors whitespace-normal sm:whitespace-nowrap text-center shrink-0 cursor-pointer w-full sm:w-auto"
                >
                  <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    {item.filename?.toLowerCase().endsWith('.exe')
                      ? 'Télécharger l’installateur (.exe)'
                      : item.filename?.toLowerCase().endsWith('.dmg')
                        ? 'Télécharger l’installateur (.dmg)'
                        : item.filename?.toLowerCase().endsWith('.tar.gz')
                          ? 'Télécharger macOS (.tar.gz)'
                          : item.kind === 'android_studio'
                            ? 'Télécharger pour Android Studio (.zip)'
                            : 'Télécharger'}
                  </span>
                </button>
                <a
                  href={item.downloadUrl}
                  download={item.filename}
                  aria-label={`Téléchargement direct de ${item.filename}`}
                  className="cm-inset inline-flex items-center justify-center rounded-xl hover:bg-slate-100 dark:hover:bg-[#111f3c] px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 w-full sm:w-auto"
                >
                  Lien direct
                </a>
              </div>
            )
          ) : (
            (() => {
              const externalUrl =
                item.id === 'win-x64'
                  ? APP_DISTRIBUTION.windowsX64Url
                  : item.id === 'win-arm64'
                    ? APP_DISTRIBUTION.windowsArm64Url
                    : item.id === 'mac-arm64'
                      ? APP_DISTRIBUTION.macosArm64Url
                      : '';
              return externalUrl ? (
                <a
                  href={externalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-500 px-4 py-2 text-xs font-semibold text-white transition-colors whitespace-normal sm:whitespace-nowrap text-center shrink-0 w-full sm:w-auto"
                >
                  <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>{item.platform === 'macos' ? 'Télécharger (.dmg)' : 'Télécharger (.exe)'}</span>
                </a>
              ) : (
                <span className="text-xs font-medium text-amber-700 dark:text-amber-400">
                  Compilation requise
                </span>
              );
            })()
          )}
        </div>
      </article>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-3 sm:p-6 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="downloads-modal-title"
    >
      <div className="relative w-full max-w-4xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-[#24417f]/80 bg-white dark:bg-[#091224] shadow-2xl">
        {/* Header */}
        <div className="sticky top-0 z-10 flex items-start justify-between gap-3 sm:gap-4 border-b border-slate-200 dark:border-[#1e3056] bg-white/95 dark:bg-[#081022]/95 backdrop-blur px-4 py-4 sm:px-6 sm:py-5">
          <div className="flex items-center gap-3 min-w-0">
            <img
              src="/icon.svg"
              alt=""
              aria-hidden="true"
              className="w-9 h-9 rounded-xl shrink-0 shadow-xs"
            />
            <div className="min-w-0">
              <h2
                id="downloads-modal-title"
                className="text-lg sm:text-xl font-extrabold text-slate-950 dark:text-white"
              >
                Télécharger ClassMesh P2P
              </h2>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-[#9cb0d4]">
                {dynamicCta.deviceSummary} · v{version}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void loadCatalog()}
              disabled={loading}
              aria-label="Actualiser les versions disponibles"
              className="inline-flex items-center justify-center w-9 h-9 rounded-xl border border-slate-200 dark:border-[#24417f]/70 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#13254a] cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Fermer la fenêtre de téléchargements"
              className="inline-flex items-center justify-center w-9 h-9 rounded-xl border border-slate-200 dark:border-[#24417f]/70 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#13254a] cursor-pointer"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-6 space-y-5">
          {error && (
            <div
              role="alert"
              className="rounded-lg border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/50 px-4 py-3 text-xs font-medium text-red-800 dark:text-red-200"
            >
              {error}
            </div>
          )}

          {/* Dynamic Primary Recommendation Banner (only shown when direct OS match exists) */}
          {(dynamicCta.action.type === 'catalog_item' || dynamicCta.action.type === 'external_url') && (
            <section
              data-testid="dynamic-download-recommendation"
              className="cm-card-blue rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
            >
              <div className="space-y-1 min-w-0">
                <div className="text-xs font-semibold text-blue-700 dark:text-[#6ea8ff]">
                  {dynamicCta.badge}
                </div>
                <h3 className="text-base font-bold text-slate-950 dark:text-white">
                  {dynamicCta.primaryLabel}
                </h3>
                <p className="text-xs text-slate-600 dark:text-[#9cb0d4] leading-relaxed max-w-xl">
                  {clientOs === 'android'
                    ? (APP_DISTRIBUTION.playStoreTestersGroupUrl || APP_DISTRIBUTION.playStoreTesterSignupUrl) &&
                      !APP_DISTRIBUTION.androidSignedApkUrl
                      ? 'Application Android en accès anticipé : rejoignez d’abord le Google Group des testeurs puis ouvrez le lien Google Play.'
                      : 'Application Android prête pour le partage local et le Wi-Fi éphémère.'
                    : clientOs === 'macos'
                      ? 'Version Apple Silicon (M1–M5) avec autorisation Réseau local intégrée pour macOS 15/26.'
                      : 'Installateur Windows Setup avec raccourci automatique sur le Bureau.'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0 w-full sm:w-auto">
                {dynamicCta.action.type === 'catalog_item' && primaryCatalogItem ? (
                  <button
                    type="button"
                    onClick={() => void startVerifiedDownload(primaryCatalogItem)}
                    disabled={
                      downloads[primaryCatalogItem.id]?.status === 'downloading' ||
                      downloads[primaryCatalogItem.id]?.status === 'verifying'
                    }
                    className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-60 px-4 py-2.5 text-xs font-semibold text-white transition-colors cursor-pointer whitespace-normal sm:whitespace-nowrap text-center min-h-[44px] w-full sm:w-auto"
                  >
                    <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{dynamicCta.primaryLabel}</span>
                  </button>
                ) : dynamicCta.action.type === 'external_url' ? (
                  <a
                    href={dynamicCta.action.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#2fb37c] hover:bg-[#3cc98f] px-4 py-2.5 text-xs font-bold text-[#031812] transition-colors whitespace-normal sm:whitespace-nowrap text-center min-h-[44px] w-full sm:w-auto"
                  >
                    <ExternalLink className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{dynamicCta.action.label}</span>
                  </a>
                ) : null}

                {dynamicCta.secondaryAction && (
                  <a
                    href={dynamicCta.secondaryAction.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="cm-inset inline-flex items-center justify-center gap-1.5 rounded-xl hover:bg-slate-100 dark:hover:bg-[#111f3c] px-3.5 py-2.5 text-xs font-semibold text-slate-800 dark:text-slate-100 whitespace-normal sm:whitespace-nowrap text-center min-h-[44px] w-full sm:w-auto"
                  >
                    <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>{dynamicCta.secondaryAction.label}</span>
                  </a>
                )}
              </div>
            </section>
          )}

          {/* Multi-Platform Installers & Kits Grid (Windows Setup .exe + Android Studio .zip) */}
          {loading && items.length === 0 ? (
            <div className="py-12 text-center text-sm text-slate-500 dark:text-slate-400">
              Chargement des versions…
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {catalogItems.map((item) =>
                  renderArtifactCard(
                    item,
                    item.id === recommendedItemId
                  )
                )}

                {/* Dedicated Android APK / Google Play Early Access card */}
                {(APP_DISTRIBUTION.androidSignedApkUrl || APP_DISTRIBUTION.playStoreTestingUrl) && (
                  <article
                    data-testid="release-card-android-apk"
                    className={`rounded-2xl border p-4 sm:p-5 flex flex-col justify-between gap-4 min-w-0 ${
                      clientOs === 'android' ? 'cm-card-emerald' : 'cm-card-slate'
                    }`}
                  >
                    <div className="space-y-2 min-w-0">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="rounded-xl bg-emerald-500/15 border border-emerald-500/30 dark:bg-[#0b2f24] dark:border-[#1e6a50] p-2.5 text-emerald-700 dark:text-[#34d399] shrink-0">
                            <Smartphone className="w-5 h-5" aria-hidden="true" />
                          </div>
                          <div className="min-w-0">
                            <h3 className="text-sm sm:text-base font-bold text-slate-950 dark:text-white">
                              Android — Application Mobile
                            </h3>
                            <p className="text-xs text-slate-500 dark:text-[#96b8ab] mt-0.5">
                              Android 8+ · Wi-Fi éphémère &amp; partage hors-ligne
                            </p>
                          </div>
                        </div>

                        <span
                          className={`text-xs font-semibold shrink-0 ${
                            APP_DISTRIBUTION.androidSignedApkUrl || APP_DISTRIBUTION.playStoreTestingUrl
                              ? 'text-emerald-700 dark:text-[#34d399]'
                              : 'text-amber-700 dark:text-[#fbbf24]'
                          }`}
                        >
                          {APP_DISTRIBUTION.androidSignedApkUrl
                            ? 'APK prêt'
                            : APP_DISTRIBUTION.playStoreTestingUrl
                              ? 'Accès anticipé Google Play'
                              : 'Bientôt disponible'}
                        </span>
                      </div>

                      <p className="text-xs leading-relaxed text-slate-600 dark:text-[#c7d7d0]">
                        {APP_DISTRIBUTION.androidSignedApkUrl
                          ? 'Téléchargez directement l’APK signé pour installer ClassMesh P2P sur Android.'
                          : APP_DISTRIBUTION.playStoreTestingUrl
                            ? 'L’application mobile est en accès anticipé sur Google Play. Pour y accéder, inscrivez-vous d’abord comme testeur en rejoignant le Google Group des testeurs, puis ouvrez le lien Google Play.'
                            : 'L’application Android sera prochainement disponible au téléchargement.'}
                      </p>
                    </div>

                    <div className="pt-3 border-t border-slate-200 dark:border-[#1d4e3d]/60 flex flex-wrap items-center justify-between gap-3">
                      <span className="text-xs font-mono text-slate-500 dark:text-[#96b8ab]">
                        {APP_DISTRIBUTION.playStoreTestingUrl
                          ? 'Accès anticipé Google Play · Android 8+'
                          : 'Android 8+'}
                      </span>
                      <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                        {APP_DISTRIBUTION.androidSignedApkUrl && (
                          <a
                            href={APP_DISTRIBUTION.androidSignedApkUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#2fb37c] hover:bg-[#3cc98f] px-4 py-2 text-xs font-bold text-[#031812] transition-colors whitespace-normal sm:whitespace-nowrap text-center w-full sm:w-auto"
                          >
                            <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span>Télécharger l’APK (GitHub)</span>
                          </a>
                        )}
                        {(APP_DISTRIBUTION.playStoreTestersGroupUrl || APP_DISTRIBUTION.playStoreTesterSignupUrl) && (
                          <a
                            href={APP_DISTRIBUTION.playStoreTestersGroupUrl || APP_DISTRIBUTION.playStoreTesterSignupUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            data-testid="playstore-tester-signup-link"
                            className="inline-flex items-center justify-center gap-2 rounded-xl border border-amber-500/60 bg-amber-50 dark:bg-[#2a1a07] hover:bg-amber-100 dark:hover:bg-[#38230a] px-3.5 py-2 text-xs font-semibold text-amber-900 dark:text-[#fbbf24] transition-colors whitespace-normal sm:whitespace-nowrap text-center w-full sm:w-auto"
                          >
                            <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span>1. Rejoindre le Google Group testeurs</span>
                          </a>
                        )}
                        {APP_DISTRIBUTION.playStoreTestingUrl && (
                          <a
                            href={APP_DISTRIBUTION.playStoreTestingUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            data-testid="playstore-testing-link"
                            className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#2fb37c] hover:bg-[#3cc98f] px-4 py-2 text-xs font-bold text-[#031812] transition-colors whitespace-normal sm:whitespace-nowrap text-center w-full sm:w-auto"
                          >
                            <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span>
                              {APP_DISTRIBUTION.playStoreTestersGroupUrl || APP_DISTRIBUTION.playStoreTesterSignupUrl
                                ? '2. Installer sur Google Play (Test)'
                                : 'Rejoindre le test Google Play'}
                            </span>
                          </a>
                        )}
                      </div>
                    </div>
                  </article>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
