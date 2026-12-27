import { execFile, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import os from 'node:os';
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

const EPHEMERAL_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/**
 * Generates single-use, session-ephemeral Wi-Fi SSID & WPA2 passphrase (Xender-style).
 * Never reuses or exposes the user's personal Wi-Fi / Mobile Hotspot credentials.
 */
export function generateEphemeralHotspotCredentials(prefix = 'DIRECT-CM'): {
  ssid: string;
  password: string;
} {
  const randomChars = (length: number): string => {
    const bytes = crypto.randomBytes(length);
    let out = '';
    for (let i = 0; i < length; i++) {
      out += EPHEMERAL_ALPHABET[bytes[i] % EPHEMERAL_ALPHABET.length];
    }
    return out;
  };

  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9-]/g, '').slice(0, 20) || 'DIRECT-CM';
  return {
    ssid: `${cleanPrefix}-${randomChars(4)}`,
    password: randomChars(12),
  };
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
 * Detects whether macOS Internet Sharing (`bridge100`/`bridge101`, 192.168.2.x) is already active
 * (e.g. when sharing an active USB-tethered phone or Ethernet link to Wi-Fi).
 */
export function detectActiveMacHotspot(diagnostic: NetworkDiagnosticSummary): string | null {
  if (diagnostic.platform !== 'darwin') return null;
  const bridge = diagnostic.interfaces.find((iface) => {
    const lower = iface.name.toLowerCase();
    return (
      lower === 'bridge100' ||
      lower === 'bridge101' ||
      iface.address.startsWith('192.168.2.')
    );
  });
  return bridge ? bridge.address : null;
}

/**
 * Static, non-interpolated PowerShell script that creates a 100% OFFLINE, EPHEMERAL
 * single-use Wi-Fi Direct Legacy Access Point (Xender-style) on Windows 10/11 using
 * WinRT WiFiDirectAdvertisementPublisher.
 * - Generates a fresh cryptographic random SSID (DIRECT-CM-XXXX) & 12-char passphrase EVERY launch.
 * - NEVER reads or exposes the user's personal Windows Mobile Hotspot password.
 * - Permanently destroyed the instant stopAppHotspot() terminates the process (zero auto-reconnect later).
 */
const WINDOWS_WIFI_DIRECT_AP_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Windows.Devices.WiFiDirect.WiFiDirectAdvertisementPublisher,Windows.Devices.WiFiDirect,ContentType=WindowsRuntime] | Out-Null
[Windows.Security.Credentials.PasswordCredential,Windows.Security.Credentials,ContentType=WindowsRuntime] | Out-Null
$alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
function New-RandomToken([int]$len) {
  $bytes = New-Object byte[] $len
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $rng.GetBytes($bytes)
  $rng.Dispose()
  $sb = New-Object System.Text.StringBuilder
  foreach ($b in $bytes) { [void]$sb.Append($alphabet[$b % $alphabet.Length]) }
  return $sb.ToString()
}
$pub = New-Object Windows.Devices.WiFiDirect.WiFiDirectAdvertisementPublisher
$pub.Advertisement.IsAutonomousGroupOwnerEnabled = $true
$pub.Advertisement.ListenStateDiscoverability = [Windows.Devices.WiFiDirect.WiFiDirectAdvertisementListenStateDiscoverability]::Normal
$pub.Advertisement.LegacySettings.IsEnabled = $true
$ssidSuffix = New-RandomToken 4
$pass = New-RandomToken 12
$pub.Advertisement.LegacySettings.Ssid = "DIRECT-CM-$ssidSuffix"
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

function hasWindowsOrLinuxHotspotIp(): boolean {
  const ifaces = os.networkInterfaces();
  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries) continue;
    const lower = name.toLowerCase();
    for (const entry of entries) {
      if (entry.internal || (entry.family !== 'IPv4' && (entry.family as unknown) !== 4)) continue;
      if (
        entry.address.startsWith('192.168.137.') ||
        entry.address.startsWith('10.42.0.') ||
        lower.includes('local area connection*') ||
        lower.includes('connexion au réseau local*') ||
        lower.includes('connexion au reseau local*') ||
        lower.includes('wi-fi direct')
      ) {
        return true;
      }
    }
  }
  return false;
}

async function waitForHotspotAdapter(maxMs = 3500): Promise<void> {
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    if (hasWindowsOrLinuxHotspotIp()) return;
    await sleep(350);
  }
}

