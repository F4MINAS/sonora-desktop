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

Output lands in `out/`. Each target is built on its own OS: the GitHub Actions
workflow builds all three and attaches them to a release on a `v*` tag. The
Linux AppImage uses electron-builder's static runtime, so it launches without
libfuse2 on current distributions. CI starts every artifact once before
uploading: the macOS app, the AppImage and the installed deb on Ubuntu 24.04,
and the Windows installer. The macOS build requires macOS 13 Ventura or newer.

## Icons

`build/icon.svg` is the source. `npm run icons` renders `build/icon.png` (1024 px),
and electron-builder turns that into `.icns`, `.ico` and the Linux sizes.

## Signing

The macOS builds carry an ad-hoc signature, not a Developer ID, so macOS still
treats them as from an unidentified developer and quarantines the download: the
first launch needs
**System Settings → Privacy & Security → Open Anyway** (or
`xattr -dr com.apple.quarantine /Applications/Sonora.app`). Windows is unsigned,
so SmartScreen shows a prompt. Adding a Developer ID certificate and
notarisation later needs only the usual electron-builder secrets (`CSC_LINK`,
`CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`)
in the repo.

## What the shell does

- Persistent session (`persist:sonora`), so sign-in survives a restart.
- A stock Chrome user agent, so YouTube does not treat the app as an embedded
  browser.
- In-window navigation only for `sonora.kobaltdev.ltd`, `account.kobaltdev.ltd`,
  `discord.com` and `accounts.spotify.com`; every other link opens in the system
  browser.
- No Node in the page: `nodeIntegration` off, `contextIsolation` and `sandbox`
  on, no preload.
- A local “can’t reach Sonora” page when the server is down.
