import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  FolderDown,
  KeyRound,
  Laptop,
  Lock,
  Radio,
  ShieldCheck,
  Smartphone,
  Wifi,
} from 'lucide-react';
import type { HubLockStatus, NetworkDiagnosticSummary, TargetOS } from '../types/mesh.ts';
import { getOSLabel } from '../utils/osDetect.ts';

interface LandingViewProps {
  diagnostic: NetworkDiagnosticSummary | null;
  hubLock: HubLockStatus;
  clientOs: TargetOS;
  initialPin?: string;
  onStartHost: (hubName: string) => Promise<void>;
  onJoinSession: (pin: string, displayName: string) => Promise<void>;
  onJoinOpen: (displayName: string) => Promise<void>;
  isBusy: boolean;
  errorMessage: string | null;
}

export const LandingView: React.FC<LandingViewProps> = ({
  diagnostic,
  hubLock,
  clientOs,
  initialPin = '',
  onStartHost,
  onJoinSession,
  onJoinOpen,
  isBusy,
  errorMessage,
}) => {
  const [pin, setPin] = useState(initialPin);
  const [displayName, setDisplayName] = useState('');
  const [guestName, setGuestName] = useState('');
  const [hubName, setHubName] = useState('Hub Salle de Classe');
  const [showPinForm, setShowPinForm] = useState(Boolean(initialPin));
  const [localError, setLocalError] = useState<string | null>(null);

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

  const displayedError = localError || errorMessage;
  const canJoinOpenDirectly = hubLock.hostActive && hubLock.openAccess;

  return (
    <main className="mx-auto max-w-7xl px-4 sm:px-6 py-10 lg:py-16">
      {/* Primary 2-Column Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-stretch">
        {/* Left Column: Value Prop + Host Launch */}
        <section className="lg:col-span-7 flex flex-col justify-between rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-10">
          <div>
            <p className="text-sm font-semibold text-blue-700 dark:text-blue-400">
              Réseau local 100 % hors-ligne · Architecture Hybride HTTP + WebRTC P2P
            </p>

            <h1 className="mt-3 text-3xl sm:text-4xl lg:text-[2.65rem] font-extrabold tracking-tight text-slate-950 dark:text-white leading-[1.12]">
              Partagez cours et logiciels lourds en classe sans internet.
            </h1>

            <p className="mt-4 max-w-2xl text-base leading-relaxed text-slate-600 dark:text-slate-300">
              Dès que l’Hôte lance le Hub, le réseau est automatiquement ouvert aux appareils de la salle pour récupérer uniquement les fichiers publiés — sans jamais exposer le reste de son ordinateur.
            </p>

            {/* Live Network Hardware Summary */}
            {diagnostic && (
              <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 px-4 py-3 text-sm">
                <span className="inline-flex items-center gap-2 font-semibold text-slate-900 dark:text-slate-100">
                  <Wifi
                    className={`w-4 h-4 ${
                      diagnostic.p2pReinforced
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-emerald-600 dark:text-emerald-400'
                    }`}
                    aria-hidden="true"
                  />
                  {diagnostic.headline}
                </span>
                <span className="text-slate-400" aria-hidden="true">·</span>
                <span className="font-mono text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                  LAN {diagnostic.primaryIp}:{diagnostic.port}
                </span>
              </div>
            )}
          </div>

          {/* Host Launch Form (with Single-Host Exclusive Lock) */}
          <form
            onSubmit={handleHostClick}
            className="mt-8 pt-6 border-t border-slate-200 dark:border-slate-800"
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
                    Hub déjà hébergé par « {hubLock.activeHostName || 'un autre appareil'} »
                  </span>
                </div>
                <p className="text-xs leading-relaxed text-amber-900/90 dark:text-amber-200/90">
                  Un seul appareil peut héberger le Hub à la fois.{' '}
                  {hubLock.openAccess
                    ? 'Le partage réseau est ouvert : accédez directement aux fichiers ci-contre sans code PIN.'
                    : 'Rejoignez la session ci-contre avec le code PIN, ou attendez que l’Hôte actuel libère le Hub.'}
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
              <>
                <div className="flex flex-col sm:flex-row sm:items-end gap-4">
                  <div className="flex-1">
                    <label
                      htmlFor="hub-name-input"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      Nom du Hub de salle (PC hôte)
                    </label>
                    <input
                      id="hub-name-input"
                      type="text"
                      value={hubName}
                      onChange={(e) => setHubName(e.target.value)}
                      maxLength={48}
                      placeholder="Ex. Salle Info 204 — PC Délégué"
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-950 dark:text-white placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={isBusy}
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 px-6 py-2.5 text-sm font-semibold text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer min-h-[44px]"
                  >
                    <Laptop className="w-4 h-4" aria-hidden="true" />
                    Héberger le Hub (PC)
                    <ArrowRight className="w-4 h-4" aria-hidden="true" />
                  </button>
                </div>
                <p className="mt-2.5 text-xs text-slate-500 dark:text-slate-400">
                  Hub libre : le partage réseau et le Hotspot (si supporté) démarrent automatiquement pour permettre à tous de récupérer vos fichiers.
                </p>
              </>
            )}
          </form>
        </section>

        {/* Right Column: Instant Open Access + PIN Join (Student or Teacher) */}
        <section
          aria-labelledby="join-session-heading"
          className="lg:col-span-5 flex flex-col justify-between rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8"
        >
          <div>
            <div className="flex items-center justify-between gap-2">
              <h2
                id="join-session-heading"
                className="text-2xl font-bold text-slate-950 dark:text-white"
              >
                Rejoindre le réseau
              </h2>
              <Smartphone className="w-5 h-5 text-slate-400" aria-hidden="true" />
            </div>

            {canJoinOpenDirectly && (
              <form
                onSubmit={handleOpenJoinSubmit}
                data-testid="open-access-card"
                className="mt-5 rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50/80 dark:bg-emerald-950/35 p-4 space-y-3.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-800 dark:text-emerald-300">
                      <Radio className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>Réseau partagé automatiquement</span>
                    </div>
                    <p className="mt-1 text-xs text-emerald-900/90 dark:text-emerald-200/90 leading-relaxed">
                      <strong>{hubLock.activeHostName || 'L’Hôte'}</strong> partage actuellement{' '}
                      <strong>{hubLock.filesCount} fichier(s)</strong> en accès direct sans code PIN.
                    </p>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="guest-name-input"
                    className="block text-xs font-semibold text-emerald-950 dark:text-emerald-200 mb-1"
                  >
                    Votre prénom (facultatif)
                  </label>
                  <input
                    id="guest-name-input"
                    type="text"
                    value={guestName}
                    onChange={(e) => setGuestName(e.target.value)}
                    maxLength={48}
                    placeholder="Ex. Camille L. (laisser vide pour accès immédiat)"
                    className="w-full rounded-lg border border-emerald-300 dark:border-emerald-800 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-950 dark:text-white placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
                  />
                </div>

                <button
                  type="submit"
                  disabled={isBusy}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 px-5 py-3 text-sm font-semibold text-white transition-colors cursor-pointer min-h-[44px]"
                >
                  <FolderDown className="w-4 h-4" aria-hidden="true" />
                  Accéder aux fichiers partagés
                  <ArrowRight className="w-4 h-4" aria-hidden="true" />
                </button>
              </form>
            )}

            {/* Toggle for PIN login when Open Access is active, or direct PIN form otherwise */}
            {canJoinOpenDirectly ? (
              <div className="mt-5 pt-4 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowPinForm((prev) => !prev)}
                  aria-expanded={showPinForm}
                  className="w-full flex items-center justify-between text-xs font-semibold text-slate-600 dark:text-slate-400 hover:text-slate-950 dark:hover:text-white cursor-pointer py-1"
                >
                  <span>Connexion par code PIN (Professeur ou PIN Classe)</span>
                  {showPinForm ? (
                    <ChevronUp className="w-4 h-4" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="w-4 h-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            ) : (
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
                {hubLock.hostActive
                  ? 'L’Hôte a activé la protection par code PIN. Saisissez le PIN Classe ou le PIN Professeur.'
                  : 'Saisissez le PIN Classe ou le PIN Professeur une fois qu’un appareil a démarré le Hub.'}
              </p>
            )}

            {(!canJoinOpenDirectly || showPinForm) && (
              <form onSubmit={handleJoinSubmit} className="mt-4 space-y-4" noValidate>
                <div>
                  <label
                    htmlFor="join-pin-input"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Code PIN (6 chiffres)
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
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-10 pr-4 py-3 text-lg font-mono font-bold tracking-[0.22em] text-slate-950 dark:text-white placeholder:tracking-normal placeholder:font-sans placeholder:font-normal placeholder:text-sm placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20 tabular-nums"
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

                <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 pt-1">
                  <span>
                    Appareil détecté :{' '}
                    <strong className="text-slate-800 dark:text-slate-200">{getOSLabel(clientOs)}</strong>
                  </span>
                  <span>WebRTC LAN sans STUN</span>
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

          <div className="mt-6 pt-5 border-t border-slate-200 dark:border-slate-800 flex items-start gap-2.5 text-xs text-slate-600 dark:text-slate-400">
            <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              Aucun compte cloud ni internet requis. Les fichiers restent confinés au réseau local de la salle et sont purgés dès la fermeture du Hub.
            </span>
          </div>
        </section>
      </div>

      {/* 3-Role Architecture Overview Strip */}
      <section aria-label="Fonctionnement des 3 rôles" className="mt-10 grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
          <div className="text-xs font-semibold text-blue-700 dark:text-blue-400 font-mono">
            01. Hôte Réseau
          </div>
          <h3 className="mt-2 text-base font-bold text-slate-950 dark:text-white">
            Hub local & Signaling WebRTC
          </h3>
          <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            N’importe quel PC Windows, macOS ou Linux crée le Hub, diffuse les chunks initiaux et coordonne l’essaim P2P.
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
          <div className="text-xs font-semibold text-amber-700 dark:text-amber-400 font-mono">
            02. Professeur
          </div>
          <h3 className="mt-2 text-base font-bold text-slate-950 dark:text-white">
            Publication & Boîte de dépôt
          </h3>
          <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            Déposez supports PDF, présentations et installateurs lourds (.exe, .dmg, .deb, .apk) par OS cible, puis collectez les devoirs.
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
          <div className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 font-mono">
            03. Étudiants
          </div>
          <h3 className="mt-2 text-base font-bold text-slate-950 dark:text-white">
            Essaimage P2P & Fallback HTTP
          </h3>
          <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            Détection automatique de l’OS, échange direct des chunks entre élèves via WebRTC et repli HTTP Range transparent si bloqué.
          </p>
        </div>
      </section>
    </main>
  );
};
