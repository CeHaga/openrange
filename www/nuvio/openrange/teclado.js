/* OpenRange — on-screen keyboard for Nuvio's text fields (search, plug-in repository URLs, names…).
 * Nuvio's web edition counts on the TV's own keyboard (Tizen/webOS IME); this TV has none for web pages. OK on a
 * focused text field opens this keyboard at the bottom of the screen; each key updates the field at once (an `input`
 * event, as typing would, so the search runs while you type). "Pronto" or Back closes it and gives the field its
 * focus back. The remote's digits type digits; red deletes. Laid out for Nuvio's 1920x1080 frame.
 * Focused fields are read-only (see the end): the TV's own keyboard opens otherwise. */
(function (w, d) {
  'use strict';
  var LINHAS = [
    '1234567890'.split(''),
    'qwertyuiop'.split(''),
    'asdfghjklç'.split(''),
    'zxcvbnm-.@'.split(''),
    ['á', 'é', 'í', 'ó', 'ú', 'ã', 'õ', 'â', 'ê', 'ô'],
    [{ k: 'maiusc', t: '⇧ Aa', n: 2 }, { k: 'espaco', t: 'espaço', n: 3 }, { k: 'apagar', t: '⌫', n: 1 },
     { k: 'limpar', t: 'Limpar', n: 2 }, { k: 'pronto', t: 'Pronto', n: 2 }]
  ];
  var caixa = null, visor = null, botoes = [], campo = null, valor = '', maiusc = false, lin = 1, col = 0, engolir = false;

  function textual(el) {
    if (!el || el.disabled || (el.readOnly && !el.__orSoLeitura)) return false;
    if (el.tagName === 'TEXTAREA') return true;
    return el.tagName === 'INPUT' && /^(text|search|url|email|password|number|tel|)$/i.test(el.type || '');
  }
  function estilo() {
    var s = d.createElement('style');
    s.textContent =
      '#or-teclado{position:fixed;left:0;right:0;bottom:0;z-index:2147483647;padding:20px 0 22px;background:rgba(12,12,14,.97);' +
      'box-shadow:0 -12px 40px rgba(0,0,0,.6);font-family:inherit;color:#fff;text-align:center}' +
      '#or-teclado .or-visor{display:inline-block;min-width:1100px;max-width:1500px;margin-bottom:12px;padding:8px 24px;border-radius:14px;' +
      'background:#262629;font-size:34px;line-height:44px;text-align:left;white-space:nowrap;overflow:hidden}' +
      '#or-teclado .or-visor .or-dica{color:#8a8a90}' +
      '#or-teclado .or-visor:after{content:"";display:inline-block;width:3px;height:38px;margin-left:2px;vertical-align:-6px;background:#fff}' +
      '#or-teclado .or-linha{height:68px;margin-top:8px;white-space:nowrap}' +
      '#or-teclado .or-tecla{display:inline-block;box-sizing:border-box;width:100px;height:68px;margin:0 5px;border-radius:12px;' +
      'background:#2e2e33;font-size:34px;line-height:68px;vertical-align:top;-webkit-transition:-webkit-transform .1s;transition:transform .1s}' +
      '#or-teclado .or-tecla.or-ativa{background:#fff;color:#111;-webkit-transform:scale(1.08);transform:scale(1.08)}' +
      '#or-teclado .or-tecla.or-ligada{box-shadow:inset 0 0 0 3px #fff}' +
      '#or-teclado .or-ajuda{margin-top:12px;font-size:24px;color:#8a8a90}';
    d.head.appendChild(s);
  }
  function letra(t) { return maiusc ? t.toUpperCase() : t; }
  function montar() {
    estilo();
    caixa = d.createElement('div');
    caixa.id = 'or-teclado';
    visor = d.createElement('div');
    visor.className = 'or-visor';
    caixa.appendChild(visor);
    LINHAS.forEach(function (linha, i) {
      var div = d.createElement('div');
      div.className = 'or-linha';
      botoes[i] = linha.map(function (k) {
        var b = d.createElement('span');
        b.className = 'or-tecla';
        if (typeof k === 'object') { b.style.width = (k.n * 110 - 10) + 'px'; b.style.fontSize = '30px'; b.textContent = k.t; b.__k = k.k; }
        else { b.textContent = k; b.__k = k; }
        div.appendChild(b);
        return b;
      });
      caixa.appendChild(div);
    });
    var ajuda = d.createElement('div');
    ajuda.className = 'or-ajuda';
    ajuda.textContent = 'OK digita · vermelho apaga · números do controle digitam · Voltar fecha';
    caixa.appendChild(ajuda);
    caixa.style.display = 'none';
    d.body.appendChild(caixa);
  }
  function desenhar() {
    visor.innerHTML = '';
    var t = d.createElement('span');
    if (valor) t.textContent = campo && campo.type === 'password' ? valor.replace(/./g, '•') : valor;
    else { t.className = 'or-dica'; t.textContent = (campo && campo.placeholder) || ''; }
    visor.appendChild(t);
    visor.scrollLeft = 1e6;
    botoes.forEach(function (linha, i) {
      linha.forEach(function (b, j) {
        if (b.__k.length === 1) b.textContent = letra(b.__k);
        b.className = 'or-tecla' + (i === lin && j === col ? ' or-ativa' : '') + (b.__k === 'maiusc' && maiusc ? ' or-ligada' : '');
      });
    });
  }
  function aplicar() {
    if (!campo) return;
    var setter = Object.getOwnPropertyDescriptor(campo.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value');
    if (setter && setter.set) setter.set.call(campo, valor); else campo.value = valor;
    campo.dispatchEvent(new Event('input', { bubbles: true }));
  }
  function digitar(t) { valor += t; aplicar(); desenhar(); }
  function abrir(el) {
    if (!caixa) montar();
    campo = el;
    valor = String(el.value || '');
    lin = 1; col = 0;
    caixa.style.display = '';
    desenhar();
    if (w.__orLog) w.__orLog('teclado na tela aberto (' + (el.id || el.name || el.className || el.tagName) + ')');
  }
  function fechar() {
    caixa.style.display = 'none';
    engolir = true;                                   // the closing key's keyup is ours too
    var el = campo;
    campo = null;
    if (el) {
      el.dispatchEvent(new Event('change', { bubbles: true }));
      try { el.focus(); } catch (e) {}
    }
  }
  function centro(b) { var r = b.getBoundingClientRect(); return r.left + r.width / 2; }
  function mover(dl, dc) {
    if (dc) { col = (col + dc + botoes[lin].length) % botoes[lin].length; return desenhar(); }
    var nova = lin + dl;
    if (nova < 0 || nova >= botoes.length) return;
    var x = centro(botoes[lin][col]), melhor = 0, dist = 1e9;
    botoes[nova].forEach(function (b, j) { var dd = Math.abs(centro(b) - x); if (dd < dist) { dist = dd; melhor = j; } });
    lin = nova; col = melhor;
    desenhar();
  }
  function ok() {
    var k = botoes[lin][col].__k;
    if (k === 'maiusc') { maiusc = !maiusc; return desenhar(); }
    if (k === 'espaco') return digitar(' ');
    if (k === 'apagar') { valor = valor.slice(0, -1); aplicar(); return desenhar(); }
    if (k === 'limpar') { valor = ''; aplicar(); return desenhar(); }
    if (k === 'pronto') return fechar();
    digitar(letra(k));
  }
  function aberto() { return !!(caixa && caixa.style.display !== 'none' && campo); }

  w.addEventListener('keydown', function (ev) {
    var k = ev.keyCode;
    if (!aberto()) {
      if ((k === 13 || k === 23) && textual(d.activeElement)) {
        ev.preventDefault(); ev.stopImmediatePropagation();
        abrir(d.activeElement);
      }
      return;
    }
    ev.preventDefault(); ev.stopImmediatePropagation();
    if (k === 37) mover(0, -1);
    else if (k === 39) mover(0, 1);
    else if (k === 38) mover(-1, 0);
    else if (k === 40) mover(1, 0);
    else if (k === 13 || k === 23) ok();
    else if (k === 8 || k === 27 || k === 461 || k === 10009) fechar();
    else if (k === 403) { valor = valor.slice(0, -1); aplicar(); desenhar(); }
    else if (k >= 48 && k <= 57) digitar(String(k - 48));
  }, true);
  ['keyup', 'keypress'].forEach(function (t) {
    w.addEventListener(t, function (ev) {
      if (aberto() || (engolir && t === 'keyup')) { ev.preventDefault(); ev.stopImmediatePropagation(); }
      if (t === 'keyup') engolir = false;
    }, true);
  });
  // The TV has an IME of its own (white, alphabetical) that opens on OK in an editable field, ahead of the page's
  // key handlers: two keyboards stacked (TV check 2026-12-03). A focused field is kept read-only, as TV-mode UIs
  // do (AIOStreams), so only ours opens; the value is still set through the prototype's setter.
  d.addEventListener('focusin', function (ev) {
    var el = ev.target;
    if (el && !el.readOnly && textual(el)) { el.readOnly = true; el.__orSoLeitura = true; }
  }, true);
  d.addEventListener('focusout', function (ev) {
    var el = ev.target;
    if (el && el.__orSoLeitura && !(aberto() && campo === el)) { el.readOnly = false; el.__orSoLeitura = false; }
  }, true);
  w.__orTeclado = { aberto: aberto, abrir: abrir, fechar: fechar };
})(window, document);
