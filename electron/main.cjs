/**
 * ClassMesh P2P — Electron Main Process (macOS Apple Silicon & Intel / Windows x64 & ARM64 / Linux)
 * Lance le serveur Hub local Express + Socket.io directement dans le processus Electron (100 % autonome, hors-ligne, sans Node.js externe).
 */
const { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { resolveUniqueDownloadPath } = require('./downloadPath.cjs');

const DEFAULT_PORT = Number.parseInt(process.env.PORT || '3000', 10);
let mainWindow = null;
let serverHandle = null;

const THEME_PREF_FILE = 'theme-pref.json';

function readSavedTheme() {
  try {
    const file = path.join(app.getPath('userData'), THEME_PREF_FILE);
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed?.theme === 'dark' || parsed?.theme === 'light') {
        return parsed.theme;
      }
    }
  } catch {
    // Ignore read error
  }
  return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
}

function saveThemePref(theme) {
  try {
    const dir = app.getPath('userData');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, THEME_PREF_FILE), JSON.stringify({ theme }), 'utf8');
  } catch {
    // Ignore write error
  }
}

let currentTheme = 'light';

function applyWindowTheme(mode) {
  const normalized = mode === 'dark' ? 'dark' : 'light';
  currentTheme = normalized;
  saveThemePref(normalized);
  nativeTheme.themeSource = normalized;

  const isDark = normalized === 'dark';
  const bg = isDark ? '#020617' : '#F8FAFC';
  const fg = isDark ? '#F8FAFC' : '#0F172A';

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setBackgroundColor(bg);
    if (process.platform === 'win32' && typeof mainWindow.setTitleBarOverlay === 'function') {
      try {
        mainWindow.setTitleBarOverlay({
          color: bg,
          symbolColor: fg,
          height: 36,
        });
      } catch {
        // Ignore if overlay not supported on legacy Windows build
      }
    }
  }
}

function resolveWindowIcon() {
  const appRoot = app.getAppPath();
  if (process.platform === 'win32') {
    const candidates = [
      path.join(process.resourcesPath || '', 'icon.ico'),
      path.join(appRoot, 'build', 'icon.ico'),
    ];
    for (const candidate of candidates) {
      if (candidate && fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return path.join(appRoot, 'public', 'pwa-512x512.png');
}

async function startLocalHubServer() {
  const appRoot = app.getAppPath();
  const serverBundlePath = path.join(appRoot, 'dist-server', 'electron-server.cjs');
  const distDir = path.join(appRoot, 'dist');
  const publicDir = path.join(appRoot, 'public');
  const storageDir = path.join(app.getPath('temp'), 'classmesh-p2p-session');

  const { startEmbeddedHubServer } = require(serverBundlePath);
  serverHandle = await startEmbeddedHubServer({
    port: DEFAULT_PORT,
    distDir,
    publicDir,
    storageDir,
  });
  return serverHandle;
}

function attachDirectDownloads(win) {
  const dlSession = win.webContents.session;
  if (dlSession.__classmeshDirectDownloadsAttached) return;
  dlSession.__classmeshDirectDownloadsAttached = true;

  dlSession.on('will-download', (_event, item) => {
    try {
      const downloadsDir = app.getPath('downloads');
      fs.mkdirSync(downloadsDir, { recursive: true });
      const targetPath = resolveUniqueDownloadPath(downloadsDir, item.getFilename());
      item.setSavePath(targetPath);
    } catch {
      // Fallback to Electron default behavior if Downloads folder is inaccessible
    }
  });
}

function createWindow(port) {
  currentTheme = readSavedTheme();
  nativeTheme.themeSource = currentTheme;
  const isDark = currentTheme === 'dark';
  const bg = isDark ? '#020617' : '#F8FAFC';
  const fg = isDark ? '#F8FAFC' : '#0F172A';

  const windowOptions = {
    width: 1360,
    height: 860,
    minWidth: 360,
    minHeight: 580,
    title: 'ClassMesh P2P — Hub Local Hors-Ligne',
    icon: resolveWindowIcon(),
    backgroundColor: bg,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  };

  if (process.platform === 'win32') {
    windowOptions.titleBarStyle = 'hidden';
    windowOptions.titleBarOverlay = {
      color: bg,
      symbolColor: fg,
      height: 36,
    };
  }

  mainWindow = new BrowserWindow(windowOptions);
  mainWindow.setMenuBarVisibility(false);
  attachDirectDownloads(mainWindow);

  const targetUrl = `http://127.0.0.1:${port}/?role=host`;
  mainWindow.loadURL(targetUrl);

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

ipcMain.on('classmesh:set-theme', (_event, mode) => {
  applyWindowTheme(mode);
});

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  try {
    const handle = await startLocalHubServer();
    createWindow(handle.port);
  } catch (err) {
    dialog.showErrorBox(
      'ClassMesh P2P — Erreur de démarrage',
      `Impossible de démarrer le serveur local hors-ligne : ${err instanceof Error ? err.message : String(err)}`
    );
    app.quit();
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && serverHandle) {
      createWindow(serverHandle.port);
    }
  });
});

let isQuitting = false;
app.on('before-quit', (event) => {
  if (serverHandle && !isQuitting) {
    event.preventDefault();
    isQuitting = true;
    const handle = serverHandle;
    serverHandle = null;
    handle
      .close()
      .catch(() => undefined)
      .finally(() => {
        app.quit();
      });
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
