import React, { useState } from 'react';
import { CheckCircle2, Router, Wifi } from 'lucide-react';
import type { NetworkDiagnosticSummary } from '../types/mesh.ts';

type GuidePlatform = 'windows' | 'macos' | 'linux' | 'router';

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
  windows: {
    label: 'Windows 10 / 11',
    subtitle: 'Point d’accès Wi-Fi Direct autonome créé sans box ni internet (192.168.137.1)',
    capacity: '8–16 appareils directs (ou 30+ via routeur)',
    steps: [
      {
        title: 'Création automatique du Wi-Fi autonome (sans box)',
        detail:
          'Dès le lancement du Hub, ClassMesh démarre automatiquement un point d’accès Wi-Fi Direct standard (DIRECT-CM-ClassMesh) directement depuis la carte Wi-Fi du PC — même sans box Wi-Fi ni internet.',
        tip: 'Le QR Code Wi-Fi et le mot de passe apparaissent automatiquement dans le tableau de bord Hôte.',
      },
      {
        title: 'Alternative manuelle (Point d’accès sans fil Windows)',
        detail:
          'Si votre carte Wi-Fi bloque le Wi-Fi Direct, ouvrez Paramètres → Réseau et Internet → Point d’accès sans fil mobile, choisissez Bande réseau : 5 GHz si disponible et activez le partage.',
      },
      {
        title: 'Autoriser le port 3000 dans le pare-feu Windows',
        detail:
          'Lors de la première alerte Sécurité Windows, cochez Réseaux privés et autorisez Node.js / ClassMesh P2P. L’adresse 192.168.137.1:3000 est alors accessible à toute la salle.',
      },
    ],
  },
  macos: {
    label: 'macOS',
    subtitle: 'macOS exige une source active pour diffuser un Wi-Fi — 2 méthodes 100 % hors-ligne',
    capacity: '10–20 appareils en 5 GHz (ou 30+ via routeur)',
    steps: [
      {
        title: 'Méthode la plus simple : Hotspot smartphone (données mobiles coupées)',
        detail:
          'Coupez les données mobiles (4G/5G) sur un smartphone (Android fonctionne même sans carte SIM), activez son Partage de connexion Wi-Fi, puis connectez ce Mac Hôte et les élèves à ce Wi-Fi.',
        tip: '0 Mo d’internet consommé : le téléphone sert uniquement de pont Wi-Fi local entre le Mac et la classe.',
      },
      {
        title: 'Faire diffuser le Wi-Fi par le Mac (avec câble USB actif)',
        detail:
          'Apple empêche Partage Internet de diffuser un Wi-Fi si la source n’a pas de câble actif (Pont Thunderbolt vide reste invisible). Branchez un téléphone en USB (partage USB activé, même sans internet) puis activez Réglages Système → Général → Partage → Partage Internet vers Wi-Fi.',
        tip: 'Une fois le lien USB actif, macOS crée immédiatement bridge100 (192.168.2.1) et diffuse le Wi-Fi.',
      },
      {
        title: 'Détection automatique de l’adresse locale',
        detail:
          'Dès que le Mac obtient son IP locale sur le Hotspot du téléphone ou sur bridge100, ClassMesh met à jour automatiquement l’adresse et le QR Code pour tous les élèves.',
      },
    ],
  },
  linux: {
    label: 'Linux (Ubuntu / Debian)',
    subtitle: 'Point d’accès Wi-Fi natif NetworkManager (très stable en salle de cours)',
    capacity: '20–30 appareils selon chipset Wi-Fi',
    steps: [
      {
        title: 'Activer le Hotspot dans Paramètres Wi-Fi',
        detail:
          'Ouvrez Paramètres → Wi-Fi → menu ⋮ → Activer le point d’accès Wi-Fi. Linux crée automatiquement le sous-réseau local 10.42.0.1 sans nécessiter internet.',
      },
      {
        title: 'Privilégier la bande 5 GHz (mode a)',
        detail:
          'En terminal ou via nm-connection-editor, éditez le profil Hotspot → onglet Wi-Fi → Bande : A (5 GHz) pour multiplier par 4 le débit de départ.',
        tip: 'Commande rapide : nmcli con modify Hotspot 802-11-wireless.band a',
      },
      {
        title: 'Ouvrir le port TCP 3000 si UFW est actif',
        detail:
          'Si le pare-feu UFW est activé, autorisez uniquement le réseau local : sudo ufw allow 3000/tcp. Les échanges WebRTC P2P utilisent ensuite les ports UDP locaux.',
      },
    ],
  },
  router: {
    label: 'Routeur de poche (Recommandé 30+)',
    subtitle: 'Solution la plus fiable pour 25 à 40 élèves simultanés, 100% hors-ligne',
    capacity: '30–50 appareils simultanés (zéro bridage OS)',
    steps: [
      {
        title: 'Brancher le routeur de poche sans câble WAN',
        detail:
          'Alimentez un petit routeur Wi-Fi 5/6 (ex: GL.iNet, TP-Link Travel) sur port USB du PC Hôte. Aucune carte SIM ni connexion internet n’est nécessaire.',
      },
      {
        title: 'Connecter le PC Hôte en Ethernet ou Wi-Fi 5 GHz',
        detail:
          'Idéalement, reliez le PC Hôte au port LAN RJ45 du routeur pour disposer d’un lien Gigabit dédié, tandis que les élèves se connectent au SSID 5 GHz du routeur.',
      },
      {
        title: 'Laisser l’essaimage P2P absorber la charge',
        detail:
          'Désactivez l’option "AP Isolation / Client Isolation" dans le routeur pour permettre aux navigateurs des élèves d’échanger directement leurs chunks en WebRTC.',
        tip: 'Important : si Client Isolation est activé, le fallback HTTP Range prend automatiquement le relais.',
      },
    ],
  },
};

