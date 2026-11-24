const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('classMeshDesktop', {
  isElectron: true,
  platform: process.platform,
});
