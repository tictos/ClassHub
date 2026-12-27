import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import type {
  HotspotShareState,
  NetworkDiagnosticSummary,
  NetworkInterfaceDiagnostic,
  WifiBandType,
} from '../src/types/mesh.ts';

export interface RawInterfaceInput {
  name: string;
  address: string;
  mac: string;
  internal: boolean;
  family: string | number;
  linkSpeedMbps?: number | null;
  isWireless?: boolean;
}

export function isPrivateIPv4(ip: string): boolean {
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(ip)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip)) return true;
  const match172 = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(ip);
  if (match172) {
    const second = Number(match172[1]);
    return second >= 16 && second <= 31;
  }
  return false;
}

export function isLinkLocalIPv4(ip: string): boolean {
  return /^169\.254\.\d{1,3}\.\d{1,3}$/.test(ip);
}

/**
 * Filters out virtual/VPN/container interfaces (Docker, WSL, VMware, VirtualBox, macOS utun/awdl/llw)
 * that other phones and laptops in a classroom can never reach over Wi-Fi/LAN.
 */
export function isVirtualInterfaceName(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower === 'bridge100' || lower === 'bridge101') return false; // macOS Internet Sharing SoftAP
  return (
    lower.startsWith('docker') ||
    lower.startsWith('veth') ||
    lower.startsWith('br-') ||
    lower.startsWith('virbr') ||
    lower.startsWith('vmnet') ||
    lower.startsWith('vboxnet') ||
    lower.startsWith('utun') ||
    lower.startsWith('awdl') ||
    lower.startsWith('llw') ||
    lower.startsWith('anpi') ||
    lower.startsWith('tun') ||
    lower.startsWith('tap') ||
    lower.startsWith('wg') ||
    lower.startsWith('tailscale') ||
    lower.startsWith('zt') ||
    lower.startsWith('gif') ||
    lower.startsWith('stf') ||
    lower === 'bridge0' ||
    lower.includes('wsl') ||
    lower.includes('hyper-v') ||
    lower.includes('vethernet') ||
    lower.includes('virtualbox') ||
    lower.includes('vmware') ||
    lower.includes('virtual') ||
    lower.includes('loopback') ||
    lower.includes('bluetooth') ||
    lower.includes('npcap') ||
    lower.includes('warp') ||
    lower.includes('cloudflare') ||
    lower.includes('openvpn') ||
    lower.includes('wintun') ||
    lower.includes('wireguard') ||
    lower.includes('zerotier') ||
    lower.includes('proton') ||
    lower.includes('nordlynx') ||
    lower.includes('mullvad') ||
    lower.includes('anyconnect') ||
    lower.includes('fortinet') ||
    lower.includes('juniper') ||
    lower.includes('globalprotect') ||
    lower.includes('hamachi') ||
    lower.includes('radmin')
  );
}

export function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '::1' || lower === '0.0.0.0';
}

/**
 * Resolves the URL encoded in the Host QR Code & Join link.
 * Critical offline fix: when the Host opens the app on `http://localhost:3000`,
 * NEVER encode `localhost` in the QR Code (phones scanning `localhost` connect to themselves!).
 * Always use the detected LAN/Hotspot IPv4 (`http://192.168.x.x:3000`) instead, unless the app
 * is hosted on a real non-local domain (e.g. cloud preview) or a non-loopback LAN URL.
 */
