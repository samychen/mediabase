import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('xmediaDesktop', {
  isDesktop: true,
  platform: process.platform,
  getInfo: () => ipcRenderer.invoke('xmedia:get-info'),
  pickFiles: (options) => ipcRenderer.invoke('xmedia:pick-files', options),
  pickDirectory: (options) => ipcRenderer.invoke('xmedia:pick-directory', options),
  openDataDir: () => ipcRenderer.invoke('xmedia:open-data-dir'),
});
