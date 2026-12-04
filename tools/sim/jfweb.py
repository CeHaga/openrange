"""jfweb.py (sim) — tests tools/jfweb.py (the web-mode proxy) against a fake upstream, no Jellyfin or browser needed:
bridge injection in /web/index.html only, base-URL servers, absolute redirects rewritten, frame-blocking headers
dropped, Set-Cookie made usable on plain http, chunked bodies, POST bodies, WebSocket tunnel, the IP allow-list,
the target kept on disk, and a server without a web UI (the 'semweb' page). Prints "ok" at the end, "ERRO" lines on failure.
"""
import http.client
import json
import os
import socket
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent.parent
TMP = tempfile.mkdtemp(prefix="or-jfweb-")
os.environ["JFWEB_ALVO_ARQ"] = os.path.join(TMP, "alvo.json")
sys.path.insert(0, str(RAIZ / "tools"))
import jfweb  # noqa: E402

falhas = 0


def ok(cond, msg):
    global falhas
    print(("  ok  " if cond else "  ERRO ") + msg)
    if not cond:
        falhas += 1


class Falso(BaseHTTPRequestHandler):
    """Fake Jellyfin under the base URL /jf (and a second one, with no web UI, on its own port)."""
    protocol_version = "HTTP/1.1"
    sem_web = False

    def log_message(self, *a):
        pass

    def enviar(self, status, corpo, ctype="text/plain", extra=()):
        self.send_response(status)
        for k, v in extra:
            self.send_header(k, v)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(corpo)))
        self.end_headers()
        self.wfile.write(corpo)

    def do_GET(self):
        p = self.path
        if self.headers.get("Upgrade", "").lower() == "websocket":
            self.send_response(101, "Switching Protocols")
            self.send_header("Upgrade", "websocket")
            self.send_header("Connection", "Upgrade")
            self.end_headers()
            self.wfile.flush()
            dados = self.connection.recv(100)            # echo once, uppercased
            self.connection.sendall(dados.upper())
            self.close_connection = True
            return
        if self.sem_web:
            return self.enviar(404, b"nada")
        if p == "/jf/web/index.html":
            return self.enviar(200, b'<html><head><title>x</title></head><body><script src="main.jellyfin.bundle.js"></script></body></html>',
                               "text/html; charset=utf-8",
                               [("X-Frame-Options", "DENY"), ("Content-Security-Policy", "frame-ancestors 'none'"),
                                ("Cache-Control", "max-age=3600"), ("ETag", '"1"')])
        if p == "/jf/web/main.js":
            return self.enviar(200, b"<head>nao injetar aqui", "text/javascript")
        if p == "/jf/":
            host = self.headers.get("Host")
            return self.enviar(302, b"", extra=[("Location", f"http://{host}/jf/web/")])
        if p == "/jf/Plugin/script.js":                  # absolute path that already carries the base URL
            return self.enviar(200, b"plugin")
        if p == "/estatico/app.js":                      # custom UIs keep files at the site root
            return self.enviar(200, b"na raiz")
        if p.startswith("/jf/estatico/") or p.startswith("/jf/Users/"):   # base-URL server refusing what isn't its own
            return self.enviar(401, b"nao autorizado")
        if p == "/jf/cookie":
            return self.enviar(200, b"c", extra=[("Set-Cookie", "s=1; Domain=jf.example; Secure; Path=/")])
        if p == "/jf/chunked":
            self.send_response(200)
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()
            for parte in (b"abc", b"defgh"):
                self.wfile.write(b"%x\r\n%s\r\n" % (len(parte), parte))
            self.wfile.write(b"0\r\n\r\n")
            return
        if p == "/jf/eco-cabecalhos":
            return self.enviar(200, json.dumps({"host": self.headers.get("Host"), "origin": self.headers.get("Origin")}).encode())
        return self.enviar(404, b"nao achei " + p.encode())

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        self.enviar(200, b"recebi " + self.rfile.read(n))


class SemWeb(Falso):
    sem_web = True


