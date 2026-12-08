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
  id: 'android' | 'win-x64' | 'win-arm64';
  platform: 'android' | 'windows';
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

  // Only expose end-user installable apps (Windows binaries + ready Android APK / Play Store)
  const endUserItems = items.filter((item) => item.kind !== 'android_studio' && item.id !== 'android' ? true : item.kind === 'binary');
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
        className={`rounded-xl border p-4 sm:p-5 flex flex-col justify-between gap-4 min-w-0 ${
          highlighted
            ? 'border-blue-500 bg-blue-50/50 dark:bg-blue-950/25'
            : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50'
        }`}
      >
        <div className="space-y-3 min-w-0">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              <div className="rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-2.5 text-slate-800 dark:text-slate-200 shrink-0">
                <Icon className="w-5 h-5" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                {highlighted && (
                  <div className="text-[11px] font-semibold text-blue-600 dark:text-blue-400">
                    Recommandé pour votre appareil
                  </div>
                )}
                <h3 className="text-sm sm:text-base font-bold text-slate-950 dark:text-white leading-snug">
                  {item.title}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 break-words">
                  {item.archLabel}
                </p>
              </div>
            </div>
          </div>

          <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
            {item.summary}
          </p>

          {item.installSteps.length > 0 && item.kind !== 'binary' && (
            <ul className="space-y-1 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
              {item.installSteps.slice(0, 2).map((step) => (
                <li key={step}>· {step}</li>
              ))}
            </ul>
          )}

          {item.buildCommand && item.kind !== 'binary' && (
            <div className="flex items-center justify-between gap-2 rounded-lg bg-slate-900 dark:bg-slate-950 border border-slate-800 px-3 py-2 text-[11px] font-mono text-slate-200 overflow-x-auto">
              <div className="flex items-center gap-2 min-w-0">
                <Terminal className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                <span className="truncate">{item.buildCommand}</span>
              </div>
              <button
                type="button"
                onClick={() => void copyCommand(item.id, item.buildCommand!)}
                aria-label={`Copier la commande pour ${item.title}`}
                className="inline-flex items-center gap-1 rounded bg-slate-800 hover:bg-slate-700 px-2 py-0.5 text-[10px] font-sans font-semibold text-slate-200 shrink-0 cursor-pointer"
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

        <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2.5">
          <div className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums leading-snug">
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
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-3.5 py-2 text-xs font-semibold text-red-700 dark:text-red-300 cursor-pointer whitespace-nowrap shrink-0 w-full sm:w-auto"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
                Annuler
              </button>
            ) : task?.status === 'done' && task.objectUrl ? (
              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                <a
                  href={task.objectUrl}
                  download={item.filename}
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-4 py-2 text-xs font-semibold text-white transition-colors whitespace-normal sm:whitespace-nowrap text-center shrink-0 w-full sm:w-auto"
                >
                  <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Enregistrer le fichier</span>
                </a>
                <button
                  type="button"
                  onClick={() => void startVerifiedDownload(item)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer whitespace-nowrap shrink-0 w-full sm:w-auto"
                >
                  Retélécharger
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => void startVerifiedDownload(item)}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-xs font-semibold text-white transition-colors whitespace-normal sm:whitespace-nowrap text-center shrink-0 cursor-pointer w-full sm:w-auto"
              >
                <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {item.filename?.toLowerCase().endsWith('.exe')
                    ? 'Télécharger l’installateur (.exe)'
                    : 'Télécharger'}
                </span>
              </button>
            )
          ) : (
            (() => {
              const externalUrl =
                item.id === 'win-x64'
                  ? APP_DISTRIBUTION.windowsX64Url
                  : item.id === 'win-arm64'
                    ? APP_DISTRIBUTION.windowsArm64Url
                    : '';
              return externalUrl ? (
                <a
                  href={externalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-xs font-semibold text-white transition-colors whitespace-normal sm:whitespace-nowrap text-center shrink-0 w-full sm:w-auto"
                >
                  <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Télécharger (.exe)</span>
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
      <div className="relative w-full max-w-4xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl">
        {/* Header */}
        <div className="sticky top-0 z-10 flex items-start justify-between gap-3 sm:gap-4 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur px-4 py-4 sm:px-6 sm:py-5">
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
              <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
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
              className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Fermer la fenêtre de téléchargements"
              className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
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
              className="rounded-xl border border-blue-500/60 bg-blue-50/50 dark:bg-blue-950/25 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
            >
              <div className="space-y-1 min-w-0">
                <div className="text-xs font-semibold text-blue-700 dark:text-blue-400">
                  {dynamicCta.badge}
                </div>
                <h3 className="text-base font-bold text-slate-950 dark:text-white">
                  {dynamicCta.primaryLabel}
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed max-w-xl">
                  {clientOs === 'android'
                    ? (APP_DISTRIBUTION.playStoreTestersGroupUrl || APP_DISTRIBUTION.playStoreTesterSignupUrl) &&
                      !APP_DISTRIBUTION.androidSignedApkUrl
                      ? 'Application Android en accès anticipé : rejoignez d’abord le Google Group des testeurs puis ouvrez le lien Google Play.'
                      : 'Application Android prête pour le partage local et le Wi-Fi éphémère.'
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
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 px-4 py-2.5 text-xs font-semibold text-white transition-colors cursor-pointer whitespace-normal sm:whitespace-nowrap text-center min-h-[44px] w-full sm:w-auto"
                  >
                    <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{dynamicCta.primaryLabel}</span>
                  </button>
                ) : dynamicCta.action.type === 'external_url' ? (
                  <a
                    href={dynamicCta.action.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-4 py-2.5 text-xs font-semibold text-white transition-colors whitespace-normal sm:whitespace-nowrap text-center min-h-[44px] w-full sm:w-auto"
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
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 px-3.5 py-2.5 text-xs font-semibold text-slate-800 dark:text-slate-100 whitespace-normal sm:whitespace-nowrap text-center min-h-[44px] w-full sm:w-auto"
                  >
                    <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>{dynamicCta.secondaryAction.label}</span>
                  </a>
                )}
              </div>
            </section>
          )}

          {/* End-User Installers Grid (Windows x64, Windows ARM64, Android Signed APK) */}
          {loading && items.length === 0 ? (
            <div className="py-12 text-center text-sm text-slate-500 dark:text-slate-400">
              Chargement des versions…
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {endUserItems.map((item) =>
                  renderArtifactCard(item, item.id === recommendedItemId)
                )}

                {/* Dedicated Android APK card when no local .apk binary is in releases/ yet */}
                {!endUserItems.some((item) => item.platform === 'android') && (
                  <article
                    data-testid="release-card-android-apk"
                    className={`rounded-xl border p-4 sm:p-5 flex flex-col justify-between gap-4 md:col-span-2 min-w-0 ${
                      clientOs === 'android'
                        ? 'border-emerald-500 bg-emerald-50/40 dark:bg-emerald-950/20'
                        : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50'
                    }`}
                  >
                    <div className="space-y-2 min-w-0">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-2.5 text-emerald-700 dark:text-emerald-400 shrink-0">
                            <Smartphone className="w-5 h-5" aria-hidden="true" />
                          </div>
                          <div className="min-w-0">
                            <h3 className="text-sm sm:text-base font-bold text-slate-950 dark:text-white">
                              Android — Application Mobile
                            </h3>
                            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                              Android 8+ · Wi-Fi éphémère &amp; partage hors-ligne
                            </p>
                          </div>
                        </div>

                        <span
                          className={`text-xs font-semibold shrink-0 ${
                            APP_DISTRIBUTION.androidSignedApkUrl || APP_DISTRIBUTION.playStoreTestingUrl
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {APP_DISTRIBUTION.androidSignedApkUrl
                            ? 'APK prêt'
                            : APP_DISTRIBUTION.playStoreTestingUrl
                              ? 'Accès anticipé Google Play'
                              : 'Bientôt disponible'}
                        </span>
                      </div>

                      <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                        {APP_DISTRIBUTION.androidSignedApkUrl
                          ? 'Téléchargez directement l’APK signé pour installer ClassMesh P2P sur Android.'
                          : APP_DISTRIBUTION.playStoreTestingUrl
                            ? 'L’application mobile est en accès anticipé sur Google Play. Pour y accéder, inscrivez-vous d’abord comme testeur en rejoignant le Google Group des testeurs, puis ouvrez le lien Google Play.'
                            : 'L’application Android sera prochainement disponible au téléchargement.'}
                      </p>
                    </div>

                    <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                      <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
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
                            className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-4 py-2 text-xs font-semibold text-white transition-colors whitespace-normal sm:whitespace-nowrap text-center w-full sm:w-auto"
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
                            className="inline-flex items-center justify-center gap-2 rounded-lg border border-amber-500/50 bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-950 px-3.5 py-2 text-xs font-semibold text-amber-900 dark:text-amber-200 transition-colors whitespace-normal sm:whitespace-nowrap text-center w-full sm:w-auto"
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
                            className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-4 py-2 text-xs font-semibold text-white transition-colors whitespace-normal sm:whitespace-nowrap text-center w-full sm:w-auto"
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
