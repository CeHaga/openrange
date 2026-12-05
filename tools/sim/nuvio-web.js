// nuvio-web.js — Nuvio TV (the official web build installed by tools/nuvio.py in apps-repos/nuviotv/) through a test
// portal in Chrome 56, with the TV's QJY quirks emulated (cdp.comoTV: non-configurable WebAssembly errors).
// Runs in index.html's 1920x1080 frame scaled to the screen. Boot without errors, QR login → "Continue without account" → profile → home, our hls/dash stubs (no CDN copy),
// time-zone shim, then a local test addon → detail → Play → stream list → native <video src> playback → Back.
// Needs internet (Nuvio's catalogs) and Nuvio installed on this PC; if it isn't, says so and passes ("pulado").
// Starts its own portal (DNS=0, test ports) and the Chromium (tools/sim/chrome56.sh) and stops both.
'use strict';
const fs = require('fs'), path = require('path'), http = require('http');
const { spawn, execFileSync } = require('child_process');
const cdp = require('./chrome56/cdp.js');
const RAIZ = path.resolve(__dirname, '../..');
const P = { http: 18186, https: 18550, celular: 18196, jfweb: 18198, addon: 18603 };
const APP = `http://nuviotv.apps.openrange.lan:${P.http}/`;
const MIDIA = 'vp9-720p30-opus.webm';
const espera = (ms) => new Promise(r => setTimeout(r, ms));
let falhas = 0, c = null;
async function pg(expr) {                                         // inside index.html's 1920x1080 frame
  for (let i = 0; ; i++) {
    try { return await c.avaliar(expr, await c.quadro()); } catch (e) {
      if (i > 40 || !/context/i.test(e.message)) throw e;            // the frame is reloading
      await espera(250);
    }
  }
}
const ok = (cond, msg) => { console.log((cond ? '  ok  ' : '  ERRO ') + msg); if (!cond) falhas++; };
async function ateQue(fn, ms, passo) {
  const fim = Date.now() + (ms || 15000);
  let v;
  while (Date.now() < fim) { try { v = await fn(); if (v) return v; } catch (e) { /* page changing */ } await espera(passo || 400); }
  return v;
}
const FOCO = `(function(a){return a? a.tagName+'.'+String(a.className).slice(0,60)+'|'+(a.textContent||'').trim().replace(/\\s+/g,' ').slice(0,50):''})(document.activeElement)`;
// the focused element: its text, inside the 1920x1080 frame's view, and not hidden by an ancestor's opacity/visibility
const VISIVEL = `(function(){var a=document.activeElement; if(!a||a===document.body) return {texto:'',dentro:false,opaco:false};
  var r=a.getBoundingClientRect(), op=1, vis=true; for(var e=a;e&&e.nodeType===1;e=e.parentElement){var s=getComputedStyle(e); op*=+s.opacity; if(s.visibility==='hidden'||s.display==='none') vis=false;}
  return {texto:(a.textContent||'').trim().replace(/\\s+/g,' ').slice(0,40), y:Math.round(r.top), dentro:r.height>0&&r.top>=0&&r.bottom<=innerHeight&&r.left>=0&&r.right<=innerWidth, opaco:vis&&op>0.5}})()`;
const BRUTO = `(function(){var v=window.__orVideo(); var s=v&&v.querySelector('source'); return {bruto: s ? s.getAttribute('src') : v ? v.getAttribute('src') : ''}})()`;
const LOG = path.join(RAIZ, 'logs/portal.log');
// PERFIL=1: what the home loads (diagnostics for speed work): images by host with decoded vs drawn size, DOM, heap
const PERFIL = `(function(){var im=[].slice.call(document.images).filter(function(i){return i.currentSrc&&i.naturalWidth});
  var px=0, desenho=0, por={}; im.forEach(function(i){var r=i.getBoundingClientRect(); px+=i.naturalWidth*i.naturalHeight; desenho+=r.width*r.height;
    var h=(i.currentSrc.match(/^https?:\\/\\/[^/]+\\/[^/]*\\/?[^/]*\\/?[^/]*/)||[''])[0]; por[h]=(por[h]||0)+1});
  var m=performance.memory||{}; return JSON.stringify({imagens:im.length, megapixels_decodificados:(px/1e6).toFixed(1), megapixels_na_tela:(desenho/1e6).toFixed(1),
    por_origem:por, exemplos:im.slice(0,4).map(function(i){var r=i.getBoundingClientRect(); return i.naturalWidth+'x'+i.naturalHeight+'→'+Math.round(r.width)+'x'+Math.round(r.height)+' '+i.currentSrc.slice(0,90)}),
    nos_dom:document.getElementsByTagName('*').length, heap_mb:((m.usedJSHeapSize||0)/1e6).toFixed(0), recursos:performance.getEntriesByType('resource').length}, null, 1)})()`;
