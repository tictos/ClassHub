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
  const { app, httpServer } = createHubServer(PORT);

  // Serve public assets (manifest.webmanifest, sw.js, icons) in both dev and prod
  const publicDir = path.resolve(__dirname, 'public');
  if (fs.existsSync(publicDir)) {
    app.use(express.static(publicDir));
  }

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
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
    console.log(`[ClassMesh P2P] Adresse LAN détectée : ${diag.hubUrl} (${diag.headline})`);
  });
}

bootstrap().catch((err) => {
  console.error('[ClassMesh P2P] Échec du démarrage du Hub:', err);
  process.exit(1);
});
