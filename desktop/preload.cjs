const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('helpdeskDesktop', Object.freeze({
  isDesktop: true,
  platform: process.platform,
  notify: (title, body) => ipcRenderer.invoke('desktop:notify', String(title || ''), String(body || '')),
  openExternal: (url) => ipcRenderer.invoke('desktop:open-external', String(url || '')),
  show: () => ipcRenderer.invoke('desktop:show'),
  quit: () => ipcRenderer.invoke('desktop:quit'),
  getInfo: () => ipcRenderer.invoke('desktop:get-info'),
  readIdentity: () => ipcRenderer.invoke('desktop:read-identity'),
  setServerUrl: (url) => ipcRenderer.invoke('desktop:set-server-url', String(url || '')),
  closeSetup: () => ipcRenderer.invoke('desktop:close-setup'),
}));
