import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createHubServer } from './hubServer.ts';
import { inspectHostNetwork } from './networkDiagnostic.ts';

export interface EmbeddedHubOptions {
  port?: number;
  distDir: string;
  publicDir?: string;
  storageDir?: string;
}

export interface EmbeddedHubHandle {
  port: number;
  url: string;
  close: () => Promise<void>;
}

/**
 * Self-contained production Hub server entry point bundled by esbuild into
 * `dist-server/electron-server.cjs` and executed directly inside Electron's
 * Node.js main process (zero external Node/npm/tsx required, 100% offline).
 */
export async function startEmbeddedHubServer(
  options: EmbeddedHubOptions
): Promise<EmbeddedHubHandle> {
  if (options.storageDir) {
    process.env.CLASSMESH_STORAGE_DIR = options.storageDir;
  }

  const desiredPort = options.port ?? Number.parseInt(process.env.PORT || '3000', 10);
  const { app, httpServer, io, fileStore, hotspotManager } = createHubServer(desiredPort);

  if (options.publicDir && fs.existsSync(options.publicDir)) {
    app.use(express.static(options.publicDir));
  }

  if (fs.existsSync(options.distDir)) {
    app.use(express.static(options.distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(options.distDir, 'index.html'));
    });
  }

  const actualPort = await new Promise<number>((resolve, reject) => {
    const onListen = () => {
      httpServer.off('error', onError);
      const addr = httpServer.address();
      resolve(addr && typeof addr === 'object' ? addr.port : desiredPort);
    };
    const onError = (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE' && desiredPort !== 0) {
        // Retry on an available port if 3000 is already occupied
        httpServer.listen(0, '0.0.0.0');
        return;
      }
      httpServer.off('listening', onListen);
      reject(err);
    };
    httpServer.once('listening', onListen);
    httpServer.on('error', onError);
    httpServer.listen(desiredPort, '0.0.0.0');
  });

  const diag = inspectHostNetwork(actualPort);
  console.log(`[ClassMesh Desktop] Hub actif sur http://0.0.0.0:${actualPort}`);
  if (diag.hasReachableLan) {
    console.log(`[ClassMesh Desktop] Adresse LAN : ${diag.hubUrl}`);
  }

  return {
    port: actualPort,
    url: `http://127.0.0.1:${actualPort}`,
    close: async () => {
      try {
        await hotspotManager.stopAppHotspot();
      } catch {
        // ignore
      }
      try {
        fileStore.purgeSession();
      } catch {
        // ignore
      }
      io.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}