export function resolveShareableBaseUrl(
  diag: NetworkDiagnosticSummary,
  originHint?: string,
  preferredIp?: string
): string {
  if (preferredIp && diag.interfaces.some((iface) => iface.address === preferredIp)) {
    return `http://${preferredIp}:${diag.port}`;
  }

  if (originHint) {
    try {
      const parsed = new URL(originHint);
      if (
        (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
        !isLoopbackHostname(parsed.hostname)
      ) {
        return parsed.origin;
      }
    } catch {
      // Ignore malformed origin hints
    }
  }

  return diag.hubUrl;
}

export function classifyInterface(
  raw: RawInterfaceInput,
  platform: string = process.platform
): NetworkInterfaceDiagnostic {
  const lower = raw.name.toLowerCase();
  const isHotspot =
    lower.includes('ap') ||
    lower.includes('hotspot') ||
    lower.includes('softap') ||
    lower.includes('swlan') ||
    lower.startsWith('p2p') ||
    lower === 'bridge100' ||
    lower === 'bridge101' ||
    lower.includes('bridge') ||
    lower.includes('local area connection*') ||
    lower.includes('connexion au réseau local*') ||
    lower.includes('connexion au reseau local*') ||
    lower.includes('wi-fi direct') ||
    lower.includes('wifi direct') ||
    raw.address.startsWith('192.168.137.') ||
    raw.address.startsWith('192.168.49.') ||
    raw.address.startsWith('192.168.43.') ||
    raw.address.startsWith('192.168.2.') ||
    raw.address.startsWith('10.42.0.') ||
    raw.address.startsWith('172.20.10.');

  const isMacPrimaryWifi = platform === 'darwin' && lower === 'en0';

  const isWifi =
    raw.isWireless === true ||
    isMacPrimaryWifi ||
    lower.startsWith('wl') ||
    lower.includes('wi-fi') ||
    lower.includes('wifi') ||
    lower.includes('wlan') ||
    lower.includes('airport');

  const isEthernet =
    !isWifi &&
    !isHotspot &&
    (lower.startsWith('eth') ||
      lower.startsWith('enp') ||
      lower.startsWith('eno') ||
      lower.startsWith('ens') ||
      lower.startsWith('en') ||
      lower.includes('ethernet'));

  const kind: NetworkInterfaceDiagnostic['kind'] = isHotspot
    ? 'hotspot'
    : isWifi
      ? 'wifi'
      : isEthernet
        ? 'ethernet'
        : 'other';

  const speed = raw.linkSpeedMbps ?? null;
  let band: WifiBandType = 'unknown';
  let estimatedMbps = 150;

  if (kind === 'ethernet') {
    band = 'ethernet';
    estimatedMbps = speed && speed > 0 ? speed : 1000;
  } else if (kind === 'wifi' || kind === 'hotspot') {
    if (speed !== null && speed > 0) {
      estimatedMbps = speed;
      band = speed >= 300 ? '5ghz' : '2.4ghz';
    } else if (
      lower.includes('5g') ||
      lower.includes('ax') ||
      lower.includes('ac') ||
      isHotspot ||
      isMacPrimaryWifi
    ) {
      band = '5ghz';
      estimatedMbps = 433;
    } else {
      band = '2.4ghz';
      estimatedMbps = 144;
    }
  } else if (speed !== null && speed > 0) {
    estimatedMbps = speed;
    band = speed >= 300 ? '5ghz' : '2.4ghz';
  }

  return {
    name: raw.name,
    address: raw.address,
    mac: raw.mac,
    kind,
    band,
    estimatedMbps,
    recommended: kind === 'hotspot' || kind === 'wifi' || kind === 'ethernet',
  };
}

export function buildNetworkDiagnosticSummary(
  rawInterfaces: RawInterfaceInput[],
  port: number,
  hostname: string,
  platform: string
): NetworkDiagnosticSummary {
  const externalIpv4 = rawInterfaces.filter(
    (iface) =>
      !iface.internal &&
      (iface.family === 'IPv4' || iface.family === 4) &&
      !isLoopbackHostname(iface.address)
  );

  const physicalCandidates = externalIpv4
    .filter((iface) => !isVirtualInterfaceName(iface.name))
    .map((iface) => classifyInterface(iface, platform));

  const privatePhysical = physicalCandidates.filter((c) => isPrivateIPv4(c.address));
  const nonApipaPhysical = physicalCandidates.filter((c) => !isLinkLocalIPv4(c.address));

  // Prefer real private LAN/Hotspot IPs first; fall back to non-APIPA physical, then any non-virtual IPv4
  const pool =
    privatePhysical.length > 0
      ? privatePhysical
      : nonApipaPhysical.length > 0
        ? nonApipaPhysical
        : physicalCandidates;

  // Prefer hotspot -> 5GHz Wi-Fi -> Wi-Fi -> Ethernet -> any
  const rank = (iface: NetworkInterfaceDiagnostic): number => {
    if (iface.kind === 'hotspot') return 5;
    if (iface.kind === 'wifi' && iface.band === '5ghz') return 4;
    if (iface.kind === 'wifi') return 3;
    if (iface.kind === 'ethernet') return 2;
    return 1;
  };

  const sorted = [...pool].sort((a, b) => rank(b) - rank(a));
  const primary = sorted[0];

  const primaryIp = primary?.address ?? '127.0.0.1';
  const hasReachableLan = Boolean(primary && !isLinkLocalIPv4(primary.address));
  const band: WifiBandType = primary?.band ?? 'unknown';
  const p2pReinforced = band === '2.4ghz' || band === 'unknown';
  const apIsolationRisk = Boolean(
    hasReachableLan &&
      primary?.kind !== 'hotspot' &&
      ((primaryIp.startsWith('10.') && !primaryIp.startsWith('10.42.0.')) ||
        (/^172\.(1[6-9]|2\d|3[0-1])\./.test(primaryIp) && !primaryIp.startsWith('172.20.10.')))
  );

  let headline = 'Bande 2,4 GHz détectée : Mode P2P renforcé activé';
  let recommendation =
    'Le Wi-Fi 2,4 GHz sature vite avec 20 à 30 élèves. Le découpage par chunks et le relais WebRTC entre élèves sont automatiquement priorisés pour soulager votre carte réseau.';

  if (!hasReachableLan) {
    headline = 'Aucun réseau Wi-Fi / LAN actif détecté (mode local uniquement)';
    recommendation =
      platform === 'darwin'
        ? 'Sur MacBook Pro (M1–M5), macOS ne crée pas de Wi-Fi autonome sans câble/partage USB. Connectez le Mac et la classe au point d’accès d’un téléphone (données mobiles coupées possible), à un routeur de poche, ou activez Partage Internet depuis Ethernet/USB, puis vérifiez Confidentialité et sécurité → Réseau local.'
        : 'Cet ordinateur n’a pas encore d’adresse réseau locale (192.168.x.x / 10.x.x.x). Activez un Point d’accès (sur ce PC ou sur un smartphone même sans données mobiles / sans internet) ou branchez un routeur de poche, puis actualisez le réseau.';
  } else if (apIsolationRisk) {
    headline = 'Réseau partagé d’établissement / routeur détecté (10.x / 172.x)';
    recommendation =
      'Les réseaux Wi-Fi d’école, d’entreprise ou publics bloquent souvent la communication directe entre appareils (Isolation client / AP Isolation), même avec internet. Si les téléphones n’ouvrent pas le lien, créez un Wi-Fi éphémère ou utilisez le partage d’un smartphone.';
  } else if (band === '5ghz') {
    headline = 'Bande 5 GHz détectée : Vitesse optimale';
    recommendation =
      'Votre interface supporte le haut débit local. Les premiers chunks sont servis rapidement puis amplifiés par l’essaim P2P WebRTC entre les postes élèves.';
  } else if (band === 'ethernet') {
    headline = 'Interface Ethernet détectée : Capacité maximale';
    recommendation =
      'Reliez ce PC à un point d’accès ou routeur de poche sans internet pour obtenir la meilleure stabilité avec plus de 30 appareils simultanés.';
  }

  return {
    primaryIp,
    port,
    hubUrl: `http://${primaryIp}:${port}`,
    hasReachableLan,
    apIsolationRisk,
    band,
    headline,
    recommendation,
    p2pReinforced,
    interfaces: sorted,
    hostname,
    platform,
  };
}

/**
 * Ensures that when ClassMesh's ephemeral Windows Wi-Fi Direct SoftAP is active,
 * the generated Hub URL & QR Code ALWAYS point to the Hotspot gateway subnet
 * (192.168.137.1) instead of an unreachable home/office Wi-Fi IP or 127.0.0.1.
 * On Windows 10/11, the virtual adapter (`Local Area Connection*` / `Connexion au réseau local*`)
 * often stays without an IPv4 until the very first student device connects — this helper
 * advertises 192.168.137.1 immediately while flagging `hotspotIpPending: true` so the Host
 * keeps polling and adopts the exact OS-assigned IP the instant it appears.
 */
export function applyActiveHotspotDiagnostic(
  diag: NetworkDiagnosticSummary,
  hotspot: HotspotShareState | null
): NetworkDiagnosticSummary {
  if (!hotspot || hotspot.status !== 'hotspot_active') {
    return diag;
  }

  const realHotspotIface = diag.interfaces.find(
    (iface) =>
      iface.kind === 'hotspot' ||
      iface.address.startsWith('192.168.137.') ||
      iface.address.startsWith('10.42.0.')
  );

  if (realHotspotIface) {
    const others = diag.interfaces.filter((iface) => iface.address !== realHotspotIface.address);
    return {
      ...diag,
      primaryIp: realHotspotIface.address,
      hubUrl: `http://${realHotspotIface.address}:${diag.port}`,
      hasReachableLan: true,
      hotspotIpPending: false,
      apIsolationRisk: false,
      interfaces: [realHotspotIface, ...others],
    };
  }

  if (hotspot.mode === 'wifi_direct_ap' && hotspot.platform === 'win32') {
    const gatewayIp = '192.168.137.1';
    const syntheticHotspot: NetworkInterfaceDiagnostic = {
      name: `Wi-Fi Éphémère (${hotspot.ssid || 'DIRECT-CM'})`,
      address: gatewayIp,
      mac: '00:00:00:00:00:00',
      kind: 'hotspot',
      band: '5ghz',
      estimatedMbps: 433,
      recommended: true,
    };
    return {
      ...diag,
      primaryIp: gatewayIp,
      hubUrl: `http://${gatewayIp}:${diag.port}`,
      hasReachableLan: true,
      hotspotIpPending: true,
      apIsolationRisk: false,
      interfaces: [
        syntheticHotspot,
        ...diag.interfaces.filter((iface) => iface.address !== gatewayIp),
      ],
    };
  }

  return diag;
}

export async function probeLocalHostReachability(
  port: number,
  ips: string[]
): Promise<Array<{ ip: string; url: string; reachable: boolean }>> {
  const uniqueIps = Array.from(new Set(ips.filter((ip) => Boolean(ip && ip !== '0.0.0.0'))));
  return Promise.all(
    uniqueIps.map(
      (ip) =>
        new Promise<{ ip: string; url: string; reachable: boolean }>((resolve) => {
          const url = `http://${ip}:${port}`;
          const req = http.get(
            {
              host: ip,
              port,
              path: '/api/hub/status',
              timeout: 900,
            },
            (res) => {
              res.resume();
              resolve({
                ip,
                url,
                reachable: Boolean(res.statusCode && res.statusCode >= 200 && res.statusCode < 500),
              });
            }
          );
          req.on('timeout', () => {
            req.destroy();
            resolve({ ip, url, reachable: false });
          });
          req.on('error', () => {
            resolve({ ip, url, reachable: false });
          });
        })
    )
  );
}

function readLinuxInterfaceHints(name: string): { linkSpeedMbps: number | null; isWireless: boolean } {
  if (process.platform !== 'linux') {
    return { linkSpeedMbps: null, isWireless: false };
  }
  // Safe basename check to prevent path traversal on interface names
  if (!/^[a-zA-Z0-9._:-]+$/.test(name)) {
    return { linkSpeedMbps: null, isWireless: false };
  }
  let linkSpeedMbps: number | null = null;
  let isWireless = false;
  try {
    isWireless = fs.existsSync(`/sys/class/net/${name}/wireless`);
  } catch {
    isWireless = false;
  }
  try {
    const rawSpeed = fs.readFileSync(`/sys/class/net/${name}/speed`, 'utf8').trim();
    const parsed = Number.parseInt(rawSpeed, 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      linkSpeedMbps = parsed;
    }
  } catch {
    linkSpeedMbps = null;
  }
  return { linkSpeedMbps, isWireless };
}

export function inspectHostNetwork(port: number): NetworkDiagnosticSummary {
  const ifaces = os.networkInterfaces();
  const rawList: RawInterfaceInput[] = [];

  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries) continue;
    const hints = readLinuxInterfaceHints(name);
    for (const entry of entries) {
      rawList.push({
        name,
        address: entry.address,
        mac: entry.mac,
        internal: entry.internal,
        family: entry.family,
        linkSpeedMbps: hints.linkSpeedMbps,
        isWireless: hints.isWireless,
      });
    }
  }

  return buildNetworkDiagnosticSummary(rawList, port, os.hostname(), process.platform);
}
