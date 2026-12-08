const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('classMeshDesktop', {
  isElectron: true,
  platform: process.platform,
  hasWinTitleBarOverlay: process.platform === 'win32',
  setTheme: (theme) => ipcRenderer.send('classmesh:set-theme', theme),
});
