/**
 * Sonora's desktop shell.
 *
 * The window is the live site, not a packaged copy of it. YouTube refuses
 * licensed music from origins it does not recognise — the app records that in
 * replica/architecture.md — and the session cookie, the sign-in round trip and
 * every /api call belong to https://sonora.kobaltdev.ltd. Keeping that origin
 * means the whole app works here unchanged, and a deploy reaches the desktop
 * the moment it reaches the browser.
 *
 * The shell adds what a browser tab cannot: its own name and icon, a session
 * that survives restarts, a rule that links leave for the system browser
 * instead of opening tabs nobody asked for, a tray that can pause or skip while
 * the window is away, and updates from the same releases the installers come
 * from.
 */
const fs = require("node:fs");
const path = require("node:path");
const {
  app,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  dialog,
  ipcMain,
  nativeImage,
  powerSaveBlocker,
  screen,
  session,
  shell,
} = require("electron");

const APP_URL = "https://sonora.kobaltdev.ltd";

/**
 * CI cannot click through the app, but it can prove the packaged shell starts
 * and renders. `--smoke-test` shows the bundled offline page — no network, so
 * a deploy cannot fail CI — then exits 0 once the page has painted.
 */
const SMOKE_TEST = process.argv.includes("--smoke-test");

/**
 * Everything the app itself may show in its own window: the site and its API,
 * kobalt's sign-in, and Spotify's consent page. Linking Spotify lands back on
 * the site, so that trip has to happen in this session too.
 */
const APP_HOSTS = new Set([
  "sonora.kobaltdev.ltd",
  "account.kobaltdev.ltd",
  // kobalt can sign people in with Discord, and Spotify linking has its own
  // consent page: both trips have to finish in this session to land back here.
  "discord.com",
  "accounts.spotify.com",
]);

/** The cookie jar and cache this app keeps on disk between launches. */
const PARTITION = "persist:sonora";

/** macOS and the browser agree on this ground colour; the first paint is it. */
const BACKGROUND = "#08090d";

/** How long a picked row waits for the page to load before it is dropped. */
const PENDING_PLAY_WAIT = 30_000;

/** How often a packaged app looks for a new release after launch. */
const UPDATE_INTERVAL = 6 * 60 * 60 * 1000;

/** For Mac copies that cannot replace themselves, where the new dmg lives. */
const RELEASES_URL = "https://github.com/F4MINAS/sonora-desktop/releases";

let mainWindow = null;
let tray = null;
let quitting = false;
let closedWithVideo = false;
let closeHintShown = false;
let blockerId = null;
let visibilityTimer = null;
let windowHidden = null;
let appHidden = false;
let updateTimer = null;
let updater;
let checkingManually = false;
let keepInBackground = true;
let miniWindow = null;
/** The macOS menu bar panel shown when the waveform tray icon is clicked. */
let popoverWindow = null;
/** The panel's last fitted height: compact with nothing open, full when a panel is. */
let popoverHeight = 0;
let popoverBlurTimer = null;
let popoverLastHiddenAt = 0;
/** A row picked while the page was closed or loading: played once the page lists it. */
let pendingPlay = null;
/** The larger "now playing" desktop widget, and whether the listener keeps it on. */
let widgetWindow = null;
let widgetOpen = false;
/** The listener asked for the mini player (tray, menu, or the button in the page). */
let miniOpen = false;
/** Show it by itself while the main window is out of sight and a song is on. */
let miniAuto = false;

/** What the tray shows. The page reports it; the shell never invents a song. */
const playback = {
  title: "",
  artist: "",
  playing: false,
  hasTrack: false,
  fileAudio: false,
  many: false,
  /** For the mini player: the cover, and where the song was at `at`. */
  cover: "",
  position: 0,
  duration: 0,
  volume: 100,
  liked: false,
  lyrics: null,
  queue: [],
  playlists: [],
};

function isAppUrl(raw) {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && APP_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

/** A link the app cannot show leaves for the browser. Only http(s) is opened. */
function openOutside(raw) {
  try {
    const url = new URL(raw);
    if (url.protocol === "https:" || url.protocol === "http:") {
      void shell.openExternal(url.toString());
    }
  } catch {
    /* not a URL: nothing to open */
  }
}

/**
 * The session the page runs in. The user agent is a stock Chrome one: YouTube
 * treats a bare Electron agent as an embedded browser, and some label-claimed
 * videos refuse to start (or answer with a bot check) when they see it.
 */
function prepareSession() {
  const ses = session.fromPartition(PARTITION);
  ses.setUserAgent(
    ses
      .getUserAgent()
      .replace(/\sSonora\/\S+/i, "")
      .replace(/\sElectron\/\S+/i, ""),
  );

  // A music page needs no browser permission to play. Sharing a playlist copies
  // a link, so writing to the clipboard is the one thing let through.
  const allowed = new Set(["clipboard-sanitized-write", "fullscreen"]);
  ses.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(allowed.has(permission));
  });
  ses.setPermissionCheckHandler((_contents, permission) => allowed.has(permission));
}

/* ------------------------------------------------------------------ preferences */

function preferencesPath() {
  return path.join(app.getPath("userData"), "preferences.json");
}

