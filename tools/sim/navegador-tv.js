// navegador-tv.js — the TV page of the PC browser (www/navegador/) in jsdom against a fake /api/nav: it opens the site,
// shows frames (and asks for the next one with the md5 it has), sends arrows/OK/Back as keys, opens its keyboard on a
// text field and sends the text, switches to video mode on the page's state (live HLS in <video>, fullscreen asked,
// frames stopped), gathers ←/→ into one seek, OK = play/pause, ↑/↓ open the TV's own player panel (the site's audio/
// subtitle menus read from the page, a choice sent back), red shows the site's controls on frames, retries with a new capture (never the "vod" style) when the live
// one fails, goes back to frames in navigation mode and leaves to the launcher with Back on the site's first page;
// the PC's remote control (www/lib/controle.js) runs JS and key presses on the page.
'use strict';
const fs = require('fs'), path = require('path');
const { JSDOM } = require('jsdom');
const WWW = path.resolve(__dirname, '../../www');
const html = fs.readFileSync(WWW + '/navegador/index.html', 'utf8').replace(/<script[^>]*><\/script>/g, '');
const dom = new JSDOM(html, { url: 'http://192.168.15.69/navegador/?site=crunchyroll', pretendToBeVisual: true, runScripts: 'outside-only' });
const w = dom.window, d = w.document;
let falhas = 0;
const ok = (c, m) => { console.log((c ? '  ok  ' : '  ERRO ') + m); if (!c) falhas++; };
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const tecla = (k) => { const ev = new w.Event('keydown', { bubbles: true }); Object.defineProperty(ev, 'keyCode', { value: k }); d.dispatchEvent(ev); };

const pedidos = [], postados = [];
let estadoFila = [], quadroN = 0, videoPedidos = [];
const comandosPC = [], esperandoPC = [];   // commands the PC queues for the page (tools/tvctl.py → www/lib/controle.js)
function entregarPC() {
  while (comandosPC.length && esperandoPC.length) {
    const c = comandosPC.shift(), x = esperandoPC.shift();
    setTimeout(() => { x.status = 200; x.responseText = JSON.stringify(c); x.onload(); }, 1);
  }
}
const MENUS = [{ id: '0|Seleção de faixa de áudio', nome: 'Áudio', itens: [{ nome: 'Japonês', marcado: true }, { nome: 'English' }, { nome: 'Português (Brasil)' }] },
               { id: '0|Legendas', nome: 'Legendas', itens: 'abcdefghijkl'.split('').map((l, i) => ({ nome: 'Leg ' + l, marcado: i === 9 })) }];
const pendentesEstado = [];
function responderEstado(e) {
  const x = pendentesEstado.shift();
  if (x) { x.status = 200; x.responseText = JSON.stringify(e); x.onload(); } else estadoFila.push(e);
}
w.XMLHttpRequest = function () {
  const x = this; let u, m, hdr = {};
  x.open = (mm, uu) => { m = mm; u = uu; };
  x.setRequestHeader = () => {};
  x.getResponseHeader = (h) => hdr[h];
  x.send = (corpo) => {
    pedidos.push(u);
    if (m === 'POST' && u === '/api/nav/player') {      // the page's menus, as the Crunchyroll adapter reads them
      const c = JSON.parse(corpo); postados.push([u, c]);
      if (c.acao === 'escolher') MENUS[0].itens.forEach((it, k) => { it.marcado = k === c.item; });
      return setTimeout(() => { x.status = 200; x.responseText = JSON.stringify({ menus: MENUS, proximo: true }); x.onload(); }, 30);
    }
    if (m === 'POST') { if (u !== '/relatorio') postados.push([u, corpo ? JSON.parse(corpo) : null]); return setTimeout(() => { x.status = 204; x.onload && x.onload(); }, 1); }
    if (u.indexOf('/openrange/controle?quem=navegador') === 0) { esperandoPC.push(x); return entregarPC(); }
    if (u.indexOf('/api/nav/abrir') === 0) return setTimeout(() => { x.status = 200; x.responseText = '{"ok":true}'; x.onload(); }, 5);
    if (u.indexOf('/api/nav/estado') === 0) {
      if (estadoFila.length) { const e = estadoFila.shift(); return setTimeout(() => { x.status = 200; x.responseText = JSON.stringify(e); x.onload(); }, 1); }
      return pendentesEstado.push(x);
    }
    if (u.indexOf('/api/nav/video') === 0) {
      videoPedidos.push(u);
      return setTimeout(() => { x.status = 200; x.responseText = JSON.stringify({ hls: '/api/nav/hls/abcdef123456/index.m3u8?estilo=' + (u.indexOf('vod') > 0 ? 'vod' : 'vivo') }); x.onload(); }, 1);
    }
    setTimeout(() => { x.status = 404; x.responseText = '{}'; x.onload(); }, 1);
  };
};
// frames are plain <img src>: the PC answers a JPEG, or 204 after waiting 2 s when nothing changed (every 3rd here)
Object.defineProperty(w.HTMLImageElement.prototype, 'src', {
  set(v) {
    this._src = v;
    if (v.indexOf('/api/nav/quadro') !== 0) return setTimeout(() => this.onload && this.onload(), 5);
    pedidos.push(v); quadroN++;
    if (quadroN % 3 === 0) setTimeout(() => this.onerror && this.onerror(), 350);
    else setTimeout(() => this.onload && this.onload(), 20);
  }, get() { return this._src; } });
