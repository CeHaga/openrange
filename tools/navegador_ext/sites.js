/* OpenRange TV — site adapters. Each one can define (all optional):
   focaveis (extra CSS selector), ignorar(el), modais (selector), aninhados (keep nested focusables),
   inicial(candidates) → element, mover(current, dir) → element, ok(el) → handled?, voltar() → handled?,
   paginaInicial() → bool, modo() → 'video'|'nav'|'', tituloVideo() → string, raizDoPlayer(video) → element,
   teclaVideo(key) → handled?, enviarTexto(input) → handled?, cuidar(mode) (every 0.5 s), estilo (CSS), aviso() → string,
   seek(video, t) → handled? (through the site's player), tempo(video) → {t, dur} or null (the episode's time when the
   <video>'s own is wrong), semUi (CSS selector hidden while the TV shows the video: the
   site's own controls never cover the live capture), player({acao: 'opcoes'|'escolher'|'proximo', menu, item}) →
   Promise of {menus: [{id, nome, itens: [{nome, marcado}]}], proximo} (the TV's own player panel). */
'use strict';
var OR_SITES = {
  lista: {},
  para: function (host) {
    for (var nome in OR_SITES.lista) {
      var doms = (OR_CFG.sites || {})[nome] || [];
      for (var i = 0; i < doms.length; i++) {
        if (host === doms[i] || host.slice(-doms[i].length - 1) === '.' + doms[i]) return { nome: nome, adaptador: OR_SITES.lista[nome] };
      }
    }
    return { nome: '', adaptador: {} };
  }
};

