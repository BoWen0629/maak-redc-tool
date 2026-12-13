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
  saveSetup: (value) => ipcRenderer.invoke('desktop:save-setup', {
    role: String((value && value.role) || ''),
    serverUrl: String((value && value.serverUrl) || ''),
  }),
  setServerUrl: (url) => ipcRenderer.invoke('desktop:set-server-url', String(url || '')),
  closeSetup: () => ipcRenderer.invoke('desktop:close-setup'),
  retry: () => ipcRenderer.invoke('desktop:retry-load'),
  brandLoad: () => ipcRenderer.invoke('desktop:brand-load'),
  brandPickLogo: () => ipcRenderer.invoke('desktop:brand-pick-logo'),
  brandSave: (draft) => ipcRenderer.invoke('desktop:brand-save', draft),
  brandExport: (draft) => ipcRenderer.invoke('desktop:brand-export', draft),
  brandClose: () => ipcRenderer.invoke('desktop:brand-close'),
  brandExit: () => ipcRenderer.invoke('desktop:brand-exit'),
}));