w.HTMLMediaElement.prototype.play = function () { return Promise.resolve(); };
w.HTMLMediaElement.prototype.load = function () {};
w.scrollTo = () => {};
w.OR_OSD_PULAR_MS = 300;                             // the bar + "Pular" hide after 8 s on the TV
for (const f of ['/lib/tv.js', '/navegador/nav.js', '/lib/controle.js']) w.eval(fs.readFileSync(WWW + f, 'utf8'));

const ultimoPost = (u) => { for (let i = postados.length - 1; i >= 0; i--) if (postados[i][0] === u) return postados[i][1]; return null; };
const teclasPostadas = () => postados.filter((p) => p[0] === '/api/nav/tecla').map((p) => p[1]);
(async () => {
  await espera(120);
  ok(pedidos.some((u) => u === '/api/nav/abrir?site=crunchyroll'), 'abre o site pedido no PC');
  const frente = () => d.querySelector('.quadro.frente');
  ok(d.getElementById('capa').className === 'fora' && /^\/api\/nav\/quadro/.test(frente().src) && d.querySelectorAll('.quadro.frente').length === 1,
     'quadros na tela (<img> direto, sem blob), capa fora');
  const qs = pedidos.filter((u) => u.indexOf('/api/nav/quadro') === 0);
  ok(qs.length >= 2 && qs.every((u) => /tem=ultimo/.test(u)) && new Set(qs).size === qs.length,
     'pede o próximo quadro (o PC sabe qual a TV tem; URLs únicas): ' + qs.slice(0, 2));
  const f1 = frente();
  let trocou = false;
  for (let i = 0; i < 60 && !trocou; i++) { await espera(10); trocou = frente() !== f1 && d.querySelectorAll('.quadro.frente').length === 1; }
  ok(trocou, 'o quadro novo carrega na <img> escondida e troca de lugar com a da frente');
  await espera(3300);                                   // no key for > 3 s: frames slow down
  const nP = pedidos.filter((u) => u.indexOf('/api/nav/quadro') === 0).length;
  await espera(1500);
  const parado = pedidos.filter((u) => u.indexOf('/api/nav/quadro') === 0).length - nP;
  tecla(39); postados.length = 0;
  const nT = pedidos.filter((u) => u.indexOf('/api/nav/quadro') === 0).length;
  await espera(500);
  const ativo = pedidos.filter((u) => u.indexOf('/api/nav/quadro') === 0).length - nT;
  ok(parado <= 4 && ativo >= 3, 'sem tecla há 3 s: quadros mais devagar (' + parado + ' em 1,5 s); depois de uma tecla, rápido (' + ativo + ' em 0,5 s)');
  responderEstado({ versao: 1, fase: 'pronto', modo: 'nav', url: 'https://www.crunchyroll.com/pt-br', inicial: true, editavel: false, video: null });
  await espera(20);
  [39, 40, 37, 38, 13].forEach(tecla);
  await espera(20);
  ok(JSON.stringify(teclasPostadas().map((t) => t.tecla)) === '["dir","baixo","esq","cima","ok"]', 'setas e OK vão para a página (' + teclasPostadas().map((t) => t.tecla) + ')');
  responderEstado({ versao: 2, fase: 'pronto', modo: 'nav', url: 'https://www.crunchyroll.com/pt-br/search', inicial: false, editavel: true, video: null });
  await espera(20);
  ok(d.getElementById('teclado').className === 'visivel', 'OK num campo de texto abre o teclado da TV');
  // row 1 starts at "q": q, then → → (e), then the last row's send key
  tecla(13); tecla(39); tecla(39); tecla(13);
  await espera(500);
  ok((ultimoPost('/api/nav/tecla') || {}).texto === 'qe', 'letras digitadas vão como texto (' + JSON.stringify(ultimoPost('/api/nav/tecla')) + ')');
  tecla(40); tecla(40); tecla(40); tecla(39); tecla(39); tecla(39); tecla(13);
  await espera(20);
  const env = ultimoPost('/api/nav/tecla');
  ok(env && env.texto === 'qe' && env.enviar === true && d.getElementById('teclado').className === '', 'OK (buscar) envia e fecha o teclado');
  tecla(8);
  await espera(20);
  ok((ultimoPost('/api/nav/tecla') || {}).tecla === 'voltar' && !postados.some((p) => p[0] === '/api/nav/sair'), 'Voltar fora da página inicial volta no site');

  const qAntes = pedidos.filter((u) => u.indexOf('/api/nav/quadro') === 0).length;
  responderEstado({ versao: 3, fase: 'pronto', modo: 'video', url: 'https://www.crunchyroll.com/pt-br/watch/X', inicial: false,
                    video: { t: 100, dur: 1440, pausado: false, carregando: false, titulo: 'E1' } });
  await espera(60);
  const v = d.getElementById('video');
  ok(d.body.className === 'video' && /index\.m3u8\?estilo=vivo$/.test(v.getAttribute('src') || ''), 'modo vídeo: o <video> toca a captura ao vivo (' + v.getAttribute('src') + ')');
  ok(teclasPostadas().some((t) => t.tecla === 'tela-cheia'), 'modo vídeo: pede tela cheia na página');
  await espera(100);
  const qDepois = pedidos.filter((u) => u.indexOf('/api/nav/quadro') === 0).length;
  ok(qDepois - qAntes <= 1, 'modo vídeo: para de pedir quadros (' + (qDepois - qAntes) + ')');
  const nSeek = postados.length;
  tecla(39); tecla(39); tecla(39);
  await espera(100);
  ok(/^2:10 \/ 24:00$/.test(d.getElementById('osd-tempo').textContent) && d.getElementById('osd-alvo').style.display === 'block' &&
     !postados.slice(nSeek).some((p) => p[1] && p[1].t !== undefined), 'setas juntadas: a barra mostra o alvo na hora, nada enviado ainda');
  await espera(800);
  const seeks = postados.slice(nSeek).filter((p) => p[1] && p[1].t !== undefined);
  ok(seeks.length === 1 && Math.abs(seeks[0][1].t - 130) < 2, '3 × → viram 1 seek para ~130 s (' + JSON.stringify(seeks.map((s) => s[1])) + ')');
  const chamadas = [];
  v.pause = () => chamadas.push('pause'); v.play = () => { chamadas.push('play'); return Promise.resolve(); };
  tecla(13);
  await espera(20);
  ok((ultimoPost('/api/nav/tecla') || {}).tecla === 'playpause' && chamadas.join() === 'pause',
     'OK no vídeo (sem Pular na tela) = pausa, e o <video> da TV para na hora (' + chamadas.join() + ')');
  tecla(415);
  await espera(20);
  ok((ultimoPost('/api/nav/tecla') || {}).tecla === 'playpause' && chamadas.join() === 'pause,play',
     'tecla Play: continua, o <video> da TV volta a tocar na hora do buffer (' + chamadas.join() + ')');
  responderEstado({ versao: 31, fase: 'pronto', modo: 'video', url: 'https://www.crunchyroll.com/pt-br/watch/X', pular: 'Pular abertura',
                    video: { t: 140, dur: 1440, pausado: false, carregando: false, titulo: 'E1' } });
  await espera(30);
  ok(d.getElementById('osd-pular').textContent === 'OK: Pular abertura' && d.getElementById('osd').className === 'visivel',
     'botão Pular na página: a barra da TV mostra "OK: Pular abertura"');
  const osd = d.getElementById('osd'), filhos = Array.from(osd.children).map((c) => c.id);
  ok(filhos.indexOf('osd-pular') < filhos.indexOf('osd-linha'), 'a pílula Pular fica acima da barra (' + filhos.join(',') + ')');
  // the site hides its own button after a few seconds; the page keeps reporting the segment: the TV hides bar + pill
  // together after OR_OSD_PULAR_MS (300 ms here) without a key, and nothing stays on screen
  responderEstado({ versao: 32, fase: 'pronto', modo: 'video', url: 'https://www.crunchyroll.com/pt-br/watch/X', pular: 'Pular abertura',
                    video: { t: 141, dur: 1440, pausado: false, carregando: false, titulo: 'E1' } });
  await espera(450);
  ok(osd.className === '', 'sem tecla: barra e Pular somem juntos (' + osd.className + ')');
  const nOk = teclasPostadas().filter((t) => t.tecla === 'ok').length;
  tecla(13);
  await espera(20);
  ok(osd.className === 'visivel' && d.getElementById('osd-pular').className === 'visivel' &&
     teclasPostadas().filter((t) => t.tecla === 'ok').length === nOk, 'OK com a barra escondida: mostra barra + Pular, não pula nem pausa');
  tecla(13);
  await espera(20);
  ok((ultimoPost('/api/nav/tecla') || {}).tecla === 'ok', 'OK com "Pular" na tela vai para a página (ela clica Pular ou vai ao fim do trecho)');
  responderEstado({ versao: 33, fase: 'pronto', modo: 'video', url: 'https://www.crunchyroll.com/pt-br/watch/X', pular: 'Pular abertura',
                    video: { t: 142, dur: 1440, pausado: false, carregando: false, titulo: 'E1' } });
  await espera(30);
  ok(d.getElementById('osd-pular').className === '', 'logo depois de pular, um estado atrasado com Pular não traz a pílula de volta');
  // the TV's own panel: ↓ shows buttons (no frames, no page controls), the site's menus read from the page
  const qC = pedidos.filter((u) => u.indexOf('/api/nav/quadro') === 0).length, nTp = teclasPostadas().length;
  tecla(40);
  await espera(120);
  const pbs = () => Array.from(d.querySelectorAll('#osd-botoes .pb')).map((b) => b.textContent);
  ok(d.getElementById('osd-botoes').style.display === 'block' && d.body.className === 'video' && teclasPostadas().length === nTp &&
     pedidos.filter((u) => u.indexOf('/api/nav/quadro') === 0).length === qC, '↓ no vídeo: o painel da TV, sem quadros nem controles do site');
  ok(pbs().join(',') === ',Japonês,Leg j,Próximo episódio' && !!d.querySelector('#pb-pp svg') && d.querySelector('#osd-botoes .pb.foco').id === 'pb-pp',
     'painel: Pausar + menus do site com o valor atual + próximo episódio (' + pbs().join(',') + ')');
  tecla(39); tecla(13);
  await espera(20);
  const itens = () => Array.from(d.querySelectorAll('#osd-lista .it')).map((i) => i.textContent + (/foco/.test(i.className) ? '*' : ''));
  ok(d.getElementById('osd-lista').style.display === 'block' && itens().join(',') === 'Japonês*,English,Português (Brasil)',
     'OK em Áudio: lista das faixas, foco na marcada (' + itens().join(',') + ')');
  tecla(40); tecla(40); tecla(13);
  await espera(80);
  const esc = postados.filter((p) => p[0] === '/api/nav/player' && p[1].acao === 'escolher').pop();
  ok(esc && esc[1].menu === '0|Seleção de faixa de áudio' && esc[1].item === 2 && d.getElementById('osd-lista').style.display === 'none' &&
     pbs()[1] === 'Português', 'escolher Português: vai para a página e o botão mostra a nova faixa (' + pbs()[1] + ')');
  tecla(39); tecla(13);
  await espera(20);
  ok(itens().length === 8 && itens()[0] === 'Leg e' && itens()[5] === 'Leg j*' && /10 de 12/.test(d.querySelector('#osd-lista .mais').textContent),
     'lista longa: 8 por vez, em volta da marcada (' + itens().join(',') + ')');
  tecla(8);
  await espera(20);
  ok(d.getElementById('osd-lista').style.display === 'none' && d.getElementById('osd-botoes').style.display === 'block', 'Voltar fecha a lista, o painel fica');
  tecla(38); tecla(37);
  await espera(20);
  ok(/foco/.test(d.getElementById('osd-barra').className), '↑ no painel: a barra ganha o foco, ←/→ fazem seek');
  tecla(8);
  await espera(20);
  ok(d.getElementById('osd-botoes').style.display === 'none', 'Voltar fecha o painel');
  tecla(40); tecla(39); tecla(39); tecla(39); tecla(13);
  await espera(60);
  ok(postados.some((p) => p[0] === '/api/nav/player' && p[1].acao === 'proximo'), 'Próximo episódio no painel vai para a página');
  // red: the site's own controls, on frames; red again (or Back) returns to the video
  tecla(403);
  await espera(80);
  ok((ultimoPost('/api/nav/tecla') || {}).tecla === 'controles' && d.body.className === 'video controles' &&
     pedidos.filter((u) => u.indexOf('/api/nav/quadro') === 0).length > qC, 'vermelho no vídeo: controles do site em quadros sobre o vídeo');
  tecla(39);
  await espera(20);
  ok((ultimoPost('/api/nav/tecla') || {}).tecla === 'dir' && !postados.slice(-1)[0][1].t, 'nos controles do site as setas movem o anel na página (sem seek)');
  tecla(403);
  await espera(20);
  ok((ultimoPost('/api/nav/tecla') || {}).tecla === 'fim-controles' && d.body.className === 'video', 'vermelho de novo: volta ao vídeo');
  tecla(403);
  await espera(1600);
  responderEstado({ versao: 32, fase: 'pronto', modo: 'video', url: 'https://www.crunchyroll.com/pt-br/watch/X', controles: false,
                    video: { t: 141, dur: 1440, pausado: false, carregando: false, titulo: 'E1' } });
  await espera(30);
  ok(d.body.className === 'video', 'a página saiu dos controles (Voltar nela): volta o vídeo');
  v.dispatchEvent(new w.Event('error'));
  await espera(60);
  ok(!videoPedidos.some((u) => /estilo=vod/.test(u)) && videoPedidos.length >= 2 && /estilo=vivo$/.test(v.getAttribute('src') || ''),
     'erro na playlist ao vivo: tenta de novo com outra captura, nunca o estilo vod (travou a TV)');
  responderEstado({ versao: 4, fase: 'pronto', modo: 'nav', url: 'https://www.crunchyroll.com/pt-br', inicial: true, video: null });
  await espera(800);
  ok(d.body.className === '' && pedidos.filter((u) => u.indexOf('/api/nav/quadro') === 0).length > qDepois && !v.getAttribute('src'),
     'de volta à navegação: quadros de novo, vídeo descarregado');
  tecla(8);
  await espera(20);
  ok(postados.some((p) => p[0] === '/api/nav/sair'), 'Voltar na página inicial do site: avisa o PC e sai para o launcher');
  // remote control from the PC (tests on the real TV): a JS snippet and a key press, answers posted back
  comandosPC.push({ id: '7', js: 'return document.body.className + "|" + location.pathname' }); entregarPC();
  await espera(40);
  comandosPC.push({ id: '8', teclas: [39], ms: 10 }); entregarPC();   // the next long poll picks it up
  await espera(400);
  const res = (id) => { const p = postados.find((q) => q[0] === '/openrange/controle/resultado' && q[1].id === id); return p && p[1].resultado; };
  ok(res('7') === '|/navegador/' && res('8') && res('8').passos.length === 1,
     'controle remoto do PC: JS e teclas chegam à página e a resposta volta (' + JSON.stringify([res('7'), res('8') && res('8').passos]) + ')');
  console.log(falhas ? 'ERRO: ' + falhas + ' falha(s)' : 'navegador na TV ok');
  process.exit(falhas ? 1 : 0);
})();
