import crypto from 'node:crypto';
import type { TargetOS, UserRole } from '../src/types/mesh.ts';

export interface AuthSessionRecord {
  token: string;
  peerId: string;
  role: UserRole;
  displayName: string;
  os: TargetOS;
  createdAt: number;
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

  createHostSession(displayName: string, os: TargetOS): AuthSessionRecord {
    const token = crypto.randomBytes(32).toString('hex');
    const record: AuthSessionRecord = {
      token,
      peerId: `host-${crypto.randomBytes(6).toString('hex')}`,
      role: 'host',
      displayName: displayName.trim().slice(0, 48) || 'Hôte Réseau',
      os,
      createdAt: Date.now(),
    };
    this.sessions.set(token, record);
    return record;
  }

  authenticateWithPin(
    pin: string,
    displayName: string,
    os: TargetOS
  ): AuthSessionRecord | null {
    const cleanPin = pin.replace(/\s+/g, '');
    if (!/^\d{4,8}$/.test(cleanPin)) {
      return null;
    }

    let role: UserRole | null = null;
    if (safeEqualPin(cleanPin, this.teacherPin)) {
      role = 'teacher';
    } else if (safeEqualPin(cleanPin, this.classPin)) {
      role = 'student';
    }

    if (!role) return null;

    const token = crypto.randomBytes(32).toString('hex');
    const cleanName =
      displayName.trim().slice(0, 48) || (role === 'teacher' ? 'Professeur' : 'Étudiant');

    const record: AuthSessionRecord = {
      token,
      peerId: `${role === 'teacher' ? 'prof' : 'stu'}-${crypto.randomBytes(6).toString('hex')}`,
      role,
      displayName: cleanName,
      os,
      createdAt: Date.now(),
    };

    this.sessions.set(token, record);
    return record;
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
