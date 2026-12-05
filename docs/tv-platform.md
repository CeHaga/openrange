# TV platform reference

Verified facts about the TV. Edit in place when something new is confirmed; no history here.
Evidence: `notes/archive/achados-2026-11.md` (grep by time, e.g. `18:53`).

## Device and network
- Philco PTV42G70N5CF-VA, made by Changhong (UPnP), MStar SoC (update host OUI 00:14:B9, module 0x1122),
  armv7l, 4 cores, 1280x720, DPR 1, ~133 MB JS heap. Firmware v1.1.11 (build 2022-06-21).
- LAN: PC 192.168.15.69 (`enp5s0`), TV 192.168.15.70 (was .13) on **Wi-Fi** (~77 Mb/s PC→TV measured),
  gateway 192.168.15.1. firewalld zone `FedoraWorkstation` opens only 1025–65535 by default → 53/80/443 are
  opened at runtime for the TV's IP only (`tools/firewall.sh`); the phone page uses :8090 because other devices
  can't reach 80.
- Host (Bazzite) SELinux is **enforcing**: systemd (`init_t`) can't execute or append to `user_home_t` files
  (verified with `sesearch` on the host policy) → system units run `/usr/bin/bash|python3 <script>` and log
  to the journal.
- The TV honors the manual DNS and asks only for A records. TV clock runs in **UTC**.
- Manual network setup has **one DNS field** (no DNS 2). With DNS = PC and the PC/service off, the TV has no DNS
  at all: the store and everything else fail with a network error (TV check 2026-11-16).
- **DNS setup (recommended):** router DHCP DNS1 = PC, DNS2 = 1.1.1.1, TV network on automatic (TV check
  2026-11-16, Vivo Fibra router): with the service up the store button always opens our launcher (the TV sticks
  to DNS1); with it stopped the original store opens and other devices keep browsing. Other devices hit firewalld's
  reject on :53 (port opened only for the TV IP) and use DNS2. Needs fixed IPs for PC and TV (DHCP reservation).
- DIAL 2.2 at `http://<TV_IP>:56789/apps/` (YouTube, Netflix only). SSDP `quick_ssdp/1.1`.
- The TV does **not answer ICMP ping** even when on; TCP 56789 (DIAL) does → used as the "TV is on" probe.

## Portal (NetRange)
- Store front-end: opened as `https://ver.netrange.com/portals.portal-frontends-v3/master/v1/index.html?portal=…`,
  which loads `…/2055/index.html` (theme `…/2055/themes/dogue/`). APIs: `https://api-portal-v3.netrange.com/portal/v3/`
  `configlang` (texts, start-page blocks in `specials`), `configstatic` (icon `base_url`), `apps` (catalog).
- **Both domains accept a self-signed cert** (TLS 1.2, SNI sent) → the TV does not validate certificates.
- Apps always open through `appredir?AppId=<id>` → 302 `Location`, in the same window and same runtime.
  `native://` URLs go to `Netrange.launch` instead.
- Front-end filters: drops apps tagged `netflix`; needs `in_target_countries` or `global`; drops `geoblocked`;
  `sticky` apps first (by `sticky_order`), then by name.
- Our app ids: 99000x (`config/openrange.json`). The store is replaced by our launcher; `&openrange=loja` lets the
  real store through.
- Third-party web apps own the Back key (8) on their pages; we can't intercept it. Web Video Caster (BBC TAL,
  `exit/closewindow`) only leaves through its own exit button (`window.close()` → store URL → our launcher).
- Apps that handle Back themselves (Plex) exit to the store URL → with the store replaced, they land on
  our launcher.
- Netflix's row on the home screen comes from `preapp.prod.cloud.netflix.com` (NRDP, in firmware):
  can't change without firmware. Never redirect Netflix domains.

