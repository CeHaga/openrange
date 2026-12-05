/* controle.js — remote control of an OpenRange page open on the TV, for tests on the real device (tools/tvctl.py).
   The page waits for a command from the portal (long poll on /openrange/controle; commands are queued only from the
   PC itself): key presses (keyCodes, sent as keydown+keyup to the focused element), or a JS function body to measure
   something here (may return a Promise). The result goes back to the PC. Nothing runs unless the PC queued it.
   ES5 (the TV is Chrome 56). Every page that loads /lib/tv.js gets it; Nuvio has its own copy in
   www/nuvio/openrange/plataforma.js. Project rule: every OpenRange page/app on the TV has this remote control. */
(function () {
  'use strict';
  if (window.__orControle) return;                    // loaded once per page (tv.js loads it, a page may too)
  window.__orControle = true;
  // who this page is (tools/tvctl.py --alvo NAME); "so": take only commands addressed to it (an iframe inside another
  // of our pages, e.g. Jellyfin's web mode on its own port, sets window.OR_CONTROLE before loading this, with "base",
  // the portal's origin)
  var CFG = window.OR_CONTROLE || {};
  var QUEM = CFG.quem || location.pathname.split('/')[1] || 'raiz', BASE = CFG.base || '';
  var NOMES = { 37: 'ArrowLeft', 38: 'ArrowUp', 39: 'ArrowRight', 40: 'ArrowDown', 13: 'Enter', 8: 'Backspace', 461: 'Back' };
  function tecla(codigo) {
    var alvo = document.activeElement || document.body;
    ['keydown', 'keyup'].forEach(function (tipo) {
      var ev = document.createEvent('Event');
      ev.initEvent(tipo, true, true);
      Object.defineProperty(ev, 'keyCode', { value: codigo }); Object.defineProperty(ev, 'which', { value: codigo });
      Object.defineProperty(ev, 'key', { value: NOMES[codigo] || String(codigo) });
      alvo.dispatchEvent(ev);
    });
  }
  function focoAgora() {
    var a = document.activeElement;
    return (a ? a.tagName + (a.id ? '#' + a.id : '') : '') + '|' + String(a && a.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40) +
      '|body.' + document.body.className;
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
            passos.push(k + ':' + Math.round(performance.now() - t0) + 'ms→' + focoAgora().slice(0, 60));
            setTimeout(prox, cmd.ms || 600);
          }); });
        })();
      });
    }
    if (cmd.js) return Promise.resolve().then(function () { return (new Function(cmd.js)).call(window); });
    if (cmd.recarregar) { setTimeout(function () { location.reload(); }, 100); return Promise.resolve('recarregando'); }
    if (cmd.ir) { setTimeout(function () { location.href = cmd.ir; }, 100); return Promise.resolve('indo para ' + cmd.ir); }
    return Promise.resolve('comando desconhecido');
  }
  function responder(id, r) {
    try {
      var x = new XMLHttpRequest();
      x.open('POST', BASE + '/openrange/controle/resultado', true);
      x.setRequestHeader('Content-Type', 'text/plain');   // a "simple" request: no CORS preflight from an iframe
      var texto; try { texto = JSON.stringify(r); } catch (e) { texto = JSON.stringify(String(r)); }
      x.send(JSON.stringify({ id: id, resultado: texto === undefined ? null : JSON.parse(texto) }));
    } catch (e) {}
  }
  // a command that makes the page leave (Back at the start, a link) answers as it goes, or the PC would wait forever
  var emCurso = null;
  window.addEventListener('pagehide', function () {
    if (!emCurso || !navigator.sendBeacon) return;
    navigator.sendBeacon(BASE + '/openrange/controle/resultado', JSON.stringify({ id: emCurso, resultado: { saiu: location.href } }));
  });
  (function esperarComando() {
    var x = new XMLHttpRequest();
    x.open('GET', BASE + '/openrange/controle?quem=' + encodeURIComponent(QUEM) + (CFG.so ? '&so=1' : ''), true);
    x.timeout = 40000;
    x.onload = function () {
      var cmd = null;
      if (x.status === 200) { try { cmd = JSON.parse(x.responseText); } catch (e) {} }
      if (!cmd) return setTimeout(esperarComando, x.status === 204 ? 0 : 5000);
      emCurso = cmd.id;
      executar(cmd).then(function (r) { emCurso = null; responder(cmd.id, r); },
                         function (e) { emCurso = null; responder(cmd.id, { erro: String(e && e.stack || e) }); });
      setTimeout(esperarComando, 0);
    };
    x.onerror = x.ontimeout = function () { setTimeout(esperarComando, 5000); };
    x.send();
  })();
})();
