# Sonora for the desktop

A thin Electron shell around [sonora.kobaltdev.ltd](https://sonora.kobaltdev.ltd).
The window is the live site — not a packaged copy of it — because YouTube
refuses licensed music from origins it does not recognise, and because the
session cookie, the sign-in round trip and every `/api` call belong to that
origin. A deploy to the server reaches the desktop app the moment it reaches
the browser; only shell changes need a new installer.

## Run it

```sh
npm install
npm start
```

## Build installers

```sh
npm run dist:mac     # dmg + zip, arm64 and x64
npm run dist:win     # nsis installer, x64
npm run dist:linux   # AppImage + deb, x64
```

On macOS, local output lands in `~/Library/Developer/sonora-builds` (or
`$SONORA_BUILD_DIR`; Windows and Linux use `~/sonora-builds`). That is
deliberate: when the checkout sits under `/Applications` — as the development
copy does — electron-builder's `out/` is inside the folder macOS reads as
installed applications, so a dual-arch build there leaves two `Sonora.app`
bundles for LaunchServices to list. The default folder under
`~/Library/Developer` is outside Spotlight's index, so the unpacked bundles do
not show up in Spotlight. `scripts/guard-output.cjs` refuses any build whose
output directory is inside `/Applications`, including a direct
`electron-builder` call; that is what keeps the installed-app list to the one
canonical copy.

Open the folder with `open "$HOME/Library/Developer/sonora-builds"` (it is
inside the hidden Library folder, not your `~/Developer` projects folder).

Only the installed copy belongs in `/Applications`; the unpacked bundles in
the build folder are for testing:

```sh
npm run dist:mac
ditto "$HOME/Library/Developer/sonora-builds/mac-arm64/Sonora.app" /Applications/Sonora.app
```

Use `mac-arm64` on Apple silicon and `mac` on Intel. That `ditto` is for a
fresh install; to update an existing copy, drag the app from the new dmg into
Applications so the old bundle is replaced cleanly. Ship the dmg and zip.

Each target is built on its own OS: the GitHub Actions workflow builds all
three and attaches them to a release on a `v*` tag. CI runs outside
`/Applications`, so it keeps building into `out/` and uploads from there. The
Linux AppImage uses electron-builder's static runtime, so it launches without
libfuse2 on current distributions. CI starts every artifact once before
uploading: the macOS app, the AppImage and the installed deb on Ubuntu 24.04,
and the Windows installer.

## Icons

`build/icon.svg` is the source. `npm run icons` renders `build/icon.png` (1024 px),
and electron-builder turns that into `.icns`, `.ico` and the Linux sizes.

## Updates

A packaged build checks the project’s GitHub releases shortly after launch and
every six hours after that, downloads a new version in the background, and asks
before restarting into it. **Check for Updates…** in the app menu (macOS) or the
tray menu checks on demand. The `latest*.yml` files in a release are what the
installed app reads; the workflow publishes them beside the installers.

Updates on macOS only install for a **Developer ID-signed and notarised** app.
An ad-hoc build can download a release but macOS will refuse to replace it;
updating those copies means downloading the new dmg. Windows and Linux
(AppImage) update from the assets as they are.

## Signing

Without a certificate the macOS build carries an ad-hoc signature, so macOS
treats it as from an unidentified developer and quarantines the download: the
first launch needs **System Settings → Privacy & Security → Open Anyway** (or
`xattr -dr com.apple.quarantine /Applications/Sonora.app`). Windows is unsigned,
so SmartScreen shows a prompt.

The workflow already passes the usual electron-builder secrets to each build:

| Secret | What it does |
| --- | --- |
| `CSC_LINK`, `CSC_KEY_PASSWORD` | Developer ID certificate for the macOS build, and its password. |
| `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | Notarisation. `electron-builder.yml` asks for it; without these it is skipped. |
| `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD` | Windows code-signing certificate, and its password. |

With the macOS certificate and Apple credentials present, the dmg is signed,
notarised and stapled, and installed copies can update themselves. An ad-hoc
build does not download an update it cannot install: **Check for Updates…**
opens the release download page instead.

## What the shell does

- Persistent session (`persist:sonora`), so sign-in survives a restart.
- A stock Chrome user agent, so YouTube does not treat the app as an embedded
  browser.
- In-window navigation only for `sonora.kobaltdev.ltd`, `account.kobaltdev.ltd`,
  `discord.com` and `accounts.spotify.com`; every other link opens in the system
  browser.
- No Node in the page: `nodeIntegration` off, `contextIsolation` and `sandbox`
  on. A small preload exposes only the tray’s three playback commands and the
  song words the tray shows.
- A tray (menu bar on macOS) with Play/Pause, Next, Previous, a background
  setting and Quit. Closing the window hides it while file-backed audio is
  playing, or while nothing is playing; the tray brings it back. This can be
  turned off in the tray menu.
- File-backed playback is not throttled when the window is hidden, and a
  power-save blocker keeps the app awake while it is hidden and playing.
- A local “can’t reach Sonora” page when the server is down.

### Background playback, honestly

Songs kept on this device, local files and Audius streams play from an audio
element, so hiding the window does not touch them. YouTube plays in an embed
that belongs to YouTube: the app stops Chromium from throttling it and resumes
it when the window is shown, but YouTube’s own treatment of a hidden page is not
something the shell can promise. So closing the window with a YouTube track
loaded, playing or paused, closes the window (and the app on Windows and Linux)
rather than hiding a sound that may stop. The tray controls work while the
window is open or hidden.

## Mini player

A small always-on-top player (cover, title, artist, progress, previous / play-pause / next).
Open it from the tray menu, **View → Mini Player** (Cmd/Ctrl+Shift+M on macOS), or the
mini-player button in the page's player bar. Drag it anywhere; it remembers its spot and
whether it was open. The tray also has "Show the mini player when the window is hidden",
which opens it by itself while the main window is closed or minimised and a song plays.
It is a separate frameless window (`mini/`, `mini-preload.cjs`) with no access to the
site: the shell hands it the song's state and the buttons send the same commands the
tray does. `npm start -- --smoke-test` also exercises it.

## Desktop widget

A bigger "Now playing" card for the desktop: cover, song and artist, a seek bar with times,
previous / play-pause / next and a volume slider. Turn it on from the tray menu or
**View → Desktop Widget**. It is a frameless window that sits on the desktop (it does not
float over other apps), on every space, and remembers its position. Its sliders reach the page
through `sonora:control` (seek in seconds, volume 0-100).

This is not a macOS Notification Center / desktop WidgetKit widget: those can only come from
a native Mac app, and this one is an Electron shell.
