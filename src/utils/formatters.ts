export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 o';
  const units = ['o', 'Ko', 'Mo', 'Go', 'To'];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, idx);
  return `${value >= 10 || idx === 0 ? value.toFixed(0) : value.toFixed(1).replace('.', ',')} ${units[idx]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 Ko/s';
  if (bytesPerSec >= 1024 * 1024) {
    const mbps = bytesPerSec / (1024 * 1024);
    return `${mbps >= 10 ? mbps.toFixed(1) : mbps.toFixed(2)} Mo/s`.replace('.', ',');
  }
  const kbps = bytesPerSec / 1024;
  return `${kbps.toFixed(0)} Ko/s`;
}

export function formatPinDisplay(pin: string): string {
  const clean = pin.replace(/\s+/g, '');
  if (clean.length === 6) {
    return `${clean.slice(0, 3)} ${clean.slice(3)}`;
  }
  return clean;
}

export function formatTimeShort(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString('fr-FR', {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}
