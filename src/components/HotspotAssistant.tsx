import React, { useState } from 'react';
import { CheckCircle2, Router, ShieldCheck, Wifi } from 'lucide-react';
import type { NetworkDiagnosticSummary } from '../types/mesh.ts';

type GuidePlatform = 'ephemeral' | 'windows' | 'macos' | 'linux' | 'router';

interface HotspotAssistantProps {
  diagnostic: NetworkDiagnosticSummary | null;
}

const GUIDE_DATA: Record<
  GuidePlatform,
  {
    label: string;
    subtitle: string;
    capacity: string;
    steps: Array<{ title: string; detail: string; tip?: string }>;
  }
> = {
  ephemeral: {
    label: 'Wi-Fi éphémère',
    subtitle: 'Réseau temporaire à usage unique sans mot de passe personnel ni internet',
    capacity: '8–12 appareils directs',
    steps: [
      {
        title: 'Sur PC Windows : réseau automatique',
        detail:
          'ClassMesh crée un Wi-Fi temporaire (DIRECT-CM-XXXX) avec une clé unique au lancement du Hub.',
        tip: 'Le réseau disparaît automatiquement à la fermeture.',
      },
      {
        title: 'Sur Android : partage local natif',
        detail:
          'L’application crée un point d’accès local temporaire sans consommer votre forfait mobile.',
        tip: 'Supprimé dès que vous arrêtez le partage.',
      },
      {
        title: 'Au-delà de 12 appareils',
        detail:
          'Utilisez un routeur de poche sans carte SIM ou activez le mode Relais sur 1 ou 2 téléphones déjà servis.',
      },
    ],
  },
  windows: {
    label: 'Windows 10 / 11',
    subtitle: 'Wi-Fi éphémère automatique sur 192.168.137.1',
    capacity: '8–12 appareils directs',
    steps: [
      {
        title: 'Lancer le Wi-Fi éphémère',
        detail:
          'Cliquez sur « Créer Wi-Fi éphémère » pour afficher le QR Code et la clé temporaire.',
      },
      {
        title: 'Débloquer le pare-feu Windows',
        detail:
          'Si Windows bloque l’accès aux téléphones, utilisez le bouton « Débloquer (port 3000) » dans l’alerte rouge.',
      },
      {
        title: 'Renouveler ou fermer',
        detail:
          'Cliquez sur « Nouveau Wi-Fi » pour changer la clé à tout moment ou fermez l’application pour tout couper.',
      },
    ],
  },
  macos: {
    label: 'macOS (M1–M5)',
    subtitle: 'MacBook Air/Pro Apple Silicon · Contournement du partage Wi-Fi restreint sur macOS 15/26',
    capacity: '8–30+ appareils',
    steps: [
      {
        title: 'Option la plus fiable : Hotspot téléphone',
        detail:
          'macOS interdit le partage Wi-Fi sans source câble/USB active. Activez le partage de connexion d’un téléphone (données mobiles coupées = 100 % hors-ligne) et connectez-y le MacBook Pro M5 + les élèves.',
        tip: 'Détecté automatiquement (172.20.10.x iPhone / 192.168.x.x Android).',
      },
      {
        title: 'Partage Internet macOS (via câble)',
        detail:
          'Branchez un câble Ethernet/USB-C ou un téléphone en partage USB, puis activez Réglages Système → Général → Partage → Partage Internet → Wi-Fi.',
        tip: 'ClassMesh bascule automatiquement sur bridge100 / bridge101 (192.168.2.1).',
      },
      {
        title: 'Autoriser Réseau local & Coupe-feu',
        detail:
          'Sur macOS Sequoia 15 / Tahoe 26 (M4/M5), activez Réglages Système → Confidentialité et sécurité → Réseau local → ClassMesh P2P, et autorisez les connexions entrantes si le Coupe-feu est actif.',
        tip: 'Sans cette permission, macOS bloque silencieusement le port 3000 en LAN.',
      },
    ],
  },
  linux: {
    label: 'Linux',
    subtitle: 'Point d’accès temporaire NetworkManager (10.42.0.1)',
    capacity: '10–25 appareils',
    steps: [
      {
        title: 'Profil temporaire nmcli',
        detail:
          'ClassMesh génère un profil Wi-Fi éphémère puis le supprime automatiquement en fin de séance.',
      },
      {
        title: 'Bande 5 GHz recommandée',
        detail:
          'La bande 5 GHz offre un débit nettement supérieur pour les gros installateurs.',
        tip: 'nmcli con modify Hotspot 802-11-wireless.band a',
      },
      {
        title: 'Pare-feu UFW',
        detail:
          'Si UFW est actif, autorisez le port du Hub : sudo ufw allow 3000/tcp.',
      },
    ],
  },
  router: {
    label: 'Routeur de poche (30+)',
    subtitle: 'Recommandé pour 25 à 50 élèves simultanés hors-ligne',
    capacity: '30–50 appareils',
    steps: [
      {
        title: 'Alimenter le routeur sans SIM',
        detail:
          'Branchez un petit routeur Wi-Fi dédié (ex. GL.iNet) sur un port USB du PC Hôte.',
      },
      {
        title: 'Connecter le PC et la classe',
        detail:
          'Reliez le PC au routeur (câble ou 5 GHz) et faites rejoindre ce Wi-Fi aux élèves.',
      },
      {
        title: 'Désactiver Client Isolation',
        detail:
          'Désactivez l’isolation client dans le routeur pour permettre aux élèves d’accéder directement au Hub.',
      },
    ],
  },
};