OR_SITES.lista.crunchyroll = {
  // never a target: the hero carousel's other slides (kept hidden in the DOM) and its page dots (‹ › change the slide)
  ignorar: function (el) { return !!el.closest('[class*="hero-carousel__item--is-hidden"], [class*="hero-carousel__pagination"]'); },
  // a card (poster + title + hover buttons) is one target; OK opens it
  focaveis: '[class*="browse-card--"], [class*="playable-card--"]',
  ok: function (el) {
    if (!/(browse|playable)-card--/.test(el.className)) return false;
    var a = el.querySelector('a[href*="/watch/"]') || el.querySelector('a[href*="/series/"]') || el.querySelector('a[href]');
    if (a) a.click();
    return !!a;
  },
  // the page's main action first (series: "Começar a assistir"/"A seguir"; home: the hero's)
  inicial: function (cs) {
    for (var i = 0; i < cs.length; i++) {
      var r = cs[i].getBoundingClientRect();
      // the series/movie main button ("A Seguir E1"), when it lies within the page's first screen
      if (/button--is-primary/.test(cs[i].className) && r.width > 0 && r.top + scrollY >= 0 && r.bottom + scrollY <= innerHeight) return cs[i];
    }
    return null;
  },
  // seeking through the player's own timeline (React: mousedown, change, mouseup commits): setting the <video>'s
  // currentTime behind the MSE player's back left it "seeking" forever when going back past its buffer
  seek: function (v, t) {
    var s = document.querySelector('input.timeline-slider, input[aria-label="Linha do tempo"]');
    if (!s) return false;
    var set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    s.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, buttons: 1 }));
    set.call(s, String(Math.round(t * 10) / 10));
    s.dispatchEvent(new Event('input', { bubbles: true }));
    s.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    return true;
  },
  // the TV's bar: "Gachiakuta · E12 - Algo como uma maldição"
  tituloVideo: function () {
    var h = document.querySelector('h1.title, h1'), sr = document.querySelector('a.show-title-link');
    return [sr && sr.textContent.trim(), h && h.textContent.trim()].filter(Boolean).join(' · ');
  },
  // the player (Bitmovin with Crunchyroll's own controls): fullscreen on its container keeps the controls
  raizDoPlayer: function () { return document.getElementById('player-container'); },
  inicialControles: function (cs) {
    for (var i = 0; i < cs.length; i++) if (/idioma|legenda/i.test(cs[i].getAttribute('aria-label') || '')) return cs[i];
    return null;
  },
  // the episode's time and length from the player's own timeline. After a pre-roll ad (2026-12-05, Shangri-La Frontier
  // E50: 23:45 episode) the <video> got a fresh MSE source whose duration was only what was buffered (278 s) and grew
  // later; the timeline's max is the episode's real length. currentTime is kept when it agrees with the timeline (it
  // is finer); when it doesn't, the <video> isn't playing the episode's time (an ad in it): the timeline's value.
  tempo: function (v) {
    var s = document.querySelector('input.timeline-slider, input[aria-label="Linha do tempo"]');
    var max = s ? parseFloat(s.max) : NaN, val = s ? parseFloat(s.value) : NaN;
    if (!(max > 30) || !isFinite(val)) return null;
    return { t: Math.abs(v.currentTime - val) < 3 ? v.currentTime : val, dur: max };
  },
  duracao: function (v) { var td = OR_SITES.lista.crunchyroll.tempo(v); return td ? td.dur : v.duration; },
  // "Pular abertura" / "Pular créditos": the site shows its button for a few seconds only (then aria-hidden: a click
  // does nothing, 2026-12-05), but the segment lasts longer. Crunchyroll publishes each episode's segments
  // (skip-events: intro, recap, credits, preview, with start/end in seconds): the TV offers "Pular" during the whole
  // segment, and OK clicks the site's button while it is live, else seeks to the segment's end.
  botaoPular: function () {
    var raiz = document.getElementById('player-container');
    if (!raiz) return null;
    var bs = raiz.querySelectorAll('button, [role=button]');
    for (var i = 0; i < bs.length; i++) {
      var txt = (bs[i].getAttribute('aria-label') || bs[i].textContent || '').trim(), r = bs[i].getBoundingClientRect();
      if (/^(pular|skip)/i.test(txt) && r.width > 10 && bs[i].getAttribute('aria-hidden') !== 'true') return bs[i];
    }
    return null;
  },
  ROTULOS: { intro: 'Pular abertura', recap: 'Pular recapitulação', credits: 'Pular créditos', preview: 'Pular prévia' },
  trechos: { id: '', lista: [] },
  // the segments of the episode on screen (fetched once per episode; none when the site has none)
  lerTrechos: function () {
    var cr = OR_SITES.lista.crunchyroll, m = /\/watch\/([A-Z0-9]+)/.exec(location.pathname), id = m ? m[1] : '';
    if (id === cr.trechos.id) return cr.trechos.lista;
    cr.trechos = { id: id, lista: [] };
    if (!id) return [];
    fetch('https://static.crunchyroll.com/skip-events/production/' + id + '.json').then(function (r) { return r.ok ? r.json() : {}; })
      .then(function (d) {
        if (cr.trechos.id !== id) return;
        cr.trechos.lista = Object.keys(cr.ROTULOS).filter(function (k) {
          return d[k] && isFinite(d[k].start) && isFinite(d[k].end) && d[k].end - d[k].start >= 5;
        }).map(function (k) { return { tipo: k, inicio: +d[k].start, fim: +d[k].end }; });
      }).catch(function () {});
    return [];
  },
  trechoAtual: function () {
    var v = document.querySelector('#player-container video') || document.querySelector('video'), lista = OR_SITES.lista.crunchyroll.lerTrechos();
    if (!v || !isFinite(v.currentTime)) return null;
    for (var i = 0; i < lista.length; i++) {
      // the end of an episode's credits is the end of the video: skipping there is "next episode", as the site does
      if (v.currentTime >= lista[i].inicio && v.currentTime < Math.min(lista[i].fim, OR_SITES.lista.crunchyroll.duracao(v) || 1e9) - 2) return lista[i];
    }
    return null;
  },
  textoPular: function () {
    var cr = OR_SITES.lista.crunchyroll, b = cr.botaoPular(), t = cr.trechoAtual();
    if (b) return (b.getAttribute('aria-label') || b.textContent).trim();
    return t ? cr.ROTULOS[t.tipo] : '';
  },
  pular: function () {
    var cr = OR_SITES.lista.crunchyroll, b = cr.botaoPular(), t = cr.trechoAtual();
    if (b) { b.click(); return true; }
    if (!t) return false;
    var v = document.querySelector('#player-container video') || document.querySelector('video');
    if (!cr.seek(v, Math.min(t.fim, (cr.duracao(v) || t.fim) - 0.5))) v.currentTime = t.fim;
    return true;
  },
  paginaInicial: function () { return /^\/([a-z]{2}(-[a-z]{2})?\/?)?(discover\/?)?$/.test(location.pathname); },
  // the whole controls layer (bar, buttons, menus, "skip" pill, rating notice): the TV draws its own. Subtitles are
  // in the video picture itself (no text in the DOM, 2026-12-04), so they stay.
  semUi: '#player-container [class*="transition-opacity"], #player-container [role=menu]',
  // the TV's player panel: the site's menus (audio + subtitles, speed, settings + quality) opened and read out of
  // sight (semUi hides them), one at a time; a choice clicks the item, which closes its menu by itself
  player: function (c) {
    var cr = OR_SITES.lista.crunchyroll;
    cr.fila = (cr.fila || Promise.resolve()).then(function () { return cr.fazer(c); }, function () { return cr.fazer(c); });
    return cr.fila;
  },
  BOTOES: [/idioma|language/i, /velocidade|speed/i, /configura|settings/i],
  NOMES: [[/áudio|audio/i, 'Áudio'], [/legenda|subtitle|caption/i, 'Legendas'], [/velocidade|speed/i, 'Velocidade'],
          [/qualidade|quality/i, 'Qualidade'], [/./, 'Reprodução']],
  esperar: function (ms) { return new Promise(function (ok) { setTimeout(ok, ms); }); },
  botao: function (re) {
    var raiz = document.getElementById('player-container'), bs = raiz ? raiz.querySelectorAll('button[aria-label]') : [];
    for (var i = 0; i < bs.length; i++) if (re.test(bs[i].getAttribute('aria-label'))) return bs[i];
    return null;
  },
  lerMenus: function (ib) {
    var cr = OR_SITES.lista.crunchyroll, out = [];
    var ms = document.querySelectorAll('#player-container [role=menu][aria-label]');
    for (var i = 0; i < ms.length; i++) {
      var rot = ms[i].getAttribute('aria-label'), nome = rot;
      for (var k = 0; k < cr.NOMES.length; k++) if (cr.NOMES[k][0].test(rot)) { nome = cr.NOMES[k][1]; break; }
      var its = ms[i].querySelectorAll('[role=menuitemradio], [role=menuitemcheckbox]'), itens = [];
      for (var j = 0; j < its.length; j++) {
        itens.push({ nome: (its[j].getAttribute('aria-label') || its[j].textContent).trim(),
                     marcado: its[j].getAttribute('aria-checked') === 'true',
                     caixa: its[j].getAttribute('role') === 'menuitemcheckbox' });
      }
      if (itens.length) out.push({ id: ib + '|' + rot, nome: nome, itens: itens, el: its });
    }
    return out;
  },
  // open toggle ib, run f(menus) while it is open, close it if it still is
  comMenu: function (ib, f) {
    var cr = OR_SITES.lista.crunchyroll, b = cr.botao(cr.BOTOES[ib]);
    if (!b) return Promise.resolve(null);
    if (b.getAttribute('aria-expanded') !== 'true') b.click();
    return cr.esperar(350).then(function () {
      var r = f(cr.lerMenus(ib));
      return cr.esperar(r && r.depois || 0).then(function () {
        if (b.getAttribute('aria-expanded') === 'true') b.click();
        return r;
      });
    });
  },
  fazer: function (c) {
    var cr = OR_SITES.lista.crunchyroll;
    if (c.acao === 'proximo') {
      var p = cr.botao(/próximo episódio|next episode/i);
      if (p) p.click();
      return Promise.resolve(p ? { ok: true } : { erro: 'sem próximo episódio' });
    }
    var ler = function () {
      var todos = [];
      return [0, 1, 2].reduce(function (pr, ib) {
        return pr.then(function () {
          return cr.comMenu(ib, function (ms) { todos = todos.concat(ms); });
        });
      }, Promise.resolve()).then(function () {
        todos.forEach(function (m) { delete m.el; });
        return { menus: todos, proximo: !!cr.botao(/próximo episódio|next episode/i) };
      });
    };
    if (c.acao === 'escolher') {
      var ib = parseInt(String(c.menu).split('|')[0], 10), feito = false;
      return cr.comMenu(ib, function (ms) {
        for (var i = 0; i < ms.length; i++) {
          if (ms[i].id === c.menu && ms[i].el[c.item]) { ms[i].el[c.item].click(); feito = true; return { depois: 400 }; }
        }
      }).then(function () { return cr.esperar(300); }).then(ler).then(function (r) { r.escolheu = feito; return r; });
    }
    return ler();
  }
};