const VIDEO = `(function(){var v=window.__orVideo(); return v? {src:String(v.currentSrc||v.src), t:v.currentTime, pausado:v.paused}:null})()`;

// QR login → "Continue without account" → profile → experience mode → home; done when a poster keeps the focus 2 s
async function chegarNaHome() {
  let foco = '', estavel = 0;
  for (let i = 0; i < 30 && estavel < 2; i++) {
    foco = await pg(FOCO);
    const texto = await pg('document.body ? document.body.innerText : ""');
    if (/home-content-card|home-poster-card/.test(foco)) { estavel++; await espera(1000); continue; }
    estavel = 0;
    if (/Sign In With QR/.test(texto) && !/Continue without/.test(foco)) { await c.tecla(39, 'ArrowRight'); await espera(500); continue; }
    if (/profile-card|experience-mode|Continue without/.test(foco)) { await c.tecla(13, 'Enter'); await espera(3000); continue; }
    await espera(1000);
  }
  if (estavel >= 2) return foco;
  // what is on screen instead (a dialog, a login error): reported by the caller's failed check
  return '!' + foco + ' · ' + String(await pg(`(function(){var b=document.querySelector('.nuvio-dialog-button.focused');
    for (var e=b; e && e!==document.body; e=e.parentNode) if (/dialog|modal/i.test(String(e.className)) && !/button/.test(String(e.className))) b=e;
    return (b||document.body).innerText||''})()`)).replace(/\s+/g, ' ').slice(0, 300);
}

// a WebM (Matroska) with two text subtitles of its own, like the MKVs addons hand out: the PC must hide them
let LEGENDAS = '';
function fazerLegendas() {
  try {
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'or-nuvio-'));
    fs.writeFileSync(path.join(dir, 'en.srt'), '1\n00:00:00,000 --> 00:00:20,000\nEnglish line\n');
    fs.writeFileSync(path.join(dir, 'pt.srt'), '1\n00:00:00,000 --> 00:00:20,000\nLinha em português\n');
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25:duration=20', '-f', 'lavfi', '-i', 'sine=duration=20',
      '-i', path.join(dir, 'en.srt'), '-i', path.join(dir, 'pt.srt'), '-map', '0', '-map', '1', '-map', '2', '-map', '3',
      '-c:v', 'libvpx-vp9', '-b:v', '300k', '-deadline', 'realtime', '-cpu-used', '8', '-c:a', 'libopus', '-c:s', 'webvtt', '-disposition:s:0', 'default',
      '-metadata:s:s:0', 'language=eng', '-metadata:s:s:1', 'language=por', path.join(dir, 'legendas.webm')]);
    LEGENDAS = path.join(dir, 'legendas.webm');
  } catch (e) { console.log('  (sem ffmpeg: o vídeo com legendas no arquivo não foi testado)'); }
}

