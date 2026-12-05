/* ponte.js — runs INSIDE the Jellyfin server's own web UI (jellyfin-web), injected by tools/jfweb.py before the
 * app's bundles. The page is shown in an <iframe> by our client (www/jellyfin/app.js, "modo web").
 *
 *  - Logs jellyfin-web in with our client's session (token passed in the URL once: ?or_t=…&or_u=…), so the
 *    user doesn't log in twice and both share one device/session on the server.
 *  - Defines window.NativeShell (the hook jellyfin-web offers to native apps: Android, webOS) with a "tv" layout and
 *    a player plugin of the highest priority, OpenRangePlayer, that hands every video/audio playback to the parent
 *    page: our player (the TV's native <video src>), never jellyfin-web's MSE/hls.js player.
 *  - Keys: Back (8 on this TV) becomes jellyfin-web's "back" command; at the start page jellyfin-web calls
 *    NativeShell.AppHost.exit() → the parent leaves. Red → the parent's web-mode menu. While the parent shows
 *    something (player, on-screen keyboard, menu), keys are forwarded to it. Keys the parent forwards here
 *    (if the TV keeps focus on the parent) are re-dispatched as synthetic events.
 *  - Text fields: OK on a text input asks the parent for its on-screen keyboard (the TV has no usable IME).
 *  - History: an iframe's navigations go into the TV tab's own history, so the page's screens would pile up behind
 *    our app (Back/exit would wander through them). The page's pushState becomes replaceState and its back/go walk
 *    a stack kept here (history.length is faked to match); only native hash changes still add real entries, and
 *    their count goes with every message (_n) so the parent can step over them when leaving.
 *  - Other web UIs (compat mode, e.g. AIOStreams): window.NativeInterface/NativePlayer, the Jellyfin Android app's
 *    hooks, so playback (item ids) is handed to the parent too (section 3b).
 *  - Remote control from the PC (debug, project rule): the portal's /lib/controle.js, addressed as "jfweb".
 * Messages: {openrange: type, dados: {...}} both ways; only from/to the parent window.
 * Plain ES5 (the TV runtime is Chrome 56); no dependencies.
 */
