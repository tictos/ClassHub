export interface SmartJoinUrlOptions {
  baseUrl: string;
  openAccess: boolean;
  classPin?: string;
  ssid?: string | null;
  password?: string | null;
}

export interface SmartJoinUrlResult {
  /** Full hybrid URL encoded into the Smart QR Code (includes optional Wi-Fi ssid/pass for 1-scan auto-join). */
  smartUrl: string;
  /** Clean display URL without Wi-Fi password query parameters for showing on screen / typing manually. */
  displayUrl: string;
}

export type SmartJoinPayload =
  | {
      kind: 'hub_url';
      hubOrigin: string;
      joinUrl: string;
      cleanUrl: string;
      joinMode: 'auto' | 'pin' | 'direct';
      pin: string | null;
      ssid: string | null;
      password: string | null;
    }
  | {
      kind: 'wifi_only';
      ssid: string;
      password: string;
    };

export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.origin;
  } catch {
    return '';
  }
}

export function buildSmartJoinUrl(options: SmartJoinUrlOptions): SmartJoinUrlResult {
  const cleanBase = normalizeBaseUrl(options.baseUrl) || options.baseUrl.replace(/\/+$/, '');
  const displayParams = new URLSearchParams();

  if (options.openAccess) {
    displayParams.set('join', 'auto');
  } else if (options.classPin && options.classPin.trim()) {
    displayParams.set('join', '1');
    displayParams.set('pin', options.classPin.trim());
  }

  const displayQuery = displayParams.toString();
  const displayUrl = displayQuery ? `${cleanBase}/?${displayQuery}` : cleanBase;

  const smartParams = new URLSearchParams(displayParams);
  const cleanSsid = options.ssid?.trim() || '';
  const cleanPass = options.password?.trim() || '';

  if (cleanSsid) {
    smartParams.set('ssid', cleanSsid);
    if (cleanPass) {
      smartParams.set('pass', cleanPass);
    }
  }

  const smartQuery = smartParams.toString();
  const smartUrl = smartQuery ? `${cleanBase}/?${smartQuery}` : cleanBase;

  return { smartUrl, displayUrl };
}

export function buildAndroidRelaySmartUrl(
  relayBaseUrl: string,
  ssid?: string | null,
  password?: string | null
): string {
  const cleanBase = relayBaseUrl.trim().replace(/\/+$/, '');
  if (!cleanBase) return '';
  const cleanSsid = ssid?.trim() || '';
  if (!cleanSsid) return cleanBase;
  const params = new URLSearchParams();
  params.set('ssid', cleanSsid);
  if (password && password.trim()) {
    params.set('pass', password.trim());
  }
  return `${cleanBase}/?${params.toString()}`;
}

function unescapeWifiField(value: string): string {
  return value.replace(/\\([\\;,:"])/g, '$1');
}

function parseWifiQrString(raw: string): { ssid: string; password: string } | null {
  if (!/^WIFI:/i.test(raw)) return null;
  const body = raw.slice(5);
  let ssid = '';
  let password = '';

  let idx = 0;
  while (idx < body.length) {
    const colon = body.indexOf(':', idx);
    if (colon === -1) break;
    const key = body.slice(idx, colon).toUpperCase();
    let val = '';
    let pos = colon + 1;
    while (pos < body.length) {
      const ch = body[pos];
      if (ch === '\\' && pos + 1 < body.length) {
        val += ch + body[pos + 1];
        pos += 2;
        continue;
      }
      if (ch === ';') {
        pos += 1;
        break;
      }
      val += ch;
      pos += 1;
    }
    if (key === 'S') ssid = unescapeWifiField(val);
    if (key === 'P') password = unescapeWifiField(val);
    idx = pos;
  }

  if (!ssid.trim()) return null;
  return { ssid: ssid.trim(), password };
}

export function parseSmartJoinPayload(rawInput: string): SmartJoinPayload | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  if (/^WIFI:/i.test(trimmed)) {
    const wifi = parseWifiQrString(trimmed);
    if (!wifi) return null;
    return {
      kind: 'wifi_only',
      ssid: wifi.ssid,
      password: wifi.password,
    };
  }

  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  // Must look like a strict 4-octet IPv4 address, localhost, or a valid hostname with a dot
  const host = parsed.hostname;
  if (!host || (host !== 'localhost' && !host.includes('.'))) {
    return null;
  }

  // Reject partial numeric IPv4s typed before URL coercion (e.g. "10.20.191:3000" -> WHATWG coerces to 10.20.0.191)
  const rawHostToken = withScheme
    .replace(/^https?:\/\//i, '')
    .split('/')[0]
    ?.split(':')[0] || '';
  if (/^[\d.]+$/.test(rawHostToken)) {
    const octets = rawHostToken.split('.');
    const validIpv4 =
      octets.length === 4 &&
      octets.every((part) => /^\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255);
    if (!validIpv4) {
      return null;
    }
  }

  const joinParam = parsed.searchParams.get('join');
  const pinParam = parsed.searchParams.get('pin')?.trim() || null;
  const ssidParam = parsed.searchParams.get('ssid')?.trim() || null;
  const passParam = parsed.searchParams.get('pass')?.trim() || null;

  let joinMode: 'auto' | 'pin' | 'direct' = 'direct';
  if (joinParam === 'auto') {
    joinMode = 'auto';
  } else if (pinParam) {
    joinMode = 'pin';
  }

  const cleanParams = new URLSearchParams();
  if (joinMode === 'auto') {
    cleanParams.set('join', 'auto');
  } else if (joinMode === 'pin' && pinParam) {
    cleanParams.set('join', '1');
    cleanParams.set('pin', pinParam);
  }

  const cleanQuery = cleanParams.toString();
  const basePath = parsed.pathname === '/' ? '' : parsed.pathname;
  const cleanUrl = cleanQuery
    ? `${parsed.origin}${basePath}/?${cleanQuery}`
    : `${parsed.origin}${basePath}`;

  return {
    kind: 'hub_url',
    hubOrigin: parsed.origin,
    joinUrl: parsed.toString(),
    cleanUrl,
    joinMode,
    pin: pinParam,
    ssid: ssidParam,
    password: passParam,
  };
}

export type HubProbeResult = 'classmesh_hub' | 'http_relay' | 'unreachable';

export async function probeHubReachability(
  hubOrigin: string,
  timeoutMs = 2200
): Promise<HubProbeResult> {
  const cleanOrigin = normalizeBaseUrl(hubOrigin);
  if (!cleanOrigin) return 'unreachable';

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${cleanOrigin}/api/hub/status`, {
        method: 'GET',
        cache: 'no-store',
        signal: controller.signal,
      });
      if (res.ok) {
        try {
          const data = await res.json();
          if (data && (data.hubLock || data.diagnostic)) {
            return 'classmesh_hub';
          }
        } catch {
          // Non-JSON response on /api/hub/status — still reachable HTTP server
        }
        return 'http_relay';
      }
      if (res.status === 404) {
        // Likely an Android LocalRelayServer (port 33455) that serves `/` HTML instead of `/api/hub/status`
        return 'http_relay';
      }
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // Try direct root probe (no-cors fallback handles Android Relay HTTP server on port 33455)
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      await fetch(`${cleanOrigin}/`, {
        method: 'GET',
        mode: 'no-cors',
        cache: 'no-store',
        signal: controller.signal,
      });
      return 'http_relay';
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return 'unreachable';
  }
}
