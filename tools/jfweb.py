"""jfweb.py — "server web UI" mode of the Jellyfin client: a reverse proxy, run by portal.py on its own port
(config portas.jfweb, default 8097), that serves one Jellyfin server's own web interface (/web/) to the TV with
our bridge script injected.

Why a proxy: the TV client shows the server's /web/ in an <iframe>. To make it hand playback to our player
(the TV's native <video src>) instead of its own MSE player, a script has to run inside that page before
jellyfin-web boots (it defines window.NativeShell, like the official Android/webOS apps do). A cross-origin
page can't be scripted, so the PC serves it: paths map 1:1 to the server's site (a server with a base URL is
seen at the same path, exactly as a browser would see it: UIs that work out the server address from the page's
path, or plugins with root-relative paths, keep working), <base>/web/index.html gets
<script src="/__openrange/ponte.js">, everything else (API, images, plugin files, the WebSocket) passes through
untouched (JS/CSS converted for Chrome 56 when the UI isn't the stock jellyfin-web, see jfweb_compat.py). Video does NOT go through
here: our player plays straight from the real server.

  GET /__openrange/abrir?s=<server URL>&<anything>   (TV/PC only) picks the target server, 302 → <base>/web/index.html?<anything>
                                                       (or, if the server has no web UI, a tiny page that tells the
                                                       parent: postMessage {openrange: 'semweb', dados: {motivo}})
  GET /__openrange/<file>                              files from www/jellyfin/web/ (the bridge)
  anything else                                        proxied to the current target

One target at a time (one TV); it is kept in cache/jfweb-alvo.json so a portal restart doesn't break an open page.
"""
import base64
import http.client
import json
import os
import re
import select
import socket
import ssl
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit

import jfweb_compat as compat

RAIZ = Path(__file__).resolve().parent.parent
PONTE = RAIZ / "www" / "jellyfin" / "web"
ARQ_ALVO = Path(os.environ.get("JFWEB_ALVO_ARQ") or RAIZ / "cache" / "jfweb-alvo.json")   # tests use their own
PREFIXO = "/__openrange/"
SALTO = {"connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailers",
         "transfer-encoding", "upgrade", "host", "content-length"}
# headers from the server that would stop the page from working inside our frame / on plain http
TIRAR_RESPOSTA = SALTO | {"x-frame-options", "content-security-policy", "content-security-policy-report-only",
                          "strict-transport-security", "alt-svc"}
RE_INDEX = re.compile(r"/web/(index\.html)?$")
RE_CONVERTER = re.compile(r"\.(m?js|css)$", re.I)
RE_SEGREDO = re.compile(r"[A-Za-z0-9_=-]{24,}")          # tokens in paths (some servers keep one in the base URL)
TAG = b'<script src="/__openrange/ponte.js"></script>'
TAG_POLY = b'<script src="/__openrange/polyfills.js"></script>'
JELLYFIN_WEB = b"main.jellyfin.bundle.js"           # stock jellyfin-web (targets Chrome 56 already)
MAX_CORPO_PEDIDO = 64 * 1024 * 1024
PAGINA_SEM_WEB = ('<!DOCTYPE html><meta charset="utf-8"><body style="background:#101010;color:#ccc;font:24px sans-serif;'
                  'padding:60px">OpenRange: este servidor não tem a interface web.<script>parent.postMessage('
                  '{openrange: "semweb", dados: {motivo: MOTIVO}}, "*")</script>')
TIPOS = {".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8"}

# compat: the server's /web/ is not the stock jellyfin-web → its JS/CSS are converted for Chrome 56 (jfweb_compat.py)
_estado = {"alvo": None, "log": print, "permitidos": set(), "compat": False}
_lock = threading.Lock()
_local = threading.local()


def configurar(log, permitidos):
    """log: function(str); permitidos: client IPs allowed (TV, this PC, loopback)."""
    _estado["log"] = log
    _estado["permitidos"] = set(permitidos) | {"127.0.0.1", "::1"}
    try:
        _estado["alvo"] = normalizar(json.loads(ARQ_ALVO.read_text())["alvo"])
    except (OSError, ValueError, KeyError, TypeError):
        _estado["alvo"] = None


def normalizar(url):
    """'http(s)://host[:port][/base]' without a trailing slash, or None if it isn't one."""
    u = urlsplit((url or "").strip())
    if u.scheme not in ("http", "https") or not u.hostname:
        return None
    return f"{u.scheme}://{u.netloc}{u.path.rstrip('/')}"


def definir_alvo(url):
    alvo = normalizar(url)
    if not alvo:
        return None
    with _lock:
        if alvo != _estado["alvo"]:
            _estado["alvo"] = alvo
            ARQ_ALVO.parent.mkdir(exist_ok=True)
            ARQ_ALVO.write_text(json.dumps({"alvo": alvo}) + "\n")
    return alvo


