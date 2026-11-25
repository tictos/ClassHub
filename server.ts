import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHubServer } from './server/hubServer.ts';
import { inspectHostNetwork } from './server/networkDiagnostic.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number.parseInt(process.env.PORT || '3000', 10);
const IS_PROD = process.env.NODE_ENV === 'production';

async function bootstrap() {
  const { app, httpServer, hotspotManager } = createHubServer(PORT);

  const cleanupAndExit = () => {
    void hotspotManager.stopAppHotspot().finally(() => {
      process.exit(0);
    });
  };
  process.once('SIGINT', cleanupAndExit);
  process.once('SIGTERM', cleanupAndExit);

  // Serve public assets (manifest.webmanifest, sw.js, icons) in both dev and prod
  const publicDir = path.resolve(__dirname, 'public');
  if (fs.existsSync(publicDir)) {
    app.use(express.static(publicDir));
  }

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        host: '0.0.0.0',
        allowedHosts: true,
        hmr: process.env.DISABLE_HMR !== 'true',
        ws: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    const diag = inspectHostNetwork(PORT);
    console.log(`[ClassMesh P2P] Hub actif sur http://0.0.0.0:${PORT}`);
    if (diag.hasReachableLan) {
      console.log(`[ClassMesh P2P] Adresse principale pour les élèves : ${diag.hubUrl} (${diag.headline})`);
      for (const iface of diag.interfaces) {
        console.log(`  - ${iface.name} (${iface.kind}): http://${iface.address}:${PORT}`);
      }
    } else {
      console.warn(
        '[ClassMesh P2P] Aucun réseau Wi-Fi/LAN actif détecté (127.0.0.1 uniquement). Connectez cet ordinateur à un Wi-Fi / Hotspot de téléphone (même sans internet) ou activez un Point d’accès pour que les autres appareils puissent se connecter.'
      );
    }
  });
}

bootstrap().catch((err) => {
  console.error('[ClassMesh P2P] Échec du démarrage du Hub:', err);
  process.exit(1);
});