// minimal Stremio addon: one stream (the VP9 test file, served here too) for any movie
function addon() {
  const s = http.createServer((req, res) => {
    const json = (o) => { res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }); res.end(JSON.stringify(o)); };
    if (req.url === '/manifest.json') return json({ id: 'openrange.teste', version: '1.0.0', name: 'OpenRange Teste', description: 'teste',
                                                     resources: ['stream'], types: ['movie', 'series'], idPrefixes: ['tt'], catalogs: [] });
    // a second, slow addon: its sources arrive while the list already has focus (TV: ↓ stopped working after that)
    if (req.url === '/lento/manifest.json') return json({ id: 'openrange.lento', version: '1.0.0', name: 'OpenRange Lento', description: 'teste',
                                                     resources: ['stream'], types: ['movie', 'series'], idPrefixes: ['tt'], catalogs: [] });
    if (req.url.startsWith('/lento/stream/')) return setTimeout(() => json({ streams: Array.from({ length: 90 }, (_, i) => ({ name: 'Lento\nVP9 L' + (i + 1),
      title: 'lento ' + (i + 1), url: `http://127.0.0.1:${P.addon}/midia/${MIDIA}?l=${i + 1}` })) }), 4000);
    if (req.url.startsWith('/stream/')) return json({ streams: Array.from({ length: 12 }, (_, i) => ({ name: 'OpenRange\nVP9 ' + (i + 1),
      title: 'teste vp9 ' + (i + 1) + '\n💾 1.2 GB', url: i === 0 && LEGENDAS ? `http://127.0.0.1:${P.addon}/midia/legendas.webm` : `http://127.0.0.1:${P.addon}/midia/${MIDIA}?v=${i + 1}` })) });
    // a Nuvio account's settings sync (Supabase RPCs): pull = what the other devices set; push = echoed back to the test
    if (/\/rpc\/sync_pull_profile_settings_blob$/.test(req.url)) return json([{ settings_json: { version: 1, features: {
      player_settings: { stream_auto_play_mode: 'FIRST_STREAM', stream_reuse_last_link_enabled: true, subtitle_size: 120 },
      trailer_settings: { trailer_enabled: true, trailer_delay_seconds: 7 } } } }]);
    if (/\/rpc\/sync_push_profile_settings_blob$/.test(req.url)) { const b = []; req.on('data', d => b.push(d)); req.on('end', () => json(JSON.parse(Buffer.concat(b).toString()))); return; }
    const nome = req.url.split('?')[0];
    if (nome === '/midia/' + MIDIA || (nome === '/midia/legendas.webm' && LEGENDAS)) {
      const arq = nome === '/midia/legendas.webm' ? LEGENDAS : path.join(RAIZ, 'www/midia', MIDIA), tam = fs.statSync(arq).size;
      const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
      const ini = m ? +m[1] : 0, fim = m && m[2] ? +m[2] : tam - 1;
      res.writeHead(m ? 206 : 200, Object.assign({ 'Content-Type': 'video/webm', 'Accept-Ranges': 'bytes', 'Content-Length': fim - ini + 1,
                                                   'Access-Control-Allow-Origin': '*' }, m ? { 'Content-Range': `bytes ${ini}-${fim}/${tam}` } : {}));
      return fs.createReadStream(arq, { start: ini, end: fim }).pipe(res);
    }
    res.writeHead(404); res.end();
  });
  s.listen(P.addon, '127.0.0.1');
  return s;
}

