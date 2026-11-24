import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import QRCode from 'qrcode';
import { Server as SocketIOServer } from 'socket.io';
import type {
  ResourceCategory,
  TargetOS,
  UserRole,
} from '../src/types/mesh.ts';
import { AuthStore, type AuthSessionRecord } from './authStore.ts';
import { FileStore, MAX_STORAGE_BYTES, sanitizeDownloadFilename } from './fileStore.ts';
import { inspectHostNetwork } from './networkDiagnostic.ts';
import { SwarmCoordinator } from './swarmCoordinator.ts';

declare global {
  namespace Express {
    interface Request {
      meshSession?: AuthSessionRecord;
    }
  }
}

const VALID_OS: ReadonlySet<TargetOS> = new Set([
  'all',
  'windows',
  'macos',
  'linux',
  'android',
  'ios',
]);

const VALID_CATEGORIES: ReadonlySet<ResourceCategory> = new Set([
  'course',
  'software',
  'archive',
]);

export interface HubInstance {
  app: express.Express;
  httpServer: http.Server;
  io: SocketIOServer;
  authStore: AuthStore;
  fileStore: FileStore;
  swarm: SwarmCoordinator;
}

export function createHubServer(port: number): HubInstance {
  const app = express();
  const httpServer = http.createServer(app);

  // Local LAN Socket.io signaling server (strictly local, no external dependency)
  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: (origin, cb) => cb(null, true),
      methods: ['GET', 'POST'],
    },
    maxHttpBufferSize: 1e6,
    pingInterval: 10_000,
    pingTimeout: 20_000,
  });

  const authStore = new AuthStore();
  const fileStore = new FileStore();
  const swarm = new SwarmCoordinator();

  // Seed initial offline classroom resources so the hub is immediately testable
  fileStore.seedInitialClassroomResources();

  const incomingDir = path.join(fileStore.baseDir, 'incoming');
  fs.mkdirSync(incomingDir, { recursive: true });

  const uploadResource = multer({
    dest: incomingDir,
    limits: {
      fileSize: 2 * 1024 * 1024 * 1024, // 2 Go max per software package
      files: 1,
    },
  });

  const uploadHomework = multer({
    dest: incomingDir,
    limits: {
      fileSize: 100 * 1024 * 1024, // 100 Mo max per student homework
      files: 1,
    },
  });

  app.use(express.json({ limit: '1mb' }));

  // Auth middleware helper
  function requireRoles(...allowedRoles: UserRole[]) {
    return (req: Request, res: Response, next: NextFunction): void => {
      const headerSession = authStore.verifyBearerHeader(req.headers.authorization);
      const queryToken = typeof req.query.token === 'string' ? req.query.token : undefined;
      const session = headerSession ?? authStore.verifyRawToken(queryToken);

      if (!session) {
        res.status(401).json({ error: 'Authentification requise. Connectez-vous avec un PIN valide.' });
        return;
      }
      if (!allowedRoles.includes(session.role)) {
        res.status(403).json({ error: 'Permissions insuffisantes pour cette action.' });
        return;
      }
      req.meshSession = session;
      next();
    };
  }

  function broadcastTelemetry(): void {
    const telemetry = swarm.getTelemetry(fileStore.getDiskUsedBytes(), MAX_STORAGE_BYTES);
    io.to('classroom').emit('swarm:telemetry', telemetry);
  }

  function broadcastCatalog(): void {
    io.to('classroom').emit('catalog:updated', fileStore.listFiles());
  }

  function broadcastDropbox(): void {
    io.to('classroom').emit('dropbox:updated', fileStore.getDropboxState());
    io.to('teachers').emit('submissions:updated', fileStore.listSubmissions());
  }

  async function buildHostQrDataUrl(originHint?: string): Promise<{ qrDataUrl: string; joinUrl: string }> {
    const diag = inspectHostNetwork(port);
    const { classPin } = authStore.getPins();
    const baseUrl =
      originHint && originHint.startsWith('http') && !originHint.includes('127.0.0.1')
        ? originHint.replace(/\/$/, '')
        : diag.hubUrl;
    const joinUrl = `${baseUrl}/?join=1&pin=${encodeURIComponent(classPin)}`;
    const qrDataUrl = await QRCode.toDataURL(joinUrl, {
      width: 280,
      margin: 2,
      color: {
        dark: '#0F172A',
        light: '#FFFFFF',
      },
    });
    return { qrDataUrl, joinUrl };
  }

  // --- Public Hub Status (non-sensitive network diagnostic & readiness) ---
  app.get('/api/hub/status', (_req, res) => {
    const diagnostic = inspectHostNetwork(port);
    const telemetry = swarm.getTelemetry(fileStore.getDiskUsedBytes(), MAX_STORAGE_BYTES);
    res.json({
      diagnostic,
      filesCount: fileStore.listFiles().length,
      peersCount: telemetry.totalPeers,
      dropboxOpen: fileStore.getDropboxState().isOpen,
    });
  });

  // --- Host Claim (starts/attaches the Host Hub console on the hosting PC) ---
  app.post('/api/host/claim', async (req, res) => {
    try {
      const displayName =
        typeof req.body?.displayName === 'string' ? req.body.displayName : 'Hub Classe Principal';
      const osRaw = typeof req.body?.os === 'string' ? (req.body.os as TargetOS) : 'windows';
      const safeOs: TargetOS = VALID_OS.has(osRaw) ? osRaw : 'windows';
      const originHint = typeof req.body?.originHint === 'string' ? req.body.originHint : undefined;

      const session = authStore.createHostSession(displayName, safeOs);
      const pins = authStore.getPins();
      const diagnostic = inspectHostNetwork(port);
      const { qrDataUrl, joinUrl } = await buildHostQrDataUrl(originHint);

      res.json({
        session: {
          role: session.role,
          token: session.token,
          peerId: session.peerId,
          displayName: session.displayName,
          os: session.os,
          classPin: pins.classPin,
          teacherPin: pins.teacherPin,
          qrDataUrl,
        },
        joinUrl,
        diagnostic,
        files: fileStore.listFiles(),
        dropbox: fileStore.getDropboxState(),
        telemetry: swarm.getTelemetry(fileStore.getDiskUsedBytes(), MAX_STORAGE_BYTES),
      });
    } catch (error) {
      console.error('[ClassMesh] /api/host/claim error:', error);
      res.status(500).json({ error: 'Impossible de démarrer la session Hôte.' });
    }
  });

  // --- Join Session with Class PIN or Teacher PIN ---
  app.post('/api/auth/join', (req, res) => {
    const pin = typeof req.body?.pin === 'string' ? req.body.pin : '';
    const displayName = typeof req.body?.displayName === 'string' ? req.body.displayName : '';
    const osRaw = typeof req.body?.os === 'string' ? (req.body.os as TargetOS) : 'all';
    const safeOs: TargetOS = VALID_OS.has(osRaw) ? osRaw : 'all';

    if (!pin.trim()) {
      res.status(400).json({ error: 'Veuillez saisir un code PIN à 6 chiffres.' });
      return;
    }

    const session = authStore.authenticateWithPin(pin, displayName, safeOs);
    if (!session) {
      res.status(401).json({ error: 'Code PIN invalide. Vérifiez le PIN affiché au vidéoprojecteur.' });
      return;
    }

    res.json({
      session: {
        role: session.role,
        token: session.token,
        peerId: session.peerId,
        displayName: session.displayName,
        os: session.os,
      },
      diagnostic: inspectHostNetwork(port),
      files: fileStore.listFiles(),
      dropbox: fileStore.getDropboxState(),
      submissions: session.role === 'teacher' ? fileStore.listSubmissions() : undefined,
      telemetry: swarm.getTelemetry(fileStore.getDiskUsedBytes(), MAX_STORAGE_BYTES),
    });
  });

  // --- Host: Regenerate PINs + QR Code ---
  app.post('/api/host/regenerate-pins', requireRoles('host'), async (req, res) => {
    try {
      const originHint = typeof req.body?.originHint === 'string' ? req.body.originHint : undefined;
      const pins = authStore.regeneratePins();
      const { qrDataUrl, joinUrl } = await buildHostQrDataUrl(originHint);
      res.json({
        classPin: pins.classPin,
        teacherPin: pins.teacherPin,
        qrDataUrl,
        joinUrl,
      });
    } catch {
      res.status(500).json({ error: 'Échec de régénération des codes PIN.' });
    }
  });

  // --- Host: Purge Session & Temporary Disk Space ---
  app.post('/api/session/purge', requireRoles('host'), (_req, res) => {
    fileStore.purgeSession();
    swarm.resetSessionStats();
    broadcastCatalog();
    broadcastDropbox();
    broadcastTelemetry();
    io.to('classroom').emit('session:purged', { purgedAt: new Date().toISOString() });
    res.json({
      ok: true,
      files: [],
      dropbox: fileStore.getDropboxState(),
      telemetry: swarm.getTelemetry(fileStore.getDiskUsedBytes(), MAX_STORAGE_BYTES),
    });
  });

  // --- Host: Restore Demo Classroom Pack (after purge, convenient for demo/class reset) ---
  app.post('/api/session/seed-demo', requireRoles('host', 'teacher'), (_req, res) => {
    fileStore.seedInitialClassroomResources();
    broadcastCatalog();
    broadcastTelemetry();
    res.json({
      ok: true,
      files: fileStore.listFiles(),
      telemetry: swarm.getTelemetry(fileStore.getDiskUsedBytes(), MAX_STORAGE_BYTES),
    });
  });

  // --- Files Catalog ---
  app.get('/api/files', requireRoles('host', 'teacher', 'student'), (_req, res) => {
    res.json({ files: fileStore.listFiles() });
  });

  // --- Teacher / Host: Upload Course Material or Heavy Software ---
  app.post(
    '/api/files',
    requireRoles('host', 'teacher'),
    uploadResource.single('file'),
    (req, res) => {
      const uploaded = req.file;
      if (!uploaded) {
        res.status(400).json({ error: 'Aucun fichier sélectionné pour le transfert.' });
        return;
      }

      try {
        const targetOsRaw = typeof req.body?.targetOs === 'string' ? (req.body.targetOs as TargetOS) : 'all';
        const categoryRaw =
          typeof req.body?.category === 'string' ? (req.body.category as ResourceCategory) : 'course';

        const targetOs: TargetOS = VALID_OS.has(targetOsRaw) ? targetOsRaw : 'all';
        const category: ResourceCategory = VALID_CATEGORIES.has(categoryRaw) ? categoryRaw : 'course';

        if (fileStore.getDiskUsedBytes() + uploaded.size > MAX_STORAGE_BYTES) {
          fs.unlinkSync(uploaded.path);
          res.status(413).json({
            error: 'Espace disque temporaire insuffisant (limite 4 Go). Purgez des fichiers avant de publier.',
          });
          return;
        }

        const meta = fileStore.registerUploadedFile({
          tempFilePath: uploaded.path,
          originalName: uploaded.originalname,
          size: uploaded.size,
          mimeType: uploaded.mimetype,
          category,
          targetOs,
          uploadedBy: req.meshSession?.displayName ?? 'Professeur',
        });

        broadcastCatalog();
        broadcastTelemetry();
        res.status(201).json({ file: meta });
      } catch (error) {
        if (fs.existsSync(uploaded.path)) {
          fs.unlinkSync(uploaded.path);
        }
        console.error('[ClassMesh] Upload error:', error);
        res.status(500).json({ error: 'Erreur lors de l’enregistrement du fichier sur le Hub.' });
      }
    }
  );

  // --- Teacher / Host: Delete Resource ---
  app.delete('/api/files/:id', requireRoles('host', 'teacher'), (req, res) => {
    const fileId = String(req.params.id || '');
    const deleted = fileStore.deleteFile(fileId);
    if (!deleted) {
      res.status(404).json({ error: 'Fichier introuvable.' });
      return;
    }
    swarm.removeFile(fileId);
    broadcastCatalog();
    broadcastTelemetry();
    res.json({ ok: true });
  });

  // --- Hybrid Engine: Fetch Specific Chunk from Host Seeder ---
  app.get('/api/files/:id/chunk/:index', requireRoles('host', 'teacher', 'student'), (req, res) => {
    const fileId = String(req.params.id || '');
    const chunkIndex = Number.parseInt(String(req.params.index || ''), 10);

    const record = fileStore.getFileRecord(fileId);
    if (!record) {
      res.status(404).json({ error: 'Fichier introuvable sur le Hub.' });
      return;
    }

    const chunk = fileStore.readChunkBuffer(fileId, chunkIndex);
    if (!chunk) {
      res.status(400).json({ error: 'Index de chunk hors limites.' });
      return;
    }

    swarm.recordHostTransfer(req.meshSession?.peerId, chunk.buffer.length);
    broadcastTelemetry();

    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', String(chunk.buffer.length));
    res.setHeader('X-Chunk-Index', String(chunkIndex));
    res.setHeader('X-Total-Chunks', String(record.meta.totalChunks));
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).send(chunk.buffer);
  });

  // --- Fallback / Direct HTTP Streaming with Full RFC 7233 Range Support ---
  app.get('/api/files/:id/stream', requireRoles('host', 'teacher', 'student'), (req, res) => {
    const fileId = String(req.params.id || '');
    const record = fileStore.getFileRecord(fileId);
    if (!record) {
      res.status(404).json({ error: 'Fichier introuvable sur le Hub.' });
      return;
    }

    const fileSize = record.meta.size;
    const safeName = sanitizeDownloadFilename(record.meta.name);
    const rangeHeader = req.headers.range;

    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.setHeader('Content-Type', record.meta.mimeType || 'application/octet-stream');

    if (rangeHeader) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
      if (!match) {
        res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
        return;
      }

      const start = match[1] ? Number.parseInt(match[1], 10) : 0;
      const end = match[2] ? Math.min(Number.parseInt(match[2], 10), fileSize - 1) : fileSize - 1;

      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= fileSize) {
        res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
        return;
      }

      const contentLength = end - start + 1;
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
      res.setHeader('Content-Length', String(contentLength));

      swarm.recordHostTransfer(req.meshSession?.peerId, contentLength);
      if (start === 0) {
        fileStore.incrementDownloads(fileId);
        broadcastCatalog();
      }
      broadcastTelemetry();

      const stream = fs.createReadStream(record.diskPath, { start, end });
      stream.on('error', () => {
        if (!res.headersSent) res.status(500).end();
      });
      stream.pipe(res);
      return;
    }

    res.status(200);
    res.setHeader('Content-Length', String(fileSize));
    fileStore.incrementDownloads(fileId);
    swarm.recordHostTransfer(req.meshSession?.peerId, fileSize);
    broadcastCatalog();
    broadcastTelemetry();

    const stream = fs.createReadStream(record.diskPath);
    stream.on('error', () => {
      if (!res.headersSent) res.status(500).end();
    });
    stream.pipe(res);
  });

  // --- Mark Download Completed (for P2P transfers where Host didn't stream full file) ---
  app.post('/api/files/:id/complete', requireRoles('host', 'teacher', 'student'), (req, res) => {
    const fileId = String(req.params.id || '');
    const record = fileStore.getFileRecord(fileId);
    if (!record) {
      res.status(404).json({ error: 'Fichier introuvable.' });
      return;
    }
    fileStore.incrementDownloads(fileId);
    broadcastCatalog();
    res.json({ ok: true, downloadsCount: record.meta.downloadsCount });
  });

  // --- Homework Dropzone (Boîte de dépôt des devoirs) ---
  app.get('/api/dropbox', requireRoles('host', 'teacher', 'student'), (req, res) => {
    const isPrivileged = req.meshSession?.role === 'teacher' || req.meshSession?.role === 'host';
    res.json({
      dropbox: fileStore.getDropboxState(),
      submissions: isPrivileged ? fileStore.listSubmissions() : undefined,
    });
  });

  app.post('/api/dropbox/config', requireRoles('host', 'teacher'), (req, res) => {
    const updated = fileStore.updateDropbox({
      isOpen: typeof req.body?.isOpen === 'boolean' ? req.body.isOpen : undefined,
      title: typeof req.body?.title === 'string' ? req.body.title : undefined,
      instructions: typeof req.body?.instructions === 'string' ? req.body.instructions : undefined,
    });
    broadcastDropbox();
    res.json({ dropbox: updated });
  });

  app.post(
    '/api/dropbox/submit',
    requireRoles('student', 'teacher', 'host'),
    uploadHomework.single('file'),
    (req, res) => {
      const uploaded = req.file;
      if (!fileStore.getDropboxState().isOpen) {
        if (uploaded && fs.existsSync(uploaded.path)) fs.unlinkSync(uploaded.path);
        res.status(403).json({ error: 'La boîte de dépôt des devoirs est actuellement fermée.' });
        return;
      }
      if (!uploaded) {
        res.status(400).json({ error: 'Veuillez joindre un fichier de devoir.' });
        return;
      }

      try {
        const note = typeof req.body?.note === 'string' ? req.body.note : '';
        const submission = fileStore.registerHomeworkSubmission({
          tempFilePath: uploaded.path,
          originalName: uploaded.originalname,
          size: uploaded.size,
          studentName: req.meshSession?.displayName ?? 'Étudiant',
          note,
        });
        broadcastDropbox();
        broadcastTelemetry();
        res.status(201).json({ submission, dropbox: fileStore.getDropboxState() });
      } catch {
        if (fs.existsSync(uploaded.path)) fs.unlinkSync(uploaded.path);
        res.status(500).json({ error: 'Erreur lors du dépôt du devoir.' });
      }
    }
  );

  app.get('/api/dropbox/submissions/:id/download', requireRoles('host', 'teacher'), (req, res) => {
    const sub = fileStore.getSubmissionRecord(String(req.params.id || ''));
    if (!sub) {
      res.status(404).json({ error: 'Devoir introuvable.' });
      return;
    }
    const safeName = sanitizeDownloadFilename(`${sub.meta.studentName}_${sub.meta.fileName}`);
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', String(sub.meta.size));
    fs.createReadStream(sub.diskPath).pipe(res);
  });

  // --- Socket.io Local WebRTC Signaling & Swarm Coordination ---
  const socketByPeerId = new Map<string, string>();
  const peerIdBySocketId = new Map<string, string>();

  io.use((socket, next) => {
    const token = typeof socket.handshake.auth?.token === 'string' ? socket.handshake.auth.token : '';
    const session = authStore.verifyRawToken(token);
    if (!session) {
      next(new Error('Token de session invalide'));
      return;
    }
    socket.data.session = session;
    next();
  });

  io.on('connection', (socket) => {
    const session = socket.data.session as AuthSessionRecord;
    const webrtcCapable = socket.handshake.auth?.webrtcCapable !== false;

    socketByPeerId.set(session.peerId, socket.id);
    peerIdBySocketId.set(socket.id, session.peerId);

    socket.join('classroom');
    if (session.role === 'teacher' || session.role === 'host') {
      socket.join('teachers');
    }

    swarm.registerPeer({
      peerId: session.peerId,
      displayName: session.displayName,
      role: session.role,
      os: session.os,
      webrtcCapable,
    });

    // Send initial authoritative state on connect
    socket.emit('catalog:updated', fileStore.listFiles());
    socket.emit('dropbox:updated', fileStore.getDropboxState());
    if (session.role === 'teacher' || session.role === 'host') {
      socket.emit('submissions:updated', fileStore.listSubmissions());
    }
    broadcastTelemetry();

    // Request disjoint chunk assignment plan + peer swarm map
    socket.on('swarm:request-assignment', (payload: { fileId?: string }, ack) => {
      const fileId = typeof payload?.fileId === 'string' ? payload.fileId : '';
      const record = fileStore.getFileRecord(fileId);
      if (!record) {
        if (typeof ack === 'function') ack({ error: 'Fichier introuvable' });
        return;
      }
      const diag = inspectHostNetwork(port);
      const plan = swarm.assignChunksForPeer(
        session.peerId,
        fileId,
        record.meta.totalChunks,
        record.meta.chunkSize,
        diag.p2pReinforced
      );
      if (typeof ack === 'function') ack({ plan });
    });

    // Announce newly received chunk so other students can fetch it over WebRTC DataChannel
    socket.on('swarm:have-chunk', (payload: { fileId?: string; chunkIndex?: number }) => {
      const fileId = typeof payload?.fileId === 'string' ? payload.fileId : '';
      const chunkIndex = Number(payload?.chunkIndex);
      if (!fileId || !Number.isInteger(chunkIndex) || chunkIndex < 0) return;

      swarm.announceChunk(session.peerId, fileId, chunkIndex);
      socket.to('classroom').emit('swarm:peer-has-chunk', {
        peerId: session.peerId,
        fileId,
        chunkIndex,
      });
      broadcastTelemetry();
    });

    // Report completed P2P chunk transfer between two student browsers
    socket.on(
      'swarm:p2p-chunk-received',
      (payload: { fromPeerId?: string; fileId?: string; chunkIndex?: number; bytes?: number }) => {
        const fromPeerId = typeof payload?.fromPeerId === 'string' ? payload.fromPeerId : '';
        const fileId = typeof payload?.fileId === 'string' ? payload.fileId : '';
        const chunkIndex = Number(payload?.chunkIndex);
        const bytes = Number(payload?.bytes);
        if (!fromPeerId || !fileId || !Number.isInteger(chunkIndex) || !Number.isFinite(bytes) || bytes <= 0) {
          return;
        }
        swarm.recordPeerTransfer({
          fromPeerId,
          toPeerId: session.peerId,
          fileId,
          chunkIndex,
          bytes: Math.min(bytes, 4 * 1024 * 1024),
        });
        broadcastTelemetry();
      }
    );

    // Pure Local WebRTC Signaling Relay (Offer / Answer / ICE Candidate — zero external servers)
    socket.on('webrtc:offer', (payload: { targetPeerId?: string; sdp?: unknown }) => {
      const targetSocketId = payload?.targetPeerId ? socketByPeerId.get(payload.targetPeerId) : undefined;
      if (!targetSocketId) return;
      io.to(targetSocketId).emit('webrtc:offer', {
        fromPeerId: session.peerId,
        sdp: payload.sdp,
      });
    });

    socket.on('webrtc:answer', (payload: { targetPeerId?: string; sdp?: unknown }) => {
      const targetSocketId = payload?.targetPeerId ? socketByPeerId.get(payload.targetPeerId) : undefined;
      if (!targetSocketId) return;
      io.to(targetSocketId).emit('webrtc:answer', {
        fromPeerId: session.peerId,
        sdp: payload.sdp,
      });
    });

    socket.on('webrtc:ice', (payload: { targetPeerId?: string; candidate?: unknown }) => {
      const targetSocketId = payload?.targetPeerId ? socketByPeerId.get(payload.targetPeerId) : undefined;
      if (!targetSocketId) return;
      io.to(targetSocketId).emit('webrtc:ice', {
        fromPeerId: session.peerId,
        candidate: payload.candidate,
      });
    });

    socket.on('disconnect', () => {
      const peerId = peerIdBySocketId.get(socket.id);
      peerIdBySocketId.delete(socket.id);
      if (peerId && socketByPeerId.get(peerId) === socket.id) {
        socketByPeerId.delete(peerId);
        swarm.removePeer(peerId);
        io.to('classroom').emit('swarm:peer-left', { peerId });
        broadcastTelemetry();
      }
    });
  });

  return { app, httpServer, io, authStore, fileStore, swarm };
}