function getWindowsFirewallRuleName(port: number): string {
  const safePort = Number.isInteger(port) && port > 0 && port <= 65535 ? port : 3000;
  return `ClassMesh P2P Hub TCP ${safePort}`;
}

export interface HostFirewallInspection {
  ready: boolean;
  hasBlockRule: boolean;
  publicProfile: boolean;
  detail: string | null;
}

export async function inspectHostFirewall(port: number): Promise<HostFirewallInspection> {
  const safePort = Number.isInteger(port) && port > 0 && port <= 65535 ? port : 3000;

  if (process.platform === 'darwin') {
    try {
      const { stdout } = await execFileAsync(
        '/usr/libexec/ApplicationFirewall/socketfilterfw',
        ['--getglobalstate'],
        { timeout: 2500 }
      );
      if (/enabled/i.test(stdout) && !/disabled/i.test(stdout)) {
        return {
          ready: false,
          hasBlockRule: false,
          publicProfile: false,
          detail:
            'Le Coupe-feu macOS est activé et peut bloquer les connexions entrantes sur le port ' +
            safePort +
            '. Autorisez ClassMesh dans Réglages Système → Réseau → Coupe-feu (Options…) et activez Confidentialité et sécurité → Réseau local → ClassMesh P2P.',
        };
      }
    } catch {
      // Ignore if socketfilterfw unavailable
    }
    return { ready: true, hasBlockRule: false, publicProfile: false, detail: null };
  }

  if (process.platform !== 'win32') {
    return { ready: true, hasBlockRule: false, publicProfile: false, detail: null };
  }

  const ruleName = getWindowsFirewallRuleName(safePort);
  let hasPortRule = false;
  try {
    const { stdout } = await execFileAsync(
      'netsh',
      ['advfirewall', 'firewall', 'show', 'rule', `name=${ruleName}`],
      { timeout: 3000, windowsHide: true }
    );
    hasPortRule = stdout.includes(ruleName);
  } catch {
    hasPortRule = false;
  }

  let hasBlockRule = false;
  let publicProfile = false;
  try {
    const inspectPs = `
$ErrorActionPreference = 'SilentlyContinue'
$blk = @(Get-NetFirewallApplicationFilter | Where-Object { $_.Program -like '*ClassMesh P2P*' -or $_.Program -like '*electron.exe' } | Get-NetFirewallRule | Where-Object { $_.Enabled -eq 'True' -and $_.Direction -eq 'Inbound' -and $_.Action -eq 'Block' }).Count
$pub = @(Get-NetConnectionProfile | Where-Object { $_.NetworkCategory -eq 'Public' }).Count
Write-Output ("BLK=" + $blk + ";PUB=" + $pub)
`.trim();
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', inspectPs],
      { timeout: 3500, windowsHide: true }
    );
    const blkMatch = /BLK=(\d+)/.exec(stdout);
    const pubMatch = /PUB=(\d+)/.exec(stdout);
    hasBlockRule = Boolean(blkMatch && Number(blkMatch[1]) > 0);
    publicProfile = Boolean(pubMatch && Number(pubMatch[1]) > 0);
  } catch {
    // Fallback to netsh result only
  }

  if (hasBlockRule) {
    return {
      ready: false,
      hasBlockRule: true,
      publicProfile,
      detail: `Windows Defender contient une règle de BLOCAGE sur « ClassMesh P2P.exe » (souvent créée si seul "Réseaux privés" a été coché). Cliquez sur « Débloquer le Pare-feu Windows » pour supprimer le blocage et ouvrir le port ${safePort} sur tous les réseaux.`,
    };
  }

  if (!hasPortRule) {
    return {
      ready: false,
      hasBlockRule: false,
      publicProfile,
      detail: publicProfile
        ? `Votre réseau Wi-Fi actuel est classé « Public » par Windows : le port TCP ${safePort} est bloqué par défaut tant qu’il n’est pas autorisé.`
        : `Le port TCP ${safePort} n’est pas encore explicitement autorisé dans le Pare-feu Windows.`,
    };
  }

  return { ready: true, hasBlockRule: false, publicProfile, detail: null };
}

export async function checkWindowsFirewallRule(port: number): Promise<boolean> {
  const status = await inspectHostFirewall(port);
  return status.ready;
}

