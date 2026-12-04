/* OpenRange — CSS grid for Nuvio on Chromium 56 (no grid before 57).
 * The portal serves Nuvio's CSS with every display:grid turned into a wrapping flexbox marked --or-display:grid, with
 * its grid-template-columns, grid-column spans and gaps as --or-tpl, --or-span, --or-row-gap, --or-column-gap (see
 * css_tv in tools/nuvio.py). Here the items of those containers get the widths and margins the grid would have given
 * them. Containers that Nuvio's own no-css-grid fallbacks turn into flexboxes are left alone (their --or-display is
 * "-"). Same method as the Jellyfin web mode's extras.js, grid only. Runs after DOM changes, at most every 200 ms. */
(function (w) {
  'use strict';
  if (w.CSS && CSS.supports && CSS.supports('display', 'grid')) return;
  var seletor = null, folhas = -1, feitos = [];
  function coletar(regras, lista) {
    for (var i = 0; i < regras.length; i++) {
      var r = regras[i];
      if (r.cssRules && !r.selectorText) { try { coletar(r.cssRules, lista); } catch (e) {} continue; }
      if (!r.style || r.selectorText === '*') continue;
      if (r.style.getPropertyValue('--or-display').trim() === 'grid') lista.push(r.selectorText);
    }
  }
  function candidatos() {
    var ss = document.styleSheets;
    if (ss.length !== folhas) {
      folhas = ss.length;
      var lista = [];
      for (var i = 0; i < ss.length; i++) { try { coletar(ss[i].cssRules || [], lista); } catch (e) {} }
      seletor = lista.length ? lista.join(',') : null;
    }
    if (!seletor) return [];
    try { return document.querySelectorAll(seletor); } catch (e) { return []; }
  }
  function px(v, base) {
    var m = /^(-?[\d.]+)(px|rem|em|%|vw|vh)?$/.exec(String(v).trim());
    if (!m) return null;
    var n = +m[1];
    if (m[2] === 'rem' || m[2] === 'em') return n * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);
    if (m[2] === '%') return n * (base || 0) / 100;
    if (m[2] === 'vw') return n * w.innerWidth / 100;
    if (m[2] === 'vh') return n * w.innerHeight / 100;
    return n;
  }
  function trilhas(tpl, largura, gap) {
    var out = [], nivel = 0, atual = '', partes = [];
    for (var i = 0; i < tpl.length; i++) {
      var c = tpl[i];
      if (c === '(') nivel++;
      if (c === ')') nivel--;
      if (c === ' ' && !nivel) { if (atual) partes.push(atual); atual = ''; } else atual += c;
    }
    if (atual) partes.push(atual);
    partes.forEach(function (p) {
      var m = /^repeat\(\s*([^,]+),(.*)\)$/.exec(p);
      if (!m) return out.push(p);
      var n = parseInt(m[1], 10);
      if (isNaN(n)) {
        var min = /minmax\(\s*([^,]+),/.exec(m[2]);
        var t = px(min ? min[1] : m[2], largura) || 100;
        n = Math.max(1, Math.floor((largura + gap) / (t + gap)));
      }
      for (var k = 0; k < Math.min(n, 64); k++) out.push(m[2].trim());
    });
    return out.length ? out : ['1fr'];
  }
  var fracao = function (t) { return /(^|,)\s*[\d.]+fr\)?$/.test(t); };
  function fixo(t, largura) {                       // "56px", "minmax(320px, 420px)" → a length; else null
    var m = /^minmax\(\s*([^,]+),\s*([^)]+)\)$/.exec(t);
    if (m && px(m[2], largura) != null) return m[2].trim();
    return px(t, largura) != null ? t : null;
  }
  function por(el, d) {
    var ant = el.__orGrade || {}, k;
    for (k in ant) if (!(k in d)) el.style[k] = '';
    for (k in d) if (ant[k] !== d[k]) el.style[k] = d[k];
    el.__orGrade = d;
  }
  function noFluxo(nos) {
    var r = [];
    for (var i = 0; i < nos.length; i++) {
      var no = nos[i];
      if (no.nodeType !== 1) continue;
      var c = getComputedStyle(no);
      if (c.display === 'none' || c.position === 'absolute' || c.position === 'fixed') { por(no, {}); continue; }
      r.push({ el: no, cs: c });
    }
    return r;
  }
  function grade(cs, filhos, rg, cg, largura) {
    var gap = px(cg, largura) || 0;
    var ts = trilhas(cs.getPropertyValue('--or-tpl').trim().replace(/^-$/, '') || '1fr', largura, gap);
    var n = ts.length, iguais = ts.every(fracao), col = 0, linha = 0;
    var centro = cs.getPropertyValue('--or-justify').trim() === 'center';
    filhos.forEach(function (f) {
      var s = Math.min(n, parseInt(f.cs.getPropertyValue('--or-span'), 10) || 1);
      if (col + s > n) { col = 0; linha++; }
      var d = { boxSizing: 'border-box', minWidth: '0' };
      if (iguais) {
        d.flex = '0 0 auto';
        d.width = 'calc((100% - ' + (n - 1) + ' * ' + cg + ') * ' + s + ' / ' + n + ' + ' + (s - 1) + ' * ' + cg + ' - 0.05px)';
      } else {
        var t = ts[col], l = fixo(t, largura);
        if (fracao(t)) d.flex = parseFloat(t.replace(/^.*,/, '')) + ' 1 0px';
        else if (l != null) { d.flex = '0 0 auto'; d.width = l; }
        else d.flex = '0 1 auto';
      }
      if (n === 1 && !centro) { d.flex = '0 0 auto'; d.width = '100%'; }
      if (centro && n === 1) d.marginLeft = d.marginRight = 'auto';
      if (col > 0 && gap) d.marginLeft = cg;
      if (linha > 0 && px(rg, largura)) d.marginTop = rg;
      por(f.el, d);
      col += s;
    });
  }
  function arrumar() {
    var lista = candidatos(), agora = [];
    for (var i = 0; i < lista.length; i++) {
      var el = lista[i], cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.getPropertyValue('--or-display').trim() !== 'grid') continue;
      var rg = cs.getPropertyValue('--or-row-gap').trim() || '0px', cg = cs.getPropertyValue('--or-column-gap').trim() || '0px';
      if (rg === 'normal') rg = '0px';
      if (cg === 'normal') cg = '0px';
      grade(cs, noFluxo(el.children), rg, cg, el.clientWidth);
      el.__orGradeContainer = true;
      agora.push(el);
    }
    feitos.forEach(function (el) {                   // no longer a grid: give its items their own styles back
      if (agora.indexOf(el) < 0) { for (var k = 0; k < el.children.length; k++) por(el.children[k], {}); el.__orGradeContainer = false; }
    });
    feitos = agora;
  }
  var agendado = null, ultima = 0, estat = w.__orGradeEstat = { n: 0, ms: 0 };   // runs and time spent (sim)
  function agendar() {
    if (agendado) return;
    agendado = setTimeout(function () {
      agendado = null; ultima = Date.now();
      try { arrumar(); } catch (e) { if (w.console) console.warn('[openrange] grade: ' + e.message); }
      estat.n++; estat.ms += Date.now() - ultima;
    }, Math.max(20, 200 - (Date.now() - ultima)));
  }
  function iniciar() {
    if (w.MutationObserver) {
      new MutationObserver(agendar).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    }
    agendar();
  }
  if (document.documentElement) iniciar(); else document.addEventListener('DOMContentLoaded', iniciar);
  w.addEventListener('resize', agendar);
  w.addEventListener('load', agendar);
  w.__orGrade = arrumar;
})(window);
