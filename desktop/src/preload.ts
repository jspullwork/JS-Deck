import { contextBridge, ipcRenderer, webUtils } from 'electron';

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
  /** Opens a picture for the phone background; resolves to a JPEG data URL or null. */
  pickBackground: () => ipcRenderer.invoke('dialog:background'),
  /** Phone background from the clipboard (copied picture or picture file); null if none. */
  pasteBackground: () => ipcRenderer.invoke('clipboard:background'),
  /** Opens a file picker; resolves to { target, title, image? } or null. */
  pickTarget: () => ipcRenderer.invoke('dialog:target'),
  /** Local path of a File from a drag & drop event (File.path no longer exists in Electron). */
  pathForFile: (file: File) => webUtils.getPathForFile(file),
  describeFile: (path: string) => ipcRenderer.invoke('file:describe', path),
  describeUrl: (url: string) => ipcRenderer.invoke('url:describe', url),
  setOpenAtLogin: (enabled: boolean) => ipcRenderer.invoke('settings:openAtLogin', enabled),
  setPhoneScreenTimeout: (minutes: number) => ipcRenderer.invoke('settings:phoneScreenTimeout', minutes),
  /** Save dialog → writes the profile; resolves to the file path or null. */
  exportProfile: () => ipcRenderer.invoke('profile:export'),
  /** Open dialog → replaces the profile; resolves to the profile name or null. */
  importProfile: () => ipcRenderer.invoke('profile:import'),
  testAction: (action: unknown) => ipcRenderer.invoke('action:test', action),
  readClipboard: () => ipcRenderer.invoke('clipboard:read'),
  writeClipboard: (text: string) => ipcRenderer.invoke('clipboard:write', text),
});
