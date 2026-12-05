# Changelog

Newest first. Dates are when the change reached `main`.

## 2026-12-05
- **Updates for repository apps**: OpenRange checks GitHub when it starts and every 24 hours (configurable in the
  control panel) and shows a banner at the top of the TV's launcher and of the panel: install now, remind tomorrow or
  close. Updates install from the TV or the panel.
- **Crunchyroll**: "Pular abertura" (and credits/recap) stays available for the whole segment, above the progress
  bar; both hide after a few seconds without a key, and any key brings them back. Before, the button vanished after a
  few seconds and left the progress bar stuck on screen. After one of Crunchyroll's own ads, the bar showed a wrong
  length (a few minutes) and seeking stopped there: the time now comes from the site's own timeline.
- **Rollback**: the version an update replaces is kept. Restore it on the TV with the green key on the app
  (**Opções** → Restaurar versão…), in the panel under the app's **Editar**, or from the banner right after the update.
- **Opções** on the TV (green key on an app): update, restore the previous version, look for an update now,
  hide/show the app; on a store favorite, remove it from the favorites. The blue key (feature test) is gone from the
  launcher.
- Docs: new `docs/navegador.md` (sites through the PC: keys, how it works, adding a site, limits); the changelog
  moved from the README to this file; the Jellyfin client's README is in English.

## 2026-12-04
- **Sites through the PC** (Crunchyroll): a Firefox on the PC, invisible, shown on the TV with remote navigation and
  the TV's own player (audio/subtitles/speed/quality menus, next episode, instant pause/resume). Firefox closes with
  the app and reopens on the site's home.
- Every OpenRange page on the TV can be driven from the PC (`tools/tvctl.py`), for debugging.
- Nuvio TV no longer pops its own "App Update" dialog over the home (the control panel updates Nuvio).
- The PC's sound menu no longer keeps an "OpenRange-TV" output after the app closes.
- **Video conversion by the PC** (Nuvio TV and Jellyfin): AV1, 4K, HDR and DTS/TrueHD files the TV can't play are
  converted on the fly (NVIDIA GPU when there is one, HDR tone-mapped), with seeking and resume. One switch in the
  control panel turns it off.
- **Nuvio TV**: several ←/→ presses in a row become one seek (the picture comes back about 3 s after the last press);
  slow 4K sources no longer pop up the source list; switching the audio language of a converted video stops the
  old conversion at once.

## 2026-12-03
- **Nuvio TV** app: the official web release runs on the TV (scaled 1080p frame, CSS grid fallbacks, on-screen
  keyboard, faster stream lists, focus that no longer gets lost in long source lists, a quick exit from the player).
  Through the PC: the file's own subtitles (PT-BR included) as selectable tracks, OpenSubtitles results for addon
  subtitles, audio language switching on multi-audio MKV files, a notice for AV1/4K sources the TV can't show.
  Subtitle style settings apply. Auto-play and trailers stay off on this TV even when the account syncs them on.
- **Jellyfin**: the server's own web interface can run on the TV (web mode, with playback in our player); embedded
  MKV subtitles extracted by the PC; room for the focus zoom; library tiles show their type.
- **Apps from GitHub repositories** in the launcher, hidden apps and an "all apps" tile; `docs/making-apps.md`.

## 2026-11-16
- One-command install and update: `install.sh` downloads `main`, installs the service, and on later runs applies only
  what changed, keeping your settings.
- First public version: launcher replacing the store, Jellyfin client, phone pairing by QR code, control panel,
  installer for Fedora/Debian/Ubuntu, router DNS setup with automatic fallback to the original store.