CSS_MODERNO = (b".a:is(.b,.c){inset:0;gap:4px}.d:focus-visible,.e::placeholder{color:red}.group\\/rail:focus-within .k{opacity:1}"
               b".f{color:rgb(var(--c) / .3);--c:90 90 90;margin-inline-start:1rem;padding-inline:1px 2px;"
               b"height:max(26rem,75svh);padding-bottom:env(safe-area-inset-bottom)}"
               b".g{display:grid;grid-template-columns:repeat(3,minmax(0,1fr))}.h{aspect-ratio:16/9}"
               b".i{mask-image:linear-gradient(to top,black,rgb(0 0 0/.6),transparent)}"
               b".j{--p: ;--c:#000000f2 var(--p);--d:#0000;place-items:center}[type=text],input:where(:not([type])){color:red}"
               b".k::before{aspect-ratio:16/9}.\\[content-visibility\\:hidden\\]{content-visibility:hidden}.ic{display:grid;place-content:center}"
               b".dark\\:x:is(.dark *){color:red}input:where([type=text]){color:red}"
               b".sm\\:end-\\[calc\\(1rem\\+2rem\\)\\]:where([dir=ltr],[dir=ltr] *){right:3rem}")


class Moderno(Falso):
    """A server whose /web/ is its own UI for modern browsers (like AIOStreams): converted for Chrome 56."""
    def do_GET(self):
        p = self.path
        if p == "/m/web/index.html":
            return self.enviar(200, b"<html><head><script>var a = window.b?.c ?? 1;</script></head><body></body></html>",
                               "text/html; charset=utf-8")
        if p == "/m/app.js":
            return self.enviar(200, b"class A { x = 1 }; const o = {...window.p}; const k = window.q?.r ?? 2;"
                                    b"function f(e){return e.match(/[\\p{L}\\p{N}]+/gu)} var d = 6 / 2 / 3;"
                                    b"var h = t?(d??={page:e={name:\"android\",device:1}}):null;", "text/javascript")
        if p == "/m/s.css":
            if self.headers.get("If-None-Match") == '"v1"':
                self.send_response(304)
                self.send_header("ETag", '"v1"')
                self.end_headers()
                return
            return self.enviar(200, CSS_MODERNO, "text/css",
                               (("ETag", '"v1"'), ("Cache-Control", "public, max-age=31536000, immutable")))
        return Falso.do_GET(self)


def servir(cls):
    s = ThreadingHTTPServer(("127.0.0.1", 0), cls)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    return s.server_address[1]


def pedir(porta, metodo, caminho, corpo=None, cab=None):
    c = http.client.HTTPConnection("127.0.0.1", porta, timeout=10)
    c.request(metodo, caminho, body=corpo, headers=cab or {})
    r = c.getresponse()
    return r, r.read()


up = servir(Falso)
sem = servir(SemWeb)
moderno = servir(Moderno)
logs = []
srv = jfweb.iniciar(0, logs.append, [])
P = srv.server_address[1]

r, b = pedir(P, "GET", "/web/index.html")
ok(r.status == 503, "sem servidor escolhido → 503")
r, b = pedir(P, "GET", f"/__openrange/abrir?s=http://127.0.0.1:{up}/jf/&or_t=abc&x=1")
ok(r.status == 302 and r.getheader("Location") == "/jf/web/index.html?or_t=abc&x=1", "abrir: guarda o alvo e redireciona para a página (com a base) e o resto da query")
ok(json.loads(Path(os.environ["JFWEB_ALVO_ARQ"]).read_text())["alvo"] == f"http://127.0.0.1:{up}/jf", "alvo guardado em disco (sem barra final)")
r, b = pedir(P, "GET", "/jf/web/index.html")
ok(r.status == 200 and b.startswith(b"<html><head>" + jfweb.TAG), "index.html recebe a ponte logo depois de <head>")
ok(r.getheader("X-Frame-Options") is None and r.getheader("Content-Security-Policy") is None, "cabeçalhos que bloqueiam iframe removidos")
ok(r.getheader("Cache-Control") == "no-store" and r.getheader("ETag") is None, "index.html sem cache")
r, b = pedir(P, "GET", "/jf/web/main.js")
ok(b == b"<head>nao injetar aqui", "outros arquivos passam intactos")
r, b = pedir(P, "GET", "/jf/")
ok(r.status == 302 and r.getheader("Location") == "/jf/web/", "Location absoluto do servidor vira caminho do proxy (" + str(r.getheader("Location")) + ")")
r, b = pedir(P, "GET", "/jf/Plugin/script.js")
ok(b == b"plugin", "caminhos iguais aos do servidor (base URL incluída)")
r, b = pedir(P, "GET", "/estatico/app.js")
ok(r.status == 200 and b == b"na raiz", "arquivo na raiz do site (fora da base URL), como o navegador veria")
r, b = pedir(P, "GET", "/jf/Users/Me")
ok(r.status == 401 and b == b"nao autorizado", "401 da API passa intacto")
r, b = pedir(P, "GET", "/jf/cookie")
ok(r.getheader("Set-Cookie") == "s=1; Path=/", "Set-Cookie sem Domain e Secure (" + str(r.getheader("Set-Cookie")) + ")")
r, b = pedir(P, "GET", "/jf/chunked")
ok(b == b"abcdefgh", "corpo chunked repassado")
r, b = pedir(P, "POST", "/jf/qualquer", b"x" * 70000, {"Content-Type": "application/json"})
ok(b == b"recebi " + b"x" * 70000, "corpo de POST repassado")
r, b = pedir(P, "GET", "/jf/eco-cabecalhos", cab={"Origin": f"http://127.0.0.1:{P}"})
e = json.loads(b)
ok(e["host"] == f"127.0.0.1:{up}" and e["origin"] == f"http://127.0.0.1:{up}", "Host e Origin reescritos para o servidor")

