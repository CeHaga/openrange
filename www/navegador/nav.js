/* nav.js — the TV side of the PC browser (tools/navegador.py, M4.1). ES5 (Chrome 56).
 * Navigation mode: JPEG frames of the PC's invisible Firefox (each request waits for a frame that differs from the
 * one shown) and the remote's keys sent to the page, where the extension moves its focus ring.
 * Video mode (the page plays a big video): the PC's live capture in our <video> (HLS TS); ←/→ seeks are gathered
 * and the progress bar is drawn here at once, the picture follows when the stream catches up. The site's own player
 * UI is kept out of the picture; ↑/↓ open the TV's own panel (play/pause, the site's audio, subtitles, speed, quality
 * menus, next episode), red shows the site's controls instead (on frames; red or Back returns to the video).
 * Back on the site's first page leaves to the launcher, and the PC closes its Firefox (any other way out too). */
(function () {
  'use strict';
  var q = {};
  location.search.replace(/^\?/, '').split('&').forEach(function (p) {
    var kv = p.split('='); if (kv[0]) q[decodeURIComponent(kv[0])] = decodeURIComponent(kv[1] || '');
  });
  var SITE = q.site || 'crunchyroll';
  var NOMES = { crunchyroll: 'Crunchyroll' };
  var $ = function (id) { return document.getElementById(id); };
  var imgs = [$('quadro'), $('quadro2')], frente = 0, video = $('video'), capa = $('capa');
  var est = { versao: 0, modo: 'nav' }, recebidoEm = 0;
  var modo = 'nav', quadrosAtivos = false, saindo = false, controles = false, ultimaTecla = 0;
  var estilo = q.estilo === 'vod' ? 'vod' : 'vivo', tentou = false;

  tv.iniciar({ app: 'navegador', setas: false });
  $('capa-titulo').textContent = NOMES[SITE] || SITE;

  function mensagem(m, erro) { var p = $('capa-msg'); p.textContent = m; p.className = erro ? 'erro' : ''; capa.className = ''; }

  function xhr(metodo, url, corpo, cb, tempo, tipo) {
    var x = new XMLHttpRequest();
    x.open(metodo, url, true);
    x.timeout = tempo || 15000;
    if (tipo) x.responseType = tipo;
    x.onload = function () { cb && cb(null, x); };
    x.onerror = function () { cb && cb(new Error('rede'), x); };
    x.ontimeout = function () { cb && cb(new Error('tempo'), x); };
    if (corpo) x.setRequestHeader('Content-Type', 'application/json');
    x.send(corpo ? JSON.stringify(corpo) : null);
    return x;
  }
  function postar(url, corpo) { xhr('POST', url, corpo, null, 5000); }

  // ---------------- open ----------------
  function abrir() {
    mensagem('Abrindo no PC… (na primeira vez o PC baixa o navegador, ~1 min)');
    xhr('GET', '/api/nav/abrir?site=' + encodeURIComponent(SITE), null, function (e, x) {
      var d = null;
      try { d = JSON.parse(x.responseText); } catch (er) {}
      if (e || x.status !== 200) {
        mensagem('O navegador do PC não abriu: ' + ((d && d.erro) || (e && e.message) || ('HTTP ' + x.status)) +
                 '. Volte e tente de novo.', true);
        tv.log('não abriu: ' + ((d && d.erro) || x.status));
        return;
      }
      ultimaTecla = Date.now();                  // the first screens come at full rate
      iniciarQuadros();
      estado();
    }, 300000);
  }

  // ---------------- frames (navigation mode) ----------------
  // Plain <img src> (no XHR blobs: the TV has ~133 MB of JS heap and its browser died, screen black, after a few
  // minutes of blob frames). Two images: the next frame loads in the hidden one and is swapped to the front when it
  // has loaded; the PC answers 204 when nothing changed in 2 s (onerror: the front one stays). Full rate for 3 s after
  // a key, then at most ~2 frames a second (the site's animations would keep the TV decoding 12 JPEGs a second).
  function iniciarQuadros() {
    if (quadrosAtivos) return;
    quadrosAtivos = true;
    pedirQuadro();
  }
  var nQuadros = 0, somaMs = 0, nPedidos = 0, vigiaQuadro = null, timerQuadro = null;
  var emPausa = false;
  function proximoQuadro(rapido) {
    clearTimeout(timerQuadro);
    var pausa = rapido || Date.now() - ultimaTecla < 3000 ? 0 : 450;
    emPausa = pausa > 0;
    timerQuadro = setTimeout(pedirQuadro, pausa);
  }
  function pedirQuadro() {
    emPausa = false;
    clearTimeout(vigiaQuadro);
    if ((modo !== 'nav' && !controles) || saindo) { quadrosAtivos = false; return; }
    var t0 = Date.now(), tras = imgs[1 - frente], feito = false;
    function fim(ok) {
      if (feito) return;
      feito = true;
      clearTimeout(vigiaQuadro);
      tras.onload = tras.onerror = null;
      if (ok) {
        tras.className = 'quadro frente';
        imgs[frente].className = 'quadro';
        frente = 1 - frente;
        if (capa.className !== 'fora' && (modo === 'nav' || controles)) capa.className = 'fora';
        nQuadros++; somaMs += Date.now() - t0;
        proximoQuadro();
      } else if (Date.now() - t0 < 300) setTimeout(pedirQuadro, 1000);   // a quick failure: the network, not a 204
      else proximoQuadro(true);
    }
    tras.onload = function () { fim(true); };
    tras.onerror = function () { fim(false); };
    vigiaQuadro = setTimeout(function () { fim(false); }, 10000);          // an <img> has no timeout of its own
    tras.src = '/api/nav/quadro?espera=2&tem=ultimo&n=' + (++nPedidos);
  }
  // health in the PC's log once a minute while open: if the TV dies again, the trend is there
  var nQuadrosAntes = 0;
  setInterval(function () {
    if (saindo) return;
    var m = window.performance && performance.memory;
    tv.log('saúde: modo ' + modo + (controles ? '+controles' : '') + ' · ' + (nQuadros - nQuadrosAntes) + ' quadros/min' +
           (nQuadros ? ' (média ' + Math.round(somaMs / nQuadros) + ' ms)' : '') +
           (m ? ' · heap ' + Math.round(m.usedJSHeapSize / 1048576) + '/' + Math.round(m.jsHeapSizeLimit / 1048576) + ' MB' : '') +
           ' · DOM ' + document.getElementsByTagName('*').length);
    nQuadrosAntes = nQuadros;
  }, 60000);

  // ---------------- page state (long poll) ----------------
  function estado() {
    if (saindo) return;
    xhr('GET', '/api/nav/estado?espera=20&desde=' + est.versao, null, function (e, x) {
      if (!e && x.status === 200) {
        try { aplicar(JSON.parse(x.responseText)); } catch (er) { tv.log('estado inválido: ' + er.message); }
        estado();
      } else setTimeout(estado, 1000);
    }, 30000);
  }
  function aplicar(e) {
    est = e; recebidoEm = Date.now();
    if (e.fase === 'erro') mensagem('O navegador do PC parou: ' + e.erro, true);
    if (e.modo === 'video' && modo !== 'video') entrarVideo();
    else if (e.modo !== 'video' && modo === 'video') sairVideo();
    if (e.url !== urlVideo && e.modo === 'video') {   // a new episode: its menus are read again a bit later
      urlVideo = e.url; opcoes = null;
      if (tocou) setTimeout(function () { if (modo === 'video' && !opcoes) pedirOpcoes(); }, 3000);
    }
    if (modo === 'video' && e.video && !e.video.pausado && video.paused && tocou && Date.now() - tPausaLocal > 2000) {
      var pl = video.play(); if (pl && pl.catch) pl.catch(function () {});   // resumed on the page itself (red mode)
    }
    if (modo === 'video') {
      if (e.controles && !controles && Date.now() - tSaiuControles > 1500) entrarControles();
      else if (!e.controles && controles && Date.now() - tControles > 1500) sairControles();   // older state: ignored
      verPular();
      desenharOsd();
    }
    if (e.editavel && teclado.aberto === false && aguardandoCampo) { aguardandoCampo = false; teclado.abrir(); }
  }

  // ---------------- video mode ----------------
  var tEntrada = 0, tocou = false, vigia = null;
  function entrarVideo() {
    modo = 'video';
    tocou = false; tEntrada = Date.now();
    document.body.className = 'video';
    mostrarOsd(4000);
    postar('/api/nav/tecla', { tecla: 'tela-cheia' });
    var teste = ['seg', 'janela', 'inicio'].map(function (k) { return q[k] ? '&' + k + '=' + q[k] : ''; }).join('');
    xhr('GET', '/api/nav/video?estilo=' + estilo + teste, null, function (e, x) {
      var d = null;
      try { d = JSON.parse(x.responseText); } catch (er) {}
      if (!d || !d.hls) { tv.log('vídeo: o PC não começou a captura (' + (x && x.status) + ')'); return; }
      video.src = d.hls;
      marcarInicio();
      var p = video.play(); if (p && p.catch) p.catch(function () {});
      clearTimeout(vigia);
      vigia = setTimeout(function () {             // nothing played: one more try with a new capture
        if (!tocou && modo === 'video') tentarDeNovo('não tocou em 10 s (' + estilo + ', readyState ' + video.readyState + ')');
      }, 10000);
    });
  }
  // Never the "vod" style as a fallback: its fake 4 h playlist makes the TV's player wait on segments that don't
  // exist yet, and the page froze for good, keys dead, the TV had to be unplugged (twice, 2026-12-04). ?estilo=vod
  // stays for tests only.
  function tentarDeNovo(porque) {
    tv.log('vídeo ao vivo: ' + porque);
    if (tentou) return;
    tentou = true;
    modo = 'nav'; entrarVideo();
  }
  video.addEventListener('playing', function () {
    if (!tocou) {
      tocou = true; tv.log('vídeo ao vivo tocando em ' + (Date.now() - tEntrada) + ' ms (' + estilo + ')');
      setTimeout(function () { if (modo === 'video' && !opcoes) pedirOpcoes(); }, 3000);   // the panel opens at once later
    }
  });
  video.addEventListener('error', function () {
    var c = video.error && video.error.code;
    if (modo === 'video' && video.getAttribute('src')) tentarDeNovo('erro ' + c + ' (' + estilo + ')');
  });
  setInterval(function () {
    if (modo !== 'video' || !tocou) return;
    var b = video.buffered, fim = b.length ? b.end(b.length - 1) : 0;
    tv.log('vídeo ao vivo (' + estilo + '): t ' + video.currentTime.toFixed(1) + ', buffer até ' + fim.toFixed(1) +
           ', readyState ' + video.readyState + (atrasoAgora !== null ? ', ' + atrasoAgora.toFixed(1) + ' s atrás' : ''));
  }, 30000);

  // ---------------- distance to the live edge ----------------
  // The player starts a (re)loaded live playlist at its first segment: currentTime 0 = that segment. Our playlist
  // numbers the kept segments, so the edge in currentTime terms = (MEDIA-SEQUENCE + listed - m0) × segment. A seek
  // inside the live stream wedged the TV's player for good (readyState 1, 2026-12-04), and loading the playlist again
  // to catch up left it stuck at readyState 2 for over a minute, then still 7.5 s behind: the distance is only
  // logged. (A fresh start is ~4.5 s behind; stalls add to it.)
  var m0 = null, atrasoAgora = null;
  function lerPlaylist(cb) {
    var src = video.getAttribute('src');
    if (!src) return cb(null);
    xhr('GET', src, null, function (e, x) {
      if (e || x.status !== 200 || video.getAttribute('src') !== src) return cb(null);
      var t = x.responseText;
      cb({ m: +((/MEDIA-SEQUENCE:(\d+)/.exec(t) || [0, 0])[1]), n: (t.match(/\.ts/g) || []).length,
           s: +((/EXTINF:([\d.]+)/.exec(t) || [0, 1])[1]) });
    }, 5000);
  }
  function marcarInicio() {
    m0 = null; atrasoAgora = null;
    if (estilo !== 'vivo') return;
    lerPlaylist(function (p) { if (p) m0 = p.m; });
  }
  setInterval(function () {
    if (modo !== 'video' || !tocou || m0 === null || video.paused) return;
    lerPlaylist(function (p) {
      if (!p || m0 === null) return;
      atrasoAgora = (p.m + p.n - m0) * p.s - video.currentTime;
    });
  }, 30000);
  var tControles = 0, tSaiuControles = 0;
  function entrarControles() {
    controles = true; tControles = Date.now();
    fecharPainel();
    document.body.className = 'video controles';
    $('osd').className = '';
    dica('Controles do ' + (NOMES[SITE] || 'site') + ' · Vermelho ou Voltar: volta ao vídeo');
    iniciarQuadros();
  }
  function sairControles() {
    controles = false; tSaiuControles = Date.now();
    dica('');
    document.body.className = modo === 'video' ? 'video' : '';
  }
  function dica(t) { var d = $('dica'); d.textContent = t; d.style.display = t ? 'block' : 'none'; }
  function sairVideo() {
    modo = 'nav';
    controles = false; dica('');
    fecharPainel(); opcoes = null; urlVideo = '';
    clearTimeout(vigia);
    document.body.className = '';
    $('osd').className = '';
    iniciarQuadros();
    setTimeout(function () {                      // unloading a playing <video> can block the TV for seconds
      video.removeAttribute('src');
      try { video.load(); } catch (e) {}
    }, 600);
  }

  // ---------------- icons (SVG: the TV's fonts lack or misdraw most symbols) ----------------
  var TR = ' fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"';
  var ICONES = {
    play: '<path d="M7.5 5.3v13.4a1.1 1.1 0 0 0 1.7.93l10.6-6.7a1.1 1.1 0 0 0 0-1.86L9.2 4.37A1.1 1.1 0 0 0 7.5 5.3z"/>',
    pausa: '<rect x="5.8" y="4.5" width="4.4" height="15" rx="1.4"/><rect x="13.8" y="4.5" width="4.4" height="15" rx="1.4"/>',
    proximo: '<path d="M4.5 6.1v11.8a1 1 0 0 0 1.57.82l8.6-5.9a1 1 0 0 0 0-1.64l-8.6-5.9A1 1 0 0 0 4.5 6.1z"/>' +
             '<rect x="16.4" y="5" width="3.3" height="14" rx="1.4"/>',
    audio: '<path d="M3.5 9.6h3.3l4.4-3.9a.8.8 0 0 1 1.3.6v11.4a.8.8 0 0 1-1.3.6l-4.4-3.9H3.5a.9.9 0 0 1-.9-.9v-3a.9.9 0 0 1 .9-.9z"/>' +
           '<path d="M15.6 8.8a4.4 4.4 0 0 1 0 6.4M18.3 6.2a8.1 8.1 0 0 1 0 11.6"' + TR + '/>',
    legendas: '<rect x="2.6" y="5" width="18.8" height="14" rx="3.2"' + TR + '/><path d="M6.5 14h5M14.2 14h3.3M6.5 10.4h2.6M11.8 10.4h5.7"' + TR + '/>',
    velocidade: '<path d="M4.3 17.6a8.6 8.6 0 1 1 15.4 0"' + TR + '/><path d="M12 14.4l3.9-4.9"' + TR + ' stroke-width="2.3"/><circle cx="12" cy="14.6" r="1.9"/>',
    qualidade: '<path d="M4 7.5h8.6M17.6 7.5H20M4 16.5h2.4M11.4 16.5H20"' + TR + '/><circle cx="15.1" cy="7.5" r="2.4"' + TR + '/>' +
               '<circle cx="8.9" cy="16.5" r="2.4"' + TR + '/>',
    reproducao: '<path d="M19.6 12a7.6 7.6 0 1 1-2.3-5.4"' + TR + '/><path d="M19.9 3.9v4.2h-4.2"' + TR + '/>' +
                '<path d="M10.3 9.2v5.6a.6.6 0 0 0 .92.5l4.3-2.8a.6.6 0 0 0 0-1l-4.3-2.8a.6.6 0 0 0-.92.5z"/>',
    opcoes: '<circle cx="5.5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="18.5" cy="12" r="2"/>',
    marca: '<path d="M5 12.6l4.4 4.4L19 7.4"' + TR + ' stroke-width="2.6"/>',
    caixa: '<rect x="3.5" y="3.5" width="17" height="17" rx="4.2"' + TR + ' stroke-width="2"/>',
    caixaMarcada: '<rect x="2.5" y="2.5" width="19" height="19" rx="4.8"/><path d="M7.2 12.3l3.3 3.3 6.4-6.7" fill="none" ' +
                  'stroke="#16191e" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>',
    cima: '<path d="M6 15l6-6 6 6"' + TR + ' stroke-width="2.4"/>',
    baixo: '<path d="M6 9l6 6 6-6"' + TR + ' stroke-width="2.4"/>'
  };
  var ICONE_MENU = { 'Áudio': 'audio', 'Legendas': 'legendas', 'Velocidade': 'velocidade', 'Qualidade': 'qualidade',
                     'Reprodução': 'reproducao' };
  function icone(nome, cls) {
    return '<svg class="ic' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" fill="currentColor">' + ICONES[nome] + '</svg>';
  }
  function esc(t) { return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;'); }
  function porHtml(el, html) { if (el._html !== html) { el._html = html; el.innerHTML = html; } }

  // ---------------- OSD ----------------
  var alvoSeek = null, timerSeek = null, timerOsd = null;
  function tempoAgora() {
    var v = est.video;
    if (!v) return 0;
    return v.pausado || v.carregando ? v.t : v.t + (Date.now() - recebidoEm) / 1000;
  }
  function hms(s) {
    s = Math.max(0, Math.floor(s));
    var h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, ss = s % 60;
    return (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (ss < 10 ? '0' : '') + ss;
  }
  function desenharOsd() {
    var v = est.video;
    if (!v) return;
    var t = alvoSeek !== null ? alvoSeek : tempoAgora(), dur = v.dur || 1;
    $('osd-titulo').textContent = v.titulo || est.titulo || '';
    porHtml($('osd-estado'), icone(v.pausado ? 'pausa' : 'play'));
    $('osd-feito').style.width = Math.min(100, tempoAgora() / dur * 100) + '%';
    var a = $('osd-alvo');
    a.style.display = alvoSeek !== null ? 'block' : 'none';
    if (alvoSeek !== null) a.style.left = Math.min(100, alvoSeek / dur * 100) + '%';
    $('osd-tempo').textContent = hms(t) + ' / ' + hms(dur);
    var pl = $('osd-pular');
    porHtml(pl, est.pular ? 'OK: ' + esc(est.pular) + icone('proximo') : '');
    pl.className = est.pular ? 'visivel' : '';
    if (v.pausado) $('osd').className = 'visivel';
    if (painel && $('pb-pp')) porHtml($('pb-pp'), icone(v.pausado ? 'play' : 'pausa'));
  }
  setInterval(function () { if (modo === 'video') desenharOsd(); }, 500);
  function mostrarOsd(ms) {
    $('osd').className = 'visivel';
    desenharOsd();
    clearTimeout(timerOsd);
    timerOsd = setTimeout(function () { if (!painel && !(est.video && est.video.pausado)) $('osd').className = ''; }, ms || 3000);
  }
  function esconderOsd() { clearTimeout(timerOsd); $('osd').className = ''; }
  var osdVisivel = function () { return $('osd').className === 'visivel'; };
  // a skippable segment (intro, credits…) starts: the bar comes up with "OK: Pular…" above it, and both go away
  // by themselves after OSD_PULAR_MS without a key; the pill stays offered (any key shows it again) until it ends
  var OSD_PULAR_MS = window.OR_OSD_PULAR_MS || 8000, pularAntes = '', pulouEm = 0;
  function verPular() {
    if (Date.now() - pulouEm < 4000) est.pular = '';      // just skipped: the page may still report it for a moment
    var p = modo === 'video' && !controles ? est.pular || '' : '';
    if (p && p !== pularAntes) mostrarOsd(OSD_PULAR_MS);
    pularAntes = p;
  }
  // the stream runs seconds behind the page: the TV's own <video> stops at once and plays on from its buffer (the
  // stretch up to the page's pause point; the PC cuts the still part out of the stream), so both feel immediate
  var tPausaLocal = 0;
  function playPause() {
    postar('/api/nav/tecla', { tecla: 'playpause' });
    if (est.video) {
      est.video.t = tempoAgora(); recebidoEm = Date.now(); est.video.pausado = !est.video.pausado;
      tPausaLocal = Date.now();
      if (est.video.pausado) video.pause();
      else { var p = video.play(); if (p && p.catch) p.catch(function () {}); }
    }
    mostrarOsd(2500);
  }

  // ---------------- the TV's own player panel ----------------
  // ↑/↓: a row of buttons under the bar (←/→ pick, OK acts, ↑ to the bar for seeking, ↓/Back close); a menu button
  // opens a list of the site's choices (audio, subtitles, speed…), read from the page by the extension
  var painel = null, iBotao = 0, lista = null, opcoes = null, pedindo = false, timerPainel = null, urlVideo = '';
  function pedirOpcoes() {
    if (pedindo) return;
    pedindo = true;
    var url = est.url, t0 = Date.now();
    xhr('POST', '/api/nav/player', { acao: 'opcoes' }, function (e, x) {
      pedindo = false;
      var d = null;
      try { d = JSON.parse(x.responseText); } catch (er) {}
      if (d && d.menus && est.url !== url) {          // another episode meanwhile: its own menus
        if (modo === 'video') setTimeout(pedirOpcoes, 1500);
      } else if (d && d.menus) {
        opcoes = { url: url, menus: d.menus, proximo: !!d.proximo };
        tv.log('player: ' + d.menus.length + ' menus do site em ' + (Date.now() - t0) + ' ms');
      } else tv.log('player: opções indisponíveis (' + ((d && d.erro) || (x && x.status)) + ')');
      if (painel) desenharPainel();
    }, 15000);
  }
  function botoes() {
    var v = est.video || {}, bs = [{ id: 'pp', icone: v.pausado ? 'play' : 'pausa', texto: '' }];
    if (opcoes) {
      opcoes.menus.forEach(function (m, i) {
        var marcado = null;
        // the button shows the choice in short ("Português (Brasil)" → "Português"); the list has it whole
        m.itens.forEach(function (it) { if (it.marcado && !it.caixa) marcado = it.nome.replace(/\s*\(.*\)$/, ''); });
        // icon + the current choice ("🔊 Japonês"); a menu of switches only: icon + its name
        bs.push({ id: 'm' + i, menu: i, icone: ICONE_MENU[m.nome] || 'opcoes', texto: marcado || m.nome });
      });
      if (opcoes.proximo) bs.push({ id: 'prox', icone: 'proximo', texto: 'Próximo episódio' });
    } else bs.push({ id: 'espera', texto: pedindo ? 'Lendo opções…' : 'Opções indisponíveis' });
    return bs;
  }
  function desenharPainel() {
    var caixa = $('osd-botoes'), bs = botoes();
    iBotao = Math.max(0, Math.min(iBotao, bs.length - 1));
    caixa.innerHTML = '';
    bs.forEach(function (b, i) {
      var el = document.createElement('span');
      el.className = 'pb' + (painel === 'botoes' && i === iBotao ? ' foco' : '');
      el.id = 'pb-' + b.id;
      if (!b.texto) el.className += ' so-icone';
      el.innerHTML = (b.icone ? icone(b.icone) : '') + (b.texto ? '<span>' + esc(b.texto) + '</span>' : '');
      caixa.appendChild(el);
    });
    caixa.style.display = painel ? 'block' : 'none';
    var f = caixa.children[iBotao];               // a row wider than the screen follows the focus
    if (f && painel === 'botoes') {
      if (f.offsetLeft + f.offsetWidth > caixa.scrollLeft + caixa.clientWidth) caixa.scrollLeft = f.offsetLeft + f.offsetWidth - caixa.clientWidth;
      else if (f.offsetLeft < caixa.scrollLeft) caixa.scrollLeft = f.offsetLeft;
    }
    $('osd-barra').className = painel === 'barra' ? 'foco' : '';
    var l = $('osd-lista');
    if (!lista || !opcoes || !opcoes.menus[lista.menu]) { l.style.display = 'none'; return; }
    var m = opcoes.menus[lista.menu], N = 8, ini = Math.max(0, Math.min(lista.i - 3, m.itens.length - N));
    l.innerHTML = '';
    var h = document.createElement('div'); h.className = 'tit'; h.textContent = m.nome; l.appendChild(h);
    m.itens.slice(ini, ini + N).forEach(function (it, k) {
      var el = document.createElement('div');
      el.className = 'it' + (ini + k === lista.i ? ' foco' : '') + (it.marcado ? ' marcado' : '');
      el.innerHTML = (it.caixa ? icone(it.marcado ? 'caixaMarcada' : 'caixa', 'caixa') : '') + '<span>' + esc(it.nome) + '</span>' +
        (it.marcado && !it.caixa ? icone('marca', 'marca') : '');
      l.appendChild(el);
    });
    if (m.itens.length > N) {
      var mais = document.createElement('div'); mais.className = 'mais';
      mais.innerHTML = icone('cima', ini > 0 ? '' : 'apagado') + '<span>' + (lista.i + 1) + ' de ' + m.itens.length + '</span>' +
        icone('baixo', ini + N < m.itens.length ? '' : 'apagado');
      l.appendChild(mais);
    }
    l.style.display = 'block';
  }
  function manterPainel() {
    clearTimeout(timerPainel);
    timerPainel = setTimeout(function () { fecharPainel(); mostrarOsd(10); }, lista ? 12000 : 6000);
  }
  function abrirPainel() {
    painel = 'botoes'; iBotao = 0; lista = null;
    if (!opcoes) pedirOpcoes();
    $('osd').className = 'visivel'; clearTimeout(timerOsd);
    desenharPainel(); manterPainel();
  }
  function fecharPainel() {
    painel = null; lista = null; clearTimeout(timerPainel);
    desenharPainel();
  }
  function ativar() {
    var b = botoes()[iBotao];
    if (!b) return;
    if (b.id === 'pp') { playPause(); $('osd').className = 'visivel'; }
    else if (b.menu !== undefined) {
      var m = opcoes.menus[b.menu], i = 0;
      m.itens.forEach(function (it, k) { if (it.marcado && !i) i = k; });
      lista = { menu: b.menu, i: i };
    } else if (b.id === 'prox') {
      tv.log('player: próximo episódio');
      xhr('POST', '/api/nav/player', { acao: 'proximo' }, null, 15000);
      opcoes = null; fecharPainel(); mostrarOsd(2500);
    } else if (b.id === 'espera' && !pedindo) pedirOpcoes();
  }
  function escolher() {
    var m = opcoes.menus[lista.menu], it = m.itens[lista.i];
    tv.log('player: ' + m.nome + ' → ' + it.nome);
    // shown at once; the page's own state comes back with the answer
    if (it.caixa) it.marcado = !it.marcado;
    else m.itens.forEach(function (x, k) { x.marcado = k === lista.i; });
    var url = est.url;
    xhr('POST', '/api/nav/player', { acao: 'escolher', menu: m.id, item: lista.i }, function (e, x) {
      var d = null;
      try { d = JSON.parse(x.responseText); } catch (er) {}
      if (d && d.menus && est.url === url) { opcoes = { url: url, menus: d.menus, proximo: !!d.proximo }; if (painel) desenharPainel(); }
      else if (!d || d.erro) tv.log('player: a escolha falhou (' + ((d && d.erro) || (x && x.status)) + ')');
    }, 15000);
    lista = null;
  }
  function teclaPainel(nome) {
    if (lista && !(opcoes && opcoes.menus[lista.menu])) lista = null;     // a new episode came meanwhile
    if (lista) {
      var n = opcoes.menus[lista.menu].itens.length;
      if (nome === 'cima') lista.i = Math.max(0, lista.i - 1);
      else if (nome === 'baixo') lista.i = Math.min(n - 1, lista.i + 1);
      else if (nome === 'ok') escolher();
      else if (nome === 'voltar' || nome === 'esquerda' || nome === 'stop') lista = null;
    } else if (painel === 'barra') {
      if (nome === 'esquerda') seek(-10);
      else if (nome === 'direita') seek(10);
      else if (nome === 'baixo') painel = 'botoes';
      else if (nome === 'ok') { playPause(); $('osd').className = 'visivel'; }
      else if (nome === 'voltar' || nome === 'stop') { fecharPainel(); mostrarOsd(10); return; }
    } else {
      var n2 = botoes().length;
      if (nome === 'esquerda') iBotao = Math.max(0, iBotao - 1);
      else if (nome === 'direita') iBotao = Math.min(n2 - 1, iBotao + 1);
      else if (nome === 'cima') painel = 'barra';
      else if (nome === 'ok') ativar();
      else if (nome === 'baixo' || nome === 'voltar' || nome === 'stop') { fecharPainel(); mostrarOsd(10); return; }
    }
    if (painel) { desenharPainel(); manterPainel(); }
  }
  function seek(delta) {
    var v = est.video;
    if (!v) return;
    if (alvoSeek === null) alvoSeek = tempoAgora();
    alvoSeek = Math.max(0, Math.min((v.dur || 0) - 2, alvoSeek + delta));
    mostrarOsd(4000);
    clearTimeout(timerSeek);
    timerSeek = setTimeout(function () {          // gathered: one seek after the last press
      postar('/api/nav/tecla', { t: alvoSeek });
      if (est.video && est.video.pausado) playPause();    // paused, the new picture would never reach the TV
      // the page's time catches up on its next report; until then the bar shows the target
      var alvo = alvoSeek;
      est.video.t = alvo; recebidoEm = Date.now();
      alvoSeek = null;
    }, 700);
  }

  // ---------------- keyboard (the page's text fields) ----------------
  var aguardandoCampo = false;
  var teclado = (function () {
    var LINHAS = ['1234567890', 'qwertyuiop', 'asdfghjkl-', 'zxcvbnm.@_'];
    var caixa = $('teclas'), texto = '', foco = [0, 0], timer = null, grade = [];
    LINHAS.forEach(function (l, i) {
      var div = document.createElement('div'); div.className = 'linha-t'; grade[i] = [];
      l.split('').forEach(function (c) { var s = document.createElement('span'); s.className = 't'; s.textContent = c; s.dataset.c = c; div.appendChild(s); grade[i].push(s); });
      caixa.appendChild(div);
    });
    var ult = document.createElement('div'); ult.className = 'linha-t'; grade[4] = [];
    [['espaço', ' '], ['apagar', '⌫'], ['limpar', 'limpar'], ['OK (buscar/entrar)', 'enviar']].forEach(function (p) {
      var s = document.createElement('span'); s.className = 't larga'; s.textContent = p[0] === 'apagar' ? '← apagar' : p[0]; s.dataset.c = p[1];
      ult.appendChild(s); grade[4].push(s);
    });
    caixa.appendChild(ult);
    function desenhar() {
      $('teclado-texto').textContent = texto;
      grade.forEach(function (l, i) { l.forEach(function (s, j) { s.className = s.className.replace(/ foco/g, '') + (i === foco[0] && j === foco[1] ? ' foco' : ''); }); });
    }
    function mandar(enviar) {
      clearTimeout(timer);
      postar('/api/nav/tecla', { texto: texto, enviar: !!enviar });
    }
    var api = {
      aberto: false,
      abrir: function () { api.aberto = true; texto = ''; foco = [1, 0]; $('teclado').className = 'visivel'; desenhar(); },
      fechar: function () { api.aberto = false; $('teclado').className = ''; },
      tecla: function (nome) {
        if (nome === 'voltar') { api.fechar(); return; }
        if (/^\d$/.test(nome)) { texto += nome; desenhar(); timer = setTimeout(mandar, 400); return; }
        var l = grade[foco[0]];
        if (nome === 'cima') foco[0] = Math.max(0, foco[0] - 1);
        else if (nome === 'baixo') foco[0] = Math.min(grade.length - 1, foco[0] + 1);
        else if (nome === 'esquerda') foco[1] = Math.max(0, foco[1] - 1);
        else if (nome === 'direita') foco[1] = Math.min(l.length - 1, foco[1] + 1);
        else if (nome === 'ok') {
          var c = grade[foco[0]][foco[1]].dataset.c;
          if (c === 'enviar') { mandar(true); api.fechar(); return; }
          if (c === '⌫') texto = texto.slice(0, -1); else if (c === 'limpar') texto = ''; else texto += c;
          clearTimeout(timer); timer = setTimeout(mandar, 400);
        }
        foco[1] = Math.min(foco[1], grade[foco[0]].length - 1);
        desenhar();
      }
    };
    return api;
  })();

  // ---------------- keys ----------------
  var SETAS = { cima: 'cima', baixo: 'baixo', esquerda: 'esq', direita: 'dir' };
  function sair() {
    saindo = true;
    tv.log('saindo para o launcher' + (nQuadros ? ' (' + nQuadros + ' quadros, média ' + Math.round(somaMs / nQuadros) + ' ms)' : ''));
    postar('/api/nav/sair', {});
    setTimeout(function () { location.href = '/inicio/'; }, 150);
  }
  // leaving by any other way (the remote's Home key, a reload): the PC closes its Firefox at once too
  window.addEventListener('pagehide', function () {
    if (!saindo && navigator.sendBeacon) navigator.sendBeacon('/api/nav/sair', '{}');
  });
  function tecla(nome) {
    ultimaTecla = Date.now();
    if (quadrosAtivos && emPausa) proximoQuadro(true);   // idle pause cut short: the answer to this key comes now
    if (teclado.aberto) { teclado.tecla(nome); return true; }
    if (modo === 'video' && controles) {             // the site's own player controls, on frames
      if (nome === 'vermelho') { postar('/api/nav/tecla', { tecla: 'fim-controles' }); sairControles(); }
      else if (SETAS[nome]) postar('/api/nav/tecla', { tecla: SETAS[nome] });
      else if (nome === 'ok') postar('/api/nav/tecla', { tecla: 'ok' });
      else if (nome === 'voltar') postar('/api/nav/tecla', { tecla: 'voltar' });
      return true;
    }
    if (modo === 'video') {
      if (nome === 'vermelho') { postar('/api/nav/tecla', { tecla: 'controles' }); entrarControles(); }
      else if (nome === 'retroceder') seek(-10);
      else if (nome === 'avancar') seek(10);
      else if (nome === 'play' || nome === 'pause' || nome === 'playpause') playPause();
      else if (painel) teclaPainel(nome);
      else if (nome === 'esquerda') seek(-10);
      else if (nome === 'direita') seek(10);
      // "Pular" on screen: OK takes it; with the bar hidden, OK first shows it (nothing skipped or paused unseen)
      else if (nome === 'ok' && est.pular && !osdVisivel()) mostrarOsd(OSD_PULAR_MS);
      else if (nome === 'ok' && est.pular) { postar('/api/nav/tecla', { tecla: 'ok' }); est.pular = ''; pularAntes = ''; pulouEm = Date.now(); mostrarOsd(3000); }
      else if (nome === 'ok') playPause();
      else if (nome === 'cima' || nome === 'baixo') abrirPainel();
      else if (nome === 'voltar' || nome === 'stop') {
        // the bar on screen: Back hides it; else it leaves the player
        if (osdVisivel() && !(est.video && est.video.pausado)) esconderOsd();
        else postar('/api/nav/tecla', { tecla: 'voltar' });
      }
      return true;
    }
    if (SETAS[nome]) postar('/api/nav/tecla', { tecla: SETAS[nome] });
    else if (nome === 'ok') {
      if (est.editavel) teclado.abrir();
      else { postar('/api/nav/tecla', { tecla: 'ok' }); aguardandoCampo = true; setTimeout(function () { aguardandoCampo = false; }, 1500); }
    } else if (nome === 'voltar') {
      if (est.inicial || !est.url) sair();
      else postar('/api/nav/tecla', { tecla: 'voltar' });
    } else if (nome === 'vermelho') sair();
    else return false;
    return true;
  }
  ['cima', 'baixo', 'esquerda', 'direita', 'ok', 'voltar', 'play', 'pause', 'playpause', 'stop', 'retroceder', 'avancar',
   'vermelho', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'].forEach(function (n) {
    tv.ao(n, function () { return tecla(n); });
  });

  abrir();
})();
