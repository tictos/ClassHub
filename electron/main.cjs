/**
 * ClassMesh P2P — Electron Main Process (Windows / macOS / Linux)
 * Démarre le Hub local Express + Socket.io sur le port 3000 et ouvre l'interface Hôte.
 */
const { app, BrowserWindow, shell } = require('electron');
const path = require('path');
const { spawn } = require('child_process');

const PORT = process.env.PORT || '3000';
let mainWindow = null;
let serverProcess = null;

function startLocalHubServer() {
  const isPackaged = app.isPackaged;
  const serverEntry = isPackaged
    ? path.join(process.resourcesPath, 'app.asar.unpacked', 'server.ts')
    : path.join(__dirname, '..', 'server.ts');

  const env = {
    ...process.env,
    NODE_ENV: 'production',
    PORT,
    CLASSMESH_ELECTRON: '1',
    CLASSMESH_STORAGE_DIR: path.join(app.getPath('temp'), 'classmesh-p2p-session'),
  };

  serverProcess = spawn(process.execPath, ['--import', 'tsx', serverEntry], {
    env,
    stdio: 'inherit',
  });

  serverProcess.on('error', (err) => {
    console.error('[ClassMesh Electron] Erreur serveur local:', err);
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 680,
    title: 'ClassMesh P2P — Hub Local',
    backgroundColor: '#0F172A',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const targetUrl = `http://127.0.0.1:${PORT}/?role=host`;
  setTimeout(() => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.loadURL(targetUrl);
    }
  }, 1200);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  startLocalHubServer();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (serverProcess && !serverProcess.killed) {
    serverProcess.kill('SIGTERM');
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  if (serverProcess && !serverProcess.killed) {
    serverProcess.kill('SIGTERM');
  }
});
