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

export const MAX_STORAGE_BYTES = 4 * 1024 * 1024 * 1024; // 4 Go temporary classroom quota

export function sanitizeDownloadFilename(name: string): string {
  const base = path.basename(name).replace(/[\r\n"\\/:*?<>|]/g, '_').trim();
  return base.length > 0 ? base.slice(0, 140) : 'fichier-classmesh.bin';
}

interface StoredFileRecord {
  meta: SharedFileMeta;
  diskPath: string;
}

interface StoredHomeworkRecord {
  meta: HomeworkSubmission;
  diskPath: string;
}

export class FileStore {
  readonly baseDir: string;
  readonly filesDir: string;
  readonly homeworkDir: string;

  private files = new Map<string, StoredFileRecord>();
  private submissions = new Map<string, StoredHomeworkRecord>();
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
    this.filesDir = path.join(this.baseDir, 'resources');
    this.homeworkDir = path.join(this.baseDir, 'homework');
    this.ensureDirectories();
  }

  private ensureDirectories(): void {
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

      const sha256Short = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);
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

    const hash = crypto.createHash('sha256');
    const fd = fs.openSync(destPath, 'r');
    try {
      const sampleBuf = Buffer.alloc(Math.min(input.size, 64 * 1024));
      if (sampleBuf.length > 0) {
        fs.readSync(fd, sampleBuf, 0, sampleBuf.length, 0);
        hash.update(sampleBuf);
      }
      hash.update(String(input.size));
    } finally {
      fs.closeSync(fd);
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
      sha256Short: hash.digest('hex').slice(0, 12),
    };

    this.files.set(id, { meta, diskPath: destPath });
    return meta;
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
    this.files.clear();
    this.submissions.clear();
    this.dropbox.isOpen = false;
    this.dropbox.submissionsCount = 0;
  }
}
