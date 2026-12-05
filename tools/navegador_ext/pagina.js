/* OpenRange TV — content script (every frame). Top frame: D-pad navigation drawn in the page (a ring around the
   focused element; arrows move it to the nearest element that way; OK clicks; Back goes back), text from the TV's
   keyboard, the page's state for the TV. Any frame: the biggest <video> reports its state and takes play/pause/seek.
   Site adapters (sites.js) add selectors and actions; without one, the generic rules apply. */
'use strict';
(function () {
  if (window.__orTV) return;
  window.__orTV = true;
  var TOPO = window === window.top;
  var SITE = OR_SITES.para(location.hostname);
  var A = SITE.adaptador;

  // ---------------- video (any frame) ----------------
  var ultimoV = '';
  function videoPrincipal() {
    var melhor = null, area = 0;
    var vs = document.querySelectorAll('video');
    for (var i = 0; i < vs.length; i++) {
      var r = vs[i].getBoundingClientRect(), a = r.width * r.height;
      if (a > area && (vs[i].currentSrc || vs[i].src || vs[i].readyState > 0)) { melhor = vs[i]; area = a; }
    }
    return melhor;
  }
  function estadoVideo() {
    var v = videoPrincipal();
    if (!v) return null;
    var td = A.tempo ? A.tempo(v) : null, dur = td ? td.dur : v.duration;   // the site's own timeline, when it knows better
    if (!(dur > 30)) return null;
    var r = v.getBoundingClientRect(), vista = innerWidth * innerHeight;
    return {
      t: Math.round((td ? td.t : v.currentTime) * 10) / 10, dur: Math.round(dur), pausado: v.paused,
      tocando: !v.paused && v.readyState > 2, carregando: !v.paused && v.readyState < 3,
      area: r.width * r.height, grande: vista > 0 && r.width * r.height >= vista * 0.25 && innerWidth >= 400,
      titulo: A.tituloVideo ? A.tituloVideo() : ''
    };
  }
  function enviarVideo() {
    var e = estadoVideo(), s = JSON.stringify(e);
    if (s === ultimoV) return;
    var tinha = ultimoV && ultimoV !== 'null';
    ultimoV = s;
    if (e || tinha) browser.runtime.sendMessage({ tipo: 'video', estado: e }).catch(function () {});
  }
  setInterval(enviarVideo, 500);
  // a pause or a resume at once: the PC cuts the paused stretch out of the TV's stream from that moment
  ['pause', 'play', 'playing'].forEach(function (ev) { document.addEventListener(ev, enviarVideo, true); });
  function acaoVideo(c) {
    var v = videoPrincipal();
    if (!v) return { erro: 'sem vídeo' };
    if (c.tipo === 'pausar') v.pause();
    else if (c.tipo === 'seek') {
      var td = A.tempo ? A.tempo(v) : null;
      var t = Math.max(0, Math.min(+c.t, ((td ? td.dur : v.duration) || 1e9) - 1));
      // through the site's player when the adapter knows how: an MSE player whose <video> is moved behind its back
      // may never fetch the new position (Crunchyroll, back 100 s: stuck "seeking" for good, 2026-12-04)
      if (!(A.seek && A.seek(v, t))) v.currentTime = t;
    }
    else if (c.acao === 'alternar') { if (v.paused) v.play(); else v.pause(); }
    else if (c.acao === 'tocar') v.play();
    else if (c.acao === 'tela-cheia') telaCheia(v);
    return { ok: true, t: v.currentTime, pausado: v.paused };
  }
  // "Fullscreen" by CSS: the player's box covers the window. The Fullscreen API is refused in this Firefox (no window
  // manager on its display: "Fullscreen request denied", 2026-12-04) and this way needs nothing from the site.
  var CSS_TELA = '.or-tela-cheia{position:fixed!important;left:0!important;top:0!important;right:0!important;bottom:0!important;' +
    'width:100vw!important;height:100vh!important;max-width:none!important;max-height:none!important;margin:0!important;' +
    'z-index:2147483646!important;background:#000!important;transform:none!important}' +
    '.or-tela-cheia video{width:100%!important;height:100%!important;object-fit:contain!important}' +
    'html.or-tela-cheia-pagina,html.or-tela-cheia-pagina body{overflow:hidden!important}';
  function telaCheia(v) {
    var alvo = (A.raizDoPlayer && A.raizDoPlayer(v)) || v;
    if (!document.getElementById('or-tela-css')) {
      var s = document.createElement('style'); s.id = 'or-tela-css'; s.textContent = CSS_TELA; document.documentElement.appendChild(s);
    }
    alvo.classList.add('or-tela-cheia');
    document.documentElement.classList.add('or-tela-cheia-pagina');
    window.scrollTo(0, 0);
    try { window.dispatchEvent(new Event('resize')); } catch (e) {}
  }
  function sairTelaCheia() {
    var els = document.querySelectorAll('.or-tela-cheia');
    for (var i = 0; i < els.length; i++) els[i].classList.remove('or-tela-cheia');
    document.documentElement.classList.remove('or-tela-cheia-pagina');
    try { window.dispatchEvent(new Event('resize')); } catch (e) {}
  }
  function emTelaCheia() { return !!document.fullscreenElement || !!document.querySelector('.or-tela-cheia'); }

  // the TV's own player panel (www/navegador/nav.js): the site's options through its adapter; without one, the
  // <video>'s speed
  var VELOCIDADES = [0.5, 0.75, 1, 1.25, 1.5, 2];
  function player(c) {
    if (A.player) return Promise.resolve(A.player(c)).catch(function (e) { return { erro: String(e) }; });
    var v = videoPrincipal();
    if (!v) return Promise.resolve({ erro: 'sem vídeo' });
    if (c.acao === 'escolher' && c.menu === 'velocidade' && VELOCIDADES[c.item]) v.playbackRate = VELOCIDADES[c.item];
    else if (c.acao === 'proximo') return Promise.resolve({ erro: 'sem próximo episódio' });
    return Promise.resolve({ proximo: false, menus: [{ id: 'velocidade', nome: 'Velocidade', itens: VELOCIDADES.map(function (x) {
      return { nome: String(x).replace('.', ',') + 'x', marcado: Math.abs(v.playbackRate - x) < 0.01 };
    }) }] });
  }
  // the site's own controls stay out of the live capture while the TV shows the video (red on the TV brings them)
  function semUi(sim) {
    if (!A.semUi) return;
    if (!document.getElementById('or-sem-ui-css')) {
      var s = document.createElement('style'); s.id = 'or-sem-ui-css';
      s.textContent = A.semUi.split(',').map(function (x) { return 'html.or-sem-ui ' + x.trim(); }).join(',') +
        '{opacity:0!important;transition:none!important}';
      document.documentElement.appendChild(s);
    }
    document.documentElement.classList.toggle('or-sem-ui', sim);
  }

  browser.runtime.onMessage.addListener(function (c) {
    if (c.tipo === 'seek' || c.tipo === 'pausar' || c.tipo === 'video') return Promise.resolve(acaoVideo(c));
    if (c.tipo === 'player') return player(c);
    if (c.tipo === 'js') {
      try {
        return Promise.resolve(new Function(c.codigo)()).then(function (r) { return JSON.parse(JSON.stringify(r === undefined ? null : r)); },
          function (e) { return { erro: String(e) }; });
      } catch (e) { return Promise.resolve({ erro: String(e) }); }
    }
    if (!TOPO) return;
    if (c.tipo === 'tecla') return Promise.resolve(tecla(c.tecla));
    if (c.tipo === 'texto') return Promise.resolve(texto(c.texto, c.enviar));
    if (c.tipo === 'tv') { relatar(true); return Promise.resolve({ ok: true }); }
  });

  if (!TOPO) return;

  // ---------------- D-pad (top frame) ----------------
  var SELETOR = 'a[href], button, input:not([type=hidden]), select, textarea, [tabindex]:not([tabindex="-1"]), ' +
                '[role=button], [role=link], [role=tab], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], ' +
                '[role=option], [role=checkbox], [role=switch], ' +
                '[contenteditable=""], [contenteditable=true]' + (A.focaveis ? ', ' + A.focaveis : '');
  var atual = null, anel = null, ultimaPos = null, modoAtual = 'nav';
  // "controls" (video mode, ↑/↓ on the TV): the D-pad only inside the player, its controls kept visible, the ring
  // drawn over the video; Back closes an open menu, then leaves
  var controles = false;
  function raizPlayer() {
    var v = videoPrincipal();
    return document.fullscreenElement || document.querySelector('.or-tela-cheia') || (A.raizDoPlayer && A.raizDoPlayer(v)) ||
      (v && v.parentElement) || null;
  }

  function retangulo(el) { return el.getBoundingClientRect(); }
  function visivel(el) {
    var r = retangulo(el);
    if (r.width < 6 || r.height < 6) return false;
    if (el.disabled || el.getAttribute('aria-hidden') === 'true') return false;
    if (A.ignorar && A.ignorar(el)) return false;
    var s = getComputedStyle(el);
    if (s.visibility === 'hidden' || +s.opacity < 0.05 || s.display === 'none') return false;
    if (el.offsetParent === null && s.position !== 'fixed') return false;
    // a modal open: only what is inside it; in controls mode only the player
    var m = controles ? raizPlayer() : modal();
    if (m && !m.contains(el)) return false;
    return !coberto(el, r);
  }
  function coberto(el, r) {
    // on screen and under something else (a banner, a fixed header): not reachable.
    // only judged when it is wholly on screen (a card cut by the screen's edge is under the page's fades there)
    if (r.top < 0 || r.bottom > innerHeight || r.left < 0 || r.right > innerWidth) return false;
    var pontos = [[0.5, 0.5], [0.15, 0.5], [0.85, 0.5], [0.5, 0.2], [0.5, 0.8]];
    for (var i = 0; i < pontos.length; i++) {
      var x = r.left + r.width * pontos[i][0], y = r.top + r.height * pontos[i][1];
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
      var e = document.elementFromPoint(x, y);
      if (!e || e === el || el.contains(e) || e.contains(el)) return false;
    }
    return true;
  }
  function modal() {
    var ms = document.querySelectorAll('[aria-modal=true], dialog[open]' + (A.modais ? ', ' + A.modais : ''));
    for (var i = ms.length - 1; i >= 0; i--) {
      var r = ms[i].getBoundingClientRect();
      if (r.width > 20 && r.height > 20 && getComputedStyle(ms[i]).visibility !== 'hidden') return ms[i];
    }
    return null;
  }
  function candidatos() {
    var todos = document.querySelectorAll(SELETOR), out = [];
    for (var i = 0; i < todos.length; i++) {
      var el = todos[i];
      // the outermost focusable of a nest (a card link wrapping a button counts once, as the card) unless the
      // adapter wants the inner ones
      if (!A.aninhados) {
        var pai = el.parentElement && el.parentElement.closest(SELETOR);
        if (pai && visivel(pai)) continue;
      }
      if (visivel(el)) out.push(el);
    }
    return out;
  }
  function centro(r) { return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }
  function geo(r, c, dir) {
    // distance along the direction (edge to edge), offset across it (0 = in line), centre offset; null = not that way
    var prim, orto, rc = centro(r), cc = centro(c);
    if (dir === 'dir') { if (c.left < r.right - 4 && cc.x <= rc.x + 4) return null; prim = Math.max(0, c.left - r.right); orto = sobra(r.top, r.bottom, c.top, c.bottom); }
    if (dir === 'esq') { if (c.right > r.left + 4 && cc.x >= rc.x - 4) return null; prim = Math.max(0, r.left - c.right); orto = sobra(r.top, r.bottom, c.top, c.bottom); }
    if (dir === 'baixo') { if (c.top < r.bottom - 4 && cc.y <= rc.y + 4) return null; prim = Math.max(0, c.top - r.bottom); orto = sobra(r.left, r.right, c.left, c.right); }
    if (dir === 'cima') { if (c.bottom > r.top + 4 && cc.y >= rc.y - 4) return null; prim = Math.max(0, r.top - c.bottom); orto = sobra(r.left, r.right, c.left, c.right); }
    return { prim: prim, orto: orto, desvio: (dir === 'dir' || dir === 'esq') ? Math.abs(cc.y - rc.y) : Math.abs(cc.x - rc.x) };
  }
  function pontuar(g) {
    // one in line with the current one (their ranges across the direction overlap) beats a closer one off to the side
    return g.prim + (g.orto > 0 ? 400 + g.orto * 3 : 0) + g.desvio * 0.2;
  }
  function fixo(el) {
    for (var e = el; e && e !== document.body; e = e.parentElement) {
      var p = getComputedStyle(e).position;
      if (p === 'fixed' || p === 'sticky') return true;
    }
    return false;
  }
  // c lies wholly before d going down/up (a row in between when r < c < d)
  function antes(c, d, dir) { return dir === 'baixo' ? c.bottom <= d.top + 4 : c.top >= d.bottom - 4; }
  function sobra(a1, a2, b1, b2) {          // gap between two ranges (0 when they overlap by more than a few px)
    if (Math.min(a2, b2) - Math.max(a1, b1) > 4) return 0;
    return Math.max(1, b2 <= a1 + 4 ? a1 - b2 : b1 - a2);
  }
  function mover(dir) {
    if (A.mover) { var feito = A.mover(atual, dir); if (feito) { focar(feito); return true; } }
    var cs = candidatos();
    if (!atual || !document.contains(atual) || cs.indexOf(atual) < 0) {
      // the ring's element went away (a rotating hero slide, a re-render): go on from what is now where it was
      var subst = ultimaPos && perto(cs, ultimaPos);
      if (!subst) { focar(inicial(cs)); return !!atual; }
      atual = subst;
    }
    var r = retangulo(atual), melhor = null, nota = Infinity, achados = [];
    for (var i = 0; i < cs.length; i++) {
      var el = cs[i];
      if (el === atual || el.contains(atual) || atual.contains(el)) continue;
      var rr = retangulo(el), g = geo(r, rr, dir);
      if (!g) continue;
      var n = pontuar(g);
      achados.push({ el: el, r: rr, g: g, n: n });
      if (n < nota) { nota = n; melhor = el; }
    }
    // ↑/↓ with the in-line pick rows away: a whole row in between, less off to the side than that pick is far, comes first
    var mg = null;
    for (var k = 0; k < achados.length; k++) if (achados[k].el === melhor) mg = achados[k];
    // ↑/↓: a fixed bar (the site's header) only once nothing of the page is left that way (rows scrolled away above)
    var semFixos = false;
    if (mg && (dir === 'baixo' || dir === 'cima') && fixo(mg.el) && !fixo(atual)) {
      var nota3 = Infinity, outro = null;
      for (var f = 0; f < achados.length; f++) if (achados[f].n < nota3 && !fixo(achados[f].el)) { nota3 = achados[f].n; outro = achados[f]; }
      if (outro) { mg = outro; melhor = outro.el; semFixos = true; }
    }
    if (mg && (dir === 'baixo' || dir === 'cima')) {
      var nota2 = Infinity;
      for (var j = 0; j < achados.length; j++) {
        var a = achados[j];
        if (a.g.orto > 0 && a.g.orto < mg.g.prim && antes(r, a.r, dir) && antes(a.r, mg.r, dir) && a.n < nota2 && !(semFixos && fixo(a.el))) { nota2 = a.n; melhor = a.el; }
      }
    }
    if (melhor) { focar(melhor); return true; }
    // nothing more that way: scroll the page a screen (lists that load as you scroll)
    if (dir === 'baixo' || dir === 'cima') { window.scrollBy(0, (dir === 'baixo' ? 0.6 : -0.6) * innerHeight); desenhar(); }
    return false;
  }
  function inicial(cs) {
    if (A.inicial) { var el = A.inicial(cs); if (el) return el; }
    // a text field the page focused by itself (a search page): typing is what it is for
    var ae = document.activeElement;
    if (ae && editavel(ae) && cs.indexOf(ae) >= 0) return ae;
    // the first one on screen nearest to where the ring was; on a new page the first one below the top bar
    return perto(cs, ultimaPos || { x: 0, y: innerHeight * 0.15 }) || cs[0] || null;
  }
  function perto(cs, ref) {
    var melhor = null, nota = Infinity;
    for (var i = 0; i < cs.length; i++) {
      var r = retangulo(cs[i]);
      if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
      var c = centro(r), n = Math.abs(c.x - ref.x) + Math.abs(c.y - ref.y) * 2;
      if (n < nota) { nota = n; melhor = cs[i]; }
    }
    return melhor;
  }
  function focar(el) {
    // the old one gets its mouse-out (a card's hover panel stays open otherwise, Crunchyroll)
    if (atual && atual !== el && document.contains(atual)) {
      try { atual.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })); atual.dispatchEvent(new MouseEvent('mouseleave')); } catch (e) {}
    }
    atual = el;
    if (!el) { desenhar(); relatar(); return; }
    var r = retangulo(el), margem = 40;
    if (r.top < margem || r.bottom > innerHeight - margem) {
      el.scrollIntoView({ block: r.height > innerHeight * 0.7 ? 'start' : 'center', inline: 'nearest' });
      r = retangulo(el);
    }
    // rows: their own horizontal scroller moved directly, with its "scroll-snap: x mandatory" turned off (it pulls
    // any smaller step, scrollIntoView too, back to where it was: Crunchyroll 2026-12-04)
    var sc = rolavelX(el);
    if (sc) {
      sc.style.scrollSnapType = 'none';
      var cr = sc.getBoundingClientRect(), esq = Math.max(cr.left, 0), dir = Math.min(cr.right, innerWidth);
      if (r.right > dir - 8) sc.scrollLeft += r.right - dir + 60;
      else if (r.left < esq + 8) sc.scrollLeft -= esq - r.left + 60;
    } else if (r.left < 0 || r.right > innerWidth) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    try { el.focus({ preventScroll: true }); } catch (e) {}
    try { el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); el.dispatchEvent(new MouseEvent('mouseenter')); } catch (e) {}
    ultimaPos = centro(retangulo(el));
    desenhar();
    relatar();
  }
  function rolavelX(el) {
    for (var e = el.parentElement; e && e !== document.body; e = e.parentElement) {
      if (e.scrollWidth > e.clientWidth + 4) {
        var o = getComputedStyle(e).overflowX;
        if (o === 'auto' || o === 'scroll') return e;
      }
    }
    return null;
  }
  function desenhar() {
    if (!anel) {
      anel = document.createElement('div');
      anel.id = 'or-tv-anel';
      anel.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;box-sizing:border-box;' +
        'border:4px solid #ffcc00;border-radius:8px;box-shadow:0 0 0 3px rgba(0,0,0,.65),0 0 18px rgba(255,204,0,.6);display:none';
    }
    if (!anel.isConnected) (document.body || document.documentElement).appendChild(anel);
    if (!atual || (!controles && (modoAtual === 'video' || emTelaCheia()))) { anel.style.display = 'none'; return; }
    var dono = document.fullscreenElement && !controles ? null : document.fullscreenElement;
    if (dono && anel.parentNode !== dono) dono.appendChild(anel);           // drawn inside the fullscreen element
    else if (!dono && anel.parentNode !== (document.body || document.documentElement)) (document.body || document.documentElement).appendChild(anel);
    var r = retangulo(atual);
    anel.style.display = 'block';
    anel.style.left = (r.left - 6) + 'px'; anel.style.top = (r.top - 6) + 'px';
    anel.style.width = (r.width + 12) + 'px'; anel.style.height = (r.height + 12) + 'px';
  }
  addEventListener('scroll', function () { desenhar(); }, true);
  addEventListener('resize', function () { desenhar(); });
  setInterval(function () {            // the page moved things (lazy loading, animations)
    if (atual && !document.contains(atual)) { atual = null; }
    desenhar();
  }, 400);

  function editavel(el) {
    if (!el) return false;
    if (el.isContentEditable) return true;
    if (el.tagName === 'TEXTAREA') return true;
    return el.tagName === 'INPUT' && !/^(button|submit|checkbox|radio|range|color|file|image|reset)$/i.test(el.type);
  }
  function ok() {
    if (!atual) { mover('baixo'); return; }
    if (A.ok && A.ok(atual)) return;
    if (editavel(atual)) { atual.focus(); relatar(true); return; }
    var antes = menuAberto();
    atual.click();
    // a menu opened: the ring goes to its checked item (or its first one)
    setTimeout(function () {
      var m = menuAberto();
      if (!m || m === antes || (atual && m.contains(atual))) return;
      var marcado = m.querySelector('[aria-checked=true], [aria-selected=true]');
      var cs = candidatos().filter(function (el) { return m.contains(el); });
      focar(marcado && cs.indexOf(marcado) >= 0 ? marcado : cs[0] || null);
    }, 300);
  }
  function voltar() {
    if (controles) {
      var menu = menuAberto();
      if (menu) { fecharMenu(menu); return; }
      sairControles(); return;
    }
    if (document.fullscreenElement) { document.exitFullscreen(); return; }
    if (document.querySelector('.or-tela-cheia')) sairTelaCheia();     // and back: Back leaves the player
    if (A.voltar && A.voltar()) return;
    history.back();
  }
  function menuAberto() {
    var raiz = raizPlayer() || document;
    var ms = raiz.querySelectorAll('[role=menu], [role=listbox], [role=dialog]' + (A.menus ? ', ' + A.menus : ''));
    for (var i = 0; i < ms.length; i++) { var r = ms[i].getBoundingClientRect(); if (r.width > 20 && r.height > 20 && getComputedStyle(ms[i]).visibility !== 'hidden') return ms[i]; }
    return null;
  }
  function fecharMenu(menu) {
    if (A.fecharMenu && A.fecharMenu(menu)) return;
    // the button that opened it (aria-expanded) closes it and takes the ring back; else Escape. Never a click on the
    // player itself: that pauses the video.
    var botao = (raizPlayer() || document).querySelector('[aria-expanded=true]');
    if (botao) { botao.click(); focar(botao); return; }
    ['keydown', 'keyup'].forEach(function (tipo) {
      (document.activeElement || document).dispatchEvent(new KeyboardEvent(tipo, { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true }));
    });
  }
  var mexer = null;
  // a mouse move over the player, sent to the element under the point as a real one would be (the player's listener
  // sits on an inner layer: an event sent to its container never reaches it, Crunchyroll 2026-12-04)
  function mexerMouse() {
    var r = raizPlayer();
    if (!r) return;
    var b = r.getBoundingClientRect(), x = b.left + b.width / 2, y = b.top + b.height * 0.6;
    var alvo = document.elementFromPoint(x, y);
    if (!alvo || !r.contains(alvo)) alvo = r;
    var o = { bubbles: true, clientX: x, clientY: y };
    try { alvo.dispatchEvent(new PointerEvent('pointermove', o)); } catch (e) {}
    alvo.dispatchEvent(new MouseEvent('mousemove', o));
  }
  function entrarControles() {
    controles = true;
    semUi(false);
    clearInterval(mexer);
    mexer = setInterval(function () { if (controles) mexerMouse(); }, 700);   // the player hides its controls when the mouse stops
    mexerMouse();
    setTimeout(function () {
      var cs = candidatos();
      focar((A.inicialControles && A.inicialControles(cs)) || cs[0] || null);
      relatar(true);
    }, 250);
  }
  function sairControles() {
    controles = false;
    clearInterval(mexer);
    atual = null;
    desenhar();
    relatar(true);
  }
  function tecla(t) {
    focoAuto = null;
    var r = { ok: true };
    if (t === 'controles') { if (!controles) entrarControles(); return r; }
    if (t === 'fim-controles') {                    // red again on the TV: the site's menu closed, back to the video
      var menu = controles && menuAberto();
      if (menu) fecharMenu(menu);
      if (controles) sairControles();
      return r;
    }
    if (modoAtual === 'video' && !controles) {
      if (A.teclaVideo && A.teclaVideo(t)) return r;
      if (t === 'ok') {
        if (A.pular && A.pular()) return r;
        browser.runtime.sendMessage({ tipo: 'para-video', cmd: { tipo: 'video', acao: 'alternar' } }).catch(function () {});
        return r;
      }
      if (t === 'voltar') { voltar(); return r; }
      return r;
    }
    if (t === 'cima' || t === 'baixo' || t === 'esq' || t === 'dir') r.moveu = mover(t);
    else if (t === 'ok') ok();
    else if (t === 'voltar') voltar();
    else if (t === 'tela-cheia') { var v = videoPrincipal(); if (v) telaCheia(v); }
    return r;
  }
  var campo = null;           // the text field being typed into (the TV's keyboard sends the whole text a few times)
  function texto(s, enviar) {
    var el = atual && editavel(atual) ? atual : campo && document.contains(campo) ? campo : document.activeElement;
    if (!editavel(el)) return { erro: 'nenhum campo de texto em foco' };
    campo = el;
    el.focus();
    var proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    if (el.isContentEditable) el.textContent = s;
    else Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, s);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    if (enviar) {
      if (A.enviarTexto && A.enviarTexto(el)) return { ok: true };
      ['keydown', 'keypress', 'keyup'].forEach(function (tipo) {
        el.dispatchEvent(new KeyboardEvent(tipo, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
      });
      if (el.form) { try { el.form.requestSubmit(); } catch (e) {} }
    }
    return { ok: true };
  }

  // ---------------- state for the TV ----------------
  function relatar(ja) {
    var foco = null, dpr = devicePixelRatio || 1;
    if (atual && document.contains(atual)) {
      var r = retangulo(atual);
      foco = { x: Math.round(r.left * dpr), y: Math.round(r.top * dpr), w: Math.round(r.width * dpr), h: Math.round(r.height * dpr) };
    }
    var e = {
      url: location.href, titulo: document.title, foco: foco, editavel: editavel(atual), site: SITE.nome,
      inicial: A.paginaInicial ? A.paginaInicial() : location.pathname === '/',
      controles: controles, pular: A.textoPular ? A.textoPular() || '' : '',
      forcaModo: A.modo ? A.modo() : '', aviso: A.aviso ? A.aviso() : '',
      tituloVideo: A.tituloVideo ? A.tituloVideo() : ''
    };
    browser.runtime.sendMessage({ tipo: 'topo', estado: e, ja: !!ja }).catch(function () {});
  }
  // the TV's mode follows the background's verdict; the ring hides while a video is the screen
  var ultimoModo = '', ultimoPular = '';
  setInterval(function () {
    var e = estadoVideo(), m = (A.modo && A.modo()) || (e && e.grande && (e.tocando || e.t > 1) ? 'video' : '');
    // a video in another frame: the background decides; here only this frame's view of it
    modoAtual = m || (emTelaCheia() ? 'video' : 'nav');
    if (modoAtual !== ultimoModo) { ultimoModo = modoAtual; desenhar(); }
    semUi(modoAtual === 'video' && !controles);
    // the site's "skip intro" button comes and goes by itself: the TV shows "OK: Pular…" while it is there
    var p = A.textoPular ? A.textoPular() || '' : '';
    if (p !== ultimoPular) { ultimoPular = p; relatar(); }
    if (A.cuidar) A.cuidar(modoAtual);
    recusarCookies();
  }, 500);
  // cookie banners: "reject all" when the site's banner has it (OneTrust, Didomi, Usercentrics…), once per page
  var recusou = false;
  function recusarCookies() {
    if (recusou) return;
    var b = document.querySelector('#onetrust-reject-all-handler, .ot-pc-refuse-all-handler, #didomi-notice-disagree-button, ' +
                                   '[data-testid=uc-deny-all-button], #truste-consent-required, .cc-deny');
    if (b && b.getBoundingClientRect().width > 0) { recusou = true; b.click(); setTimeout(function () { relatar(true); }, 500); }
  }
  var ultimaUrl = location.href;
  setInterval(function () {             // SPA navigation: new page, ring starts over
    if (location.href === ultimaUrl) return;
    // only the query changed and the ring's element is still there (a search typing ?q=…): the same page
    var mesma = location.href.split('?')[0].split('#')[0] === ultimaUrl.split('?')[0].split('#')[0] &&
                ((atual && document.contains(atual)) || (campo && document.contains(campo)));
    ultimaUrl = location.href;
    if (!mesma) novaPagina();
  }, 300);
  // a new page: the ring starts on its main action (adapter) or the first thing on screen, without a key press.
  // SPAs draw the top bar first: while no key was pressed, the ring moves to the adapter's main action when it shows up.
  var timerNova = null, focoAuto = null;
  function novaPagina() {
    atual = null; ultimaPos = null; focoAuto = null; campo = null;
    if (controles) sairControles();
    clearTimeout(timerNova);
    var tentativas = 0;
    (function tentar() {
      timerNova = setTimeout(function () {
        if (atual && atual !== focoAuto) return;
        var cs = candidatos(), principal = A.inicial && cs.length ? A.inicial(cs) : null;
        if (principal) { if (principal !== atual) focar(principal); focoAuto = null; relatar(true); return; }
        if (!atual && cs.length) { focar(inicial(cs)); focoAuto = atual; relatar(true); }
        if (++tentativas < 30 && (!atual || (A.inicial && focoAuto))) tentar();   // up to ~15 s (first load is slow)
      }, tentativas ? 500 : 900);
    })();
  }
  addEventListener('DOMContentLoaded', function () { if (A.estilo) { var s = document.createElement('style'); s.textContent = A.estilo; document.documentElement.appendChild(s); } relatar(true); novaPagina(); });
  addEventListener('load', function () { relatar(true); });
  // Back/Forward restores a page from Firefox's cache without loading it again: report it anyway
  addEventListener('pageshow', function (ev) { if (ev.persisted) { novaPagina(); relatar(true); } });
})();
