/* web.js — "server web UI" mode of the Jellyfin client (per server, Settings → Interface).
 *
 * Shows the server's own web interface (jellyfin-web with whatever the server changed: plugins, themes, custom
 * pages) in a full-screen <iframe>, served through the PC by tools/jfweb.py with www/jellyfin/web/ponte.js
 * injected. Everything the page wants to play comes here (message 'tocar') and plays in OUR player (player.js,
 * native <video src>); when it closes, the page is back.
 *
 * Who owns the keys ("frente"):
 *   'web'    the page: keys reaching this window are forwarded to the bridge, which re-dispatches them
 *   'player' our player; the bridge forwards keys that land in the iframe to us
 *   'tela'   one of our screens over the page (on-screen keyboard for a text field, the red-key menu)
 * A watchdog brings the page back when the player or the screen closes, whatever closed it.
 * Back at the page's start screen → jellyfin-web calls NativeShell.AppHost.exit() → 'sair' → back to the launcher.
 */
(function () {
  'use strict';
  var PORTA_PADRAO = 8097, ESPERA_PONTE_MS = 20000;
  var ifr = null, origem = '', frente = 'web', raiz = null, ligou = false, ouviu = false;
  var buscando = false;                  // fetching items to play (the watchdog waits)
  var entradas = 0;                       // real history entries the page added (the bridge reports them as _n)
  var divPlayer = document.getElementById('player');

  function app() { return window.jfApp; }
  function ativo() { return ligou; }
  function postar(tipo, dados) {
    if (ifr && ifr.contentWindow) ifr.contentWindow.postMessage({ openrange: tipo, dados: dados || {} }, origem);
  }
  function focarPagina() {
    try { ifr.focus(); ifr.contentWindow.focus(); } catch (e) {}
  }
  function mostrarPagina(sim) { if (ifr) ifr.style.visibility = sim ? '' : 'hidden'; }

  function voltarParaPagina(tipo) {
    frente = 'web';
    mostrarPagina(true);
    postar(tipo);
    focarPagina();
  }

  // --- root screen under the iframe (also the "loading"/error screen) ---------------------------------------
  // Servers whose page already opened on this TV once: the first time takes longer (the PC converts a non-jellyfin-web
  // UI for Chrome 56 and caches it), so that time the loading screen explains it.
  function chaveServidor() { return String((jf.atual && (jf.atual.id || jf.atual.url)) || jf.servidor); }
  function jaAbriu() { try { return (JSON.parse(localStorage.getItem('jf.webAbertos') || '[]') || []).indexOf(chaveServidor()) >= 0; } catch (e) { return false; } }
  function marcarAberto() {
    try {
      var l = JSON.parse(localStorage.getItem('jf.webAbertos') || '[]') || [];
      if (l.indexOf(chaveServidor()) < 0) { l.push(chaveServidor()); localStorage.setItem('jf.webAbertos', JSON.stringify(l.slice(-20))); }
    } catch (e) {}
  }
  function telaRaiz() {
    var div = document.createElement('div');
    div.className = 'tela-lista';
    var primeira = !jaAbriu();
    var h = document.createElement('h1'); h.textContent = primeira ? 'Carregando a interface do seu servidor…' : 'Carregando…';
    var p = document.createElement('p'); p.className = 'dica';
    p.textContent = primeira ? 'Na primeira vez isto pode levar um ou dois minutos: o PC prepara a página do servidor para esta TV. ' +
                               'Das próximas vezes ela abre bem mais rápido.' : 'Abrindo a interface do servidor.';
    var lista = document.createElement('div'); lista.className = 'lista';
    div.appendChild(h); div.appendChild(p);
    if (primeira) {
      var p2 = document.createElement('p'); p2.className = 'dica';
      p2.textContent = 'Para voltar à interface padrão do OpenRange: com a página aberta, aperte o botão vermelho do controle ' +
                       'e escolha "Usar a interface OpenRange neste servidor". Para voltar a esta, use Ajustes → ' +
                       '"Interface do próprio servidor".';
      div.appendChild(p2);
    }
    div.appendChild(lista);
    return { div: div, ehRaizFixa: true, ehWeb: true, msg: p, lista: lista };
  }
  function falhou(msg) {
    tv.log('modo web: ' + msg);
    if (ifr) { ifr.parentNode.removeChild(ifr); ifr = null; }
    ligou = false;
    raiz.msg.textContent = msg;
    [['Tentar de novo', function () { location.reload(); }],
     ['Usar a interface OpenRange neste servidor', function () { jf.definirWeb(false); location.reload(); }]].forEach(function (o) {
      var l = document.createElement('div'); l.className = 'linha focavel';
      var t = document.createElement('div'); t.className = 'linha-titulo'; t.textContent = o[0];
      l.appendChild(t); l.addEventListener('click', o[1]); raiz.lista.appendChild(l);
    });
    tv.focar(raiz.lista.querySelector('.focavel'));
  }

  var desenhada = false;
  function revelar() {
    if (desenhada) return;
    desenhada = true;
    marcarAberto();
    if (frente === 'web') { mostrarPagina(true); focarPagina(); }
  }

  // --- start ------------------------------------------------------------------------------------------------
  function abrir() {
    raiz = telaRaiz();
    app().trocarRaiz(raiz);
    ligou = true;
    tv.json('/api/inicio', function (e, d) {
      var porta = (!e && d && d.jfweb_porta) || PORTA_PADRAO;
      origem = 'http://' + location.hostname + ':' + porta;
      var q = { s: jf.servidor, or_t: jf.sessao.token, or_u: jf.sessao.userId, or_d: jf.deviceId, or_v: jf.VERSAO,
                or_p: location.protocol + '//' + location.host };
      ifr = document.createElement('iframe');
      ifr.id = 'jfweb';
      ifr.setAttribute('allowfullscreen', '');
      ifr.src = origem + '/__openrange/abrir' + jf.qs(q);
      mostrarPagina(false);                                // our loading screen until the page draws ('desenhou')
      document.body.appendChild(ifr);
      tv.log('modo web: abrindo ' + jf.servidor + ' por ' + origem + (jaAbriu() ? '' : ' (primeira vez nesta TV)'));
      var espera = jaAbriu() ? ESPERA_PONTE_MS : 4 * ESPERA_PONTE_MS;
      setTimeout(function () {
        if (ligou && !ouviu) falhou('A interface web do servidor não abriu (' + jf.servidor + '/web). O servidor tem a interface web ligada?');
      }, espera);
      setTimeout(function () { if (ligou && ifr && !desenhada && frente === 'web') revelar(); }, espera + ESPERA_PONTE_MS);
    });
  }

  // --- playback -------------------------------------------------------------------------------------------
  function tocar(d) {
    if (d.token && d.userId && (d.token !== jf.sessao.token || d.userId !== jf.sessao.userId)) {
      tv.log('modo web: usando a sessão da página (outro usuário)');
      jf.usarSessao(d.token, d.userId);
    }
    // other web UIs (ponte.js 3b) send only item ids: fetch the items first
    if (d.ids && !d.itens) {
      frente = 'player';
      mostrarPagina(false);
      buscando = true;
      return Promise.all(d.ids.map(function (id) {
        return jf.api('GET', '/Items/' + id, { userId: jf.sessao.userId }).then(null, function () { return null; });
      })).then(function (lista) {
        buscando = false;
        d.itens = lista.filter(function (x) { return x; });
        if (!d.itens.length) { tv.aviso('O servidor não devolveu o item para tocar'); return voltarParaPagina('parou'); }
        tocar(d);
      });
    }
    var itens = d.itens || [];
    var i = Math.max(0, Math.min(d.inicio || 0, itens.length - 1));
    if (!itens.length) return postar('parou');
    var item = itens[i], opc = {};
    if (d.mediaSourceId) opc.mediaSourceId = d.mediaSourceId;
    if (d.audio != null) opc.audio = d.audio;
    if (d.legenda != null) opc.legenda = d.legenda;
    if (itens.length > 1 || item.MediaType === 'Audio') { opc.fila = itens; opc.iFila = i; }
    frente = 'player';
    mostrarPagina(false);
    window.focus();
    jfPlayer.tocar(item, d.posicaoTicks || 0, null, opc);
  }

  // --- our screens over the page --------------------------------------------------------------------------
  function teclado(d) {
    frente = 'tela';
    mostrarPagina(false);
    window.focus();
    app().empilhar(app().telaEntrada({
      titulo: d.titulo || 'Texto', valor: d.valor || '', senha: !!d.senha,
      aoConfirmar: function (texto) { postar('texto', { valor: texto }); app().desempilhar(); }
    }));
  }
  function menu() {
    frente = 'tela';
    mostrarPagina(false);
    window.focus();
    var opcoes = [['voltar', 'Voltar para a página do servidor'], ['recarregar', 'Recarregar a página do servidor'],
                  ['openrange', 'Usar a interface OpenRange neste servidor'], ['sair', 'Sair do app']];
    app().empilhar(app().telaEscolha('Interface do servidor · ' + jf.servidor, opcoes, -1, function (k) {
      var o = opcoes[k][0];
      if (o === 'recarregar') postar('recarregar');
      else if (o === 'openrange') { jf.definirWeb(false); location.reload(); }
      else if (o === 'sair') sair();
    }));
  }

  // Leaves the app (back to the launcher): one step back, plus the real entries the page added (the bridge keeps
  // its own navigation out of the tab's history; see ponte.js). The iframe stays until the page unloads: removing it
  // could drop its entries and make the jump overshoot.
  function sair() {
    mostrarPagina(false);
    tv.log('modo web: saindo (' + entradas + ' entradas da página no histórico)');
    history.go(-(1 + entradas));
    setTimeout(function () { if (ligou) { tv.aviso('Aperte Voltar de novo para sair'); mostrarPagina(true); frente = 'web'; focarPagina(); } }, 2500);
  }

  // --- messages from the bridge ----------------------------------------------------------------------------
  window.addEventListener('message', function (ev) {
    if (!ifr || ev.source !== ifr.contentWindow || !ev.data || !ev.data.openrange) return;
    var d = ev.data.dados || {};
    ouviu = true;
    if (d._n != null) entradas = d._n;
    switch (ev.data.openrange) {
      case 'carregou': if (frente === 'web') focarPagina(); return;
      case 'desenhou': return revelar();
      case 'pronto': tv.log('modo web: página do servidor pronta' + (d.versaoWeb ? ' (jellyfin-web ' + d.versaoWeb + ')' : '')); return;
      case 'log': tv.log('web: ' + d.msg); return;
      case 'tocar': return tocar(d);
      case 'parar': if (jfPlayer.ativo()) jfPlayer.parar(); return;
      case 'pausa': return;
      case 'tecla':                                        // the iframe kept focus while we own the screen
        var k = new Event('keydown', { bubbles: true, cancelable: true });
        k.keyCode = d.keyCode; k.openrange = true;
        document.dispatchEvent(k);
        return;
      case 'teclado': return teclado(d);
      case 'menu': return menu();
      case 'sair': return sair();
      case 'vazia': return falhou('A interface do servidor não funcionou nesta TV (página em branco' + (d.erro ? ': ' + d.erro : '') + ').');
      case 'semweb': return falhou('Este servidor não oferece a interface web (' + d.motivo + '). Use a interface OpenRange nele.');
    }
  });

  // Keys that reach this window while the page should have them (focus didn't move into the iframe).
  window.addEventListener('keydown', function (ev) {
    if (!ligou || !ifr || frente !== 'web' || ev.openrange) return;
    ev.preventDefault(); ev.stopImmediatePropagation();
    postar('tecla', { keyCode: ev.keyCode });
  }, true);

  // Watchdog: the player or our screen closed (by any path) → the page again.
  setInterval(function () {
    if (!ligou || !ifr || buscando) return;
    if (frente === 'player' && !jfPlayer.ativo() && !/visivel/.test(divPlayer.className)) voltarParaPagina('parou');
    else if (frente === 'tela' && app().topo() === raiz) voltarParaPagina('devolver');
  }, 300);

  // A server with no choice saved yet: its own web UI is the default when it has one (user, 2026-12-03). The PC
  // checks <server>/web/index.html; the answer is saved, so the check runs once (null = couldn't tell: not saved).
  function descobrir(pronto) {
    tv.json('/api/tem-web?s=' + encodeURIComponent(jf.servidor), function (e, d) {
      var tem = !e && d ? d.web : null;
      if (tem === true || tem === false) jf.definirWeb(tem);
      tv.log('modo web: interface própria do servidor ' + (tem ? 'encontrada, aberta por padrão' : tem === false ? 'não existe' : 'não verificada'));
      pronto(tem === true);
    });
  }
  window.jfWeb = { abrir: abrir, ativo: ativo, descobrir: descobrir,
                   ligado: function () { return !!(jf.atual && jf.atual.web); },
                   indefinido: function () { return !!(jf.atual && jf.atual.web == null); } };
})();
