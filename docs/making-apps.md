# Making apps for OpenRange

An OpenRange app is a web page that runs on the TV. You publish your apps in a GitHub repository. An OpenRange user
pastes the repository's link into their control panel, and the apps show up on the TV's launcher. This guide covers
what such an app has to handle, how to lay out the repository, and how people install and update it. The manifest's
field-by-field reference is in [apps-repo.md](apps-repo.md).

## What an app is

- **A folder with an `index.html`** (plus its scripts, styles and images) inside your repository. The user's PC
  downloads the repository and serves the folder to the TV. Nothing has to be hosted anywhere.
- **Or a link** (`url`) to a page you host yourself. It is listed on the launcher, but the PC doesn't serve it.

Folder apps are served at `http://<owner>-<repo>.apps.openrange.lan/<folder>/`. Every repository gets its own address,
so your app can't read the data of OpenRange's own apps (the Jellyfin client's login, for example) or of other
repositories. Your app's `localStorage` belongs to your repository alone.

## The TV is not a modern browser

Apps run in the TV's built-in engine, which behaves like **Chrome 56** on a **1280×720** screen seen from a sofa and
driven by a remote control. Design and test for that:

| Area | What works | What doesn't |
|---|---|---|
| JavaScript | ES2017: `let/const`, arrow functions, classes, `async/await`, `fetch`, Promises | `?.`, `??`, object spread `{...a}`, class fields, ES modules (`import`), `globalThis`, `Object.fromEntries`. Transpile (e.g. esbuild `--target=chrome56`) or write ES5. |
| CSS | flexbox, custom properties (`var(--x)`), transforms, transitions, `-webkit-` prefixes | grid, flex `gap`, `aspect-ratio`, `:is()/:where()`, `:focus-visible`, `:focus-within`, `min()/max()/clamp()`, `rgb(R G B / a)`, `#rrggbbaa`, logical properties (`margin-inline-start`) |
| Screen | 1280×720 CSS pixels, no scrollbars, no mouse | hover effects (no pointer), tiny text. Use 20 px or more. |
| Video | `<video src="…">` with MP4, MKV, WebM or HLS (TS segments only); H.264 and HEVC up to 1080p, AAC, AC-3 | Media Source Extensions players (hls.js, dash.js, Shaka): they stutter and stall. No 4K, no DTS, no DRM. |
| Text | Latin text with a bundled font | The TV's own fallback font misplaces accents (ê, â, ô). Use the bundled Noto Sans (below). |

**The remote's keys** (`keydown`, `keyCode`):

| Key | keyCode |
|---|---|
| arrows ← ↑ → ↓ | 37, 38, 39, 40 |
| OK | 13 |
| Back | 8 |
| red, green, yellow, blue | 403, 404, 405, 406 |
| play, pause, stop | 415, 19, 413 |
| rewind, fast-forward | 412, 417 |
| digits 0–9 | 48–57 |

Back should always do something sensible. At your app's first screen, `history.back()` returns to the OpenRange
launcher.

## The OpenRange TV library (`/lib/`)

On your app's address, `/lib/` is served by OpenRange. It holds a small library (ES5, no dependencies) that handles the
remote, focus, notices and logging:

```html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=1280, height=720">
  <link rel="stylesheet" href="/lib/tv.css">   <!-- Noto Sans as font "openrange", focus ring, notices -->
</head>
<body>
  <h1>Clock</h1>
  <button class="focavel" id="refresh">Refresh</button>
  <button class="focavel" id="about">About</button>
  <script src="/lib/tv.js"></script>
  <script>
    tv.iniciar({ app: 'clock' });                                  // name used in the PC's logs
    document.getElementById('refresh').onclick = function () { tv.aviso('Refreshed'); };
    tv.ao('vermelho', function () { location.reload(); return true; });   // red key; true = handled
  </script>
</body>
</html>
```

- Elements with `class="focavel"` receive focus from the arrow keys (the nearest one in that direction). The
  focused element gets the class `foco`, and OK calls its `click()`. Back runs `history.back()`.
- A scrolling box (a horizontal row or a long list) gets `class="rolavel"`, so the focused element is scrolled into
  view inside it.
- `tv.ao(key, fn)` handles a key: `'ok'`, `'voltar'`, `'cima'`, `'baixo'`, `'esquerda'`, `'direita'`, `'vermelho'`,
  `'verde'`, `'amarelo'`, `'azul'`, `'play'`, `'pause'`, `'stop'`, `'retroceder'`, `'avancar'`, `'numero'` (any
  digit). Return `true` to stop the default action.
- `tv.focar(el)`, `tv.mover('baixo')`, `tv.focaveis()`, `tv.atual`: move or read the focus yourself.
- `tv.aviso(text, ms)` shows a notice at the bottom of the screen.
- `tv.json(url, function (err, data) { … })` is a GET with a timeout.
- `tv.log(...)` writes a line to the PC's log. Uncaught errors go there too, and they are also shown on the screen.

Using the library is optional. Any page that follows the limits above works.

## Laying out the repository

Put a manifest called `openrange-apps.json` at the root of the repository, with one folder per app:

```
my-openrange-apps/
├── openrange-apps.json
├── README.md
└── apps/
    ├── clock/
    │   ├── index.html
    │   ├── clock.js
    │   └── icon.png          192×250, shown on the launcher
    └── weather/
        ├── index.html
        └── icon.png
```

```json
{
  "name": "My OpenRange apps",
  "apps": [
    { "id": "clock", "name": "Clock", "description": "A big clock for the living room.",
      "folder": "apps/clock", "icon": "apps/clock/icon.png", "section": "Extras" },
    { "id": "weather", "name": "Weather", "folder": "apps/weather", "icon": "apps/weather/icon.png" },
    { "id": "news", "name": "News", "url": "https://example.com/tv/", "color": "#8b1e3f" }
  ]
}
```

- `id` is how OpenRange tracks an app across updates. Choose it once and don't change it. If you do change it, users
  get a new app and lose their settings for the old one.
- `name` and `description` appear on the launcher. `section` is the launcher row a new install goes into.
- Without an `icon`, OpenRange draws one from the name and `color`. Icons are PNG, JPEG, WebP or SVG, up to 300 KB,
  ideally 192×250.
- Build steps don't run on the user's PC. If you transpile or bundle, commit the built files.
- Keep the repository small: the PC downloads all of it (limits: 50 apps, 60 MB download, 200 MB unpacked, 8000 files).
  Files whose names start with `.` and symbolic links are not served.

Every field and limit is listed in [apps-repo.md](apps-repo.md).

## Installing and updating

1. On the PC that runs OpenRange, open the control panel (`http://localhost:8090/painel/`) → **Apps** →
   **Repositórios de apps**.
2. Paste the repository's link, `https://github.com/<owner>/<repo>`. To use another branch, paste
   `https://github.com/<owner>/<repo>/tree/<branch>` instead. Then press **Adicionar**.
3. The PC downloads the repository and checks the manifest. If the manifest has a problem, the panel says what's wrong.
   Otherwise the apps appear on the TV's launcher.
4. When you push changes, OpenRange notices: it checks GitHub when it starts and every 24 hours (users can change
   the interval), and shows an update banner on the TV's launcher and in the panel. Users install it from either one,
   or press **Atualizar para…** on your repository in the panel. OpenRange keeps the choices they made: each app's
   section and order, and whether it is hidden. Apps removed from the manifest disappear. The version that was
   installed before is kept, so users can go back to it (green key → **Opções** on the TV, **Editar** in the panel).
5. Users can hide apps they don't use. Hidden apps stay reachable from the **+** tile at the end of the launcher's
   first row.

Public repositories only: the PC downloads them without a GitHub login.

## Testing

- **On the TV**: add your repository in the panel. After each push, press **Atualizar** and reopen the app. Messages
  from `tv.log` and uncaught errors appear in the panel's **Logs** tab and in `logs/relatorios/eventos.jsonl` on the PC.
- **On a computer**: any desktop browser at 1280×720 works for layout and keys. Use the keyboard's arrows, Enter and
  Backspace. A modern browser will accept code that the TV rejects, so test on an old engine too. OpenRange's
  developers use Chromium 56 in a container (`tools/sim/chrome56.sh` in this repository).
- Details measured on the TV (fonts, video formats, keys) are in [tv-platform.md](tv-platform.md).
