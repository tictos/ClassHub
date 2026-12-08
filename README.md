# ClassMesh P2P

> **Partage de fichiers hors-ligne haute vitesse pour salles de classe** grâce à une architecture hybride **Serveur Local HTTP + Essaim WebRTC Mesh P2P**.

ClassMesh P2P permet à un enseignant et à ses élèves (20 à 30+ appareils) de diffuser des cours, dossiers, logiciels et devoirs sur un simple réseau local Wi-Fi (ou via Wi-Fi éphémère Android / Point d’accès Windows), **sans connexion Internet, sans compte utilisateur et sans exposer le reste du disque dur**.

---

## Fonctionnalités principales

### Architecture à 3 rôles (avec élévation en session)
- **Hôte (PC / Serveur local)** : Démarre le Hub sur le réseau local, gère le Point d’accès / Wi-Fi, affiche les QR Codes (Wi-Fi + accès Hub, avec **mode Vidéoprojecteur** espacé et zoomable par QR) et contrôle l’accès (Accès libre ou Code PIN à 6 chiffres).
- **Professeur** : Publie des fichiers, logiciels multi-OS (détection automatique Windows / macOS / Linux / Android / iOS) ou dossiers complets (archivés à la volée), et collecte les devoirs dans une boîte de dépôt dédiée.
  - *Pratique* : Si le Hub est déjà hébergé sur un poste tiers (ex. PC de salle), le professeur peut rejoindre la classe par défaut en tant qu’étudiant depuis son propre appareil puis saisir le **Code PIN Professeur** (visible uniquement sur le poste Hôte) pour publier ses ressources à distance.
- **Étudiants** : Rejoignent en 1 scan QR ou par Code PIN, téléchargent les fichiers recommandés pour leur OS, et s’entraident automatiquement via l’essaim WebRTC P2P.

### Transfert hybride fiable & vérification d’intégrité
- **Essaim WebRTC Mesh P2P + HTTP Range fallback** : Découpage adaptatif en chunks (256 Ko / 1 Mo) avec reprise sur panne, détection des pairs en veille et bascule HTTP transparente en fin de transfert (anti-blocage à 97 %).
- **Vérification SHA-256** : Contrôle cryptographique côté client après assemblage.
- **Topologie animée (Desktop)** : Visualisation en temps réel de l’essaim P2P sur ordinateur (masquée sur Android pour économiser la batterie et la bande passante).

### Multi-plateforme & Modes hors-ligne natifs
- **Web / PWA** : Interface installable hors-ligne (`public/manifest.webmanifest`, `public/sw.js`).
- **Desktop Windows (Electron + NSIS)** : Installateurs autonomes `x64` (AMD/Intel) et `ARM64` embarquant le serveur Node/Express + gestion du pare-feu Windows et création du raccourci Bureau.
- **Android (Capacitor + Plugins Java natifs)** :
  - Création de **Wi-Fi éphémère** (`LocalOnlyHotspot`) directement depuis le téléphone.
  - **Serveur relais HTTP local intégré** (`LocalRelayServer`, port `8088`) avec détection de l’IP SoftAP réelle et sélection de fichiers natifs pour partager même sans PC Hôte.
  - Téléchargement natif via `DownloadManager` Android et gestion HTTP LAN en clair (`cleartext`).

---

## Structure du projet

```text
.
├── server.ts                   # Point d'entrée Express + Vite (dev) / dist (prod)
├── server/                     # Cœur serveur local (Hub, Auth, Fichiers, Essaim, Hotspot, Releases)
│   ├── authStore.ts            # Sessions, PIN Étudiants, PIN Professeur, élévation de rôle
│   ├── electronEntry.ts        # Entrée serveur embarquée pour le package Desktop Electron
│   ├── fileStore.ts            # Stockage éphémère, streaming HTTP Range & boîte de dépôt
│   ├── hotspotManager.ts       # Assistant Point d'accès Windows / Linux
│   ├── hubServer.ts            # Routes REST + signalisation Socket.io
│   ├── networkDiagnostic.ts    # Détection IP LAN fiable & filtrage d'interfaces virtuelles
│   ├── releaseCatalog.ts       # Catalogue /api/releases & validation sécurisée des paquets
│   └── swarmCoordinator.ts     # Orchestration des chunks & santé des pairs WebRTC
├── src/                        # Application React + TypeScript + Tailwind CSS
│   ├── components/             # Landing, Dashboards (Hôte/Prof/Étudiant), Scanner QR, Modal Téléchargements
│   ├── config/                 # Configuration liens externes (appDistribution.ts)
│   ├── plugins/                # Ponts Capacitor natifs (hotspot, serveur relais local)
│   └── utils/                  # Moteur hybride WebRTC/HTTP, détection OS/arch, Smart Join URL
├── electron/                   # Enveloppe Desktop Electron (main, preload, gestion téléchargements)
├── android/                    # Projet natif Android (Capacitor + plugins Java locaux)
├── ios/                        # Projet natif iOS (Capacitor)
├── scripts/                    # Scripts de build Windows Setup, Android Studio ZIP & icônes
└── tests/                      # Tests unitaires Node (node:test via tsx)
```

