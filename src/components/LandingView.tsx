import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  FolderDown,
  KeyRound,
  Laptop,
  Link2,
  Lock,
  Plus,
  QrCode,
  Radio,
  ShieldCheck,
  Smartphone,
  Trash2,
  Wifi,
} from 'lucide-react';
import type { HubLockStatus, NetworkDiagnosticSummary, TargetOS } from '../types/mesh.ts';
import { formatBytes } from '../utils/formatters.ts';
import { getInitialNativeHubOriginInput } from '../utils/hubOrigin.ts';
import {
  collectSecondaryRelayUrls,
  getAndroidRelayServerStatus,
  pickAndStageAndroidRelayFiles,
  removeAndroidRelayFile,
  startAndroidLocalHotspot,
  startAndroidRelayServer,
  stopAndroidLocalHotspot,
  stopAndroidRelayServer,
  type AndroidRelayServerStatus,
  type LocalOnlyHotspotStatus,
} from '../utils/localOnlyHotspot.ts';
import { getOSLabel } from '../utils/osDetect.ts';

import type { DynamicDownloadCTA } from '../utils/dynamicDownloads.ts';

interface LandingViewProps {
  diagnostic: NetworkDiagnosticSummary | null;
  hubLock: HubLockStatus;
  clientOs: TargetOS;
  initialPin?: string;
  isNativeApp?: boolean;
  nativeHubOrigin?: string;
  onSaveNativeHubOrigin?: (origin: string) => Promise<void> | void;
  onStartHost: (hubName: string) => Promise<void>;
  onJoinSession: (pin: string, displayName: string) => Promise<void>;
  onJoinOpen: (displayName: string) => Promise<void>;
  onOpenSmartScanner?: () => void;
  onOpenDownloads?: () => void;
  dynamicDownload?: DynamicDownloadCTA;
  isBusy: boolean;
  errorMessage: string | null;
}