(function () {
  'use strict';
  var PAI = window.parent !== window ? window.parent : null;
  var CHAVE = 'openrange.ponte';
  var cfg = {};
  try { cfg = JSON.parse(localStorage.getItem(CHAVE) || '{}') || {}; } catch (e) { cfg = {}; }

  // --- 1. session from the parent (only on the first load: the query is removed right away) ----------------
  var q = {};
  location.search.replace(/^\?/, '').split('&').forEach(function (p) {
    var i = p.indexOf('=');
    if (i > 0) q[decodeURIComponent(p.slice(0, i))] = decodeURIComponent(p.slice(i + 1).replace(/\+/g, ' '));
  });
  if (q.or_d) { cfg.deviceId = q.or_d; cfg.versao = q.or_v || cfg.versao; cfg.pai = q.or_p || cfg.pai; }
  // the server's address as the page sees it: the proxy keeps the server's paths (base URL included)
  var BASE = location.pathname.replace(/\/web(\/.*)?$/i, '');
  if (q.or_t && q.or_u) {
    var info = null;
    try {                                   // synchronous on purpose: jellyfin-web must find the session when it boots
      var x = new XMLHttpRequest();
      x.open('GET', BASE + '/System/Info/Public', false);
      x.send();
      info = JSON.parse(x.responseText);
    } catch (e) { info = null; }
    if (info && info.Id) {
      var cred = {};
      try { cred = JSON.parse(localStorage.getItem('jellyfin_credentials') || '{}') || {}; } catch (e) { cred = {}; }
      cred.Servers = [{ Id: info.Id, Name: info.ServerName, ManualAddress: location.origin + BASE, LocalAddress: location.origin + BASE,
                        AccessToken: q.or_t, UserId: q.or_u, DateLastAccessed: Date.now(), LastConnectionMode: 2 }];
      localStorage.setItem('jellyfin_credentials', JSON.stringify(cred));
      // an earlier "don't remember me" would skip the automatic login
      localStorage.removeItem('enableAutoLogin');
    }
  }
  try { localStorage.setItem(CHAVE, JSON.stringify(cfg)); } catch (e) {}
  if (location.search) history.replaceState(history.state, '', location.pathname + location.hash);

  var nativas = 0;                          // real history entries this page added (native hash changes)
  function enviar(tipo, dados) {
    dados = dados || {};
    dados._n = nativas;
    if (PAI) PAI.postMessage({ openrange: tipo, dados: dados }, cfg.pai || '*');
  }

  // --- history kept here (see the header) --------------------------------------------------------------------
  var H = window.history, pilhaH = [];
  var trocar = H.replaceState.bind(H);
  if (PAI) {
    H.pushState = function (estado, titulo, url) {
      pilhaH.push({ estado: H.state, url: location.href });
      trocar(estado, titulo, url);
    };
    H.back = function () { H.go(-1); };
    H.forward = function () {};
    H.go = function (n) {
      if (!n) return location.reload();
      if (n > 0) return;
      if (!pilhaH.length) return enviar('sair');
      var alvo = null;
      while (n++ < 0 && pilhaH.length) alvo = pilhaH.pop();
      trocar(alvo.estado, '', alvo.url);
      var ev;
      try { ev = new PopStateEvent('popstate', { state: alvo.estado }); } catch (e) { ev = document.createEvent('Event'); ev.initEvent('popstate', false, false); }
      window.dispatchEvent(ev);
    };
    try { Object.defineProperty(H, 'length', { configurable: true, get: function () { return pilhaH.length + 1; } }); } catch (e) {}
    window.addEventListener('hashchange', function () { nativas++; });
  }
  function log(msg) { enviar('log', { msg: String(msg) }); }
  var ultimoErro = '';
  window.__orPonte = true;                  // the polyfills' early reporter (compat mode) stops: errors come here now
  window.addEventListener('error', function (ev) {
    ultimoErro = ev.message + ' @ ' + String(ev.filename || '').replace(location.origin, '') + ':' + ev.lineno;
    log('erro na página do servidor: ' + ultimoErro);
  });
  // errors a UI catches itself (React error boundaries: "Something went wrong") only reach console.error
  if (window.console && console.error) {
    var errOriginal = console.error, errEnviados = 0;
    console.error = function () {
      try {
        var a = arguments[0], txt = a && a.stack ? String(a.stack) : String(a);
        if (errEnviados < 20 && /Error|erro/i.test(txt)) { errEnviados++; log('console.error na página: ' + txt.slice(0, 400)); }
      } catch (e) {}
      return errOriginal.apply(console, arguments);
    };
  }
  // the parent keeps its loading screen up until the page has drawn something (the first load of a converted UI
  // can take a minute: the PC converts it for Chrome 56)
  (function desenhou(n) {
    var b = document.body;
    if (b && ((b.innerText || '').replace(/\s/g, '').length >= 3 || document.querySelector('img,svg,canvas,video'))) return enviar('desenhou');
    if (n < 600) setTimeout(function () { desenhou(n + 1); }, 300);
  })(0);
  // a page that crashed while starting stays blank: tell the parent, which shows its error screen instead
  window.addEventListener('load', function () {
    setTimeout(function () {
      var b = document.body;
      if (PAI && (!b || (b.innerText || '').replace(/\s/g, '').length < 3) && !document.querySelector('img,video,canvas,svg')) {
        enviar('vazia', { erro: ultimoErro });
      }
    }, 20000);
  });

  // --- 2. NativeShell ----------------------------------------------------------------------------------------
  var RECURSOS = ['exit', 'htmlaudioautoplay', 'htmlvideoautoplay', 'physicalvolumecontrol', 'remotecontrol',
                  'displaylanguage', 'displaymode', 'screensaver', 'subtitleburnsettings'];
  var deps = null;                          // what jellyfin-web hands to plugins (inputManager, playbackManager, …)
  var encaminhar = false;                   // true while the parent shows something over the page
  var tocando = null;                       // {itemId} while our player is playing for this page
  var focoAntes = null;                     // what had focus when our player opened: it gets it back on 'parou'

  window.NativeShell = {
    AppHost: {
      init: function () { return Promise.resolve(); },
      getDefaultLayout: function () { return 'tv'; },
      supports: function (c) { return RECURSOS.indexOf(String(c).toLowerCase()) !== -1; },
      getDeviceProfile: function (builder) { return builder({}); },
      deviceName: function () { return 'TV Philco'; },
      deviceId: function () { return cfg.deviceId || 'openrange-web'; },
      appName: function () { return 'openrange'; },
      appVersion: function () { return cfg.versao || '0'; },
      exit: function () { enviar('sair'); }
    },
    enableFullscreen: function () {}, disableFullscreen: function () {},
    openUrl: function (url) { log('link externo ignorado: ' + url); },
    updateMediaSession: function () {}, hideMediaSession: function () {}, updateVolumeLevel: function () {},
    downloadFile: function () {}, downloadFiles: function () {},
    getPlugins: function () { return PAI ? ['OpenRangePlayer'] : []; }
  };

  // --- 3. player plugin: jellyfin-web treats it as a player that manages its own queue (like Android's ExoPlayer)
  // plain copies for postMessage: jellyfin-web hangs playOptions (with the whole item list) on the first item: circular
  function limpar(o) { return JSON.parse(JSON.stringify(o, function (k, v) { return k === 'playOptions' ? undefined : v; })); }
  function Player(d) {
    deps = d;
    this.name = 'OpenRange';
    this.type = 'mediaplayer';
    this.id = 'openrangeplayer';
    this.priority = -1;                     // ahead of jellyfin-web's own players
    this.isLocalPlayer = true;
    this._ms = 0;
    this._pausado = true;
    enviar('pronto', { versaoWeb: window.__PACKAGE_JSON_VERSION__ || null });
  }
  Player.prototype.canPlayMediaType = function (t) { return t === 'Video' || t === 'Audio'; };
  Player.prototype.canQueueMediaType = function () { return false; };
  Player.prototype.canPlayItem = function () { return !(deps && deps.playbackManager && deps.playbackManager.syncPlayEnabled); };
  Player.prototype.play = function (o) {
    var itens;
    try { itens = limpar(o.items || []); } catch (e) { log('play: ' + e.message); return Promise.reject(e); }
    var api = deps && deps.ServerConnections && deps.ServerConnections.currentApiClient();
    tocando = { itemId: itens[o.startIndex || 0] && itens[o.startIndex || 0].Id };
    focoAntes = document.activeElement;
    encaminhar = true;
    enviar('tocar', { itens: itens, inicio: o.startIndex || 0, posicaoTicks: o.startPositionTicks || 0,
                      mediaSourceId: o.mediaSourceId || null, audio: o.audioStreamIndex, legenda: o.subtitleStreamIndex,
                      token: api && api.accessToken(), userId: api && api.getCurrentUserId() });
    this._pausado = false;
    if (deps && deps.loading) deps.loading.hide();
    return Promise.resolve();
  };
  Player.prototype.getDeviceProfile = function () {
    // only so jellyfin-web doesn't ask the server for stream URLs it won't use: our player asks its own PlaybackInfo
    // (jellyfin-web builds audio queue URLs from the audio transcoding profile and fails without one)
    return Promise.resolve({ Name: 'OpenRange', MaxStreamingBitrate: 120000000, MaxStaticBitrate: 120000000,
                             MusicStreamingTranscodingBitrate: 320000,
                             DirectPlayProfiles: [{ Type: 'Video' }, { Type: 'Audio' }],
                             TranscodingProfiles: [{ Type: 'Audio', Context: 'Streaming', Protocol: 'http', Container: 'mp3', AudioCodec: 'mp3' }],
                             CodecProfiles: [], SubtitleProfiles: [] });
  };
  Player.prototype.getPlaylist = function () { return Promise.resolve([]); };
  Player.prototype.getCurrentPlaylistItemId = function () {};
  Player.prototype.setCurrentPlaylistItem = function () { return Promise.resolve(); };
  Player.prototype.removeFromPlaylist = function () { return Promise.resolve(); };
  Player.prototype.stop = function () { if (tocando) enviar('parar'); return Promise.resolve(); };
  Player.prototype.destroy = function () {};
  Player.prototype.paused = function () { return this._pausado; };
  Player.prototype.pause = function () { this._pausado = true; enviar('pausa', { pausar: true }); };
  Player.prototype.unpause = function () { this._pausado = false; enviar('pausa', { pausar: false }); };
  Player.prototype.playPause = function () { if (this._pausado) this.unpause(); else this.pause(); };
  Player.prototype.currentTime = function () { return this._ms; };
  Player.prototype.duration = function () { return null; };
  Player.prototype.seek = function () {};
  ['shuffle', 'instantMix', 'queue', 'queueNext', 'nextTrack', 'previousTrack', 'setAudioStreamIndex', 'setSubtitleStreamIndex',
   'setVolume', 'volumeUp', 'volumeDown', 'toggleMute', 'setMute', 'changeAudioStream', 'changeSubtitleStream']
    .forEach(function (m) { Player.prototype[m] = function () {}; });
  Player.prototype.isMuted = function () { return false; };
  Player.prototype.getVolume = function () { return 100; };
  Player.prototype.volume = function () { return 100; };
  Player.prototype.canSetAudioStreamIndex = function () { return false; };
  window.OpenRangePlayer = function () { return Promise.resolve(Player); };

  // --- 3b. other web UIs (compat mode: the proxy converted the page and loaded polyfills.js, which sets
  // __openrangeCompat). AIOStreams' UI, for one, knows the Jellyfin Android app's hooks: with NativeInterface +
  // NativePlayer.isEnabled() it hands every playback over as NativePlayer.loadPlayer('{"ids":[…],"mediaSourceId",
  // "startPositionTicks"}'). The ids go to the parent, which fetches the items and plays them in our player.
  function sessaoDaPagina() {
    try {
      var lista = (JSON.parse(localStorage.getItem('jellyfin_credentials') || '{}') || {}).Servers || [];
      for (var i = 0; i < lista.length; i++) {
        if (lista[i].ManualAddress === location.origin + BASE && lista[i].AccessToken) return lista[i];
      }
    } catch (e) {}
    return null;
  }
  if (window.__openrangeCompat && PAI) {
    window.NativeInterface = {
      getDeviceInformation: function () {
        return JSON.stringify({ deviceId: cfg.deviceId || 'openrange-web', deviceName: encodeURIComponent('TV Philco'),
                                appName: 'openrange', appVersion: cfg.versao || '0' });
      },
      exitApp: function () { enviar('sair'); }
    };
    window.NativePlayer = {
      isEnabled: function () { return true; },
      loadPlayer: function (json) {
        var o = {};
        try { o = JSON.parse(json) || {}; } catch (e) { return log('loadPlayer: ' + e.message); }
        var s = sessaoDaPagina();
        var ids = (o.ids || []).slice(0, 50);
        if (!ids.length) return;
        tocando = { itemId: ids[o.startIndex || 0] };
        focoAntes = document.activeElement;
        encaminhar = true;
        enviar('tocar', { ids: ids, inicio: o.startIndex || 0, posicaoTicks: o.startPositionTicks || 0,
                          mediaSourceId: o.mediaSourceId || null, token: s && s.AccessToken, userId: s && s.UserId });
      }
    };
  }

  // --- 4. keys -----------------------------------------------------------------------------------------------
  var NOMES = { 13: 'Enter', 37: 'ArrowLeft', 38: 'ArrowUp', 39: 'ArrowRight', 40: 'ArrowDown', 19: 'Pause', 415: 'MediaPlay',
                413: 'MediaStop', 412: 'MediaRewind', 417: 'MediaFastForward', 10252: 'MediaPlayPause' };
  var VOLTAR = { 8: 1, 27: 1, 461: 1, 10009: 1 };
  var TEXTO = /^(text|search|password|email|url|tel|number)$/;
  function campoDeTexto(el) {
    // UIs in TV mode (AIOStreams' data-tv) keep focused fields read-only until OK, to hold back a system keyboard:
    // ours opens on that first OK anyway
    var soLeitura = el && el.readOnly && !document.documentElement.hasAttribute('data-tv');
    return el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && TEXTO.test(el.type || 'text'))) && !soLeitura && !el.disabled;
  }
  function rotuloDe(el) {
    if (el.id) { var l = document.querySelector('label[for="' + el.id + '"]'); if (l && l.textContent) return l.textContent; }
    return el.getAttribute('aria-label') || el.placeholder || el.getAttribute('label') || el.name || 'Texto';
  }
  var campoAtual = null;
  function pedirTeclado(el) {
    campoAtual = el;
    encaminhar = true;
    enviar('teclado', { valor: el.value || '', senha: el.type === 'password', titulo: rotuloDe(el).replace(/\s+/g, ' ').trim() });
  }
  function sintetico(nome) {
    var alvo = document.activeElement || document.body;
    var ev;
    try { ev = new KeyboardEvent('keydown', { key: nome, bubbles: true, cancelable: true }); } catch (e) { return; }
    ev.openrange = true;
    alvo.dispatchEvent(ev);
    if (nome === 'Enter' && !ev.defaultPrevented && alvo && alvo.click) alvo.click();
  }
  function voltar() { sintetico('Back'); }

  window.addEventListener('keydown', function (ev) {
    if (ev.openrange) return;                                    // our own synthetic events
    var k = ev.keyCode;
    if (encaminhar) {                                            // the parent owns the screen right now
      ev.preventDefault(); ev.stopImmediatePropagation();
      return enviar('tecla', { keyCode: k });
    }
    if (VOLTAR[k]) { ev.preventDefault(); ev.stopImmediatePropagation(); return voltar(); }
    if (k === 403) { ev.preventDefault(); ev.stopImmediatePropagation(); encaminhar = true; return enviar('menu'); }
    if (k === 13 && campoDeTexto(document.activeElement)) { ev.preventDefault(); ev.stopImmediatePropagation(); return pedirTeclado(document.activeElement); }
    enviar('atividade');
  }, true);

  // --- 5. messages from the parent ------------------------------------------------------------------------------
  window.addEventListener('message', function (ev) {
    if (!PAI || ev.source !== PAI || !ev.data || !ev.data.openrange) return;
    var d = ev.data.dados || {};
    switch (ev.data.openrange) {
      case 'tecla':                         // the parent got a key while the page should have it
        if (VOLTAR[d.keyCode]) return voltar();
        if (d.keyCode === 403) { encaminhar = true; return enviar('menu'); }
        if (d.keyCode === 13 && campoDeTexto(document.activeElement)) return pedirTeclado(document.activeElement);
        if (NOMES[d.keyCode]) sintetico(NOMES[d.keyCode]);
        return;
      case 'devolver':                      // the parent closed what it was showing: keys are ours again
        encaminhar = false;
        return;
      case 'parou':                         // our player finished: back to the page
        encaminhar = false;
        tocando = null;
        devolverFoco();
        return;
      case 'texto':                         // answer from the on-screen keyboard
        encaminhar = false;
        if (campoAtual && d.valor != null) {
          // through the prototype's setter: React-style UIs track .value and ignore a plain assignment
          var desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(campoAtual), 'value');
          if (desc && desc.set) desc.set.call(campoAtual, d.valor); else campoAtual.value = d.valor;
          ['input', 'change'].forEach(function (n) { campoAtual.dispatchEvent(new Event(n, { bubbles: true })); });
          // (a real KeyboardEvent: key handlers read .key and break on a plain Event)
          try { campoAtual.dispatchEvent(new KeyboardEvent('keyup', { key: 'Unidentified', bubbles: true })); } catch (e) {}
          campoAtual.focus();
        }
        campoAtual = null;
        return;
      case 'recarregar':
        location.reload();
        return;
    }
  });
  // The page loses its focus while our player is up (to BODY): with nothing focused the remote's first arrow
  // lands anywhere. Give it back to what was focused (the episode/Play button), if it is still on screen.
  function devolverFoco() {
    var el = focoAntes;
    focoAntes = null;
    setTimeout(function () {
      var a = document.activeElement;
      if (a && a !== document.body && a !== document.documentElement) return;
      if (!el || !document.documentElement.contains(el) || !el.getClientRects().length) return;
      try { el.focus({ preventScroll: true }); } catch (e) { try { el.focus(); } catch (e2) {} }
    }, 50);
  }
  enviar('carregou', { url: location.pathname });

  // --- remote control from the PC (debug; tools/tvctl.py --alvo jfweb) --------------------------------------------
  // Our portal's /lib/controle.js, taking only commands addressed to "jfweb" (the parent page takes the others). The
  // portal's origin is the parent page's, seen as the referrer of this frame's first load.
  try {
    var portal = sessionStorage.getItem('openrange.portal') || ((document.referrer || '').match(/^https?:\/\/[^\/]+/) || [''])[0];
    if (portal && portal !== location.origin) {
      sessionStorage.setItem('openrange.portal', portal);
      window.OR_CONTROLE = { quem: 'jfweb', so: true, base: portal };
      var sc = document.createElement('script');
      sc.src = portal + '/lib/controle.js';
      (document.head || document.documentElement).appendChild(sc);
    }
  } catch (e) {}
})();
