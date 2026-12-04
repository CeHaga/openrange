# OpenRange app repositories

Reference for the manifest. For a step-by-step guide to writing apps, see [making-apps.md](making-apps.md).

Anyone can publish apps for OpenRange in a GitHub repository. In the control panel (tab **Apps → Repositórios de
apps**) paste `https://github.com/<owner>/<repo>` (or `…/tree/<branch>`); the PC downloads the repository, checks its
manifest and adds its apps to the launcher. **Atualizar** downloads it again (your choices — section, hidden, order,
TV home screen — are kept); **Remover** takes the repository and its apps away.

## Manifest: `openrange-apps.json` at the repository root

```json
{
  "name": "My OpenRange apps",
  "apps": [
    { "id": "clock", "name": "Clock", "description": "A big clock.", "folder": "apps/clock",
      "icon": "apps/clock/icon.png", "color": "#336699", "section": "Extras" },
    { "id": "news", "name": "News", "url": "https://example.com/tv/" }
  ]
}
```

| field         | required | meaning |
|---------------|----------|---------|
| `id`          | yes      | unique in the repository: lowercase letters, digits, `-`, up to 40 characters. Keep it stable: it links updates to the installed app. |
| `name`        | yes      | 1–60 characters, shown in the launcher |
| `description` | no       | up to 300 characters, shown at the bottom of the launcher |
| `folder`      | one of   | folder in the repository with an `index.html`: the app is served by the PC |
| `url`         | one of   | an `http(s)://` address: the app is hosted elsewhere |
| `icon`        | no       | PNG, JPEG, WebP or SVG in the repository, up to 300 KB, ideally 192×250 |
| `color`       | no       | `#rrggbb` background of the generated icon (when there is no `icon`) |
| `section`     | no       | launcher section for a new install (the user can change it) |

Limits: 50 apps, 60 MB download, 200 MB unpacked, 8000 files. Symbolic links and files starting with `.` are not served.

## How apps are served

A `folder` app is served at `http://<owner>-<repo>.apps.openrange.lan/<folder>/` — OpenRange's DNS answers
`*.apps.openrange.lan` with the PC. Every repository gets its own origin, so its pages can't read the storage of
OpenRange's own apps (e.g. the Jellyfin client's tokens) or of another repository.

On that host `/lib/` is OpenRange's TV library, usable by your app:

```html
<link rel="stylesheet" href="/lib/tv.css">
<script src="/lib/tv.js"></script>
<script>
  tv.iniciar({ app: 'clock' });        // arrow-key focus over .focavel elements, remote keys, logs to the PC
  tv.ao('vermelho', function () { location.reload(); return true; });
</script>
```

## Writing apps for the TV

The TV runs apps in an engine like **Chrome 56** at 1280×720 (see `docs/tv-platform.md`):
- JavaScript up to about ES2017: no `?.`, `??`, object spread, class fields, ES modules. Transpile if you use them.
- CSS: flexbox and custom properties work; **no grid, no `gap`**, no `aspect-ratio`, no `:is()/:where()`.
- Video only through `<video src>` (MP4/MKV/WebM files, HLS with TS segments); no MSE players.
- Remote keys: arrows 37–40, OK 13, Back 8, red/green/yellow/blue 403–406, media keys 412–417.
- Use a bundled font for text with accents (the TV's fallback font misplaces them); `/lib/fontes/` has Noto Sans.