function readPreferences() {
  try {
    const raw = JSON.parse(fs.readFileSync(preferencesPath(), "utf8"));
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function writePreferences(patch) {
  try {
    fs.mkdirSync(path.dirname(preferencesPath()), { recursive: true });
    fs.writeFileSync(
      preferencesPath(),
      JSON.stringify({ ...readPreferences(), ...patch }, null, 2),
      "utf8",
    );
  } catch {
    /* a read-only profile keeps this launch's choice */
  }
}


/* ------------------------------------------------------------------ mini player */

const MINI_SIZE = { width: 340, height: 124 };

function miniSize() {
  const saved = readPreferences().miniSize;
  if (saved && Number.isFinite(saved.width)) {
    /* Keep the card's 340:124 shape even if an older size was saved off-shape. */
    const width = Math.max(170, Math.min(680, Math.round(saved.width)));
    return { width, height: Math.round((width * MINI_SIZE.height) / MINI_SIZE.width) };
  }
  return { ...MINI_SIZE };
}

function miniState() {
  return {
    title: playback.title,
    artist: playback.artist,
    playing: playback.playing,
    hasTrack: playback.hasTrack,
    many: playback.many,
    cover: playback.cover,
    position: playback.position,
    duration: playback.duration,
    volume: playback.volume,
    liked: playback.liked,
    lyrics: playback.lyrics,
    queue: playback.queue,
    playlists: playback.playlists,
  };
}

/** The small windows (mini player, widget, Mac menu bar panel) draw the same state. */
function panels() {
  return [miniWindow, widgetWindow, popoverWindow].filter((win) => win && !win.isDestroyed());
}

function isPanel(sender) {
  return panels().some((win) => win.webContents === sender);
}

function sendMiniState() {
  for (const win of panels()) win.webContents.send("sonora:mini-state", miniState());
}

/** Where the mini player last sat, if that spot is still on a screen. */
function miniPosition() {
  const saved = readPreferences().miniBounds;
  const displays = screen.getAllDisplays();
  const size = miniSize();
  if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
    const onScreen = displays.some((d) => {
      const b = d.workArea;
      return saved.x >= b.x - 20 && saved.y >= b.y - 20 && saved.x <= b.x + b.width - 80 && saved.y <= b.y + b.height - 40;
    });
    if (onScreen) return { x: Math.round(saved.x), y: Math.round(saved.y) };
  }
  const area = screen.getPrimaryDisplay().workArea;
  return { x: area.x + area.width - size.width - 24, y: area.y + area.height - size.height - 24 };
}

function createMini() {
  if (miniWindow && !miniWindow.isDestroyed()) return;
  const { x, y } = miniPosition();
  const winSize = miniSize();
  const win = new BrowserWindow({
    ...winSize,
    x,
    y,
    useContentSize: true,
    frame: false,
    transparent: true,
    resizable: true,
    maximizable: false,
    fullscreenable: false,
    minimizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: true,
    show: false,
    title: "Sonora mini player",
    vibrancy: "under-window",
    visualEffectState: "active",
    backgroundColor: "#00000000",
    webPreferences: {
      preload: path.join(__dirname, "mini-preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });
  miniWindow = win;
  // Above full-screen apps and on every desktop, like a widget.
  win.setAlwaysOnTop(true, "floating");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  /* A dragged edge keeps the card's 340:124 shape, so a larger window is
     always a larger player and never a card with empty room around it. */
  if (typeof win.setAspectRatio === "function") win.setAspectRatio(MINI_SIZE.width / MINI_SIZE.height);
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  win.once("ready-to-show", () => {
    if (!win.isDestroyed()) win.showInactive();
  });
  win.on("moved", () => {
    if (win.isDestroyed()) return;
    const [bx, by] = win.getPosition();
    writePreferences({ miniBounds: { x: bx, y: by } });
  });
  win.on("closed", () => {
    if (miniWindow === win) miniWindow = null;
    refreshTray();
    publishMini();
  });
  win.on("resized", () => {
    if (win.isDestroyed()) return;
    const [width, height] = win.getContentSize();
    writePreferences({ miniSize: { width, height } });
  });
  win.on("resizing", () => {
    // The window is resizing; update the scale on the page.
    win.webContents.send("sonora:mini-resize", { width: win.getContentSize()[0], height: win.getContentSize()[1] });
  });
  void win.loadFile(path.join(__dirname, "mini", "mini.html"));
}

/** The page's button and the menus follow this: whether the mini player is open. */
function publishMini() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send("sonora:mini", !!miniWindow && !miniWindow.isDestroyed());
}

/** Open or close the mini player to match what the listener asked for. */
function syncMini() {
  const hiddenNow = windowHidden === true || !mainWindow || mainWindow.isDestroyed();
  const wanted = miniOpen || (miniAuto && hiddenNow && playback.hasTrack);
  const open = !!miniWindow && !miniWindow.isDestroyed();
  if (wanted && !open) createMini();
  else if (!wanted && open) miniWindow.close();
  const widgetNow = !!widgetWindow && !widgetWindow.isDestroyed();
  if (widgetOpen && !widgetNow) createWidget();
  else if (!widgetOpen && widgetNow) widgetWindow.close();
  publishMini();
}

function createWidget() {
  if (widgetWindow && !widgetWindow.isDestroyed()) return;
  const size = { width: 560, height: 250 };
  const saved = readPreferences().widgetBounds;
  const area = screen.getPrimaryDisplay().workArea;
  const onScreen =
    saved &&
    Number.isFinite(saved.x) &&
    Number.isFinite(saved.y) &&
    screen.getAllDisplays().some((d) => {
      const b = d.workArea;
      return saved.x >= b.x - 20 && saved.y >= b.y - 20 && saved.x <= b.x + b.width - 80 && saved.y <= b.y + b.height - 40;
    });
  const win = new BrowserWindow({
    ...size,
    x: onScreen ? Math.round(saved.x) : area.x + 40,
    y: onScreen ? Math.round(saved.y) : area.y + 40,
    useContentSize: true,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    minimizable: false,
    skipTaskbar: true,
    hasShadow: true,
    show: false,
    title: "Sonora desktop widget",
    webPreferences: {
      preload: path.join(__dirname, "mini-preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });
  widgetWindow = win;
  // A widget lives on the desktop, on every space, and does not float over other apps.
  win.setVisibleOnAllWorkspaces(true);
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  win.once("ready-to-show", () => {
    if (!win.isDestroyed()) win.showInactive();
  });
  win.on("moved", () => {
    if (win.isDestroyed()) return;
    const [bx, by] = win.getPosition();
    writePreferences({ widgetBounds: { x: bx, y: by } });
  });
  win.on("closed", () => {
    if (widgetWindow === win) widgetWindow = null;
    refreshTray();
    publishMini();
  });
  void win.loadFile(path.join(__dirname, "mini", "widget.html"));
}

function setWidgetOpen(next) {
  widgetOpen = next;
  writePreferences({ widgetOpen: next });
  syncMini();
  refreshTray();
}

function setMiniOpen(next) {
  miniOpen = next;
  writePreferences({ miniOpen: next });
  syncMini();
  refreshTray();
}

/* ------------------------------------------------------- macOS menu bar panel */

const POPOVER_WIDTH = 372;

function popoverBounds() {
  const display = tray
    ? screen.getDisplayNearestPoint({
        x: Math.round(tray.getBounds().x + tray.getBounds().width / 2),
        y: Math.round(tray.getBounds().y + tray.getBounds().height / 2),
      })
    : screen.getPrimaryDisplay();
  const area = display.workArea;
  const trayBounds = tray ? tray.getBounds() : area;
  const width = POPOVER_WIDTH;
  const height = Math.max(440, Math.min(660, area.height - 14));
  const x = Math.min(
    area.x + area.width - width - 8,
    Math.max(area.x + 8, Math.round(trayBounds.x + trayBounds.width / 2 - width / 2)),
  );
  const y = Math.max(area.y, Math.round(trayBounds.y + trayBounds.height + 2));
  return { x, y, width, height };
}

function createPopover() {
  if (popoverWindow && !popoverWindow.isDestroyed()) return popoverWindow;
  const bounds = popoverBounds();
  const win = new BrowserWindow({
    ...bounds,
    /* A macOS panel takes the keyboard without activating the app, so neither
       opening nor closing it brings the main window forward. */
    ...(process.platform === "darwin" ? { type: "panel" } : {}),
    useContentSize: true,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    maximizable: false,
    fullscreenable: false,
    minimizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: true,
    show: false,
    acceptFirstMouse: true,
    title: "Sonora",
    backgroundColor: "#00000000",
    webPreferences: {
      preload: path.join(__dirname, "mini-preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });
  popoverWindow = win;
  win.setAlwaysOnTop(true, "pop-up-menu");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  win.on("blur", () => {
    if (popoverBlurTimer) clearTimeout(popoverBlurTimer);
    popoverBlurTimer = setTimeout(() => {
      popoverBlurTimer = null;
      if (popoverWindow === win && !win.isDestroyed() && win.isVisible()) hidePopover();
    }, 140);
  });
  win.on("closed", () => {
    if (popoverWindow === win) {
      popoverWindow = null;
      popoverHeight = 0;
    }
    if (popoverBlurTimer) {
      clearTimeout(popoverBlurTimer);
      popoverBlurTimer = null;
    }
  });
  void win.loadFile(path.join(__dirname, "mini", "popover.html"));
  return win;
}

function positionPopover() {
  if (!popoverWindow || popoverWindow.isDestroyed()) return;
  const bounds = popoverBounds();
  const height = popoverHeight
    ? Math.max(300, Math.min(bounds.height, popoverHeight))
    : bounds.height;
  popoverWindow.setContentSize(bounds.width, height);
  popoverWindow.setPosition(bounds.x, bounds.y, false);
}

function showPopover() {
  const win = createPopover();
  if (!win) return;
  const reveal = () => {
    if (win.isDestroyed()) return;
    positionPopover();
    win.show();
    win.focus();
    sendMiniState();
  };
  if (win.webContents.isLoading()) win.once("ready-to-show", reveal);
  else reveal();
}

function hidePopover() {
  if (popoverBlurTimer) {
    clearTimeout(popoverBlurTimer);
    popoverBlurTimer = null;
  }
  const win = popoverWindow;
  if (!win || win.isDestroyed()) return;
  if (win.isVisible()) {
    win.hide();
    popoverLastHiddenAt = Date.now();
  }
}

function trayClicked() {
  const win = popoverWindow;
  if (win && !win.isDestroyed() && win.isVisible()) {
    hidePopover();
    return;
  }
  /* A click on the tray icon makes the panel blur first; the same click must
     close the panel, not open it again. */
  if (Date.now() - popoverLastHiddenAt < 280) {
    popoverLastHiddenAt = 0;
    return;
  }
  popoverLastHiddenAt = 0;
  showPopover();
}

function setMiniAuto(next) {
  miniAuto = next;
  writePreferences({ miniAuto: next });
  syncMini();
  refreshTray();
}

/* ------------------------------------------------------------------------- tray */

function trayIcon() {
  if (process.platform === "darwin") {
    const icon = nativeImage.createFromPath(path.join(__dirname, "assets", "trayTemplate.png"));
    icon.setTemplateImage(true);
    return icon;
  }
  return nativeImage.createFromPath(path.join(__dirname, "assets", "tray.png"));
}

function traySong() {
  if (!playback.title) return "Nothing playing";
  const words = playback.artist ? `${playback.title} — ${playback.artist}` : playback.title;
  if (!playback.hasTrack) return `Last played — ${playback.title}`;
  return playback.playing ? words : `Paused — ${words}`;
}

function sendCommand(command) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send("sonora:command", command);
}

/** Play a row picked in the menu bar panel, loading the page out of sight if it is closed. */
function playPicked(request) {
  const closed = !mainWindow || mainWindow.isDestroyed();
  if (!closed && !mainWindow.webContents.isLoadingMainFrame()) {
    pendingPlay = null;
    mainWindow.webContents.send("sonora:desktop-play", request);
    return;
  }
  pendingPlay = { ...request, until: Date.now() + PENDING_PLAY_WAIT };
  if (closed) createWindow(true);
}

/** The page reported its lists: a row that was waiting for them can play now. */
function playPending() {
  if (!pendingPlay) return;
  const { kind, id, until } = pendingPlay;
  if (Date.now() > until) {
    pendingPlay = null;
    return;
  }
  const list = kind === "queue" ? playback.queue : playback.playlists;
  if (list.some((item) => item.id === id)) playPicked({ kind, id });
}

/**
 * Tell the page whether it is out of sight. The page keeps a hidden app on
 * songs that play from a file, so the shell's own idea of hidden is what it
 * must use: background playback can leave the Page Visibility API reporting
 * a hidden window as visible.
 *
 * `force` sends the state even when it has not changed, which is what a page
 * that has just loaded needs.
 */
function publishWindowHidden(force = false) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const hidden = appHidden || !mainWindow.isVisible() || mainWindow.isMinimized();
  if (!force && hidden === windowHidden) return;
  windowHidden = hidden;
  mainWindow.webContents.send("sonora:window", hidden);
  syncMini();
}

/**
 * macOS does not always emit the window's `hide` event for `win.hide()`, so
 * the state is also checked on a short timer. Half a second is quick enough
 * for a tray press and keeps the main process effectively idle.
 */
function watchWindowVisibility() {
  if (visibilityTimer) clearInterval(visibilityTimer);
  visibilityTimer = setInterval(() => publishWindowHidden(), 500);
}

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    if (!SMOKE_TEST) createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function setKeepInBackground(next) {
  keepInBackground = next;
  writePreferences({ keepInBackground: next });
  refreshTray();
}

function trayMenuTemplate() {
  return [
    { label: traySong(), enabled: false },
    { type: "separator" },
    { label: "Show Sonora", click: showWindow },
    {
      label: playback.playing ? "Pause" : "Play",
      enabled: playback.hasTrack,
      click: () => sendCommand("toggle"),
    },
    { label: "Next", enabled: playback.hasTrack && playback.many, click: () => sendCommand("next") },
    {
      label: "Previous",
      enabled: playback.hasTrack && playback.many,
      click: () => sendCommand("prev"),
    },
    { type: "separator" },
    {
      label: "Mini player",
      type: "checkbox",
      checked: miniOpen,
      accelerator: "CommandOrControl+Shift+M",
      click: (item) => setMiniOpen(item.checked),
    },
    {
      label: "Desktop widget",
      type: "checkbox",
      checked: widgetOpen,
      click: (item) => setWidgetOpen(item.checked),
    },
    {
      label: "Show the mini player when the window is hidden",
      type: "checkbox",
      checked: miniAuto,
      click: (item) => setMiniAuto(item.checked),
    },
    { type: "separator" },
    {
      label: "Keep playing when the window is closed",
      type: "checkbox",
      checked: keepInBackground,
      click: (item) => setKeepInBackground(item.checked),
    },
    { label: "Check for Updates…", click: () => checkForUpdates(true) },
    { type: "separator" },
    { label: "Quit Sonora", click: quitApp },
  ];
}

function refreshTray() {
  if (!tray) return;
  tray.setToolTip(`Sonora · ${traySong()}`);
  if (process.platform !== "darwin") {
    tray.setContextMenu(Menu.buildFromTemplate(trayMenuTemplate()));
  }
}

function createTray() {
  if (tray) return;
  try {
    tray = new Tray(trayIcon());
    tray.setToolTip("Sonora");
    refreshTray();
    if (process.platform === "darwin") {
      /* Left click opens the custom menu bar panel; right click keeps the
         native menu for settings, widgets, updates and quitting. */
      tray.on("click", trayClicked);
      tray.on("right-click", () => {
        tray.popUpContextMenu(Menu.buildFromTemplate(trayMenuTemplate()));
      });
    } else {
      tray.on("click", showWindow);
      tray.on("double-click", showWindow);
    }
  } catch {
    // A desktop without a tray (some bare Linux sessions) still gets the app;
    // closing the window then keeps the old quit behaviour.
    tray = null;
  }
}

function syncBlocker() {
  const wanted = playback.playing && !!mainWindow && !mainWindow.isVisible();
  if (wanted && blockerId === null) {
    blockerId = powerSaveBlocker.start("prevent-app-suspension");
  } else if (!wanted && blockerId !== null) {
    powerSaveBlocker.stop(blockerId);
    blockerId = null;
  }
}

function quitApp() {
  quitting = true;
  app.quit();
}

/* ---------------------------------------------------------------------- updates */

function getUpdater() {
  if (updater !== undefined) return updater;
  try {
    updater = require("electron-updater").autoUpdater;
  } catch {
    updater = null;
  }
  return updater;
}

/**
 * macOS only replaces an app in place when it is signed with a Developer ID.
 * The build hook writes this marker when a real certificate is configured; an
 * ad-hoc copy sends people to the download page instead of downloading an
 * update it cannot install.
 */
function updatesSelfInstall() {
  if (process.platform !== "darwin") return true;
  return fs.existsSync(path.join(process.resourcesPath, "update-capable"));
}

function setupUpdater() {
  if (!app.isPackaged || !updatesSelfInstall()) return;
  const auto = getUpdater();
  if (!auto) return;

  auto.autoDownload = true;
  auto.autoInstallOnAppQuit = true;

  auto.on("error", (error) => {
    if (!checkingManually) return;
    checkingManually = false;
    void dialog.showMessageBox({
      type: "warning",
      message: "Couldn’t check for updates",
      detail: String(error?.message ?? error),
    });
  });

  auto.on("update-available", (info) => {
    if (!checkingManually) return;
    checkingManually = false;
    void dialog.showMessageBox({
      type: "info",
      message: `Sonora ${info.version} is downloading`,
      detail: "You’ll be asked to restart when it’s ready.",
    });
  });

  auto.on("update-not-available", () => {
    if (!checkingManually) return;
    checkingManually = false;
    void dialog.showMessageBox({
      type: "info",
      message: "Sonora is up to date",
      detail: `Version ${app.getVersion()} is the latest.`,
    });
  });

  auto.on("update-downloaded", (info) => {
    checkingManually = false;
    void dialog
      .showMessageBox({
        type: "info",
        buttons: ["Restart now", "Later"],
        defaultId: 0,
        cancelId: 1,
        message: `Sonora ${info.version} is ready`,
        detail: "Restart to use the new version.",
      })
      .then(({ response }) => {
        if (response !== 0) return;
        quitting = true;
        auto.quitAndInstall();
      });
  });

  const check = () => void auto.checkForUpdates().catch(() => {});
  setTimeout(check, 12_000);
  updateTimer = setInterval(check, UPDATE_INTERVAL);
}

function checkForUpdates(manual) {
  if (!app.isPackaged) {
    if (manual) {
      void dialog.showMessageBox({
        type: "info",
        message: "Updates come with the installed app",
        detail: "This copy runs from source, so there is nothing to update.",
      });
    }
    return;
  }
  if (!updatesSelfInstall()) {
    if (manual) {
      void dialog
        .showMessageBox({
          type: "info",
          buttons: ["Open the download page", "Close"],
          defaultId: 0,
          cancelId: 1,
          message: "This Mac build updates from the download page",
          detail:
            "It is not signed with a Developer ID, so macOS cannot replace it in place. Download the latest dmg from GitHub Releases and install it over this copy.",
        })
        .then(({ response }) => {
          if (response === 0) void shell.openExternal(`${RELEASES_URL}/latest`);
        });
    }
    return;
  }
  const auto = getUpdater();
  if (!auto) {
    if (manual) {
      dialog.showErrorBox("Updates unavailable", "This build does not include the updater.");
    }
    return;
  }
  checkingManually = manual;
  void auto.checkForUpdates().catch((error) => {
    if (!manual) return;
    checkingManually = false;
    dialog.showErrorBox("Couldn’t check for updates", String(error?.message ?? error));
  });
}

/* ----------------------------------------------------------------------- window */

/**
 * The server is unreachable: the service worker could not answer either.
 * A local page keeps the window from being blank and offers another try; its
 * link is the app's own origin, which the navigation rule lets through.
 */
function showOffline(win) {
  win.loadFile(path.join(__dirname, "offline.html")).catch(() => {
    /* nothing left to show if even the local page cannot load */
  });
}

/** `hidden` loads the page without showing it: a row picked in the menu bar panel. */
function createWindow(hidden = false) {
  closedWithVideo = false;
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: "Sonora",
    backgroundColor: BACKGROUND,
    // The page draws its own bar on macOS: a full-width strip with the three
    // native traffic lights over its left edge. Windows and Linux keep the
    // system frame.
    ...(process.platform === "darwin"
      ? {
          titleBarStyle: "hiddenInset",
          // The page's bar is 46px high; a traffic light is 12px.
          trafficLightPosition: { x: 20, y: 17 },
        }
      : {}),
    show: false,
    webPreferences: {
      partition: PARTITION,
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: false,
      // A hidden window is still a playing one: Chromium must not slow the
      // frame's timers or the position saver down to once a minute.
      backgroundThrottling: false,
    },
  });
  mainWindow = win;
  windowHidden = null;
  watchWindowVisibility();

  if (SMOKE_TEST) {
    const timer = setTimeout(() => {
      console.error("sonora smoke: renderer did not load");
      app.exit(1);
    }, 20000);
    win.webContents.once("did-finish-load", () => {
      win.webContents
        .executeJavaScript("document.querySelector('h1')?.textContent || ''")
        .then((heading) => {
          clearTimeout(timer);
          const text = String(heading).trim();
          console.log(`sonora smoke: ${text || "empty page"}`);
          if (text) runMiniSmokeTest();
          else app.exit(1);
        })
        .catch((error) => {
          clearTimeout(timer);
          console.error(`sonora smoke: ${error}`);
          app.exit(1);
        });
    });
    win.webContents.once("did-fail-load", (_event, code, description) => {
      clearTimeout(timer);
      console.error(`sonora smoke: ${code} ${description}`);
      app.exit(1);
    });
    void win.loadFile(path.join(__dirname, "offline.html"));
    return;
  }

  const keepOutside = (event, url) => {
    if (isAppUrl(url)) return;
    event.preventDefault();
    openOutside(url);
  };
  win.webContents.on("will-navigate", keepOutside);
  win.webContents.on("will-redirect", keepOutside);
  win.webContents.setWindowOpenHandler(({ url }) => {
    openOutside(url);
    return { action: "deny" };
  });

  if (!hidden) win.once("ready-to-show", () => win.show());

  win.webContents.on(
    "did-fail-load",
    (_event, errorCode, _description, url, isMainFrame) => {
      // -3 is an aborted navigation (a clicked link that never left), not a failure.
      if (!isMainFrame || errorCode === -3) return;
      if (url.startsWith("file:")) return;
      showOffline(win);
    },
  );

  /* Windows shutdown or logoff is not a click on the close button: never hide
     into the tray while the session is ending. */
  win.on("query-session-end", () => {
    quitting = true;
  });
  win.on("session-end", () => {
    quitting = true;
  });

  /* Closing the window is putting it away, not quitting, while the tray holds
     the app. Quitting comes from the tray or the app menu. YouTube's hidden-
     window playback is not promised, so any YouTube track lets the close
     happen, paused or not. */
  win.on("close", (event) => {
    if (quitting || !keepInBackground || !tray) return;
    if (playback.hasTrack && !playback.fileAudio) {
      // A closed video window cannot keep playing, even while paused: the tray
      // must not be able to resume it. Let the close happen; on Windows and
      // Linux the app follows the last window instead of leaving a tray.
      closedWithVideo = true;
      return;
    }
    event.preventDefault();
    win.hide();
    if (!closeHintShown && playback.playing && Notification.isSupported()) {
      closeHintShown = true;
      try {
        new Notification({
          title: "Sonora is still playing",
          body: `Open it again or quit from the ${
            process.platform === "darwin" ? "menu bar" : "tray"
          }.`,
          silent: true,
        }).show();
      } catch {
        /* notifications are off in system settings */
      }
    }
  });

  win.on("show", () => {
    refreshTray();
    syncBlocker();
    publishWindowHidden();
  });
  win.on("hide", () => {
    refreshTray();
    syncBlocker();
    publishWindowHidden();
  });
  win.on("minimize", publishWindowHidden);
  win.on("restore", publishWindowHidden);
  const sendFullScreen = () => {
    if (win.isDestroyed()) return;
    win.webContents.send("sonora:fullscreen", win.isFullScreen());
  };
  win.on("enter-full-screen", sendFullScreen);
  win.on("leave-full-screen", sendFullScreen);
  win.webContents.on("did-finish-load", () => {
    publishWindowHidden(true);
    sendFullScreen();
  });

  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
    if (visibilityTimer) {
      clearInterval(visibilityTimer);
      visibilityTimer = null;
    }
    windowHidden = null;
    playback.title = "";
    playback.artist = "";
    playback.playing = false;
    playback.hasTrack = false;
    playback.fileAudio = false;
    playback.many = false;
    playback.cover = "";
    playback.position = 0;
    playback.duration = 0;
    playback.liked = false;
    playback.lyrics = null;
    // The queue and playlists stay listed: the menu bar panel can still start one.
    refreshTray();
    syncBlocker();
    sendMiniState();
    syncMini();
  });

  void win.loadURL(APP_URL);
}

function installMenu() {
  if (process.platform !== "darwin") {
    // The app has its own interface; a second menu bar is not one of them.
    Menu.setApplicationMenu(null);
    return;
  }
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: app.name,
        submenu: [
          { role: "about" },
          { type: "separator" },
          { label: "Check for Updates…", click: () => checkForUpdates(true) },
          { type: "separator" },
          { role: "services" },
          { type: "separator" },
          { role: "hide" },
          { role: "hideOthers" },
          { role: "unhide" },
          { type: "separator" },
          { role: "quit" },
        ],
      },
      { role: "editMenu" },
      {
        label: "View",
        submenu: [
          { role: "reload" },
          { role: "forceReload" },
          { type: "separator" },
          { role: "resetZoom" },
          { role: "zoomIn" },
          { role: "zoomOut" },
          { type: "separator" },
          { role: "togglefullscreen" },
          { type: "separator" },
          {
            label: "Mini Player",
            type: "checkbox",
            accelerator: "CommandOrControl+Shift+M",
            checked: miniOpen,
            click: (item) => setMiniOpen(item.checked),
          },
          {
            label: "Desktop Widget",
            type: "checkbox",
            checked: widgetOpen,
            click: (item) => setWidgetOpen(item.checked),
          },
        ],
      },
      { role: "windowMenu" },
    ]),
  );
}

/**
 * CI proof that the mini player's page loads and draws: open it, feed it a song
 * and exit once it has painted. Only runs with --smoke-test.
 */
function runMiniSmokeTest() {
  setTimeout(() => {
    console.error("sonora smoke: the mini player did not load");
    app.exit(2);
  }, 15000).unref();
  {
    createMini();
    const win = miniWindow;
    if (!win) return app.exit(2);
    win.webContents.on("did-finish-load", () => {
      playback.title = "Smoke test song";
      playback.artist = "Sonora";
      playback.hasTrack = true;
      playback.many = true;
      playback.playing = true;
      playback.duration = 200;
      /* A kept song's cover is a data URL: the mini player must draw it. */
      playback.cover =
        "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
      sendMiniState();
      win.webContents
        .executeJavaScript(
          '({ title: document.getElementById("title").textContent, cover: document.getElementById("cover").getAttribute("src") || "" })',
        )
        .then(({ title, cover }) => {
          console.log("mini-smoke-title:" + title + " mini-smoke-cover:" + cover.slice(0, 22));
          if (title !== "Smoke test song") return app.exit(3);
          if (!cover.startsWith("data:image/")) return app.exit(8);
          playback.liked = true;
          playback.lyrics = {
            synced: [
              { at: 0, text: "Smoke lyric one" },
              { at: 5, text: "Smoke lyric two" },
            ],
            plain: "",
            instrumental: false,
          };
          playback.queue = [{ id: "q1", title: "Next smoke song", artist: "Sonora", cover: "" }];
          playback.playlists = [{ id: "p1", name: "Smoke playlist", count: 2, cover: "" }];
          createPopover();
          const pop = popoverWindow;
          if (!pop) return app.exit(9);
          pop.webContents.on("did-finish-load", () => {
            sendMiniState();
            setTimeout(() => {
              pop.webContents
                .executeJavaScript(
                  `(() => {
                    const mic = document.getElementById("lyrics-toggle");
                    const lyrics = document.getElementById("lyrics");
                    const row = document.querySelector("#queue-list .q-item");
                    const before = { micHidden: mic.hidden, lyricsHidden: lyrics.hidden };
                    mic.click();
                    const open = { lyricsHidden: lyrics.hidden, pressed: mic.getAttribute("aria-pressed") };
                    return {
                      title: document.getElementById("title").textContent,
                      lyric: document.getElementById("lyrics-track").textContent || "",
                      queue: document.getElementById("queue-list").textContent || "",
                      micShown: !before.micHidden,
                      closedAtStart: before.lyricsHidden,
                      openedByMic: !open.lyricsHidden && open.pressed === "true",
                      rowIsButton: !!row && row.tagName === "BUTTON",
                    };
                  })()`,
                )
                .then(({ title: popTitle, lyric, queue, micShown, closedAtStart, openedByMic, rowIsButton }) => {
                  console.log(
                    "popover-smoke-title:" +
                      popTitle +
                      " popover-smoke-lyric:" +
                      lyric.includes("Smoke lyric one") +
                      " popover-smoke-queue:" +
                      queue.includes("Next smoke song") +
                      " popover-smoke-mic:" +
                      micShown +
                      " popover-smoke-collapsed:" +
                      closedAtStart +
                      " popover-smoke-open:" +
                      openedByMic +
                      " popover-smoke-row:" +
                      rowIsButton,
                  );
                  if (popTitle !== "Smoke test song") return app.exit(10);
                  if (!lyric.includes("Smoke lyric one")) return app.exit(11);
                  if (!queue.includes("Next smoke song")) return app.exit(12);
                  if (!micShown) return app.exit(14);
                  if (!closedAtStart) return app.exit(15);
                  if (!openedByMic) return app.exit(16);
                  if (!rowIsButton) return app.exit(17);
                  /* A song without lyrics takes the mic away and closes the panel. */
                  playback.lyrics = { synced: [], plain: "", instrumental: false };
                  sendMiniState();
                  setTimeout(() => {
                    pop.webContents
                      .executeJavaScript(
                        '({ micHidden: document.getElementById("lyrics-toggle").hidden, lyricsHidden: document.getElementById("lyrics").hidden })',
                      )
                      .then(({ micHidden, lyricsHidden }) => {
                        console.log("popover-smoke-nolyrics:" + (micHidden && lyricsHidden));
                        if (!micHidden || !lyricsHidden) return app.exit(18);
                        createWidget();
                        const panel = widgetWindow;
                        if (!panel) return app.exit(5);
                        panel.webContents.on("did-finish-load", () => {
                          sendMiniState();
                          setTimeout(() => {
                            panel.webContents
                              .executeJavaScript('document.getElementById("song").textContent')
                              .then((song) => {
                                console.log("widget-smoke-song:" + song);
                                app.exit(song === "Smoke test song" ? 0 : 6);
                              })
                              .catch(() => app.exit(7));
                          }, 400);
                        });
                      })
                      .catch(() => app.exit(19));
                  }, 150);
                })
                .catch(() => app.exit(13));
            }, 500);
          });
        })
        .catch(() => app.exit(4));
    });
  }
}

/* --------------------------------------------------------- desktop state sanitising */

function safePicture(value) {
  if (typeof value !== "string") return "";
  if (/^https:\/\//.test(value)) return value.slice(0, 600);
  if (/^data:image\/(?:jpeg|jpg|png|webp);base64,/.test(value)) return value.slice(0, 1_000_000);
  return "";
}

function cleanLyrics(value) {
  if (!value || typeof value !== "object") return null;
  const text = (raw) => (typeof raw === "string" ? raw.slice(0, 160) : "");
  return {
    synced: (Array.isArray(value.synced) ? value.synced : [])
      .slice(0, 180)
      .map((line) => ({ at: Number(line?.at), text: text(line?.text) }))
      .filter((line) => Number.isFinite(line.at) && line.at >= 0),
    plain: typeof value.plain === "string" ? value.plain.slice(0, 6000) : "",
    instrumental: value.instrumental === true,
  };
}

function cleanQueue(value) {
  const text = (raw) => (typeof raw === "string" ? raw.slice(0, 160) : "");
  return (Array.isArray(value) ? value : [])
    .slice(0, 24)
    .map((item) => ({
      id: text(item?.id),
      title: text(item?.title),
      artist: text(item?.artist),
      cover: safePicture(item?.cover),
    }))
    .filter((item) => item.title);
}

function cleanPlaylists(value) {
  const text = (raw) => (typeof raw === "string" ? raw.slice(0, 160) : "");
  return (Array.isArray(value) ? value : [])
    .slice(0, 16)
    .map((item) => ({
      id: text(item?.id),
      name: text(item?.name),
      count: Number.isFinite(item?.count) ? Math.max(0, Math.min(99999, Math.round(item.count))) : 0,
      cover: safePicture(item?.cover),
    }))
    .filter((item) => item.name);
}

/* -------------------------------------------------------------------- lifecycle */

app.setName("Sonora");

if (!SMOKE_TEST && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", showWindow);

  app.on("web-contents-created", (_event, contents) => {
    // The page has no business putting a browser inside the app.
    contents.on("will-attach-webview", (event) => event.preventDefault());
  });

  /* The page says what the tray should show. Only the main window may. */
  ipcMain.on("sonora:state", (event, state) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return;
    const clean = (value) => (typeof value === "string" ? value.slice(0, 160) : "");
    playback.title = clean(state?.title);
    playback.artist = clean(state?.artist);
    playback.playing = state?.playing === true;
    playback.hasTrack = state?.hasTrack === true;
    playback.fileAudio = state?.fileAudio === true;
    playback.many = state?.many === true;
    // An https picture, or a kept song's data:image cover: the mini player
    // draws it, and must not load anything else.
    playback.cover = safePicture(state?.cover);
    const num = (value) => (Number.isFinite(value) && value >= 0 ? Math.min(value, 86400) : 0);
    playback.position = num(state?.position);
    playback.duration = num(state?.duration);
    playback.volume = Number.isFinite(state?.volume) ? Math.max(0, Math.min(100, state.volume)) : 100;
    playback.liked = state?.liked === true;
    playback.lyrics = cleanLyrics(state?.lyrics);
    playback.queue = cleanQueue(state?.queue);
    playback.playlists = cleanPlaylists(state?.playlists);
    playPending();
    refreshTray();
    syncBlocker();
    sendMiniState();
    syncMini();
  });

  /* The mini player's buttons are the tray's buttons. Only it may send them. */
  ipcMain.on("sonora:mini-ready", (event) => {
    if (isPanel(event.sender)) sendMiniState();
  });
  /* The desktop widget's seek and volume sliders. */
  ipcMain.on("sonora:mini-control", (event, control) => {
    if (!isPanel(event.sender) || !mainWindow || mainWindow.isDestroyed()) return;
    const value = Number(control?.value);
    if (!Number.isFinite(value)) return;
    if (control.kind === "seek" || control.kind === "volume") {
      mainWindow.webContents.send("sonora:control", { kind: control.kind, value });
    }
  });
  ipcMain.on("sonora:mini-command", (event, command) => {
    if (!isPanel(event.sender)) return;
    if (
      command === "toggle" ||
      command === "next" ||
      command === "prev" ||
      command === "like" ||
      command === "queue"
    ) {
      sendCommand(command);
    }
  });
  /* A row picked in the menu bar panel: a queue song or a playlist. Only the
     panel sends this; the page plays the matching song or playlist. */
  ipcMain.on("sonora:mini-play", (event, request) => {
    if (!popoverWindow || popoverWindow.isDestroyed() || event.sender !== popoverWindow.webContents) return;
    const kind = request?.kind === "queue" || request?.kind === "playlist" ? request.kind : "";
    const id = typeof request?.id === "string" ? request.id.slice(0, 80) : "";
    if (!kind || !id) return;
    playPicked({ kind, id });
  });
  /* The menu bar panel grows for lyrics or the queue and shrinks back to its
     controls when both are closed. Only the panel sets its own height. */
  ipcMain.on("sonora:mini-fit-height", (event, height) => {
    const win = popoverWindow;
    if (!win || win.isDestroyed() || event.sender !== win.webContents) return;
    const wanted = Number(height);
    if (!Number.isFinite(wanted)) return;
    const bounds = popoverBounds();
    const next = Math.max(300, Math.min(bounds.height, Math.round(wanted)));
    popoverHeight = next;
    const [, current] = win.getContentSize();
    if (current !== next) win.setContentSize(POPOVER_WIDTH, next);
  });
  ipcMain.on("sonora:mini-show-main", (event) => {
    if (!isPanel(event.sender)) return;
    if (popoverWindow && !popoverWindow.isDestroyed() && event.sender === popoverWindow.webContents) {
      hidePopover();
    }
    showWindow();
  });
  ipcMain.on("sonora:mini-close", (event) => {
    if (!isPanel(event.sender)) return;
    // Closing from the menu bar panel hides it; from the widget or mini player it closes that window.
    if (popoverWindow && !popoverWindow.isDestroyed() && event.sender === popoverWindow.webContents) {
      hidePopover();
      return;
    }
    if (widgetWindow && !widgetWindow.isDestroyed() && event.sender === widgetWindow.webContents) setWidgetOpen(false);
    else setMiniOpen(false);
  });
  ipcMain.on("sonora:mini-resize", (event, size) => {
    if (!isPanel(event.sender)) return;
    if (!miniWindow || miniWindow.isDestroyed()) return;
    miniWindow.setContentSize(size.width, size.height);
  });
  ipcMain.on("sonora:mini-resize-end", (event, size) => {
    if (!isPanel(event.sender)) return;
    if (!miniWindow || miniWindow.isDestroyed()) return;
    const [width, height] = miniWindow.getContentSize();
    writePreferences({ miniSize: { width, height } });
  });
  /* The page's own "mini player" button. */
  ipcMain.on("sonora:mini-toggle", (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return;
    setMiniOpen(!(miniWindow && !miniWindow.isDestroyed()));
  });
  ipcMain.on("sonora:mini-ask", (event) => {
    if (mainWindow && event.sender === mainWindow.webContents) publishMini();
  });

  app.whenReady().then(() => {
    app.setAppUserModelId("ltd.kobaltdev.sonora");
    app.setAboutPanelOptions({
      applicationName: "Sonora",
      applicationVersion: app.getVersion(),
      copyright: "Your library, playlists and full songs.",
    });
    keepInBackground = readPreferences().keepInBackground !== false;
    miniOpen = readPreferences().miniOpen === true;
    miniAuto = readPreferences().miniAuto === true;
    widgetOpen = readPreferences().widgetOpen === true;
    prepareSession();
    installMenu();
    createWindow();
    if (!SMOKE_TEST) {
      createTray();
      setupUpdater();
      syncMini();
    }

    app.on("activate", showWindow);
    // Hiding the whole app (Cmd+H) is another way to leave the window.
    app.on("hide", () => {
      appHidden = true;
      publishWindowHidden(true);
    });
    app.on("show", () => {
      appHidden = false;
      publishWindowHidden(true);
    });
  });

  app.on("before-quit", () => {
    quitting = true;
    if (updateTimer) clearInterval(updateTimer);
    if (visibilityTimer) clearInterval(visibilityTimer);
    visibilityTimer = null;
    if (popoverBlurTimer) clearTimeout(popoverBlurTimer);
    popoverBlurTimer = null;
    if (blockerId !== null) {
      powerSaveBlocker.stop(blockerId);
      blockerId = null;
    }
  });

  app.on("window-all-closed", () => {
    // A video that was playing closed with its window, so the tray has nothing
    // to keep alive on Windows and Linux. File-backed audio hides instead and
    // never reaches this point.
    if (closedWithVideo) {
      if (process.platform !== "darwin") app.quit();
      return;
    }
    // The tray keeps file-backed sound alive; without one, closing still means
    // closing on Windows and Linux.
    if (keepInBackground && tray) return;
    if (process.platform !== "darwin") app.quit();
  });
}