# keep-alive: two requests on the same connection
c = http.client.HTTPConnection("127.0.0.1", P, timeout=10)
c.request("GET", "/jf/web/main.js"); a = c.getresponse().read()
c.request("GET", "/jf/chunked"); b2 = c.getresponse().read()
ok(a and b2 == b"abcdefgh", "keep-alive com o app (duas respostas na mesma conexão)")

# WebSocket tunnel
s = socket.create_connection(("127.0.0.1", P), timeout=10)
s.sendall(b"GET /jf/socket?api_key=x HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
          b"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n")
resp = b""
while b"\r\n\r\n" not in resp:
    resp += s.recv(1000)
s.sendall(b"ola")
eco = s.recv(100)
ok(resp.startswith(b"HTTP/1.1 101") and eco == b"OLA", "WebSocket tunelado nos dois sentidos")
s.close()

ok(jfweb._estado["compat"] is False, "jellyfin-web oficial: nada é convertido")

# a UI built for modern browsers → converted for Chrome 56 (needs esbuild/core-js: downloaded once to ~/.cache/openrange)
r, b = pedir(P, "GET", f"/__openrange/abrir?s=http://127.0.0.1:{moderno}/m")
ok(r.status == 302 and jfweb._estado["compat"] is True, "interface própria do servidor detectada (modo de conversão)")
r, b = pedir(P, "GET", "/m/web/index.html")
ok(b.startswith(b"<html><head>" + jfweb.TAG_POLY + jfweb.TAG), "index recebe polyfills e a ponte")
ok(b"?." not in b and b"??" not in b, "script embutido no index convertido")
r, b = pedir(P, "GET", "/m/app.js")
ok(r.status == 200 and b"?." not in b and b"??" not in b and b"{..." not in b and b"x = 1 }" not in b,
   "JS convertido para Chrome 56 (campos de classe, spread, ?., ??)")
ok(b'new RegExp("[\\\\p{L}\\\\p{N}]+", "gu")' in b and b"6 / 2 / 3" in b,
   "JS: regex literal com \\p{} dentro de [] → new RegExp (polyfill aproxima); divisões intactas")
ok(b'name: "android", tv: true' in b, "JS: host android do AIOStreams marcado como TV (modo TV)")
r, b = pedir(P, "GET", "/m/s.css")
ok(b".a.b{" in b and b".a.c{" in b and b":is(" not in b and b"left:0" in b and b"--or-row-gap:4px" in b,
   "CSS: :is() expandido, inset → lados, gap → variável para a ponte")
ok(b".d:focus{" in b and b"::-webkit-input-placeholder" in b, "CSS: :focus-visible e ::placeholder trocados")
ok(b".or-fw .k{" in b and b":focus-within" not in b, "CSS: :focus-within → .or-fw (classe mantida pelo extras.js)")
ok(b"rgba(var(--c),.3)" in b and b"--c:90,90,90" in b, "CSS: cores rgb(R G B / a) → rgba(R,G,B,a), também em variáveis")
ok(b"margin-left:1rem" in b and b"padding-left:1px;padding-right:2px" in b, "CSS: propriedades lógicas → físicas")
ok(b"height:75vh" in b and b"env(" not in b and b"max(26rem" not in b, "CSS: max()/env()/svh resolvidos para a tela da TV")
ok(b"display:flex;flex-wrap:wrap;display:grid;--or-display:grid" in b and b"--or-tpl:repeat(3,minmax(0,1fr))" in b,
   "CSS: grid → flexbox + variáveis para o layout em extras.js")
