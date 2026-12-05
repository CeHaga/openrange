// sites-crunchyroll.js — the Crunchyroll adapter (tools/navegador_ext/sites.js) in jsdom: after a pre-roll ad the
// <video>'s MSE duration was only the buffered part (278 s of a 23:45 episode, 2026-12-05); the episode's time and
// length come from the player's own timeline, also while the <video> plays something else (an ad); the "Pular"
// segments (skip-events) use that length (credits near the real end are offered, the skip seeks to their end).
'use strict';
const fs = require('fs'), path = require('path');
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<div id="player-container"><video></video><input class="timeline-slider" type="range" min="0" max="1425.009" value="237.5"></div>',
                      { url: 'https://www.crunchyroll.com/pt-br/watch/G7PU32GD8/x', runScripts: 'outside-only' });
const w = dom.window, d = w.document;
let falhas = 0;
const ok = (c, m) => { console.log((c ? '  ok  ' : '  ERRO ') + m); if (!c) falhas++; };
w.OR_CFG = { sites: { crunchyroll: ['crunchyroll.com'] } };
w.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({ credits: { start: 1330, end: 1425 }, intro: { start: 60, end: 150 } }) });
w.eval(fs.readFileSync(path.resolve(__dirname, '../navegador_ext/sites.js'), 'utf8') + ';window.OR_SITES = OR_SITES;');
const cr = w.OR_SITES.lista.crunchyroll, v = d.querySelector('video'), s = d.querySelector('input');
const video = { currentTime: 237.46, duration: 278.28 };
Object.defineProperty(v, 'currentTime', { get: () => video.currentTime, set: (t) => { video.currentTime = t; } });
Object.defineProperty(v, 'duration', { get: () => video.duration });
const td = cr.tempo(v);
ok(td && td.dur > 1425 && td.dur < 1426 && td.t === 237.46, 'depois da propaganda: duração da linha do tempo (23:45), não a do <video> (' + JSON.stringify(td) + ')');
video.currentTime = 12.3;                                       // the <video> playing an ad
ok(cr.tempo(v).t === 237.5, 'o <video> fora do tempo do episódio (propaganda): o tempo da linha do tempo (' + cr.tempo(v).t + ')');
s.max = '0';
ok(cr.tempo(v) === null, 'sem linha do tempo válida: o <video> decide (null)');
s.max = '1425.009';
(async () => {
  cr.lerTrechos();
  await new Promise((r) => setTimeout(r, 20));
  video.currentTime = 1340; s.value = '1340';
  ok(cr.textoPular() === 'Pular créditos', 'créditos perto do fim real são oferecidos mesmo com o <video> dizendo 278 s (' + cr.textoPular() + ')');
  let seek = null;
  cr.seek = (vv, t) => { seek = t; return true; };
  ok(cr.pular() && seek > 1424 && seek < 1425, 'Pular créditos vai ao fim do episódio, não ao do buffer (' + seek + ')');
  console.log(falhas ? 'ERRO: ' + falhas + ' falha(s)' : 'adaptador crunchyroll ok');
  process.exit(falhas ? 1 : 0);
})();
