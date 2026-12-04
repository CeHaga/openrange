# Cliente Jellyfin do OpenRange

App para a TV Philco (runtime da loja, ~Chrome 56, 1280x720). Servido pelo `tools/portal.py` em `/jellyfin/`.
TV platform rules: `docs/tv-platform.md`. Status/roadmap: `notes/STATE.md`. Old diary (J1–J6 detail):
`notes/archive/jellyfin-progresso.md`.

| Arquivo | Papel |
|---|---|
| `index.html` | estrutura e CSS |
| `jf.js` | API, servidores e sessões, perfil do aparelho, URLs de reprodução, trickplay, segmentos |
| `app.js` | telas (pilha), abas, teclado, servidores, login, ajustes, pareamento, protetor de tela |
| `player.js` | player (`<video src>` nativo), OSD, menu, legendas, áudio, fila, relatórios |
| `celular.html` | página aberta no celular pelo QR Code (gerenciar servidores) |
| `web.js` | modo web: a interface do próprio servidor num iframe (via `tools/jfweb.py`), reprodução no nosso player |
| `web/ponte.js` | injetado na página do servidor: NativeShell (+ NativeInterface/NativePlayer em interfaces não jellyfin-web), plugin de player, teclas, teclado na tela, histórico |
| `web/extras.js` | polyfills além do core-js para interfaces modernas convertidas (grid/gap, Intl, DOMRect…); só no modo de conversão |

## Teclas
- Geral: setas, OK, Voltar. Verde/amarelo/azul: ordem/filtro/visão nas bibliotecas. Play: tocar tudo.
- Ajustes: ←/→ muda a opção, OK abre a lista completa.
- Player: OK pausa (ou pula abertura), ←/→ −10/+30 s, 0–9 = 0–90 %, ↓ menu, amarelo legenda, azul áudio,
  verde info, vermelho modo compatível.

## Testes sem TV
`tools/sim/rodar.sh tudo` (credentials from `~/.cache/openrange/sim.env` or `JF_USUARIO=… JF_SENHA=…`)

## Rules (don't break)
- One handler per key (`tv.ao`): keys used both inside and outside the player are registered only in `app.js`,
  which delegates to `jfPlayer`.
- Video only through `<video src>`; HLS only with TS segments; text subtitles = WebVTT `<track>` in hidden mode, drawn by us in `#legenda-tela` (TV font misplaces ê), image subtitles
  burned in (restarts playback). A MKV's own text subtitles: the file plays through `/api/video?…&leg=-1` (all hidden
  from the TV, which would draw its default one and nothing else) and their text comes from `/api/video/legenda`,
  polled while it plays (`acompanharLegenda`); image ones show a notice.
- Direct play of what the TV can't decode (AV1, > 1080p, HDR, DTS/TrueHD…; the user's server can't transcode):
  `player.js` asks the PC (`decidirPc` → `/api/video/decidir?u=…&aud=N[&conv=1]`; `conv=1` when the server's stream
  info already says so) and plays the HLS playlist it answers (`tools/conversao.py`); `{}` → plays as before.
- Videos shorter than the server's `MinResumeDurationSeconds` (set to 30 s) never show in "Continuar assistindo".
- Caps: direct play 120 Mb/s, transcode 20 Mb/s (`VideoBitrate` in the URL); lower qualities also set
  `MaxWidth/MaxHeight` (720p ≤ 6 Mb/s, 480p ≤ 1.5 Mb/s), the server doesn't lower resolution from bitrate alone.
- Web mode: nothing from the server's page plays in it; `ponte.js` hands every Video/Audio to `web.js` → `jfPlayer`.
  Keys go to whoever owns the screen (`frente` in web.js); the bridge must never add real history entries.
  The page must run on Chrome 56: jellyfin-web 10.10 does as is; any other UI (AIOStreams) is converted by the
  proxy (`tools/jfweb_compat.py`: esbuild + CSS rewrite, polyfills = core-js + `web/extras.js`). After changing a
  conversion rule bump `VERSAO_REGRAS` (cache key and ETag), or TVs keep the old conversion. AIOStreams keeps the
  previous page under `[content-visibility:hidden]` (→ `max-height:0`); `ponte.js` gives the focus back to the
  element that opened our player when it closes.
- Web mode is the default when the server has its own web UI: on the first start with a server whose `web` flag is
  unset, `app.js` asks the PC (`/api/tem-web?s=`, GET `<s>/web/index.html`; 401/403/404/410 → no UI) and stores the
  answer (`jf.definirWeb`; a network error stores nothing and asks again next time). The first open of a server's
  page (`jf.webAbertos`) shows a loading screen that explains the wait (the PC converts the UI once) and how to go
  back (red key → "Usar a interface OpenRange neste servidor"); the iframe stays hidden until `ponte.js` says
  `desenhou` (body has text or media), with 4× the usual time-out.
- Simulation needs the local test user: `~/.cache/openrange/sim.env` (`JF_USUARIO`, `JF_SENHA`; outside git).
