// jellyfin-web.js — web mode of the Jellyfin client (www/jellyfin/web.js + tools/jfweb.py + www/jellyfin/web/ponte.js)
// end to end in an old Chromium (Chrome 56, the TV's engine) against the local TEST Jellyfin, with real key presses:
// our app opens the server's own jellyfin-web through the proxy, already logged in; arrows move inside it; Play on a
// movie goes to OUR player (<video src> straight from the server); Back closes it and returns to the page; OK on a
// text field opens our on-screen keyboard and the text lands in the page; red opens our menu; Back on the page's
// home leaves the app (back to the page before it). Then a server whose /web/ is its own modern UI (like AIOStreams):
// converted for Chrome 56 by the proxy, laid out (grid/gap fallbacks) and handing Play to our player through the
// Jellyfin Android app's hook.
// Needs: tools/sim/jellyfin-teste.sh up, ~/.cache/openrange/jellyfin-token.json (tools/jf-perfil.py), podman.
// Starts its own portal (DNS=0, test ports) and the Chromium (tools/sim/chrome56.sh), and stops both.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn, execFileSync } = require('child_process');
const cdp = require('./chrome56/cdp.js');
const RAIZ = path.resolve(__dirname, '../..');
const tk = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.cache/openrange/jellyfin-token.json'), 'utf8'));
const PC = new URL(tk.servidor).hostname;
const P = { http: 18082, https: 18446, celular: 18093, jfweb: 18097 };
const APP = `http://${PC}:${P.http}`;
const espera = (ms) => new Promise(r => setTimeout(r, ms));
let falhas = 0;
let c = null;
const ok = (cond, msg) => { console.log((cond ? '  ok  ' : '  ERRO ') + msg); if (!cond) falhas++; if (c) c.console.push('## ' + msg); };

async function ateQue(fn, ms, passo) {
  const fim = Date.now() + (ms || 15000);
  let v;
  while (Date.now() < fim) { try { v = await fn(); if (v) return v; } catch (e) { /* page changing */ } await espera(passo || 300); }
  return v;
}
async function api(caminho) {
  const r = await fetch(tk.servidor + caminho, { headers: { Authorization: `MediaBrowser Client="sim", Device="sim", DeviceId="sim-web", Version="1", Token="${tk.token}"` } });
  return r.json();
}

