import crypto from 'node:crypto';
import type { HubLockStatus, TargetOS, UserRole } from '../src/types/mesh.ts';

export interface AuthSessionRecord {
  token: string;
  peerId: string;
  deviceId?: string;
  role: UserRole;
  displayName: string;
  os: TargetOS;
  createdAt: number;
}

function sanitizeDeviceId(raw?: string): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  return cleaned.length >= 6 ? cleaned : undefined;
}

export interface ActiveHostRecord {
  token: string;
  peerId: string;
  displayName: string;
  claimedAt: string;
  isRelay?: boolean;
  relayWave?: number;
  relayOriginHub?: string;
}

function generateSixDigitPin(): string {
  return String(crypto.randomInt(100000, 999999));
}

function sha256Buffer(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

function safeEqualPin(candidate: string, expected: string): boolean {
  const a = sha256Buffer(candidate.trim());
  const b = sha256Buffer(expected.trim());
  return crypto.timingSafeEqual(a, b);
}

export class AuthStore {
  private classPin: string;
  private teacherPin: string;
  private sessions = new Map<string, AuthSessionRecord>();
  private activeHost: ActiveHostRecord | null = null;
  private openAccess = true;
  private guestCounter = 0;

  constructor() {
    this.classPin = this.validateEnvPin(process.env.CLASSMESH_CLASS_PIN) ?? generateSixDigitPin();
    this.teacherPin =
      this.validateEnvPin(process.env.CLASSMESH_TEACHER_PIN) ?? this.generateDistinctPin(this.classPin);
  }

  private validateEnvPin(pin: string | undefined): string | null {
    if (!pin) return null;
    const trimmed = pin.trim();
    return /^\d{4,8}$/.test(trimmed) ? trimmed : null;
  }

  private generateDistinctPin(otherPin: string): string {
    let candidate = generateSixDigitPin();
    while (candidate === otherPin) {
      candidate = generateSixDigitPin();
    }
    return candidate;
  }

  getPins(): { classPin: string; teacherPin: string } {
    return {
      classPin: this.classPin,
      teacherPin: this.teacherPin,
    };
  }

  regeneratePins(): { classPin: string; teacherPin: string } {
    this.classPin = generateSixDigitPin();
    this.teacherPin = this.generateDistinctPin(this.classPin);
    return this.getPins();
  }

  isOpenAccess(): boolean {
    return this.openAccess;
  }

  setOpenAccess(enabled: boolean): boolean {
    this.openAccess = Boolean(enabled);
    return this.openAccess;
  }

  getHostLockStatus(filesCount = 0): HubLockStatus {
    return {
      hostActive: this.activeHost !== null,
      activeHostName: this.activeHost?.displayName ?? null,
      claimedAt: this.activeHost?.claimedAt ?? null,
      openAccess: this.activeHost !== null && this.openAccess,
      filesCount,
      isRelay: this.activeHost?.isRelay,
      relayWave: this.activeHost?.relayWave,
      relayOriginHub: this.activeHost?.relayOriginHub,
    };
  }

  getActiveHost(): ActiveHostRecord | null {
    return this.activeHost;
  }

  /**
   * Exclusive Single-Host Claim:
   * Anyone on the LAN can host the Hub, but NEVER two hosts at the same time.
   * Defaults to automatic open network sharing (`openAccess = true`) so anyone on the LAN
   * can immediately fetch shared files without needing a PIN (toggleable by the Host anytime).
   */
  claimHostSession(
    displayName: string,
    os: TargetOS,
    openAccess = true,
    relayOptions?: { isRelay?: boolean; relayWave?: number; relayOriginHub?: string },
    deviceId?: string
  ): { ok: true; session: AuthSessionRecord } | { ok: false; activeHostName: string } {
    if (this.activeHost !== null) {
      return { ok: false, activeHostName: this.activeHost.displayName };
    }

    const token = crypto.randomBytes(32).toString('hex');
    const cleanName = displayName.trim().slice(0, 48) || 'Hôte Réseau';
    const isRelay = Boolean(relayOptions?.isRelay);
    const relayWave = isRelay
      ? Math.max(2, Math.min(5, Math.round(Number(relayOptions?.relayWave) || 2)))
      : undefined;
    const relayOriginHub =
      isRelay && typeof relayOptions?.relayOriginHub === 'string'
        ? relayOptions.relayOriginHub.trim().slice(0, 64) || undefined
        : undefined;

    const record: AuthSessionRecord = {
      token,
      peerId: `host-${crypto.randomBytes(6).toString('hex')}`,
      deviceId: sanitizeDeviceId(deviceId),
      role: 'host',
      displayName: cleanName,
      os,
      createdAt: Date.now(),
    };

    this.sessions.set(token, record);
    this.openAccess = Boolean(openAccess);
    this.guestCounter = 0;
    this.activeHost = {
      token,
      peerId: record.peerId,
      displayName: record.displayName,
      claimedAt: new Date().toISOString(),
      isRelay: isRelay || undefined,
      relayWave,
      relayOriginHub,
    };

    return { ok: true, session: record };
  }

  /**
   * Releases the exclusive Host lock (by active host token or disconnect timeout),
   * revokes all session tokens from the ended Hub session, and rotates PINs for the next Host.
   */
  releaseHostSession(hostPeerId?: string): boolean {
    if (!this.activeHost) return false;
    if (hostPeerId && this.activeHost.peerId !== hostPeerId) {
      return false;
    }

    this.activeHost = null;
    this.openAccess = true;
    this.guestCounter = 0;
    this.sessions.clear();
    this.regeneratePins();
    return true;
  }

  /**
   * Instant open-access join for read-only Student role when the Host has enabled automatic sharing.
   * Strictly restricted to the 'student' role (can only view/download files explicitly published
   * into the session vault; can never upload, delete, or access the Host's computer).
   */
  authenticateOpenAccess(
    displayName: string,
    os: TargetOS,
    deviceId?: string
  ): { ok: true; session: AuthSessionRecord } | { ok: false; reason: 'no_host' | 'pin_required' } {
    if (!this.activeHost) {
      return { ok: false, reason: 'no_host' };
    }
    if (!this.openAccess) {
      return { ok: false, reason: 'pin_required' };
    }

    this.guestCounter += 1;
    const token = crypto.randomBytes(32).toString('hex');
    const cleanName = displayName.trim().slice(0, 48) || `Appareil #${this.guestCounter}`;

    const record: AuthSessionRecord = {
      token,
      peerId: `stu-${crypto.randomBytes(6).toString('hex')}`,
      deviceId: sanitizeDeviceId(deviceId),
      role: 'student',
      displayName: cleanName,
      os,
      createdAt: Date.now(),
    };

    this.sessions.set(token, record);
    return { ok: true, session: record };
  }

  authenticateWithPin(
    pin: string,
    displayName: string,
    os: TargetOS,
    deviceId?: string
  ): { ok: true; session: AuthSessionRecord } | { ok: false; reason: 'no_host' | 'invalid_pin' } {
    if (!this.activeHost) {
      return { ok: false, reason: 'no_host' };
    }

    const cleanPin = pin.replace(/\s+/g, '');
    if (!/^\d{4,8}$/.test(cleanPin)) {
      return { ok: false, reason: 'invalid_pin' };
    }

    let role: UserRole | null = null;
    if (safeEqualPin(cleanPin, this.teacherPin)) {
      role = 'teacher';
    } else if (safeEqualPin(cleanPin, this.classPin)) {
      role = 'student';
    }

    if (!role) return { ok: false, reason: 'invalid_pin' };

    const token = crypto.randomBytes(32).toString('hex');
    const cleanName =
      displayName.trim().slice(0, 48) || (role === 'teacher' ? 'Professeur' : 'Étudiant');

    const record: AuthSessionRecord = {
      token,
      peerId: `${role === 'teacher' ? 'prof' : 'stu'}-${crypto.randomBytes(6).toString('hex')}`,
      deviceId: sanitizeDeviceId(deviceId),
      role,
      displayName: cleanName,
      os,
      createdAt: Date.now(),
    };

    this.sessions.set(token, record);
    return { ok: true, session: record };
  }

  upgradeStudentToTeacher(
    currentToken: string,
    pin: string,
    displayName?: string
  ):
    | { ok: true; session: AuthSessionRecord; previousPeerId: string }
    | { ok: false; reason: 'no_host' | 'invalid_session' | 'host_cannot_downgrade' | 'invalid_pin' } {
    if (!this.activeHost) {
      return { ok: false, reason: 'no_host' };
    }
    const existing = this.sessions.get(currentToken);
    if (!existing) {
      return { ok: false, reason: 'invalid_session' };
    }
    if (existing.role === 'host') {
      return { ok: false, reason: 'host_cannot_downgrade' };
    }

    const cleanPin = pin.replace(/\s+/g, '');
    if (!/^\d{4,8}$/.test(cleanPin) || !safeEqualPin(cleanPin, this.teacherPin)) {
      return { ok: false, reason: 'invalid_pin' };
    }

    const requestedName = typeof displayName === 'string' ? displayName.trim().slice(0, 48) : '';
    const nextDisplayName =
      requestedName ||
      (/^Appareil #\d+$/.test(existing.displayName) ? 'Professeur' : existing.displayName);

    if (existing.role === 'teacher') {
      const updated: AuthSessionRecord = { ...existing, displayName: nextDisplayName };
      this.sessions.set(currentToken, updated);
      return { ok: true, session: updated, previousPeerId: existing.peerId };
    }

    const nextToken = crypto.randomBytes(32).toString('hex');
    const nextRecord: AuthSessionRecord = {
      token: nextToken,
      peerId: `prof-${crypto.randomBytes(6).toString('hex')}`,
      deviceId: existing.deviceId,
      role: 'teacher',
      displayName: nextDisplayName,
      os: existing.os,
      createdAt: Date.now(),
    };

    this.sessions.delete(currentToken);
    this.sessions.set(nextToken, nextRecord);
    return { ok: true, session: nextRecord, previousPeerId: existing.peerId };
  }

  verifyBearerHeader(headerValue: string | undefined): AuthSessionRecord | null {
    if (!headerValue || !headerValue.startsWith('Bearer ')) {
      return null;
    }
    const token = headerValue.slice('Bearer '.length).trim();
    if (!token) return null;
    return this.sessions.get(token) ?? null;
  }

  verifyRawToken(token: string | undefined): AuthSessionRecord | null {
    if (!token) return null;
    return this.sessions.get(token.trim()) ?? null;
  }
}
