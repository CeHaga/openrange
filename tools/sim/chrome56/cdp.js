// cdp.js — minimal DevTools-protocol client for the old Chromium in tools/sim/chrome56.sh (Node ≥ 22: global WebSocket).
//   const c = await cdp.abrir(porta)           first page target
//   await c.ir(url); await c.avaliar('expr')   navigate / evaluate (promises awaited, value returned by value)
//   c.contexto(':18097')                       execution context of a frame (for avaliar's 2nd argument)
//   await c.quadro()                           execution context of the newest child frame
//   await c.tecla(keyCode, key)                real key press (Input.dispatchKeyEvent) into the focused frame
//   await c.foto(arquivo)                      PNG screenshot
//   c.console                                  console messages and uncaught exceptions seen so far
//   await c.comoTV()                           every page from now on gets QJY's quirks that stock Chromium 56 lacks (QJY)
'use strict';
const fs = require('fs');

// The TV's QJY runtime has WebAssembly (stock Chromium 56 only behind a flag) whose error classes are
// non-configurable and read-only: core-js 3 dies redefining them (docs/tv-platform.md). Emulated on every page: a
// stand-in WebAssembly with just those classes (with the real one, --expose-wasm, stock jellyfin-web 10.10 fails to
// start in this Chromium, so the web-mode test does not call comoTV).
const QJY = `(function () {
  var W = window.WebAssembly;
  if (!W) {
    W = {};
    ['CompileError', 'LinkError', 'RuntimeError'].forEach(function (n) {
      var C = function (m) { this.message = m; };
      C.prototype = Object.create(Error.prototype);
      W[n] = C;
    });
    Object.defineProperty(window, 'WebAssembly', { value: W, writable: true, configurable: true, enumerable: false });
  }
  ['CompileError', 'LinkError', 'RuntimeError'].forEach(function (n) {
    try { Object.defineProperty(W, n, { value: W[n], writable: false, configurable: false, enumerable: false }); } catch (e) {}
  });
})();`;

async function alvos(porta) {
  const r = await fetch(`http://127.0.0.1:${porta}/json/list`);
  return r.json();
}

async function abrir(porta, filtro) {
  let pagina = null;
  for (let i = 0; i < 40 && !pagina; i++) {
    try { pagina = (await alvos(porta)).find(t => t.type === 'page' && (!filtro || filtro(t))); } catch (e) { /* not up yet */ }
    if (!pagina) await new Promise(r => setTimeout(r, 250));
  }
  if (!pagina) throw new Error('ERRO: nenhuma página no Chromium (porta ' + porta + ')');
  const ws = new WebSocket(pagina.webSocketDebuggerUrl);
  await new Promise((ok, falha) => { ws.onopen = ok; ws.onerror = () => falha(new Error('ERRO: CDP não conectou')); });
  let id = 0;
  const pendentes = new Map(), ouvintes = [];
  const c = { console: [], ws, contextos: new Map(), quadros: new Map() };
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pendentes.has(msg.id)) {
      const p = pendentes.get(msg.id); pendentes.delete(msg.id);
      return msg.error ? p.falha(new Error(msg.error.message)) : p.ok(msg.result);
    }
    if (msg.method === 'Runtime.executionContextCreated') {
      const x = msg.params.context;
      if (!x.auxData || x.auxData.isDefault !== false) { c.contextos.set(x.id, x.origin); c.quadros.set(x.id, x.auxData && x.auxData.frameId); }
    } else if (msg.method === 'Runtime.executionContextDestroyed') {
      c.contextos.delete(msg.params.executionContextId); c.quadros.delete(msg.params.executionContextId);
    } else if (msg.method === 'Runtime.executionContextsCleared') {
      c.contextos.clear(); c.quadros.clear();
    } else if (msg.method === 'Runtime.consoleAPICalled') {
      c.console.push(msg.params.type + ': ' + msg.params.args.map(a => a.value !== undefined ? a.value : (a.description || a.type)).join(' '));
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      const x = d.exception || {};
      c.console.push('EXCEÇÃO: ' + (x.description || x.value || d.text) + (x.className ? ' [' + x.className + ']' : '') + ' @ ' + (d.url || '') + ':' + d.lineNumber +
                     (d.stackTrace && d.stackTrace.callFrames[0] ? ' ← ' + d.stackTrace.callFrames.slice(0, 3).map(f => f.functionName + ':' + f.lineNumber).join(' ') : ''));
    }
    ouvintes.forEach(f => f(msg));
  };
  c.enviar = (method, params) => new Promise((ok, falha) => {
    const n = ++id; pendentes.set(n, { ok, falha }); ws.send(JSON.stringify({ id: n, method, params: params || {} }));
  });
  c.evento = (nome, ms) => new Promise((ok, falha) => {
    const t = setTimeout(() => falha(new Error('ERRO: esperei ' + nome + ' por ' + ms + ' ms')), ms || 15000);
    const f = (msg) => { if (msg.method === nome) { clearTimeout(t); ouvintes.splice(ouvintes.indexOf(f), 1); ok(msg.params); } };
    ouvintes.push(f);
  });
  await c.enviar('Runtime.enable'); await c.enviar('Page.enable');
  c.comoTV = () => c.enviar('Page.addScriptToEvaluateOnLoad', { scriptSource: QJY });
  c.ir = async (url) => { const ev = c.evento('Page.loadEventFired', 30000); await c.enviar('Page.navigate', { url }); await ev; };
  // expression evaluated in the page (contextId: a frame's execution context, see c.contexto())
  c.avaliar = async (expr, contextId) => {
    const r = await c.enviar('Runtime.evaluate', { expression: 'Promise.resolve(' + expr + ')', awaitPromise: true, returnByValue: true, contextId });
    if (r.exceptionDetails) throw new Error('avaliar: ' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
    return r.result.value;
  };
  // id of the newest context of a child frame (not the page itself), for avaliar's 2nd argument
  c.quadro = async () => {
    const raiz = (await c.enviar('Page.getResourceTree')).frameTree.frame.id;
    let id = null; for (const [k, f] of c.quadros) if (f && f !== raiz && c.contextos.has(k)) id = k; return id;
  };
  // id of the newest frame context whose origin contains `trecho` (e.g. ':18097' for the proxied page)
  c.contexto = (trecho) => { let id = null; for (const [k, o] of c.contextos) if (o.indexOf(trecho) >= 0) id = k; return id; };
  c.tecla = async (keyCode, key) => {
    const base = { windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, key: key || 'Unidentified' };
    await c.enviar('Input.dispatchKeyEvent', Object.assign({ type: 'rawKeyDown' }, base));
    await c.enviar('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, base));
  };
  c.foto = async (arquivo) => {
    const r = await c.enviar('Page.captureScreenshot');
    fs.writeFileSync(arquivo, Buffer.from(r.data, 'base64'));
  };
  c.fechar = () => ws.close();
  return c;
}

module.exports = { abrir, alvos };
