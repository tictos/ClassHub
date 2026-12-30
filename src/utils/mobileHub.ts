import { buildAndroidRelaySmartUrl } from './smartJoin.ts';

export type MobileHubNetworkMode = 'same_wifi' | 'ephemeral_wifi';

export interface MobileHubSessionState {
  hubName: string;
  mode: MobileHubNetworkMode;
  pin: string | null;
  ssid: string | null;
  password: string | null;
  wifiQrDataUrl: string | null;
}

export function normalizeMobileHubName(raw: string): string {
  const cleaned = (raw || '').replace(/[\r\n]+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 48) : 'Hub Mobile ClassMesh';
}

export function sanitizeMobileHubPin(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D+/g, '').slice(0, 6);
  return digits.length >= 4 ? digits : null;
}

export function generateMobileHubPin(): string {
  const array = new Uint32Array(1);
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(array);
    return String(100000 + (array[0] % 900000));
  }
  return String(100000 + Math.floor(Math.random() * 900000));
}

export function buildMobileHubJoinUrl(
  relayUrl: string | null | undefined,
  options?: {
    pin?: string | null;
    ssid?: string | null;
    password?: string | null;
  }
): string {
  const cleanUrl = (relayUrl || '').trim();
  if (!cleanUrl) return '';
  const baseWithWifi = buildAndroidRelaySmartUrl(cleanUrl, options?.ssid, options?.password);
  const cleanPin = sanitizeMobileHubPin(options?.pin);
  if (!cleanPin) return baseWithWifi;
  try {
    const parsed = new URL(baseWithWifi);
    parsed.searchParams.set('pin', cleanPin);
    return parsed.toString();
  } catch {
    const sep = baseWithWifi.includes('?') ? '&' : '?';
    return `${baseWithWifi}${sep}pin=${encodeURIComponent(cleanPin)}`;
  }
}

export function formatMobileHubAccessBadge(pin: string | null | undefined): string {
  const cleanPin = sanitizeMobileHubPin(pin);
  return cleanPin ? `PIN requis : ${cleanPin}` : 'Accès libre (sans PIN)';
}
