#!/usr/bin/env python3
"""tvctl.py — remote control of the page open on the TV (every OpenRange page and app: www/lib/controle.js, loaded by
/lib/tv.js; Nuvio: its own copy), a debug tool for tests on the real device.

The page (www/nuvio/openrange/plataforma.js, www/lib/controle.js) waits for commands from the portal; only this PC
can queue them. With the PC browser open on the TV, `navctl.py quadro` shows what the TV shows (outside video mode).
  python3 tools/tvctl.py teclas 40 40 13 [--ms 600]    key presses (keyCodes), then the focused element
  python3 tools/tvctl.py js 'return document.title'    a JS function body run in the page (Nuvio: its frame; may return a Promise)
  python3 tools/tvctl.py recarregar                     reload the page
  python3 tools/tvctl.py ir /inicio/                     go to a URL (e.g. back to the launcher)
  --alvo NAME: only that page takes it (inicio, navegador, jellyfin, video, teste; jfweb = Jellyfin's web mode
  iframe, which takes nothing else). Without it, the page on top (the newest one to ask) takes it.
Results are printed as JSON. Don't print tokens: the page holds the Nuvio account's session.
"""
import json
import os
import sys
import urllib.request

PORTA = int(os.environ.get("PORTA_HTTP", "80"))
HOST = "nuviotv.apps.openrange.lan"


def pedir(metodo, caminho, corpo=None, espera=90):
    req = urllib.request.Request(f"http://127.0.0.1:{PORTA}{caminho}", method=metodo, headers={"Host": HOST},
                                 data=json.dumps(corpo).encode() if corpo is not None else None)
    try:
        with urllib.request.urlopen(req, timeout=espera + 10) as r:
            return json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        return json.loads(e.read() or b"null")


def main(args):
    if not args:
        sys.exit(__doc__)
    ms, espera, alvo = 600, 90, ""
    if "--alvo" in args:
        i = args.index("--alvo"); alvo = args[i + 1]; del args[i:i + 2]
    if "--ms" in args:
        i = args.index("--ms"); ms = int(args[i + 1]); del args[i:i + 2]
    if "--espera" in args:
        i = args.index("--espera"); espera = int(args[i + 1]); del args[i:i + 2]
    if args[0] == "teclas":
        cmd = {"teclas": [int(k) for k in args[1:]], "ms": ms}
    elif args[0] == "js":
        cmd = {"js": " ".join(args[1:])}
    elif args[0] == "recarregar":
        cmd = {"recarregar": True}
    elif args[0] == "ir" and len(args) > 1:
        cmd = {"ir": args[1]}
    else:
        sys.exit(__doc__)
    if alvo:
        cmd["alvo"] = alvo
    fila = pedir("POST", "/openrange/controle", cmd)
    if not fila or "id" not in fila:
        sys.exit(f"não enfileirou: {fila}")
    if fila.get("tv_esperando_ha_s") is None or fila["tv_esperando_ha_s"] > 60:
        print(f"(a TV não pediu comandos há {fila.get('tv_esperando_ha_s')} s; páginas vistas: {fila.get('paginas')})", file=sys.stderr)
    r = pedir("GET", f"/openrange/controle/resultado?id={fila['id']}&espera={espera}", espera=espera)
    print(json.dumps(r.get("resultado", r) if isinstance(r, dict) else r, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main(sys.argv[1:])