---

## Prérequis & Démarrage rapide

- **Node.js 20+** (recommandé : Node 22 LTS)
- **npm** (ou **bun**)

```bash
# 1. Installer les dépendances
npm install

# 2. Copier la configuration exemple (facultatif)
cp .env.example .env

# 3. Lancer le serveur de développement (http://localhost:3000)
npm run dev
```

### Commandes de vérification

```bash
# Exécuter tous les tests unitaires
npm test

# Vérifier les types TypeScript
npm run lint

# Compiler le frontend de production (dist/)
npm run build
```

---

## Compilation des paquets Desktop & Mobile

Les binaires compilés sont générés dans `releases/` (dossier ignoré par Git en raison de sa taille).

### Windows (Installateurs `Setup.exe` x64 & ARM64)
Génère `ClassMesh-P2P-1.0.0-win-x64-Setup.exe` et `ClassMesh-P2P-1.0.0-win-arm64-Setup.exe` dans `releases/` avec leur manifeste SHA-256 :

```bash
npm run build:windows
```

### Android (Accès anticipé Google Play & Compilation locale)

L’application mobile est actuellement en **accès anticipé sur Google Play** :
1. Rejoignez d’abord le groupe des testeurs pour autoriser votre compte Google : [Google Group des testeurs](https://groups.google.com/g/testeurs_des_applications)
2. Accédez ensuite au programme de test et installez l’application via Google Play : [Rejoindre le test Google Play](https://play.google.com/apps/testing/com.tictechdigital.classmesh)

Pour compiler vous-même depuis les sources (`npm run build:android-studio` ou directement dans `android/`) :

```bash
npm run build:android-studio
```

Pour compiler directement depuis le dossier `android/` (avec Java 21 / Android SDK 36) :

```bash
cd android
./gradlew assembleDebug    # Génère l'APK de test
./gradlew bundleRelease    # Génère l'AAB pour Google Play
```

---

## Variables d’environnement (`.env`)

Toutes les variables sont optionnelles. Voir [`.env.example`](.env.example) :

| Variable | Description |
| :--- | :--- |
| `PORT` | Port HTTP local du Hub (par défaut `3000`). |
| `CLASSMESH_CLASS_PIN` | PIN Étudiants personnalisé (aléatoire à 6 chiffres par défaut). |
| `CLASSMESH_TEACHER_PIN` | PIN Professeur personnalisé (aléatoire à 6 chiffres par défaut). |
| `CLASSMESH_STORAGE_DIR` | Dossier temporaire de stockage des fichiers partagés. |
| `VITE_WINDOWS_X64_URL` | Lien direct externe (ex. GitHub Releases) vers l’installateur Windows x64 `.exe`. |
| `VITE_WINDOWS_ARM64_URL` | Lien direct externe vers l’installateur Windows ARM64 `.exe`. |
| `VITE_ANDROID_APK_URL` | Lien direct externe vers l’APK Android signé. |
| `VITE_PLAYSTORE_TEST_URL` | Lien d’inscription au programme testeur Google Play. |
| `VITE_PLAYSTORE_GROUP_URL` | Lien vers le Google Group des testeurs pour l’accès anticipé. |
| `VITE_PLAYSTORE_SIGNUP_URL` | Lien externe optionnel alternatif pour l’inscription testeur. |

---

## Confidentialité & Sécurité

- **100 % local et éphémère** : Tous les transferts transitent exclusivement sur votre réseau local (Wi-Fi / LAN / Hotspot). Aucun fichier, identifiant ou donnée n’est envoyé vers un serveur externe.
- **Nettoyage automatique** : Les ressources partagées et la boîte de dépôt sont isolées dans un espace temporaire et supprimées à la fermeture du Hub.
- **Protection contre les traversées de chemin** : Validation stricte des noms de fichiers, contrôle SHA-256 et jetons d’authentification par rôle (`host`, `teacher`, `student`).

---

## Licence

Ce projet est distribué sous licence **Apache 2.0**. Consultez le fichier [`LICENSE`](LICENSE) pour plus de détails.
