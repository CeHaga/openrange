# Changelog

Newest first. Dates are when the change reached `main`.

## 2026-12-05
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
