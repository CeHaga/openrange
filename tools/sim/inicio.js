// inicio.js — the launcher (www/inicio/) in jsdom against a fake /api/inicio: hidden apps stay out of the rows,
// "Todos os apps" (a "+" tile) is the last tile of the first row, OK opens the grid with every app (hidden ones too),
// Back closes it; with nothing hidden there is no such tile (run again with the argument "sem-ocultos").
// Update banner (/api/atualizacoes): shown without taking the focus, Instalar → progress → result with OK/Desfazer
// (focus on OK), Desfazer → "restaurada", OK hides it; hidden under "Todos os apps".
// Green on an app: its "Opções" menu (from /api/apps/<id>/opcoes) with the focus trapped in it; an option posts to
// the PC and closes it; Back closes it; the blue key (feature test) is gone.
'use strict';
const fs = require('fs'), path = require('path');
const { JSDOM } = require('jsdom');
const WWW = path.resolve(__dirname, '../../www');
const html = fs.readFileSync(WWW + '/inicio/index.html', 'utf8').replace(/<script[^>]*><\/script>/g, '');
const dom = new JSDOM(html, { url: 'http://192.168.15.69/inicio/', pretendToBeVisual: true, runScripts: 'outside-only' });
const w = dom.window, d = w.document;
let falhas = 0;
const ok = (c, m) => { console.log((c ? '  ok  ' : '  ERRO ') + m); if (!c) falhas++; };
for (const prop of ['offsetWidth', 'offsetHeight']) Object.defineProperty(w.HTMLElement.prototype, prop, { get() {
  for (let e = this; e; e = e.parentElement) if (e.style && e.style.display === 'none') return 0;
  return 10; } });
const abertos = [];
const app = (id, nome, extra) => Object.assign({ id, name: nome, url: 'http://192.168.15.69/' + id + '/', description: nome, proprio: true,
                                                 icone: '/icones/' + id, secao: 'Nossos apps', oculto: false }, extra || {});
const INICIO = { loja: '', favoritos: [{ id: 55, name: 'Deezer', url: 'https://x/55', icone: '' }], faltando: [], fuso_min: -180,
  proprios: [app(990002, 'Início', { url: 'http://192.168.15.69/inicio/' }), app(990004, 'Jellyfin'), app(990010, 'Escondido', { oculto: true }),
             app(990011, 'Extra', { secao: 'Extras' }), app(990012, 'Outro oculto', { secao: 'Extras', oculto: true })] };