export const HotspotAssistant: React.FC<HotspotAssistantProps> = ({ diagnostic }) => {
  const defaultTab: GuidePlatform = diagnostic?.platform === 'darwin' ? 'macos' : 'ephemeral';
  const [selected, setSelected] = useState<GuidePlatform>(defaultTab);
  const current = GUIDE_DATA[selected];

  return (
    <section
      aria-labelledby="hotspot-assistant-heading"
      className="rounded-2xl border cm-card-blue p-5 sm:p-6"
    >
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 pb-5 border-b border-slate-200 dark:border-[#203864]">
        <div>
          <h2
            id="hotspot-assistant-heading"
            className="text-lg font-bold text-slate-950 dark:text-white"
          >
            Guide réseau hors-ligne
          </h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-[#9cb0d4]">
            Configurez un Wi-Fi local sans accès internet.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Choisir le matériel réseau"
          className="flex flex-wrap items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#091224] border border-slate-200 dark:border-[#1e335c]"
        >
          {(Object.keys(GUIDE_DATA) as GuidePlatform[]).map((key) => {
            const active = selected === key;
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSelected(key)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-white dark:bg-[#1a3466] text-slate-950 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-[#9cb0d4] hover:text-slate-950 dark:hover:text-white'
                }`}
              >
                {GUIDE_DATA[key].label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Platform Summary Line */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-[#b6c6e3]">
        <div className="flex items-center gap-2">
          {selected === 'ephemeral' ? (
            <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-[#34d399] shrink-0" aria-hidden="true" />
          ) : selected === 'router' ? (
            <Router className="w-4 h-4 text-blue-600 dark:text-[#6ea8ff] shrink-0" aria-hidden="true" />
          ) : (
            <Wifi className="w-4 h-4 text-blue-600 dark:text-[#6ea8ff] shrink-0" aria-hidden="true" />
          )}
          <span>{current.subtitle}</span>
        </div>
        <span className="font-mono font-semibold text-emerald-700 dark:text-[#34d399] tabular-nums">
          {current.capacity}
        </span>
      </div>

      {/* 3 Numbered Steps */}
      <ol className="mt-5 grid grid-cols-1 md:grid-cols-3 gap-5 md:divide-x md:divide-slate-200 dark:md:divide-[#203864]">
        {current.steps.map((step, index) => (
          <li
            key={step.title}
            className={`flex flex-col ${index > 0 ? 'md:pl-5' : ''}`}
          >
            <div className="text-xs font-bold text-blue-600 dark:text-[#6ea8ff] font-mono">
              0{index + 1}
            </div>
            <h3 className="mt-1.5 text-sm font-bold text-slate-950 dark:text-white">
              {step.title}
            </h3>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-[#b6c6e3] flex-1">
              {step.detail}
            </p>
            {step.tip && (
              <p className="mt-2.5 text-xs text-slate-500 dark:text-[#96b8ab] flex items-start gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-[#34d399] shrink-0 mt-0.5" aria-hidden="true" />
                <span>{step.tip}</span>
              </p>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
};
