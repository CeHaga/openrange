/* extras.js — web APIs core-js doesn't cover, for server UIs built for modern browsers running on the TV's Chrome 56.
 * Served after core-js as /__openrange/polyfills.js (tools/jfweb_compat.py), only for servers whose /web/ isn't the stock
 * jellyfin-web. Minimal on purpose: enough for code that *uses* these APIs not to crash. ES5.
 */
(function () {
  'use strict';
  var w = window;
  w.__openrangeCompat = true;               // tells ponte.js the page is a converted, non-jellyfin-web UI

  // Selectors Chrome 56 rejects (SyntaxError) in matches/closest/querySelector: retry with a close equivalent
  // (:focus-visible → :focus …); a selector still invalid matches nothing instead of throwing.
  (function () {
    var TROCAS = [[/:focus-visible/g, ':focus'], [/:focus-within/g, '.or-fw'], [/::?placeholder\b/g, '::-webkit-input-placeholder'],
                  [/:(is|where)\(/g, ':-webkit-any(']];
    function adaptar(sel) { TROCAS.forEach(function (t) { sel = sel.replace(t[0], t[1]); }); return sel; }
    function envolver(proto, nome, vazio) {
      var orig = proto && proto[nome];
      if (!orig) return;
      proto[nome] = function (sel) {
        try { return orig.call(this, sel); } catch (e) {
          if (!e || e.name !== 'SyntaxError') throw e;
          try { return orig.call(this, adaptar(String(sel))); } catch (e2) { return vazio(this); }
        }
      };
    }
    var nada = function () { return null; };
    envolver(Element.prototype, 'matches', function () { return false; });
    envolver(Element.prototype, 'webkitMatchesSelector', function () { return false; });
    envolver(Element.prototype, 'closest', nada);
    [Element.prototype, Document.prototype, DocumentFragment.prototype].forEach(function (p) {
      envolver(p, 'querySelector', nada);
      envolver(p, 'querySelectorAll', function () { return document.createDocumentFragment().childNodes; });
    });
  })();

  // AbortController / AbortSignal (Chrome 66): signals work; fetch can't really be aborted here.
  if (!w.AbortController) {
    var Sinal = function () { this.aborted = false; this.reason = undefined; this.onabort = null; this._l = []; };
    Sinal.prototype.addEventListener = function (t, f) { if (t === 'abort') this._l.push(f); };
    Sinal.prototype.removeEventListener = function (t, f) { var i = this._l.indexOf(f); if (i >= 0) this._l.splice(i, 1); };
    Sinal.prototype.dispatchEvent = function (ev) {
      if (this.onabort) this.onabort(ev);
      this._l.slice().forEach(function (f) { try { f(ev); } catch (e) { setTimeout(function () { throw e; }); } });
      return true;
    };
    Sinal.prototype.throwIfAborted = function () { if (this.aborted) throw this.reason; };
    var Controle = function () { this.signal = new Sinal(); };
    Controle.prototype.abort = function (motivo) {
      var s = this.signal;
      if (s.aborted) return;
      s.aborted = true;
      s.reason = motivo !== undefined ? motivo : new DOMException('The operation was aborted.', 'AbortError');
      s.dispatchEvent({ type: 'abort', target: s });
    };
    Sinal.abort = function (m) { var c = new Controle(); c.abort(m); return c.signal; };
    Sinal.timeout = function (ms) { var c = new Controle(); setTimeout(function () { c.abort(new DOMException('timeout', 'TimeoutError')); }, ms); return c.signal; };
    Sinal.any = function (lista) {
      var c = new Controle();
      lista.forEach(function (s) { if (s.aborted) c.abort(s.reason); else s.addEventListener('abort', function () { c.abort(s.reason); }); });
      return c.signal;
    };
    w.AbortController = Controle;
    w.AbortSignal = Sinal;
    // fetch(…, {signal}): reject when the signal aborts (the request itself keeps going)
    var fetch0 = w.fetch;
    if (fetch0) {
      w.fetch = function (url, op) {
        var s = op && op.signal;
        if (op && op.signal) { op = Object.assign({}, op); delete op.signal; }
        if (!s) return fetch0.call(w, url, op);
        if (s.aborted) return Promise.reject(s.reason);
        return new Promise(function (ok, falha) {
          s.addEventListener('abort', function () { falha(s.reason); });
          fetch0.call(w, url, op).then(ok, falha);
        });
      };
    }
  }

  // ResizeObserver (Chrome 64): checks sizes on window resize, DOM changes and every 500 ms.
  if (!w.ResizeObserver) {
    var observadores = [];
    var checar = function () {
      observadores.forEach(function (o) {
        var mudou = [];
        o._alvos.forEach(function (a) {
          var r = a.el.getBoundingClientRect();
          if (r.width !== a.w || r.height !== a.h) {
            a.w = r.width; a.h = r.height;
            var caixa = { width: r.width, height: r.height, top: 0, left: 0, right: r.width, bottom: r.height, x: 0, y: 0 };
            mudou.push({ target: a.el, contentRect: caixa, borderBoxSize: [{ inlineSize: r.width, blockSize: r.height }],
                         contentBoxSize: [{ inlineSize: r.width, blockSize: r.height }] });
          }
        });
        if (mudou.length) { try { o._cb(mudou, o); } catch (e) { setTimeout(function () { throw e; }); } }
      });
    };
    var agendado = false;
    var agendar = function () { if (!agendado) { agendado = true; requestAnimationFrame(function () { agendado = false; checar(); }); } };
    w.addEventListener('resize', agendar);
    setInterval(checar, 500);
    if (w.MutationObserver) {
      new MutationObserver(agendar).observe(document.documentElement, { childList: true, subtree: true, attributes: true });
    }
    var RO = function (cb) { this._cb = cb; this._alvos = []; };
    RO.prototype.observe = function (el) {
      if (this._alvos.some(function (a) { return a.el === el; })) return;
      this._alvos.push({ el: el, w: -1, h: -1 });
      if (observadores.indexOf(this) < 0) observadores.push(this);
      agendar();
    };
    RO.prototype.unobserve = function (el) { this._alvos = this._alvos.filter(function (a) { return a.el !== el; }); };
    RO.prototype.disconnect = function () { this._alvos = []; var i = observadores.indexOf(this); if (i >= 0) observadores.splice(i, 1); };
    w.ResizeObserver = RO;
  }

  // DOMRect (Chrome 61): spatial navigation code builds its own rectangles
  if (!w.DOMRect) {
    var Ret = function (x, y, l, a) { this.x = +x || 0; this.y = +y || 0; this.width = +l || 0; this.height = +a || 0; };
    [['left', function () { return Math.min(this.x, this.x + this.width); }],
     ['right', function () { return Math.max(this.x, this.x + this.width); }],
     ['top', function () { return Math.min(this.y, this.y + this.height); }],
     ['bottom', function () { return Math.max(this.y, this.y + this.height); }]].forEach(function (g) {
      Object.defineProperty(Ret.prototype, g[0], { get: g[1], configurable: true });
    });
    Ret.fromRect = function (r) { r = r || {}; return new Ret(r.x, r.y, r.width, r.height); };
    Ret.prototype.toJSON = function () {
      return { x: this.x, y: this.y, width: this.width, height: this.height, top: this.top, left: this.left, right: this.right, bottom: this.bottom };
    };
    // getBoundingClientRect() returns ClientRect here: "x instanceof DOMRect" must accept it (spatial navigation
    // code does that test and otherwise calls getBoundingClientRect() on the rectangle itself)
    try {
      Object.defineProperty(Ret, Symbol.hasInstance, { value: function (o) {
        return !!o && typeof o === 'object' && (Ret.prototype.isPrototypeOf(o) || (!!w.ClientRect && o instanceof w.ClientRect));
      } });
    } catch (e) {}
    w.DOMRect = w.DOMRectReadOnly = Ret;
  }
  // ClientRect has no x/y (DOMRect's, Chrome 61): code doing new DOMRect(r.x + dx, …) got NaN and never scrolled
  if (w.ClientRect && !('x' in ClientRect.prototype)) {
    Object.defineProperty(ClientRect.prototype, 'x', { configurable: true, get: function () { return this.left; } });
    Object.defineProperty(ClientRect.prototype, 'y', { configurable: true, get: function () { return this.top; } });
  }
  // DOMMatrix (Chrome 61): WebKitCSSMatrix has the same fields (a–f, m11–m44) and parses a CSS transform
  if (!w.DOMMatrixReadOnly && w.WebKitCSSMatrix) {
    w.DOMMatrixReadOnly = w.WebKitCSSMatrix;
    if (!w.DOMMatrix) w.DOMMatrix = w.WebKitCSSMatrix;
  }
  // IntersectionObserverEntry.isIntersecting (Chrome 58; 56 only has intersectionRatio): lazy images wait for it
  if (w.IntersectionObserverEntry && !('isIntersecting' in IntersectionObserverEntry.prototype)) {
    Object.defineProperty(IntersectionObserverEntry.prototype, 'isIntersecting', { configurable: true, get: function () {
      var r = this.intersectionRect;
      return this.intersectionRatio > 0 || !!(r && (r.width > 0 || r.height > 0));
    } });
  }
  // Web Animations: Chrome 56 has element.animate() but not animation.finished / .ready nor getAnimations() (84).
  // AIOStreams' card preview does animate(…).finished.then(…) (TypeError mid-way: the card stayed half open) and
  // resets cards with getAnimations().forEach(a => a.cancel()). Animations made by animate() are tracked here
  // (CSS animations/transitions stay invisible); they leave the list when cancelled, or when finished without fill.
  if (w.Element && Element.prototype.animate && !Element.prototype.getAnimations) {
    var animar = Element.prototype.animate, vivas = [], protoAnim = null, nativo = false;
    try { var a0 = animar.call(document.documentElement, [], 0); protoAnim = Object.getPrototypeOf(a0); nativo = 'finished' in a0; a0.cancel(); } catch (e) {}
    var tirar = function (a) {
      var i = vivas.indexOf(a); if (i >= 0) vivas.splice(i, 1);
      var l = a.__orAlvo && a.__orAlvo.__orAnims; i = l ? l.indexOf(a) : -1; if (i >= 0) l.splice(i, 1);
    };
    Element.prototype.animate = function (quadros, opc) {
      var a = animar.apply(this, arguments);
      try {
        if (nativo) return a;
        var fill = opc && typeof opc === 'object' ? opc.fill : '', ok, nok;
        a.__orTempo = { duracao: typeof opc === 'number' ? opc : (opc && +opc.duration) || 0,
                        easing: (opc && typeof opc === 'object' && opc.easing) || 'linear', fill: fill || 'auto' };
        var fim = new Promise(function (s, n) { ok = s; nok = n; });
        fim.then(null, function () {});                    // a cancel nobody waited for is not an error
        a.__orFim = fim; a.__orAlvo = this;
        vivas.push(a); (this.__orAnims || (this.__orAnims = [])).push(a);
        a.addEventListener('finish', function () { ok(a); if (fill !== 'forwards' && fill !== 'both') tirar(a); });
        a.addEventListener('cancel', function () {
          tirar(a);
          var e; try { e = new DOMException('The user aborted a request.', 'AbortError'); } catch (x) { e = new Error('AbortError'); e.name = 'AbortError'; }
          nok(e);
        });
      } catch (e) {}
      return a;
    };
    if (protoAnim && !nativo) {
      Object.defineProperty(protoAnim, 'finished', { configurable: true, get: function () {
        return this.__orFim || Promise.resolve(this);
      } });
      Object.defineProperty(protoAnim, 'ready', { configurable: true, get: function () {
        var a = this; return new Promise(function (s) { requestAnimationFrame(function () { s(a); }); });
      } });
    }
    var vivasDe = function (l) { return (l || []).filter(function (a) { return a.playState !== 'idle'; }); };
    Element.prototype.getAnimations = function (o) {
      if (!(o && o.subtree)) return vivasDe(this.__orAnims);
      var el = this; return vivasDe(vivas).filter(function (a) { return a.__orAlvo === el || el.contains(a.__orAlvo); });
    };
    if (w.Document && !Document.prototype.getAnimations) Document.prototype.getAnimations = function () { return vivasDe(vivas); };
    // animation.effect (Chrome 75 here): AIOStreams' scroll glide reads effect.getComputedTiming().progress to know
    // how much of an in-flight slide is left when keys repeat. Eased progress of animate() animations only.
    var CURVAS = { linear: [0, 0, 1, 1], ease: [0.25, 0.1, 0.25, 1], 'ease-in': [0.42, 0, 1, 1], 'ease-out': [0, 0, 0.58, 1],
                   'ease-in-out': [0.42, 0, 0.58, 1] };
    var curva = function (nome, x) {
      var m = /cubic-bezier\(([^)]*)\)/.exec(nome), c = m ? m[1].split(',').map(parseFloat) : CURVAS[nome] || CURVAS.linear;
      var bz = function (p1, p2, t) { return 3 * p1 * t * (1 - t) * (1 - t) + 3 * p2 * t * t * (1 - t) + t * t * t; };
      var lo = 0, hi = 1, t = x;
      for (var i = 0; i < 30; i++) { t = (lo + hi) / 2; if (bz(c[0], c[2], t) < x) lo = t; else hi = t; }
      return bz(c[1], c[3], t);
    };
    if (protoAnim && !nativo && !('effect' in protoAnim)) {
      Object.defineProperty(protoAnim, 'effect', { configurable: true, get: function () {
        var a = this, tp = a.__orTempo;
        if (!tp) return null;
        return {
          target: a.__orAlvo || null,
          getTiming: function () { return { duration: tp.duracao, easing: tp.easing, fill: tp.fill }; },
          getComputedTiming: function () {
            var t = a.currentTime, p = null;
            if (a.playState !== 'idle' && t != null) {
              if (tp.duracao <= 0 || t >= tp.duracao) p = (tp.fill === 'forwards' || tp.fill === 'both') ? 1 : null;
              else p = curva(tp.easing, Math.max(0, t / tp.duracao));
            }
            return { duration: tp.duracao, activeDuration: tp.duracao, endTime: tp.duracao, localTime: t, progress: p, currentIteration: p == null ? null : 0 };
          }
        };
      } });
    }
  }
  // The page scrolls through <body> here (document.scrollingElement; <html> since Chrome 61): documentElement.scrollTop
  // read 0 and ignored writes, so page-level scrolling code (AIOStreams' animated scroller) worked on stale numbers.
  (function () {
    var html = document.documentElement, d = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop') ? Element.prototype : null;
    if (!d || !('scrollingElement' in document)) return;
    ['scrollTop', 'scrollLeft'].forEach(function (k) {
      var orig = Object.getOwnPropertyDescriptor(Element.prototype, k);
      if (!orig || !orig.get) return;
      Object.defineProperty(html, k, { configurable: true,
        get: function () { var se = document.scrollingElement; return se && se !== html ? se[k] : orig.get.call(html); },
        set: function (v) { var se = document.scrollingElement; if (se && se !== html) se[k] = v; else orig.set.call(html, v); } });
    });
  })();
  // :focus-within (Chrome 60): the proxy turns it into .or-fw, kept here on the focused element and its ancestors.
  // React may rewrite a className while it is focused: the class is put back on the marked elements.
  (function () {
    var marcados = [];
    var vigia = w.MutationObserver ? new MutationObserver(function (ms) {
      ms.forEach(function (m) { if (marcados.indexOf(m.target) >= 0 && !m.target.classList.contains('or-fw')) m.target.classList.add('or-fw'); });
    }) : null;
    function atualizar() {
      var a = document.activeElement, novos = [];
      if (a && a !== document.body && a !== document.documentElement) for (var e = a; e && e.nodeType === 1; e = e.parentElement) novos.push(e);
      marcados.forEach(function (e) { if (novos.indexOf(e) < 0) e.classList.remove('or-fw'); });
      if (vigia) vigia.disconnect();
      novos.forEach(function (e) {
        if (!e.classList.contains('or-fw')) e.classList.add('or-fw');
        if (vigia) vigia.observe(e, { attributes: true, attributeFilter: ['class'] });
      });
      marcados = novos;
    }
    document.addEventListener('focusin', atualizar, true);
    document.addEventListener('focusout', function () { setTimeout(atualizar, 0); }, true);
  })();

  // focus({ preventScroll: true }) (Chrome 64): Chrome 56 scrolls the element into view anyway, under the page's own
  // animated scrolling (AIOStreams: the version list jumped and then slid back, the focused version half hidden).
  // The scroll offsets of the element's scrollable ancestors and of the window are put back after focusing, except
  // where the page itself scrolled during the call: AIOStreams' TV-mode rows set the row's scrollLeft on focusin,
  // inside focus() (restoring it froze the episode row while the focus moved on). Chrome 56 scrolls into view before
  // the focus events, so the page's writes are told apart by watching the scrollTop/scrollLeft setters meanwhile.
  // The offsets are also put back before the page's own focus/focusin handlers run (a window capture listener, the
  // first to hear them): those handlers read the row's scrollLeft to animate from there, and after Chrome's own
  // scroll moving left they slid the wrong way (and at the first episode didn't scroll at all).
  (function () {
    var suporta = false;
    try { document.createElement('div').focus({ get preventScroll() { suporta = true; return false; } }); } catch (e) {}
    if (suporta || !w.HTMLElement) return;
    var escritos = null;                                   // elements the page scrolled during focus({preventScroll})
    ['scrollTop', 'scrollLeft'].forEach(function (k) {
      var d = Object.getOwnPropertyDescriptor(Element.prototype, k);
      if (!d || !d.set || !d.configurable) return;
      Object.defineProperty(Element.prototype, k, { configurable: true, enumerable: d.enumerable, get: d.get,
        set: function (v) { if (escritos) escritos.push(this); d.set.call(this, v); } });
    });
    var rolarJanela = w.scrollTo;
    var focar = HTMLElement.prototype.focus;
    var pendentes = null;                                  // offsets to put back as soon as the focus events start
    function devolver() {
      if (!pendentes) return;
      var l = pendentes, guardados = escritos;
      pendentes = null; escritos = null;                   // our own writes: not the page's
      for (var i = 0; i < l.length; i++) {
        if (l[i][0].scrollTop !== l[i][1]) l[i][0].scrollTop = l[i][1];
        if (l[i][0].scrollLeft !== l[i][2]) l[i][0].scrollLeft = l[i][2];
      }
      escritos = guardados;
    }
    w.addEventListener('focus', devolver, true);
    w.addEventListener('focusin', devolver, true);
    HTMLElement.prototype.focus = function (o) {
      if (!o || typeof o !== 'object' || !o.preventScroll) return focar.call(this);
      var pos = [], x = w.pageXOffset, y = w.pageYOffset, antes = escritos;
      for (var n = this.parentNode; n && n.nodeType === 1; n = n.parentNode) {
        if (n.scrollTop || n.scrollLeft || n.scrollHeight > n.clientHeight || n.scrollWidth > n.clientWidth) pos.push([n, n.scrollTop, n.scrollLeft]);
      }
      escritos = [];
      pendentes = pos;
      var janela = false, sc = w.scrollTo;
      w.scrollTo = function () { janela = true; return sc.apply(w, arguments); };
      try { focar.call(this); } finally {
        var meus = escritos; escritos = antes; w.scrollTo = sc; pendentes = null;
      }
      for (var i = 0; i < pos.length; i++) {
        if (meus.indexOf(pos[i][0]) >= 0) continue;
        if (pos[i][0].scrollTop !== pos[i][1]) pos[i][0].scrollTop = pos[i][1];
        if (pos[i][0].scrollLeft !== pos[i][2]) pos[i][0].scrollLeft = pos[i][2];
      }
      var pagina = meus.indexOf(document.body) >= 0 || meus.indexOf(document.documentElement) >= 0;
      if (!janela && !pagina && (w.pageXOffset !== x || w.pageYOffset !== y)) rolarJanela.call(w, x, y);
    };
  })();
  if (!w.DOMException || typeof w.DOMException !== 'function') {
    w.DOMException = function (msg, nome) { var e = new Error(msg); e.name = nome || 'Error'; return e; };
  }
  if (!Element.prototype.scrollIntoViewIfNeeded) Element.prototype.scrollIntoViewIfNeeded = function () { this.scrollIntoView(false); };
  if (!Element.prototype.toggleAttribute) {
    Element.prototype.toggleAttribute = function (n, f) {
      if (f === undefined) f = !this.hasAttribute(n);
      if (f) this.setAttribute(n, ''); else this.removeAttribute(n);
      return f;
    };
  }
  // HTMLImageElement.decode (Chrome 64): resolves when the image loads, rejects if it can't
  if (w.HTMLImageElement && !HTMLImageElement.prototype.decode) {
    HTMLImageElement.prototype.decode = function () {
      var img = this;
      return new Promise(function (ok, falha) {
        if (img.complete && img.naturalWidth) return ok();
        if (img.complete && img.src) return falha(new DOMException('decode failed', 'EncodingError'));
        img.addEventListener('load', function () { ok(); });
        img.addEventListener('error', function () { falha(new DOMException('decode failed', 'EncodingError')); });
      });
    };
  }
  // BigInt (Chrome 67) can't be polyfilled; libraries that only build constants with it at load time (e.g.
  // @noble/hashes) load with this numeric stand-in. Real 64-bit math with it would be wrong.
  if (!w.BigInt) {
    w.BigInt = function (v) { return Number(v); };
    w.BigInt.asUintN = function (b, v) { return v; };
    w.BigInt.asIntN = function (b, v) { return v; };
  }
  // RegExp with Unicode property escapes \p{…} (Chrome 64): approximate the common properties with ranges; anything
  // still invalid becomes a regex that never matches, instead of an exception that stops the whole app.
  (function () {
    var R = w.RegExp;
    try { new R('\\p{L}', 'u'); return; } catch (e) { /* not supported: wrap */ }
    var EMOJI = '\\u00A9\\u00AE\\u203C\\u2049\\u2122\\u2139\\u2194-\\u21AA\\u231A-\\u23FF\\u24C2\\u25AA-\\u27BF\\u2934\\u2935' +
                '\\u2B05-\\u2B55\\u3030\\u303D\\u3297\\u3299\\uD83C-\\uDBFF\\uDC00-\\uDFFF';
    var TABELA = {
      'Extended_Pictographic': EMOJI, 'Emoji': EMOJI + '0-9#*', 'Emoji_Presentation': EMOJI, 'Emoji_Modifier': '\\uDFFB-\\uDFFF',
      'Regional_Indicator': '\\uD83C\\uDDE6-\\uDDFF', 'Emoji_Component': '#*0-9\\u200D\\u20E3\\uFE0F',
      'L': 'A-Za-z\\u00AA\\u00B5\\u00BA\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u03FF\\u0400-\\u052F\\u0590-\\u05FF' +
           '\\u0600-\\u06FF\\u0900-\\u0DFF\\u0E00-\\u0EFF\\u1100-\\u11FF\\u1E00-\\u1FFF\\u3040-\\u30FF\\u3400-\\u9FFF\\uAC00-\\uD7AF',
      'Lu': 'A-Z\\u00C0-\\u00D6\\u00D8-\\u00DE', 'Ll': 'a-z\\u00DF-\\u00F6\\u00F8-\\u00FF',
      'N': '0-9\\u00B2\\u00B3\\u00B9\\u00BC-\\u00BE\\u0660-\\u0669\\u06F0-\\u06F9\\u0966-\\u096F\\uFF10-\\uFF19', 'Nd': '0-9',
      'P': '!-#%-*,-/:;?@\\[-\\]_{}\\u00A1\\u00A7\\u00AB\\u00B6\\u00B7\\u00BB\\u00BF\\u2010-\\u2027\\u2030-\\u205E\\u3001-\\u3003',
      'M': '\\u0300-\\u036F\\u0483-\\u0489\\u0591-\\u05BD\\u064B-\\u065F\\u0900-\\u0903\\u093A-\\u094F\\u1AB0-\\u1AFF\\u1DC0-\\u1DFF\\u20D0-\\u20FF\\uFE20-\\uFE2F',
      'S': '$+<->^`|~\\u00A2-\\u00A6\\u00A8\\u00A9\\u00AC\\u00AE-\\u00B1\\u00B4\\u00D7\\u00F7\\u2190-\\u21FF\\u2200-\\u22FF\\u2600-\\u27BF',
      'Z': ' \\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000', 'White_Space': '\\s'
    };
    TABELA.Letter = TABELA.L; TABELA.Number = TABELA.N; TABELA.Punctuation = TABELA.P; TABELA.Mark = TABELA.M; TABELA.Symbol = TABELA.S;
    function aproximar(p) {
      // \p{X} inside a class → its ranges; alone → [ranges]; \P{X} alone → [^ranges]
      var dentro = /(\[[^\]]*?)\\p\{(?:[A-Za-z_]+=)?([A-Za-z_]+)\}/, antes;
      do { antes = p; p = p.replace(dentro, function (m, a, nome) { return a + (TABELA[nome] || ''); }); } while (p !== antes);
      return p.replace(/\\([pP])\{(?:[A-Za-z_]+=)?([A-Za-z_]+)\}/g, function (m, pp, nome) {
                var t = TABELA[nome] || '\\s\\S';
                return pp === 'p' ? '[' + t + ']' : '[^' + t + ']';
              });
    }
    var NovoRegExp = function RegExp(padrao, flags) {
      if (!(this instanceof NovoRegExp) && padrao instanceof R && flags === undefined) return padrao;
      try { return new R(padrao, flags); } catch (e) {
        var texto = padrao instanceof R ? padrao.source : String(padrao);
        var f = flags === undefined && padrao instanceof R ? padrao.flags : (flags || '');
        try { return new R(aproximar(texto), f); } catch (e2) {
          try { return new R(aproximar(texto), String(f).replace('u', '')); } catch (e3) {
            if (w.console) console.warn('[openrange] RegExp não suportada na TV, desligada: /' + texto + '/' + f);
            return new R('(?!)', String(f).replace(/[^gimy]/g, ''));
          }
        }
      }
    };
    NovoRegExp.prototype = R.prototype;
    Object.getOwnPropertyNames(R).forEach(function (k) {
      if (k === 'prototype' || k === 'length' || k === 'name' || k === 'arguments' || k === 'caller') return;
      try { Object.defineProperty(NovoRegExp, k, Object.getOwnPropertyDescriptor(R, k)); } catch (e) {}
    });
    if (w.Symbol && Symbol.species) { try { Object.defineProperty(NovoRegExp, Symbol.species, { get: function () { return NovoRegExp; } }); } catch (e) {} }
    try { Object.defineProperty(R.prototype, 'constructor', { value: NovoRegExp, writable: true, configurable: true }); } catch (e) {}
    w.RegExp = NovoRegExp;
  })();

  // Custom properties set from JS with the "R G B" form (rgb(var(--x) / a) in the CSS, see jfweb_compat.py): commas.
  (function () {
    var D = w.CSSStyleDeclaration && CSSStyleDeclaration.prototype, orig = D && D.setProperty;
    if (!orig) return;
    var TRINCA = /^\s*-?[\d.]+%?(deg)?\s+-?[\d.]+%?\s+-?[\d.]+%?\s*$/;
    D.setProperty = function (n, v, p) {
      if (typeof v === 'string' && String(n).indexOf('--') === 0 && TRINCA.test(v)) v = v.trim().split(/\s+/).join(',');
      return orig.call(this, n, v, p);
    };
  })();

  // CSS grid (Chrome 57) and flexbox gap (Chrome 84). The proxy's CSS rewrite turns display:grid into a wrapping
  // flexbox and exposes what it needs as custom properties (--or-display, --or-tpl, --or-span, --or-row-gap,
  // --or-column-gap; reset on every element so they don't inherit). Here: the children of those containers get the
  // widths and margins grid/gap would have given them. Runs after DOM changes, at most every 250 ms.
  (function () {
    var seletor = null, folhas = -1;
    function coletar(regras, lista) {
      for (var i = 0; i < regras.length; i++) {
        var r = regras[i];
        if (r.cssRules && !r.selectorText) { try { coletar(r.cssRules, lista); } catch (e) {} continue; }
        if (!r.style || r.selectorText === '*') continue;
        var st = r.style;
        if (st.getPropertyValue('--or-display') || st.getPropertyValue('--or-row-gap') || st.getPropertyValue('--or-column-gap')) {
          lista.push(r.selectorText);
        }
      }
    }
    function candidatos() {
      var ss = document.styleSheets;
      if (ss.length !== folhas) {
        folhas = ss.length;
        var lista = [];
        for (var i = 0; i < ss.length; i++) { try { coletar(ss[i].cssRules || [], lista); } catch (e) { /* other origin */ } }
        seletor = lista.length ? lista.join(',') : null;
      }
      if (!seletor) return [];
      try { return document.querySelectorAll(seletor); } catch (e) { return []; }
    }
    function px(v, base) {
      var m = /^(-?[\d.]+)(px|rem|em|%)?$/.exec(String(v).trim());
      if (!m) return null;
      var n = +m[1];
      if (m[2] === 'rem' || m[2] === 'em') return n * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);
      if (m[2] === '%') return n * (base || 0) / 100;
      return n;
    }
    // "repeat(3,minmax(0,1fr)) auto" → ['minmax(0,1fr)', 'minmax(0,1fr)', 'minmax(0,1fr)', 'auto']
    function trilhas(tpl, largura, gap) {
      var out = [], nivel = 0, atual = '';
      var partes = [];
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
        if (isNaN(n)) {                                   // auto-fill/auto-fit: as many as fit at the minimum size
          var min = /minmax\(\s*([^,]+),/.exec(m[2]);
          var t = px(min ? min[1] : m[2], largura) || 100;
          n = Math.max(1, Math.floor((largura + gap) / (t + gap)));
        }
        for (var k = 0; k < Math.min(n, 64); k++) out.push(m[2].trim());
      });
      return out.length ? out : ['1fr'];
    }
    var fracao = function (t) { return /(^|,)\s*[\d.]+fr\)?$/.test(t); };
    function por(el, d) {                                 // sets only what changed; undoes what isn't wanted anymore
      var ant = el.__orEstilo || {}, k;
      for (k in ant) if (!(k in d)) el.style[k] = '';
      for (k in d) if (ant[k] !== d[k]) el.style[k] = d[k];
      el.__orEstilo = d;
    }
    function noFluxo(nos) {                               // flex/grid items: elements in flow, and bare text (anonymous items)
      var r = [];
      for (var i = 0; i < nos.length; i++) {
        var no = nos[i];
        if (no.nodeType === 3) {
          if (/\S/.test(no.nodeValue)) r.push({ texto: true, el: { style: {} }, cs: null });
          continue;
        }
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
      // one column with justify-items:center (dialogs): full-width items clamped by their max-width, centred
      var centro = n === 1 && cs.getPropertyValue('--or-justify').trim() === 'center';
      filhos.forEach(function (f) {
        var s = Math.min(n, (f.cs && parseInt(f.cs.getPropertyValue('--or-span'), 10)) || 1);
        if (col + s > n) { col = 0; linha++; }
        var d = {};
        if (iguais) {
          d.flex = '0 0 auto';
          d.width = 'calc((100% - ' + (n - 1) + ' * ' + cg + ') * ' + s + ' / ' + n + ' + ' + (s - 1) + ' * ' + cg + ' - 0.05px)';
        } else {
          var t = ts[col];
          if (fracao(t)) d.flex = parseFloat(t.replace(/^.*,/, '')) + ' 1 0px';
          else if (px(t, largura) != null) { d.flex = '0 0 auto'; d.width = t; }
          else d.flex = '0 0 auto';
        }
        if (centro) d.marginLeft = d.marginRight = 'auto';
        if (col > 0 && gap) d.marginLeft = cg;
        if (linha > 0 && px(rg, largura)) d.marginTop = rg;
        por(f.el, d);
        col += s;
      });
    }
    function flex(cs, filhos, rg, cg, largura) {
      var coluna = /column/.test(cs.flexDirection), inverso = /reverse/.test(cs.flexDirection);
      var gap = coluna ? rg : cg;
      var lado = coluna ? (inverso ? 'marginBottom' : 'marginTop') : (inverso ? 'marginRight' : 'marginLeft');
      filhos.forEach(function (f, i) { var d = {}; if (i > 0 && px(gap, largura)) d[lado] = gap; por(f.el, d); });
      if (coluna || cs.flexWrap === 'nowrap' || !filhos.length || !px(rg, largura)) return;
      var topo = filhos[0].el.offsetTop, antes = topo;    // wrapped lines: row gap above, no column gap at line starts
      filhos.forEach(function (f, i) {
        var y = f.el.offsetTop;
        if (i && y > topo + 1) {
          var d = {}, k;
          for (k in f.el.__orEstilo) d[k] = f.el.__orEstilo[k];
          d.marginTop = rg;
          if (y > antes + 1) delete d[lado];
          por(f.el, d);
        }
        antes = y;
      });
    }
    function arrumar() {
      var lista = candidatos();
      for (var i = 0; i < lista.length; i++) {
        var el = lista[i], cs = getComputedStyle(el);
        if (cs.display === 'none') continue;
        var grid = cs.getPropertyValue('--or-display').trim() === 'grid';
        var rg = cs.getPropertyValue('--or-row-gap').trim() || '0px', cg = cs.getPropertyValue('--or-column-gap').trim() || '0px';
        if (rg === 'normal') rg = '0px';
        if (cg === 'normal') cg = '0px';
        if (!grid && !/flex/.test(cs.display)) continue;
        var filhos = noFluxo(el.childNodes), largura = el.clientWidth;
        if (grid) grade(cs, filhos, rg, cg, largura); else flex(cs, filhos, rg, cg, largura);
      }
    }
    var agendado = null, ultima = 0;
    function agendar() {
      if (agendado) return;
      agendado = setTimeout(function () {
        agendado = null; ultima = Date.now();
        try { arrumar(); } catch (e) { if (w.console) console.warn('[openrange] layout: ' + e.message); }
      }, Math.max(30, 250 - (Date.now() - ultima)));
    }
    if (w.MutationObserver) {
      new MutationObserver(agendar).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    }
    w.addEventListener('resize', agendar);
    w.addEventListener('load', agendar);
    w.__openrangeLayout = arrumar;                        // tests call it directly
  })();

  // scrollTo/scrollBy/scroll({top, left, behavior}) (Chrome 61; 56 only takes x, y)
  (function () {
    function envolver(alvo, nome, relativo) {
      var orig = alvo && alvo[nome];
      if (!orig) return;
      alvo[nome] = function (a, b) {
        var eu = this || w;                               // called unbound: the window
        if (a === undefined || typeof a !== 'object' || a === null) return orig.apply(eu, arguments);
        var el = eu === w;
        var x0 = el ? w.pageXOffset : eu.scrollLeft, y0 = el ? w.pageYOffset : eu.scrollTop;
        var x = a.left !== undefined ? +a.left : (relativo ? 0 : x0), y = a.top !== undefined ? +a.top : (relativo ? 0 : y0);
        return orig.call(eu, x, y);
      };
    }
    envolver(w, 'scrollTo', false); envolver(w, 'scroll', false); envolver(w, 'scrollBy', true);
    var E = Element.prototype;
    ['scrollTo', 'scroll', 'scrollBy'].forEach(function (n) {
      if (!E[n]) E[n] = function (x, y) { if (n === 'scrollBy') { this.scrollLeft += x || 0; this.scrollTop += y || 0; } else { this.scrollLeft = x || 0; this.scrollTop = y || 0; } };
      envolver(E, n, n === 'scrollBy');
    });
  })();

  // Intl APIs newer than Chrome 56, in their simplest form (English or Portuguese wording, by locale)
  (function () {
    var I = w.Intl;
    if (!I) return;
    var pt = function (loc) { return /^pt/i.test(String((loc && loc[0]) || loc || navigator.language || '')); };
    if (!I.ListFormat) {
      I.ListFormat = function (loc, op) { this.pt = pt(loc); this.tipo = (op && op.type) || 'conjunction'; };
      I.ListFormat.prototype.format = function (lista) {
        lista = Array.prototype.slice.call(lista || []).map(String);
        if (lista.length < 2) return lista.join('');
        var e = this.tipo === 'disjunction' ? (this.pt ? ' ou ' : ' or ') : this.tipo === 'unit' ? ', ' : (this.pt ? ' e ' : ' and ');
        return lista.slice(0, -1).join(', ') + e + lista[lista.length - 1];
      };
      I.ListFormat.prototype.formatToParts = function (l) { return [{ type: 'literal', value: this.format(l) }]; };
    }
    if (!I.PluralRules) {
      I.PluralRules = function (loc, op) { this.ordinal = op && op.type === 'ordinal'; };
      I.PluralRules.prototype.select = function (n) {
        n = Math.abs(+n);
        if (!this.ordinal) return n === 1 ? 'one' : 'other';
        var d = n % 10, c = n % 100;
        return d === 1 && c !== 11 ? 'one' : d === 2 && c !== 12 ? 'two' : d === 3 && c !== 13 ? 'few' : 'other';
      };
      I.PluralRules.prototype.resolvedOptions = function () { return { locale: 'en', pluralCategories: ['one', 'other'] }; };
      I.PluralRules.supportedLocalesOf = function (l) { return [].concat(l || []); };
    }
    if (!I.RelativeTimeFormat) {
      var NOMES = { en: { second: 'second', minute: 'minute', hour: 'hour', day: 'day', week: 'week', month: 'month', quarter: 'quarter', year: 'year' },
                    pt: { second: 'segundo', minute: 'minuto', hour: 'hora', day: 'dia', week: 'semana', month: 'mês', quarter: 'trimestre', year: 'ano' } };
      I.RelativeTimeFormat = function (loc, op) { this.pt = pt(loc); this.auto = op && op.numeric === 'auto'; };
      I.RelativeTimeFormat.prototype.format = function (v, un) {
        un = String(un).replace(/s$/, ''); v = +v;
        if (this.auto && un === 'day' && Math.abs(v) <= 1) {
          return this.pt ? ['ontem', 'hoje', 'amanhã'][v + 1] : ['yesterday', 'today', 'tomorrow'][v + 1];
        }
        var n = Math.abs(v), nome = (this.pt ? NOMES.pt : NOMES.en)[un] || un;
        if (n !== 1) nome = this.pt ? (nome === 'mês' ? 'meses' : nome + 's') : nome + 's';
        if (this.pt) return v < 0 ? 'há ' + n + ' ' + nome : 'em ' + n + ' ' + nome;
        return v < 0 ? n + ' ' + nome + ' ago' : 'in ' + n + ' ' + nome;
      };
    }
    if (!I.DisplayNames) {
      var LINGUAS = { en: 'English', pt: 'Portuguese', 'pt-BR': 'Brazilian Portuguese', es: 'Spanish', fr: 'French', de: 'German',
        it: 'Italian', ja: 'Japanese', ko: 'Korean', zh: 'Chinese', ru: 'Russian', ar: 'Arabic', hi: 'Hindi', nl: 'Dutch',
        sv: 'Swedish', no: 'Norwegian', nb: 'Norwegian Bokmål', da: 'Danish', fi: 'Finnish', pl: 'Polish', tr: 'Turkish',
        el: 'Greek', he: 'Hebrew', th: 'Thai', vi: 'Vietnamese', id: 'Indonesian', ms: 'Malay', cs: 'Czech', hu: 'Hungarian',
        ro: 'Romanian', uk: 'Ukrainian', bg: 'Bulgarian', hr: 'Croatian', sr: 'Serbian', sk: 'Slovak', sl: 'Slovenian',
        ca: 'Catalan', eu: 'Basque', gl: 'Galician', fa: 'Persian', ta: 'Tamil', te: 'Telugu', bn: 'Bangla', ur: 'Urdu',
        lt: 'Lithuanian', lv: 'Latvian', et: 'Estonian', is: 'Icelandic', tl: 'Tagalog', fil: 'Filipino', la: 'Latin' };
      I.DisplayNames = function (loc, op) { this.op = op || {}; };
      I.DisplayNames.prototype.of = function (c) {
        var n = this.op.type === 'language' ? (LINGUAS[c] || LINGUAS[String(c).split('-')[0]]) : null;
        return n || (this.op.fallback === 'none' ? undefined : c);
      };
    }
    if (!I.Locale) {
      I.Locale = function (tag) {
        var p = String(tag || 'en').split(/[-_]/);
        this.language = p[0].toLowerCase();
        this.script = p[1] && p[1].length === 4 ? p[1] : undefined;
        this.region = p.slice(1).filter(function (x) { return x.length === 2 || /^\d{3}$/.test(x); })[0];
        this.baseName = String(tag);
      };
      I.Locale.prototype.toString = function () { return this.baseName; };
      I.Locale.prototype.maximize = I.Locale.prototype.minimize = function () { return this; };
    }
    if (!I.Segmenter) {                                   // graphemes ≈ code points (no combining-mark clusters)
      I.Segmenter = function () {};
      I.Segmenter.prototype.segment = function (t) {
        var i = 0, r = Array.from(String(t)).map(function (s) { var o = { segment: s, index: i, input: t }; i += s.length; return o; });
        r.containing = function (k) { return r.filter(function (o) { return k >= o.index && k < o.index + o.segment.length; })[0]; };
        return r;
      };
    }
  })();

  if (!w.requestIdleCallback) {
    w.requestIdleCallback = function (f) { return setTimeout(function () { f({ didTimeout: false, timeRemaining: function () { return 15; } }); }, 1); };
    w.cancelIdleCallback = clearTimeout;
  }
})();
