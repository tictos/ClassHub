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
import {
  FileStore,
  MAX_SINGLE_FILE_BYTES,
  sanitizeDownloadFilename,
} from './fileStore.ts';
import { HotspotManager } from './hotspotManager.ts';
import { inspectHostNetwork, resolveShareableBaseUrl } from './networkDiagnostic.ts';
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
  hotspotManager: HotspotManager;
}

export function createHubServer(port: number): HubInstance {
  const app = express();
  const httpServer = http.createServer(app);
  // Allow multi-gigabyte local LAN uploads and downloads (5 Go, 7 Go, 20 Go+) without Node's 5-min request timeout
  httpServer.requestTimeout = 0;
  httpServer.headersTimeout = 60_000;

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
  const hotspotManager = new HotspotManager();

  // Public read-only lobby namespace so waiting devices see instantaneously if a Hub Host is active, open-access, or free
  const lobbyIo = io.of('/lobby');
  let hostDisconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let selectedHostIp: string | undefined = undefined;

  function getHubLockPayload() {
    return authStore.getHostLockStatus(fileStore.listFiles().length);
  }

  function broadcastHubLock(): void {
    lobbyIo.emit('hub:lock-changed', getHubLockPayload());
  }

  function releaseActiveHostAndCleanup(hostPeerId: string, reason: string): boolean {
    if (hostDisconnectTimer) {
      clearTimeout(hostDisconnectTimer);
      hostDisconnectTimer = null;
    }
    const released = authStore.releaseHostSession(hostPeerId);
    if (!released) return false;

    selectedHostIp = undefined;
    // Security guarantee: wipe temporary shared files from the ended Hub session & stop any app-started hotspot
    fileStore.purgeSession();
    swarm.resetSessionStats();
    void hotspotManager.stopAppHotspot();
    io.to('classroom').emit('hub:ended', { reason, endedAt: new Date().toISOString() });
    io.in('classroom').disconnectSockets(true);
    broadcastHubLock();
    return true;
  }

  lobbyIo.on('connection', (socket) => {
    socket.emit('hub:lock-changed', getHubLockPayload());
  });

  const incomingDir = fileStore.incomingDir;
  fs.mkdirSync(incomingDir, { recursive: true });

  const uploadResource = multer({
    dest: incomingDir,
    limits: {
      fileSize: MAX_SINGLE_FILE_BYTES, // Up to 50 Go per file (bounded by real disk space)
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
    const telemetry = swarm.getTelemetry(
      fileStore.getDiskUsedBytes(),
      fileStore.getEffectiveStorageLimitBytes()
    );
    io.to('classroom').emit('swarm:telemetry', telemetry);
  }

  function broadcastCatalog(): void {
    io.to('classroom').emit('catalog:updated', fileStore.listFiles());
    broadcastHubLock();
  }

  function broadcastDropbox(): void {
    io.to('classroom').emit('dropbox:updated', fileStore.getDropboxState());
    io.to('teachers').emit('submissions:updated', fileStore.listSubmissions());
  }

  async function buildHostQrDataUrl(originHint?: string): Promise<{ qrDataUrl: string; joinUrl: string }> {
    const diag = inspectHostNetwork(port);
    const { classPin } = authStore.getPins();
    const baseUrl = resolveShareableBaseUrl(diag, originHint, selectedHostIp);
    const joinUrl = authStore.isOpenAccess()
      ? `${baseUrl}/?join=auto`
      : `${baseUrl}/?join=1&pin=${encodeURIComponent(classPin)}`;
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

  // --- Public Hub Status (non-sensitive network diagnostic & host lock status) ---
  app.get('/api/hub/status', (_req, res) => {
    const diagnostic = inspectHostNetwork(port);
    const telemetry = swarm.getTelemetry(
      fileStore.getDiskUsedBytes(),
      fileStore.getEffectiveStorageLimitBytes()
    );
    res.json({
      diagnostic,
      hubLock: getHubLockPayload(),
      filesCount: fileStore.listFiles().length,
      peersCount: telemetry.totalPeers,
      dropboxOpen: fileStore.getDropboxState().isOpen,
    });
  });

  // --- Host Claim (exclusive single active Host lock — anyone can host, never 2 at once) ---
  app.post('/api/host/claim', async (req, res) => {
    try {
      const displayName =
        typeof req.body?.displayName === 'string' ? req.body.displayName : 'Hub Classe Principal';
      const osRaw = typeof req.body?.os === 'string' ? (req.body.os as TargetOS) : 'windows';
      const safeOs: TargetOS = VALID_OS.has(osRaw) ? osRaw : 'windows';
      const originHint = typeof req.body?.originHint === 'string' ? req.body.originHint : undefined;
      const openAccess = typeof req.body?.openAccess === 'boolean' ? req.body.openAccess : true;

      const claim = authStore.claimHostSession(displayName, safeOs, openAccess);
      if (!claim.ok) {
        res.status(409).json({
          error: `Un Hub est déjà hébergé par « ${claim.activeHostName} ». Un seul appareil peut héberger le réseau à la fois.`,
          hubLock: getHubLockPayload(),
        });
        return;
      }

      if (hostDisconnectTimer) {
        clearTimeout(hostDisconnectTimer);
        hostDisconnectTimer = null;
      }

      const session = claim.session;
      const pins = authStore.getPins();
      // Start standalone offline Hotspot FIRST so any newly created AP IP (192.168.137.1 / 10.42.0.1 / 192.168.2.1)
      // is immediately detected and encoded into diagnostic.hubUrl and the QR Code!
      const initialDiag = inspectHostNetwork(port);
      const hotspot = await hotspotManager.autoShareOnHostStart(initialDiag);
      const diagnostic = inspectHostNetwork(port);
      const qrBundle = await buildHostQrDataUrl(originHint);
      const hubLock = getHubLockPayload();
      broadcastHubLock();

      res.json({
        session: {
          role: session.role,
          token: session.token,
          peerId: session.peerId,
          displayName: session.displayName,
          os: session.os,
          classPin: pins.classPin,
          teacherPin: pins.teacherPin,
          qrDataUrl: qrBundle.qrDataUrl,
        },
        joinUrl: qrBundle.joinUrl,
        diagnostic,
        hotspot,
        hubLock,
        files: fileStore.listFiles(),
        dropbox: fileStore.getDropboxState(),
        telemetry: swarm.getTelemetry(
          fileStore.getDiskUsedBytes(),
          fileStore.getEffectiveStorageLimitBytes()
        ),
      });
    } catch (error) {
      console.error('[ClassMesh] /api/host/claim error:', error);
      res.status(500).json({ error: 'Impossible de démarrer la session Hôte.' });
    }
  });

  // --- Host Release (frees the Hub so another person on the network can host) ---
  app.post('/api/host/release', requireRoles('host'), (req, res) => {
    const peerId = req.meshSession?.peerId;
    if (!peerId) {
      res.status(401).json({ error: 'Session Hôte introuvable.' });
      return;
    }
    releaseActiveHostAndCleanup(
      peerId,
      'L’Hôte a fermé et libéré le Hub. Un autre appareil peut maintenant héberger la session.'
    );
    res.json({
      ok: true,
      hubLock: getHubLockPayload(),
    });
  });

  // --- Host: Toggle Automatic Open Network Access vs PIN-Protected Student Access ---
  app.post('/api/host/access-mode', requireRoles('host'), async (req, res) => {
    try {
      const openAccess = Boolean(req.body?.openAccess);
      const originHint = typeof req.body?.originHint === 'string' ? req.body.originHint : undefined;
      authStore.setOpenAccess(openAccess);
      const { qrDataUrl, joinUrl } = await buildHostQrDataUrl(originHint);
      const hubLock = getHubLockPayload();
      broadcastHubLock();
      res.json({
        openAccess,
        qrDataUrl,
        joinUrl,
        hubLock,
      });
    } catch {
      res.status(500).json({ error: 'Impossible de modifier le mode d’accès du Hub.' });
    }
  });

  // --- Host: Retry Automatic OS Hotspot Activation / Refresh Status ---
  app.post('/api/host/hotspot/refresh', requireRoles('host'), async (req, res) => {
    try {
      const originHint = typeof req.body?.originHint === 'string' ? req.body.originHint : undefined;
      const initialDiag = inspectHostNetwork(port);
      const hotspot = await hotspotManager.autoShareOnHostStart(initialDiag);
      const diagnostic = inspectHostNetwork(port);
      const qrBundle = await buildHostQrDataUrl(originHint);
      res.json({
        hotspot,
        diagnostic,
        qrDataUrl: qrBundle.qrDataUrl,
        joinUrl: qrBundle.joinUrl,
      });
    } catch {
      res.status(500).json({ error: 'Impossible d’actualiser le partage Hotspot.' });
    }
  });

  // --- Host: Open Native OS Hotspot / Internet Sharing Settings (1-click helper for macOS/Windows/Linux) ---
  app.post('/api/host/hotspot/open-os-settings', requireRoles('host'), async (_req, res) => {
    const result = await hotspotManager.openOsHotspotSettings();
    res.status(result.ok ? 200 : 400).json(result);
  });

  // --- Host: Refresh Detected Network Interfaces & Optionally Pick Active LAN IP for QR Code ---
  app.post('/api/host/network/refresh', requireRoles('host'), async (req, res) => {
    try {
      const originHint = typeof req.body?.originHint === 'string' ? req.body.originHint : undefined;
      const preferredIpRaw =
        typeof req.body?.preferredIp === 'string' ? req.body.preferredIp.trim() : undefined;
      const diagnostic = inspectHostNetwork(port);

      if (preferredIpRaw) {
        const matched = diagnostic.interfaces.some((iface) => iface.address === preferredIpRaw);
        selectedHostIp = matched ? preferredIpRaw : undefined;
      } else if (
        selectedHostIp &&
        !diagnostic.interfaces.some((iface) => iface.address === selectedHostIp)
      ) {
        selectedHostIp = undefined;
      }

      const qrBundle = await buildHostQrDataUrl(originHint);
      const hotspot = hotspotManager.getState() ?? (await hotspotManager.autoShareOnHostStart(diagnostic));
      res.json({
        diagnostic,
        hotspot,
        selectedIp: selectedHostIp ?? diagnostic.primaryIp,
        qrDataUrl: qrBundle.qrDataUrl,
        joinUrl: qrBundle.joinUrl,
      });
    } catch {
      res.status(500).json({ error: 'Impossible d’actualiser les interfaces réseau.' });
    }
  });

  // --- Host: Generate Wi-Fi QR Code in Memory (for macOS / Pocket Router / Custom Hotspot) ---
  app.post('/api/host/hotspot/wifi-qr', requireRoles('host'), async (req, res) => {
    try {
      const ssid = typeof req.body?.ssid === 'string' ? req.body.ssid.trim() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      if (!ssid) {
        res.status(400).json({ error: 'Veuillez indiquer le nom du réseau Wi-Fi (SSID).' });
        return;
      }
      const hotspot = await hotspotManager.setManualWifiQr(ssid, password);
      res.json({ hotspot });
    } catch {
      res.status(500).json({ error: 'Impossible de générer le QR Code Wi-Fi.' });
    }
  });

  // --- Instant Open-Access Student Join (No PIN required while Host has automatic sharing enabled) ---
  app.post('/api/auth/join-open', (req, res) => {
    const displayName = typeof req.body?.displayName === 'string' ? req.body.displayName : '';
    const osRaw = typeof req.body?.os === 'string' ? (req.body.os as TargetOS) : 'all';
    const safeOs: TargetOS = VALID_OS.has(osRaw) ? osRaw : 'all';

    const authResult = authStore.authenticateOpenAccess(displayName, safeOs);
    if (!authResult.ok) {
      if (authResult.reason === 'no_host') {
        res.status(409).json({
          error: 'Aucun Hub n’est actuellement actif. Un appareil doit d’abord cliquer sur « Héberger le Hub (PC) ».',
        });
        return;
      }
      res.status(403).json({
        error: 'L’Hôte a activé la protection par code PIN. Saisissez le PIN Classe pour rejoindre.',
      });
      return;
    }

    const session = authResult.session;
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
      telemetry: swarm.getTelemetry(
        fileStore.getDiskUsedBytes(),
        fileStore.getEffectiveStorageLimitBytes()
      ),
    });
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

    const authResult = authStore.authenticateWithPin(pin, displayName, safeOs);
    if (!authResult.ok) {
      if (authResult.reason === 'no_host') {
        res.status(409).json({
          error: 'Aucun Hub n’est actuellement actif. Un appareil doit d’abord cliquer sur « Héberger le Hub (PC) ».',
        });
        return;
      }
      res.status(401).json({ error: 'Code PIN invalide. Vérifiez le PIN affiché au vidéoprojecteur.' });
      return;
    }

    const session = authResult.session;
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
      telemetry: swarm.getTelemetry(
        fileStore.getDiskUsedBytes(),
        fileStore.getEffectiveStorageLimitBytes()
      ),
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
      telemetry: swarm.getTelemetry(
        fileStore.getDiskUsedBytes(),
        fileStore.getEffectiveStorageLimitBytes()
      ),
    });
  });

  // --- Files Catalog ---
  app.get('/api/files', requireRoles('host', 'teacher', 'student'), (_req, res) => {
    res.json({ files: fileStore.listFiles() });
  });

  // --- Teacher / Host: Chunked Streaming Upload for Multi-GB Files (5 Go, 7 Go, 20 Go+) ---
  app.post('/api/files/upload/init', requireRoles('host', 'teacher'), (req, res) => {
    const originalName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const size = Number(req.body?.size);
    const mimeType =
      typeof req.body?.mimeType === 'string' ? req.body.mimeType : 'application/octet-stream';
    const targetOsRaw = typeof req.body?.targetOs === 'string' ? (req.body.targetOs as TargetOS) : 'all';
    const categoryRaw =
      typeof req.body?.category === 'string' ? (req.body.category as ResourceCategory) : 'course';

    if (!originalName) {
      res.status(400).json({ error: 'Nom de fichier manquant.' });
      return;
    }

    const targetOs: TargetOS = VALID_OS.has(targetOsRaw) ? targetOsRaw : 'all';
    const category: ResourceCategory = VALID_CATEGORIES.has(categoryRaw) ? categoryRaw : 'course';

    const init = fileStore.initChunkedUpload({
      ownerPeerId: req.meshSession!.peerId,
      originalName,
      size,
      mimeType,
      category,
      targetOs,
      uploadedBy: req.meshSession?.displayName ?? 'Hôte',
    });

    if (!init.ok) {
      res.status(init.status).json({ error: init.error });
      return;
    }

    res.status(201).json({
      uploadId: init.uploadId,
      chunkSize: init.chunkSize,
    });
  });

  app.put(
    '/api/files/upload/:uploadId/chunk',
    requireRoles('host', 'teacher'),
    express.raw({ type: 'application/octet-stream', limit: '32mb' }),
    async (req, res) => {
      const uploadId = String(req.params.uploadId || '');
      const offsetHeader = req.headers['x-upload-offset'];
      const offset = Number(Array.isArray(offsetHeader) ? offsetHeader[0] : offsetHeader);
      const body = req.body;

      if (!Buffer.isBuffer(body)) {
        res.status(400).json({ error: 'Bloc binaire invalide.' });
        return;
      }

      const result = await fileStore.appendUploadChunk(
        uploadId,
        req.meshSession!.peerId,
        offset,
        body
      );
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }

      res.json({ ok: true, receivedBytes: result.receivedBytes });
    }
  );

  app.post('/api/files/upload/:uploadId/complete', requireRoles('host', 'teacher'), (req, res) => {
    const uploadId = String(req.params.uploadId || '');
    const result = fileStore.completeChunkedUpload(uploadId, req.meshSession!.peerId);
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    broadcastCatalog();
    broadcastTelemetry();
    res.status(201).json({ file: result.meta });
  });

  app.delete('/api/files/upload/:uploadId', requireRoles('host', 'teacher'), (req, res) => {
    const uploadId = String(req.params.uploadId || '');
    fileStore.abortChunkedUpload(uploadId, req.meshSession!.peerId);
    res.json({ ok: true });
  });

  // --- Teacher / Host: Direct Single-POST Upload (Small/Medium Files) ---
  app.post('/api/files', requireRoles('host', 'teacher'), (req, res) => {
    uploadResource.single('file')(req, res, (uploadErr) => {
      if (uploadErr) {
        if (uploadErr instanceof multer.MulterError) {
          if (uploadErr.code === 'LIMIT_FILE_SIZE') {
            res.status(413).json({
              error: 'Fichier trop volumineux pour la limite configurée du Hub.',
            });
            return;
          }
          res.status(400).json({ error: `Erreur de transfert (${uploadErr.code}).` });
          return;
        }
        res.status(500).json({ error: 'Erreur lors de la réception du fichier sur le Hub.' });
        return;
      }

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

        const capacity = fileStore.checkStorageCapacity(uploaded.size);
        if (!capacity.ok) {
          fs.unlinkSync(uploaded.path);
          res.status(capacity.status).json({ error: capacity.error });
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
    });
  });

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
      res.on('close', () => stream.destroy());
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
    res.on('close', () => stream.destroy());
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

    // If the active Host reconnected within the grace window, cancel auto-release
    if (session.role === 'host' && hostDisconnectTimer) {
      clearTimeout(hostDisconnectTimer);
      hostDisconnectTimer = null;
    }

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

        // Auto-release exclusive Host lock if the Host disconnects and does not return within 15s
        const activeHost = authStore.getActiveHost();
        if (activeHost && activeHost.peerId === peerId) {
          if (hostDisconnectTimer) clearTimeout(hostDisconnectTimer);
          hostDisconnectTimer = setTimeout(() => {
            if (!socketByPeerId.has(peerId)) {
              releaseActiveHostAndCleanup(
                peerId,
                'L’Hôte s’est déconnecté. Le Hub a été libéré automatiquement.'
              );
            }
          }, 15_000);
        }
      }
    });
  });

  return { app, httpServer, io, authStore, fileStore, swarm, hotspotManager };
}
