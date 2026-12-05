# Sites through the PC

Some sites can't play on the TV. The TV's browser has no working DRM, and the sites need a modern engine. OpenRange
runs those sites in an **invisible Firefox on the PC** and shows them on the TV. Crunchyroll is the first site
(launcher tile "Crunchyroll (pelo PC)", `/navegador/?site=crunchyroll`). Nothing appears on the PC's screen or comes
out of its speakers, so the PC stays usable while the TV watches.

## Requirements
- `ffmpeg`, and PipeWire or PulseAudio (`pactl`).
- An X server of its own: `Xvfb`, or `cage` + `Xwayland`. Bazzite has no Xvfb; cage works there.
- **Firefox ESR**, downloaded once from Mozilla into `~/.cache/openrange/navegador/firefox`. ESR accepts OpenRange's
  unsigned extension, and Firefox downloads Widevine by itself.
- A Crunchyroll account; watching needs Premium.

## Logging in
In the control panel, find the card **Navegador no PC** and press **Abrir no PC para entrar nas contas**. The same
Firefox, with the same profile, opens as a normal window on the PC. Log in there and close the window. The login is
kept in the profile (`~/.cache/openrange/navegador/perfil`).

## On the TV
| Where | Key | Does |
|---|---|---|
| Pages | arrows | move the yellow ring between the page's links and cards. Rows scroll with the ring. |
| Pages | OK | open what the ring is on; on a text field, open the on-screen keyboard |
| Pages | Back | the site's own Back; on the site's first page, return to the OpenRange launcher |
| Video | OK | pause / resume at once. During an intro, recap or credits: skip it (see below) |
| Video | ← / → | seek. The bar moves at once; the picture follows about 1 s later. |
| Video | ↑ / ↓ | the player panel: pause, audio, subtitles, speed, autoplay, quality, next episode |
| Video | red | the site's own player controls; red again (or Back) returns to the video |
| Video | Back | hide the bar, then leave the video |

**Skipping intros (Crunchyroll).** The site shows its own "Pular abertura" button for only a few seconds. OpenRange
reads the episode's segments from Crunchyroll (`static.crunchyroll.com/skip-events/production/<id>.json`: intro,
recap, credits, preview) and offers "OK: Pular…" for the whole segment. When a segment starts, the bar comes up with
the orange pill above it, and both hide after 8 s without a key. Any key brings them back. While they are hidden, OK
only shows them; while they are on screen, OK skips: it clicks the site's button while that is live, else seeks to
the segment's end (for the credits, the end of the episode).

**Time and length (Crunchyroll).** The bar's time and length come from the site's own timeline (`tempo()` in the
adapter). After a pre-roll ad, the page's `<video>` reported only the buffered part as its duration (278 s of a 23:45
episode), which also capped seeks.

Leaving the app works like closing an app. Back on the first page, red outside a video, the Home button, or 60 s
with no TV requests all close Firefox, its display and its sound output. The next start opens on the site's home.

## How it works
- **Server**: `tools/navegador.py` (design notes in its docstring), served by the portal under `/api/nav/*`.
- **Display**: a 1920x1080 X server of its own (Xvfb, or Xwayland inside a headless cage). Firefox is held to X11,
  so it never opens on the desktop. Zoom 1.5 lays the page out at 1280x720 CSS px, like the TV.
- **Sound**: a PipeWire null sink named "OpenRange-TV" (`openrange_nav`). Firefox plays into it, and ffmpeg records
  its monitor. The sink is removed when the app closes. A sink left behind by a crash is taken over and removed.
- **Extension** (`tools/navegador_ext/`):
  - `fundo.js` talks to the portal (long poll, loopback only, with a secret).
  - `pagina.js` draws the focus ring, turns down cookie banners, and reports the video's state.
  - `sites.js` holds one adapter per site.
- **Pages**: the TV shows JPEG frames of the screen (1280x720). Each frame request waits for a frame that differs
  from the one shown, so a key press appears as soon as the page redraws.
- **Video**: when the page plays a big video, the TV switches to a live H.264 + AAC capture. The capture is HLS
  with 1 s TS segments (NVENC when there is an NVIDIA GPU), played in the TV's native `<video src>`.
  - Pause: the TV freezes its own video at once.
  - Resume: the TV plays on from its buffer. The PC cuts the segments captured while the page was paused out of the
    live playlist and marks the cut with `EXT-X-DISCONTINUITY`.
- **Player panel**: the site's own player controls are hidden by CSS. Subtitles are drawn into the picture, so they
  stay. The adapter opens the site's menus out of sight, reads their items, and clicks the one chosen on the TV.
  On Crunchyroll an audio change loads another watch URL at the same position, and the TV reads the menus again.

## Adding a site
1. Add it to `SITES` in `tools/navegador.py` (name, start URL, domains).
2. Write its adapter in `tools/navegador_ext/sites.js`. Every field is optional, and the header comment lists them:
   - targets for the ring (`focaveis`, `ignorar`, `mover`, `inicial`);
   - keys (`ok`, `voltar`, `teclaVideo`);
   - `modo()` (video or pages) and `tituloVideo()`;
   - `semUi` (CSS selector of the site's controls to hide during video);
   - `player()` (the panel's menus);
   - `seek()` (seek through the site's own player).
3. Add a launcher tile with the URL `/navegador/?site=<name>`.
4. The simulation gate (`tools/sim/navegador.py`, `navegador-tv.js`) runs the real Firefox against a local test
   site. Check the new site with `tools/navctl.py` and, on the TV, with `tools/tvctl.py`.

## Limits
- DRM in a Linux browser caps quality: Prime Video SD, the others about 720p.
- The TV plays about 4.5 s behind the page, and each stall adds to that. Pause and resume are instant anyway; seeking
  waits for the stream.
- The TV's player can't catch up by itself:
  - setting `currentTime` inside a live HLS stream wedges it;
  - reloading the source can leave it stuck for a minute;
  - a long "VOD-style" playlist froze the TV (only a power cut recovered it).

  So the TV never does any of these. See `docs/tv-platform.md`, section "Video".
