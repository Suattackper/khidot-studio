const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('studio', {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveKey: key => ipcRenderer.invoke('settings:set-key', key),
  saveOutputDir: dir => ipcRenderer.invoke('settings:set-output', dir),
  pickVideo: () => ipcRenderer.invoke('video:pick'),
  previewVideo: options => ipcRenderer.invoke('video:preview', options),
  pickOutputDir: () => ipcRenderer.invoke('folder:choose-output'),
  transcribe: options => ipcRenderer.invoke('job:transcribe', options),
  runJob: options => ipcRenderer.invoke('job:run', options),
  translate: payload => ipcRenderer.invoke('job:translate', payload),
  exportVideo: payload => ipcRenderer.invoke('job:export', payload),
  openFolder: folder => ipcRenderer.invoke('folder:open', folder),
  onProgress: callback => ipcRenderer.on('job:progress', (_event, value) => callback(value)),
  onSegments: callback => ipcRenderer.on('job:segments', (_event, value) => callback(value))
});