## Runtimes
|                 | Store runtime "QJY" (runs all our apps)              | Sraf Browser                         |
|-----------------|------------------------------------------------------|--------------------------------------|
| UA              | `Chrome/56.77.34.5 … QJY/2.0 PTK5.1 NETRANGEMMH`      | `Chrome/47.0.2526.106 … SRAF/4.0`    |
| JS              | ~ES2017 (async/await, Proxy, WASM); no `?.` `??` spread, no modules | ES2015 partial, no async/destructuring |
| CSS             | flex, variables, sticky, filter; **no grid, no gap** | flex; no grid, no variables          |
| MSE             | H.264 + AAC/AC-3/E-AC-3 (but see Video)              | none usable                          |
| EME             | Widevine, PlayReady, ClearKey                         | Widevine, ClearKey                   |
| Natives         | `QjyScript`, `oipfObjectFactory`, `external`          | `oipfObjectFactory`                  |
- Our code: **ES5 + Promise, no build step, no `?.`/`??`/grid/gap/modules**.
- Keys (QJY, measured): arrows 37–40, red 403, green 404, yellow 405, blue 406 (`key: "Unidentified"`),
  digits 48–57, Play 415, Pause 19, **Back 8** (`Backspace`; `history.back()` returns to the store),
  OK 13 (`Enter`), stop 413, rewind 412, fast-forward 417 (media keys: `key: "Unidentified"`).
  Not seen: a combined play/pause key (10252 mapped just in case; `tv.js` also maps 27/461/10009 to Back).
  Current full map: `www/lib/tv.js`.
- `navigator.language` = `pt-PT`.
- Fonts: the TV's fallback font misplaces diacritics (ê â ô) → always use the bundled Noto Sans
  (`www/lib/fontes/`). Glyphs known safe: ● ○ ▶ ✓ ♥ ← · ‹ ›. Missing (render as boxes): ⌫ ⇧ ▣.
- Performance: parsing 200k JSON objects ≈ 2.8 s → paginate lists (Jellyfin grid: 60 per page).

## Video — only `<video src>` (native hardware player)
- Direct play: containers mp4, mkv, mpegts, webm. Video H.264 ≤ 1080p60, HEVC 8/10-bit ≤ 1080p, VP9 (webm).
  Audio AAC ≤ 5.1, AC-3, E-AC-3, MP3, FLAC, Opus (webm).
- Not supported: 4K (audio plays, picture black), AV1 (same: sound only, black picture; 2026-12-03, 1080p 10-bit),
  DTS, Vorbis. `videoWidth` still reports a size for them.
- The native player gives up on a file whose first byte takes ~6 s (`MEDIA_ERR_SRC_NOT_SUPPORTED`, code 4; seen twice
  with debrid links through the PC, 6.3/6.4 s) → the PC keeps each file's first 1 MB and answers from it at once.
- Seeking right after a new `src`'s `loadedmetadata`, before it has played, can wedge the player for good
  (readyState 1, data keeps flowing or no request at all; Nuvio reports `startup-stall`); a seek during playback takes
  ~1 s. Seen repeatedly after a src swap, and once on Nuvio's own resume (AV1 file, so maybe codec-related).
- Chrome 56 has no `font-display`: text in a web font that isn't loaded yet is invisible for up to 3 s (an empty
  notice box on the TV) → keep such an element in the DOM from the start (hidden with `visibility`, not `display`).
- `fetch` with a Range header to another origin (debrid video hosts) fails on CORS: anything that must read a video's
  bytes in the page (e.g. the OpenSubtitles hash) goes through the PC.
- MKV with several audio tracks: plays one (the first flagged default, else the first) and `audioTracks` lists only
  that one, labelled "Audio Track" (setting `enabled` does nothing useful). Hiding the other audio tracks in the header
  (TrackType 0x21, as for subtitles) stalls it (readyState 1); swapping TrackNumbers between its track and the wanted
  one (same CodecID) plays the wanted one (2026-12-03, EAC3 en → fr confirmed by ear).