(async () => {
  const chromeJa = (() => { try { execFileSync(path.join(__dirname, 'chrome56.sh'), ['ativo']); return true; } catch (e) { return false; } })();
  if (!chromeJa) execFileSync(path.join(__dirname, 'chrome56.sh'), ['subir'], { stdio: 'inherit' });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'or-jfweb-'));
  const portal = spawn('python3', ['tools/portal.py'], { cwd: RAIZ, stdio: 'ignore', env: Object.assign({}, process.env, {
    DNS: '0', PORTA_HTTP: P.http, PORTA_HTTPS: P.https, PORTA_CELULAR: P.celular, PORTA_JFWEB: P.jfweb,
    JFWEB_ALVO_ARQ: path.join(tmp, 'alvo.json'), PYTHONDONTWRITEBYTECODE: '1' }) });
  try {
    ok(await ateQue(async () => (await fetch(APP + '/api/inicio')).ok, 15000), 'portal de teste no ar');
    const inicio = await (await fetch(APP + '/api/inicio')).json();
    ok(inicio.jfweb_porta === P.jfweb, '/api/inicio informa a porta do modo web (' + inicio.jfweb_porta + ')');

    // test media the desktop Chromium can decode (VP9/Opus)
    const busca = await api(`/Items?userId=${tk.userId}&recursive=true&searchTerm=vp9-720p30-opus&includeItemTypes=Movie,Video`);
    const filme = busca.Items && busca.Items[0];
    ok(!!filme, 'item de teste vp9-720p30-opus no servidor de teste');
    const info = await (await fetch(tk.servidor + '/System/Info/Public')).json();

    c = await cdp.abrir(9356);
    await c.ir('about:blank');
    await c.ir(APP + '/teste/index.html');             // stands in for the launcher: leaving the app must land here
    await c.avaliar(`(function () {
      localStorage.clear();
      localStorage.setItem('jf.servidores', JSON.stringify([{ url: ${JSON.stringify(tk.servidor)}, nome: 'teste', token: ${JSON.stringify(tk.token)},
                                                             userId: ${JSON.stringify(tk.userId)}, usuario: 'teste', web: true }]));
      localStorage.setItem('jf.atual', '0'); localStorage.setItem('jf.deviceId', 'sim-web-modo');
      return true; })()`);
    await c.ir(APP + '/jellyfin/');

    // --- 1. the server's page opens, logged in, TV layout, our bridge loaded --------------------------------
    const ctx = () => c.contexto(':' + P.jfweb);
    const naPagina = (expr) => c.avaliar(expr, ctx());
    const cartoes = await ateQue(async () => ctx() && naPagina(`document.querySelectorAll('.card').length`), 40000, 500);
    ok(cartoes > 0, `jellyfin-web do servidor aberto no iframe, já logado (${cartoes} cartões na home)`);
    ok(await naPagina(`document.documentElement.classList.contains('layout-tv')`), 'layout de TV');
    ok(await naPagina(`!!window.NativeShell && location.search === ''`), 'ponte carregada (NativeShell) e token tirado da URL');
    ok(await naPagina(`JSON.parse(localStorage.getItem('jellyfin_credentials')).Servers[0].Id === ${JSON.stringify(info.Id)}`),
       'credenciais do jellyfin-web com o servidor certo');
    await espera(1500);

    // --- 2. arrows reach jellyfin-web -----------------------------------------------------------------------
    const focado = `(function (a) { return a ? a.tagName + '|' + a.className + '|' + (a.getAttribute('data-id') || a.textContent.slice(0, 40)) : ''; })(document.activeElement)`;
    const focoAntes = await naPagina(focado);
    await c.tecla(40, 'ArrowDown'); await espera(400); await c.tecla(39, 'ArrowRight'); await espera(400);
    const focoDepois = await naPagina(focado);
    const focoNoIframe = await c.avaliar(`document.activeElement && document.activeElement.id`);
    ok(focoDepois && focoDepois !== focoAntes && /card|btn|button|emby/i.test(focoDepois),
       `setas movem o foco dentro da página (${focoNoIframe === 'jfweb' ? 'teclas direto no iframe' : 'teclas repassadas pelo app'})`);

    // --- 2b. the page's own navigation stays out of the TV tab's history; Back walks the page's stack ----------
    const histAntes = await c.avaliar('history.length');
    await naPagina(`(document.activeElement && document.activeElement.classList.contains('card') && document.activeElement.click(), true)`);
    const foiDetalhes = await ateQue(() => naPagina(`location.hash.indexOf('#/details') === 0`), 8000);
    ok(foiDetalhes && await c.avaliar('history.length') === histAntes, 'abrir um item na página não cria entrada no histórico da aba (' + histAntes + ')');
    await c.tecla(8, 'Backspace');
    ok(await ateQue(() => naPagina(`location.hash.indexOf('#/home') === 0`), 8000), 'Voltar na página volta para a home dela');
    ok(await c.avaliar('history.length') === histAntes && await c.avaliar(`!!document.getElementById('jfweb')`), 'e o app continua aberto');

    // --- 3. Play on a movie → OUR player --------------------------------------------------------------------
    await naPagina(`(location.hash = '#/details?id=${filme.Id}&serverId=${info.Id}', true)`);
    const botao = await ateQue(() => naPagina(`(function () { var b = [].filter.call(document.querySelectorAll('.btnPlay'), function (x) { return x.offsetWidth > 0; })[0];
                                                 if (b) { b.click(); return true; } return false; })()`), 15000, 500);
    ok(botao, 'botão Play da página de detalhes do jellyfin-web');
    const src = await ateQue(() => c.avaliar(`/visivel/.test(document.getElementById('player').className) && document.getElementById('video').getAttribute('src')`), 15000);
    ok(src && src.indexOf(tk.servidor + '/Videos/' + filme.Id) === 0, 'nosso player abriu com o vídeo direto do servidor (sem passar pelo proxy): ' +
       String(src).replace(tk.servidor, '<srv>').replace(/api_key=[^&]+/, 'api_key=<T>').slice(0, 90));
    ok(await c.avaliar(`document.getElementById('jfweb').style.visibility === 'hidden'`), 'página do servidor escondida durante o vídeo');
    const tocou = await ateQue(() => c.avaliar(`document.getElementById('video').currentTime > 1`), 15000, 500);
    ok(tocou, 'vídeo tocando no <video> nativo (Chromium: VP9/Opus)');
    ok(await naPagina(`!!document.querySelector('.videoPlayerContainer:not(.hide)') === false`), 'o player do jellyfin-web não abriu');
    const sessao = await ateQue(async () => (await api('/Sessions?deviceId=sim-web-modo')).find(x => x.NowPlayingItem && x.NowPlayingItem.Id === filme.Id), 12000, 800);
    ok(!!sessao, 'o servidor vê a reprodução na sessão do app (' + (sessao ? sessao.Client + ' / ' + sessao.DeviceName : '-') + ')');

    // --- 4. Back closes our player → back to the page ------------------------------------------------------
    await c.tecla(8, 'Backspace');
    const voltou = await ateQue(() => c.avaliar(`!/visivel/.test(document.getElementById('player').className) && document.getElementById('jfweb').style.visibility === ''`), 8000);
    ok(voltou, 'Voltar fecha nosso player e a página do servidor volta');
    ok(await naPagina(`location.hash.indexOf('#/details') === 0`), 'a página continua nos detalhes do filme');
    const parou = await ateQue(async () => !(await api('/Sessions?deviceId=sim-web-modo')).some(x => x.NowPlayingItem), 8000, 800);
    ok(parou, 'fim da reprodução relatado ao servidor');

    // --- 5. OK on a text field → our on-screen keyboard → text in the page ---------------------------------------
    await naPagina(`(location.hash = '#/search.html', true)`);
    const campo = await ateQue(() => naPagina(`(function () { var i = document.querySelector('input[type=text], input[type=search], input:not([type])');
                                                   if (i && i.offsetWidth) { i.focus(); return document.activeElement === i; } return false; })()`), 10000, 500);
    ok(campo, 'campo de busca do jellyfin-web focado');
    await c.tecla(13, 'Enter');
    const teclado = await ateQue(() => c.avaliar(`(function () { var t = document.querySelectorAll('#telas .tela'); t = t[t.length - 1];
                                                     return t && t.querySelector('.teclado') && document.getElementById('jfweb').style.visibility === 'hidden'; })()`), 5000);
    ok(teclado, 'OK no campo abre o nosso teclado na tela');
    for (const [k, n] of [[57, '9']]) { await c.tecla(k, n); await espera(200); }
    await c.tecla(415, 'MediaPlay');                    // Play confirms the on-screen keyboard
    const texto = await ateQue(() => naPagina(`document.activeElement && document.activeElement.value`), 5000);
    ok(texto === '9', 'texto digitado chegou ao campo da página (' + JSON.stringify(texto) + ')');
    ok(await ateQue(() => c.avaliar(`document.getElementById('jfweb').style.visibility === ''`), 3000), 'página do servidor de volta depois do teclado');

    // --- 6. red → our menu; Back closes it -------------------------------------------------------------------
    await naPagina(`(document.activeElement && document.activeElement.blur(), true)`);
    await c.tecla(403, 'Unidentified');
    const menu = await ateQue(() => c.avaliar(`(function () { var h = document.querySelectorAll('#telas .tela h1'); h = h[h.length - 1];
                                                  return h && /Interface do servidor ·/.test(h.textContent) && document.getElementById('jfweb').style.visibility === 'hidden'; })()`), 5000);
    ok(menu, 'vermelho abre o menu do modo web');
    await c.tecla(8, 'Backspace');
    ok(await ateQue(() => c.avaliar(`document.getElementById('jfweb').style.visibility === ''`), 5000), 'Voltar fecha o menu e volta para a página');

    // --- 6b. an album → our player in audio mode with the whole queue ------------------------------------------
    const albuns = await api(`/Items?userId=${tk.userId}&recursive=true&includeItemTypes=MusicAlbum&fields=ChildCount&limit=1`);
    const album = albuns.Items && albuns.Items[0];
    ok(!!album, 'álbum de teste no servidor');
    await c.avaliar(`(window.__tocou = [], jfPlayer.tocar = (function (t) { return function (it, p, a, o) {
      __tocou.push({ tipo: it.Type, fila: o && o.fila ? o.fila.length : 0 }); return t.apply(this, arguments); }; })(jfPlayer.tocar), true)`);
    await naPagina(`(location.hash = '#/details?id=${album.Id}&serverId=${info.Id}', true)`);
    await ateQue(() => naPagina(`(function () { var b = [].filter.call(document.querySelectorAll('.btnPlay'), function (x) { return x.offsetWidth > 0; })[0];
                                   if (b) { b.click(); return true; } return false; })()`), 15000, 500);
    const tocouAlbum = await ateQue(() => c.avaliar(`__tocou.length && JSON.stringify(__tocou[0])`), 10000);
    const ta = tocouAlbum ? JSON.parse(tocouAlbum) : {};
    ok(ta.tipo === 'Audio' && ta.fila === album.ChildCount, `Play no álbum → nosso player com a fila inteira (${ta.fila} de ${album.ChildCount} faixas)`);
    if (await c.avaliar(`/visivel/.test(document.getElementById('player').className)`)) await c.tecla(8, 'Backspace');
    ok(await ateQue(() => c.avaliar(`document.getElementById('jfweb').style.visibility === ''`), 8000), 'página de volta depois da música');

    // --- 7. Back on the page's home → leaves the app ---------------------------------------------------------
    await naPagina(`(location.hash = '#/home.html', true)`);
    await ateQue(() => naPagina(`document.querySelectorAll('.card').length > 0`), 10000);
    await espera(800);
    await c.tecla(8, 'Backspace');
    const saiu = await ateQue(() => c.avaliar(`location.pathname`).then(p => p === '/teste/index.html' && p), 15000, 400);
    ok(saiu, 'Voltar na home da página sai do app e volta para a página anterior (launcher)');

    // --- 8. a server that answers the API but has no web UI → our error screen, with a way out -------------------
    const http = require('http');
    const falso = http.createServer((q, r) => {
      // Chrome 56 doesn't take '*' in Allow-Headers: echo what the preflight asks for
      const cab = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': q.headers['access-control-request-headers'] || 'authorization',
                    'Content-Type': 'application/json' };
      if (q.method === 'OPTIONS') { r.writeHead(204, cab); return r.end(); }
      if (q.url.indexOf('/Users/Me') === 0) { r.writeHead(200, cab); return r.end(JSON.stringify({ Name: 'teste', Id: 'u1', Configuration: {} })); }
      if (q.url.indexOf('/System/Info/Public') === 0) { r.writeHead(200, cab); return r.end(JSON.stringify({ Id: 'x', ServerName: 'sem web', Version: '10.10.7' })); }
      r.writeHead(404, cab); r.end('{}');
    }).listen(0, '0.0.0.0');
    await new Promise(r => falso.on('listening', r));
    const urlFalso = `http://${PC}:${falso.address().port}`;
    await c.avaliar(`(localStorage.setItem('jf.servidores', JSON.stringify([{ url: '${urlFalso}', nome: 'sem web', token: 't', userId: 'u1', usuario: 'teste', web: true }])), true)`);
    await c.ir(APP + '/jellyfin/');
    const telaErro = await ateQue(() => c.avaliar(`(function () { var t = document.querySelector('#telas .tela .dica'); return t && /não oferece a interface web/.test(t.textContent) && t.textContent; })()`), 10000);
    ok(telaErro, 'servidor sem /web: tela de erro em segundos (' + String(telaErro).slice(0, 70) + '…)');
    ok(await c.avaliar(`document.querySelectorAll('#telas .tela .linha').length === 2 && !document.getElementById('jfweb')`), 'com "tentar de novo" e "usar a interface OpenRange"');
    await c.tecla(40, 'ArrowDown'); await c.tecla(13, 'Enter');
    ok(await ateQue(() => c.avaliar(`JSON.parse(localStorage.getItem('jf.servidores'))[0].web === false`), 5000), 'escolher a interface OpenRange desliga o modo web nesse servidor');
    falso.close();

    // --- 9. a server whose /web/ is its own UI for modern browsers (like AIOStreams) → converted for Chrome 56 ----
    // Fake server under the base /m: a small modern UI (ES2020+, grid, flex gap, CSS Color 4, aspect-ratio, newer Intl)
    // whose Play uses the Jellyfin Android app's hook (NativePlayer.loadPlayer); everything else goes to the test Jellyfin.
    const UI_JS = `
      class Caixa { n = 3; static async criar() { await null; return new Caixa(); } }
      (async () => {
        const c = await Caixa.criar(), o = { ...{ a: 1 }, b: window.nada?.x ?? 2 };
        const lista = new Intl.ListFormat('en', { type: 'conjunction' }).format(['a', 'b', 'c']);
        const letra = /\\p{L}+/u.test('ação'), ultimo = [1, 2, 3].at(-1), troca = 'a-a'.replaceAll('-', '+');
        document.body.insertAdjacentHTML('beforeend', '<div class="grade">' + '<i></i>'.repeat(6) + '</div>' +
          '<div class="linha"><b>1</b><b>2</b><b>3</b></div><div class="cor">cor</div><div class="cx"></div><div class="mascara"></div><div class="vz"></div><div class="centro"><div>c</div></div><div class="antes"></div>' +
          '<button id="tocar">Play</button>' +
          '<div id="rolo" style="height:40px;overflow:auto"><div style="height:300px"></div><button id="fundo">f</button></div>' +
          '<div id="fileira" class="fw" style="width:200px;overflow:hidden;white-space:nowrap"><i class="fwi" style="display:inline-block;width:5px"></i>' +
          '<span style="display:inline-block;width:900px"></span><button id="fim">e</button></div><div style="height:1500px"></div>');
        document.getElementById('tocar').addEventListener('click', () => {
          if (window.NativeInterface && window.NativePlayer?.isEnabled()) {
            window.NativePlayer.loadPlayer(JSON.stringify({ ids: [${JSON.stringify(filme.Id)}], startIndex: 0, startPositionTicks: 0 }), '{}');
            document.activeElement.blur();      // the page loses its focus while our player is up (AIOStreams)
          }
        });
        // like real TV UIs (AIOStreams included): OK is handled on keydown (CDP key presses send no keypress)
        addEventListener('keydown', (e) => { if (e.key === 'Enter') document.activeElement?.click(); });
        document.getElementById('tocar').focus();
        // lazy images wait for isIntersecting (Chrome 58); spatial navigation checks instanceof DOMRect (ClientRect here)
        window.io = new IntersectionObserver((es) => { window.visto = es[0].isIntersecting; });
        window.io.observe(document.getElementById('tocar'));
        const ret = document.body.getBoundingClientRect() instanceof DOMRect;
        // animate().finished (Chrome 84) and getAnimations(): AIOStreams' card preview needs both
        const anim = document.body.animate([{ opacity: 1 }, { opacity: 1 }], { duration: 50, fill: 'forwards' });
        window.animacoes = document.body.getAnimations().length;
        anim.finished.then(() => { window.anim = 'ok'; });
        // AIOStreams' scrolling: rect.x/y, focus({preventScroll}), the page's scrollTop, effect progress of a slide
        const longa = document.body.animate([{ opacity: 1 }, { opacity: 1 }], { duration: 2000, easing: 'ease-out' });
        const rolo = document.getElementById('rolo');
        document.getElementById('fundo').focus({ preventScroll: true });
        // AIOStreams' TV-mode rows scroll themselves on focusin, inside focus({preventScroll}): that must stick
        const fileira = document.getElementById('fileira');
        let lida = null;      // what the row's handler sees: its offset before the focus (Chrome 56 had scrolled already)
        fileira.addEventListener('focusin', () => { lida = fileira.scrollLeft; fileira.scrollLeft = 500; });
        document.getElementById('fim').focus({ preventScroll: true });
        const fileiraSl = fileira.scrollLeft, fwi = document.querySelector('.fwi').offsetWidth;
        document.getElementById('tocar').focus();
        scrollTo(0, 30);
        window.rolagem = { fileira: fileiraSl, lida: lida, focusWithin: fwi, focusWithinFora: document.querySelector('.fwi').offsetWidth, xy: document.body.getBoundingClientRect().y === document.body.getBoundingClientRect().top,
          parado: rolo.scrollTop, pagina: document.documentElement.scrollTop };
        scrollTo(0, 0);
        setTimeout(() => { const p = longa.effect && longa.effect.getComputedTiming().progress; window.rolagem.progresso = p > 0 && p < 1; longa.cancel(); }, 300);
        window.resultado = [c.n, o.b, lista, letra, ultimo, troca, typeof globalThis, typeof queueMicrotask, typeof structuredClone, ret].join('|');
      })();`;
    const UI_CSS = `.grade{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;width:620px}.grade i{display:block;height:20px}
      .linha{display:flex;gap:20px}.linha b{width:50px}.cor{--c:255 0 0;background:rgb(var(--c) / .5)}.cx{aspect-ratio:16/9;width:320px}
      .dark\\:t:is(.dark *){color:rgb(0 128 0)}.mascara{height:4px;background:#000;mask-image:linear-gradient(to right,transparent,black)}
      .vz{--pos: ;--de:#ff000080 var(--pos);height:4px;background-image:linear-gradient(var(--de),blue)}
      .centro{display:grid;place-items:center;width:600px}.centro div{max-width:200px}
      .antes{position:relative;width:320px}.antes::before{content:"";position:absolute;left:0;right:0;aspect-ratio:16/9}
      .fw:focus-within .fwi{width:77px!important}`;
    const alvoJf = new URL(tk.servidor);
    const moderno = http.createServer((q, r) => {
      if (q.url.indexOf('/m/web/index.html') === 0 || q.url === '/m/web/') {
        r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        // the script before <head> runs ahead of our polyfills: the TV's WebAssembly error classes can't be redefined
        // (core-js used to die on them, leaving no globalThis/queueMicrotask)
        // (Chromium 56 has no WebAssembly without a flag: a stand-in with the TV's non-configurable classes)
        return r.end('<!doctype html><html class="dark"><script>window.WebAssembly = window.WebAssembly || {}; ' +
                     '["CompileError", "LinkError", "RuntimeError"].forEach(function (n) { try { Object.defineProperty(WebAssembly, n, ' +
                     '{ value: WebAssembly[n] || function (m) { this.message = m; }, configurable: false, writable: false }); } catch (e) {} });</script>' +
                     '<head><link rel="stylesheet" href="/m/web/app.css"><script>var x = window.y?.z ?? 1;</script>' +
                     '</head><body><p class="dark:t">moderna</p><script src="/m/web/app.js"></script></body></html>');
      }
      if (q.url === '/m/web/app.js') { r.writeHead(200, { 'Content-Type': 'text/javascript' }); return r.end(UI_JS); }
      if (q.url === '/m/web/app.css') { r.writeHead(200, { 'Content-Type': 'text/css' }); return r.end(UI_CSS); }
      const cab = Object.assign({}, q.headers, { host: alvoJf.host });
      const p = http.request({ host: alvoJf.hostname, port: alvoJf.port, method: q.method, path: q.url.replace(/^\/m/, ''), headers: cab }, (pr) => {
        r.writeHead(pr.statusCode, pr.headers); pr.pipe(r);
      });
      p.on('error', () => { r.writeHead(502); r.end(); });
      q.pipe(p);
    }).listen(0, '0.0.0.0');
    await new Promise(r => moderno.on('listening', r));
    const urlModerno = `http://${PC}:${moderno.address().port}/m`;
    c.console.push('## modo web: interface moderna');
    await c.avaliar(`(localStorage.setItem('jf.servidores', JSON.stringify([{ url: '${urlModerno}', nome: 'moderna', token: ${JSON.stringify(tk.token)},
                     userId: ${JSON.stringify(tk.userId)}, usuario: 'teste', web: true }])), true)`);
    await c.ir(APP + '/jellyfin/');
    const res = await ateQue(async () => ctx() && naPagina(`window.resultado`), 60000, 500);
    ok(/^3\|2\|a, b,? and c\|true\|3\|a\+a\|object\|function\|function\|true$/.test(res), 'interface moderna convertida roda no Chrome 56 (' + res + ')');
    ok(await naPagina(`!!(window.__openrangeCompat && window.NativeInterface && window.NativePlayer && window.NativeShell)`),
       'polyfills e ganchos do app Android (NativeInterface/NativePlayer) presentes');
    await espera(800);
    const lay = JSON.parse(await naPagina(`(function () {
      var g = document.querySelectorAll('.grade i'), l = document.querySelectorAll('.linha b');
      return JSON.stringify({ t: [].map.call(g, function (e) { return e.offsetTop - g[0].offsetTop; }), w: g[0].offsetWidth, x1: g[1].offsetLeft - g[0].offsetLeft,
        lx: l[1].offsetLeft - l[0].offsetLeft, cor: getComputedStyle(document.querySelector('.cor')).backgroundColor,
        cx: document.querySelector('.cx').offsetHeight, dark: getComputedStyle(document.querySelector('p')).color,
        visto: window.visto, mascara: getComputedStyle(document.querySelector('.mascara')).webkitMaskImage,
        vz: getComputedStyle(document.querySelector('.vz')).backgroundImage, anim: window.anim, animacoes: window.animacoes,
        centro: document.querySelector('.centro div').offsetLeft - document.querySelector('.centro').offsetLeft,
        antes: getComputedStyle(document.querySelector('.antes'), '::before').paddingTop, rolagem: window.rolagem });
    })()`));
    ok(lay.t.join() === '0,0,0,30,30,30' && Math.abs(lay.w - 200) <= 1 && Math.abs(lay.x1 - 210) <= 1,
       `grid → 3 colunas de 200px com gap de 10px (${JSON.stringify(lay.t)}, largura ${lay.w}, passo ${lay.x1})`);
    ok(lay.lx === 70, `gap de flexbox (passo ${lay.lx}px = 50 + 20)`);
    ok(/^rgba\(255, 0, 0, 0\.(5|49)/.test(lay.cor) && lay.dark === 'rgb(0, 128, 0)', `cores CSS Color 4 e variante dark: (${lay.cor}, ${lay.dark})`);
    ok(lay.cx === 180, `aspect-ratio 16/9 (${lay.cx}px de altura)`);
    ok(lay.visto === true, `IntersectionObserver com isIntersecting (miniaturas sob demanda): ${lay.visto}`);
    ok(/gradient/.test(lay.mascara), `mask-image vira -webkit-mask-image (degradê sobre o banner): ${String(lay.mascara).slice(0, 40)}`);
    ok(/rgba\(255, 0, 0, 0\.5/.test(lay.vz), `degradê com variável vazia e #rrggbbaa (texto do card expandido): ${String(lay.vz).slice(0, 60)}`);
    ok(lay.anim === 'ok' && lay.animacoes === 1, `animate().finished e getAnimations() (card que expande): ${lay.anim}, ${lay.animacoes}`);
    ok(lay.centro === 200, `grid com place-items:center centraliza (janela de versões): ${lay.centro}px`);
    ok(lay.antes === '180px', `aspect-ratio num ::before (anel de foco dos episódios): padding-top ${lay.antes}`);
    const rg = lay.rolagem || {};
    ok(rg.fileira === 500 && rg.lida === 0, `fileira que rola a si mesma no focusin durante focus({preventScroll}) (episódios no modo TV): ` +
       `lê ${rg.lida} (a posição de antes), fica em ${rg.fileira}`);
    ok(rg.focusWithin === 77 && rg.focusWithinFora === 5, `:focus-within → .or-fw (barra lateral do modo TV): ${rg.focusWithin}px com foco dentro, ${rg.focusWithinFora}px fora`);
    ok(rg.xy === true && rg.parado === 0 && rg.pagina === 30 && rg.progresso === true,
       `rolagem do AIOStreams: rect.x/y, focus({preventScroll}), scrollTop da página, progresso da animação (${JSON.stringify(rg)})`);
    const focoM = await naPagina(`document.getElementById('tocar').focus(), document.activeElement.id + ' ' + document.hasFocus()`);
    await c.tecla(13, 'Enter');
    const tocouM = await ateQue(() => c.avaliar(`jfPlayer.ativo() && document.querySelector('#player video').currentTime > 0.5 && document.getElementById('jfweb').style.visibility === 'hidden'`), 20000, 500);
    ok(tocouM, 'Play da interface moderna (NativePlayer.loadPlayer) → nosso player tocando' + (tocouM ? '' : ' [foco: ' + focoM + ']'));
    await c.tecla(8, 'Backspace');
    ok(await ateQue(() => c.avaliar(`!jfPlayer.ativo() && document.getElementById('jfweb').style.visibility === ''`), 8000), 'Voltar fecha o player e devolve a interface moderna');
    ok(await ateQue(async () => (await naPagina(`document.activeElement && document.activeElement.id`)) === 'tocar', 3000),
       'depois do player o foco volta ao botão que o abriu (não fica no BODY)');
    moderno.close();

    // each uncaught exception with the step it came after
    let passo = '(início)';
    const erros = [];
    c.console.forEach(l => { if (l.indexOf('## ') === 0) passo = l.slice(3, 60); else if (/^EXCEÇÃO/.test(l) && !/CacheStorage|serviceWorker/i.test(l)) erros.push(l.split('\n')[0] + '   [depois de: ' + passo + ']'); });
    ok(!erros.length, 'sem exceções JS' + (erros.length ? ':\n      ' + erros.slice(0, 5).join('\n      ') : ''));
  } catch (e) {
    console.log('  ERRO ' + (e && e.stack || e));
    falhas++;
  } finally {
    if (c) c.fechar();
    portal.kill();
    if (!chromeJa) try { execFileSync(path.join(__dirname, 'chrome56.sh'), ['parar']); } catch (e) { /* already gone */ }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(falhas ? `modo web: ${falhas} falha(s)` : 'modo web ok');
  process.exit(falhas ? 1 : 0);
})();
