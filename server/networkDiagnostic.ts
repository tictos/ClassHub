import fs from 'node:fs';
import os from 'node:os';
import type {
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

export function classifyInterface(raw: RawInterfaceInput): NetworkInterfaceDiagnostic {
  const lower = raw.name.toLowerCase();
  const isHotspot =
    lower.includes('ap') ||
    lower.includes('hotspot') ||
    lower.includes('bridge') ||
    lower.includes('local area connection*') ||
    lower.includes('wi-fi direct') ||
    raw.address.startsWith('192.168.137.') ||
    raw.address.startsWith('10.42.0.');

  const isWifi =
    raw.isWireless === true ||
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
      lower === 'en0' ||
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
    } else if (lower.includes('5g') || lower.includes('ax') || lower.includes('ac') || isHotspot) {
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
  const candidates = rawInterfaces
    .filter((iface) => !iface.internal && (iface.family === 'IPv4' || iface.family === 4))
    .map(classifyInterface);

  const privateCandidates = candidates.filter((c) => isPrivateIPv4(c.address));
  const pool = privateCandidates.length > 0 ? privateCandidates : candidates;

  // Prefer hotspot -> 5GHz Wi-Fi -> Ethernet -> 2.4GHz Wi-Fi -> any
  const rank = (iface: NetworkInterfaceDiagnostic): number => {
    if (iface.kind === 'hotspot') return 5;
    if (iface.kind === 'wifi' && iface.band === '5ghz') return 4;
    if (iface.kind === 'ethernet') return 3;
    if (iface.kind === 'wifi' && iface.band === '2.4ghz') return 2;
    return 1;
  };

  const sorted = [...pool].sort((a, b) => rank(b) - rank(a));
  const primary = sorted[0];

  const primaryIp = primary?.address ?? '127.0.0.1';
  const band: WifiBandType = primary?.band ?? '2.4ghz';
  const p2pReinforced = band === '2.4ghz' || band === 'unknown';

  let headline = 'Bande 2,4 GHz détectée : Mode P2P renforcé activé';
  let recommendation =
    'Le Wi-Fi 2,4 GHz sature vite avec 20 à 30 élèves. Le découpage par chunks et le relais WebRTC entre élèves sont automatiquement priorisés pour soulager votre carte réseau.';

  if (band === '5ghz') {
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
    band,
    headline,
    recommendation,
    p2pReinforced,
    interfaces: sorted,
    hostname,
    platform,
  };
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