def alvo():
    return _estado["alvo"]


def etag_nosso(etag):
    """ETag we give a converted file: the server's, plus the conversion rules version."""
    return '"or%s-%s"' % (compat.VERSAO_REGRAS, base64.urlsafe_b64encode(etag.encode()).decode().rstrip("="))


def etag_original(validador):
    """The server's ETag inside one of ours (same rules version), else None."""
    m = re.match(r'^"or%s-([\w-]+)"$' % re.escape(compat.VERSAO_REGRAS), (validador or "").strip())
    if not m:
        return None
    b = m.group(1)
    try:
        return base64.urlsafe_b64decode(b + "=" * (-len(b) % 4)).decode()
    except (ValueError, UnicodeDecodeError):
        return None


def mostravel(url):
    """For logs: scheme://host/… — servers with a base URL sometimes carry a credential in it."""
    u = urlsplit(url or "")
    return f"{u.scheme}://{u.netloc}" + ("/…" if u.path.strip("/") else "")


def _conexao(u, nova=False):
    """Keep-alive connection to the target, one per thread and host."""
    chave = (u.scheme, u.netloc)
    cache = getattr(_local, "conexoes", None)
    if cache is None:
        cache = _local.conexoes = {}
    c = cache.get(chave)
    if c is None or nova:
        if c is not None:
            c.close()
        if u.scheme == "https":
            # the user's own server: self-signed certificates are common, so they are accepted
            ctx = ssl._create_unverified_context()
            c = http.client.HTTPSConnection(u.hostname, u.port or 443, timeout=30, context=ctx)
        else:
            c = http.client.HTTPConnection(u.hostname, u.port or 80, timeout=30)
        cache[chave] = c
    return c


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "openrange-jfweb"
    sys_version = ""
    timeout = 120                    # idle keep-alive connections are dropped after this

    def log_message(self, *args):
        pass

    def log(self, msg):
        _estado["log"](f"{self.client_address[0]} jfweb " + RE_SEGREDO.sub(lambda m: m[0][:4] + "…", msg))

    # --- small answers -----------------------------------------------------------------------------
    def responder(self, status, corpo=b"", ctype="text/plain; charset=utf-8", extra=None):
        self.send_response(status)
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(corpo)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(corpo)

    def tratar(self):
        if self.client_address[0] not in _estado["permitidos"]:
            self.log(f"recusado: {self.command} {self.path}")
            return self.responder(403, "OpenRange: só a TV e este PC usam este endereço.\n".encode())
        caminho = urlsplit(self.path).path
        if caminho.startswith(PREFIXO):
            return self.proprio(caminho[len(PREFIXO):])
        if not _estado["alvo"]:
            return self.responder(503, "OpenRange: nenhum servidor escolhido (abra o modo web pelo app Jellyfin).\n".encode())
        if self.headers.get("Upgrade", "").lower() == "websocket":
            return self.websocket()
        return self.encaminhar()

    do_GET = do_POST = do_PUT = do_DELETE = do_HEAD = do_OPTIONS = do_PATCH = tratar

    def proprio(self, resto):
        if resto == "abrir":
            q = dict(parse_qsl(urlsplit(self.path).query, keep_blank_values=True))
            novo = definir_alvo(q.pop("s", ""))
            if not novo:
                return self.responder(400, b"OpenRange: endereco de servidor invalido\n")
            self.log(f"alvo: {mostravel(novo)}")
            problema = self.sem_web(urlsplit(novo))
            if problema:
                self.log(f"sem interface web: {problema}")
                return self.responder(200, PAGINA_SEM_WEB.replace("MOTIVO", json.dumps(problema)).encode(), TIPOS[".html"])
            base = urlsplit(novo).path
            return self.responder(302, b"", extra={"Location": base + "/web/index.html" + ("?" + urlencode(q) if q else "")})
        if resto == "estado":
            return self.responder(200, json.dumps({"alvo": mostravel(_estado["alvo"]), "compat": _estado["compat"]}).encode(),
                                  "application/json")
        if resto == "log" and self.command == "POST":       # errors from the page before ponte.js (see compat.PREAMBULO)
            n = min(int(self.headers.get("Content-Length") or 0), 4096)
            msg = self.rfile.read(n).decode("utf-8", "replace").replace("\n", " | ")
            self.log(f"página na TV: {msg[:700]}")
            return self.responder(204)
        if resto == "polyfills.js":
            try:
                corpo = compat.polyfills()
                self.log(f"polyfills servidos ({len(corpo) // 1024} KB)")
                return self.responder(200, corpo, TIPOS[".js"])
            except RuntimeError as e:
                self.log(f"polyfills indisponíveis: {e}")
                return self.responder(200, b"/* polyfills indisponiveis */", TIPOS[".js"])
        arq = (PONTE / resto).resolve()
        if PONTE not in arq.parents or not arq.is_file():
            return self.responder(404, b"nao encontrado\n")
        return self.responder(200, arq.read_bytes(), TIPOS.get(arq.suffix, "application/octet-stream"))

    def sem_web(self, u):
        """None if the server answers /web/index.html; otherwise what went wrong (for the TV's message)."""
        for tentativa in (0, 1):
            c = _conexao(u, nova=tentativa == 1)
            try:
                c.request("GET", u.path + "/web/index.html", headers={"Host": u.netloc, "Accept-Encoding": "identity"})
                r = c.getresponse()
                html = r.read()
                if r.status < 400:
                    _estado["compat"] = r.status == 200 and JELLYFIN_WEB not in html
                    if _estado["compat"]:
                        self.log("interface web própria do servidor (não é o jellyfin-web): convertendo JS/CSS para a TV")
                    return None
                return f"HTTP {r.status} em {u.path}/web/index.html"
            except (OSError, http.client.HTTPException) as e:
                c.close()
                if tentativa == 1:
                    return f"sem resposta ({e})"

    # --- plain HTTP --------------------------------------------------------------------------------
    def encaminhar(self):
        u = urlsplit(_estado["alvo"])
        destino = self.path
        n = int(self.headers.get("Content-Length") or 0)
        if n > MAX_CORPO_PEDIDO:
            return self.responder(413, b"pedido grande demais\n")
        corpo = self.rfile.read(n) if n else None
        caminho = urlsplit(self.path).path
        eh_index = self.command == "GET" and bool(RE_INDEX.search(caminho))
        cab = {}
        for k, v in self.headers.items():
            if k.lower() not in SALTO:
                cab[k] = v
        cab["Host"] = u.netloc
        origem = f"{u.scheme}://{u.netloc}"
        if "Origin" in cab:
            cab["Origin"] = origem
        if "Referer" in cab:
            cab["Referer"] = origem + urlsplit(cab["Referer"]).path
        self.convertendo = not eh_index and _estado["compat"] and self.command == "GET" and bool(RE_CONVERTER.search(caminho))
        if eh_index or self.convertendo:
            cab["Accept-Encoding"] = "identity"
            validador = None
            for k in list(cab):
                if k.lower() in ("if-none-match", "if-modified-since"):
                    v = cab.pop(k)
                    if k.lower() == "if-none-match":
                        validador = v
            # our ETag for a converted file carries the rules version: only a copy converted by these rules revalidates
            original = etag_original(validador) if self.convertendo else None
            if original:
                cab["If-None-Match"] = original
        resp = None
        for tentativa in (0, 1):     # a kept-alive connection the server already closed: retry once on a new one
            c = _conexao(u, nova=tentativa == 1)
            try:
                c.request(self.command, destino, body=corpo, headers=cab)
                resp = c.getresponse()
                break
            except (OSError, http.client.HTTPException) as e:
                c.close()
                if tentativa == 1:
                    self.log(f"servidor não respondeu: {self.command} {caminho}: {e}")
                    return self.responder(502, f"OpenRange: o servidor {mostravel(_estado['alvo'])} não respondeu ({e})\n".encode())
        try:
            self.repassar(resp, u, eh_index)
        except (BrokenPipeError, ConnectionResetError):
            c.close()
            self.close_connection = True
        except (OSError, http.client.HTTPException) as e:
            c.close()
            self.close_connection = True
            self.log(f"resposta interrompida: {caminho}: {e}")

    def repassar(self, resp, u, eh_index):
        if resp.status >= 500 or (resp.status >= 400 and resp.status not in (401, 404)):
            self.log(f"{self.command} {urlsplit(self.path).path} → HTTP {resp.status} do servidor")
        sem_corpo = self.command == "HEAD" or resp.status in (204, 304) or 100 <= resp.status < 200
        injetar = eh_index and resp.status == 200 and "html" in (resp.getheader("Content-Type") or "")
        tipo = self.para_converter(resp)
        convertido = bool(tipo) or (getattr(self, "convertendo", False) and resp.status == 304)
        self.send_response(resp.status, resp.reason)
        origem = f"{u.scheme}://{u.netloc}"
        for k, v in resp.getheaders():
            kl = k.lower()
            if kl in TIRAR_RESPOSTA:
                continue
            if kl == "location" and v.startswith(origem):
                v = v[len(origem):] or "/"
            if kl == "set-cookie":       # we are plain http on another host: drop Domain= and Secure
                v = "; ".join(p.strip() for p in v.split(";") if p.strip().lower().split("=")[0] not in ("domain", "secure"))
            if (injetar or convertido) and kl in ("cache-control", "etag", "last-modified", "expires"):
                continue
            self.send_header(k, v)
        if convertido:          # revalidate every time: a new OpenRange version may convert differently
            self.send_header("Cache-Control", "no-cache")
            if resp.getheader("ETag"):
                self.send_header("ETag", etag_nosso(resp.getheader("ETag")))
        if sem_corpo:
            resp.read()
            if resp.status not in (204, 304):
                self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if injetar:
            html = resp.read()
            _estado["compat"] = JELLYFIN_WEB not in html
            tag = TAG
            if _estado["compat"]:
                tag = TAG_POLY + TAG
                try:
                    html = compat.inline_scripts(html.decode("utf-8")).encode("utf-8")
                except (RuntimeError, UnicodeDecodeError) as e:
                    self.log(f"scripts do index não convertidos: {e}")
            i = html.find(b"<head>")
            html = html[:i + 6] + tag + html[i + 6:] if i >= 0 else tag + html
            self.send_header("Content-Length", str(len(html)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(html)
            return
        if tipo:
            original = resp.read()
            try:
                corpo = compat.css(original) if tipo == "css" else compat.js(original)
            except (RuntimeError, OSError, subprocess.SubprocessError) as e:
                self.log(f"não converti {urlsplit(self.path).path}: {str(e)[:200]}")
                corpo = original
            self.send_header("Content-Length", str(len(corpo)))
            self.end_headers()
            self.wfile.write(corpo)
            return
        tamanho = resp.getheader("Content-Length")
        if tamanho is not None and not resp.getheader("Transfer-Encoding"):
            self.send_header("Content-Length", tamanho)
            self.end_headers()
            restante = int(tamanho)
            while restante > 0:
                bloco = resp.read(min(65536, restante))
                if not bloco:
                    break
                self.wfile.write(bloco)
                restante -= len(bloco)
            return
        # unknown length (chunked from the server): chunked to the TV too
        self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()
        while True:
            bloco = resp.read1(65536) if hasattr(resp, "read1") else resp.read(65536)
            if not bloco:
                break
            self.wfile.write(b"%x\r\n%s\r\n" % (len(bloco), bloco))
        self.wfile.write(b"0\r\n\r\n")

    def para_converter(self, resp):
        """'js' / 'css' if this answer must be converted for Chrome 56 (compat servers only), else None."""
        if not _estado["compat"] or resp.status != 200 or self.command != "GET":
            return None
        if (resp.getheader("Content-Encoding") or "identity") != "identity":
            return None
        ctype = (resp.getheader("Content-Type") or "").lower()
        caminho = urlsplit(self.path).path.lower()
        if "css" in ctype or caminho.endswith(".css"):
            return "css"
        if "javascript" in ctype or "ecmascript" in ctype or caminho.endswith((".js", ".mjs")):
            return "js"
        return None

    # --- WebSocket (/socket: remote control, library updates, SyncPlay) ----------------------------
    def websocket(self):
        u = urlsplit(_estado["alvo"])
        self.close_connection = True
        try:
            bruto = socket.create_connection((u.hostname, u.port or (443 if u.scheme == "https" else 80)), timeout=15)
            if u.scheme == "https":
                bruto = ssl._create_unverified_context().wrap_socket(bruto, server_hostname=u.hostname)
        except OSError as e:
            self.log(f"websocket: servidor não respondeu: {e}")
            return self.responder(502, b"")
        linhas = [f"GET {self.path} HTTP/1.1", f"Host: {u.netloc}"]
        for k, v in self.headers.items():
            kl = k.lower()
            if kl in ("host", "content-length"):
                continue
            if kl == "origin":
                v = f"{u.scheme}://{u.netloc}"
            linhas.append(f"{k}: {v}")
        bruto.sendall(("\r\n".join(linhas) + "\r\n\r\n").encode("latin-1"))
        cliente = self.connection
        cliente.settimeout(None)
        bruto.settimeout(None)
        pares = {cliente: bruto, bruto: cliente}
        try:
            while True:
                prontos, _, _ = select.select(list(pares), [], [], 300)
                if not prontos:
                    break                 # 5 min without a byte either way (Jellyfin pings every 30 s)
                for s in prontos:
                    dados = s.recv(65536)
                    if not dados:
                        return
                    pares[s].sendall(dados)
        except OSError:
            pass
        finally:
            bruto.close()


class Servidor(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, porta):
        super().__init__(("0.0.0.0", porta), Handler)


def iniciar(porta, log, permitidos):
    configurar(log, permitidos)
    srv = Servidor(porta)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


if __name__ == "__main__":       # standalone, for tests: PORTA=18097 python3 tools/jfweb.py [server URL]
    import sys
    p = int(os.environ.get("PORTA", "18097"))
    iniciar(p, print, os.environ.get("PERMITIDOS", "").split())
    if len(sys.argv) > 1:
        definir_alvo(sys.argv[1])
    print(f"jfweb em :{p} → {alvo()}")
    threading.Event().wait()