const DISP = [{ slug: 'nuviotv', nome: 'Nuvio TV', atual: '1.5.4', nova: '1.5.5', chave: '1.5.5' }];
let ATU = { mostrar: true, disponiveis: DISP, instalacao: null };
const postados = [];
const FEITO = { slug: 'nuviotv', nome: 'Nuvio TV', versao: '1.5.5', anterior: '1.5.4' };
w.XMLHttpRequest = function () {
  const x = this; let u, m;
  x.open = (mm, uu) => { m = mm; u = uu; };
  x.setRequestHeader = () => {};
  x.send = () => {
    if (u === '/relatorio') return;
    let r = INICIO;
    if (u === '/api/atualizacoes') r = ATU;
    if (/^\/api\/apps\/\d+\/opcoes$/.test(u)) r = { titulo: 'Jellyfin', detalhe: 'Versão 1.0', itens: [
      { acao: 'restaurar', nome: 'Restaurar versão 0.9', ajuda: 'volta' }, { acao: '', nome: 'Nada', desativado: true, ajuda: 'x' },
      { acao: 'ocultar', nome: 'Ocultar do launcher', ajuda: 'oculta' }] };
    if (m === 'POST' && /\/opcoes\//.test(u)) { postados.push(u); r = { ok: true, msg: 'Jellyfin: versão 0.9 restaurada' }; }
    const acao = m === 'POST' && u.indexOf('/api/atualizacoes/') === 0 && u.replace('/api/atualizacoes/', '');
    if (acao) {
      postados.push(acao);
      if (acao === 'instalar') ATU = { mostrar: false, disponiveis: DISP, instalacao: { ativa: true, total: 1, atual: 'Nuvio TV', feitos: [], erros: [], desfeitos: [] } };
      if (acao === 'desfazer') ATU = { mostrar: false, disponiveis: DISP, instalacao: { ativa: false, total: 1, atual: '', feitos: [], erros: [], desfeitos: [FEITO] } };
      if (acao === 'ok') ATU = { mostrar: false, disponiveis: DISP, instalacao: null };
      if (acao === 'dispensar') ATU = { mostrar: false, disponiveis: DISP, instalacao: null };
      r = ATU;
    }
    setTimeout(() => { x.status = 200; x.responseText = JSON.stringify(r); x.onload(); }, 1);
  };
};
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const tecla = (k) => { const ev = new w.Event('keydown', { bubbles: true }); Object.defineProperty(ev, 'keyCode', { value: k }); d.dispatchEvent(ev); };
w.scrollTo = () => {}; w.scrollBy = () => {};
for (const f of ['/lib/tv.js', '/inicio/inicio.js']) w.eval(fs.readFileSync(WWW + f, 'utf8'));
const SEM = process.argv[2] === 'sem-ocultos';
if (SEM) INICIO.proprios.forEach((a) => { a.oculto = false; });
(async () => {
  await espera(30);
  if (SEM) {
    const n = d.querySelectorAll('.bloco.todos').length, blocos = d.querySelectorAll('#secoes .bloco').length;
    ok(n === 0 && blocos >= 4, 'sem apps ocultos não há bloco "Todos os apps" (' + n + ', ' + blocos + ' blocos)');
    console.log(falhas ? 'ERRO: ' + falhas + ' falha(s)' : 'launcher sem ocultos ok');
    process.exit(falhas ? 1 : 0);
  }
  const faixa = d.getElementById('atualizacoes');
  const botoes = () => [...faixa.querySelectorAll('.botao')].map((b) => b.textContent);
  const botao = (t) => [...faixa.querySelectorAll('.botao')].find((b) => b.textContent === t);
  ok(faixa.style.display === '' && faixa.querySelector('.titulo').textContent === 'Atualização disponível' &&
     faixa.querySelector('.detalhe').textContent === 'Nuvio TV 1.5.4 → 1.5.5' && botoes().join('|') === 'Instalar|Lembrar amanhã|Fechar',
     'faixa de atualização (' + faixa.textContent + ')');
  ok(w.tv.atual && !faixa.contains(w.tv.atual) && w.tv.atual.classList.contains('bloco'), 'a faixa não rouba o foco dos apps');
  w.tv.focar(botao('Instalar')); w.tv.atual.click(); await espera(20);
  ok(faixa.className === 'instalando' && /Instalando/.test(faixa.textContent) && !botoes().length && !faixa.contains(w.tv.atual),
     'Instalar: faixa de progresso, foco de volta aos apps (' + faixa.textContent + ')');
  ATU = { mostrar: false, disponiveis: [], instalacao: { ativa: false, total: 1, atual: '', feitos: [FEITO], erros: [], desfeitos: [] } };
  await espera(1700);                                  // the banner polls every 1.5 s while installing
  ok(faixa.className === 'feito' && /App atualizado/.test(faixa.textContent) && botoes().join('|') === 'OK|Desfazer' && w.tv.atual === botao('OK'),
     'resultado: OK/Desfazer com o foco no OK (' + faixa.textContent + ' · ' + botoes() + ')');
  botao('Desfazer').click(); await espera(20);
  ok(/Versão anterior restaurada/.test(faixa.textContent) && /Nuvio TV 1\.5\.4/.test(faixa.textContent) && botoes().join('|') === 'OK',
     'Desfazer: versão anterior restaurada (' + faixa.textContent + ')');
  botao('OK').click(); await espera(20);
  ok(faixa.style.display === 'none' && postados.join(',') === 'instalar,desfazer,ok' && w.tv.atual && w.tv.atual.classList.contains('bloco'),
     'OK esconde a faixa e o foco volta aos apps (' + postados + ')');
  ATU = { mostrar: true, disponiveis: DISP, instalacao: null };
  // green on an app: "Opções"
  const menu = d.getElementById('opcoes'), jf = d.querySelector('#secoes .bloco[data-id="990004"]');
  w.tv.focar(jf); tecla(404); await espera(20);
  const opcoes = [...menu.querySelectorAll('.opcao')].map((o) => o.textContent);
  ok(menu.style.display === '' && menu.querySelector('.titulo').textContent === 'Jellyfin' &&
     opcoes.join('|') === 'Restaurar versão 0.9|Nada|Ocultar do launcher|Fechar' && menu.contains(w.tv.atual) &&
     w.tv.focaveis().length > w.tv.focaveis(menu).length, 'verde: menu Opções com o foco nele (' + opcoes.join(', ') + ')');
  tecla(8); await espera(20);
  ok(menu.style.display === 'none' && w.tv.atual === jf, 'Voltar fecha o menu e devolve o foco ao app');
  tecla(404); await espera(20);
  w.tv.atual.click(); await espera(30);
  ok(menu.style.display === 'none' && postados[postados.length - 1] === '/api/apps/990004/opcoes/restaurar', 'Restaurar: vai para o PC e fecha (' + postados.slice(-1) + ')');
  const azul = d.location.href;
  tecla(406); await espera(20);
  ok(d.location.href === azul && !/teste de recursos/.test(d.getElementById('ajuda').textContent) && /opções/.test(d.getElementById('ajuda').textContent),
     'sem tecla azul (teste de recursos); o rodapé mostra verde = opções');
  const nomes = (sel) => [...d.querySelectorAll(sel)].map((b) => b.querySelector('.nome').textContent);
  const primeira = nomes('#secoes .fileira:first-of-type .bloco');
  const tudo = nomes('#secoes .bloco');
  ok(!tudo.includes('Escondido') && !tudo.includes('Outro oculto') && tudo.includes('Extra'), 'ocultos fora das fileiras (' + tudo.join(', ') + ')');
  ok(primeira[primeira.length - 1] === 'Todos os apps' && d.querySelectorAll('.bloco.todos').length === 1 && d.querySelector('.bloco.todos i.mais'),
     'Todos os apps (ícone +) é o último bloco da 1ª fileira (' + primeira.join(', ') + ')');
  d.querySelector('.bloco.todos').click(); await espera(10);
  const grade = nomes('#todos .bloco');
  ok(d.getElementById('secoes').style.display === 'none' && grade.join(',') === 'Jellyfin,Escondido,Extra,Outro oculto',
     'Todos os apps: grade com todos, inclusive ocultos (' + grade.join(', ') + ')');
  ok(w.tv.focaveis().every((el) => el.closest('#todos')), 'Todos os apps: o foco fica só na grade');
  ok(d.querySelector('#todos .bloco.oculto .nome').textContent === 'Escondido', 'ocultos marcados na grade');
  tecla(8); await espera(10);
  ok(d.getElementById('todos').style.display === 'none' && d.getElementById('secoes').style.display === '' &&
     d.querySelector('.bloco.todos').classList.contains('foco'), 'Voltar fecha a grade e devolve o foco ao bloco');
  const outra = require('child_process').spawnSync(process.execPath, [__filename, 'sem-ocultos'], { encoding: 'utf8', env: process.env });
  process.stdout.write(outra.stdout);
  if (outra.status !== 0) falhas++;
  console.log(falhas ? 'ERRO: ' + falhas + ' falha(s)' : 'launcher ok');
  process.exit(falhas ? 1 : 0);
})();