export const LandingView: React.FC<LandingViewProps> = ({
  diagnostic,
  hubLock,
  clientOs,
  initialPin = '',
  isNativeApp = false,
  nativeHubOrigin = '',
  onSaveNativeHubOrigin,
  onStartHost,
  onJoinSession,
  onJoinOpen,
  onOpenSmartScanner,
  onOpenDownloads,
  dynamicDownload,
  isBusy,
  errorMessage,
}) => {
  const [pin, setPin] = useState(initialPin);
  const [displayName, setDisplayName] = useState('');
  const [guestName, setGuestName] = useState('');
  const [hubName, setHubName] = useState('Hub Salle de Classe');
  const [hubOriginInput, setHubOriginInput] = useState(() =>
    getInitialNativeHubOriginInput(nativeHubOrigin)
  );
  const [hubOriginBusy, setHubOriginBusy] = useState(false);
  const [showPinForm, setShowPinForm] = useState(Boolean(initialPin));
  const [localError, setLocalError] = useState<string | null>(null);
  const [androidHotspot, setAndroidHotspot] = useState<
    (LocalOnlyHotspotStatus & { wifiQrDataUrl: string | null }) | null
  >(null);
  const [androidRelay, setAndroidRelay] = useState<
    (AndroidRelayServerStatus & { urlQrDataUrl: string | null }) | null
  >(null);
  const [androidHotspotBusy, setAndroidHotspotBusy] = useState(false);
  const [relayStageBusy, setRelayStageBusy] = useState(false);
  const [androidHotspotError, setAndroidHotspotError] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<'url' | 'pass' | null>(null);
  const hotspotTimersRef = useRef<number[]>([]);

  const clearHotspotTimers = () => {
    hotspotTimersRef.current.forEach((timerId) => window.clearTimeout(timerId));
    hotspotTimersRef.current = [];
  };

  useEffect(() => {
    return () => {
      clearHotspotTimers();
    };
  }, []);

  useEffect(() => {
    setHubOriginInput(getInitialNativeHubOriginInput(nativeHubOrigin));
  }, [nativeHubOrigin]);

  useEffect(() => {
    if (initialPin) {
      setPin(initialPin);
      setShowPinForm(true);
    }
  }, [initialPin]);

  const handleJoinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = pin.replace(/\s+/g, '');
    if (!/^\d{4,8}$/.test(cleaned)) {
      setLocalError('Saisissez un code PIN numérique (6 chiffres) fourni par l’Hôte.');
      return;
    }
    if (!displayName.trim()) {
      setLocalError('Indiquez votre prénom ou nom pour vous identifier dans la classe.');
      return;
    }
    setLocalError(null);
    await onJoinSession(cleaned, displayName.trim());
  };

  const handleOpenJoinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    await onJoinOpen(guestName.trim());
  };

  const handleHostClick = async (e: React.FormEvent) => {
    e.preventDefault();
    if (hubLock.hostActive) return;
    setLocalError(null);
    await onStartHost(hubName.trim() || 'Hub Salle de Classe');
  };

  const handleToggleAndroidHotspot = async () => {
    setAndroidHotspotBusy(true);
    setAndroidHotspotError(null);
    clearHotspotTimers();
    try {
      if (androidHotspot?.active) {
        await stopAndroidRelayServer().catch(() => undefined);
        await stopAndroidLocalHotspot();
        setAndroidHotspot(null);
        setAndroidRelay(null);
      } else {
        const hotspotRes = await startAndroidLocalHotspot();
        setAndroidHotspot(hotspotRes);
        if (hotspotRes.active) {
          const wifiCreds = {
            ssid: hotspotRes.ssid,
            password: hotspotRes.password,
          };
          const relayRes = await startAndroidRelayServer(8088, wifiCreds);
          setAndroidRelay(relayRes);

          // Re-check SoftAP interface IP slightly later in case Android DHCP completes asynchronously
          [1200, 2800].forEach((delayMs) => {
            const timerId = window.setTimeout(() => {
              void getAndroidRelayServerStatus(wifiCreds)
                .then((fresh) => {
                  if (fresh?.running) {
                    setAndroidRelay(fresh);
                  }
                })
                .catch(() => undefined);
            }, delayMs);
            hotspotTimersRef.current.push(timerId);
          });
        }
      }
    } catch (err) {
      setAndroidHotspotError(
        err instanceof Error
          ? err.message
          : 'Impossible d’activer le Wi-Fi éphémère Android.'
      );
    } finally {
      setAndroidHotspotBusy(false);
    }
  };

  const handlePickAndStageFiles = async () => {
    if (!androidHotspot?.active) return;
    setRelayStageBusy(true);
    setAndroidHotspotError(null);
    try {
      const nextRelay = await pickAndStageAndroidRelayFiles({
        ssid: androidHotspot.ssid,
        password: androidHotspot.password,
      });
      setAndroidRelay(nextRelay);
    } catch (err) {
      setAndroidHotspotError(
        err instanceof Error
          ? err.message
          : 'Impossible de préparer les fichiers sélectionnés.'
      );
    } finally {
      setRelayStageBusy(false);
    }
  };

  const handleRemoveRelayFile = async (fileId: string) => {
    if (!androidHotspot?.active) return;
    setAndroidHotspotError(null);
    try {
      const nextRelay = await removeAndroidRelayFile(fileId, {
        ssid: androidHotspot.ssid,
        password: androidHotspot.password,
      });
      setAndroidRelay(nextRelay);
    } catch (err) {
      setAndroidHotspotError(
        err instanceof Error ? err.message : 'Impossible de retirer ce fichier.'
      );
    }
  };

  const handleCopyText = async (value: string, field: 'url' | 'pass') => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      window.setTimeout(() => {
        setCopiedField((prev) => (prev === field ? null : prev));
      }, 1800);
    } catch {
      // Clipboard may be restricted in some WebViews
    }
  };

  const displayedError = localError || errorMessage;
  const canJoinOpenDirectly = hubLock.hostActive && hubLock.openAccess;

  return (
    <main className="mx-auto max-w-7xl px-4 sm:px-6 py-6 sm:py-10 lg:py-12">
      {/* Primary 2-Column Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-stretch">
        {/* Left Column: Value Prop + Host Launch */}
        <section className="lg:col-span-7 min-w-0 flex flex-col rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-8 lg:p-10">
          <div>
            <p className="text-xs sm:text-sm font-semibold text-blue-700 dark:text-blue-400">
              Réseau local hors-ligne
            </p>

            <h1 className="mt-2.5 text-2xl sm:text-4xl lg:text-[2.6rem] font-extrabold tracking-tight text-slate-950 dark:text-white leading-[1.12]">
              Partagez cours et logiciels en classe sans internet.
            </h1>

            <p className="mt-4 max-w-xl text-sm sm:text-base leading-relaxed text-slate-600 dark:text-slate-300">
              Lancez le Hub sur ce poste pour diffuser uniquement les fichiers sélectionnés, sans jamais exposer le reste de votre appareil.
            </p>

            {/* Clean inline LAN summary (unboxed) */}
            {diagnostic && (
              <div className="mt-6 pt-4 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs sm:text-sm text-slate-600 dark:text-slate-400">
                <Wifi
                  className={`w-4 h-4 shrink-0 ${
                    diagnostic.p2pReinforced
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-emerald-600 dark:text-emerald-400'
                  }`}
                  aria-hidden="true"
                />
                <span className="font-medium text-slate-900 dark:text-slate-200">
                  {diagnostic.headline}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono text-xs tabular-nums break-all">
                  {diagnostic.primaryIp}:{diagnostic.port}
                </span>
              </div>
            )}
          </div>

          {/* Native Android Hub IP Connector OR PC Host Launch Form */}
          {isNativeApp ? (
            <div className="mt-6 pt-6 border-t border-slate-200 dark:border-slate-800 space-y-5">
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!hubOriginInput.trim()) return;
                  setHubOriginBusy(true);
                  try {
                    await onSaveNativeHubOrigin?.(hubOriginInput);
                  } finally {
                    setHubOriginBusy(false);
                  }
                }}
                className="space-y-3"
              >
                <div className="flex flex-col sm:flex-row sm:items-end gap-3">
                  <div className="flex-1">
                    <label
                      htmlFor="native-hub-ip-input"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      Rejoindre un Hub PC ou Relais existant
                    </label>
                    <input
                      id="native-hub-ip-input"
                      type="text"
                      value={hubOriginInput}
                      onChange={(e) => setHubOriginInput(e.target.value)}
                      placeholder="Ex. 192.168.43.1:8088"
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm font-mono text-slate-950 dark:text-white placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={hubOriginBusy || !hubOriginInput.trim()}
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 px-5 py-2.5 text-sm font-semibold text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer min-h-[44px] w-full sm:w-auto"
                  >
                    <Wifi className="w-4 h-4" aria-hidden="true" />
                    {hubOriginBusy ? 'Connexion…' : 'Connecter au Hub'}
                  </button>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {nativeHubOrigin
                    ? `Hub cible : ${nativeHubOrigin}`
                    : 'Saisissez l’adresse d’un autre appareil ou créez votre propre Wi-Fi éphémère ci-dessous.'}
                </p>
              </form>

              {/* Native Android Ephemeral Hotspot + Embedded HTTP File Share */}
              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                      <ShieldCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>Wi-Fi éphémère & partage direct</span>
                    </div>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      Crée un réseau temporaire sur ce téléphone et démarre le lien de téléchargement pour le 2ᵉ appareil.
                    </p>
                  </div>
                  <button
                    type="button"
                    data-testid="android-hotspot-toggle-btn"
                    onClick={() => void handleToggleAndroidHotspot()}
                    disabled={androidHotspotBusy}
                    className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60 w-full sm:w-auto min-h-[40px] ${
                      androidHotspot?.active
                        ? 'bg-red-600 hover:bg-red-700 text-white'
                        : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                    }`}
                  >
                    <Wifi className="w-3.5 h-3.5" aria-hidden="true" />
                    {androidHotspotBusy
                      ? 'Démarrage…'
                      : androidHotspot?.active
                        ? 'Arrêter le partage'
                        : 'Créer un Wi-Fi éphémère'}
                  </button>
                </div>

                {androidHotspot?.active && androidHotspot.ssid && (
                  <div
                    data-testid="android-landing-hotspot-card"
                    className="rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/50 dark:bg-emerald-950/20 p-4 space-y-4"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      {/* Step 1: Wi-Fi Credentials */}
                      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 flex items-start gap-3">
                        {androidHotspot.wifiQrDataUrl && (
                          <img
                            src={androidHotspot.wifiQrDataUrl}
                            alt={`QR Code Wi-Fi éphémère ${androidHotspot.ssid}`}
                            className="w-16 h-16 sm:w-20 sm:h-20 rounded-lg border border-slate-200 bg-white p-1 shrink-0"
                          />
                        )}
                        <div className="min-w-0 flex-1 text-xs space-y-1.5">
                          <div className="font-semibold text-emerald-700 dark:text-emerald-400">
                            1. Wi-Fi à rejoindre
                          </div>
                          <div className="font-bold text-slate-950 dark:text-white break-all">
                            {androidHotspot.ssid}
                          </div>
                          {androidHotspot.password && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono text-slate-700 dark:text-slate-300 break-all">
                                {androidHotspot.password}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleCopyText(androidHotspot.password || '', 'pass')
                                }
                                className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-700 px-1.5 py-0.5 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                              >
                                {copiedField === 'pass' ? (
                                  <Check className="w-3 h-3 text-emerald-600" aria-hidden="true" />
                                ) : (
                                  <Copy className="w-3 h-3" aria-hidden="true" />
                                )}
                                {copiedField === 'pass' ? 'Copié' : 'Copier'}
                              </button>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Step 2: Real HTTP Relay Link */}
                      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 flex items-start gap-3">
                        {androidRelay?.urlQrDataUrl && (
                          <img
                            src={androidRelay.urlQrDataUrl}
                            alt={`QR Code lien de partage ${androidRelay.url}`}
                            className="w-16 h-16 sm:w-20 sm:h-20 rounded-lg border border-slate-200 bg-white p-1 shrink-0"
                          />
                        )}
                        <div className="min-w-0 flex-1 text-xs space-y-1.5">
                          <div className="inline-flex items-center gap-1 font-semibold text-blue-700 dark:text-blue-400">
                            <Link2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span>2. Lien sur le 2ᵉ téléphone</span>
                          </div>
                          <div
                            data-testid="android-relay-url"
                            className="text-[11px] sm:text-xs font-mono font-bold text-slate-950 dark:text-white break-words"
                          >
                            {androidRelay?.url || 'Détection de l’adresse locale…'}
                          </div>
                          {androidRelay?.url && (
                            <button
                              type="button"
                              onClick={() => void handleCopyText(androidRelay.url, 'url')}
                              className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-700 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              {copiedField === 'url' ? (
                                <Check className="w-3 h-3 text-emerald-600" aria-hidden="true" />
                              ) : (
                                <Copy className="w-3 h-3" aria-hidden="true" />
                              )}
                              {copiedField === 'url' ? 'Copié' : 'Copier le lien'}
                            </button>
                          )}
                          {collectSecondaryRelayUrls(
                            androidRelay?.url,
                            androidRelay?.candidateUrls
                          ).length > 0 && (
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 break-all">
                              Alternative :{' '}
                              <span className="font-mono">
                                {collectSecondaryRelayUrls(
                                  androidRelay?.url,
                                  androidRelay?.candidateUrls
                                ).join(' · ')}
                              </span>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    <p className="text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
                      Sur le 2ᵉ téléphone, acceptez « Rester connecté » si Android signale l’absence d’internet, puis ouvrez ce lien dans Chrome ou scannez le QR depuis ClassMesh P2P.
                    </p>

                    {/* Step 3: Stage Local Files from this Phone */}
                    <div className="pt-3 border-t border-emerald-200/80 dark:border-emerald-900/70 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900 dark:text-white">
                          3. Fichiers partagés ({androidRelay?.filesCount ?? 0})
                        </span>
                        <button
                          type="button"
                          data-testid="android-pick-files-btn"
                          onClick={() => void handlePickAndStageFiles()}
                          disabled={relayStageBusy}
                          className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-950 dark:bg-white text-white dark:text-slate-950 hover:bg-slate-800 dark:hover:bg-slate-200 disabled:opacity-60 px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                          {relayStageBusy ? 'Préparation…' : 'Choisir des fichiers à partager'}
                        </button>
                      </div>

                      {androidRelay && androidRelay.files.length > 0 ? (
                        <ul className="space-y-1.5">
                          {androidRelay.files.map((file) => (
                            <li
                              key={file.id}
                              className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="font-semibold text-slate-950 dark:text-white truncate">
                                  {file.name}
                                </div>
                                <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                                  {formatBytes(file.size)}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => void handleRemoveRelayFile(file.id)}
                                aria-label={`Retirer ${file.name}`}
                                className="inline-flex items-center justify-center rounded-md p-1.5 text-slate-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          Ajoutez des fichiers depuis ce téléphone pour que le 2ᵉ appareil puisse les télécharger directement.
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {androidHotspotError && (
                  <div
                    role="alert"
                    className="rounded-lg border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-xs text-red-800 dark:text-red-200"
                  >
                    {androidHotspotError}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <form
              onSubmit={handleHostClick}
              className="mt-6 pt-6 border-t border-slate-200 dark:border-slate-800"
            >
              {hubLock.hostActive ? (
                <div
                  data-testid="host-lock-notice"
                  role="status"
                  className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-4 space-y-2"
                >
                  <div className="flex items-center gap-2 text-sm font-bold text-amber-950 dark:text-amber-200">
                    <Lock className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>
                      Hub actif sur « {hubLock.activeHostName || 'un autre appareil'} »
                    </span>
                  </div>
                  <p className="text-xs leading-relaxed text-amber-900/90 dark:text-amber-200/90">
                    {hubLock.openAccess
                      ? 'Accès libre ouvert : rejoignez directement ci-contre sans code PIN.'
                      : 'Rejoignez la session ci-contre avec le code PIN.'}
                  </p>
                  <button
                    type="button"
                    disabled
                    className="mt-1 inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 px-4 py-2 text-xs font-semibold text-slate-500 dark:text-slate-400 cursor-not-allowed"
                  >
                    <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                    Héberger le Hub (PC) — Occupé
                  </button>
                </div>
              ) : (
                <div className="flex flex-col sm:flex-row sm:items-end gap-3 sm:gap-4">
                  <div className="flex-1">
                    <label
                      htmlFor="hub-name-input"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      Nom de la salle / du Hub
                    </label>
                    <input
                      id="hub-name-input"
                      type="text"
                      value={hubName}
                      onChange={(e) => setHubName(e.target.value)}
                      maxLength={48}
                      placeholder="Ex. Salle Info 204"
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-950 dark:text-white placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={isBusy}
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 px-6 py-2.5 text-sm font-semibold text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer min-h-[44px] w-full sm:w-auto"
                  >
                    <Laptop className="w-4 h-4" aria-hidden="true" />
                    Héberger le Hub (PC)
                    <ArrowRight className="w-4 h-4" aria-hidden="true" />
                  </button>
                </div>
              )}
            </form>
          )}
        </section>

        {/* Right Column: Join Hub */}
        <section
          aria-labelledby="join-session-heading"
          className="lg:col-span-5 min-w-0 flex flex-col justify-between rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-8"
        >
          <div>
            <div className="flex items-center justify-between gap-2">
              <h2
                id="join-session-heading"
                className="text-xl sm:text-2xl font-bold text-slate-950 dark:text-white"
              >
                Rejoindre la classe
              </h2>
              <Smartphone className="w-5 h-5 text-slate-400 shrink-0" aria-hidden="true" />
            </div>

            {onOpenSmartScanner && (
              <div className="mt-4">
                <button
                  type="button"
                  data-testid="open-smart-scanner-btn"
                  onClick={onOpenSmartScanner}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/40 hover:bg-blue-100 dark:hover:bg-blue-950/70 px-4 py-3 text-sm font-semibold text-blue-800 dark:text-blue-200 transition-colors cursor-pointer min-h-[44px]"
                >
                  <QrCode className="w-4 h-4 shrink-0" aria-hidden="true" />
                  Scanner un QR Code ou ouvrir un lien
                </button>
              </div>
            )}

            {canJoinOpenDirectly && (
              <form
                onSubmit={handleOpenJoinSubmit}
                data-testid="open-access-card"
                className="mt-5 pt-5 border-t border-slate-200 dark:border-slate-800 space-y-3"
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-400">
                    <Radio className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    Accès direct ouvert
                  </span>
                  <span className="text-slate-500 dark:text-slate-400 tabular-nums">
                    {hubLock.filesCount} fichier(s)
                  </span>
                </div>

                <input
                  id="guest-name-input"
                  aria-label="Votre prénom (facultatif)"
                  type="text"
                  value={guestName}
                  onChange={(e) => setGuestName(e.target.value)}
                  maxLength={48}
                  placeholder="Votre prénom (facultatif)"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-950 dark:text-white placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
                />

                <button
                  type="submit"
                  disabled={isBusy}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 px-5 py-3 text-sm font-semibold text-white transition-colors cursor-pointer min-h-[44px]"
                >
                  <FolderDown className="w-4 h-4" aria-hidden="true" />
                  Accéder aux fichiers
                  <ArrowRight className="w-4 h-4" aria-hidden="true" />
                </button>
              </form>
            )}

            {canJoinOpenDirectly ? (
              <div className="mt-4 pt-4 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowPinForm((prev) => !prev)}
                  aria-expanded={showPinForm}
                  className="w-full flex items-center justify-between text-xs font-semibold text-slate-600 dark:text-slate-400 hover:text-slate-950 dark:hover:text-white cursor-pointer py-1"
                >
                  <span>Connexion avec un code PIN (Professeur ou Élève)</span>
                  {showPinForm ? (
                    <ChevronUp className="w-4 h-4" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="w-4 h-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            ) : (
              <p className="mt-3 text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                Entrez le code PIN affiché par l’Hôte.
              </p>
            )}

            {(!canJoinOpenDirectly || showPinForm) && (
              <form onSubmit={handleJoinSubmit} className="mt-4 space-y-3.5" noValidate>
                <div>
                  <label
                    htmlFor="join-pin-input"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Code PIN
                  </label>
                  <div className="relative">
                    <KeyRound
                      className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                      aria-hidden="true"
                    />
                    <input
                      id="join-pin-input"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      value={pin}
                      onChange={(e) => setPin(e.target.value.replace(/[^\d\s]/g, '').slice(0, 8))}
                      placeholder="Ex. 482910"
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-10 pr-4 py-2.5 text-base font-mono font-bold tracking-[0.12em] sm:tracking-[0.2em] text-slate-950 dark:text-white placeholder:tracking-normal placeholder:font-sans placeholder:font-normal placeholder:text-sm placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20 tabular-nums"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="join-name-input"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Votre prénom / nom
                  </label>
                  <input
                    id="join-name-input"
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    maxLength={48}
                    placeholder="Ex. Camille L. ou Prof. Bernard"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-950 dark:text-white placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                  />
                </div>

                <div className="text-xs text-slate-500 dark:text-slate-400">
                  Appareil détecté :{' '}
                  <strong className="text-slate-800 dark:text-slate-200">{getOSLabel(clientOs)}</strong>
                </div>

                <button
                  type="submit"
                  disabled={isBusy}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-slate-950 dark:bg-white hover:bg-slate-800 dark:hover:bg-slate-200 disabled:opacity-60 px-5 py-3 text-sm font-semibold text-white dark:text-slate-950 transition-colors cursor-pointer min-h-[44px]"
                >
                  Rejoindre avec le PIN
                  <ArrowRight className="w-4 h-4" aria-hidden="true" />
                </button>
              </form>
            )}

            {displayedError && (
              <div
                role="alert"
                className="mt-4 rounded-lg border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/50 px-3.5 py-2.5 text-xs font-medium text-red-800 dark:text-red-200"
              >
                {displayedError}
              </div>
            )}
          </div>

          <div className="mt-6 pt-4 border-t border-slate-200 dark:border-slate-800 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
            <span>Aucun compte requis · Fichiers supprimés à la fermeture.</span>
          </div>
        </section>
      </div>

      {/* Concise 3-Step Strip */}
      <section
        aria-label="Fonctionnement des 3 rôles"
        className="mt-8 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-slate-200 dark:divide-slate-800"
      >
        <div className="p-5 sm:p-6">
          <div className="text-xs font-semibold text-blue-700 dark:text-blue-400 font-mono">
            01. Hôte
          </div>
          <h3 className="mt-1.5 text-sm sm:text-base font-bold text-slate-950 dark:text-white">
            Démarre le Hub local
          </h3>
          <p className="mt-1 text-xs sm:text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            Partage le réseau de la salle et affiche le QR Code d’accès.
          </p>
        </div>

        <div className="p-5 sm:p-6">
          <div className="text-xs font-semibold text-amber-700 dark:text-amber-400 font-mono">
            02. Professeur
          </div>
          <h3 className="mt-1.5 text-sm sm:text-base font-bold text-slate-950 dark:text-white">
            Dépose les ressources
          </h3>
          <p className="mt-1 text-xs sm:text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            Publie cours, logiciels et dossiers, puis collecte les devoirs.
          </p>
        </div>

        <div className="p-5 sm:p-6">
          <div className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 font-mono">
            03. Étudiants
          </div>
          <h3 className="mt-1.5 text-sm sm:text-base font-bold text-slate-950 dark:text-white">
            Téléchargent rapidement
          </h3>
          <p className="mt-1 text-xs sm:text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            Récupèrent les fichiers adaptés à leur appareil et s’entraident en classe.
          </p>
        </div>
      </section>

      {onOpenDownloads && (
        <section
          aria-label="Téléchargements hors-ligne"
          className="mt-6 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:px-6 sm:py-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
        >
          <div className="space-y-1 min-w-0">
            <h2 className="text-sm sm:text-base font-bold text-slate-950 dark:text-white">
              Installer ClassMesh P2P sur votre appareil
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400">
              {dynamicDownload?.deviceSummary ??
                'Applications Windows (Setup .exe avec icône Bureau) et Android disponibles.'}
            </p>
          </div>
          <button
            type="button"
            data-testid="landing-download-btn"
            onClick={onOpenDownloads}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2.5 text-xs sm:text-sm font-semibold text-white transition-colors whitespace-normal sm:whitespace-nowrap text-center shrink-0 cursor-pointer min-h-[44px] w-full sm:w-auto"
          >
            <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{dynamicDownload?.primaryLabel ?? 'Télécharger l’application'}</span>
          </button>
        </section>
      )}
    </main>
  );
};
