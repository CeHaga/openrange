/* OpenRange launcher: our apps + store favorites (config/openrange.json), via /api/inicio.
   Apps marked hidden in the control panel ("oculto") only show under "Todos os apps" (a "+" tile, there only while
   some app is hidden), the last tile of the first
   row (like a console's "All software"), which opens a grid with every app of ours.
   Updates of repository apps (tools/atualizacoes.py, /api/atualizacoes) show as a banner above the rows: Instalar,
   Lembrar amanhã, Fechar; then the result with OK / Desfazer (rollback). It never takes the focus by itself (an OK
   pressed to open an app must not install anything): Up from the first row reaches it.
   Green on an app opens its "Opções" (/api/apps/<id>/opcoes, built by the PC): update, restore the version kept by
   the last update (rollback), hide/show, drop a store favorite. */
(function () {
  'use strict';
  tv.iniciar({ app: 'inicio', margemBaixo: 90 });

  var secoes = document.getElementById('secoes');
  var descricao = document.getElementById('descricao');
  var fusoMin = 0;
  var ultimoFoco = null;
  try { ultimoFoco = sessionStorage.getItem('inicio.foco'); } catch (e) {}

  // The TV's clock runs in UTC (report from 17:56): use the time zone the PC reports.
  var DIAS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
  function doisDig(n) { return (n < 10 ? '0' : '') + n; }
  function relogio() {
    var t = new Date(Date.now() + fusoMin * 60000);
    document.getElementById('relogio').textContent = doisDig(t.getUTCHours()) + ':' + doisDig(t.getUTCMinutes());
    document.getElementById('data').textContent =
      DIAS[t.getUTCDay()] + ', ' + doisDig(t.getUTCDate()) + '/' + doisDig(t.getUTCMonth() + 1);
  }

  function bloco(app) {
    var el = document.createElement('div');
    el.className = 'bloco focavel' + (app.oculto ? ' oculto' : '');
    el.setAttribute('data-id', app.id);
    var img;
    if (app.icone) {
      img = document.createElement('img');
      img.src = app.icone;
      img.alt = '';
      img.onerror = function () { img.style.visibility = 'hidden'; };
    } else {                                     // no icon: plate with the name
      img = document.createElement('div');
      img.className = 'placa';
      img.textContent = app.name;
    }
    var nome = document.createElement('div');
    nome.className = 'nome';
    nome.textContent = app.name;
    el.appendChild(img);
    el.appendChild(nome);
    el.addEventListener('tv:foco', function () {
      descricao.textContent = app.description || app.name;
      try { sessionStorage.setItem('inicio.foco', String(app.id)); } catch (e) {}
    });
    el.addEventListener('click', function () { app.acao ? app.acao() : abrir(app); });
    return el;
  }

  // --- "Todos os apps" -----------------------------------------------------------------------------------
  var todos = document.getElementById('todos'), todosApps = [];
  function blocoTodos() {
    var el = bloco({ id: 'todos', name: 'Todos os apps', acao: abrirTodos,
                     description: 'Todos os apps do OpenRange, inclusive os ocultos no painel do PC' });
    el.className += ' todos';
    var placa = el.firstChild;
    placa.innerHTML = '<i class="mais"></i>';           // a plain "+" drawn in CSS (no font glyph)
    return el;
  }
  function abrirTodos() {
    var f = todos.querySelector('.fileira');
    f.innerHTML = '';
    for (var i = 0; i < todosApps.length; i++) f.appendChild(bloco(todosApps[i]));
    if (!todosApps.length) f.innerHTML = '<p class="vazio">Nenhum app nosso: adicione no painel do PC</p>';
    secoes.style.display = 'none';
    todos.style.display = '';
    faixa.style.display = 'none';
    window.scrollTo(0, 0);
    tv.focar(tv.focaveis(todos)[0]);
  }
  function fecharTodos() {
    todos.style.display = 'none';
    secoes.style.display = '';
    desenharFaixa();
    tv.focar(document.querySelector('.bloco.todos') || tv.focaveis()[0]);
  }

  function abrir(app) {
    tv.log('abrindo ' + app.id + ' ' + app.name + ' -> ' + app.url);
    tv.aviso('Abrindo ' + app.name + '…', 8000);
    // Same window, as the portal does: Back in the app returns here.
    setTimeout(function () { window.location.href = app.url; }, 50);
  }

  function secao(titulo, apps, vazio) {
    var h = document.createElement('h2');
    h.textContent = titulo;
    secoes.appendChild(h);
    var f = document.createElement('div');
    f.className = 'fileira';
    if (!apps.length) {
      var p = document.createElement('p');
      p.className = 'vazio';
      p.textContent = vazio;
      f.appendChild(p);
    }
    for (var i = 0; i < apps.length; i++) f.appendChild(bloco(apps[i]));
    secoes.appendChild(f);
  }

  // --- update banner --------------------------------------------------------------------------------------
  var faixa = document.getElementById('atualizacoes'), atu = null, timerAtu = null, focoDepois = false;
  function postar(url, cb) {
    var x = new XMLHttpRequest();
    x.open('POST', url, true);
    x.timeout = 15000;
    x.setRequestHeader('X-OpenRange', '1');
    x.setRequestHeader('Content-Type', 'application/json');
    x.onload = function () {
      var d = null;
      try { d = JSON.parse(x.responseText); } catch (e) {}
      cb(x.status >= 200 && x.status < 300 ? null : new Error((d && (d.erro_acao || d.erro)) || 'HTTP ' + x.status), d);
    };
    x.onerror = x.ontimeout = function () { cb(new Error('sem resposta do PC')); };
    x.send('{}');
  }
  function botao(texto, ajuda, acao, pri) {
    var b = document.createElement('div');
    b.className = 'botao focavel' + (pri ? ' pri' : '');
    b.textContent = texto;
    b.addEventListener('tv:foco', function () { descricao.textContent = ajuda; });
    b.addEventListener('click', acao);
    return b;
  }
  function lista(itens, fn) {
    var r = [];
    for (var i = 0; i < itens.length; i++) r.push(fn(itens[i]));
    return r.join(' · ');
  }
  function desenharFaixa() {
    var focoNaFaixa = tv.atual && faixa.contains(tv.atual);
    var ins = atu && atu.instalacao, d = atu ? atu.disponiveis : [];
    faixa.innerHTML = '';
    faixa.className = '';
    var titulo, detalhe, botoes = [];
    if (ins && ins.ativa) {
      faixa.className = 'instalando';
      titulo = 'Instalando atualizações…';
      detalhe = ins.atual + ' (' + Math.min(ins.feitos.length + ins.erros.length + 1, ins.total) + ' de ' + ins.total + ')';
    } else if (ins) {
      var nomes = function (x) { return x.nome; };
      if (ins.desfeitos.length) {
        titulo = 'Versão anterior restaurada';
        detalhe = lista(ins.desfeitos, function (x) { return x.nome + ' ' + x.anterior; });
      } else if (ins.feitos.length) {
        titulo = ins.feitos.length === 1 ? 'App atualizado' : 'Apps atualizados';
        detalhe = lista(ins.feitos, function (x) { return x.nome + ' ' + x.versao; });
      } else {
        titulo = 'A atualização falhou';
      }
      if (ins.erros.length) {
        faixa.className = 'erro';
        detalhe = (detalhe ? detalhe + ' · ' : '') + 'falhou: ' + lista(ins.erros, function (x) { return x.nome + ' (' + x.erro + ')'; });
      } else {
        faixa.className = 'feito';
      }
      botoes.push(botao('OK', 'Fecha este aviso', function () { acao('ok'); }, true));
      if (ins.feitos.length) botoes.push(botao('Desfazer', 'Volta ' + lista(ins.feitos, nomes) + ' para a versão de antes', function () { acao('desfazer', 'Restaurando…'); }));
    } else if (atu && atu.mostrar && d.length) {
      titulo = d.length === 1 ? 'Atualização disponível' : d.length + ' atualizações disponíveis';
      detalhe = lista(d, function (x) { return x.nome + ' ' + x.atual + ' → ' + x.nova; });
      botoes.push(botao('Instalar', 'Baixa e instala agora. A versão atual fica guardada: dá para desfazer.', function () { acao('instalar', 'Instalando…'); }, true));
      botoes.push(botao('Lembrar amanhã', 'Esconde este aviso por 24 horas', function () { acao('adiar'); }));
      botoes.push(botao('Fechar', 'Esconde até sair uma versão mais nova (o painel do PC continua mostrando)', function () { acao('dispensar'); }));
    }
    if (!titulo || todos.style.display !== 'none') {
      faixa.style.display = 'none';
    } else {
      faixa.innerHTML = '<div class="icone"></div><div class="texto"><div class="titulo"></div><div class="detalhe"></div></div>';
      faixa.querySelector('.titulo').textContent = titulo;
      faixa.querySelector('.detalhe').textContent = detalhe || '';
      for (var i = 0; i < botoes.length; i++) faixa.appendChild(botoes[i]);
      faixa.style.display = '';
    }
    // after Instalar/Desfazer the result's OK gets the focus back (the banner has no buttons while installing)
    if (botoes.length && focoDepois && faixa.style.display !== 'none') { focoDepois = false; tv.focar(botoes[0]); }
    else if (focoNaFaixa) tv.focar(botoes[0] || tv.focaveis(secoes)[0]);
  }
  function acao(nome, msg) {
    if (msg) tv.aviso(msg, 3000);
    focoDepois = nome === 'instalar' || nome === 'desfazer';
    tv.log('atualizações: ' + nome);
    postar('/api/atualizacoes/' + nome, function (erro, d) {
      if (erro) tv.aviso(erro.message, 6000, 'erro');
      if (d && d.disponiveis) receber(d);
    });
  }
  function receber(d) {
    var antes = atu && atu.instalacao;
    atu = d;
    desenharFaixa();
    // an install (or rollback) just ended: names and icons of the apps may have changed
    if (antes && antes.ativa && d.instalacao && !d.instalacao.ativa) carregar();
    if (d.instalacao && !d.instalacao.ativa && antes && !antes.ativa && d.instalacao.desfeitos.length > antes.desfeitos.length) carregar();
    clearTimeout(timerAtu);
    timerAtu = setTimeout(buscarAtualizacoes, d.instalacao && d.instalacao.ativa ? 1500 : 5 * 60000);
  }
  function buscarAtualizacoes() {
    tv.json('/api/atualizacoes', function (erro, d) {
      if (erro) { clearTimeout(timerAtu); timerAtu = setTimeout(buscarAtualizacoes, 5 * 60000); return; }
      receber(d);
    });
  }

  // --- "Opções" (green key) ----------------------------------------------------------------------------
  var menu = document.getElementById('opcoes'), blocoMenu = null;
  function abrirOpcoes(bloco, id) {
    tv.json('/api/apps/' + id + '/opcoes', function (erro, d) {
      if (erro) return tv.aviso(/404/.test(erro.message) ? 'Sem opções para este app' : 'Sem resposta do PC', 4000, 'erro');
      blocoMenu = bloco;
      menu.querySelector('.titulo').textContent = d.titulo;
      menu.querySelector('.detalhe').textContent = d.detalhe || '';
      var lista = menu.querySelector('.itens');
      lista.innerHTML = '';
      var itens = d.itens.concat([{ acao: 'fechar', nome: 'Fechar', ajuda: 'Volta ao launcher (Voltar ou verde também)' }]);
      for (var i = 0; i < itens.length; i++) lista.appendChild(itemOpcao(itens[i], id));
      menu.style.display = '';
      tv.prender(menu);
      tv.focar(tv.focaveis(menu)[0]);
    });
  }
  function itemOpcao(it, id) {
    var el = document.createElement('div');
    el.className = 'opcao' + (it.desativado ? ' desativado focavel' : ' focavel');
    el.textContent = it.nome;
    el.addEventListener('tv:foco', function () { descricao.textContent = it.ajuda || it.nome; });
    el.addEventListener('click', function () {
      if (it.desativado) return tv.aviso(it.ajuda, 4000);
      if (it.acao === 'fechar') return fecharOpcoes();
      tv.aviso(it.acao === 'restaurar' ? 'Restaurando…' : 'Um momento…', 8000);
      tv.log('opções: ' + it.acao + ' em ' + id);
      postar('/api/apps/' + id + '/opcoes/' + it.acao, function (erro, d) {
        fecharOpcoes();
        if (erro) return tv.aviso(erro.message, 6000, 'erro');
        tv.aviso(d.msg || 'Feito', 4000);
        carregar();
        buscarAtualizacoes();
      });
    });
    return el;
  }
  function fecharOpcoes() {
    menu.style.display = 'none';
    tv.prender(null);
    if (blocoMenu && document.contains(blocoMenu)) tv.focar(blocoMenu);
    else tv.focar(tv.focaveis(todos.style.display === 'none' ? secoes : todos)[0]);
  }

  function carregar() {
    tv.json('/api/inicio', function (erro, d) {
      if (erro) {
        secoes.innerHTML = '<p class="vazio">Não consegui falar com o PC: ' + erro.message + '</p>';
        return tv.aviso('Sem resposta do PC', 5000, 'erro');
      }
      fusoMin = d.fuso_min || 0;
      relogio();
      secoes.innerHTML = '';
      var meus = [];
      todosApps = [];
      for (var i = 0; i < d.proprios.length; i++) {
        if (d.proprios[i].url.split('#')[0] === location.href.split('#')[0]) continue;
        todosApps.push(d.proprios[i]);
        if (!d.proprios[i].oculto) meus.push(d.proprios[i]);
      }
      // own apps grouped by "secao" (set in the control panel), sections in the order they first appear
      var ordem = [], grupos = {};
      for (var j = 0; j < meus.length; j++) {
        var nomeSecao = meus[j].secao || 'Nossos apps';
        if (!grupos[nomeSecao]) { grupos[nomeSecao] = []; ordem.push(nomeSecao); }
        grupos[nomeSecao].push(meus[j]);
      }
      if (!ordem.length) secao('Nossos apps', [], todosApps.length ? '' : 'Nenhum app: adicione no painel do PC (porta 8090, /painel/)');
      for (var k = 0; k < ordem.length; k++) secao(ordem[k], grupos[ordem[k]], '');
      var ocultos = todosApps.filter(function (a) { return a.oculto; }).length;
      if (ocultos) secoes.querySelector('.fileira').appendChild(blocoTodos());     // only when something is hidden
      var daLoja = d.favoritos.slice();
      if (d.loja) daLoja.unshift({ id: 'loja', name: 'Loja da TV', url: d.loja, icone: '',
                                   description: 'A loja original da NetRange (com os nossos apps no começo).' });
      secao('Da loja', daLoja, 'Escolha os favoritos no painel do PC (aba Loja)');
      if (d.faltando && d.faltando.length) tv.log('favoritos fora do catálogo: ' + d.faltando.join(', '));
      if (tv.atual && faixa.contains(tv.atual)) return;       // a reload after an update: the focus stays on the banner
      if (todos.style.display !== 'none') {                   // "Todos os apps" open (an option used there): redrawn
        var idTodos = tv.atual && tv.atual.getAttribute('data-id');
        abrirTodos();
        var deVolta = todos.querySelector('.bloco[data-id="' + idTodos + '"]');
        if (deVolta) tv.focar(deVolta);
        return;
      }
      var alvo = (tv.atual && document.querySelector('.bloco[data-id="' + tv.atual.getAttribute('data-id') + '"]')) ||
                 (ultimoFoco && document.querySelector('.bloco[data-id="' + ultimoFoco + '"]'));
      tv.focar(alvo || tv.focaveis(secoes)[0]);
    });
  }

  tv.ao('voltar', function () {
    if (menu.style.display !== 'none') { fecharOpcoes(); return true; }
    if (todos.style.display === 'none') return false;
    fecharTodos();
    return true;
  });
  tv.ao('vermelho', function () { if (menu.style.display === 'none') location.reload(); return true; });
  tv.ao('verde', function () {
    if (menu.style.display !== 'none') { fecharOpcoes(); return true; }
    var id = tv.atual && tv.atual.getAttribute('data-id');
    if (/^\d+$/.test(id || '')) abrirOpcoes(tv.atual, id);
    else if (tv.atual && tv.atual.classList.contains('bloco')) tv.aviso('Sem opções para este bloco', 2500);
    return true;
  });

  relogio();
  setInterval(relogio, 10000);
  carregar();
  buscarAtualizacoes();
})();
