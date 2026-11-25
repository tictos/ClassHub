import { execFile } from 'node:child_process';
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
): { canAutoToggle: boolean; fallbackStatus: 'lan_ready' | 'manual_os_required' } {
  if (platform === 'win32' || (platform === 'linux' && hasWifiInterface)) {
    return { canAutoToggle: true, fallbackStatus: 'lan_ready' };
  }
  if (platform === 'darwin') {
    return { canAutoToggle: false, fallbackStatus: 'manual_os_required' };
  }
  return { canAutoToggle: false, fallbackStatus: 'lan_ready' };
}

// Static, non-interpolated PowerShell script to inspect/start Windows 10/11 Mobile Hotspot
const WINDOWS_HOTSPOT_START_SCRIPT = `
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

export class HotspotManager {
  private currentState: HotspotShareState | null = null;
  private activeLinuxConName: string | null = null;

  getState(): HotspotShareState | null {
    return this.currentState;
  }

  /**
   * Called automatically when the Host launches the Hub.
   * 1. The Express/Socket.io server is already listening on 0.0.0.0 (all local LAN/Wi-Fi interfaces).
   * 2. On Windows/Linux desktops with a local Wi-Fi adapter, attempts to activate the OS Hotspot
   *    using strictly hardcoded commands (zero user input passed to shell).
   * 3. On macOS or headless/cloud environments, honestly reports active LAN sharing + manual hotspot instructions.
   */
  async autoShareOnHostStart(diagnostic: NetworkDiagnosticSummary): Promise<HotspotShareState> {
    const platform = process.platform;
    const now = new Date().toISOString();
    const bandHint = diagnostic.p2pReinforced
      ? 'Mode P2P renforcé (2,4 GHz / mixte)'
      : 'Bande rapide détectée (5 GHz / LAN)';

    if (platform === 'win32') {
      const winState = await this.tryStartWindowsHotspot(bandHint, now);
      if (winState) {
        this.currentState = winState;
        return winState;
      }
    } else if (platform === 'linux') {
      const linuxState = await this.tryStartLinuxNmcliHotspot(bandHint, now);
      if (linuxState) {
        this.currentState = linuxState;
        return linuxState;
      }
    } else if (platform === 'darwin') {
      const macState: HotspotShareState = {
        status: 'manual_os_required',
        ssid: null,
        password: null,
        bandHint,
        message: diagnostic.hasReachableLan
          ? `Hub accessible sur le réseau local (${diagnostic.hubUrl}). Sur macOS, utilisez ce Wi-Fi commun ou activez le Partage Internet dans Réglages Système.`
          : 'Aucun réseau Wi-Fi actif détecté sur ce Mac (127.0.0.1 uniquement). Connectez ce Mac et les élèves à un même Wi-Fi / Point d’accès de téléphone (même sans internet), puis actualisez le réseau.',
        canAutoToggle: false,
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
      ssid: null,
      password: null,
      bandHint,
      message: diagnostic.hasReachableLan
        ? `Hub partagé automatiquement sur tout le réseau local (${diagnostic.hubUrl}). Tous les appareils connectés au même Wi-Fi ou routeur peuvent y accéder directement.`
        : 'Serveur prêt sur le port ' +
          diagnostic.port +
          ', mais aucune interface Wi-Fi / LAN active n’est détectée (127.0.0.1). Connectez ce PC à un point d’accès (même hors-ligne) ou un routeur local, puis cliquez sur Actualiser le réseau.',
      canAutoToggle: false,
      startedByApp: false,
      wifiQrDataUrl: null,
      platform,
      updatedAt: now,
    };
    this.currentState = lanReady;
    return lanReady;
  }

  private async tryStartWindowsHotspot(
    bandHint: string,
    now: string
  ): Promise<HotspotShareState | null> {
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_HOTSPOT_START_SCRIPT],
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
          ssid,
          password: password || null,
          bandHint,
          message: `Point d’accès Windows activé automatiquement (« ${ssid} »). Les étudiants peuvent rejoindre ce Wi-Fi puis ouvrir le Hub.`,
          canAutoToggle: true,
          startedByApp: true,
          wifiQrDataUrl,
          platform: 'win32',
          updatedAt: now,
        };
      }
      return {
        status: 'manual_os_required',
        ssid: null,
        password: null,
        bandHint,
        message:
          'Hub partagé sur le réseau local (0.0.0.0). Windows n’a pas pu démarrer le Point d’accès mobile automatiquement : activez-le dans Paramètres → Point d’accès sans fil mobile ou utilisez le Wi-Fi de la salle.',
        canAutoToggle: true,
        startedByApp: false,
        wifiQrDataUrl: null,
        platform: 'win32',
        updatedAt: now,
      };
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
        // Headless server / container / Ethernet-only Linux machine: no Wi-Fi radio to turn into AP
        return null;
      }

      const wifiIfname = wifiLine.split(':')[0] ?? '';
      if (!SAFE_IFNAME_REGEX.test(wifiIfname)) {
        return null;
      }

      const ssid = 'ClassMesh-Hub';
      const password = crypto.randomBytes(4).toString('hex'); // 8-char WPA2 passphrase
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
        ssid,
        password,
        bandHint,
        message: `Hotspot Wi-Fi Linux créé automatiquement (« ${ssid} » sur ${wifiIfname}). Tous les appareils de la salle peuvent s’y connecter.`,
        canAutoToggle: true,
        startedByApp: true,
        wifiQrDataUrl,
        platform: 'linux',
        updatedAt: now,
      };
    } catch {
      // nmcli not installed, no Wi-Fi radio, or insufficient NetworkManager permissions -> fall back cleanly to LAN ready
      return null;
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
      ssid: cleanSsid || null,
      password: cleanPass || null,
      bandHint: prev?.bandHint ?? 'Réseau local',
      message: cleanSsid
        ? `QR Code Wi-Fi prêt pour « ${cleanSsid} ». Les étudiants peuvent scanner le Wi-Fi puis accéder au Hub sans saisir de mot de passe.`
        : (prev?.message ?? 'Hub partagé automatiquement sur le réseau local.'),
      canAutoToggle: prev?.canAutoToggle ?? false,
      startedByApp: prev?.startedByApp ?? false,
      wifiQrDataUrl,
      platform: process.platform,
      updatedAt: new Date().toISOString(),
    };
    this.currentState = next;
    return next;
  }

  /**
   * Tears down any Linux Hotspot specifically started by ClassMesh when the Host releases the Hub.
   */
  async stopAppHotspot(): Promise<void> {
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
