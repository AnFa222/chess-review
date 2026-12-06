# Chess Review, web version

The Chess Review desktop app, running entirely in the browser: Stockfish runs in Web Workers on the visitor's own device, so there is no server to pay for and no game leaves the page.

A separate copy of the desktop app's code (`core/` and `ui/`), plus two browser-only files in `web/` that replace Electron's main process (`api.js`) and the engine driver (`engine.js`). Changes to the desktop app are not picked up automatically.

## Try it

```
npm install
npm run build
npm run serve
```

Then open http://localhost:8080. `npm test` checks the build and the packed code.

## Publish on GitHub Pages

1. Create a **public** repository (the GPL requires the source to be available) and push this folder to its `main` branch.
2. In the repository, open **Settings > Pages** and set **Source** to **GitHub Actions**.
3. The workflow in `.github/workflows/pages.yml` builds and publishes the site. The address appears in the workflow run, usually `https://<user>.github.io/<repository>/`.

The engine files are not stored in the repository: the workflow takes them from the `stockfish` package.

## Engines

| | Download | Notes |
|---|---|---|
| Fast (default) | about 2 MB | Lite network. Quicker to start, less exact scores |
| Strong | about 99 MB, once | Full network, the same as the desktop app. Gave identical results on the test game |

Each review runs several engines in parallel, chosen from the device's processors and memory (at most 8 for Fast and 4 for Strong).

## Limits

- Phones are supported but tested only in a desktop browser with a phone-sized window, not on real devices.
- Memory is the constraint: the Strong engine needs roughly half a gigabyte per copy.
- Browsers may refuse game downloads from sites that do not allow it; Lichess and Chess.com do.

## Licence

GPL-3.0-or-later, because it includes Stockfish. See `LICENSE`, `NOTICE.txt`.

## Phones and tablets

The page scales down: below 820 pixels wide (or on a phone held sideways) the board and panel stack or sit side by side, buttons are larger, and pieces can be tapped or dragged. On a phone the site runs fewer engine copies (3 for Fast, 1 for Strong), hides the Windows download button, and recommends Fast, because browsers close pages that use too much memory.

## The Windows app

`desktop/` holds the Electron app (the same review code with Stockfish running as a separate program). Pushing a tag such as `v0.5.4` runs `.github/workflows/release.yml`, which builds the installer and the portable `.exe` on a Windows machine and attaches both to a GitHub release. The **Desktop app** button on the site then links straight to the installer.

```
git tag v0.5.4
git push origin v0.5.4
```

Building on a Windows PC without developer mode can fail while electron-builder unpacks its signing tools; add `-c.win.signAndEditExecutable=false` to build locally, at the cost of the file icon.

The app icon is drawn by `desktop/scripts/make-icon.js`; the knight is the white knight of the cm-chessboard piece set (CC BY-SA 3.0).
