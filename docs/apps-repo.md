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

## Updates and rollback

OpenRange checks every repository when it starts and then every 24 hours (**Procurar atualizações** in the panel
changes the interval). It compares the latest commit of the branch with the commit that was installed; for Nuvio TV,
the latest release with the installed one. When something is newer, a banner appears at the top of the TV's launcher
and of the control panel, with **Instalar**, **Lembrar amanhã** (hides it for 24 hours) and **Fechar** (hides it until
an even newer version shows up). The choice applies to both places.

Before an update replaces a repository, the installed version is kept. To bring it back:
- on the TV: select the app in the launcher, press the **green** key (**Opções**) → **Restaurar versão …** (or
  **Desfazer** on the banner right after an update);
- in the panel: **Editar** on the app, or **Restaurar…** on the repository.

Restoring again goes forward to the newer one. The TV's **Opções** menu also offers **Atualizar para …** (when an
update is known), **Procurar atualização agora** and **Ocultar/Mostrar no launcher**; on a store favorite,
**Tirar dos favoritos**.
The banner doesn't come back for the version that was undone, but the panel still lists it as available.

GitHub allows 60 checks per hour without an account, which is one per repository per check.

## How apps are served

A `folder` app is served at `http://<owner>-<repo>.apps.openrange.lan/<folder>/`. OpenRange's DNS answers
`*.apps.openrange.lan` with the PC. Every repository gets its own origin, so its pages can't read the storage of
OpenRange's own apps (for example, the Jellyfin client's tokens) or of another repository. On that host, `/lib/` is
OpenRange's TV library.

What the TV's browser can do, the remote's keys, the `/lib/` library and how to test are covered in
[making-apps.md](making-apps.md).