export async function configureWindowsFirewallRule(
  port: number,
  allowUacPrompt: boolean
): Promise<{ ok: boolean; message: string; inspection?: HostFirewallInspection }> {
  if (process.platform === 'darwin') {
    const macInspect = await inspectHostFirewall(port);
    if (!macInspect.ready) {
      return {
        ok: false,
        message:
          macInspect.detail ||
          `Coupe-feu macOS actif : autorisez l'application dans Réglages Système → Réseau → Coupe-feu.`,
        inspection: macInspect,
      };
    }
    return {
      ok: true,
      message: 'Coupe-feu macOS inactif ou autorisé.',
      inspection: macInspect,
    };
  }

  if (process.platform !== 'win32') {
    return { ok: true, message: 'Règle Pare-feu Windows non requise sur ce système.' };
  }

  const safePort = Number.isInteger(port) && port > 0 && port <= 65535 ? port : 3000;
  const ruleName = getWindowsFirewallRuleName(safePort);
  const appRuleName = 'ClassMesh P2P App';
  const exePath = process.execPath.replace(/'/g, "''");

  const initialInspect = await inspectHostFirewall(safePort);
  if (initialInspect.ready) {
    return {
      ok: true,
      message: `Pare-feu Windows déjà autorisé sur le port TCP ${safePort} (réseaux Privés et Publics).`,
      inspection: initialInspect,
    };
  }

  const buildPowerShellApplyScript = (): string => `
$ErrorActionPreference = 'SilentlyContinue'
Get-NetFirewallApplicationFilter | Where-Object { $_.Program -like '*ClassMesh P2P*' -or $_.Program -like '*electron.exe' } | Get-NetFirewallRule | Where-Object { $_.Direction -eq 'Inbound' -and $_.Action -eq 'Block' } | Remove-NetFirewallRule
netsh advfirewall firewall delete rule name="${ruleName}" | Out-Null
netsh advfirewall firewall delete rule name="${appRuleName}" | Out-Null
netsh advfirewall firewall add rule name="${ruleName}" dir=in action=allow protocol=TCP localport=${safePort} profile=any | Out-Null
netsh advfirewall firewall add rule name="${appRuleName}" dir=in action=allow program='${exePath}' enable=yes profile=any | Out-Null
`.trim();

  // First try silently (succeeds immediately if ClassMesh was started with admin rights)
  try {
    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', buildPowerShellApplyScript()],
      { timeout: 5000, windowsHide: true }
    );
    const afterSilent = await inspectHostFirewall(safePort);
    if (afterSilent.ready) {
      return {
        ok: true,
        message: `Port TCP ${safePort} et application ClassMesh P2P autorisés (réseaux Privés et Publics).`,
        inspection: afterSilent,
      };
    }
  } catch {
    // Non-admin process cannot modify firewall rules silently
  }

  if (!allowUacPrompt) {
    return {
      ok: false,
      message:
        initialInspect.detail ||
        `Le Pare-feu Windows peut bloquer l'accès HTTP sur ce réseau (profil Public). Cliquez sur « Débloquer le Pare-feu Windows » pour ouvrir le port TCP ${safePort}.`,
      inspection: initialInspect,
    };
  }

  // Interactive 1-click UAC elevation requested explicitly by the Host
  try {
    const encoded = Buffer.from(buildPowerShellApplyScript(), 'utf16le').toString('base64');
    const psCmd = `Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${encoded}'`;
    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psCmd],
      { timeout: 30000, windowsHide: true }
    );
    const afterUac = await inspectHostFirewall(safePort);
    if (afterUac.ready) {
      return {
        ok: true,
        message: `Pare-feu Windows débloqué : les blocages éventuels ont été supprimés et le port TCP ${safePort} est ouvert pour toute la classe !`,
        inspection: afterUac,
      };
    }
    return {
      ok: false,
      message:
        afterUac.detail ||
        `Autorisation annulée ou non appliquée. Relancez l'action et acceptez la fenêtre Windows pour ouvrir le port ${safePort}.`,
      inspection: afterUac,
    };
  } catch {
    return {
      ok: false,
      message: `Impossible d'ouvrir la demande Administrateur Windows. Lancez « Autoriser-Pare-Feu-ClassMesh.bat » en tant qu'administrateur dans le dossier de l'application.`,
      inspection: initialInspect,
    };
  }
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
      const firewallCheck = await configureWindowsFirewallRule(diagnostic.port, false);
      // Reuse existing active ephemeral Windows SoftAP if already running
      if (this.activeWinApProcess && !this.activeWinApProcess.killed && this.currentState?.status === 'hotspot_active') {
        this.currentState = {
          ...this.currentState,
          firewallReady: firewallCheck.ok,
          firewallIssueDetail: firewallCheck.inspection?.detail ?? null,
          publicProfileDetected: firewallCheck.inspection?.publicProfile ?? false,
        };
        return this.currentState;
      }

      // Strictly use ephemeral Wi-Fi Direct Legacy AP (Xender-style) — NEVER expose personal Mobile Hotspot password!
      const wifiDirectState = await this.tryStartWindowsWifiDirectAp(bandHint, now);
      if (wifiDirectState) {
        const enriched: HotspotShareState = {
          ...wifiDirectState,
          firewallReady: firewallCheck.ok,
          firewallIssueDetail: firewallCheck.inspection?.detail ?? null,
          publicProfileDetected: firewallCheck.inspection?.publicProfile ?? false,
        };
        this.currentState = enriched;
        await waitForHotspotAdapter(3500); // Wait up to 3.5s for Windows ICS/DHCP to expose 192.168.137.1
        return enriched;
      }
    } else if (platform === 'linux') {
      if (this.activeLinuxConName && this.currentState?.status === 'hotspot_active') {
        return this.currentState;
      }
      const linuxState = await this.tryStartLinuxNmcliHotspot(bandHint, now);
      if (linuxState) {
        this.currentState = linuxState;
        await waitForHotspotAdapter(2500); // Allow NetworkManager to assign 10.42.0.1
        return linuxState;
      }
    } else if (platform === 'darwin') {
      const macFirewall = await inspectHostFirewall(diagnostic.port);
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
          firewallReady: macFirewall.ready,
          firewallIssueDetail: macFirewall.detail,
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
        firewallReady: macFirewall.ready,
        firewallIssueDetail: macFirewall.detail,
        wifiQrDataUrl: null,
        platform,
        updatedAt: now,
      };
      this.currentState = macState;
      return macState;
    }

    const firewallInspection =
      platform === 'win32'
        ? await inspectHostFirewall(diagnostic.port)
        : { ready: true, hasBlockRule: false, publicProfile: false, detail: null };
    const lanReady: HotspotShareState = {
      status: diagnostic.hasReachableLan ? 'lan_ready' : 'manual_os_required',
      mode: diagnostic.hasReachableLan ? 'lan_existing' : 'manual_required',
      ssid: null,
      password: null,
      bandHint,
      message: diagnostic.hasReachableLan
        ? `Hub partagé automatiquement sur tout le réseau local (${diagnostic.hubUrl}). Tous les appareils connectés au même Wi-Fi ou routeur peuvent y accéder directement.`
        : `Serveur prêt sur localhost:${diagnostic.port}, mais aucune carte Wi-Fi autonome n’a pu être démarrée sur cette machine. Activez un point d’accès (PC ou smartphone hors-ligne) puis cliquez sur Actualiser l’IP.`,
      canAutoToggle: platform === 'win32' || platform === 'linux',
      canOpenOsSettings: platform === 'win32' || platform === 'linux',
      startedByApp: false,
      ephemeral: false,
      firewallReady: firewallInspection.ready,
      firewallIssueDetail: firewallInspection.detail,
      publicProfileDetected: firewallInspection.publicProfile,
      wifiQrDataUrl: null,
      platform,
      updatedAt: now,
    };
    this.currentState = lanReady;
    return lanReady;
  }

  async ensureWindowsFirewall(port: number): Promise<{ ok: boolean; message: string; hotspot: HotspotShareState | null }> {
    const result = await configureWindowsFirewallRule(port, true);
    if (this.currentState) {
      this.currentState = {
        ...this.currentState,
        firewallReady: result.ok,
        firewallIssueDetail: result.inspection?.detail ?? (result.ok ? null : result.message),
        publicProfileDetected: result.inspection?.publicProfile ?? this.currentState.publicProfileDetected,
        updatedAt: new Date().toISOString(),
      };
    }
    return { ...result, hotspot: this.currentState };
  }

  /**
   * Configures the Hub/Relay to share directly on the existing Wi-Fi / LAN without creating
   * a separate ephemeral hotspot, so classmates already on the network never need to switch Wi-Fi.
   */
  async useExistingLanForRelay(diagnostic: NetworkDiagnosticSummary): Promise<HotspotShareState> {
    await this.stopAppHotspot();
    const platform = process.platform;
    const now = new Date().toISOString();
    const bandHint = diagnostic.p2pReinforced
      ? 'Mode P2P renforcé (2,4 GHz / mixte)'
      : 'Bande rapide détectée (5 GHz / LAN)';

    const firewallInspection =
      platform === 'win32'
        ? await configureWindowsFirewallRule(diagnostic.port, false).then((r) => ({
            ready: r.ok,
            detail: r.inspection?.detail ?? null,
            publicProfile: r.inspection?.publicProfile ?? false,
          }))
        : platform === 'darwin'
          ? await inspectHostFirewall(diagnostic.port).then((r) => ({
              ready: r.ready,
              detail: r.detail,
              publicProfile: r.publicProfile,
            }))
          : { ready: true, detail: null, publicProfile: false };

    const state: HotspotShareState = {
      status: diagnostic.hasReachableLan ? 'lan_ready' : 'manual_os_required',
      mode: diagnostic.hasReachableLan ? 'lan_existing' : 'manual_required',
      ssid: null,
      password: null,
      bandHint,
      message: diagnostic.hasReachableLan
        ? `Relais actif directement sur le Wi-Fi actuel (${diagnostic.hubUrl}) : vos camarades déjà connectés n’ont pas à changer de réseau.`
        : `Serveur prêt sur localhost:${diagnostic.port}, mais aucune connexion Wi-Fi commune n’est détectée. Connectez-vous au Wi-Fi ou activez un hotspot.`,
      canAutoToggle: platform === 'win32' || platform === 'linux',
      canOpenOsSettings: platform === 'win32' || platform === 'linux' || platform === 'darwin',
      startedByApp: false,
      ephemeral: false,
      firewallReady: firewallInspection.ready,
      firewallIssueDetail: firewallInspection.detail,
      publicProfileDetected: firewallInspection.publicProfile,
      wifiQrDataUrl: null,
      platform,
      updatedAt: now,
    };
    this.currentState = state;
    return state;
  }

  /**
   * Tears down the current ephemeral hotspot and generates a brand-new random SSID & single-use password
   * so previously connected devices cannot reconnect automatically.
   */
  async rotateEphemeralHotspot(diagnostic: NetworkDiagnosticSummary): Promise<HotspotShareState> {
    await this.stopAppHotspot();
    await sleep(300);
    return this.autoShareOnHostStart(diagnostic);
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
                  message: `Réseau Wi-Fi éphémère à usage unique créé (« ${ssid} » · sans mot de passe personnel ni accès internet). Détruit automatiquement à la fermeture du Hub.`,
                  canAutoToggle: true,
                  canOpenOsSettings: true,
                  startedByApp: true,
                  ephemeral: true,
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

      const { ssid, password } = generateEphemeralHotspotCredentials('ClassMesh');
      const conName = `ClassMesh-Ephemeral-${crypto.randomBytes(3).toString('hex')}`;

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
        message: `Réseau Wi-Fi éphémère Linux créé (« ${ssid} » sur ${wifiIfname} · mot de passe jetable supprimé à la fermeture).`,
        canAutoToggle: true,
        canOpenOsSettings: true,
        startedByApp: true,
        ephemeral: true,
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
      mode: prev?.mode === 'wifi_direct_ap' ? 'wifi_direct_ap' : cleanSsid ? 'os_hotspot' : (prev?.mode ?? 'lan_existing'),
      ssid: cleanSsid || null,
      password: cleanPass || null,
      bandHint: prev?.bandHint ?? 'Réseau local',
      message: cleanSsid
        ? `QR Code Wi-Fi prêt pour « ${cleanSsid} ». Les étudiants peuvent scanner le Wi-Fi puis accéder au Hub sans saisir de mot de passe.`
        : (prev?.message ?? 'Hub partagé automatiquement sur le réseau local.'),
      canAutoToggle: prev?.canAutoToggle ?? false,
      canOpenOsSettings: prev?.canOpenOsSettings ?? (process.platform === 'darwin' || process.platform === 'win32'),
      startedByApp: prev?.startedByApp ?? false,
      firewallReady: prev?.firewallReady ?? true,
      firewallIssueDetail: prev?.firewallIssueDetail ?? null,
      publicProfileDetected: prev?.publicProfileDetected ?? false,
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
