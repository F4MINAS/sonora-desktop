/**
 * The mini player's only bridge to the shell: it receives the playback state
 * and sends back the same three commands the tray has, plus "open Sonora" and
 * "close". The page has no Node and no Electron.
 */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("sonoraMini", {
  platform: process.platform,
  onState: (listener) => {
    if (typeof listener !== "function") return () => {};
    const wrapped = (_event, state) => listener(state);
    ipcRenderer.on("sonora:mini-state", wrapped);
    ipcRenderer.send("sonora:mini-ready");
    return () => ipcRenderer.removeListener("sonora:mini-state", wrapped);
  },
  command: (command) => {
    if (
      command === "toggle" ||
      command === "next" ||
      command === "prev" ||
      command === "like" ||
      command === "queue"
    ) {
      ipcRenderer.send("sonora:mini-command", command);
    }
  },
  /** The widget's sliders: seek (seconds) and volume (0-100). */
  control: (kind, value) => {
    if ((kind === "seek" || kind === "volume") && Number.isFinite(value)) {
      ipcRenderer.send("sonora:mini-control", { kind, value });
    }
  },
  showMain: () => ipcRenderer.send("sonora:mini-show-main"),
  close: () => ipcRenderer.send("sonora:mini-close"),
  resize: (size) => ipcRenderer.send("sonora:mini-resize", size),
  resizeEnd: (size) => ipcRenderer.send("sonora:mini-resize-end", size),
});
