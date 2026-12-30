import React, { useEffect, useState } from 'react';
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
  DEFAULT_ANDROID_RELAY_PORT,
  collectSecondaryRelayUrls,
  formatAndroidRelayUrlOrPending,
  getAndroidRelayServerStatus,
  hasAndroidRelayStatusChanged,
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
import type { MobileHubNetworkMode } from '../utils/mobileHub.ts';

interface LandingViewProps {
  diagnostic: NetworkDiagnosticSummary | null;
  hubLock: HubLockStatus;
  clientOs: TargetOS;
  initialPin?: string;
  isNativeApp?: boolean;
  nativeHubOrigin?: string;
  onSaveNativeHubOrigin?: (origin: string) => Promise<void> | void;
  onStartHost: (hubName: string) => Promise<void>;
  onStartMobileHub?: (options: {
    hubName: string;
    mode: MobileHubNetworkMode;
    requirePin: boolean;
  }) => Promise<void>;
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
  onStartMobileHub,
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
  const [androidShareMode, setAndroidShareMode] = useState<MobileHubNetworkMode>(
    'same_wifi'
  );
  const [androidRequirePin, setAndroidRequirePin] = useState(false);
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

  const isAndroidShareActive = Boolean(androidRelay?.running || androidHotspot?.active);

  useEffect(() => {
    if (!isNativeApp || !isAndroidShareActive) return;
    const wifiCreds =
      androidHotspot?.active && androidHotspot.ssid
        ? {
            ssid: androidHotspot.ssid,
            password: androidHotspot.password,
          }
        : undefined;
    const intervalId = window.setInterval(() => {
      void getAndroidRelayServerStatus(wifiCreds)
        .then((fresh) => {
          if (!fresh?.running) return;
          setAndroidRelay((prev) =>
            hasAndroidRelayStatusChanged(prev, fresh) ? fresh : prev
          );
        })
        .catch(() => undefined);
    }, 1500);
    return () => {
      window.clearInterval(intervalId);
    };
  }, [isNativeApp, isAndroidShareActive, androidHotspot?.active, androidHotspot?.ssid, androidHotspot?.password]);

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
    try {
      if (isAndroidShareActive) {
        await stopAndroidRelayServer().catch(() => undefined);
        await stopAndroidLocalHotspot().catch(() => undefined);
        setAndroidHotspot(null);
        setAndroidRelay(null);
      } else if (androidShareMode === 'ephemeral_wifi') {
        const hotspotRes = await startAndroidLocalHotspot();
        setAndroidHotspot(hotspotRes);
        if (hotspotRes.active) {
          const wifiCreds = {
            ssid: hotspotRes.ssid,
            password: hotspotRes.password,
          };
          const relayRes = await startAndroidRelayServer(DEFAULT_ANDROID_RELAY_PORT, wifiCreds);
          setAndroidRelay(relayRes);
        }
      } else {
        // Default: start local share server directly on current Wi-Fi without creating a separate AP
        await stopAndroidLocalHotspot().catch(() => undefined);
        setAndroidHotspot(null);
        const relayRes = await startAndroidRelayServer(DEFAULT_ANDROID_RELAY_PORT);
        setAndroidRelay(relayRes);
      }
    } catch (err) {
      setAndroidHotspotError(
        err instanceof Error
          ? err.message
          : 'Impossible de démarrer le partage local Android.'
      );
    } finally {
      setAndroidHotspotBusy(false);
    }
  };

  const handlePickAndStageFiles = async () => {
    if (!isAndroidShareActive) return;
    setRelayStageBusy(true);
    setAndroidHotspotError(null);
    try {
      const wifiCreds =
        androidHotspot?.active && androidHotspot.ssid
          ? {
              ssid: androidHotspot.ssid,
              password: androidHotspot.password,
            }
          : undefined;
      const nextRelay = await pickAndStageAndroidRelayFiles(wifiCreds);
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
    if (!isAndroidShareActive) return;
    setAndroidHotspotError(null);
    try {
      const wifiCreds =
        androidHotspot?.active && androidHotspot.ssid
          ? {
              ssid: androidHotspot.ssid,
              password: androidHotspot.password,
            }
          : undefined;
      const nextRelay = await removeAndroidRelayFile(fileId, wifiCreds);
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
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-6 items-stretch">
        {/* Left Column: Blue-tinted Value Prop + Host Launch */}
        <section className="lg:col-span-7 min-w-0 flex flex-col justify-between rounded-2xl border cm-card-blue p-6 sm:p-8 lg:p-10">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-blue-700 dark:text-[#6ea8ff]">
                <Wifi className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                Réseau local hors-ligne
              </span>
              {diagnostic && (
                <span className="font-mono text-xs sm:text-sm font-semibold text-emerald-700 dark:text-[#34d399] tabular-nums break-all">
                  {diagnostic.primaryIp}:{diagnostic.port}
                </span>
              )}
            </div>

            <h1 className="mt-5 text-3xl sm:text-4xl lg:text-[2.75rem] font-extrabold tracking-tight text-slate-950 dark:text-white leading-[1.12]">
              Partagez cours et logiciels en classe sans internet.
            </h1>

            <p className="mt-4 max-w-xl text-sm sm:text-base leading-relaxed text-slate-600 dark:text-[#b6c6e3]">
              Lancez le Hub sur ce poste pour diffuser uniquement les fichiers sélectionnés, sans jamais exposer le reste de votre appareil.
            </p>

            {/* Inset emerald-bordered LAN diagnostic strip */}
            {diagnostic && (
              <div
                className={`mt-6 rounded-xl border px-4 py-3 flex items-center justify-between gap-3 text-xs sm:text-sm ${
                  diagnostic.p2pReinforced
                    ? 'border-amber-300 dark:border-[#c27803]/75 bg-amber-50/70 dark:bg-[#231708]/75'
                    : 'border-emerald-300 dark:border-[#178a62]/75 bg-emerald-50/70 dark:bg-[#06241b]/80'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <Wifi
                    className={`w-4 h-4 shrink-0 ${
                      diagnostic.p2pReinforced
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-emerald-600 dark:text-[#34d399]'
                    }`}
                    aria-hidden="true"
                  />
                  <span className="font-medium text-slate-900 dark:text-[#d8f3e9] truncate">
                    {diagnostic.headline}
                  </span>
                </div>
                <span
                  className={`font-semibold text-xs shrink-0 ${
                    diagnostic.hasReachableLan
                      ? 'text-emerald-700 dark:text-[#34d399]'
                      : 'text-amber-700 dark:text-amber-300'
                  }`}
                >
                  {diagnostic.hasReachableLan ? 'Actif' : 'Local'}
                </span>
              </div>
            )}
          </div>

          {/* Native Android Mobile Hub Host + Hub IP Connector OR PC Host Launch Form */}
          {isNativeApp ? (
            <div className="mt-6 pt-6 border-t border-slate-200 dark:border-[#1e335c] space-y-5">
              {/* Primary Mobile Hub Hosting Card */}
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (onStartMobileHub) {
                    setAndroidHotspotBusy(true);
                    setAndroidHotspotError(null);
                    try {
                      await onStartMobileHub({
                        hubName: hubName.trim() || 'Hub Mobile ClassMesh',
                        mode: androidShareMode,
                        requirePin: androidRequirePin,
                      });
                    } catch (err) {
                      setAndroidHotspotError(
                        err instanceof Error
                          ? err.message
                          : 'Impossible de démarrer le Hub sur ce téléphone.'
                      );
                    } finally {
                      setAndroidHotspotBusy(false);
                    }
                    return;
                  }
                  await handleToggleAndroidHotspot();
                }}
                className="space-y-3.5"
              >
                <div className="flex flex-col sm:flex-row sm:items-end gap-3">
                  <div className="flex-1">
                    <label
                      htmlFor="mobile-hub-name-input"
                      className="block text-xs font-semibold text-slate-700 dark:text-[#d7e3f7] mb-1.5"
                    >
                      Nom de la salle / du Hub mobile
                    </label>
                    <input
                      id="mobile-hub-name-input"
                      type="text"
                      value={hubName}
                      onChange={(e) => setHubName(e.target.value)}
                      maxLength={48}
                      placeholder="Ex. Salle Info 204"
                      className="w-full rounded-xl border cm-inset px-3.5 py-2.5 text-sm text-slate-950 dark:text-white placeholder:text-slate-400 dark:placeholder:text-[#7c90b0] focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/25"
                    />
                  </div>
                  <button
                    type="submit"
                    data-testid="mobile-host-hub-btn"
                    disabled={androidHotspotBusy || isBusy}
                    className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#2563eb] hover:bg-[#3b82f6] disabled:opacity-60 px-5 py-2.5 text-sm font-bold text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer min-h-[44px] w-full sm:w-auto"
                  >
                    <Smartphone className="w-4 h-4" aria-hidden="true" />
                    {androidHotspotBusy ? 'Démarrage…' : 'Héberger le Hub (Mobile)'}
                    <ArrowRight className="w-4 h-4" aria-hidden="true" />
                  </button>
                </div>

                {!isAndroidShareActive && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => setAndroidShareMode('same_wifi')}
                      className={`text-left rounded-xl border px-3.5 py-2.5 text-xs transition-colors cursor-pointer ${
                        androidShareMode === 'same_wifi'
                          ? 'border-emerald-500 dark:border-[#1f9d6d] bg-emerald-50/70 dark:bg-[#072a20] text-slate-950 dark:text-white'
                          : 'cm-inset text-slate-600 dark:text-[#9cb0d4] hover:border-slate-400 dark:hover:border-[#345184]'
                      }`}
                    >
                      <div className="font-bold">Même Wi-Fi (recommandé)</div>
                      <div className="text-[11px] opacity-85">Aucun changement de réseau requis</div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setAndroidShareMode('ephemeral_wifi')}
                      className={`text-left rounded-xl border px-3.5 py-2.5 text-xs transition-colors cursor-pointer ${
                        androidShareMode === 'ephemeral_wifi'
                          ? 'border-blue-500 dark:border-[#356ce0] bg-blue-50/70 dark:bg-[#0e2350] text-slate-950 dark:text-white'
                          : 'cm-inset text-slate-600 dark:text-[#9cb0d4] hover:border-slate-400 dark:hover:border-[#345184]'
                      }`}
                    >
                      <div className="font-bold">Wi-Fi éphémère (Mode Xender)</div>
                      <div className="text-[11px] opacity-85">Point d’accès temporaire dédié</div>
                    </button>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-[#9cb0d4]">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={androidRequirePin}
                      onChange={(e) => setAndroidRequirePin(e.target.checked)}
                      className="rounded border-slate-400 dark:border-[#345184] bg-white dark:bg-[#091224] text-blue-600 focus:ring-blue-500"
                    />
                    Protéger l’accès par un code PIN (6 chiffres)
                  </label>
                  <span className="text-[11px] text-emerald-700 dark:text-[#34d399] font-semibold">
                    Sans limite de taille · Port 33455
                  </span>
                </div>
              </form>

              {/* Compact Secondary Connector to an existing PC Hub / Relay */}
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
                className="pt-4 border-t border-slate-200 dark:border-[#1e335c] space-y-2.5"
              >
                <div className="flex flex-col sm:flex-row sm:items-end gap-3">
                  <div className="flex-1">
                    <label
                      htmlFor="native-hub-ip-input"
                      className="block text-xs font-semibold text-slate-700 dark:text-[#cbd7ee] mb-1.5"
                    >
                      Ou rejoindre un Hub PC / Mobile existant
                    </label>
                    <input
                      id="native-hub-ip-input"
                      type="text"
                      value={hubOriginInput}
                      onChange={(e) => setHubOriginInput(e.target.value)}
                      placeholder="Ex. 192.168.x.x:33455"
                      className="w-full rounded-xl border cm-inset px-3.5 py-2.5 text-sm font-mono text-slate-950 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/25"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={hubOriginBusy || !hubOriginInput.trim()}
                    className="inline-flex items-center justify-center gap-2 rounded-xl border border-blue-300 dark:border-[#2c53a8] bg-blue-50/70 dark:bg-[#10244d] hover:bg-blue-100 dark:hover:bg-[#173570] disabled:opacity-60 px-4 py-2.5 text-xs sm:text-sm font-bold text-blue-900 dark:text-[#dbeafe] transition-colors whitespace-nowrap shrink-0 cursor-pointer min-h-[44px] w-full sm:w-auto"
                  >
                    <Wifi className="w-4 h-4" aria-hidden="true" />
                    {hubOriginBusy ? 'Connexion…' : 'Connecter'}
                  </button>
                </div>
                {nativeHubOrigin && (
                  <p className="text-xs text-slate-500 dark:text-[#8fa3c7]">
                    Hub cible : <span className="font-mono">{nativeHubOrigin}</span>
                  </p>
                )}
              </form>

              <div className="space-y-3">
                {isAndroidShareActive && (
                  <div
                    data-testid="android-landing-hotspot-card"
                    className="rounded-2xl border cm-card-emerald p-4 space-y-4"
                  >
                    <div
                      className={`grid grid-cols-1 ${
                        androidHotspot?.active && androidHotspot.ssid ? 'sm:grid-cols-2' : ''
                      } gap-4`}
                    >
                      {/* Step 1: Wi-Fi Credentials (only in ephemeral hotspot mode) */}
                      {androidHotspot?.active && androidHotspot.ssid && (
                        <div className="rounded-xl border cm-inset p-3 flex items-start gap-3">
                          {androidHotspot.wifiQrDataUrl && (
                            <img
                              src={androidHotspot.wifiQrDataUrl}
                              alt={`QR Code Wi-Fi éphémère ${androidHotspot.ssid}`}
                              className="w-16 h-16 sm:w-20 sm:h-20 rounded-lg border border-slate-200 bg-white p-1 shrink-0"
                            />
                          )}
                          <div className="min-w-0 flex-1 text-xs space-y-1.5">
                            <div className="font-semibold text-emerald-700 dark:text-[#34d399]">
                              1. Wi-Fi à rejoindre
                            </div>
                            <div className="font-bold text-slate-950 dark:text-white break-all">
                              {androidHotspot.ssid}
                            </div>
                            {androidHotspot.password && (
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-mono text-slate-700 dark:text-[#d8f3e9] break-all">
                                  {androidHotspot.password}
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleCopyText(androidHotspot.password || '', 'pass')
                                  }
                                  className="inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-[#2a4a40] px-1.5 py-0.5 text-[11px] font-medium text-slate-600 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#10382d] cursor-pointer"
                                >
                                  {copiedField === 'pass' ? (
                                    <Check className="w-3 h-3 text-emerald-500" aria-hidden="true" />
                                  ) : (
                                    <Copy className="w-3 h-3" aria-hidden="true" />
                                  )}
                                  {copiedField === 'pass' ? 'Copié' : 'Copier'}
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      )}

                      {/* Real HTTP Relay Link */}
                      <div className="rounded-xl border cm-inset p-3 flex items-start gap-3">
                        {androidRelay?.urlQrDataUrl && (
                          <img
                            src={androidRelay.urlQrDataUrl}
                            alt={`QR Code lien de partage ${androidRelay.url}`}
                            className="w-16 h-16 sm:w-20 sm:h-20 rounded-lg border border-slate-200 bg-white p-1 shrink-0"
                          />
                        )}
                        <div className="min-w-0 flex-1 text-xs space-y-1.5">
                          <div className="inline-flex items-center gap-1 font-semibold text-blue-700 dark:text-[#6ea8ff]">
                            <Link2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span>
                              {androidHotspot?.active && androidHotspot.ssid
                                ? '2. Lien sur le 2ᵉ téléphone'
                                : 'Lien sur le 2ᵉ appareil (même Wi-Fi)'}
                            </span>
                          </div>
                          <div
                            data-testid="android-relay-url"
                            className="text-[11px] sm:text-xs font-mono font-bold text-slate-950 dark:text-[#34d399] break-words"
                          >
                            {formatAndroidRelayUrlOrPending(androidRelay)}
                          </div>
                          {androidRelay?.url && (
                            <button
                              type="button"
                              onClick={() => void handleCopyText(androidRelay.url, 'url')}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-[#2c4575] px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#132955] cursor-pointer"
                            >
                              {copiedField === 'url' ? (
                                <Check className="w-3 h-3 text-emerald-500" aria-hidden="true" />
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
                            <div className="text-[11px] text-slate-500 dark:text-[#8fa3c7] break-all">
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

                    <p className="text-[11px] leading-relaxed text-slate-600 dark:text-[#b6dfd0]">
                      {androidHotspot?.active && androidHotspot.ssid
                        ? 'Sur le 2ᵉ téléphone, acceptez « Rester connecté » si Android signale l’absence d’internet, puis ouvrez ce lien dans Chrome ou scannez le QR depuis ClassMesh.'
                        : 'Sur le 2ᵉ appareil déjà sur le même Wi-Fi, scannez ce QR Code ou ouvrez le lien ci-dessus directement sans changer de réseau.'}
                    </p>

                    {/* Step 3: Stage Local Files from this Phone */}
                    <div className="pt-3 border-t border-emerald-200/80 dark:border-[#176148] space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900 dark:text-white">
                          3. Fichiers partagés ({androidRelay?.filesCount ?? 0})
                        </span>
                        <button
                          type="button"
                          data-testid="android-pick-files-btn"
                          onClick={() => void handlePickAndStageFiles()}
                          disabled={relayStageBusy}
                          className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#e88c0d] hover:bg-[#f59e0b] text-[#140b02] disabled:opacity-60 px-3.5 py-2 text-xs font-bold transition-colors cursor-pointer"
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
                              className="flex items-center justify-between gap-2 rounded-xl border cm-inset px-3 py-2 text-xs"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="font-semibold text-slate-950 dark:text-white truncate">
                                  {file.name}
                                </div>
                                <div className="text-[11px] text-slate-500 dark:text-[#8fa3c7] tabular-nums">
                                  {formatBytes(file.size)}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => void handleRemoveRelayFile(file.id)}
                                aria-label={`Retirer ${file.name}`}
                                className="inline-flex items-center justify-center rounded-lg border border-transparent hover:border-red-500/40 p-1.5 text-slate-500 dark:text-slate-300 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-xs text-slate-500 dark:text-[#96b8ab]">
                          Ajoutez des fichiers depuis ce téléphone pour que le 2ᵉ appareil puisse les télécharger directement.
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {androidHotspotError && (
                  <div
                    role="alert"
                    className="rounded-xl border border-red-300 dark:border-red-800/80 bg-red-50 dark:bg-red-950/45 px-3 py-2 text-xs text-red-800 dark:text-red-200"
                  >
                    {androidHotspotError}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <form
              onSubmit={handleHostClick}
              className="mt-8 pt-6 border-t border-slate-200/80 dark:border-[#24417f]/70"
            >
              {hubLock.hostActive ? (
                <div
                  data-testid="host-lock-notice"
                  role="status"
                  className="rounded-xl border border-amber-300 dark:border-[#c27803]/75 bg-amber-50 dark:bg-[#231708]/85 p-4 space-y-2"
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
                    className="mt-1 inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/80 px-4 py-2 text-xs font-semibold text-slate-500 dark:text-slate-400 cursor-not-allowed"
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
                      className="block text-xs font-semibold text-slate-700 dark:text-[#d7e3f7] mb-1.5"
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
                      className="w-full rounded-lg border cm-inset px-3.5 py-2.5 text-sm text-slate-950 dark:text-white placeholder:text-slate-400 dark:placeholder:text-[#7c90b0] focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/25"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={isBusy}
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#2563eb] hover:bg-[#3b82f6] disabled:opacity-60 px-6 py-2.5 text-sm font-semibold text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer min-h-[44px] w-full sm:w-auto"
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

        {/* Right Column: Emerald-tinted Join Hub */}
        <section
          aria-labelledby="join-session-heading"
          className="lg:col-span-5 min-w-0 flex flex-col justify-between rounded-2xl border cm-card-emerald p-6 sm:p-8"
        >
          <div>
            <div className="flex items-center justify-between gap-2">
              <h2
                id="join-session-heading"
                className="text-xl sm:text-2xl font-bold text-slate-950 dark:text-white"
              >
                Rejoindre la classe
              </h2>
              <Smartphone className="w-5 h-5 text-emerald-600 dark:text-[#34d399] shrink-0" aria-hidden="true" />
            </div>

            {onOpenSmartScanner && (
              <div className="mt-5">
                <button
                  type="button"
                  data-testid="open-smart-scanner-btn"
                  onClick={onOpenSmartScanner}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-blue-200 dark:border-[#2d5cc9]/85 bg-blue-50/70 dark:bg-[#0f2454]/85 hover:bg-blue-100 dark:hover:bg-[#163477] px-4 py-3 text-sm font-semibold text-blue-900 dark:text-[#e6efff] transition-colors cursor-pointer min-h-[44px]"
                >
                  <QrCode className="w-4 h-4 text-blue-600 dark:text-[#7db2ff] shrink-0" aria-hidden="true" />
                  Scanner un QR Code ou ouvrir un lien
                </button>
              </div>
            )}

            {canJoinOpenDirectly && (
              <form
                onSubmit={handleOpenJoinSubmit}
                data-testid="open-access-card"
                className="mt-5 pt-5 border-t border-emerald-200/70 dark:border-[#1a5f49]/70 space-y-3"
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-[#34d399]">
                    <Radio className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    Accès direct ouvert
                  </span>
                  <span className="text-slate-500 dark:text-[#98c8b6] tabular-nums">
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
                  className="w-full rounded-lg border cm-inset px-3.5 py-2.5 text-sm text-slate-950 dark:text-white placeholder:text-slate-400 dark:placeholder:text-[#7c90b0] focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/25"
                />

                <button
                  type="submit"
                  disabled={isBusy}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#2fb37c] hover:bg-[#3cc98f] disabled:opacity-60 px-5 py-3 text-sm font-bold text-[#031812] transition-colors cursor-pointer min-h-[44px]"
                >
                  <FolderDown className="w-4 h-4" aria-hidden="true" />
                  Accéder aux fichiers
                  <ArrowRight className="w-4 h-4" aria-hidden="true" />
                </button>
              </form>
            )}

            {canJoinOpenDirectly ? (
              <div className="mt-4 pt-4 border-t border-emerald-200/70 dark:border-[#1a5f49]/70">
                <button
                  type="button"
                  onClick={() => setShowPinForm((prev) => !prev)}
                  aria-expanded={showPinForm}
                  className="w-full flex items-center justify-between text-xs font-semibold text-slate-600 dark:text-[#a6d6c3] hover:text-slate-950 dark:hover:text-white cursor-pointer py-1"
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
              <p className="mt-3 text-xs sm:text-sm text-slate-600 dark:text-[#b2cfc3]">
                Ou entrez le code PIN affiché par l’Hôte.
              </p>
            )}

            {(!canJoinOpenDirectly || showPinForm) && (
              <form onSubmit={handleJoinSubmit} className="mt-4 space-y-3.5" noValidate>
                <div>
                  <label
                    htmlFor="join-pin-input"
                    className="block text-xs font-semibold text-slate-700 dark:text-[#d7ebe2] mb-1.5"
                  >
                    Code PIN
                  </label>
                  <div className="relative">
                    <KeyRound
                      className="w-4 h-4 text-slate-400 dark:text-[#7c90b0] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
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
                      className="w-full rounded-lg border cm-inset pl-10 pr-4 py-2.5 text-base font-mono font-bold tracking-[0.12em] sm:tracking-[0.2em] text-slate-950 dark:text-white placeholder:tracking-normal placeholder:font-sans placeholder:font-normal placeholder:text-sm placeholder:text-slate-400 dark:placeholder:text-[#7c90b0] focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/25 tabular-nums"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="join-name-input"
                    className="block text-xs font-semibold text-slate-700 dark:text-[#d7ebe2] mb-1.5"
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
                    className="w-full rounded-lg border cm-inset px-3.5 py-2.5 text-sm text-slate-950 dark:text-white placeholder:text-slate-400 dark:placeholder:text-[#7c90b0] focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/25"
                  />
                </div>

                <div className="text-xs text-slate-600 dark:text-[#b2cfc3]">
                  Appareil détecté :{' '}
                  <strong className="text-slate-900 dark:text-white">{getOSLabel(clientOs)}</strong>
                </div>

                <button
                  type="submit"
                  disabled={isBusy}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#2fb37c] hover:bg-[#3cc98f] disabled:opacity-60 px-5 py-3 text-sm font-bold text-[#031812] transition-colors cursor-pointer min-h-[44px]"
                >
                  Rejoindre avec le PIN
                  <ArrowRight className="w-4 h-4" aria-hidden="true" />
                </button>
              </form>
            )}

            {displayedError && (
              <div
                role="alert"
                className="mt-4 rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/60 px-3.5 py-2.5 text-xs font-medium text-red-800 dark:text-red-200"
              >
                {displayedError}
              </div>
            )}
          </div>

          <div className="mt-6 pt-4 border-t border-emerald-200/70 dark:border-[#1a5f49]/70 flex items-center gap-2 text-xs text-slate-600 dark:text-[#b2cfc3]">
            <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-[#34d399] shrink-0" aria-hidden="true" />
            <span>Aucun compte requis · Fichiers supprimés à la fermeture.</span>
          </div>
        </section>
      </div>

      {/* 3 Separate Role-Colored Step Cards */}
      <section
        aria-label="Fonctionnement des 3 rôles"
        className="mt-6 grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-5"
      >
        <div className="rounded-2xl border cm-card-blue p-5 sm:p-6">
          <div className="text-xs font-semibold text-blue-700 dark:text-[#6ea8ff] font-mono">
            01 · Hôte
          </div>
          <h3 className="mt-2 text-sm sm:text-base font-bold text-slate-950 dark:text-white">
            Démarre le Hub local
          </h3>
          <p className="mt-1.5 text-xs sm:text-sm text-slate-600 dark:text-[#b6c6e3] leading-relaxed">
            Partage le réseau de la salle et affiche le QR Code d’accès.
          </p>
        </div>

        <div className="rounded-2xl border cm-card-amber p-5 sm:p-6">
          <div className="text-xs font-semibold text-amber-700 dark:text-[#fbbf24] font-mono">
            02 · Professeur
          </div>
          <h3 className="mt-2 text-sm sm:text-base font-bold text-slate-950 dark:text-white">
            Dépose les ressources
          </h3>
          <p className="mt-1.5 text-xs sm:text-sm text-slate-600 dark:text-[#e3c9a6] leading-relaxed">
            Publie cours, logiciels et dossiers complets pour toute la classe.
          </p>
        </div>

        <div className="rounded-2xl border cm-card-emerald p-5 sm:p-6">
          <div className="text-xs font-semibold text-emerald-700 dark:text-[#34d399] font-mono">
            03 · Étudiants
          </div>
          <h3 className="mt-2 text-sm sm:text-base font-bold text-slate-950 dark:text-white">
            Téléchargent rapidement
          </h3>
          <p className="mt-1.5 text-xs sm:text-sm text-slate-600 dark:text-[#b2d8c9] leading-relaxed">
            Récupèrent les fichiers adaptés à leur appareil et s’entraident en classe.
          </p>
        </div>
      </section>

      {onOpenDownloads && (
        <section
          aria-label="Téléchargements hors-ligne"
          className="mt-6 rounded-2xl border cm-card-slate p-4 sm:px-6 sm:py-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
        >
          <div className="space-y-1 min-w-0">
            <h2 className="text-sm sm:text-base font-bold text-slate-950 dark:text-white">
              Installer ClassMesh sur votre appareil
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-[#9cb1d1]">
              {dynamicDownload?.deviceSummary ??
                'Applications Windows (Setup .exe avec icône Bureau) et Android disponibles.'}
            </p>
          </div>
          <button
            type="button"
            data-testid="landing-download-btn"
            onClick={onOpenDownloads}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#2563eb] hover:bg-[#3b82f6] px-4 py-2.5 text-xs sm:text-sm font-semibold text-white transition-colors whitespace-normal sm:whitespace-nowrap text-center shrink-0 cursor-pointer min-h-[44px] w-full sm:w-auto"
          >
            <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{dynamicDownload?.primaryLabel ?? 'Télécharger l’application'}</span>
          </button>
        </section>
      )}
    </main>
  );
};
