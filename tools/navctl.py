#!/usr/bin/env python3
"""navctl.py — drive the PC browser (tools/navegador.py) from this PC, for development and tests on the real sites.
  python3 tools/navctl.py abrir crunchyroll          open a site (starts Firefox if needed)
  python3 tools/navctl.py ir https://…               load a URL in the browser
  python3 tools/navctl.py teclas baixo dir ok        D-pad keys (cima baixo esq dir ok voltar), then the state
  python3 tools/navctl.py texto 'frieren' [--enviar] type into the focused field
  python3 tools/navctl.py js 'return document.title' a JS function body in the page (top frame; --quadro N)
  python3 tools/navctl.py quadro /tmp/x.jpg          save the current frame the TV would get
  python3 tools/navctl.py estado                      the page's state
PORTA_HTTP picks the portal (default 80). Don't print tokens: the page holds the user's site sessions."""
import json
import os
import sys
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import navegador  # noqa: E402

PORTA = int(os.environ.get("PORTA_HTTP", "80"))


def pedir(metodo, caminho, corpo=None, espera=60):
    req = urllib.request.Request(f"http://127.0.0.1:{PORTA}{caminho}", method=metodo,
                                 data=json.dumps(corpo).encode() if corpo is not None else None)
    try:
        with urllib.request.urlopen(req, timeout=espera + 10) as r:
            dados = r.read()
            return dados if caminho.startswith("/api/nav/quadro") else json.loads(dados or b"null")
    except urllib.error.HTTPError as e:
        return json.loads(e.read() or b"null")


def comando(cmd, espera=15):
    s = navegador.segredo()
    r = pedir("POST", "/api/nav/comando", dict(cmd, s=s))
    if not r or "id" not in r:
        sys.exit(f"não enfileirou: {r}")
    return pedir("GET", f"/api/nav/resultado?id={r['id']}&espera={espera}&s={s}", espera=espera)


def main(a):
    if not a:
        sys.exit(__doc__)
    if a[0] == "abrir":
        print(json.dumps(pedir("GET", f"/api/nav/abrir?site={a[1]}", espera=300), ensure_ascii=False))
    elif a[0] == "ir":
        print(json.dumps(comando({"tipo": "abrir", "url": a[1]}), ensure_ascii=False))
    elif a[0] == "teclas":
        for t in a[1:]:
            comando({"tipo": "tecla", "tecla": t})
            time.sleep(0.25)
        print(json.dumps(pedir("GET", "/api/nav/estado?espera=0"), ensure_ascii=False, indent=1))
    elif a[0] == "texto":
        print(json.dumps(comando({"tipo": "texto", "texto": a[1], "enviar": "--enviar" in a}), ensure_ascii=False))
    elif a[0] == "js":
        q = 0
        if "--quadro" in a:
            i = a.index("--quadro"); q = int(a[i + 1]); del a[i:i + 2]
        print(json.dumps(comando({"tipo": "js", "codigo": " ".join(a[1:]), "quadro": q}, 30), ensure_ascii=False, indent=1))
    elif a[0] == "quadro":
        Path(a[1]).write_bytes(pedir("GET", "/api/nav/quadro?espera=0.5"))
        print(a[1])
    elif a[0] == "estado":
        print(json.dumps(pedir("GET", "/api/nav/estado?espera=0"), ensure_ascii=False, indent=1))
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main(sys.argv[1:])