- Native HLS: **TS segments only** (fMP4 → `MEDIA_ERR_SRC_NOT_SUPPORTED`). A src is taken as HLS only when its URL
  contains "m3u8": a 302 from another URL to a playlist fails (error 4 right after the playlist fetch; absolute
  Location and `audio/mpegurl` don't help). VOD playlist (ENDLIST) → duration, seek and a resume seek at
  `loadedmetadata` all work (2026-12-04: start 2.5–2.9 s, seek to 20:00 ~6 s with a PC transcode restart).
- HLS segments (2026-12-04, PC conversion): the player fetches ~30 s ahead of playback; a segment request with no
  response headers after 2.0 s is dropped and retried, 4 tries, then it moves on to the next segment (headers sent at
  once and the body later is accepted: 2.9 s waits played fine). Setting `currentTime` blocks the page's main thread
  until the target segment arrives (1–2 s from disk, ~5 s when the PC restarts ffmpeg); pausing first doesn't help;
  sets made while a seek is still under way return at once, but the player then runs them one after the other
  (~1.7 s each: 6 Nuvio presses = picture back 10 s later) → apps must gather seeks and set `currentTime` once.
- Live HLS (PC browser capture, 2026-12-04): a fresh start plays ~4.5 s behind the newest segment (0.5 s segments or
  a 1–2 segment window: no better); every stall adds to it for good (seen 8–9 s). Setting `currentTime` inside the
  live stream wedged the player (readyState 1, never recovered); setting the same src again restarted it in ~2 s but
  once sat at readyState 2 for over a minute → no automatic catch-up. Pausing the `<video>` and playing it again
  minutes later works, and `#EXT-X-DISCONTINUITY` (a cut stretch) plays straight through (19–20 s, no stall).
  A fake long VOD playlist of segments still being made (the "vod" style) froze the page for good, keys dead,
  twice → TV unplugged; never use it on the TV. The page can't read the video's pixels (canvas gets black).
- PC transcoding (`tools/conversao.py`): AV1/4K/HDR → H.264 1080p + AAC as HLS VOD, 4 s segments made on demand;
  the apps ask `/api/video/decidir` (Nuvio: `/openrange/video/decidir`) before setting src.
- Subtitles: external WebVTT via `<track>` loads fine, but the native cue renderer uses the TV font (misplaced
  circumflex) → track in `hidden` mode, cues drawn by `player.js` in `#legenda-tela` with Noto Sans. Image subs → burn in.
- Embedded MKV/WebM text subtitles: the native player draws the file's default one by itself and exposes no
  `textTracks`, so a page can't turn it off; a track kept in the header for it to draw is NOT drawn either
  (2026-12-03, "mantida a 18ª" → nothing). → the PC hides every embedded subtitle in the Tracks header on the way
  (`tools/mkvfiltro.py`, `/api/video`, Nuvio's `/openrange/video`) and extracts their text from the clusters it
  proxies (`/api/video/legenda`, polled); the page draws the user's pick itself.
- Text fields: the TV has its own on-screen keyboard (white, alphabetical) that opens on OK in an editable
  `<input>`, ahead of the page's key handlers (2026-12-03, two keyboards in Nuvio). A `readOnly` field doesn't open it
  (Nuvio's `teclado.js`, AIOStreams' TV mode).
- `canPlayType` is not the truth: in QJY it says no to HEVC, yet `<video src>` plays HEVC (test by playing).
- Video inside a CSS-transformed (scaled) iframe: Nuvio playback was heavy and crashed the app, once rebooting the
  TV (2026-12-03); the video is now kept in the top page, unscaled (fix not yet confirmed on the TV).
- Unloading a playing `<video>` (`removeAttribute('src')` + `load()`) can block the main thread for seconds
  (Nuvio 2026-12-03: 1.1 s and 7.3 s, HEVC from the PC proxy, connection already closed) → defer it until the next
  screen has been drawn.
- First frame 1.5–2.7 s, seek 0.3–1.7 s. `videoWidth`, fps and dropped-frame counters are meaningless on
  the native player (they show the box size / zeros).
- **Never MSE** (hls.js/dash.js/Shaka): ~30% dropped frames and stall loops after seek.
- Known issue: tiny audio cuts in the user's HEVC 1080p60 VFR game recordings (AAC copied). Ruled out:
  network, server, container, video decoder (720p transcode still cuts). Next idea: transcode audio only.

## DRM
Widevine/PlayReady in QJY only help the official players of those services. Our apps can't play
protected content; Netflix/Crunchyroll-type services are out of reach this way.

## Jellyfin (seen on the local test server 10.10.7 and the user's own server)
- CORS `*`; Quick Connect on. `MinResumeDurationSeconds` lowered to 30 (default 300 hid short videos).
- Caps in our client: direct play 120 Mb/s, transcode 20 Mb/s (`VideoBitrate` in the URL); lower quality needs
  `MaxWidth/MaxHeight` in the URL (bitrate alone doesn't lower resolution): 720p ≤ 6 Mb/s, 480p ≤ 1.5 Mb/s.
- The user's own server is a Jellyfin-compatible endpoint that **can't transcode**: it ignores
  `EnableDirectPlay=false` and bitrate caps and always answers DirectPlay. The client detects it, says so, and
  hides the quality options for that server.
- `/MediaSegments` is empty without a plugin → skip-intro falls back to chapter names.
- The user's own server (AIOStreams endpoint) serves its own React/Tailwind 3 web UI at `<base>/web/` (not
  jellyfin-web), assets at the site root (`/jellyfin-web/static/…`). As shipped it does not parse on Chrome 56; after
  the proxy's conversion it runs (Chromium 56 simulator). Stock jellyfin-web 10.10.7 runs on Chrome 56 as is.
- Chrome 56 lacks (seen with converted modern UIs): CSS grid (57), flex `gap` (84), `rgb(R G B / a)` (65),
  `min()/max()/clamp()` (79), `env()` (69), `dvh/svh`, logical properties (`margin-inline-start`, 69+),
  `aspect-ratio` (88), `:is/:where` (88), `:focus-visible`, unprefixed `mask-image` (only `-webkit-mask-*`),
  `place-*` shorthands (59; and `align-content` is skipped on a one-line abspos flexbox), `content-visibility` (85),
  `#rrggbbaa`/`#rgba` (62), empty custom properties without a space (`--x:;` is dropped, `--x: ;` works) and
  empty `var(--x,)` fallbacks (Tailwind's ring/gradient chains die on both);
  JS: DOMRect (61; `getBoundingClientRect()` returns a ClientRect, without `x`/`y`), DOMMatrix (WebKitCSSMatrix exists),
  `focus({preventScroll})` (64; options ignored, it scrolls), page scrolling through `<body>` (`scrollingElement`;
  `documentElement.scrollTop` reads 0 and ignores writes until 61), `animation.effect` (75),
  `IntersectionObserverEntry.isIntersecting` (58), `scrollTo({…})` (61), `animation.finished/ready` and
  `getAnimations` (84; `element.animate()` exists, its result is an EventTarget, no `window.Animation`), Intl.ListFormat/
  RelativeTimeFormat/PluralRules/DisplayNames/Locale/Segmenter, BigInt, RegExp `\p{…}`, ResizeObserver, AbortController.
  Custom properties (49) and `:-webkit-any()` work, but a custom property changed in an ancestor's `style` attribute
  doesn't restyle descendants already drawn (seen in the Chrome 56 simulator with Nuvio's subtitle settings; new
  elements take the new value).
- QJY has WebAssembly (stock Chromium 56 only behind a flag) with **non-configurable** `CompileError/LinkError/
  RuntimeError`: core-js 3 dies redefining them (for `Error.cause`) unless the define is guarded (jfweb_compat PREAMBULO,
  Nuvio's `openrange/plataforma.js`). Without the guard, polyfills after that point are missing (e.g. `Object.fromEntries`).
  The simulator emulates it on every page (`cdp.js` `c.comoTV()`).
