/**
 * The page's one bridge to the shell.
 *
 * It exposes only what the tray needs — the song's words, whether it is
 * playing, and the three buttons — and nothing else. The page still has no Node
 * and no Electron: `contextIsolation` and `sandbox` stay on.
 */
const { contextBridge, ipcRenderer } = require("electron");

const clean = (value, max = 160) => (typeof value === "string" ? value.slice(0, max) : "");
/* A kept song's cover is a data URL: a 512 px JPEG is tens of kilobytes, so it
   gets room the title and artist do not. The shell still checks what it is. */
const COVER_MAX = 1_000_000;
const pic = (value) => {
  if (typeof value !== "string") return "";
  if (/^https:\/\//.test(value)) return value.slice(0, 600);
  if (/^data:image\/(?:jpeg|jpg|png|webp);base64,/.test(value)) return value.slice(0, COVER_MAX);
  return "";
};
const lyricLines = (value) =>
  (Array.isArray(value) ? value : [])
    .slice(0, 180)
    .map((line) => ({ at: Number(line?.at), text: clean(line?.text) }))
    .filter((line) => Number.isFinite(line.at) && line.at >= 0);
const lyricsOf = (value) => {
  if (!value || typeof value !== "object") return null;
  return {
    synced: lyricLines(value.synced),
    plain: clean(value.plain, 6000),
    instrumental: value.instrumental === true,
  };
};
const queueOf = (value) =>
  (Array.isArray(value) ? value : [])
    .slice(0, 24)
    .map((item) => ({
      id: clean(item?.id),
      title: clean(item?.title),
      artist: clean(item?.artist),
      cover: pic(item?.cover),
    }))
    .filter((item) => item.title);
const playlistsOf = (value) =>
  (Array.isArray(value) ? value : [])
    .slice(0, 16)
    .map((item) => ({
      id: clean(item?.id),
      name: clean(item?.name),
      count: Number.isFinite(item?.count) ? Math.max(0, Math.min(99999, Math.round(item.count))) : 0,
      cover: pic(item?.cover),
    }))
    .filter((item) => item.name);

/* The shell's latest window state is kept here, not in the page: a page that
   asks after the window was hidden still has to be told. */
const windowWatchers = new Set();
let windowHidden = false;

ipcRenderer.on("sonora:window", (_event, hidden) => {
  windowHidden = hidden === true;
  for (const watcher of windowWatchers) watcher(windowHidden);
});

/* The page's window bar tightens its left inset in full screen, where macOS
   hides the traffic lights. */
const fullScreenWatchers = new Set();
let fullScreen = false;

ipcRenderer.on("sonora:fullscreen", (_event, value) => {
  fullScreen = value === true;
  for (const watcher of fullScreenWatchers) watcher(fullScreen);
});

/* The desktop widget's sliders: seek and volume, sent by the shell. */
const controlWatchers = new Set();
ipcRenderer.on("sonora:control", (_event, control) => {
  if (!control || (control.kind !== "seek" && control.kind !== "volume") || !Number.isFinite(control.value)) return;
  for (const watcher of controlWatchers) watcher(control);
});

/* Whether the mini player is open, so the page's button can say so. */
const miniWatchers = new Set();
let miniOpenNow = false;
ipcRenderer.on("sonora:mini", (_event, open) => {
  miniOpenNow = open === true;
  for (const watcher of miniWatchers) watcher(miniOpenNow);
});

contextBridge.exposeInMainWorld("sonoraDesktop", {
  /** The small floating player: open it or close it, and follow whether it is open. */
  miniPlayer: {
    toggle: () => ipcRenderer.send("sonora:mini-toggle"),
    onChange: (listener) => {
      if (typeof listener !== "function") return () => {};
      miniWatchers.add(listener);
      listener(miniOpenNow);
      ipcRenderer.send("sonora:mini-ask");
      return () => {
        miniWatchers.delete(listener);
      };
    },
  },

  platform: process.platform,

  /** macOS only: the page draws the window bar. */
  titleBar: process.platform === "darwin" ? "mac" : null,

  /** What the tray says, and whether its player buttons can be pressed. */
  report: (state) =>
    ipcRenderer.send("sonora:state", {
      title: clean(state?.title),
      artist: clean(state?.artist),
      playing: state?.playing === true,
      hasTrack: state?.hasTrack === true,
      fileAudio: state?.fileAudio === true,
      many: state?.many === true,
      cover: pic(state?.cover),
      position: Number.isFinite(state?.position) ? state.position : 0,
      duration: Number.isFinite(state?.duration) ? state.duration : 0,
      volume: Number.isFinite(state?.volume) ? state.volume : 100,
      liked: state?.liked === true,
      lyrics: lyricsOf(state?.lyrics),
      queue: queueOf(state?.queue),
      playlists: playlistsOf(state?.playlists),
    }),

  /** Seek and volume from the desktop widget. Returns its own unsubscribe. */
  onControl: (listener) => {
    if (typeof listener !== "function") return () => {};
    controlWatchers.add(listener);
    return () => {
      controlWatchers.delete(listener);
    };
  },

  /** The menu bar panel picked a queue song or a playlist to play. */
  onPlay: (listener) => {
    if (typeof listener !== "function") return () => {};
    const wrapped = (_event, request) => {
      if (!request || (request.kind !== "queue" && request.kind !== "playlist")) return;
      const id = typeof request.id === "string" ? request.id.slice(0, 80) : "";
      if (id) listener({ kind: request.kind, id });
    };
    ipcRenderer.on("sonora:desktop-play", wrapped);
    return () => ipcRenderer.removeListener("sonora:desktop-play", wrapped);
  },

  /** The tray's Play/Pause, Next and Previous. Returns its own unsubscribe. */
  onCommand: (listener) => {
    if (typeof listener !== "function") return () => {};
    const wrapped = (_event, command) => {
      if (
        command === "toggle" ||
        command === "next" ||
        command === "prev" ||
        command === "like" ||
        command === "queue"
      ) {
        listener(command);
      }
    };
    ipcRenderer.on("sonora:command", wrapped);
    return () => ipcRenderer.removeListener("sonora:command", wrapped);
  },

  /** Whether the window is hidden to the tray or minimised. */
  onWindowHidden: (listener) => {
    if (typeof listener !== "function") return () => {};
    windowWatchers.add(listener);
    // A window hidden before the page asked still says so.
    listener(windowHidden);
    return () => {
      windowWatchers.delete(listener);
    };
  },

  /** Whether the window is in macOS full screen. */
  onFullScreen: (listener) => {
    if (typeof listener !== "function") return () => {};
    fullScreenWatchers.add(listener);
    listener(fullScreen);
    return () => {
      fullScreenWatchers.delete(listener);
    };
  },
});