ok(b".h::before{" in b and b"padding-top:56.25%" in b, "CSS: aspect-ratio → caixa com padding-top")
ok(b"-webkit-mask-image:linear-gradient(to top,black,rgba(0,0,0,.6)" in b, "CSS: mask-image → -webkit-mask-image (degradês sobre imagens)")
ok(b"--p: ;" in b and b"--c:rgba(0,0,0,0.949) var(--p)" in b and b"--d:rgba(0,0,0,0)" in b,
   "CSS: variável vazia mantém o espaço (\"--x:;\" é inválido no Chrome 56); #rrggbbaa/#rgba → rgba()")
ok(b"--or-justify:center" in b and b":not([type])" not in b, "CSS: place-items → variável para extras.js; input:where(:not([type])) sai")
ok(b"place-content:center;align-content:center;justify-content:center;align-items:center" in b,
   "CSS: place-content → align-content + justify-content (lupa centrada no campo de busca; Chrome 59)")
ok(b"content-visibility:hidden;max-height:0;overflow:hidden" in b,
   "CSS: content-visibility:hidden → max-height:0 (página anterior guardada não estica a rolagem)")
ok(b".k::before{padding-top:56.25%}" in b, "CSS: aspect-ratio num ::before → padding-top no próprio pseudo-elemento")
ok(b".dark .dark\\:x{" in b and b"[type=text]{" in b and b"input[type=text]{" not in b,
   "CSS: :is(.dark *) vira ancestral; input:where([type]) sem subir a especificidade")
ok(b"[dir=ltr] .sm\\:end-\\[calc\\(1rem\\+2rem\\)\\]{" in b, "CSS: classes com escapes (\\+ \\( \\,) não confundem os seletores")
ok(b.startswith(b"*{--or-display:"), "CSS: variáveis de layout zeradas em todo elemento (não herdam)")
ok(r.getheader("Cache-Control") == "no-cache" and (r.getheader("ETag") or "").startswith('"or' + jfweb.compat.VERSAO_REGRAS + "-"),
   "convertido: revalida sempre, ETag com a versão das regras")
r2, b2 = pedir(P, "GET", "/m/s.css", cab={"If-None-Match": r.getheader("ETag")})
ok(r2.status == 304 and r2.getheader("ETag") == r.getheader("ETag"), "convertido: 304 quando o servidor não mudou (mesmas regras)")
r2, b2 = pedir(P, "GET", "/m/s.css", cab={"If-None-Match": '"or0-' + r.getheader("ETag")[5:]})
ok(r2.status == 200 and b2 == b, "convertido: cópia de regras antigas é convertida de novo")
r, b = pedir(P, "GET", "/__openrange/polyfills.js")
ok(r.status == 200 and len(b) > 100000 and b"AbortController" in b, "polyfills (core-js + extras) servidos")

# a server without the web UI
r, b = pedir(P, "GET", f"/__openrange/abrir?s=http://127.0.0.1:{sem}")
ok(r.status == 200 and b"semweb" in b and b"HTTP 404" in b, "servidor sem /web: página que avisa o app (semweb)")
r, b = pedir(P, "GET", "/__openrange/abrir?s=ftp://x")
ok(r.status == 400, "endereço que não é http(s) recusado")
r, b = pedir(P, "GET", "/__openrange/ponte.js")
ok(r.status == 200 and b"NativeShell" in b, "ponte servida em /__openrange/ponte.js")
r, b = pedir(P, "GET", "/__openrange/../jfweb.py")
ok(r.status == 404, "nada fora de www/jellyfin/web/")

# allow-list: only the TV, this PC and loopback
jfweb._estado["permitidos"] = {"10.9.9.9"}
r, b = pedir(P, "GET", "/web/index.html")
ok(r.status == 403, "IP fora da lista recusado")
jfweb._estado["permitidos"] = {"127.0.0.1"}

# target survives a restart
jfweb._estado["alvo"] = None
jfweb.configurar(logs.append, [])
ok(jfweb.alvo() == f"http://127.0.0.1:{sem}", "alvo relido do disco ao reiniciar")

print("ok" if not falhas else f"ERRO: {falhas} falha(s)")
sys.exit(1 if falhas else 0)
