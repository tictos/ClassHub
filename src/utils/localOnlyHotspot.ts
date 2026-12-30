import { registerPlugin } from '@capacitor/core';
import QRCode from 'qrcode';
import { buildMobileHubJoinUrl } from './mobileHub.ts';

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

export const DEFAULT_ANDROID_RELAY_PORT = 33455;

export interface AndroidRelayFileEntry {
  id: string;
  name: string;
  size: number;
  sha256: string;
  downloadsCount?: number;
}

export interface AndroidRelayServerStatus {
  running: boolean;
  hubName?: string;
  pinRequired?: boolean;
  ip: string;
  ipPending?: boolean;
  port: number;
  url: string;
  candidateUrls?: string[];
  filesCount: number;
  connectedClientsCount?: number;
  totalDownloads?: number;
  totalBytesServed?: number;
  files: AndroidRelayFileEntry[];
}

export interface AndroidHubOptions {
  hubName?: string;
  pin?: string | null;
  ssid?: string | null;
  password?: string | null;
}

interface LocalRelayServerNativePlugin {
  stageFromUrl(opts: {
    url: string;
    token?: string;
    name: string;
    mimeType?: string;
    sha256?: string;
  }): Promise<{ id: string; name: string; size: number; sha256: string; stagedCount: number }>;
  stageFromUri(opts: {
    uri: string;
    name?: string;
    mimeType?: string;
    sha256?: string;
  }): Promise<{ id: string; name: string; size: number; sha256: string; stagedCount: number }>;
  pickAndStageFiles(): Promise<AndroidRelayServerStatus>;
  removeFile(opts: { id: string }): Promise<AndroidRelayServerStatus>;
  clearFiles(): Promise<AndroidRelayServerStatus>;
  configureHub(opts: { hubName?: string; pin?: string | null }): Promise<AndroidRelayServerStatus>;
  startServer(opts?: { port?: number; hubName?: string; pin?: string | null }): Promise<AndroidRelayServerStatus>;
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

export async function stageAndroidRelayUri(opts: {
  uri: string;
  name?: string;
  mimeType?: string;
  sha256?: string;
}): Promise<{ id: string; name: string; size: number; sha256: string; stagedCount: number }> {
  return LocalRelayServerNative.stageFromUri(opts);
}

function buildQrPayload(
  url: string,
  wifi?: { ssid?: string | null; password?: string | null; pin?: string | null }
): string {
  return buildMobileHubJoinUrl(url, wifi);
}

export async function startAndroidRelayServer(
  port = DEFAULT_ANDROID_RELAY_PORT,
  wifi?: { ssid?: string | null; password?: string | null; pin?: string | null },
  hubMeta?: { hubName?: string; pin?: string | null }
): Promise<AndroidRelayServerStatus & { urlQrDataUrl: string | null }> {
  const res = await LocalRelayServerNative.startServer({
    port,
    ...(hubMeta?.hubName ? { hubName: hubMeta.hubName } : {}),
    ...(hubMeta && 'pin' in hubMeta ? { pin: hubMeta.pin ?? '' } : {}),
  });
  const qrPayload = buildQrPayload(res.url, {
    ssid: wifi?.ssid,
    password: wifi?.password,
    pin: hubMeta?.pin ?? wifi?.pin,
  });
  const urlQrDataUrl = qrPayload ? await buildUrlQr(qrPayload) : null;
  return { ...res, urlQrDataUrl };
}

export async function getAndroidRelayServerStatus(
  wifi?: { ssid?: string | null; password?: string | null; pin?: string | null }
): Promise<AndroidRelayServerStatus & { urlQrDataUrl: string | null }> {
  const res = await LocalRelayServerNative.getStatus();
  const qrPayload = buildQrPayload(res.url, wifi);
  const urlQrDataUrl = qrPayload ? await buildUrlQr(qrPayload) : null;
  return { ...res, urlQrDataUrl };
}

export async function configureAndroidMobileHub(
  opts: AndroidHubOptions
): Promise<AndroidRelayServerStatus & { urlQrDataUrl: string | null }> {
  const res = await LocalRelayServerNative.configureHub({
    ...(opts.hubName !== undefined ? { hubName: opts.hubName } : {}),
    ...('pin' in opts ? { pin: opts.pin ?? '' } : {}),
  });
  const qrPayload = buildQrPayload(res.url, {
    ssid: opts.ssid,
    password: opts.password,
    pin: opts.pin,
  });
  const urlQrDataUrl = qrPayload ? await buildUrlQr(qrPayload) : null;
  return { ...res, urlQrDataUrl };
}

export async function clearAndroidRelayFiles(
  wifi?: { ssid?: string | null; password?: string | null; pin?: string | null }
): Promise<AndroidRelayServerStatus & { urlQrDataUrl: string | null }> {
  const res = await LocalRelayServerNative.clearFiles();
  const qrPayload = buildQrPayload(res.url, wifi);
  const urlQrDataUrl = qrPayload ? await buildUrlQr(qrPayload) : null;
  return { ...res, urlQrDataUrl };
}

export function shouldPollAndroidRelayIp(
  status: Pick<AndroidRelayServerStatus, 'running' | 'ip' | 'url' | 'ipPending'> | null | undefined
): boolean {
  if (!status?.running) return false;
  return Boolean(status.ipPending) || !status.ip?.trim() || !status.url?.trim();
}

export function hasAndroidRelayStatusChanged(
  prev: (AndroidRelayServerStatus & { urlQrDataUrl?: string | null }) | null | undefined,
  next: (AndroidRelayServerStatus & { urlQrDataUrl?: string | null }) | null | undefined
): boolean {
  if (!prev && !next) return false;
  if (!prev || !next) return true;
  if (
    prev.running !== next.running ||
    (prev.hubName ?? '') !== (next.hubName ?? '') ||
    Boolean(prev.pinRequired) !== Boolean(next.pinRequired) ||
    prev.ip !== next.ip ||
    Boolean(prev.ipPending) !== Boolean(next.ipPending) ||
    prev.port !== next.port ||
    prev.url !== next.url ||
    prev.filesCount !== next.filesCount ||
    (prev.connectedClientsCount ?? 0) !== (next.connectedClientsCount ?? 0) ||
    (prev.totalDownloads ?? 0) !== (next.totalDownloads ?? 0) ||
    (prev.totalBytesServed ?? 0) !== (next.totalBytesServed ?? 0) ||
    (prev.urlQrDataUrl ?? null) !== (next.urlQrDataUrl ?? null)
  ) {
    return true;
  }
  const prevCandidates = Array.isArray(prev.candidateUrls) ? prev.candidateUrls.join('|') : '';
  const nextCandidates = Array.isArray(next.candidateUrls) ? next.candidateUrls.join('|') : '';
  if (prevCandidates !== nextCandidates) return true;

  const prevFiles = Array.isArray(prev.files) ? prev.files : [];
  const nextFiles = Array.isArray(next.files) ? next.files : [];
  if (prevFiles.length !== nextFiles.length) return true;
  for (let i = 0; i < prevFiles.length; i += 1) {
    if (
      prevFiles[i].id !== nextFiles[i].id ||
      prevFiles[i].size !== nextFiles[i].size ||
      prevFiles[i].sha256 !== nextFiles[i].sha256 ||
      (prevFiles[i].downloadsCount ?? 0) !== (nextFiles[i].downloadsCount ?? 0)
    ) {
      return true;
    }
  }
  return false;
}

export function formatAndroidRelayUrlOrPending(
  status: Pick<AndroidRelayServerStatus, 'url' | 'port'> | null | undefined
): string {
  const cleanUrl = status?.url?.trim();
  if (cleanUrl) return cleanUrl;
  const activePort = status?.port && status.port > 0 ? status.port : DEFAULT_ANDROID_RELAY_PORT;
  return `Détection de l’adresse locale… (port ${activePort})`;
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
  wifi?: { ssid?: string | null; password?: string | null; pin?: string | null }
): Promise<AndroidRelayServerStatus & { urlQrDataUrl: string | null }> {
  const res = await LocalRelayServerNative.pickAndStageFiles();
  const qrPayload = buildQrPayload(res.url, wifi);
  const urlQrDataUrl = qrPayload ? await buildUrlQr(qrPayload) : null;
  return { ...res, urlQrDataUrl };
}

export async function removeAndroidRelayFile(
  id: string,
  wifi?: { ssid?: string | null; password?: string | null; pin?: string | null }
): Promise<AndroidRelayServerStatus & { urlQrDataUrl: string | null }> {
  const res = await LocalRelayServerNative.removeFile({ id });
  const qrPayload = buildQrPayload(res.url, wifi);
  const urlQrDataUrl = qrPayload ? await buildUrlQr(qrPayload) : null;
  return { ...res, urlQrDataUrl };
}

export async function stopAndroidRelayServer(): Promise<AndroidRelayServerStatus> {
  return LocalRelayServerNative.stopServer();
}
