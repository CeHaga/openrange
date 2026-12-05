#!/usr/bin/env python3
"""controle.py — the PC's remote control of the TV's pages (tools/portal.py controle(), www/lib/controle.js,
tools/tvctl.py), part of rodar.sh. Calls the portal's handler directly (no sockets) with fake TV pages waiting:
a command for no one in particular goes to the page on top (the newest to ask), never to an older wait left on a dead
connection nor to an iframe that only takes its own (Jellyfin's web mode, "jfweb"); a command with --alvo goes to
that page; results come back; only this PC queues commands. Prints "ERRO ..." on failure and ends with "controle ok".
"""
import json
import os
import sys
import threading
import time
from pathlib import Path

os.environ["OPENRANGE_SO_LER"] = "1"
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import portal  # noqa: E402

portal.log = lambda msg: None
erros = 0


def ok(c, msg):
    global erros
    if not c:
        erros += 1
    print(("  ok  " if c else "  ERRO ") + msg)


def pedir(metodo, caminho, corpo=b"", ip="192.168.15.70"):
    h = portal.Handler.__new__(portal.Handler)
    h.path, h.client_address, h.headers = caminho, (ip, 1234), {}
    saida = {"s": None, "corpo": b""}

    def responder(status, corpo=b"", ctype="", origem="", location="", cache="", **k):
        saida.update(s=status, corpo=corpo)
    h.responder = responder
    h.send_response = lambda s: saida.update(s=s)
    h.send_header = lambda *a: None
    h.end_headers = lambda: None
    h.controle(metodo, caminho.split("?")[0], corpo)
    try:
        saida["json"] = json.loads(saida["corpo"] or b"null")
    except ValueError:
        saida["json"] = None
    return saida


def esperando(quem, so=False):
    """A TV page's long poll, in a thread: .r gets the answer (200 + command, or 204)."""
    t = threading.Thread(target=lambda: setattr(t, "r", pedir("GET", f"/openrange/controle?quem={quem}" + ("&so=1" if so else ""))),
                         daemon=True)
    t.r = None
    t.start()
    time.sleep(0.1)
    return t


def enfileirar(cmd):
    return pedir("POST", "/openrange/controle", json.dumps(cmd).encode(), ip="127.0.0.1")["json"]


velha = esperando("inicio")                 # the launcher's wait, left when the TV opened the browser page
topo = esperando("navegador")
iframe = esperando("jfweb", so=True)
time.sleep(0.2)
ok(velha.r and velha.r["s"] == 204, "a espera da página anterior termina quando outra página pede (204)")
f = enfileirar({"js": "return 1"})
time.sleep(0.2)
ok(topo.r and topo.r["s"] == 200 and topo.r["json"].get("id") == f["id"] and iframe.r is None,
   f"comando sem alvo vai para a página de cima, não para o iframe ({topo.r and topo.r['json']})")
ok(set(f.get("paginas", [])) >= {"navegador", "jfweb"}, f"o PC vê quais páginas pediram ({f.get('paginas')})")
f2 = enfileirar({"js": "return 2", "alvo": "jfweb"})
time.sleep(0.2)
ok(iframe.r and iframe.r["s"] == 200 and iframe.r["json"].get("alvo") == "jfweb", "--alvo jfweb: o iframe do modo web pega o seu")
r = pedir("POST", "/openrange/controle/resultado", json.dumps({"id": f2["id"], "resultado": [2]}).encode())
ok(r["s"] == 200, "a TV devolve o resultado (text/plain com JSON)")
r = pedir("GET", f"/openrange/controle/resultado?id={f2['id']}&espera=2", ip="127.0.0.1")
ok(r["s"] == 200 and r["json"].get("resultado") == [2], f"o PC lê o resultado ({r['json']})")
r = pedir("POST", "/openrange/controle", b'{"js":"return 1"}', ip="192.168.15.70")
ok(r["s"] == 403, "só este PC enfileira comandos (da rede: 403)")
alvo_ausente = enfileirar({"js": "return 3", "alvo": "video"})
outra = esperando("navegador")
time.sleep(0.3)
ok(outra.is_alive() and outra.r is None, "comando para outra página não é pego pela de cima")
portal._controle["fila"].clear()
with portal._controle["cond"]:
    portal._controle["topo"] += 1               # let the waiting thread go
    portal._controle["geracao"]["navegador"] += 1
    portal._controle["cond"].notify_all()
print("ERRO: %d falha(s)" % erros if erros else "controle ok")
sys.exit(1 if erros else 0)
