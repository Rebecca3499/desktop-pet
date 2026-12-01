const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("desktopPetAnimationPreview", {
  getCatalog: () => ipcRenderer.invoke("get-animation-preview"),
});
