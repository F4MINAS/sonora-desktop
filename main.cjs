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
 * that survives restarts, and a rule that links leave for the system browser
 * instead of opening tabs nobody asked for.
 */
const path = require("node:path");
const { app, BrowserWindow, Menu, shell, session } = require("electron");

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

let mainWindow = null;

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

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: "Sonora",
    backgroundColor: BACKGROUND,
    show: false,
    webPreferences: {
      partition: PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: false,
    },
  });
  mainWindow = win;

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
          app.exit(text ? 0 : 1);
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

  win.once("ready-to-show", () => win.show());

  win.webContents.on(
    "did-fail-load",
    (_event, errorCode, _description, url, isMainFrame) => {
      // -3 is an aborted navigation (a clicked link that never left), not a failure.
      if (!isMainFrame || errorCode === -3) return;
      if (url.startsWith("file:")) return;
      showOffline(win);
    },
  );

  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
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
      { role: "appMenu" },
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
        ],
      },
      { role: "windowMenu" },
    ]),
  );
}

app.setName("Sonora");

if (!SMOKE_TEST && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.on("web-contents-created", (_event, contents) => {
    // The page has no business putting a browser inside the app.
    contents.on("will-attach-webview", (event) => event.preventDefault());
  });

  app.whenReady().then(() => {
    app.setAppUserModelId("ltd.kobaltdev.sonora");
    app.setAboutPanelOptions({
      applicationName: "Sonora",
      applicationVersion: app.getVersion(),
      copyright: "Your library, playlists and full songs.",
    });
    prepareSession();
    installMenu();
    createWindow();

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
