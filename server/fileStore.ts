import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  DropboxState,
  HomeworkSubmission,
  ResourceCategory,
  SharedFileMeta,
  TargetOS,
} from '../src/types/mesh.ts';
import { computeChunkGeometry } from './swarmCoordinator.ts';

const ENV_MAX_GB = Number.parseFloat(process.env.CLASSMESH_MAX_STORAGE_GB || '');
export const MAX_STORAGE_BYTES =
  Number.isFinite(ENV_MAX_GB) && ENV_MAX_GB >= 1
    ? Math.round(ENV_MAX_GB * 1024 * 1024 * 1024)
    : 50 * 1024 * 1024 * 1024; // 50 Go default temporary classroom quota
export const MAX_SINGLE_FILE_BYTES = MAX_STORAGE_BYTES;
export const UPLOAD_CHUNK_BYTES = 16 * 1024 * 1024; // 16 Mo chunks for multi-GB streaming uploads
const DISK_SAFETY_RESERVE_BYTES = 512 * 1024 * 1024; // Keep at least 512 Mo free on Host OS disk

function formatSizeFr(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1).replace('.', ',')} Go`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(0)} Mo`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} Ko`;
}

export function sanitizeDownloadFilename(name: string): string {
  const base = path.basename(name).replace(/[\r\n"\\/:*?<>|]/g, '_').trim();
  return base.length > 0 ? base.slice(0, 140) : 'fichier-classmesh.bin';
}

export function formatContentDisposition(name: string): string {
  const safeName = sanitizeDownloadFilename(name);
  const asciiFallback =
    safeName
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^\x20-\x7E]/g, '_')
      .replace(/["\\]/g, '_')
      .trim() || 'fichier-classmesh.bin';
  const encodedUtf8 = encodeURIComponent(safeName).replace(
    /['()*!]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
}

interface StoredFileRecord {
  meta: SharedFileMeta;
  diskPath: string;
}

interface StoredHomeworkRecord {
  meta: HomeworkSubmission;
  diskPath: string;
}

interface ChunkedUploadSession {
  uploadId: string;
  ownerPeerId: string;
  tempPath: string;
  originalName: string;
  size: number;
  mimeType: string;
  category: ResourceCategory;
  targetOs: TargetOS;
  uploadedBy: string;
  receivedBytes: number;
  writing: boolean;
  createdAt: number;
}

export class FileStore {
  readonly baseDir: string;
  readonly incomingDir: string;
  readonly filesDir: string;
  readonly homeworkDir: string;

  private files = new Map<string, StoredFileRecord>();
  private submissions = new Map<string, StoredHomeworkRecord>();
  private activeUploads = new Map<string, ChunkedUploadSession>();
  private dropbox: DropboxState = {
    isOpen: false,
    title: 'TP — Compte-rendu Réseaux Locaux',
    instructions: 'Déposez votre archive ou PDF nommé Nom_Prenom_TP.pdf avant la fin du cours.',
    submissionsCount: 0,
  };

  constructor(customBaseDir?: string) {
    this.baseDir = path.resolve(
      customBaseDir || process.env.CLASSMESH_STORAGE_DIR || path.join(os.tmpdir(), 'classmesh-p2p-session')
    );
    this.incomingDir = path.join(this.baseDir, 'incoming');
    this.filesDir = path.join(this.baseDir, 'resources');
    this.homeworkDir = path.join(this.baseDir, 'homework');
    this.ensureDirectories();
  }

  private ensureDirectories(): void {
    fs.mkdirSync(this.incomingDir, { recursive: true });
    fs.mkdirSync(this.filesDir, { recursive: true });
    fs.mkdirSync(this.homeworkDir, { recursive: true });
  }

  private assertConfined(targetPath: string, rootDir: string): string {
    const resolved = path.resolve(targetPath);
    const normalizedRoot = path.resolve(rootDir);
    if (!resolved.startsWith(normalizedRoot + path.sep)) {
      throw new Error('Chemin de fichier hors zone autorisée');
    }
    return resolved;
  }

  seedInitialClassroomResources(): void {
    if (this.files.size > 0) return;

    const samples: Array<{
      name: string;
      mimeType: string;
      category: ResourceCategory;
      targetOs: TargetOS;
      sizeBytes: number;
      headerText: string;
    }> = [
      {
        name: 'Cours_04_Reseaux_Locaux_WebRTC.pdf',
        mimeType: 'application/pdf',
        category: 'course',
        targetOs: 'all',
        sizeBytes: 340 * 1024,
        headerText:
          '%PDF-1.4\n% ClassMesh P2P — Support de cours Réseaux Locaux & WebRTC Mesh (Hors-ligne)\n',
      },
      {
        name: 'Slides_Architecture_P2P_Classe.pptx',
        mimeType:
          'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        category: 'course',
        targetOs: 'all',
        sizeBytes: 1280 * 1024,
        headerText: 'PK\x03\x04ClassMesh-PPTX-Presentation-Deck-Offline\n',
      },
      {
        name: 'Python_ClassKit_3.12_x64.exe',
        mimeType: 'application/octet-stream',
        category: 'software',
        targetOs: 'windows',
        sizeBytes: 2560 * 1024,
        headerText: 'MZ\x90\x00ClassMesh-Windows-Installer-Package\n',
      },
      {
        name: 'Python_ClassKit_3.12_Universal.dmg',
        mimeType: 'application/octet-stream',
        category: 'software',
        targetOs: 'macos',
        sizeBytes: 2304 * 1024,
        headerText: 'ClassMesh-macOS-Universal-DMG-Package\n',
      },
      {
        name: 'Python_ClassKit_3.12_amd64.deb',
        mimeType: 'application/vnd.debian.binary-package',
        category: 'software',
        targetOs: 'linux',
        sizeBytes: 2048 * 1024,
        headerText: '!<arch>\nClassMesh-Linux-Debian-Package\n',
      },
      {
        name: 'ClassLab_Companion_v2.apk',
        mimeType: 'application/vnd.android.package-archive',
        category: 'software',
        targetOs: 'android',
        sizeBytes: 1536 * 1024,
        headerText: 'PK\x03\x04ClassMesh-Android-APK-Package\n',
      },
    ];

    for (const sample of samples) {
      const id = crypto.randomUUID();
      const diskPath = this.assertConfined(path.join(this.filesDir, `${id}.bin`), this.filesDir);

      // Deterministic pseudo-random payload so chunks have distinct hashes and realistic binary data
      const buf = Buffer.alloc(sample.sizeBytes);
      buf.write(sample.headerText, 0, 'utf8');
      const seedDigest = crypto.createHash('sha256').update(sample.name).digest();
      for (let offset = 128; offset < sample.sizeBytes; offset += 32) {
        const len = Math.min(32, sample.sizeBytes - offset);
        for (let i = 0; i < len; i++) {
          buf[offset + i] = (seedDigest[i] + ((offset >> 8) & 0xff)) & 0xff;
        }
      }
      fs.writeFileSync(diskPath, buf);

      const fullSha256 = crypto.createHash('sha256').update(buf).digest('hex');
      const sha256Short = fullSha256.slice(0, 12);
      const geometry = computeChunkGeometry(sample.sizeBytes);

      const meta: SharedFileMeta = {
        id,
        name: sample.name,
        size: sample.sizeBytes,
        mimeType: sample.mimeType,
        category: sample.category,
        targetOs: sample.targetOs,
        chunkSize: geometry.chunkSize,
        totalChunks: geometry.totalChunks,
        isChunkedP2P: geometry.isChunkedP2P,
        uploadedBy: 'Prof. Martin (Pack initial)',
        uploadedAt: new Date().toISOString(),
        downloadsCount: 0,
        sha256Short,
        sha256: fullSha256,
      };
      this.files.set(id, { meta, diskPath });
    }
  }

  registerUploadedFile(input: {
    tempFilePath: string;
    originalName: string;
    size: number;
    mimeType: string;
    category: ResourceCategory;
    targetOs: TargetOS;
    uploadedBy: string;
  }): SharedFileMeta {
    const id = crypto.randomUUID();
    const safeName = sanitizeDownloadFilename(input.originalName);
    const destPath = this.assertConfined(path.join(this.filesDir, `${id}.bin`), this.filesDir);

    fs.renameSync(input.tempFilePath, destPath);

    const SYNC_FULL_HASH_LIMIT_BYTES = 500 * 1024 * 1024;
    let fullSha256: string | undefined;
    let sha256Short: string;

    if (input.size <= SYNC_FULL_HASH_LIMIT_BYTES) {
      const hash = crypto.createHash('sha256');
      const fd = fs.openSync(destPath, 'r');
      try {
        const readBuf = Buffer.allocUnsafe(256 * 1024);
        let bytesRead = 0;
        do {
          bytesRead = fs.readSync(fd, readBuf, 0, readBuf.length, null);
          if (bytesRead > 0) {
            hash.update(readBuf.subarray(0, bytesRead));
          }
        } while (bytesRead > 0);
      } finally {
        fs.closeSync(fd);
      }
      fullSha256 = hash.digest('hex');
      sha256Short = fullSha256.slice(0, 12);
    } else {
      // Multi-GB file: return fast provisional fingerprint immediately and compute full SHA-256 asynchronously
      const quickHash = crypto.createHash('sha256');
      const fd = fs.openSync(destPath, 'r');
      try {
        const sampleBuf = Buffer.alloc(Math.min(input.size, 64 * 1024));
        if (sampleBuf.length > 0) {
          fs.readSync(fd, sampleBuf, 0, sampleBuf.length, 0);
          quickHash.update(sampleBuf);
        }
        quickHash.update(String(input.size));
      } finally {
        fs.closeSync(fd);
      }
      sha256Short = quickHash.digest('hex').slice(0, 12);
    }

    const geometry = computeChunkGeometry(input.size);
    const meta: SharedFileMeta = {
      id,
      name: safeName,
      size: input.size,
      mimeType: input.mimeType || 'application/octet-stream',
      category: input.category,
      targetOs: input.targetOs,
      chunkSize: geometry.chunkSize,
      totalChunks: geometry.totalChunks,
      isChunkedP2P: geometry.isChunkedP2P,
      uploadedBy: input.uploadedBy,
      uploadedAt: new Date().toISOString(),
      downloadsCount: 0,
      sha256Short,
      sha256: fullSha256,
    };

    this.files.set(id, { meta, diskPath: destPath });

    if (!fullSha256) {
      this.computeFullSha256Background(id, destPath);
    }

    return meta;
  }

  private computeFullSha256Background(fileId: string, diskPath: string): void {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(diskPath, { highWaterMark: 1024 * 1024 });
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => {
      const rec = this.files.get(fileId);
      if (rec) {
        const digest = hash.digest('hex');
        rec.meta.sha256 = digest;
        rec.meta.sha256Short = digest.slice(0, 12);
      }
    });
    stream.on('error', () => {
      // Ignore if file was purged before background hash finished
    });
  }

  getAvailableDiskBytes(): number | null {
    try {
      const stats = fs.statfsSync(this.baseDir);
      const free = Number(stats.bavail) * Number(stats.bsize);
      return Number.isFinite(free) && free >= 0 ? free : null;
    } catch {
      return null;
    }
  }

  getEffectiveStorageLimitBytes(): number {
    const used = this.getDiskUsedBytes();
    const free = this.getAvailableDiskBytes();
    if (free === null) {
      return MAX_STORAGE_BYTES;
    }
    const usableOnDisk = Math.max(used, used + Math.max(0, free - DISK_SAFETY_RESERVE_BYTES));
    return Math.min(MAX_STORAGE_BYTES, usableOnDisk);
  }

  private getInFlightReservedBytes(): number {
    let reserved = 0;
    for (const upload of this.activeUploads.values()) {
      reserved += Math.max(0, upload.size - upload.receivedBytes);
    }
    return reserved;
  }

  checkStorageCapacity(incomingSize: number): { ok: true } | { ok: false; status: number; error: string } {
    if (!Number.isFinite(incomingSize) || incomingSize < 0) {
      return { ok: false, status: 400, error: 'Taille de fichier invalide.' };
    }
    if (incomingSize > MAX_SINGLE_FILE_BYTES) {
      return {
        ok: false,
        status: 413,
        error: `Fichier trop volumineux (${formatSizeFr(incomingSize)}). La limite par session est de ${formatSizeFr(MAX_SINGLE_FILE_BYTES)}.`,
      };
    }

    const used = this.getDiskUsedBytes();
    const reserved = this.getInFlightReservedBytes();
    if (used + reserved + incomingSize > MAX_STORAGE_BYTES) {
      const remaining = Math.max(0, MAX_STORAGE_BYTES - used - reserved);
      return {
        ok: false,
        status: 413,
        error: `Quota temporaire de session atteint (${formatSizeFr(remaining)} disponibles sur ${formatSizeFr(MAX_STORAGE_BYTES)}). Retirez d’anciens fichiers avant d’ajouter celui-ci.`,
      };
    }

    const freeDisk = this.getAvailableDiskBytes();
    if (freeDisk !== null && incomingSize + DISK_SAFETY_RESERVE_BYTES > freeDisk) {
      const usableFree = Math.max(0, freeDisk - DISK_SAFETY_RESERVE_BYTES);
      return {
        ok: false,
        status: 507,
        error: `Espace disque libre insuffisant sur cet ordinateur (${formatSizeFr(usableFree)} utilisables pour un fichier de ${formatSizeFr(incomingSize)}). Libérez de l’espace ou purgez la session.`,
      };
    }

    return { ok: true };
  }

  initChunkedUpload(input: {
    ownerPeerId: string;
    originalName: string;
    size: number;
    mimeType: string;
    category: ResourceCategory;
    targetOs: TargetOS;
    uploadedBy: string;
  }): { ok: true; uploadId: string; chunkSize: number } | { ok: false; status: number; error: string } {
    const cap = this.checkStorageCapacity(input.size);
    if (!cap.ok) return cap;

    const uploadId = crypto.randomUUID();
    const tempPath = this.assertConfined(path.join(this.incomingDir, `${uploadId}.part`), this.incomingDir);
    fs.writeFileSync(tempPath, Buffer.alloc(0));

    this.activeUploads.set(uploadId, {
      uploadId,
      ownerPeerId: input.ownerPeerId,
      tempPath,
      originalName: input.originalName,
      size: input.size,
      mimeType: input.mimeType || 'application/octet-stream',
      category: input.category,
      targetOs: input.targetOs,
      uploadedBy: input.uploadedBy,
      receivedBytes: 0,
      writing: false,
      createdAt: Date.now(),
    });

    return { ok: true, uploadId, chunkSize: UPLOAD_CHUNK_BYTES };
  }

  async appendUploadChunk(
    uploadId: string,
    ownerPeerId: string,
    expectedOffset: number,
    chunkBuffer: Buffer
  ): Promise<{ ok: true; receivedBytes: number } | { ok: false; status: number; error: string }> {
    const session = this.activeUploads.get(uploadId);
    if (!session) {
      return { ok: false, status: 404, error: 'Session de transfert introuvable ou annulée.' };
    }
    if (session.ownerPeerId !== ownerPeerId) {
      return { ok: false, status: 403, error: 'Transfert réservé à la session qui l’a démarré.' };
    }
    if (session.writing) {
      return { ok: false, status: 409, error: 'Un bloc est déjà en cours d’écriture.' };
    }
    if (!Number.isInteger(expectedOffset) || expectedOffset !== session.receivedBytes) {
      return {
        ok: false,
        status: 409,
        error: `Décalage de bloc incohérent (attendu ${session.receivedBytes}, reçu ${expectedOffset}).`,
      };
    }
    if (session.receivedBytes + chunkBuffer.length > session.size) {
      return {
        ok: false,
        status: 400,
        error: 'Le bloc dépasse la taille annoncée du fichier.',
      };
    }

    session.writing = true;
    try {
      const fh = await fs.promises.open(session.tempPath, 'r+');
      try {
        await fh.write(chunkBuffer, 0, chunkBuffer.length, expectedOffset);
      } finally {
        await fh.close();
      }
      session.receivedBytes += chunkBuffer.length;
      return { ok: true, receivedBytes: session.receivedBytes };
    } catch {
      this.abortChunkedUpload(uploadId);
      return {
        ok: false,
        status: 500,
        error: 'Erreur d’écriture sur le disque temporaire (vérifiez l’espace disque libre).',
      };
    } finally {
      session.writing = false;
    }
  }

  completeChunkedUpload(
    uploadId: string,
    ownerPeerId: string
  ): { ok: true; meta: SharedFileMeta } | { ok: false; status: number; error: string } {
    const session = this.activeUploads.get(uploadId);
    if (!session) {
      return { ok: false, status: 404, error: 'Session de transfert introuvable.' };
    }
    if (session.ownerPeerId !== ownerPeerId) {
      return { ok: false, status: 403, error: 'Transfert réservé à la session qui l’a démarré.' };
    }
    if (session.receivedBytes !== session.size) {
      return {
        ok: false,
        status: 400,
        error: `Transfert incomplet (${formatSizeFr(session.receivedBytes)} reçus sur ${formatSizeFr(session.size)}).`,
      };
    }

    this.activeUploads.delete(uploadId);
    try {
      const actualSize = fs.statSync(session.tempPath).size;
      if (actualSize !== session.size) {
        if (fs.existsSync(session.tempPath)) fs.unlinkSync(session.tempPath);
        return { ok: false, status: 400, error: 'Taille finale du fichier incohérente sur disque.' };
      }

      const meta = this.registerUploadedFile({
        tempFilePath: session.tempPath,
        originalName: session.originalName,
        size: session.size,
        mimeType: session.mimeType,
        category: session.category,
        targetOs: session.targetOs,
        uploadedBy: session.uploadedBy,
      });
      return { ok: true, meta };
    } catch {
      if (fs.existsSync(session.tempPath)) {
        try {
          fs.unlinkSync(session.tempPath);
        } catch {
          // ignore
        }
      }
      return { ok: false, status: 500, error: 'Erreur lors de la finalisation du fichier sur le Hub.' };
    }
  }

  abortChunkedUpload(uploadId: string, ownerPeerId?: string): boolean {
    const session = this.activeUploads.get(uploadId);
    if (!session) return false;
    if (ownerPeerId && session.ownerPeerId !== ownerPeerId) return false;
    this.activeUploads.delete(uploadId);
    try {
      const safePath = this.assertConfined(session.tempPath, this.incomingDir);
      if (fs.existsSync(safePath)) fs.unlinkSync(safePath);
    } catch {
      // ignore
    }
    return true;
  }

  listFiles(): SharedFileMeta[] {
    return Array.from(this.files.values())
      .map((r) => r.meta)
      .sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
  }

  getFileRecord(id: string): StoredFileRecord | undefined {
    const record = this.files.get(id);
    if (!record) return undefined;
    this.assertConfined(record.diskPath, this.filesDir);
    if (!fs.existsSync(record.diskPath)) return undefined;
    return record;
  }

  incrementDownloads(id: string): void {
    const record = this.files.get(id);
    if (record) {
      record.meta.downloadsCount += 1;
    }
  }

  readChunkBuffer(id: string, chunkIndex: number): { buffer: Buffer; start: number; end: number } | null {
    const record = this.getFileRecord(id);
    if (!record) return null;
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= record.meta.totalChunks) {
      return null;
    }
    const start = chunkIndex * record.meta.chunkSize;
    const end = Math.min(record.meta.size - 1, start + record.meta.chunkSize - 1);
    const length = Math.max(0, end - start + 1);
    const buffer = Buffer.alloc(length);

    if (length > 0) {
      const fd = fs.openSync(record.diskPath, 'r');
      try {
        fs.readSync(fd, buffer, 0, length, start);
      } finally {
        fs.closeSync(fd);
      }
    }
    return { buffer, start, end };
  }

  deleteFile(id: string): boolean {
    const record = this.files.get(id);
    if (!record) return false;
    try {
      const safePath = this.assertConfined(record.diskPath, this.filesDir);
      if (fs.existsSync(safePath)) {
        fs.unlinkSync(safePath);
      }
    } catch {
      // Ignore already-deleted disk file
    }
    this.files.delete(id);
    return true;
  }

  getDropboxState(): DropboxState {
    return {
      ...this.dropbox,
      submissionsCount: this.submissions.size,
    };
  }

  updateDropbox(patch: Partial<Pick<DropboxState, 'isOpen' | 'title' | 'instructions'>>): DropboxState {
    if (typeof patch.isOpen === 'boolean') {
      this.dropbox.isOpen = patch.isOpen;
    }
    if (typeof patch.title === 'string' && patch.title.trim()) {
      this.dropbox.title = patch.title.trim().slice(0, 120);
    }
    if (typeof patch.instructions === 'string') {
      this.dropbox.instructions = patch.instructions.trim().slice(0, 320);
    }
    return this.getDropboxState();
  }

  registerHomeworkSubmission(input: {
    tempFilePath: string;
    originalName: string;
    size: number;
    studentName: string;
    note: string;
  }): HomeworkSubmission {
    const id = crypto.randomUUID();
    const safeName = sanitizeDownloadFilename(input.originalName);
    const destPath = this.assertConfined(path.join(this.homeworkDir, `${id}.bin`), this.homeworkDir);
    fs.renameSync(input.tempFilePath, destPath);

    const meta: HomeworkSubmission = {
      id,
      studentName: input.studentName.trim().slice(0, 60) || 'Étudiant',
      fileName: safeName,
      size: input.size,
      submittedAt: new Date().toISOString(),
      note: input.note.trim().slice(0, 200),
    };
    this.submissions.set(id, { meta, diskPath: destPath });
    return meta;
  }

  listSubmissions(): HomeworkSubmission[] {
    return Array.from(this.submissions.values())
      .map((s) => s.meta)
      .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
  }

  getSubmissionRecord(id: string): StoredHomeworkRecord | undefined {
    const rec = this.submissions.get(id);
    if (!rec) return undefined;
    this.assertConfined(rec.diskPath, this.homeworkDir);
    if (!fs.existsSync(rec.diskPath)) return undefined;
    return rec;
  }

  getDiskUsedBytes(): number {
    let total = 0;
    for (const rec of this.files.values()) {
      total += rec.meta.size;
    }
    for (const sub of this.submissions.values()) {
      total += sub.meta.size;
    }
    return total;
  }

  purgeSession(): void {
    for (const rec of this.files.values()) {
      try {
        const safePath = this.assertConfined(rec.diskPath, this.filesDir);
        if (fs.existsSync(safePath)) fs.unlinkSync(safePath);
      } catch {
        // continue
      }
    }
    for (const sub of this.submissions.values()) {
      try {
        const safePath = this.assertConfined(sub.diskPath, this.homeworkDir);
        if (fs.existsSync(safePath)) fs.unlinkSync(safePath);
      } catch {
        // continue
      }
    }
    for (const uploadId of Array.from(this.activeUploads.keys())) {
      this.abortChunkedUpload(uploadId);
    }
    try {
      for (const entry of fs.readdirSync(this.incomingDir)) {
        const candidate = this.assertConfined(path.join(this.incomingDir, entry), this.incomingDir);
        if (fs.existsSync(candidate)) fs.unlinkSync(candidate);
      }
    } catch {
      // ignore cleanup errors on incomingDir
    }
    this.files.clear();
    this.submissions.clear();
    this.dropbox.isOpen = false;
    this.dropbox.submissionsCount = 0;
  }
}
