<p align="center">
  <img src="docs/screenshots/banner.jpeg" alt="ClassMesh P2P — Partage de fichiers hors-ligne pour salles de classe" width="100%" />
</p>

# ClassMesh P2P

> **Partage de fichiers hors-ligne haute vitesse pour salles de classe** grâce à une architecture hybride **Serveur Local HTTP + Essaim WebRTC Mesh P2P**.

ClassMesh P2P permet à un enseignant et à ses élèves (20 à 30+ appareils) de diffuser des cours, dossiers et logiciels sur un simple réseau local Wi-Fi (routeur existant, point d’accès Windows / Linux / macOS ou Wi-Fi éphémère Android), **sans connexion Internet, sans compte utilisateur, sans limite artificielle de taille et sans exposer le reste du disque dur**.

---

## Sommaire

- [Captures d’écran](#captures-décran)
- [Présentation de l’application](#présentation-de-lapplication)
- [Comment fonctionne l’application ?](#comment-fonctionne-lapplication--pas-à-pas)
- [Synchronisation mobile & Relais en cascade](#synchronisation-mobile--relais-en-cascade)
- [Distribution multi-plateforme](#distribution-multi-plateforme)
- [Structure du projet](#structure-du-projet)
- [Prérequis & Démarrage rapide](#prérequis--démarrage-rapide)
- [Compilation des paquets Desktop & Mobile](#compilation-des-paquets-desktop--mobile)
- [Variables d’environnement](#variables-denvironnement-env)
- [Confidentialité & Sécurité](#confidentialité--sécurité)
- [Licence](#licence)

---

## Captures d’écran

### 1. Version Desktop (Windows, macOS M1–M5 & Linux)

| Écran d’accueil | Tableau de bord Hôte |
| :---: | :---: |
| ![Écran d'accueil ClassMesh](docs/screenshots/desktop-landing.png) | ![Tableau de bord Hôte](docs/screenshots/desktop-hub.png) |
| *Démarrage du Hub local, accès libre ou connexion par PIN / QR* | *Gestion des fichiers partagés, compteurs en direct et QR Wi-Fi + Hub* |

| Mode Vidéoprojecteur (Double QR) | Topologie orbitale de l’essaim P2P |
| :---: | :---: |
| ![Mode Vidéoprojecteur avec double QR Code](docs/screenshots/projector-mode.png) | ![Topologie orbitale animée de l'essaim P2P](docs/screenshots/topology-swarm.png) |
| *Affichage plein écran grand format avec QR Wi-Fi et QR Hub espacés* | *Flux P2P animés entre pairs (émeraude), compteurs Hôte et économie Wi-Fi* |

| Assistant Hotspot & Guide réseau | Centre de téléchargements multi-plateforme |
| :---: | :---: |
| ![Assistant Hotspot Windows, Linux et macOS M1-M5](docs/screenshots/hotspot-assistant.png) | ![Modale de téléchargement des versions](docs/screenshots/downloads-modal.png) |
| *Guides hors-ligne dédiés : Wi-Fi éphémère, Windows, macOS (M1–M5), Linux et routeur* | *Installateurs Windows x64/ARM64, macOS M1–M5 et projet Android Studio* |

### 2. Application Mobile Android & Vue Étudiant

| Espace Étudiant (Liste des ressources) | Relais en cascade & Mode Professeur |
| :---: | :---: |
| <img src="docs/screenshots/android-student.png" alt="Espace Étudiant sur mobile" width="280" /> | <img src="docs/screenshots/student-teacher-upgrade.png" alt="Relais en cascade et passage en mode Professeur" width="280" /> |
| *Réception temps réel, bouton Actualiser, filtres par OS et téléchargement direct* | *Relais même Wi-Fi / Wi-Fi éphémère et déverrouillage Professeur par PIN* |

| Accueil Mobile Android (Héberger un Hub) | Tableau de bord Hub Mobile actif |
| :---: | :---: |
| <img src="docs/screenshots/android-mobile-landing.png" alt="Accueil Android pour héberger un Hub mobile" width="280" /> | <img src="docs/screenshots/android-mobile-hub.png" alt="Tableau de bord du Hub Mobile actif sur Android" width="280" /> |
| *Lancement d’un Hub depuis le téléphone (Même Wi-Fi ou Wi-Fi éphémère, PIN optionnel)* | *Compteurs en direct, protection par PIN à 6 chiffres, QR plein écran et taille illimitée* |

### 3. Thèmes & Adaptabilité

| Mode Sombre (Défaut) | Mode Clair |
| :---: | :---: |
| ![Interface en mode sombre](docs/screenshots/theme-dark.png) | ![Interface en mode clair](docs/screenshots/theme-light.png) |
| *Confort visuel en salle sombre et sur vidéoprojecteur* | *Lisibilité élevée en salle lumineuse* |

---

## Présentation de l’application

Dans de nombreuses salles de classe ou ateliers, la connexion Internet est lente, instable ou inexistante. Partager un cours volumineux, un dossier de TP ou un logiciel de plusieurs Go à 30 élèves via clé USB ou cloud devient vite un goulot d’étranglement.

**ClassMesh P2P** résout ce problème en transformant un simple ordinateur (Windows, macOS Apple Silicon ou Linux) — ou un smartphone Android — en **Hub local autonome**. L’application combine un serveur HTTP local haute fiabilité et un **essaim WebRTC Mesh P2P** : plus il y a d’élèves connectés, plus les appareils s’entraident pour redistribuer les fichiers entre eux sur le réseau local.

---

## Comment fonctionne l’application ? (Pas à pas)

### 1. L’Hôte démarre le Hub local
- **Sur PC / Mac** : Depuis l’écran d’accueil, l’hôte saisit le nom de la salle et clique sur **« Héberger le Hub »**. ClassMesh détecte automatiquement l’adresse IP locale réelle de la carte Wi-Fi ou Ethernet (en écartant les interfaces virtuelles VPN/Docker/APIPA).
- **Assistant Hotspot & Routeur existant** :
  - **Windows / Linux** : Aide guidée pour créer un point d’accès temporaire et configurer le pare-feu local.
  - **macOS Apple Silicon (M1–M5)** : Guide dédié privilégiant la connexion à un **routeur Wi-Fi / box existant** (méthode la plus fiable sur M1–M5), avec prise en charge de la détection d’interface `bridge101` lorsque le Partage Internet macOS est activé.
  - **QR Wi-Fi optionnel en ligne** : Vous pouvez intégrer le nom et la clé d’un réseau Wi-Fi existant directement au QR Code afin que les téléphones s’y connectent automatiquement (`QR Wi-Fi : <nom_du_réseau>`).
- **Mode Relais Android** : Un téléphone Android équipé de l’application native démarre un serveur relais HTTP local sur le **port fixe `33455`** en résolvant **l’adresse IP réelle propre à cet appareil** (jamais d’IP codée en dur), soit sur le **même Wi-Fi** (sans obliger les autres à changer de réseau), soit via un **Wi-Fi éphémère (`LocalOnlyHotspot`)**.

### 2. Connexion de la classe : QR Codes & Mode Vidéoprojecteur
- **Double QR Code intelligent** :
  1. Le **QR Code Wi-Fi** (optionnel) pour rejoindre le réseau local automatiquement.
  2. Le **Smart QR Code du Hub** qui ouvre directement l’adresse locale de la session (et pré-remplit le PIN si activé).
- **Mode Vidéoprojecteur** : Affichage plein écran contrasté pour le tableau avec QR Codes espacés et isolables individuellement par clic.
- **Accès libre ou protégé** : Bascule instantanée entre **« Accès libre sans PIN »** et **« Exiger PIN »** (Code PIN Étudiants à 6 chiffres + Code PIN Professeur réservé à l’Hôte).

### 3. Rejoindre la salle (Étudiants & second Professeur)
- Les participants scannent le QR Code ou saisissent le PIN et leur prénom.
- Tout nouvel appareil arrive en vue **Étudiant** par défaut. Pour publier des fichiers depuis un second appareil (smartphone ou PC portable), il suffit d’ouvrir **« Passer en mode Professeur »** et de saisir le **Code PIN Professeur** affiché sur le poste Hôte.

### 4. Partage de fichiers & dossiers sans limite de taille
- **Aucune limite artificielle de taille** : Transferts de plusieurs Go (et jusqu’à **1 To+** selon l’espace disque libre) via upload fractionné et streaming HTTP `Range`.
- **Dossiers complets** : Empaquetage automatique en `.zip` / **ZIP64 au-delà de 4 Go** côté client avant diffusion.
- **Logiciels & installateurs** : Étiquetage automatique par système cible (`.exe`, `.msi`, `.dmg`, `.apk`, `.deb`, etc.).
- **Stockage éphémère isolé** : Seuls les fichiers explicitement ajoutés sont accessibles ; tout est automatiquement purgé à la fermeture du Hub.

### 5. Essaim WebRTC P2P, SHA-256 & Topologie réaliste
- **Recommandation par OS** : Détection automatique de l’appareil (`Windows x64/ARM64`, `macOS`, `Linux`, `Android`, `iOS`) avec lien **« Voir tout »** dès que d’autres ressources visent un autre système.
- **Essaim hybride P2P + HTTP Range** :
  - Découpage en blocs (256 Ko à 1 Mo), redistribution via **WebRTC DataChannel** et repli automatique sur **HTTP Range** si un pair ralentit ou se met en veille (fini les blocages à 97 %).
  - Vérification cryptographique **SHA-256** avant enregistrement final.
- **Topologie orbitale radiale en direct (Desktop)** :
  - Compteurs séparés **Hôte (bleu)** et **P2P (émeraude)**.
  - Flèches courbes émeraude illustrant les transferts entre pairs.
  - Suivi réaliste des déconnexions/reconnexions rapides grâce à l’identifiant d’appareil persistant (`deviceId`) : un appareil qui revient ne crée plus de doublon fantôme en veille.

---

## Synchronisation mobile & Relais en cascade

- **Mise à jour en direct garantie sur mobile** :
  - Diffusion instantanée via Socket.IO (`catalog:updated`) dès qu’un enseignant publie ou supprime une ressource.
  - En-têtes anti-cache stricts (`Cache-Control: no-store`) sur `/api/files`.
  - **Repli HTTP automatique sans déconnexion** : si la WebSocket mobile se fige ou est bloquée, l’application interroge automatiquement `/api/files` toutes les **2,5 s** (6 s / 10 s en filet de sécurité lorsque la connexion est active) et se resynchronise au déverrouillage / retour au premier plan / reconnexion réseau.
  - **Bouton « Actualiser »** en un geste dans l’espace Étudiant.
  - **Relais Android auto-actualisé** : la page web servie par le relais Android met à jour la liste des fichiers automatiquement sans rechargement manuel.
- **Téléchargement natif dans le dossier Téléchargements (Android)** :
  - Les ressources téléchargées depuis l’application Android passent par le gestionnaire natif (`NativeDownloadPlugin` / `DownloadManager`) et s’enregistrent directement dans **Téléchargements** sans échec de stream.
- **Relais en cascade flexible** :
  - Mode **Même Wi-Fi (recommandé)** pour éviter aux nouveaux utilisateurs de devoir changer de réseau.
  - Mode **Wi-Fi éphémère** si le réseau principal est saturé ou absent.

---

## Distribution multi-plateforme

| Plateforme | Format | Remarques |
| :--- | :--- | :--- |
| **Web / PWA** | Navigateur moderne | Fonctionne hors-ligne sur Chrome, Edge, Safari, Firefox. |
| **Windows x64 / ARM64** | `Setup.exe` (Electron + NSIS) | Serveur local embarqué, raccourci Bureau et assistant pare-feu. |
| **macOS Apple Silicon (M1–M5)** | `.dmg` (build macOS) / `.tar.gz` (build Linux) | Autorisation Réseau local (`NSLocalNetworkUsageDescription`) incluse. |
| **Android** | Google Play (accès anticipé) & Projet Android Studio `.zip` | Plugins Java natifs (`LocalOnlyHotspot`, `LocalRelayServer`, `NativeDownload`). |

---

## Structure du projet

```text
.
├── server.ts                   # Point d'entrée Express + Vite (dev) / dist (prod)
├── server/                     # Cœur serveur local (Hub, Auth, Fichiers, Essaim, Hotspot, Releases)
│   ├── authStore.ts            # Sessions, PIN Étudiants, PIN Professeur, élévation de rôle
│   ├── electronEntry.ts        # Entrée serveur embarquée pour Desktop Electron
│   ├── fileStore.ts            # Stockage éphémère, upload chunké & streaming HTTP Range
│   ├── hotspotManager.ts       # Assistant Point d'accès Windows / Linux / détection macOS bridge101
│   ├── hubServer.ts            # Routes REST (no-store, CORS local/Capacitor) + Socket.io
│   ├── networkDiagnostic.ts    # Détection IP LAN fiable & filtrage des interfaces virtuelles
│   ├── releaseCatalog.ts       # Catalogue /api/releases & validation sécurisée des paquets
│   └── swarmCoordinator.ts     # Orchestration P2P, santé des pairs & réconciliation sans doublons
├── src/                        # Application React + TypeScript + Tailwind CSS
│   ├── components/             # Landing, Dashboards, Topologie orbitale, HotspotAssistant, DownloadsModal
│   ├── config/                 # Liens de distribution externes (appDistribution.ts)
│   ├── plugins/                # Ponts Capacitor natifs (hotspot, serveur relais, téléchargement)
│   └── utils/                  # Moteur hybride P2P/HTTP, catalogSync, détection OS/arch, Smart Join
├── electron/                   # Enveloppe Desktop Electron (main, preload, téléchargements)
├── android/                    # Projet natif Android (Capacitor + plugins Java locaux)
├── ios/                        # Projet natif iOS (Capacitor)
├── scripts/                    # Scripts de build Windows, macOS M1–M5, Android Studio ZIP & icônes
├── docs/screenshots/           # Emplacement des captures d'écran affichées dans ce README
└── tests/                      # Tests unitaires et d'intégration (node:test via tsx)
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
# Exécuter tous les tests unitaires et d'intégration
npm test

# Vérifier les types TypeScript
npm run lint

# Compiler le frontend de production (dist/)
npm run build
```

---

## Compilation des paquets Desktop & Mobile

Les paquets compilés sont enregistrés dans `releases/` (dossier ignoré par Git en raison de sa taille) avec leur manifeste SHA-256 (`releases/manifest.json`).

### Windows (`Setup.exe` x64 & ARM64)

```bash
npm run build:windows
```

Génère `ClassMesh-P2P-1.0.0-win-x64-Setup.exe` et `ClassMesh-P2P-1.0.0-win-arm64-Setup.exe`.

### macOS Apple Silicon (M1–M5)

```bash
npm run build:mac:dmg
```

- **Exécuté sur macOS** : génère un installateur `.dmg` natif Apple Silicon (`arm64`).
- **Exécuté sur Linux** (sans `hdiutil`) : génère une archive POSIX vérifiée `ClassMesh-P2P-1.0.0-mac-arm64.tar.gz` contenant `ClassMesh P2P.app` et `LIRE-MOI-macOS-M1-M5.txt`.

### Android (Accès anticipé Google Play & Projet Android Studio)

L’application mobile est disponible en **accès anticipé sur Google Play** :
1. Rejoignez d’abord le groupe des testeurs pour autoriser votre compte Google : [Google Group des testeurs](https://groups.google.com/g/testeurs_des_applications)
2. Accédez ensuite au programme de test et installez l’application via Google Play : [Rejoindre le test Google Play](https://play.google.com/apps/testing/com.tictechdigital.classmesh)

Pour générer le projet Android Studio autonome (`releases/ClassMesh-P2P-1.0.0-Android-Studio.zip`) :

```bash
npm run build:android-studio
```

Pour compiler directement depuis `android/` (Java 21 / Android SDK 36) :

```bash
cd android
./gradlew assembleDebug    # Génère l'APK de test
./gradlew bundleRelease    # Génère le .aab pour Google Play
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
| `VITE_WINDOWS_X64_URL` | Lien externe (ex. GitHub Releases) vers l’installateur Windows x64 `.exe`. |
| `VITE_WINDOWS_ARM64_URL` | Lien externe vers l’installateur Windows ARM64 `.exe`. |
| `VITE_MACOS_ARM64_URL` | Lien externe vers l’installateur macOS Apple Silicon (`.dmg`). |
| `VITE_ANDROID_APK_URL` | Lien externe vers l’APK Android signé. |
| `VITE_PLAYSTORE_TEST_URL` | Lien d’inscription au programme testeur Google Play. |
| `VITE_PLAYSTORE_GROUP_URL` | Lien vers le Google Group des testeurs pour l’accès anticipé. |
| `VITE_PLAYSTORE_SIGNUP_URL` | Lien externe optionnel alternatif pour l’inscription testeur. |

---

## Confidentialité & Sécurité

- **100 % local et éphémère** : Tous les transferts transitent exclusivement sur votre réseau local (Wi-Fi / LAN / Hotspot). Aucun fichier, identifiant ou donnée n’est envoyé vers un serveur externe.
- **Nettoyage automatique** : Les ressources partagées sont isolées dans un espace temporaire et supprimées à la fermeture du Hub.
- **Contrôles de sécurité** : Validation stricte des noms de fichiers (anti-traversée de chemin), vérification SHA-256 des transferts et jetons d’authentification par rôle (`host`, `teacher`, `student`).

---

## Licence

Ce projet est distribué sous licence **Apache 2.0**. Consultez le fichier [`LICENSE`](LICENSE) pour plus de détails.
