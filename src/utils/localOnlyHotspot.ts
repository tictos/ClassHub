import { registerPlugin } from '@capacitor/core';
import QRCode from 'qrcode';
import { buildAndroidRelaySmartUrl } from './smartJoin.ts';

export interface LocalOnlyHotspotStatus {
  active: boolean;
  ssid?: string | null;
  password?: string | null;
  ephemeral?: boolean;
  message?: string;
}

interface LocalOnlyHotspotNativePlugin {
  start(): Promise<LocalOnlyHotspotStatus>;
  stop(): Promise<LocalOnlyHotspotStatus>;
  getStatus(): Promise<LocalOnlyHotspotStatus>;
  connectToWifi(opts: { ssid: string; password?: string }): Promise<{ connected: boolean; ssid: string }>;
  disconnectWifi(): Promise<{ disconnected: boolean }>;
}

const LocalOnlyHotspotNative = registerPlugin<LocalOnlyHotspotNativePlugin>('LocalOnlyHotspot');

function escapeWifiField(value: string): string {
  return value.replace(/([\\;,:"])/g, '\\$1');
}

export async function buildClientWifiQr(ssid: string, password: string): Promise<string | null> {
  const cleanSsid = ssid.trim().slice(0, 32);
  const cleanPass = password.trim().slice(0, 63);
  if (!cleanSsid) return null;
  const payload =
    cleanPass.length > 0
      ? `WIFI:T:WPA;S:${escapeWifiField(cleanSsid)};P:${escapeWifiField(cleanPass)};;`
      : `WIFI:T:nopass;S:${escapeWifiField(cleanSsid)};;`;
  return QRCode.toDataURL(payload, {
    width: 220,
    margin: 2,
    color: {
      dark: '#0F172A',
      light: '#FFFFFF',
    },
  });
}

export async function startAndroidLocalHotspot(): Promise<
  LocalOnlyHotspotStatus & { wifiQrDataUrl: string | null }
> {
  const res = await LocalOnlyHotspotNative.start();
  const wifiQrDataUrl = res.ssid ? await buildClientWifiQr(res.ssid, res.password || '') : null;
  return { ...res, wifiQrDataUrl };
}

export async function stopAndroidLocalHotspot(): Promise<LocalOnlyHotspotStatus> {
  return LocalOnlyHotspotNative.stop();
}

export async function getAndroidLocalHotspotStatus(): Promise<
  LocalOnlyHotspotStatus & { wifiQrDataUrl: string | null }
> {
  const res = await LocalOnlyHotspotNative.getStatus();
  const wifiQrDataUrl =
    res.active && res.ssid ? await buildClientWifiQr(res.ssid, res.password || '') : null;
  return { ...res, wifiQrDataUrl };
}

export async function connectAndroidWifi(
  ssid: string,
  password?: string | null
): Promise<{ connected: boolean; ssid: string }> {
  return LocalOnlyHotspotNative.connectToWifi({
    ssid: ssid.trim(),
    password: password?.trim() || '',
  });
}

export async function disconnectAndroidWifi(): Promise<{ disconnected: boolean }> {
  return LocalOnlyHotspotNative.disconnectWifi();
}

export interface AndroidRelayFileEntry {
  id: string;
  name: string;
  size: number;
  sha256: string;
}

export interface AndroidRelayServerStatus {
  running: boolean;
  ip: string;
  port: number;
  url: string;
  candidateUrls?: string[];
  filesCount: number;
  files: AndroidRelayFileEntry[];
}

interface LocalRelayServerNativePlugin {
  stageFromUrl(opts: {
    url: string;
    token?: string;
    name: string;
    mimeType?: string;
    sha256?: string;
  }): Promise<{ id: string; name: string; size: number; sha256: string; stagedCount: number }>;
  pickAndStageFiles(): Promise<AndroidRelayServerStatus>;
  removeFile(opts: { id: string }): Promise<AndroidRelayServerStatus>;
  startServer(opts?: { port?: number }): Promise<AndroidRelayServerStatus>;
  stopServer(): Promise<AndroidRelayServerStatus>;
  getStatus(): Promise<AndroidRelayServerStatus>;
}

const LocalRelayServerNative = registerPlugin<LocalRelayServerNativePlugin>('LocalRelayServer');

export async function buildUrlQr(url: string): Promise<string | null> {
  const clean = url.trim();
  if (!clean) return null;
  return QRCode.toDataURL(clean, {
    width: 220,
    margin: 2,
    color: {
      dark: '#0F172A',
      light: '#FFFFFF',
    },
  });
}

export async function stageAndroidRelayFile(opts: {
  url: string;
  token?: string;
  name: string;
  mimeType?: string;
  sha256?: string;
}): Promise<{ id: string; name: string; size: number; sha256: string; stagedCount: number }> {
  return LocalRelayServerNative.stageFromUrl(opts);
}

export async function startAndroidRelayServer(
  port = 8088,
  wifi?: { ssid?: string | null; password?: string | null }
): Promise<AndroidRelayServerStatus & { urlQrDataUrl: string | null }> {
  const res = await LocalRelayServerNative.startServer({ port });
  const qrPayload = res.url
    ? buildAndroidRelaySmartUrl(res.url, wifi?.ssid, wifi?.password)
    : '';
  const urlQrDataUrl = qrPayload ? await buildUrlQr(qrPayload) : null;
  return { ...res, urlQrDataUrl };
}

export async function getAndroidRelayServerStatus(
  wifi?: { ssid?: string | null; password?: string | null }
): Promise<AndroidRelayServerStatus & { urlQrDataUrl: string | null }> {
  const res = await LocalRelayServerNative.getStatus();
  const qrPayload = res.url
    ? buildAndroidRelaySmartUrl(res.url, wifi?.ssid, wifi?.password)
    : '';
  const urlQrDataUrl = qrPayload ? await buildUrlQr(qrPayload) : null;
  return { ...res, urlQrDataUrl };
}

export function collectSecondaryRelayUrls(
  primaryUrl: string | null | undefined,
  candidateUrls?: string[]
): string[] {
  if (!Array.isArray(candidateUrls) || candidateUrls.length === 0) return [];
  const normPrimary = (primaryUrl || '').trim().replace(/\/+$/, '');
  const seen = new Set<string>(normPrimary ? [normPrimary] : []);
  const extras: string[] = [];
  for (const raw of candidateUrls) {
    const clean = typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : '';
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    extras.push(clean);
  }
  return extras;
}

export async function pickAndStageAndroidRelayFiles(
  wifi?: { ssid?: string | null; password?: string | null }
): Promise<AndroidRelayServerStatus & { urlQrDataUrl: string | null }> {
  const res = await LocalRelayServerNative.pickAndStageFiles();
  const qrPayload = res.url
    ? buildAndroidRelaySmartUrl(res.url, wifi?.ssid, wifi?.password)
    : '';
  const urlQrDataUrl = qrPayload ? await buildUrlQr(qrPayload) : null;
  return { ...res, urlQrDataUrl };
}

export async function removeAndroidRelayFile(
  id: string,
  wifi?: { ssid?: string | null; password?: string | null }
): Promise<AndroidRelayServerStatus & { urlQrDataUrl: string | null }> {
  const res = await LocalRelayServerNative.removeFile({ id });
  const qrPayload = res.url
    ? buildAndroidRelaySmartUrl(res.url, wifi?.ssid, wifi?.password)
    : '';
  const urlQrDataUrl = qrPayload ? await buildUrlQr(qrPayload) : null;
  return { ...res, urlQrDataUrl };
}

export async function stopAndroidRelayServer(): Promise<AndroidRelayServerStatus> {
  return LocalRelayServerNative.stopServer();
}
