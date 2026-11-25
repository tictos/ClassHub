import { execFile, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import QRCode from 'qrcode';
import type { HotspotShareState, NetworkDiagnosticSummary } from '../src/types/mesh.ts';

const execFileAsync = promisify(execFile);

const SAFE_IFNAME_REGEX = /^[a-zA-Z0-9._-]{1,32}$/;

/**
 * Escapes special characters for standard Wi-Fi QR Code format (ZXing / iOS / Android):
 * WIFI:T:WPA;S:<ssid>;P:<password>;;
 */
export function escapeWifiQrField(value: string): string {
  return value.replace(/([\\;,:"])/g, '\\$1');
}

export function buildWifiQrPayload(ssid: string, password: string): string {
  const cleanSsid = ssid.trim().slice(0, 32);
  const cleanPass = password.trim().slice(0, 63);
  const authType = cleanPass.length > 0 ? 'WPA' : 'nopass';
  const escapedSsid = escapeWifiQrField(cleanSsid);
  const escapedPass = escapeWifiQrField(cleanPass);
  return cleanPass.length > 0
    ? `WIFI:T:${authType};S:${escapedSsid};P:${escapedPass};;`
    : `WIFI:T:nopass;S:${escapedSsid};;`;
}

export function classifyHotspotCapability(
  platform: string,
  hasWifiInterface: boolean
): {
  canAutoToggle: boolean;
  canOpenOsSettings: boolean;
  fallbackStatus: 'lan_ready' | 'manual_os_required';
} {
  if (platform === 'win32') {
    return { canAutoToggle: true, canOpenOsSettings: true, fallbackStatus: 'manual_os_required' };
  }
  if (platform === 'linux' && hasWifiInterface) {
    return { canAutoToggle: true, canOpenOsSettings: true, fallbackStatus: 'lan_ready' };
  }
  if (platform === 'darwin') {
    return { canAutoToggle: false, canOpenOsSettings: true, fallbackStatus: 'manual_os_required' };
  }
  return { canAutoToggle: false, canOpenOsSettings: false, fallbackStatus: 'lan_ready' };
}

/**
 * Detects whether macOS Internet Sharing (`bridge100`, 192.168.2.x) is already active
 * (e.g. when sharing an active USB-tethered phone or Ethernet link to Wi-Fi).
 */
export function detectActiveMacHotspot(diagnostic: NetworkDiagnosticSummary): string | null {
  if (diagnostic.platform !== 'darwin') return null;
  const bridge = diagnostic.interfaces.find(
    (iface) => iface.name.toLowerCase() === 'bridge100' || iface.address.startsWith('192.168.2.')
  );
  return bridge ? bridge.address : null;
}

/**
 * Static, non-interpolated PowerShell script that creates a 100% OFFLINE standalone
 * Wi-Fi Access Point on Windows 10/11 using WinRT WiFiDirectAdvertisementPublisher
 * (Legacy AP mode — works WITHOUT any Wi-Fi box, Ethernet cable, internet, or admin rights!).
 * Stays alive until terminated by HotspotManager.stopAppHotspot().
 */
const WINDOWS_WIFI_DIRECT_AP_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Windows.Devices.WiFiDirect.WiFiDirectAdvertisementPublisher,Windows.Devices.WiFiDirect,ContentType=WindowsRuntime] | Out-Null
[Windows.Security.Credentials.PasswordCredential,Windows.Security.Credentials,ContentType=WindowsRuntime] | Out-Null
$pub = New-Object Windows.Devices.WiFiDirect.WiFiDirectAdvertisementPublisher
$pub.Advertisement.IsAutonomousGroupOwnerEnabled = $true
$pub.Advertisement.ListenStateDiscoverability = [Windows.Devices.WiFiDirect.WiFiDirectAdvertisementListenStateDiscoverability]::Normal
$pub.Advertisement.LegacySettings.IsEnabled = $true
$rng = New-Object System.Random
$pass = -join ((48..57) + (65..72) + (74..78) + (80..90) | Get-Random -Count 8 | ForEach-Object {[char]$_})
$pub.Advertisement.LegacySettings.Ssid = 'DIRECT-CM-ClassMesh'
$cred = New-Object Windows.Security.Credentials.PasswordCredential
$cred.Password = $pass
$pub.Advertisement.LegacySettings.Passphrase = $cred
$pub.Start()
$deadline = (Get-Date).AddSeconds(6)
while ($pub.Status.ToString() -ne 'Started' -and (Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 150
}
if ($pub.Status.ToString() -eq 'Started') {
  $out = @{
    ok = $true
    ssid = $pub.Advertisement.LegacySettings.Ssid
    passphrase = $pub.Advertisement.LegacySettings.Passphrase.Password
  } | ConvertTo-Json -Compress
  [Console]::Out.WriteLine($out)
  [Console]::Out.Flush()
  while ($true) { Start-Sleep -Seconds 5 }
} else {
  [Console]::Out.WriteLine('{"ok":false,"reason":"start_failed"}')
  [Console]::Out.Flush()
  exit 1
}
`.trim();

// Fallback Windows Mobile Hotspot script (when a connection profile exists)
const WINDOWS_TETHERING_START_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Windows.Networking.Connectivity.NetworkInformation,Windows.Networking.Connectivity,ContentType=WindowsRuntime] | Out-Null
[Windows.Networking.NetworkOperators.NetworkOperatorTetheringManager,Windows.Networking.NetworkOperators,ContentType=WindowsRuntime] | Out-Null
$profile = [Windows.Networking.Connectivity.NetworkInformation]::GetInternetConnectionProfile()
if (-not $profile) {
  $profiles = [Windows.Networking.Connectivity.NetworkInformation]::GetConnectionProfiles()
  $profile = $profiles | Select-Object -First 1
}
if (-not $profile) {
  Write-Output '{"ok":false,"reason":"no_profile"}'
  exit 0
}
$mgr = [Windows.Networking.NetworkOperators.NetworkOperatorTetheringManager]::CreateFromConnectionProfile($profile)
if ($mgr.TetheringOperationalState -ne 'On') {
  $op = $mgr.StartTetheringAsync()
  while ($op.Status -eq 'Started') { Start-Sleep -Milliseconds 150 }
}
$cfg = $mgr.GetCurrentAccessPointConfiguration()
$state = $mgr.TetheringOperationalState.ToString()
@{
  ok = ($state -eq 'On')
  state = $state
  ssid = $cfg.Ssid
  passphrase = $cfg.Passphrase
} | ConvertTo-Json -Compress
`.trim();

async function generateWifiQrDataUrl(ssid: string, password: string): Promise<string | null> {
  const cleanSsid = ssid.trim();
  if (!cleanSsid) return null;
  const payload = buildWifiQrPayload(cleanSsid, password);
  return QRCode.toDataURL(payload, {
    width: 240,
    margin: 2,
    color: {
      dark: '#0F172A',
      light: '#FFFFFF',
    },
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class HotspotManager {
  private currentState: HotspotShareState | null = null;
  private activeLinuxConName: string | null = null;
  private activeWinApProcess: ChildProcess | null = null;

  getState(): HotspotShareState | null {
    return this.currentState;
  }

  /**
   * Called automatically when the Host launches the Hub (or clicks "Créer réseau Wi-Fi").
   * Goal: Create a standalone 100% OFFLINE Wi-Fi network directly from the Host PC's Wi-Fi card
   * WITHOUT requiring a Wi-Fi box or internet connection!
   * - Windows 10/11: Spawns WinRT WiFiDirectAdvertisementPublisher (Legacy WPA2 AP, works 100% offline!),
   *   falling back to Mobile Hotspot if needed.
   * - Linux: Creates a standalone NetworkManager Hotspot (`nmcli device wifi hotspot`), works 100% offline!
   * - macOS: Auto-detects active `bridge100` (192.168.2.1) when an active USB/Ethernet link is shared
   *   to Wi-Fi, or explains real 100% offline options (smartphone Hotspot with mobile data OFF, or USB source).
   */
  async autoShareOnHostStart(diagnostic: NetworkDiagnosticSummary): Promise<HotspotShareState> {
    const platform = process.platform;
    const now = new Date().toISOString();
    const bandHint = diagnostic.p2pReinforced
      ? 'Mode P2P renforcé (2,4 GHz / mixte)'
      : 'Bande rapide détectée (5 GHz / LAN)';

    if (platform === 'win32') {
      // Reuse existing active Windows SoftAP if already running
      if (this.activeWinApProcess && !this.activeWinApProcess.killed && this.currentState?.status === 'hotspot_active') {
        return this.currentState;
      }

      const wifiDirectState = await this.tryStartWindowsWifiDirectAp(bandHint, now);
      if (wifiDirectState) {
        this.currentState = wifiDirectState;
        await sleep(1200); // Allow Windows DHCP to assign 192.168.137.1 to the new virtual AP adapter
        return wifiDirectState;
      }

      const tetheringState = await this.tryStartWindowsTethering(bandHint, now);
      if (tetheringState) {
        this.currentState = tetheringState;
        if (tetheringState.status === 'hotspot_active') {
          await sleep(1000);
        }
        return tetheringState;
      }
    } else if (platform === 'linux') {
      const linuxState = await this.tryStartLinuxNmcliHotspot(bandHint, now);
      if (linuxState) {
        this.currentState = linuxState;
        await sleep(1200); // Allow NetworkManager to assign 10.42.0.1
        return linuxState;
      }
    } else if (platform === 'darwin') {
      const macBridgeIp = detectActiveMacHotspot(diagnostic);
      if (macBridgeIp) {
        const activeMac: HotspotShareState = {
          status: 'hotspot_active',
          mode: 'os_hotspot',
          ssid: this.currentState?.ssid ?? 'Partage Wi-Fi macOS',
          password: this.currentState?.password ?? null,
          bandHint: 'Point d’accès local macOS (bridge100)',
          message: `Réseau Wi-Fi local macOS détecté (${macBridgeIp}) — fonctionne 100 % hors-ligne sans box Wi-Fi ! Les étudiants peuvent se connecter directement à votre Mac.`,
          canAutoToggle: false,
          canOpenOsSettings: true,
          startedByApp: false,
          wifiQrDataUrl: this.currentState?.wifiQrDataUrl ?? null,
          platform,
          updatedAt: now,
        };
        this.currentState = activeMac;
        return activeMac;
      }

      const macState: HotspotShareState = {
        status: diagnostic.hasReachableLan ? 'lan_ready' : 'manual_os_required',
        mode: diagnostic.hasReachableLan ? 'lan_existing' : 'manual_required',
        ssid: null,
        password: null,
        bandHint,
        message: diagnostic.hasReachableLan
          ? `Hub accessible sur le réseau local (${diagnostic.hubUrl}). Tous les appareils connectés au même Wi-Fi ou Hotspot peuvent télécharger directement sans internet.`
          : 'Sur macOS, Apple n’émet pas de Wi-Fi dans Partage Internet sans interface source active (Pont Thunderbolt seul reste invisible). Solution la plus simple 100 % hors-ligne : activez le Partage de connexion d’un smartphone (données mobiles coupées = 0 Mo utilisé) et connectez ce Mac + les élèves dessus, ou branchez un téléphone en USB au Mac avant d’activer Partage Internet → Wi-Fi.',
        canAutoToggle: false,
        canOpenOsSettings: true,
        startedByApp: false,
        wifiQrDataUrl: null,
        platform,
        updatedAt: now,
      };
      this.currentState = macState;
      return macState;
    }

    const lanReady: HotspotShareState = {
      status: diagnostic.hasReachableLan ? 'lan_ready' : 'manual_os_required',
      mode: diagnostic.hasReachableLan ? 'lan_existing' : 'manual_required',
      ssid: null,
      password: null,
      bandHint,
      message: diagnostic.hasReachableLan
        ? `Hub partagé automatiquement sur tout le réseau local (${diagnostic.hubUrl}). Tous les appareils connectés au même Wi-Fi ou routeur peuvent y accéder directement.`
        : `Serveur prêt sur localhost:${diagnostic.port}, mais aucune carte Wi-Fi autonome n’a pu être démarrée sur cette machine. Activez un point d’accès (PC ou smartphone hors-ligne) puis cliquez sur Actualiser l’IP.`,
      canAutoToggle: platform === 'win32',
      canOpenOsSettings: platform === 'win32',
      startedByApp: false,
      wifiQrDataUrl: null,
      platform,
      updatedAt: now,
    };
    this.currentState = lanReady;
    return lanReady;
  }

  /**
   * Starts a 100% offline Windows Wi-Fi Direct Legacy Access Point (no router, no internet, no admin).
   */
  private tryStartWindowsWifiDirectAp(
    bandHint: string,
    now: string
  ): Promise<HotspotShareState | null> {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (val: HotspotShareState | null) => {
        if (!settled) {
          settled = true;
          resolve(val);
        }
      };

      try {
        const child = spawn(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_WIFI_DIRECT_AP_SCRIPT],
          { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
        );

        let buffer = '';
        const timer = setTimeout(() => {
          try {
            child.kill();
          } catch {
            // ignore
          }
          finish(null);
        }, 7500);

        child.stdout?.on('data', (chunk: Buffer) => {
          buffer += chunk.toString('utf8');
          const newlineIdx = buffer.indexOf('\n');
          if (newlineIdx === -1) return;

          const firstLine = buffer.slice(0, newlineIdx).trim();
          clearTimeout(timer);
          try {
            const parsed = JSON.parse(firstLine) as {
              ok?: boolean;
              ssid?: string;
              passphrase?: string;
            };
            if (parsed.ok && parsed.ssid) {
              const ssid = String(parsed.ssid).slice(0, 32);
              const password =
                typeof parsed.passphrase === 'string' ? parsed.passphrase.slice(0, 63) : '';
              this.activeWinApProcess = child;
              child.on('exit', () => {
                if (this.activeWinApProcess === child) {
                  this.activeWinApProcess = null;
                }
              });
              void generateWifiQrDataUrl(ssid, password).then((wifiQrDataUrl) => {
                finish({
                  status: 'hotspot_active',
                  mode: 'wifi_direct_ap',
                  ssid,
                  password: password || null,
                  bandHint,
                  message: `Réseau Wi-Fi autonome créé sans box ni internet (« ${ssid} »). Les étudiants peuvent s’y connecter directement puis scanner le QR Code du Hub.`,
                  canAutoToggle: true,
                  canOpenOsSettings: true,
                  startedByApp: true,
                  wifiQrDataUrl,
                  platform: 'win32',
                  updatedAt: now,
                });
              });
              return;
            }
          } catch {
            // Fall through to cleanup
          }
          try {
            child.kill();
          } catch {
            // ignore
          }
          finish(null);
        });

        child.on('error', () => {
          clearTimeout(timer);
          finish(null);
        });

        child.on('exit', () => {
          clearTimeout(timer);
          finish(null);
        });
      } catch {
        finish(null);
      }
    });
  }

  private async tryStartWindowsTethering(
    bandHint: string,
    now: string
  ): Promise<HotspotShareState | null> {
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_TETHERING_START_SCRIPT],
        { timeout: 6000, windowsHide: true }
      );
      const parsed = JSON.parse(stdout.trim()) as {
        ok?: boolean;
        ssid?: string;
        passphrase?: string;
      };
      if (parsed.ok && parsed.ssid) {
        const ssid = String(parsed.ssid).slice(0, 32);
        const password = typeof parsed.passphrase === 'string' ? parsed.passphrase.slice(0, 63) : '';
        const wifiQrDataUrl = await generateWifiQrDataUrl(ssid, password);
        return {
          status: 'hotspot_active',
          mode: 'os_hotspot',
          ssid,
          password: password || null,
          bandHint,
          message: `Point d’accès Windows activé automatiquement (« ${ssid} »). Les étudiants peuvent rejoindre ce Wi-Fi puis ouvrir le Hub.`,
          canAutoToggle: true,
          canOpenOsSettings: true,
          startedByApp: true,
          wifiQrDataUrl,
          platform: 'win32',
          updatedAt: now,
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  private async tryStartLinuxNmcliHotspot(
    bandHint: string,
    now: string
  ): Promise<HotspotShareState | null> {
    try {
      const { stdout: devOut } = await execFileAsync(
        'nmcli',
        ['-t', '-f', 'DEVICE,TYPE,STATE', 'device'],
        { timeout: 2500 }
      );
      const wifiLine = devOut
        .split('\n')
        .map((line) => line.trim())
        .find((line) => line.includes(':wifi:'));

      if (!wifiLine) {
        return null;
      }

      const wifiIfname = wifiLine.split(':')[0] ?? '';
      if (!SAFE_IFNAME_REGEX.test(wifiIfname)) {
        return null;
      }

      const ssid = 'ClassMesh-Hub';
      const password = crypto.randomBytes(4).toString('hex');
      const conName = 'ClassMesh-AutoHotspot';

      await execFileAsync(
        'nmcli',
        [
          'device',
          'wifi',
          'hotspot',
          'ifname',
          wifiIfname,
          'con-name',
          conName,
          'ssid',
          ssid,
          'password',
          password,
        ],
        { timeout: 6000 }
      );

      this.activeLinuxConName = conName;
      const wifiQrDataUrl = await generateWifiQrDataUrl(ssid, password);

      return {
        status: 'hotspot_active',
        mode: 'os_hotspot',
        ssid,
        password,
        bandHint,
        message: `Réseau Wi-Fi autonome Linux créé sans box ni internet (« ${ssid} » sur ${wifiIfname}). Tous les appareils de la salle peuvent s’y connecter.`,
        canAutoToggle: true,
        canOpenOsSettings: true,
        startedByApp: true,
        wifiQrDataUrl,
        platform: 'linux',
        updatedAt: now,
      };
    } catch {
      return null;
    }
  }

  /**
   * Opens the native OS Hotspot / Sharing settings panel directly on the Host PC
   * using strictly hardcoded OS commands (zero user input).
   */
  async openOsHotspotSettings(): Promise<{ ok: boolean; message: string }> {
    const platform = process.platform;
    try {
      if (platform === 'darwin') {
        await execFileAsync(
          'open',
          ['x-apple.systempreferences:com.apple.Sharing-Settings.extension'],
          { timeout: 3000 }
        );
        return {
          ok: true,
          message:
            'Réglages Partage macOS ouverts : Partage Internet → Wi-Fi ne diffuse un réseau que si l’interface source a un lien actif (ex. téléphone branché en USB ou Ethernet). Sans câble, utilisez le Hotspot d’un smartphone avec données mobiles coupées (100 % hors-ligne).',
        };
      }
      if (platform === 'win32') {
        await execFileAsync('cmd.exe', ['/c', 'start', '', 'ms-settings:network-mobilehotspot'], {
          timeout: 3000,
          windowsHide: true,
        });
        return {
          ok: true,
          message: 'Paramètres Point d’accès sans fil Windows ouverts.',
        };
      }
      if (platform === 'linux') {
        await execFileAsync('gnome-control-center', ['wifi'], { timeout: 3000 });
        return {
          ok: true,
          message: 'Paramètres Wi-Fi Linux ouverts.',
        };
      }
      return {
        ok: false,
        message: 'Ouverture automatique des réglages système indisponible sur cet environnement.',
      };
    } catch {
      return {
        ok: false,
        message:
          'Impossible d’ouvrir automatiquement les réglages système depuis cet environnement (exécutez l’app directement sur votre ordinateur local).',
      };
    }
  }

  /**
   * Allows the Host to enter their active Wi-Fi / Hotspot SSID and password (e.g. on macOS or Pocket Router)
   * purely to generate a scannable Wi-Fi QR Code in memory — never passed to any OS shell.
   */
  async setManualWifiQr(ssid: string, password: string): Promise<HotspotShareState> {
    const cleanSsid = ssid.trim().slice(0, 32);
    const cleanPass = password.trim().slice(0, 63);
    const wifiQrDataUrl = await generateWifiQrDataUrl(cleanSsid, cleanPass);
    const prev = this.currentState;
    const next: HotspotShareState = {
      status: cleanSsid ? 'hotspot_active' : (prev?.status ?? 'lan_ready'),
      mode: prev?.mode ?? 'os_hotspot',
      ssid: cleanSsid || null,
      password: cleanPass || null,
      bandHint: prev?.bandHint ?? 'Réseau local',
      message: cleanSsid
        ? `QR Code Wi-Fi prêt pour « ${cleanSsid} ». Les étudiants peuvent scanner le Wi-Fi puis accéder au Hub sans saisir de mot de passe.`
        : (prev?.message ?? 'Hub partagé automatiquement sur le réseau local.'),
      canAutoToggle: prev?.canAutoToggle ?? false,
      canOpenOsSettings: prev?.canOpenOsSettings ?? (process.platform === 'darwin' || process.platform === 'win32'),
      startedByApp: prev?.startedByApp ?? false,
      wifiQrDataUrl,
      platform: process.platform,
      updatedAt: new Date().toISOString(),
    };
    this.currentState = next;
    return next;
  }

  /**
   * Tears down any Windows SoftAP process or Linux Hotspot started by ClassMesh when the Host releases the Hub.
   */
  async stopAppHotspot(): Promise<void> {
    const winChild = this.activeWinApProcess;
    this.activeWinApProcess = null;

    if (winChild && !winChild.killed) {
      try {
        winChild.kill();
      } catch {
        // Ignore already exited child
      }
    }

    const conName = this.activeLinuxConName;
    this.activeLinuxConName = null;
    this.currentState = null;

    if (conName && process.platform === 'linux') {
      try {
        await execFileAsync('nmcli', ['connection', 'down', conName], { timeout: 3000 });
        await execFileAsync('nmcli', ['connection', 'delete', conName], { timeout: 3000 });
      } catch {
        // Ignore teardown errors if user already switched Wi-Fi manually
      }
    }
  }
}
