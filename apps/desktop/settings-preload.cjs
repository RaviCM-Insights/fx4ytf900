const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("assistantDesktop", {
  getKeyStatus: () => ipcRenderer.invoke("desktop:key-status"),
  saveProviderKeys: (value) => ipcRenderer.invoke("desktop:save-provider-keys", value),
  clearKey: () => ipcRenderer.invoke("desktop:clear-key"),
});