(async () => {
  if (!fs.existsSync(path.join(RAIZ, 'apps-repos/nuviotv/app.bundle.js'))) {
    console.log('Nuvio TV não instalado neste PC (python3 tools/nuvio.py instalar): pulado');
    process.exit(0);
  }
  const chromeJa = (() => { try { execFileSync(path.join(__dirname, 'chrome56.sh'), ['ativo']); return true; } catch (e) { return false; } })();
  if (!chromeJa) execFileSync(path.join(__dirname, 'chrome56.sh'), ['subir'], { stdio: 'inherit' });
  const portal = spawn('python3', ['tools/portal.py'], { cwd: RAIZ, stdio: 'ignore', env: Object.assign({}, process.env, {
    DNS: '0', PORTA_HTTP: P.http, PORTA_HTTPS: P.https, PORTA_CELULAR: P.celular, PORTA_JFWEB: P.jfweb, PYTHONDONTWRITEBYTECODE: '1',
    VIDEO_LOCAL: '1' }) });   // the test addon is on 127.0.0.1
  fazerLegendas();
  const srv = addon();
  try {
    ok(await ateQue(async () => (await fetch(`http://127.0.0.1:${P.http}/api/inicio`)).ok, 15000), 'portal de teste no ar');
    c = await cdp.abrir(9356);
    await c.comoTV();
    await c.enviar('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false, fitWindow: false });
    await c.ir('about:blank');
    await c.ir(APP);
    await c.avaliar('(localStorage.clear(), true)');
    try {      // progress and the last stream picked live in IndexedDB too: a previous run must not leak in
      await c.enviar('Storage.clearDataForOrigin', { origin: new URL(APP).origin, storageTypes: 'all' });
    } catch (e) { console.log('  (Storage.clearDataForOrigin: ' + e.message + ')'); }
    await c.ir('about:blank');
    await c.ir(APP);
    ok(await pg('!!(window.WebAssembly && !Object.getOwnPropertyDescriptor(WebAssembly, "CompileError").configurable)'),
       'WebAssembly da TV emulado (CompileError não configurável)');
    const tela = await ateQue(async () => {
      const t = await pg('document.body ? document.body.innerText : ""');
      return /Sign In With QR|could not start|Who.s watching|Profile/i.test(t) && t;
    }, 40000);
    const quadro = await c.avaliar(`(function(){var f=document.getElementById('nuvio'); return f.contentWindow.innerWidth + 'x' + f.contentWindow.innerHeight + ' ' + f.style.transform})()`);
    ok(/^1920x1080 scale\(0\.66/.test(quadro), 'Nuvio num quadro 1920x1080 reduzido à tela 1280x720 (' + quadro + ')');
    ok(tela && !/could not start/i.test(tela), 'Nuvio abre (' + String(tela).replace(/\s+/g, ' ').slice(0, 80) + ')');
    let foco = await chegarNaHome();
    ok(/^[^!]*(home-content-card|home-poster-card)/.test(foco), 'home com pôsteres (' + foco + ')');
    ok(await pg('!document.querySelector(".app-update-dialog")'), 'sem o aviso "App Update" do Nuvio (o painel do OpenRange atualiza)');
    if (process.env.PERFIL) { await espera(8000); console.log(await pg(PERFIL)); }
    // remote control from this PC (tools/tvctl.py → portal → the page's long poll): JS and key presses run in the page
    const ctl = (...a) => { try { return JSON.parse(execFileSync('python3', [path.join(RAIZ, 'tools/tvctl.py'), ...a],
      { env: Object.assign({}, process.env, { PORTA_HTTP: String(P.http) }), timeout: 60000 }).toString()); } catch (e) { return String(e.message).slice(0, 200); } };
    const rjs = ctl('js', 'return [document.body.classList.contains("performance-constrained"), location.pathname].join()');
    const rtec = ctl('teclas', '39', '--ms', '300');
    ok(rjs === 'true,/app.html' && rtec && rtec.passos && /^39:\d+ms/.test(rtec.passos[0]),
       'controle remoto pelo PC: JS e teclas rodam na página (' + JSON.stringify(rjs) + ' · ' + JSON.stringify(rtec).slice(0, 120) + ')');
    await c.tecla(37, 'ArrowLeft'); await espera(500);
    const cj = await pg('[typeof Object.fromEntries, typeof Array.prototype.flat, typeof queueMicrotask, typeof globalThis].join()');
    ok(cj === 'function,function,function,object', 'core-js completo apesar do WebAssembly da TV (' + cj + ')');
    ok(await pg('!!(Hls.openrange && !Hls.isSupported() && dashjs.openrange)'), 'hls.js/dash.js: os do OpenRange, sem suporte');
    ok(await pg('performance.getEntriesByType("resource").every(function(e){return !/jsdelivr|unpkg|cdnjs/.test(e.name)})'), 'nada baixado de CDN');
    const off = new Date().getTimezoneOffset();
    ok(await pg('new Date().getTimezoneOffset()') === off, 'relógio da página (UTC) no fuso do PC (' + off + ')');
    // CSS grid (Chrome 57) → flexbox + openrange/grade.js: a search header (compass, mic, field) side by side
    await pg(`(function(){var h=document.createElement('div'); h.className='search-header'; h.id='or-teste-grade';
      h.innerHTML='<i></i><i></i><input>'; [].forEach.call(h.children,function(e){e.style.height='40px'}); document.body.appendChild(h); window.__orGrade();
      return 1})()`);
    await espera(400);              // performance-constrained: Nuvio gives every element a .14s transition
    const grade = await pg(`(function(){var h=document.getElementById('or-teste-grade');
      var r=[].map.call(h.children,function(e){var b=e.getBoundingClientRect(); return [Math.round(b.left),Math.round(b.top),Math.round(b.width)]});
      h.parentNode.removeChild(h); return JSON.stringify(r)})()`);
    const g = JSON.parse(grade);
    ok(g[0][1] === g[2][1] && g[0][0] < g[1][0] && g[1][0] < g[2][0] && g[2][2] > 800, 'CSS grid do Nuvio vira flexbox com colunas (cabeçalho da busca: ' + grade + ')');
    const trailer = await pg(`(function(){var p=JSON.parse(localStorage.getItem('playerSettings')||'null');
      return p ? JSON.stringify(Object.keys(p.profiles||{}).map(function(k){return p.profiles[k].trailerAutoplay})) : 'nada'})()`);
    ok(/false/.test(trailer) && !/true/.test(trailer), 'trailers automáticos desligados nos ajustes do Nuvio (' + trailer + ')');
    const manual = await pg(`(function(){var p=JSON.parse(localStorage.getItem('playerSettings')||'{}'); return JSON.stringify(Object.keys(p.profiles||{}).map(function(k){var x=p.profiles[k]; return [x.streamAutoPlayMode, x.streamReuseLastLinkEnabled]}))})()`);
    ok(/"MANUAL",false/.test(manual) && !/FIRST_STREAM|true/.test(manual), 'escolha de fonte manual nos ajustes do Nuvio (' + manual + ')');
    // the account's sync must not bring another device's auto-play/trailers back, nor carry this TV's to them
    await pg(`(function(){var b='http://127.0.0.1:${P.addon}/rest/v1/rpc/', r={};
      fetch(b+'sync_pull_profile_settings_blob',{method:'POST',body:JSON.stringify({p_profile_id:1,p_platform:'tv'})}).then(function(x){return x.json()}).then(function(j){
        r.pull=j[0].settings_json.features;
        return fetch(b+'sync_push_profile_settings_blob',{method:'POST',body:JSON.stringify({p_profile_id:1,p_platform:'tv',p_settings_json:{version:1,features:{
          player_settings:{stream_auto_play_mode:'MANUAL',stream_reuse_last_link_enabled:false,subtitle_size:130},trailer_settings:{trailer_enabled:false}}}})});
      }).then(function(x){return x.json()}).then(function(j){r.push=j.p_settings_json.features; window.__orSinc=JSON.stringify(r)}); return 1})()`);
    const sinc = JSON.parse(await ateQue(() => pg('window.__orSinc'), 8000) || '{}');
    const ps = sinc.pull && sinc.pull.player_settings, ts = sinc.pull && sinc.pull.trailer_settings, pp = sinc.push && sinc.push.player_settings;
    ok(ps && !('stream_auto_play_mode' in ps) && !('stream_reuse_last_link_enabled' in ps) && ps.subtitle_size === 120 && !('trailer_enabled' in ts) &&
       pp && pp.stream_auto_play_mode === 'FIRST_STREAM' && pp.stream_reuse_last_link_enabled === true && pp.subtitle_size === 130 &&
       sinc.push.trailer_settings.trailer_enabled === true,
       'sincronização da conta Nuvio: auto-play e trailers ficam só nesta TV, o resto sincroniza (' + JSON.stringify(sinc).slice(0, 300) + ')');
    ok(await pg('document.body.classList.contains("performance-constrained") && document.body.classList.contains("legacy-tizen")'),
       'modo do Nuvio para TVs lentas (performance-constrained) e layout do Tizen 4 ligados');
    ok(await pg('"isIntersecting" in IntersectionObserverEntry.prototype'), 'IntersectionObserverEntry.isIntersecting (miniaturas dos episódios)');
    // on-screen keyboard: OK on a text field opens it; arrows + OK type into the field; Back closes it
    await pg(`(function(){var i=document.createElement('input'); i.id='or-teste-campo'; i.type='text'; document.body.appendChild(i); i.focus(); return 1})()`);
    const soLeitura = await pg('document.getElementById("or-teste-campo").readOnly');   // holds back the TV's own IME
    await c.tecla(13, 'Enter'); await espera(400);
    const abriu = await pg('window.__orTeclado.aberto()');
    await c.tecla(40, 'ArrowDown'); await c.tecla(40, 'ArrowDown'); await espera(200); await c.tecla(13, 'Enter');   // q → a → z
    await c.tecla(50, '2'); await espera(300);
    const digitado = await pg('document.getElementById("or-teste-campo").value');
    await c.tecla(8, 'Backspace'); await espera(400);
    const fechou = await pg('!window.__orTeclado.aberto() && document.activeElement.id === "or-teste-campo"');
    const solto = await pg('(function(){var i=document.getElementById("or-teste-campo"); i.blur(); var r=!i.readOnly; i.parentNode.removeChild(i); return r})()');
    ok(abriu && digitado === 'z2' && fechou && soLeitura && solto, 'teclado na tela: campo focado só leitura (sem o teclado da TV: ' +
       soLeitura + '/' + solto + '), abre no OK, digita (' + JSON.stringify(digitado) + '), Voltar fecha');
    if (fs.existsSync(path.join(RAIZ, 'www/midia', MIDIA))) {
      await pg(`(function(){var o=JSON.parse(localStorage.getItem('installedAddonUrls')||'{"profiles":{"1":[]}}');
        var l=o.profiles['1']=o.profiles['1']||[]; if (l.indexOf('http://127.0.0.1:${P.addon}')<0) l.push('http://127.0.0.1:${P.addon}', 'http://127.0.0.1:${P.addon}/lento');
        localStorage.setItem('installedAddonUrls', JSON.stringify(o)); location.reload(); return true})()`);
      foco = await chegarNaHome();
      await c.tecla(13, 'Enter'); await espera(6000);                                   // card → detail (Play focused)
      await c.tecla(13, 'Enter');                                                       // Play → stream list
      foco = await ateQue(async () => { const f = await pg(FOCO); return /stream-route-card/.test(f) && f; }, 20000);
      ok(/OpenRange VP9 \d+/.test(foco || ''), 'lista de streams com o addon de teste (' + foco + ')');
      if (process.env.DEPURAR) await pg(`(function(){var t0=performance.now(); window.__orTraco=[]; var ant='';
        var t=setInterval(function(){var f=document.activeElement; var s=(f===document.body?'BODY':String(f.className).split(' ')[0])+' cards='+document.querySelectorAll('.stream-route-card').length+' virt='+!!document.querySelector('[data-stream-virtual-window]')+' marcados='+document.querySelectorAll('.stream-route-list .focused').length;
          if(s!==ant){__orTraco.push(Math.round(performance.now()-t0)+' '+s); ant=s;} if(performance.now()-t0>7000) clearInterval(t);},50); return 1})()`);
      await espera(6000);                                                               // the slow addon's sources arrive
      if (process.env.DEPURAR) console.log((await pg('JSON.stringify(window.__orTraco)')));
      const antesLento = await pg(FOCO);
      await c.tecla(40, 'ArrowDown'); await espera(800);
      const depoisLento = await pg(FOCO);
      if (process.env.DEPURAR) console.log('lento:', antesLento, '→', depoisLento);
      ok(/stream-route-card/.test(antesLento) && /stream-route-card/.test(depoisLento) && antesLento !== depoisLento,
         '↓ ainda desce a lista depois que as fontes do addon lento chegam (' + antesLento + ' → ' + depoisLento + ')');
      for (let i = 0; i < 12; i++) { await c.tecla(38, 'ArrowUp'); await espera(250); }        // Nuvio may reopen on the last pick
      await espera(800);
      for (let i = 0; i < 7; i++) { await c.tecla(40, 'ArrowDown'); await espera(600); }
      const desceu = await pg(VISIVEL);
      if (process.env.DEPURAR) console.log(await pg(`(function(){var a=document.activeElement, out=[]; for(var e=a;e&&e.nodeType===1;e=e.parentElement){var s=getComputedStyle(e); out.push(e.tagName+'.'+String(e.className).slice(0,60)+' oy='+s.overflowY+' sh='+e.scrollHeight+' ch='+e.clientHeight+' st='+e.scrollTop+' h='+s.height+' pos='+s.position+' tf='+s.transform);} return out.join('\\n')})()`));
      ok(/VP9 [78]\b/.test(desceu.texto) && desceu.dentro, 'a lista de streams rola com o foco (7º/8º stream visível: ' + JSON.stringify(desceu) + ')');
      if (LEGENDAS) {               // 1st stream: the file with subtitles of its own → through the PC, which hides them
        for (let i = 0; i < 12; i++) { await c.tecla(38, 'ArrowUp'); await espera(200); }
        await c.tecla(40, 'ArrowDown'); await espera(600);
        const f1 = await pg(FOCO);
        if (!/VP9 1\b/.test(f1)) { await c.tecla(38, 'ArrowUp'); await espera(600); }
        const antes = fs.statSync(LOG).size;
        await c.tecla(13, 'Enter');
        const v1 = await ateQue(async () => { const x = await pg('Object.assign(' + VIDEO + ' || {}, ' + BRUTO + ')'); return x && x.t > 1 && x; }, 25000);
        const log = fs.readFileSync(LOG).slice(antes).toString();
        ok(v1 && /legendas\.webm$/.test(v1.src) && /\/openrange\/video\?u=/.test(v1.bruto) && /2 legenda\(s\) embutida\(s\), todas ocultas/.test(log),
           'vídeo com legendas no arquivo: pelo PC, que as oculta; o Nuvio vê a URL original (' + JSON.stringify(v1 && { src: v1.src.slice(-30), bruto: v1.bruto.slice(0, 40), t: v1.t }) + ')');
        // the file's own subtitles come back as text tracks: listed in Nuvio's Subtitles panel, cues read by the PC
        const faixas = await ateQue(async () => { const x = await pg(`JSON.stringify([].map.call(window.__orVideo().textTracks, function(t){return t.language}))`);
                                                   return /pt/.test(x) && x; }, 15000);
        // ↓ shows Nuvio's controls, or hides them when they are still up from the start: until they are visible
        // (→ with them hidden is a seek, not a move to the next button)
        for (let i = 0; i < 3; i++) {
          await c.tecla(40, 'ArrowDown'); await espera(800);
          if (await pg('!!(window.__orPlayer && window.__orPlayer.controlsVisible)')) break;
        }
        for (let i = 0; i < 6 && !/subtitleDialog/.test(await pg(`(document.querySelector('.player-control-btn.focused')||{}).getAttribute ? document.querySelector('.player-control-btn.focused').getAttribute('data-action') : ''`)); i++) {
          await c.tecla(39, 'ArrowRight'); await espera(300);
        }
        await c.tecla(13, 'Enter'); await espera(2000);
        const itens = await pg(`JSON.stringify([].map.call(document.querySelectorAll('.player-dialog-item'), function(e){return (e.textContent||'').trim().replace(/\\s+/g,' ')}))`);
        const fora = await pg(`(function(){var v=window.__orVideo(); return v.ownerDocument===parent.document && document.documentElement.classList.contains('or-video-fora') && getComputedStyle(document.body).backgroundColor})()`);
        ok(fora === 'rgba(0, 0, 0, 0)', 'o <video> do Nuvio toca fora do quadro reduzido (tela cheia, sem escala; quadro transparente por cima): ' + fora);
        // Nuvio turns a subtitle on with mode "showing": the TV keeps it hidden and we draw it (the TV's font)
        await pg(`(function(){var ts=window.__orVideo().textTracks; for(var i=0;i<ts.length;i++) ts[i].mode = /^pt/.test(ts[i].language) ? 'showing' : 'disabled'; return 1})()`);
        const fala = await ateQue(async () => pg(`(function(){var ts=window.__orVideo().textTracks; for(var i=0;i<ts.length;i++) if(/^pt/.test(ts[i].language) && ts[i].cues && ts[i].cues.length) return ts[i].cues[0].text; return ''})()`), 12000);
        ok(faixas && /Portugu/.test(itens) && fala === 'Linha em português',
           'legendas do arquivo no painel do Nuvio, lidas pelo PC (' + faixas + ' · ' + JSON.stringify(fala) + ' · ' + itens.slice(0, 120) + ')');
        // ←/→ with the controls hidden: Nuvio seeks on every press; the TV runs them one by one (TV 2026-12-04: 6 presses
        // = picture back 10 s later) → our layer makes only the last one, 700 ms after it, and shows the target at once
        const junta = await pg(`new Promise(function (ok) {
          var v = window.__orVideo(), n = 0, t = v.currentTime;
          v.addEventListener('seeking', function () { n++; });
          window.__orUltimaSeta = performance.now();                // as if → had just been pressed
          v.currentTime = t + 2; v.currentTime = t + 4; v.currentTime = t + 6;
          var mostra = v.currentTime - t;
          setTimeout(function () { ok({ n: n, mostra: Math.round(mostra), depois: Math.round(v.currentTime - t) }); }, 1500);
        })`);
        ok(junta && junta.n === 1 && junta.mostra === 6 && junta.depois >= 6,
           '3 seeks seguidos do Nuvio viram 1 na TV, e a posição nova aparece na hora (' + JSON.stringify(junta) + ')');
        const direto = await pg(`new Promise(function (ok) {      // not after an arrow key (resume, progress bar): at once
          var v = window.__orVideo(), n = 0, t = v.currentTime;
          window.__orUltimaSeta = 0;
          v.addEventListener('seeking', function () { n++; });
          v.currentTime = t - 3;
          setTimeout(function () { ok({ n: n, retido: !!v.__orSeek }); }, 200);
        })`);
        ok(direto && direto.n === 1 && !direto.retido, 'seek sem seta (retomar, barra de progresso): feito na hora (' + JSON.stringify(direto) + ')');
        await pg(`(window.__orVideo().currentTime = 0.5, 1)`);
        const desenho = await ateQue(async () => pg(`(function(){var c=document.getElementById('or-legendas'); var ts=window.__orVideo().textTracks, m=''; for(var i=0;i<ts.length;i++) if(/^pt/.test(ts[i].language)) m=ts[i].mode;
          return c && c.textContent ? c.textContent + ' | ' + m + ' | ' + getComputedStyle(c).fontFamily : ''})()`), 8000);
        ok(/^Linha em português \| showing \| .*NuvioSubtitle/.test(desenho || ''), 'legenda desenhada por nós com a fonte do Nuvio (o Nuvio vê "showing"): ' + desenho);
        // Nuvio's subtitle settings (size, colour, bold) are variables on its player UI root: ours must follow them
        // (set again while waiting: Nuvio rewrites these from its own settings when it redraws the cue styles)
        const POR = `(function(){var r=document.getElementById('playerUiRoot'); if(!r) return 0; if(r.style.getPropertyValue('--player-subtitle-font-size')==='150%') return 1;
          r.style.setProperty('--player-subtitle-font-size','150%'); r.style.setProperty('--player-subtitle-color','rgb(255, 255, 0)'); return 1})()`;
        const LER = `(function(){var q=document.querySelector('#or-legendas .or-cue'); if(!q) return 'sem cue'; var cs=getComputedStyle(q); return cs.fontSize+' '+cs.color})()`;
        const estilo = await ateQue(async () => { await pg(POR); const x = await pg(LER); return x === '75px rgb(255, 255, 0)' && x; }, 5000, 250) || await pg(LER);
        if (process.env.DEPURAR) console.log('raiz:', await pg(`(function(){var r=document.getElementById('playerUiRoot'); return r ? r.style.getPropertyValue('--player-subtitle-font-size') + ' / ' + r.style.getPropertyValue('--player-subtitle-color') + ' / caixa ' + (document.getElementById('or-legendas') ? document.getElementById('or-legendas').parentNode.id : 'nenhuma') : 'sem raiz'})()`));
        ok(estilo === '75px rgb(255, 255, 0)', 'a legenda segue tamanho e cor dos ajustes de legenda do Nuvio (' + estilo + ')');
        if (process.env.FOTO) await c.foto(process.env.FOTO);
        await c.tecla(8, 'Backspace'); await espera(1000);
        await espera(1500); await c.tecla(8, 'Backspace'); await espera(1500);
        if (!/stream-route-card/.test(await pg(FOCO))) { await c.tecla(8, 'Backspace'); await espera(2500); }
        const sobra = await pg(`window.__orVideo().querySelectorAll('track[data-openrange]').length + (document.documentElement.classList.contains('or-video-fora') ? 100 : 0)`);
        ok(sobra === 0, 'Voltar do player: as legendas do arquivo saem do <video> e o quadro volta a ser opaco: ' + sobra);
        for (let i = 0; i < 6; i++) { await c.tecla(40, 'ArrowDown'); await espera(500); }
      }
      await c.tecla(13, 'Enter');
      const v = await ateQue(async () => { const x = await pg(VIDEO); return x && x.t > 1 && x; }, 20000);
      ok(v && v.src.indexOf('/midia/' + MIDIA) > 0 && !/^blob:/.test(v.src), 'toca no <video src> nativo (' + (v ? v.src.slice(-40) + ' t=' + v.t.toFixed(1) : 'nada') + ')');
      await espera(3000);
      await c.tecla(8, 'Backspace');
      foco = await ateQue(async () => { const f = await pg(FOCO); return /stream-route-card/.test(f) && f; }, 8000);
      if (!foco) { await c.tecla(8, 'Backspace');                                     // the 1st Back may only hide the OSD
        foco = await ateQue(async () => { const f = await pg(FOCO); return /stream-route-card/.test(f) && f; }, 8000); }
      // the focus guard (plataforma.js seguirMarca, every 500 ms) may still be putting the DOM focus back on the card
      const volta = await ateQue(async () => { const x = await pg(VISIVEL); return x && x.texto && x.dentro && x.opaco && x; }, 2500, 250) || await pg(VISIVEL);
      ok(!!foco && volta.dentro && volta.opaco, 'Voltar no player → lista de streams, visível (' + JSON.stringify(volta) + ')');
      const saiu = await ateQue(async () => (fs.readFileSync(LOG).toString().match(/saída do player: [^\n]*/g) || []).pop(), 5000);
      ok(/descarregado em \d+ ms → foco em \S+ em \d+ ms/.test(saiu || ''), 'tempo da saída do player medido para o log do PC (' + saiu + ')');
    } else console.log('  (sem www/midia/' + MIDIA + ': reprodução não testada)');
    const erros = c.console.filter(l => /EXCEÇÃO/.test(l) && !/youtube\.com/.test(l));
    ok(!erros.length, 'sem exceções na página' + (erros.length ? ': ' + erros.slice(0, 3).join(" | ").slice(0, process.env.DEPURAR ? 4000 : 400) : ''));
  } catch (e) {
    ok(false, 'exceção no teste: ' + (e && e.stack || e));
  } finally {
    if (c) { try { c.fechar(); } catch (e) {} }
    portal.kill(); srv.close();
    if (!chromeJa) { try { execFileSync(path.join(__dirname, 'chrome56.sh'), ['parar']); } catch (e) {} }
  }
  console.log(falhas ? 'ERRO: ' + falhas + ' falha(s)' : 'nuvio ok');
  process.exit(falhas ? 1 : 0);
})();
