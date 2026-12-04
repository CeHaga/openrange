/* OpenRange platform layer for Nuvio TV (tools/nuvio.py). Runs before Nuvio's own scripts. ES5: the TV is Chrome 56.
 *  - Nuvio's "browser" platform: its keys already include Back = 8 (this TV); colour/media keys are the standard codes.
 *  - Leaving the app (the browser platform calls window.close()) → the OpenRange launcher.
 *  - The TV's clock runs in UTC: dates are shown in the PC's time zone (__OPENRANGE__.fuso, minutes east of UTC).
 *  - Page errors and console.error → the PC log (logs/relatorios/eventos.jsonl, app "nuvio").
 *  - hls.js/dash.js are replaced by present-but-unsupported stubs (assets/libs/ here): every stream plays in the TV's
 *    native player through <video src>; MSE players drop frames and stall on this TV.
 *  - QJY's WebAssembly error classes are non-configurable: core-js dies redefining them (then Object.fromEntries… are
 *    missing and Nuvio "could not start"). While core-js loads, a property it can't define is skipped
 *    (openrange/depois-corejs.js ends that window), as in the Jellyfin web mode (tools/jfweb_compat.py).
 */
(function () {
  'use strict';
  var w = window, cfg = w.__OPENRANGE__ || {};
  w.__NUVIO_PLATFORM__ = 'browser';
  w.__NUVIO_OPENRANGE__ = true;

  // --- PC log -------------------------------------------------------------------------------------------------
  var enviados = 0;
  function enviar(tipo, msg) {
    if (tipo !== 'desempenho' && enviados++ > 200) return;
    try {
      var x = new XMLHttpRequest();
      x.open('POST', '/relatorio', true);
      x.setRequestHeader('Content-Type', 'application/json');
      x.send(JSON.stringify({ tipo: tipo, app: 'nuvio', msg: String(msg).slice(0, 600), quando: new Date().toISOString() }));
    } catch (e) { /* no network */ }
  }
  w.__orLog = function (msg) { enviar('log', msg); };
  w.addEventListener('error', function (ev) {
    enviar('erro', (ev.message || 'erro') + ' @ ' + String(ev.filename || '').replace(location.origin, '') + ':' + ev.lineno);
  });
  w.addEventListener('unhandledrejection', function (ev) {
    var r = ev && ev.reason;
    enviar('erro', 'promise: ' + (r && (r.stack || r.message) || r));
  });
  if (w.console && console.error) {
    var errOriginal = console.error;
    console.error = function () {
      try {
        var a = arguments[0];
        enviar('log', 'console.error: ' + (a && a.stack ? a.stack : Array.prototype.map.call(arguments, String).join(' ')));
      } catch (e) {}
      return errOriginal.apply(console, arguments);
    };
  }
  // --- videos through the PC (the TV's own subtitles) ----------------------------------------------------------
  // The TV's native player draws a MKV's embedded default subtitle by itself, under Nuvio's own (the user saw both).
  // Video files from addons are loaded through the PC (/openrange/video, tools/mkvfiltro.py), which hides the file's
  // subtitle tracks byte for byte, or just redirects when there is nothing to hide. Nuvio still reads its own URL back
  // from src/currentSrc. HLS/DASH playlists and plain MP4 go direct.
  var VIA = '/openrange/video?u=', vistos = {};
  function viaPc(url, tipo) {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || /mpegurl|dash/i.test(tipo || '')) return '';
    var a = document.createElement('a');
    a.href = url;
    if (a.host === location.host || /\.(m3u8|mpd|ts|mp4|m4v|mov|mp3|aac|m4a)$/i.test(a.pathname)) return '';
    if (!vistos[a.host]) { vistos[a.host] = 1; enviar('log', 'vídeo pelo PC (legendas do arquivo ocultas): ' + a.host); }
    return location.protocol + '//' + location.host + VIA + encodeURIComponent(url);
  }
  function original(url) {           // the addon's URL (fully encoded in ours, so the first & ends it: &aud=…)
    if (typeof url === 'string' && convertidos[url.split('?')[0]]) return convertidos[url.split('?')[0]];
    var i = typeof url === 'string' ? url.indexOf(VIA) : -1;
    return i < 0 ? url : decodeURIComponent(url.slice(i + VIA.length).split('&')[0]);
  }
  // A file this TV can't play (AV1, 4K, HDR, DTS…) is converted by the PC into HLS (tools/conversao.py), when that
  // is on in the control panel. The TV's player takes HLS only from a URL with "m3u8" in it (2026-12-04: a redirect
  // from our URL to the playlist failed), so the PC is asked before the src is set — synchronously, as src is a
  // setter; the PC answers within 5 s whatever happens. Nuvio still reads the addon's URL back (convertidos).
  var convertidos = {};
  function destino(url, aud) {
    var pc = location.protocol + '//' + location.host + VIA + encodeURIComponent(url) + (aud >= 0 ? '&aud=' + aud : '');
    try {
      var x = new XMLHttpRequest(), t0 = Date.now();
      x.open('GET', LEG + 'decidir?u=' + encodeURIComponent(url) + (aud >= 0 ? '&aud=' + aud : ''), false);
      x.send();
      var r = x.status === 200 ? JSON.parse(x.responseText) : {};
      if (r && r.hls) {
        var hls = location.protocol + '//' + location.host + r.hls;
        convertidos[hls.split('?')[0]] = url;
        enviar('log', 'fonte convertida pelo PC (' + r.motivo + '), decidido em ' + (Date.now() - t0) + ' ms');
        return hls;
      }
    } catch (e) {}
    return pc;
  }
  var dSrc = w.HTMLMediaElement && Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
  ['HTMLMediaElement', 'HTMLSourceElement'].forEach(function (nome) {
    var P = w[nome] && w[nome].prototype, d = P && Object.getOwnPropertyDescriptor(P, 'src');
    if (!d || !d.set || !d.configurable) return;
    Object.defineProperty(P, 'src', { configurable: true, enumerable: d.enumerable,
      get: function () { return original(d.get.call(this)); },
      set: function (v) {
        var pc = viaPc(v, this.type), el = this;
        soltarSeek(el);
        if (pc) pc = destino(v, -1);
        d.set.call(this, pc || v);
        if (el instanceof HTMLMediaElement) legendasDoArquivo(el, pc ? v : '');
        else setTimeout(function () { if (el.parentNode instanceof HTMLMediaElement) legendasDoArquivo(el.parentNode, pc ? v : ''); }, 0);
      } });
  });

  // The file's own subtitles, which the PC hides from the TV's player, come back as text tracks Nuvio lists in its
  // Subtitles panel (on a browser it only knows a video's textTracks; Tizen/webOS have services we don't run). The
  // PC reads their text while the video streams through it (tools/mkvfiltro.py): one <track> per subtitle, filled
  // with cues every few seconds while it is on.
  var LEG = '/openrange/video/';
  function json(url, ok) {
    var x = new XMLHttpRequest();
    x.open('GET', url, true);
    x.timeout = 15000;
    x.onload = function () { var r = null; try { r = x.status === 200 ? JSON.parse(x.responseText) : null; } catch (e) {} ok(r); };
    x.onerror = x.ontimeout = function () { ok(null); };
    x.send();
  }
  // Nuvio redraws its track dialogs and subtitle styles on every addtrack/removetrack/change of a video's track list
  // (~360 ms each on the TV): Back from a file with 39 subtitles of its own blocked the page 8–9 s while ours were
  // removed one by one (TV 2026-12-03, 6 tracks → 2.2 s). Our tracks come and go in batches: Nuvio's handlers skip the
  // events of a batch (they arrive as queued tasks, so the batch ends a little later) and get one event at its end.
  var lote = 0, TRILHAS = /^(addtrack|removetrack|change)$/;
  if (w.TextTrackList && w.WeakMap) {
    var embrulhar = function (orig) {           // its own scope: the caller's `f` is replaced by the wrapper
      return function (ev) { if (lote && !ev.__orLote) return; return orig.apply(this, arguments); };
    };
    var embrulhos = new WeakMap(), addTT = TextTrackList.prototype.addEventListener, remTT = TextTrackList.prototype.removeEventListener;
    TextTrackList.prototype.addEventListener = function (tipo, f, op) {
      if (typeof f === 'function' && TRILHAS.test(tipo)) {
        if (!embrulhos.has(f)) embrulhos.set(f, embrulhar(f));
        f = embrulhos.get(f);
      }
      return addTT.call(this, tipo, f, op);
    };
    TextTrackList.prototype.removeEventListener = function (tipo, f, op) {
      return remTT.call(this, tipo, typeof f === 'function' && embrulhos.has(f) ? embrulhos.get(f) : f, op);
    };
  }
  function emLote(video, fn, avisar) {
    lote++;
    try { fn(); } finally {
      setTimeout(function () {
        lote--;
        if (!avisar || lote) return;
        try {
          var ev = document.createEvent('Event');
          ev.initEvent(avisar, false, false);
          ev.__orLote = true;
          video.textTracks.dispatchEvent(ev);
        } catch (e) {}
      }, 80);
    }
  }
  function legendasDoArquivo(video, url) {
    if (video.__orArquivo && video.__orArquivo.url === url) return;
    if (video.__orArquivo && video.__orArquivo.aviso) aviso.fechar(video.__orArquivo.aviso);
    var velhas = video.querySelectorAll('track[data-openrange]');
    // leaving (no url): Nuvio is going away, no event; another file: one removetrack for the lot
    if (velhas.length) emLote(video, function () {
      for (var i = 0; i < velhas.length; i++) velhas[i].parentNode.removeChild(velhas[i]);
    }, url ? 'removetrack' : '');
    var meu = video.__orArquivo = { url: url, faixas: [] }, tentativas = 0, u = encodeURIComponent(url);
    video.addEventListener('playing', function tocou() { video.removeEventListener('playing', tocou); meu.tocou = true; });
    if (!url) return;
    function por(f) {
      if (f.el.readyState !== 2 || !f.el.track) return;   // cues added before the (empty) file loaded would be dropped
      var C = w.VTTCue || w.TextTrackCue;
      for (; f.postas < f.cues.length; f.postas++) {
        var c = f.cues[f.postas];
        try { f.el.track.addCue(new C(c[0], c[1], c[2])); } catch (e) {}
      }
    }
    function acompanhar() {
      if (video.__orArquivo !== meu) return;
      if (!video.ownerDocument.documentElement.contains(video)) return legendasDoArquivo(video, '');
      meu.faixas.forEach(function (f) {
        if (!f.el.track || f.el.track.mode === 'disabled' || f.pedindo) return;
        f.pedindo = true;
        json(LEG + 'legenda?u=' + u + '&leg=' + f.ordinal + '&desde=' + f.cues.length, function (r) {
          f.pedindo = false;
          if (r && r.cues && r.n > f.cues.length) r.cues.forEach(function (c) { f.cues.push(c); });
          por(f);
        });
      });
      setTimeout(acompanhar, 2500);
    }
    // what this TV can't decode plays as sound over a black picture (TV 2026-12-03: an AV1 1080p source). The PC
    // converts it (tools/conversao.py: the file's request was redirected to an HLS conversion) unless that is off in
    // the control panel: then say so and suggest another source.
    function avisarSeIncompativel(v, conv) {
      if (conv) {
        enviar('log', 'fonte convertida pelo PC: ' + conv.motivo + ' (' + conv.codificador + ')');
        aviso('Esta fonte (' + conv.motivo + ') não toca direto nesta TV: o PC está convertendo. Avançar pode levar alguns segundos.', 8000);
        return;
      }
      if (!v || !v.codec) return;
      var motivo = /^V_AV1/.test(v.codec) ? 'o vídeo desta fonte é AV1' : v.largura > 1920 || v.altura > 1088 ? 'esta fonte é ' + (v.largura >= 3800 ? '4K' : v.largura + '×' + v.altura) : '';
      if (!motivo) return;
      enviar('log', 'fonte que a TV não mostra: ' + v.codec + ' ' + v.largura + 'x' + v.altura);
      // stays while this file is loaded (TV 2026-12-03: 12 s were too short to read, and Nuvio's own error comes later)
      meu.aviso = motivo.charAt(0).toUpperCase() + motivo.slice(1) + ' e a TV não consegue decodificar a imagem (só o som toca). Volte e escolha outra fonte, de preferência 1080p H.264 ou HEVC.';
      aviso(meu.aviso, -1);
    }
    (function listar() {
      if (video.__orArquivo !== meu) return;
      json(LEG + 'legendas?u=' + u, function (r) {
        if (video.__orArquivo !== meu) return;
        if (!r || !r.faixas) { if (++tentativas < 30) setTimeout(listar, 1000); return; }
        avisarSeIncompativel(r.video, r.conversao);
        if (r.video && r.video.audios && r.video.audios.length > 1) audiosDoArquivo(video, meu, r.video);
        emLote(video, function () { r.faixas.forEach(function (x) {
          if (!x.texto) return;
          var el = document.createElement('track'), f = { el: el, ordinal: x.ordinal, cues: [], postas: 0 };
          el.kind = 'subtitles';
          el.label = x.nome || x.lingua;
          el.srclang = x.lingua;
          el.src = LEG + 'vazia.vtt';
          el.setAttribute('data-openrange', '1');
          el.addEventListener('load', function () { por(f); });
          video.appendChild(el);
          meu.faixas.push(f);
        }); }, 'addtrack');
        if (meu.faixas.length) {
          enviar('log', 'legendas do arquivo para o Nuvio: ' + meu.faixas.map(function (f) { return f.el.srclang; }).join(', '));
          acompanhar();
        }
      });
    })();
  }
  // --- the file's audio languages -------------------------------------------------------------------------------
  // The TV's player plays one audio track of a MKV and its audioTracks lists only that one, as "Audio Track" (TV
  // 2026-12-03: a file with Italian and English showed just "Áudio 1" in Nuvio). Nuvio's Audio panel reads
  // video.audioTracks and switches by setting `enabled`: for a file with several, it gets the file's own list, and a
  // choice asks the PC for the file again with that track in place of the TV's (&aud=, tools/mkvfiltro.py), from
  // the same moment. Only tracks with the TV's own track's codec can take its place (the others aren't listed), but
  // a file the PC converts can switch to any of them (the PC marks them all "trocavel").
  var NOMES_AUDIO = { pt: 'Português', 'pt-BR': 'Português (Brasil)', en: 'Inglês', es: 'Espanhol', it: 'Italiano',
    fr: 'Francês', de: 'Alemão', ja: 'Japonês', ko: 'Coreano', zh: 'Chinês', ru: 'Russo', hi: 'Hindi', pl: 'Polonês',
    nl: 'Holandês', sv: 'Sueco', da: 'Dinamarquês', no: 'Norueguês', fi: 'Finlandês', tr: 'Turco', ar: 'Árabe' };
  // Nuvio drops a track name that reads as a language code ("VFF", "VFQ" → two identical "Francês" rows on the TV,
  // 2026-12-03): short release tags get words around them
  var TAGS_AUDIO = { VFF: 'França', VFQ: 'Québec', VFI: 'Internacional', VF: 'França', VOF: 'Original', VO: 'Original',
    VOSTFR: 'Original', AD: 'Audiodescrição', CAST: 'Castelhano', LAT: 'Latino' };
  function rotuloAudio(nome, i) {
    nome = String(nome || '').trim();
    if (!nome || /\s/.test(nome) || nome.length > 6) return nome;
    var t = TAGS_AUDIO[nome.toUpperCase()];
    return t ? t + ' (' + nome + ')' : 'Faixa ' + (i + 1) + ' (' + nome + ')';
  }
  function audiosDoArquivo(video, meu, info) {
    var audios = info.audios, m = /[?&]aud=(\d+)/.exec(dSrc.get.call(video) || '');
    meu.audio = m ? +m[1] : info.audio_tv || 0;
    var lista = [];
    audios.forEach(function (a, i) {
      if (!a.trocavel) return;
      var nome = NOMES_AUDIO[a.lingua] || NOMES_AUDIO[String(a.lingua).split('-')[0]] || a.lingua;
      var t = { id: String(i), kind: i ? 'translation' : 'main', language: a.lingua === 'und' ? '' : a.lingua,
        label: rotuloAudio(a.nome, i) || (a.lingua === 'und' ? 'Áudio ' + (i + 1) : nome) };
      Object.defineProperty(t, 'enabled', { enumerable: true,
        get: function () { return meu.audio === i; },
        set: function (v) { if (v && meu.audio !== i && video.__orArquivo === meu) trocarAudio(video, meu, i); } });
      lista.push(t);
    });
    if (lista.length < 2) return;
    meu.audios = lista;
    meu.linguas = audios.map(function (a) { return a.lingua; });
    lista.addEventListener = lista.removeEventListener = function () {};
    lista.getTrackById = function (id) { return lista[+id] || null; };
    enviar('log', 'áudios do arquivo para o Nuvio: ' + audios.map(function (a) { return a.lingua + ' ' + a.codec; }).join(', ') + ' (tocando o ' + (meu.audio + 1) + 'º)');
  }
  // A seek before the new file plays wedges the TV's player (readyState 1 for good, data flowing; TV 2026-12-03),
  // while one during playback takes ~1 s. Nuvio itself seeks back to its position when the new file's metadata
  // arrives, so during a switch every seek is held (the element's currentTime answers the held value) and made once
  // the file plays, muted until then.
  var dTempo = w.HTMLMediaElement && Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
  // Seeks are gathered as in our Jellyfin client: with its controls hidden Nuvio seeks on every ←/→ press (+10 s
  // each), and the TV's player runs those seeks one after the other (~1.7 s each, the first blocking the page ~1 s):
  // 6 presses = the picture back 10 s after the last one, the progress bar frozen meanwhile (TV 2026-12-04, Elle).
  // Once a file has played, a seek made right after an arrow (or rewind/forward) key waits JUNTAR_MS for the next
  // one and only the last is made; meanwhile currentTime answers the target, so Nuvio's bar and time move with every
  // press. Other seeks (resume, Nuvio's own progress-bar preview, which already waits 650 ms) are made at once.
  var JUNTAR_MS = 700, SETAS = { 37: 1, 39: 1, 412: 1, 417: 1 };
  w.__orUltimaSeta = 0;
  document.addEventListener('keydown', function (e) { if (SETAS[e.keyCode]) w.__orUltimaSeta = performance.now(); }, true);
  function soltarSeek(el) {
    if (el.__orSeek) { clearTimeout(el.__orSeek.timer); el.__orSeek = null; }
  }
  if (dTempo && dTempo.configurable && dTempo.set) {
    Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', { configurable: true, enumerable: dTempo.enumerable,
      get: function () { return this.__orSeek ? this.__orSeek.alvo : dTempo.get.call(this); },
      set: function (v) {
        var el = this, a = el.__orArquivo;
        if (!a || !a.tocou || !isFinite(v) || el.readyState < 1 ||
            (!el.__orSeek && performance.now() - w.__orUltimaSeta > 300)) { soltarSeek(el); return dTempo.set.call(el, v); }
        var s = el.__orSeek || (el.__orSeek = { n: 0, t0: performance.now() });
        s.alvo = Math.max(0, +v);
        s.n++;
        clearTimeout(s.timer);
        s.timer = setTimeout(function () {
          if (el.__orSeek !== s) return;
          el.__orSeek = null;
          var t = performance.now();
          try { dTempo.set.call(el, s.alvo); } catch (e) {}
          if (s.n > 1) enviar('log', 'seek: ' + s.n + ' pedidos do Nuvio em ' + Math.round(t - s.t0) + ' ms viraram 1 (' +
                              Math.round(s.alvo) + ' s; a TV levou ' + Math.round(performance.now() - t) + ' ms para aceitar)');
        }, JUNTAR_MS);
      } });
  }
  function trocarAudio(video, meu, i) {
    var t = video.currentTime, tocando = !video.paused, t0 = performance.now(), nosso = 'aud=' + i, tocou = false;
    meu.audio = i;
    soltarSeek(video);
    if (video.__orTroca) video.__orTroca();                       // a switch still under way gives way to this one
    function nossoAinda() { return video.__orArquivo === meu && (dSrc.get.call(video) || '').slice(-nosso.length) === nosso; }
    function fim() {
      ['loadedmetadata', 'playing', 'seeked'].forEach(function (e) { video.removeEventListener(e, passo); });
      delete video.currentTime;
      video.__orTroca = null;
      aviso.fechar(msg);
      // Nuvio mutes the video only while its startup audio gate is up (the gate unmutes it itself when released;
      // TV 2026-12-03: restoring the muted state seen at the start left a switch made during startup silent)
      video.muted = !!(w.__orPlayer && w.__orPlayer.startupAudioGateActive);
    }
    function passo(ev) {
      // another video (or another choice) meanwhile: not ours (TV 2026-12-03: a stale handler seeked the next source)
      if (!nossoAinda()) return fim();
      if (ev.type === 'loadedmetadata') { var p = video.play(); if (p && p.catch) p.catch(function () {}); }
      else if (ev.type === 'playing' && !tocou) {
        tocou = true;
        if (Math.abs(dTempo.get.call(video) - t) > 1) { try { dTempo.set.call(video, t); } catch (e) {} } else passo({ type: 'seeked' });
      } else if (ev.type === 'seeked' && tocou) {
        fim();
        if (!tocando) video.pause();
        enviar('log', 'áudio trocado para o ' + (i + 1) + 'º (' + meu.linguas[i] + ') em ' + Math.round(performance.now() - t0) + ' ms');
        // once on the TV a switch made from Nuvio's menu was left silent (cause not seen again): check, and say so
        setTimeout(function () {
          if (!nossoAinda() || video.__orTroca) return;
          var gate = !!(w.__orPlayer && w.__orPlayer.startupAudioGateActive), p = w.__orPlayer || {};
          var estado = 'muted ' + video.muted + ', volume ' + video.volume + ', pausado ' + video.paused + ', readyState ' +
            video.readyState + ', gate ' + gate + ', webaudio ' + !!p.audioMediaSource;
          if (video.muted && !gate) { video.muted = false; enviar('log', 'áudio mudo depois da troca, desmutado (' + estado + ')'); }
          else enviar('log', 'áudio 3 s depois da troca: ' + estado);
        }, 3000);
      }
    }
    video.__orTroca = fim;
    // the file starts over from 0 (muted) before going back to the moment: say what is happening
    // before the file first plays it is Nuvio applying the account's preferred audio language (TV 2026-12-03: the
    // notice showed up with no choice made)
    var lingua = NOMES_AUDIO[meu.linguas[i]] || meu.linguas[i];
    var msg = meu.tocou ? 'Trocando o áudio (' + lingua + ')… o vídeo volta ao mesmo ponto em alguns segundos.'
                        : 'Áudio no seu idioma preferido (' + lingua + '): começando em alguns segundos.';
    aviso(msg, 30000);
    Object.defineProperty(video, 'currentTime', { configurable: true, enumerable: true,
      get: function () { return tocou ? dTempo.get.call(video) : t; },
      set: function (v) { if (tocou) dTempo.set.call(video, v); else if (isFinite(v)) t = +v; } });
    ['loadedmetadata', 'playing', 'seeked'].forEach(function (e) { video.addEventListener(e, passo); });
    video.muted = true;
    dSrc.set.call(video, destino(meu.url, i));
  }
  var dAud = w.HTMLMediaElement && Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'audioTracks');
  if (w.HTMLMediaElement && (!dAud || (dAud.get && dAud.configurable))) {   // Chrome 56 without the flag has none
    Object.defineProperty(HTMLMediaElement.prototype, 'audioTracks', { configurable: true, enumerable: true,
      get: function () { var a = this.__orArquivo; return a && a.audios ? a.audios : dAud ? dAud.get.call(this) : undefined; } });
  }

  // Subtitle addons (OpenSubtitles) match a release by the file's hash, which Nuvio computes from ranged fetches of
  // the video: on this TV they fail (another origin, no CORS), and OpenSubtitles v3 answers without a hash with
  // nothing (2026-12-03: 0 subtitles; 40 with it, PT-BR included, as the phone app shows). The PC computes it
  // (tools/mkvfiltro.py hash_os); Nuvio's hash function asks here first (patch in tools/nuvio.py).
  w.__orHash = function (url) {
    return new Promise(function (ok) {
      if (!/^https?:\/\//i.test(url || '')) return ok(null);
      var x = new XMLHttpRequest(), t0 = Date.now();
      x.open('GET', LEG + 'hash?u=' + encodeURIComponent(url), true);
      x.timeout = 7000;
      x.onload = function () {
        var r = null;
        try { r = x.status === 200 ? JSON.parse(x.responseText) : null; } catch (e) {}
        enviar('log', 'hash do arquivo para legendas de addon: ' + (r ? 'ok' : 'falhou') + ' em ' + (Date.now() - t0) + ' ms');
        ok(r && r.hash ? r : null);
      };
      x.onerror = x.ontimeout = function () { ok(null); };
      x.send();
    });
  };
  var dCur = w.HTMLMediaElement && Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentSrc');
  if (dCur && dCur.get && dCur.configurable) {
    Object.defineProperty(HTMLMediaElement.prototype, 'currentSrc', { configurable: true, enumerable: dCur.enumerable,
      get: function () { return original(dCur.get.call(this)); } });
  }
  // a <source> whose type (set after its src) says HLS/DASH goes back to its own URL before loading
  if (w.HTMLMediaElement) {
    var carregar = HTMLMediaElement.prototype.load;
    HTMLMediaElement.prototype.load = function () {
      var fontes = this.querySelectorAll ? this.querySelectorAll('source') : [];
      for (var i = 0; i < fontes.length; i++) {
        var bruto = fontes[i].getAttribute('src') || '';
        if (bruto.indexOf(VIA) >= 0 && /mpegurl|dash/i.test(fontes[i].type || '')) fontes[i].setAttribute('src', original(bruto));
      }
      // Nuvio unloads with removeAttribute('src') + load(), past our src setter: the file's subtitles stop with it
      if (!fontes.length && !this.getAttribute('src') && this.__orArquivo && this.__orArquivo.url) legendasDoArquivo(this, '');
      // Leaving the player, the TV's native player can hold the page for seconds while it lets go of the file
      // (TV 2026-12-03: 1.1 s and 7.3 s of black screen after Back, the connection already closed by the TV). The
      // video is hidden and the frame made opaque at once, and the real unload waits until Nuvio's next screen is
      // drawn; a new video in the meantime makes it unnecessary.
      if (!fontes.length && !this.getAttribute('src') && this.__orFora) {
        var v = this;
        v.style.visibility = 'hidden';
        document.documentElement.classList.remove('or-video-fora');
        if (saida.t0 && !saida.descarregado) saida.descarregado = Math.round(performance.now() - saida.t0);
        if (v.__orAdiado) return;
        v.__orAdiado = setTimeout(function () {
          v.__orAdiado = 0;
          if (v.getAttribute('src') || v.querySelector('source')) return;
          var t0 = performance.now();
          try { carregar.call(v); } catch (e) {}
          v.style.visibility = '';
          w.__orNativo = { load: Math.round(performance.now() - t0), pause: w.__orNativo && w.__orNativo.pause };
        }, 700);
        return;
      }
      if (this.__orAdiado) { clearTimeout(this.__orAdiado); this.__orAdiado = 0; this.style.visibility = ''; }
      return carregar.apply(this, arguments);
    };
    var pausar = HTMLMediaElement.prototype.pause;
    HTMLMediaElement.prototype.pause = function () {
      if (!this.__orFora) return pausar.apply(this, arguments);
      var t0 = performance.now(), r = pausar.apply(this, arguments);
      w.__orNativo = { pause: Math.round(performance.now() - t0) };
      return r;
    };
  }

  // --- Tizen 4's layout fallbacks and Nuvio's mode for slow TVs ---------------------------------------------------
  // Nuvio's CSS has flex fallbacks for Chromium 56 (no grid) under the class legacy-tizen, which its app.js sets only
  // on Tizen (and toggles off elsewhere). Without them the stream list grew to its full height (no scrolling) and
  // panels kept their entrance opacity. Its runtime profile also turns "performance-constrained" on for Tizen/webOS
  // TVs with Chromium < 85 only (never on platform "browser", whatever its "Animations and effects" setting says):
  // no animations, no GPU layers (will-change/translateZ) on long lists, slower housekeeping timers. The user found
  // Nuvio slow, getting slower with use (TV check 2026-12-03). This TV's engine is Tizen 4's: both classes always
  // stay on <html> and <body>.
  var FORCADAS = { 'legacy-tizen': 1, 'performance-constrained': 1 };
  if (w.DOMTokenList) {
    var alternar = DOMTokenList.prototype.toggle, tirar = DOMTokenList.prototype.remove;
    DOMTokenList.prototype.toggle = function (k, forcar) {
      if (FORCADAS[k] === 1) return alternar.call(this, k, true);
      return arguments.length > 1 ? alternar.call(this, k, forcar) : alternar.call(this, k);
    };
    DOMTokenList.prototype.remove = function () {
      var a = Array.prototype.filter.call(arguments, function (k) { return FORCADAS[k] !== 1; });
      return a.length ? tirar.apply(this, a) : undefined;
    };
  }
  function forcar(el) { for (var k in FORCADAS) el.classList.add(k); }
  forcar(document.documentElement);
  document.addEventListener('DOMContentLoaded', function () { forcar(document.body); });

  // --- trailers off by default (once) ----------------------------------------------------------------------------
  // Nuvio autoplays trailers (YouTube iframe on details, its own <video>s on the home and after playback). On this
  // TV they compete with the movie for the one hardware decoder, bandwidth and CPU: after the first playback the
  // next ones failed (TV check 2026-12-03). Switched off once, in Nuvio's own setting (playerSettings, per profile):
  // the user can turn it back on in Settings → Playback and we don't touch it again.
  try {
    if (!localStorage.getItem('openrange.trailers')) {
      var ps = JSON.parse(localStorage.getItem('playerSettings') || 'null') || { __profileScoped: true, version: 1, profiles: {} };
      ps.profiles = ps.profiles || {};
      if (!Object.keys(ps.profiles).length) ps.profiles['1'] = {};
      Object.keys(ps.profiles).forEach(function (k) { ps.profiles[k] = ps.profiles[k] || {}; ps.profiles[k].trailerAutoplay = false; });
      localStorage.setItem('playerSettings', JSON.stringify(ps));
      localStorage.setItem('openrange.trailers', '1');
      enviar('log', 'trailers automáticos do Nuvio desligados (uma vez; religáveis nos ajustes)');
    }
  } catch (e) {}

  // --- choosing the source is the user's (once) ------------------------------------------------------------------
  // With "auto-play first source" or "reuse last link" on, Nuvio started the 1st source by itself, usually a 4K file
  // this TV can't play (TV check 2026-12-03: the user had to start it, go Back and pick another). Set back to manual
  // once, in Nuvio's own settings; the user can switch them on again. The first reset (key openrange.fontes) was
  // undone by the account's settings sync (below), hence a second one.
  try {
    if (!localStorage.getItem('openrange.fontes2')) {
      var pf = JSON.parse(localStorage.getItem('playerSettings') || 'null') || { __profileScoped: true, version: 1, profiles: {} };
      pf.profiles = pf.profiles || {};
      if (!Object.keys(pf.profiles).length) pf.profiles['1'] = {};
      Object.keys(pf.profiles).forEach(function (k) {
        var x = pf.profiles[k] = pf.profiles[k] || {};
        x.streamAutoPlayMode = 'MANUAL'; x.streamReuseLastLinkEnabled = false; x.streamAutoPlayReuseBingeGroup = false;
      });
      localStorage.setItem('playerSettings', JSON.stringify(pf));
      localStorage.setItem('openrange.fontes2', '1');
      enviar('log', 'escolha de fonte do Nuvio em manual (uma vez; reprodução automática religável nos ajustes)');
    }
  } catch (e) {}

  // --- these choices stay on this TV -------------------------------------------------------------------------------
  // A Nuvio account syncs the profile's settings across devices of platform "tv" (the Android TV app included):
  // sync_pull_profile_settings_blob brought the phone/Android TV's auto-play back over our reset (TV check
  // 2026-12-03, round 4). Source auto-play and trailer autoplay are kept per device here: the pull reaches Nuvio
  // without them (their remote values are remembered), and a push sends the remembered remote values back, so the
  // TV's choice doesn't change the other devices either.
  var LOCAIS = { player_settings: ['stream_auto_play_mode', 'stream_reuse_last_link_enabled', 'stream_auto_play_reuse_binge_group'],
                 trailer_settings: ['trailer_enabled'] };
  function lembrados() { try { return JSON.parse(localStorage.getItem('openrange.nuvem') || '{}') || {}; } catch (e) { return {}; } }
  function blobDe(o) {                       // {settings_json:{version, features}} (or a list of them); may be a string
    var linha = Array.isArray(o) ? o[0] : o;
    if (!linha || typeof linha !== 'object') return null;
    var chave = 'settings_json' in linha ? 'settings_json' : 'settingsJson' in linha ? 'settingsJson' : null;
    if (!chave) return null;
    var b = linha[chave];
    if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { return null; } }
    return b && typeof b === 'object' ? { linha: linha, chave: chave, b: b, texto: typeof linha[chave] === 'string' } : null;
  }
  function puxado(perfil, texto) {
    var o; try { o = JSON.parse(texto); } catch (e) { return texto; }
    var x = blobDe(o);
    if (!x || !x.b.features) return texto;
    var mem = lembrados(), meu = mem[perfil] = mem[perfil] || {}, tirados = [];
    Object.keys(LOCAIS).forEach(function (f) {
      var ft = x.b.features[f];
      if (!ft || typeof ft !== 'object') return;
      LOCAIS[f].forEach(function (k) {
        if (k in ft) { meu[f] = meu[f] || {}; meu[f][k] = ft[k]; delete ft[k]; tirados.push(k + '=' + JSON.stringify(meu[f][k])); }
      });
    });
    if (!tirados.length) return texto;
    try { localStorage.setItem('openrange.nuvem', JSON.stringify(mem)); } catch (e) {}
    if (!puxado.avisou) enviar('log', 'ajustes da conta Nuvio: ficaram só nesta TV ' + tirados.join(', '));
    puxado.avisou = true;
    x.linha[x.chave] = x.texto ? JSON.stringify(x.b) : x.b;
    return JSON.stringify(o);
  }
  function empurrado(corpo) {
    var o; try { o = JSON.parse(corpo); } catch (e) { return corpo; }
    var b = o && o.p_settings_json, texto = typeof b === 'string';
    if (texto) { try { b = JSON.parse(b); } catch (e) { return corpo; } }
    if (!b || !b.features) return corpo;
    var meu = lembrados()[String(o.p_profile_id)] || {};
    Object.keys(LOCAIS).forEach(function (f) {
      var ft = b.features[f];
      if (!ft || typeof ft !== 'object') return;
      LOCAIS[f].forEach(function (k) {
        if (meu[f] && k in meu[f]) ft[k] = meu[f][k]; else delete ft[k];
      });
    });
    o.p_settings_json = texto ? JSON.stringify(b) : b;
    return JSON.stringify(o);
  }
  var buscar = w.fetch;
  if (buscar) w.fetch = function (url, op) {
    var u = typeof url === 'string' ? url : url && url.url || '';
    if (/\/rpc\/sync_push_profile_settings_blob/.test(u) && op && typeof op.body === 'string') {
      op = Object.assign({}, op, { body: empurrado(op.body) });
    } else if (/\/rpc\/sync_pull_profile_settings_blob/.test(u)) {
      var perfil = '1';
      try { perfil = String(JSON.parse(op.body).p_profile_id); } catch (e) {}
      return buscar.call(w, url, op).then(function (r) {
        if (!r.ok) return r;
        return r.text().then(function (t) {
          return new Response(puxado(perfil, t), { status: r.status, statusText: r.statusText, headers: r.headers });
        });
      });
    }
    return buscar.call(w, url, op);
  };

  // --- the video outside the scaled frame -------------------------------------------------------------------------
  // index.html shows Nuvio in a 1920x1080 frame scaled to 1280x720. A <video> inside it is drawn through that
  // transform; the Jellyfin client's plain full-screen <video> plays the same files much lighter (TV check
  // 2026-12-03: Nuvio playback heavy, app crashes and one TV reboot while starting files Jellyfin plays). Nuvio's
  // single #videoPlayer (it keeps the reference from getElementById) moves to index.html, full screen and unscaled,
  // under the frame; while a video is loaded the frame's backgrounds go transparent (class or-video-fora) and its
  // OSD stays on top.
  var topo = null, fora = null;
  try { if (w.parent !== w && w.parent.__orNuvioQuadro) topo = w.parent; } catch (e) {}
  var porId = document.getElementById;
  function videoCarregado(v) { return !!(v.getAttribute('src') || v.querySelector('source')); }
  function estadoVideo() {
    if (!fora) return;
    var sim = videoCarregado(fora);
    if (sim) document.documentElement.classList.add('or-video-fora');
    else document.documentElement.classList.remove('or-video-fora');
    if (!sim) desenharLegendas();
    if (!sim && saida.t0 && !saida.descarregado) saida.descarregado = Math.round(performance.now() - saida.t0);
  }
  document.getElementById = function (id) {
    if (id === 'videoPlayer' && topo) {
      if (fora) return fora;
      var v = porId.call(document, id);
      if (v) {
        try {
          topo.document.body.insertBefore(v, topo.document.body.firstChild);
          fora = v;
          v.__orFora = true;
          ['loadstart', 'emptied', 'playing', 'abort'].forEach(function (n) { v.addEventListener(n, estadoVideo); });
          enviar('log', 'vídeo do Nuvio fora do quadro reduzido (tela cheia, sem escala)');
        } catch (e) { enviar('log', 'vídeo do Nuvio ficou no quadro: ' + e.message); }
      }
      return v;
    }
    return porId.call(document, id);
  };
  w.__orVideo = function () { return fora || porId.call(document, 'videoPlayer'); };

  // --- speed numbers from the TV, for the PC log ---------------------------------------------------------------------
  // The simulator runs on a PC; only the TV tells how slow a screen really is. Every minute with activity: key → next
  // frame latency (median, p90, worst; per focused component) and main-thread stalls (a 250 ms timer late by > 100 ms).
  // Leaving the player: Back → video unloaded → focus on the next screen (the user saw a few black seconds there).
  var saida = { t0: 0 }, med = { teclas: [], onde: {}, travas: 0, pior: 0, ultimo: 0 }, relatos = 0;
  function componente(a) {
    if (!a || a === document.body) return 'body';
    var c = String(a.className || '').split(/\s+/).filter(function (x) { return x && !/^(focused|is-|has-)/.test(x); })[0];
    return c || a.tagName.toLowerCase();
  }
  document.addEventListener('keydown', function (e) {
    var t0 = performance.now(), onde = componente(document.activeElement);
    requestAnimationFrame(function () { requestAnimationFrame(function () {
      var d = performance.now() - t0;
      med.teclas.push(d);
      var o = med.onde[onde] = med.onde[onde] || { n: 0, soma: 0 };
      o.n++; o.soma += d;
    }); });
    if ((e.keyCode === 8 || e.keyCode === 27 || e.keyCode === 461 || e.keyCode === 10009) && fora && videoCarregado(fora)) {
      saida = { t0: t0, descarregado: 0 };
      var tent = 0, t = setInterval(function () {
        var a = document.activeElement, dt = Math.round(performance.now() - saida.t0);
        if (!saida.t0 || ++tent > 300) return clearInterval(t);
        if (saida.descarregado && a && a !== document.body && !/player/.test(componente(a))) {
          clearInterval(t);
          var sairDe = saida;
          saida = { t0: 0 };
          setTimeout(function () {             // the deferred native unload has run by now
            var n = w.__orNativo || {};
            enviar('log', 'saída do player: Voltar → vídeo descarregado em ' + sairDe.descarregado + ' ms → foco em ' + componente(a) + ' em ' + dt +
              ' ms (nativo: pause ' + n.pause + ' ms, load ' + n.load + ' ms)');
          }, 1500);
        }
      }, 100);
    }
  }, true);
  med.ultimo = performance.now();
  setInterval(function () {
    var a = performance.now(), atraso = a - med.ultimo - 250;
    med.ultimo = a;
    if (atraso > 100) { med.travas++; if (atraso > med.pior) med.pior = atraso; }
  }, 250);
  setInterval(function () {
    if (!med.teclas.length || relatos++ > 120) { med.travas = 0; med.pior = 0; return; }
    var l = med.teclas.slice().sort(function (x, y) { return x - y; });
    var q = function (f) { return Math.round(l[Math.min(l.length - 1, Math.floor(l.length * f))]); };
    var por = Object.keys(med.onde).sort(function (x, y) { return med.onde[y].n - med.onde[x].n; }).slice(0, 4)
      .map(function (k) { return k + ' ' + Math.round(med.onde[k].soma / med.onde[k].n) + 'ms×' + med.onde[k].n; });
    var mem = performance.memory ? ' · heap ' + Math.round(performance.memory.usedJSHeapSize / 1e6) + ' MB' : '';
    var dom = document.getElementsByTagName('*').length;
    enviar('desempenho', 'teclas ' + l.length + ': mediana ' + q(0.5) + ' ms, p90 ' + q(0.9) + ' ms, pior ' + q(1) + ' ms · ' + por.join(', ') +
      ' · travadas ' + med.travas + ' (pior ' + Math.round(med.pior) + ' ms) · DOM ' + dom + mem + (fora && videoCarregado(fora) ? ' · tocando' : ''));
    med.teclas = []; med.onde = {}; med.travas = 0; med.pior = 0;
  }, 60000);

  // --- a notice over Nuvio (ours: e.g. a source this TV can't show) ------------------------------------------------
  function aviso(texto, ms) {
    var a = document.getElementById('or-aviso');
    if (!a) { a = document.createElement('div'); a.id = 'or-aviso'; document.body.appendChild(a); }
    a.textContent = texto;
    a.className = 'visivel';
    clearTimeout(aviso.t);
    if (ms !== -1) aviso.t = setTimeout(function () { a.className = ''; }, ms || 12000);   // -1: until closed
  }
  aviso.fechar = function (texto) {
    var a = document.getElementById('or-aviso');
    if (a && (!texto || a.textContent === texto)) { clearTimeout(aviso.t); a.className = ''; }
  };
  w.__orAviso = aviso;
  // Chrome 56 shows no text while a web font loads (up to 3 s; TV 2026-12-03: an empty notice box, then text): the
  // box exists from the start, invisible, with text in it, so the font is ready when a notice comes
  (function () {
    function criar() {
      if (document.getElementById('or-aviso') || !document.body) return;
      var a = document.createElement('div');
      a.id = 'or-aviso';
      a.textContent = 'Áudio é ç';
      document.body.appendChild(a);
    }
    if (document.body) criar(); else document.addEventListener('DOMContentLoaded', criar);
  })();

  // --- the focus follows Nuvio's own mark ----------------------------------------------------------------------------
  // Nuvio marks its focused item with .focused and calls focus() on it. When a list is redrawn on this slow TV the
  // marked item can be a new element that never got focus(): the page focus sits on <body> (stream list, TV
  // 2026-12-03: ~6 s after the sources arrived). Twice a second: page focus on <body> and exactly one visible
  // .focusable.focused → focus it. Keys also check first.
  // A second case (TV 2026-12-03, new title after a restart, 139 sources): Nuvio opens the list on the last source
  // used (row 21), but its final redraw mounts the virtual rows of the scroll position (1–20) → nothing is marked
  // and nothing asks for another redraw. Its own applyFocus() mounts that row and focuses it (window.__orStream:
  // tools/nuvio.py).
  function seguirMarca() {
    if (document.activeElement && document.activeElement !== document.body) return;
    var m = document.querySelectorAll('.focusable.focused'), s = w.__orStream;
    if (!m.length && s && s.streamVirtualized && s.focusState && s.focusState.zone === 'card' && s.container &&
        s.container.offsetParent && document.contains(s.container)) {
      try { s.applyFocus(); } catch (e) {}
      if (seguirMarca.n++ < 20) enviar('log', 'foco da lista de fontes devolvido à linha ' + s.focusState.row + ' (estava no body)');
      return;
    }
    if (m.length !== 1 || !m[0].offsetParent) return;
    try { m[0].focus({ preventScroll: true }); } catch (e) {}
  }
  seguirMarca.n = 0;
  setInterval(seguirMarca, 500);
  // ← → in the stream list change the source tab, but Nuvio scrolls the tab row only when a tab has the focus (TV
  // 2026-12-03: the list showed the next tab's sources, the row stayed put): bring the selected tab into view
  function abaVisivel() {
    var s = document.querySelector('.stream-route-chip.selected'), t = s && s.parentElement;
    if (!t || t.scrollWidth <= t.clientWidth) return;
    var r = s.getBoundingClientRect(), q = t.getBoundingClientRect();
    if (r.left < q.left) t.scrollLeft -= q.left - r.left + 24;
    else if (r.right > q.right) t.scrollLeft += r.right - q.right + 24;
  }
  document.addEventListener('keydown', function (e) {
    if (e.keyCode === 37 || e.keyCode === 39) { setTimeout(abaVisivel, 60); setTimeout(abaVisivel, 400); }
  }, true);
  document.addEventListener('keydown', seguirMarca, true);

  // --- remote control from the PC (tests on the real TV) -------------------------------------------------------------
  // The page waits for a command from the portal (long poll; queued only from the PC itself, tools/tvctl.py): key
  // presses, or a snippet of JS to measure something here (function body; may return a Promise). The result goes
  // back to the PC. Nothing runs unless the PC queued it.
  function tecla(codigo) {
    var alvo = document.activeElement || document.body;
    ['keydown', 'keyup'].forEach(function (tipo) {
      var ev = document.createEvent('Event');
      ev.initEvent(tipo, true, true);
      var nomes = { 37: 'ArrowLeft', 38: 'ArrowUp', 39: 'ArrowRight', 40: 'ArrowDown', 13: 'Enter', 8: 'Backspace' };
      Object.defineProperty(ev, 'keyCode', { value: codigo }); Object.defineProperty(ev, 'which', { value: codigo });
      Object.defineProperty(ev, 'key', { value: nomes[codigo] || String(codigo) });
      alvo.dispatchEvent(ev);
    });
  }
  function focoAgora() {
    var a = document.activeElement;
    return componente(a) + '|' + String(a && a.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60);
  }
  function executar(cmd) {
    if (cmd.teclas) {
      return new Promise(function (ok) {
        var l = cmd.teclas.slice(), passos = [];
        (function prox() {
          if (!l.length) return ok({ foco: focoAgora(), passos: passos });
          var k = l.shift(), t0 = performance.now();
          tecla(k);
          requestAnimationFrame(function () { requestAnimationFrame(function () {
            passos.push(k + ':' + Math.round(performance.now() - t0) + 'ms→' + focoAgora().slice(0, 40));
            setTimeout(prox, cmd.ms || 600);
          }); });
        })();
      });
    }
    if (cmd.js) return Promise.resolve().then(function () { return (new Function(cmd.js)).call(w); });
    if (cmd.recarregar) { setTimeout(function () { (topo || w).location.reload(); }, 100); return Promise.resolve('recarregando'); }
    return Promise.resolve('comando desconhecido');
  }
  function responder(id, r) {
    try {
      var x = new XMLHttpRequest();
      x.open('POST', '/openrange/controle/resultado', true);
      x.setRequestHeader('Content-Type', 'application/json');
      var texto; try { texto = JSON.stringify(r); } catch (e) { texto = JSON.stringify(String(r)); }
      x.send(JSON.stringify({ id: id, resultado: texto === undefined ? null : JSON.parse(texto) }));
    } catch (e) {}
  }
  (function esperarComando() {
    var x = new XMLHttpRequest();
    x.open('GET', '/openrange/controle', true);
    x.timeout = 40000;
    x.onload = function () {
      var cmd = null;
      if (x.status === 200) { try { cmd = JSON.parse(x.responseText); } catch (e) {} }
      if (!cmd) return setTimeout(esperarComando, x.status === 204 ? 0 : 5000);
      executar(cmd).then(function (r) { responder(cmd.id, r); }, function (e) { responder(cmd.id, { erro: String(e && e.stack || e) }); });
      setTimeout(esperarComando, 0);
    };
    x.onerror = x.ontimeout = function () { setTimeout(esperarComando, 5000); };
    x.send();
  })();

  // --- subtitles drawn by us ---------------------------------------------------------------------------------------
  // Nuvio shows subtitles with the TV's native cue renderer (track mode "showing"), which ignores fonts: the TV's own
  // font misplaces the circumflex (ê, â, ô; seen in Jellyfin first). A track Nuvio turns on stays "hidden" for the
  // TV (Nuvio still reads "showing") and its active cues are drawn in #or-legendas, over the video inside Nuvio's
  // #player, with Nuvio's subtitle font (Roboto, bundled) and its size/colour/offset settings.
  var caixaLeg = null;
  function legendasLigadas() {
    var v = w.__orVideo(), r = [];
    if (!v || !v.textTracks) return r;
    for (var i = 0; i < v.textTracks.length; i++) if (v.textTracks[i].__orMostrar) r.push(v.textTracks[i]);
    return r;
  }
  function desenharLegendas() {
    // inside Nuvio's player UI root, where its subtitle settings (size, colour, bold…) are set as variables
    var pl = porId.call(document, 'playerUiRoot') || porId.call(document, 'player');
    if (!pl) return;
    if (!caixaLeg) { caixaLeg = document.createElement('div'); caixaLeg.id = 'or-legendas'; }
    if (caixaLeg.parentNode !== pl) {
      pl.appendChild(caixaLeg);
      // Chrome 56 doesn't restyle descendants when a custom property changes on an ancestor's style attribute (the
      // user changed size/colour/bold and nothing happened): a change of the root's style redraws the box and its
      // cues as new elements, which take the new values
      if (w.MutationObserver && !pl.__orObservado) {
        pl.__orObservado = true;
        new MutationObserver(function () {
          if (caixaLeg && caixaLeg.parentNode) caixaLeg.parentNode.removeChild(caixaLeg);
          caixaLeg = null;
          desenharLegendas();
        }).observe(pl, { attributes: true, attributeFilter: ['style'] });
      }
    }
    while (caixaLeg.firstChild) caixaLeg.removeChild(caixaLeg.firstChild);
    var v = w.__orVideo();
    if (!v || !videoCarregado(v)) return;
    legendasLigadas().forEach(function (t) {
      var ativas = t.activeCues || [];
      for (var i = 0; i < ativas.length; i++) {
        var linha = document.createElement('div');
        var c = document.createElement('span');
        c.className = 'or-cue';
        try { c.appendChild(ativas[i].getCueAsHTML()); } catch (e) { c.textContent = String(ativas[i].text || '').replace(/<[^>]*>/g, ''); }
        linha.appendChild(c);
        caixaLeg.appendChild(linha);
      }
    });
  }
  var dModo = w.TextTrack && Object.getOwnPropertyDescriptor(TextTrack.prototype, 'mode');
  if (dModo && dModo.get && dModo.set && dModo.configurable) {
    Object.defineProperty(TextTrack.prototype, 'mode', { configurable: true, enumerable: dModo.enumerable,
      get: function () { var m = dModo.get.call(this); return m === 'hidden' && this.__orMostrar ? 'showing' : m; },
      set: function (v) {
        var nosso = v === 'showing' && (this.kind === 'subtitles' || this.kind === 'captions');
        this.__orMostrar = nosso;
        dModo.set.call(this, nosso ? 'hidden' : v);
        if (nosso && !this.__orOuvindo) { this.__orOuvindo = true; this.addEventListener('cuechange', desenharLegendas); }
        desenharLegendas();
      } });
  }

  // --- core-js vs. QJY's WebAssembly ----------------------------------------------------------------------------
  var dp = Object.defineProperty, pulos = 0;
  w.__orCoreJs = true;
  Object.defineProperty = function (o, k, d) {
    try { return dp(o, k, d); } catch (e) {
      if (!w.__orCoreJs) throw e;
      if (pulos++ < 3) enviar('log', 'core-js pulou ' + String(k) + ': ' + e.message);
      return o;
    }
  };
  w.__orFimCoreJs = function () { w.__orCoreJs = false; Object.defineProperty = dp; };

  enviar('log', 'aberto: ' + location.href + ' · ' + w.innerWidth + 'x' + w.innerHeight);

  // --- IntersectionObserverEntry.isIntersecting (Chrome 58; the TV is 56) -------------------------------------
  // Without it Nuvio's lazy loaders (episode thumbnails) never see an entry come into view.
  if (w.IntersectionObserverEntry && !('isIntersecting' in w.IntersectionObserverEntry.prototype)) {
    Object.defineProperty(w.IntersectionObserverEntry.prototype, 'isIntersecting', {
      configurable: true,
      get: function () { var r = this.intersectionRect; return this.intersectionRatio > 0 || !!(r && (r.width > 0 || r.height > 0)); }
    });
  }

  // --- leaving the app -----------------------------------------------------------------------------------------
  var inicio = cfg.pc ? 'http://' + cfg.pc + '/inicio/' : '';
  w.close = function () {
    enviar('log', 'saindo para o launcher');
    var topo = location;
    try { topo = w.top.location; } catch (e) {}           // the app runs in index.html's 1920x1080 frame
    if (inicio) topo.href = inicio; else history.back();
  };

  // --- time zone ----------------------------------------------------------------------------------------------
  // Only when the engine believes it is in UTC while the PC is not (the TV): local getters and locale formatting
  // read a timestamp shifted by the PC's offset, as UTC. Timestamps (getTime, Date.now) stay true.
  var fuso = +cfg.fuso || 0;
  if (fuso && new Date().getTimezoneOffset() === 0) {
    var P = Date.prototype, desloc = fuso * 60000;
    var mapa = { getHours: 'getUTCHours', getMinutes: 'getUTCMinutes', getSeconds: 'getUTCSeconds', getDate: 'getUTCDate',
                 getDay: 'getUTCDay', getMonth: 'getUTCMonth', getFullYear: 'getUTCFullYear', getMilliseconds: 'getUTCMilliseconds' };
    Object.keys(mapa).forEach(function (k) {
      var utc = P[mapa[k]];
      P[k] = function () { return utc.call(new Date(this.getTime() + desloc)); };
    });
    P.getTimezoneOffset = function () { return -fuso; };
    var comUtc = function (o) {
      var r = {}, k;
      if (o) for (k in o) if (Object.prototype.hasOwnProperty.call(o, k)) r[k] = o[k];
      r.timeZone = 'UTC';
      return r;
    };
    ['toLocaleTimeString', 'toLocaleDateString', 'toLocaleString'].forEach(function (k) {
      var orig = P[k];
      P[k] = function (loc, o) {
        if (o && o.timeZone) return orig.call(this, loc, o);
        return orig.call(new Date(this.getTime() + desloc), loc, comUtc(o));
      };
    });
    if (w.Intl && Intl.DateTimeFormat) {
      var DTF = Intl.DateTimeFormat;
      var Novo = function DateTimeFormat(loc, o) {
        if (o && o.timeZone) return new DTF(loc, o);
        var f = new DTF(loc, comUtc(o));
        var data = function (d) { d = d == null ? new Date() : d instanceof Date ? d : new Date(d); return new Date(d.getTime() + desloc); };
        return {
          format: function (d) { return f.format(data(d)); },
          formatToParts: function (d) { return f.formatToParts ? f.formatToParts(data(d)) : []; },
          resolvedOptions: function () { return f.resolvedOptions(); }
        };
      };
      Novo.supportedLocalesOf = DTF.supportedLocalesOf;
      Novo.prototype = DTF.prototype;
      Intl.DateTimeFormat = Novo;
    }
  }
})();
