import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('jsdeck', {
  getState: () => ipcRenderer.invoke('state:get'),
  onState: (cb: (state: unknown) => void) => {
    ipcRenderer.on('state', (_e, state) => cb(state));
  },
  saveProfile: (profile: unknown) => ipcRenderer.invoke('profile:save', profile),
  renameServer: (name: string) => ipcRenderer.invoke('server:rename', name),
  revokeDevice: (deviceId: string) => ipcRenderer.invoke('device:revoke', deviceId),
  rotatePairing: () => ipcRenderer.invoke('pairing:rotate'),
  pickImage: () => ipcRenderer.invoke('dialog:image'),
  pickTarget: () => ipcRenderer.invoke('dialog:target'),
  testAction: (action: unknown) => ipcRenderer.invoke('action:test', action),
});