export const HotspotAssistant: React.FC<HotspotAssistantProps> = ({ diagnostic }) => {
  const defaultTab: GuidePlatform =
    diagnostic?.platform === 'darwin'
      ? 'macos'
      : diagnostic?.platform === 'win32'
        ? 'windows'
        : 'router';

  const [selected, setSelected] = useState<GuidePlatform>(defaultTab);
  const current = GUIDE_DATA[selected];

  return (
    <section
      aria-labelledby="hotspot-assistant-heading"
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6"
    >
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 pb-6 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h2
            id="hotspot-assistant-heading"
            className="text-xl font-bold text-slate-950 dark:text-white"
          >
            Assistant Hotspot hors-ligne en 3 étapes
          </h2>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Configurez un réseau local rapide pour 20 à 30 appareils sans aucune connexion internet.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Choisir le matériel réseau"
          className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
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
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-white dark:bg-slate-800 text-slate-950 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-950 dark:hover:text-white'
                }`}
              >
                {GUIDE_DATA[key].label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Platform Summary Strip */}
      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 px-4 py-3 text-sm">
        <div className="flex items-center gap-2.5 text-slate-800 dark:text-slate-200">
          {selected === 'router' ? (
            <Router className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" aria-hidden="true" />
          ) : (
            <Wifi className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" aria-hidden="true" />
          )}
          <span>{current.subtitle}</span>
        </div>
        <span className="font-mono text-xs font-semibold text-slate-600 dark:text-slate-400 tabular-nums">
          Capacité conseillée : {current.capacity}
        </span>
      </div>

      {/* 3 Numbered Steps */}
      <ol className="mt-6 grid grid-cols-1 md:grid-cols-3 gap-6">
        {current.steps.map((step, index) => (
          <li
            key={step.title}
            className="flex flex-col rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50 p-5"
          >
            <div className="flex items-center gap-2.5 text-xs font-semibold text-blue-700 dark:text-blue-400 font-mono">
              <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-blue-600 text-white font-bold">
                {index + 1}
              </span>
              <span>Étape {index + 1} sur 3</span>
            </div>
            <h3 className="mt-3 text-base font-bold text-slate-950 dark:text-white">
              {step.title}
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300 flex-1">
              {step.detail}
            </p>
            {step.tip && (
              <p className="mt-3 pt-3 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400 flex items-start gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{step.tip}</span>
              </p>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
};
