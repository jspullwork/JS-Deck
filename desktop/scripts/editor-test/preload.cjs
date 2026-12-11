// Stand-in for src/preload.ts: the editor talks to the test runner instead of the real app.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const noop = async () => null;
contextBridge.exposeInMainWorld('jsdeck', {
  getState: () => ipcRenderer.invoke('state:get'),
  onState: () => {},
  saveProfile: (p) => ipcRenderer.invoke('profile:save', p),
  pathForFile: (f) => webUtils.getPathForFile(f),
  describeFile: async (p) => ({ target: p, title: 'FILE' }),
  readClipboard: async () => '',
  writeClipboard: noop,
  renameServer: noop, revokeDevice: noop, rotatePairing: noop, pickImage: noop, pickBackground: noop,
  pickTarget: noop, describeUrl: noop, setOpenAtLogin: noop, setPhoneScreenTimeout: noop,
  exportProfile: noop, importProfile: noop, testAction: noop,
});
