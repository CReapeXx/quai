const { contextBridge, ipcRenderer } = require('electron');

const call = async (name, ...args) => {
  const r = await ipcRenderer.invoke(name, ...args);
  if (!r.ok) throw new Error(r.error);
  return r.data;
};

contextBridge.exposeInMainWorld('quai', {
  call,
  pull: (ref) => ipcRenderer.invoke('pull', ref),
  onPullProgress: (cb) => ipcRenderer.on('pull-progress', (_e, d) => cb(d)),
  compose: (project, action) => ipcRenderer.invoke('compose', project, action),
  onComposeOutput: (cb) => ipcRenderer.on('compose-output', (_e, d) => cb(d)),
  openFolder: (dir) => ipcRenderer.invoke('openFolder', dir),
  onDockerEvent: (cb) => ipcRenderer.on('docker-event', (_e, d) => cb(d)),
  onEngineLive: (cb) => ipcRenderer.on('engine-live', (_e, d) => cb(d)),
  onOpenProject: (cb) => ipcRenderer.on('open-project', (_e, d) => cb(d)),
  onAccessPending: (cb) => ipcRenderer.on('access-pending', (_e, d) => cb(d)),
  onLocked: (cb) => ipcRenderer.on('locked', (_e, d) => cb(d)),
  onJournal: (cb) => ipcRenderer.on('journal', (_e, d) => cb(d)),
  onUpdateProgress: (cb) => ipcRenderer.on('update-progress', (_e, d) => cb(d)),
});
