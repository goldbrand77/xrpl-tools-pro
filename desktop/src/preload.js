// The only bridge between the page and the installer process: a fixed list of commands, no Node in the page.
"use strict";
const { contextBridge, ipcRenderer } = require("electron");

const on = (channel) => (fn) => {
  const listener = (e, data) => fn(data);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld("xt", {
  info: () => ipcRenderer.invoke("xt:info"),
  chooseKey: () => ipcRenderer.invoke("xt:choose-key"),
  connect: (input) => ipcRenderer.invoke("xt:connect", input),
  dns: (domain) => ipcRenderer.invoke("xt:dns", domain),
  install: (input) => ipcRenderer.invoke("xt:install", input),
  open: (url) => ipcRenderer.invoke("xt:open", url),
  help: () => ipcRenderer.invoke("xt:help"),
  onLog: on("xt:log"),
  onEvent: on("xt:event"),
  onFinished: on("xt:finished")
});
