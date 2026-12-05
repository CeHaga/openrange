#!/usr/bin/env python3
"""painel.py (gate) — control panel API + page, against a throwaway copy of the project.

Copies tools/ and config/ to a temp dir (www/ and certs/ are symlinked), sets the "TV" to 127.0.0.1 and high ports,
starts portal.py there (OFFLINE, embedded DNS on a high port) and drives /painel/api/*; then runs painel-ui.js
(jsdom) against the same server. Nothing in the real config/ is touched. Prints "painel ok" at the end; any
problem is an "ERRO" line.
"""
import base64
import http.server
import io
import hashlib
import json
import zipfile
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[2]
PORTAS = {"dns": 15354, "http": 18081, "https": 18444, "celular": 18091, "jfweb": 18095, "github": 18099}
BASE = f"http://127.0.0.1:{PORTAS['celular']}"
erros = []


def erro(msg):
    erros.append(msg)
    print("ERRO", msg)


def pedir(metodo, rota, corpo=None, cabecalhos=None, bruto=False, base=None):
    h = {"X-OpenRange": "1"}
    if corpo is not None:
        h["Content-Type"] = "application/json"
    h.update(cabecalhos or {})
    dados = json.dumps(corpo).encode() if corpo is not None else None
    req = urllib.request.Request((base or BASE) + rota, data=dados, method=metodo, headers={k: v for k, v in h.items() if v is not None})
    try:
        with urllib.request.urlopen(req, timeout=70) as r:
            status, corpo_r, hdr = r.status, r.read(), r.headers
    except urllib.error.HTTPError as e:
        status, corpo_r, hdr = e.code, e.read(), e.headers
    if bruto:
        return status, corpo_r, hdr
    try:
        return status, json.loads(corpo_r or b"{}")
    except ValueError:
        return status, {"_bruto": corpo_r[:200]}


def checar(cond, msg):
    if not cond:
        erro(msg)
    return cond


def preparar(tmp):
    shutil.copytree(RAIZ / "tools", tmp / "tools", ignore=shutil.ignore_patterns("__pycache__", "sim"))
    (tmp / "www").symlink_to(RAIZ / "www")
    (tmp / "config").mkdir()
    proprios = json.loads((RAIZ / "config" / "apps-proprios.json").read_text())   # without this PC's repository apps
    proprios["apps"] = [a for a in proprios.get("apps", []) if not a.get("repo")]
    (tmp / "config" / "apps-proprios.json").write_text(json.dumps(proprios, ensure_ascii=False, indent=2))
    if (RAIZ / "certs" / "cert.pem").is_file():
        (tmp / "certs").symlink_to(RAIZ / "certs")
    else:
        (tmp / "certs").mkdir()
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=openrange-teste",
                        "-keyout", str(tmp / "certs" / "key.pem"), "-out", str(tmp / "certs" / "cert.pem")],
                       capture_output=True, check=True)
    cfg = {"rede": {"tv_ip": "127.0.0.1", "pc_ip": "auto", "interface": "auto", "gateway": "auto", "zona_firewall": "auto"},
           "redirects": ["api-portal-v3.netrange.com", "ver.netrange.com"], "dns": {"embutido": True, "upstreams": ["1.1.1.1", "8.8.8.8"]},
           "portas": PORTAS, "launcher": {"favoritos": [55], "substituir_loja": True}, "logs": {"max_mb": 5, "manter": 3}}
    (tmp / "config" / "openrange.json").write_text(json.dumps(cfg, indent=2))
    (tmp / "cache").mkdir()
    catalogo = {"apps": [{"id": 55, "name": "Deezer", "url": "https://x/55"}, {"id": 829, "name": "YouTube", "url": "https://x/829", "description": "Vídeos " * 40},
                         {"id": 870, "name": "Pluto TV", "url": "https://x/870"}, {"id": 39, "name": "Buceadores TV", "url": "https://x/39"}]}
    (tmp / "cache" / "catalogo.json").write_text(json.dumps(catalogo))


# fake codeload.github.com: /<owner>/<repo>/tar.gz/<ref> → a tarball built from TARBALLS[(owner, repo)] = {path: bytes}
TARBALLS = {}
# commit of each fake repository: (sha, ISO date) → tarball pax "comment" + /repos/<o>/<r>/commits/<ref> (tools/atualizacoes.py)
COMMITS = {}
# fake api.github.com for tools/nuvio.py: /repos/NuvioMedia/NuvioTVSmart/releases/latest → NUVIO["release"], /dl/<file> → NUVIO["wgt"]
NUVIO = {}


def tarball(arquivos, topo="repo-HEAD", commit=None):
    b = io.BytesIO()
    with tarfile.open(fileobj=b, mode="w:gz", format=tarfile.PAX_FORMAT, pax_headers={"comment": commit} if commit else None) as t:
        for nome, dados in arquivos.items():
            info = tarfile.TarInfo(f"{topo}/{nome}")
            if dados is None:                                 # a symlink pointing out of the repository
                info.type, info.linkname = tarfile.SYMTYPE, "/etc/passwd"
                t.addfile(info)
                continue
            info.size = len(dados)
            t.addfile(info, io.BytesIO(dados))
    return b.getvalue()


class GitHubFalso(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        partes = self.path.strip("/").split("/")
        if self.path == "/repos/NuvioMedia/NuvioTVSmart/releases/latest" and "release" in NUVIO:
            return self._enviar(json.dumps(NUVIO["release"]).encode(), "application/json")
        if self.path.startswith("/dl/") and "wgt" in NUVIO:
            return self._enviar(NUVIO["wgt"], "application/octet-stream")
        if len(partes) == 5 and partes[0] == "repos" and partes[3] == "commits" and tuple(partes[1:3]) in COMMITS:
            sha, data = COMMITS[tuple(partes[1:3])]
            return self._enviar(json.dumps({"sha": sha, "commit": {"committer": {"date": data}}}).encode(), "application/json")
        arqs = TARBALLS.get(tuple(partes[:2])) if len(partes) >= 4 and partes[2] == "tar.gz" else None
        if arqs is None:
            self.send_response(404)
            self.end_headers()
            return
        self._enviar(tarball(arqs, commit=(COMMITS.get(tuple(partes[:2])) or [None])[0]), "application/x-gzip")

    def _enviar(self, corpo, tipo):
        self.send_response(200)
        self.send_header("Content-Type", tipo)
        self.send_header("Content-Length", str(len(corpo)))
        self.end_headers()
        self.wfile.write(corpo)


def main():
    tmp = Path(tempfile.mkdtemp(prefix="openrange-painel-"))
    proc = None
    gh = http.server.ThreadingHTTPServer(("127.0.0.1", PORTAS["github"]), GitHubFalso)
    threading.Thread(target=gh.serve_forever, daemon=True).start()
    try:
        preparar(tmp)
        env = {k: v for k, v in os.environ.items() if k != "INVOCATION_ID"}
        env.update(OFFLINE="1", DNS="1", DNS_PORTA=str(PORTAS["dns"]), DNS_ENDERECO="127.0.0.1", PORTA_HTTP=str(PORTAS["http"]),
                   PORTA_HTTPS=str(PORTAS["https"]), PORTA_CELULAR=str(PORTAS["celular"]), PORTA_JFWEB=str(PORTAS["jfweb"]), PYTHONDONTWRITEBYTECODE="1",
                   OPENRANGE_REPOS_BASE=f"http://127.0.0.1:{PORTAS['github']}", OPENRANGE_NUVIO_API=f"http://127.0.0.1:{PORTAS['github']}",
                   OPENRANGE_GITHUB_API=f"http://127.0.0.1:{PORTAS['github']}", OPENRANGE_ATUALIZACOES_ESPERA="0.3")
        saida = open(tmp / "portal.out", "w")
        proc = subprocess.Popen([sys.executable, str(tmp / "tools" / "portal.py")], cwd=tmp, env=env, stdout=saida, stderr=subprocess.STDOUT)
        for _ in range(50):
            time.sleep(0.2)
            try:
                if pedir("GET", "/painel/")[0] in (200, 404):
                    break
            except OSError:
                continue
        else:
            erro("portal de teste não subiu: " + (tmp / "portal.out").read_text()[-500:])
            return
        testes_api(tmp)
        ui = subprocess.run(["node", str(RAIZ / "tools" / "sim" / "painel-ui.js"), BASE], capture_output=True, text=True, timeout=120)
        print(ui.stdout.rstrip())
        if ui.returncode or "ERRO" in ui.stdout or ui.stderr.strip():
            erro("painel-ui.js: " + (ui.stderr.strip()[-600:] or "falhou"))
    finally:
        if proc:
            proc.terminate()
            proc.wait(timeout=10)
        gh.shutdown()
        shutil.rmtree(tmp, ignore_errors=True)
    if erros:
        sys.exit(1)
    print("painel ok")


def testes_api(tmp):
    # --- access control
    checar(pedir("GET", "/painel/api/estado", cabecalhos={"X-OpenRange": None})[0] == 403, "sem X-OpenRange devia dar 403")
    checar(pedir("GET", "/painel/api/estado", cabecalhos={"Host": "malvado.example:18091"})[0] == 403, "Host estranho devia dar 403 (DNS rebinding)")
    st, _, hdr = pedir("OPTIONS", "/painel/api/config", bruto=True, cabecalhos={"Access-Control-Request-Method": "POST", "Origin": "http://malvado.example"})
    checar(st == 403 and not hdr.get("Access-Control-Allow-Origin"), f"preflight do painel devia ser recusado (status {st})")
    req = urllib.request.Request(BASE + "/painel/api/config", data=b'{"redirects":[]}', method="POST", headers={"X-OpenRange": "1", "Content-Type": "text/plain"})
    try:
        urllib.request.urlopen(req, timeout=5)
        erro("POST text/plain devia ser recusado")
    except urllib.error.HTTPError as e:
        checar(e.code == 415, f"POST text/plain → {e.code}, esperado 415")
    sys.path.insert(0, str(tmp / "tools"))
    import painel                                   # the copy in tmp (its config.ARQ is the temp config)
    painel.CTX["pc_ip"] = "192.168.15.69"
    checar(painel.permitido("192.168.15.50", "192.168.15.69:8090", "1"), "outro aparelho da LAN devia ser recusado")
    checar(painel.permitido("192.168.15.69", "192.168.15.69:8090", "1") is None, "o próprio PC pelo IP da LAN devia passar")
    checar(painel.permitido("::1", "[::1]:8090", "1") is None, "localhost IPv6 devia passar")
    checar(painel.permitido("127.0.0.1", "openrange.attacker.com", "1"), "rebinding (Host de fora) devia ser recusado")

    # --- status (the test client is the "TV": it is 127.0.0.1)
    pedir("GET", "/inicio/")
    st, e = pedir("GET", "/painel/api/estado")
    checar(st == 200 and e.get("tv_ip") == "127.0.0.1" and e.get("modo") == "manual", f"estado: {st} {str(e)[:200]}")
    checar(e.get("tv", {}).get("inicio"), "estado: o pedido de /inicio/ da 'TV' não foi visto")
    checar(e.get("reiniciar") is False, "estado: reiniciar devia começar false")
    st, d = pedir("POST", "/painel/api/teste-dns")
    red = [r for r in d.get("resultados", []) if r["nome"] != "example.com"]
    checar(st == 200 and red and all(r["ok"] for r in red), f"teste-dns: {d}")
    ex = [r for r in d.get("resultados", []) if r["nome"] == "example.com"]
    if ex and not ex[0]["ok"]:
        print("  aviso: example.com não resolveu pelo DNS de teste (sem internet?)")
    st, e = pedir("GET", "/painel/api/estado")
    checar(e.get("tv", {}).get("dns"), "estado: a consulta DNS de 127.0.0.1 não foi registrada")
    print(f"## estado ok · teste-dns: {', '.join(r['nome'] + '→' + r['resposta'] for r in d['resultados'])}")

    # --- config
    st, d = pedir("POST", "/painel/api/config", {"redirects": ["ver.netrange.com", "www.netflix.com"]})
    checar(st == 400 and "Netflix" in d.get("erro", ""), f"config: netflix devia ser recusada ({st} {d})")
    st, d = pedir("POST", "/painel/api/config", {"rede": {"tv_ip": "999.1.1.1"}})
    checar(st == 400, "config: IP 999.1.1.1 devia ser recusado")
    st, d = pedir("POST", "/painel/api/config", {"redirects": ["api-portal-v3.netrange.com", "ver.netrange.com", "Exemplo.COM."],
                                                 "dns": {"upstreams": ["9.9.9.9"]}, "logs": {"max_mb": 7}})
    salvo = json.loads((tmp / "config" / "openrange.json").read_text())
    checar(st == 200 and d.get("reiniciar") is False and salvo["redirects"][-1] == "exemplo.com" and salvo["dns"]["upstreams"] == ["9.9.9.9"]
           and salvo["logs"]["max_mb"] == 7 and salvo["portas"] == PORTAS, f"config: salvar ({st} {d}) → {salvo}")
    st, d = pedir("POST", "/painel/api/config", {"rede": {"tv_ip": "127.0.0.2"}})
    checar(st == 200 and d.get("reiniciar") is True, "config: trocar o IP da TV devia pedir reinício")
    pedir("POST", "/painel/api/config", {"rede": {"tv_ip": "127.0.0.1"}, "redirects": ["api-portal-v3.netrange.com", "ver.netrange.com"]})
    checar(pedir("GET", "/painel/api/estado")[1].get("reiniciar") is False, "config: voltar o IP devia tirar o aviso de reinício")
    checar(pedir("POST", "/painel/api/reiniciar")[0] == 409, "reiniciar no modo manual devia dar 409")
    print("## config ok (netflix recusada, IP inválido recusado, reinício pendente detectado)")

    # --- own apps
    st, d = pedir("GET", "/painel/api/apps")
    lista = d.get("apps", [])
    checar(st == 200 and len(lista) >= 3, f"apps: {st}")
    novo = {"name": "Rádio", "url": "http://{PC_IP}/radio/", "description": "teste", "cor": "#123abc", "secao": "Música", "inicio": False}
    st, d = pedir("POST", "/painel/api/apps", {"apps": lista + [dict(novo, url="ftp://x")]})
    checar(st == 400 and "endereço" in d.get("erro", ""), f"apps: url ftp devia ser recusada ({st} {d})")
    st, d = pedir("POST", "/painel/api/apps", {"apps": [novo] + lista})
    ids = [a["id"] for a in d.get("apps", [])]
    checar(st == 200 and ids[0] == max(a["id"] for a in lista) + 1 and ids[1:] == [a["id"] for a in lista], f"apps: id novo/ordem {ids}")
    nid = ids[0]
    arquivo = json.loads((tmp / "config" / "apps-proprios.json").read_text())
    checar("_leia" in arquivo and arquivo["apps"][0]["secao"] == "Música" and "icone_proprio" not in arquivo["apps"][0], "apps: arquivo salvo errado")
    png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")
    st, d = pedir("POST", f"/painel/api/apps/{nid}/icone", {"tipo": "image/png", "dados": base64.b64encode(png).decode()})
    checar(st == 200 and d["apps"][0]["icone_proprio"], f"ícone: upload ({st})")
    st, corpo, hdr = pedir("GET", f"/icones/portals/v3/prod/app/{nid}/type019-192x250/default/192x250.jpg", bruto=True)
    checar(st == 200 and corpo == png and hdr.get("Content-Type") == "image/png", f"ícone próprio não servido ({st} {hdr.get('Content-Type')})")
    st, d = pedir("POST", f"/painel/api/apps/{nid}/icone", {"tipo": "image/svg+xml", "dados": base64.b64encode(b"<svg onload='x()'/>").decode()})
    checar(st == 400, "ícone: SVG com script devia ser recusado")
    st, ini = pedir("GET", "/api/inicio")
    meu = [a for a in ini.get("proprios", []) if a["id"] == nid]
    checar(meu and meu[0]["secao"] == "Música" and "?v=" in meu[0]["icone"] and meu[0]["url"] == "http://127.0.0.1/radio/", f"/api/inicio: {meu}")
    checar(all(a.get("secao") for a in ini.get("proprios", [])), "/api/inicio: app sem seção")
    st, d = pedir("POST", "/painel/api/apps", {"apps": lista})
    checar(st == 200 and not list((tmp / "config" / "icones").glob(f"{nid}.*")), "apps: remover devia apagar o ícone próprio")
    print(f"## apps ok (novo id {nid}, ícone próprio servido, seção no /api/inicio, remoção limpa o ícone)")

    testes_repos(tmp, painel)

    # --- store favorites
    st, d = pedir("GET", "/painel/api/catalogo?q=you")
    checar(st == 200 and [a["name"] for a in d["resultados"]] == ["YouTube"] and d["favoritos"][0]["name"] == "Deezer", f"catálogo: {d}")
    checar(len(d["resultados"][0]["description"]) <= 71, "catálogo: descrição longa devia ser cortada em 70")
    checar(pedir("POST", "/painel/api/favoritos", {"favoritos": [990002]})[0] == 400, "favoritos: id nosso devia ser recusado")
    st, d = pedir("POST", "/painel/api/favoritos", {"favoritos": [829, 55, 829]})
    checar(st == 200 and json.loads((tmp / "config" / "openrange.json").read_text())["launcher"]["favoritos"] == [829, 55], "favoritos: salvar")
    st, ini = pedir("GET", "/api/inicio")
    checar([a["name"] for a in ini["favoritos"]] == ["YouTube", "Deezer"], f"/api/inicio favoritos: {ini.get('favoritos')}")
    print("## loja ok (busca, favoritos na ordem, sem repetidos)")

    # --- logs, neighbours, diagnosis
    st, d = pedir("GET", "/painel/api/logs?arquivo=portal")
    checar(st == 200 and "painel" in d.get("texto", "") and d["fim"] > 0, "logs: portal.log vazio")
    st, d2 = pedir("GET", f"/painel/api/logs?arquivo=portal&desde={d['fim']}")
    checar(st == 200 and "/painel/api/logs" in d2["texto"] and d2["fim"] > d["fim"], f"logs: incremental ({d2.get('texto', '')[:120]!r})")
    checar(pedir("GET", "/painel/api/logs?arquivo=../../etc/passwd")[0] == 400, "logs: arquivo arbitrário devia ser recusado")
    checar(painel.mascarar("https://x/jellyfin/" + "eyJpIjoidWkrMlZWM0UzVU9odnlzWk56ak5xQT09IiwiZSI6") == "https://x/jellyfin/eyJp…ZSI6", "mascarar: token base64")
    st, d = pedir("GET", "/painel/api/vizinhos")
    checar(st == 200 and isinstance(d.get("vizinhos"), list), "vizinhos")
    st, d = pedir("POST", "/painel/api/diagnostico")
    checar(st == 200 and "saúde" in d.get("saida", ""), f"diagnóstico: {str(d)[:200]}")
    print(f"## logs/vizinhos/diagnóstico ok ({len(d['saida'].splitlines())} linhas de saúde)")



def pedir_host(host, caminho):
    """GET on the test portal's HTTP port with another Host header (repository apps are routed by host)."""
    req = urllib.request.Request(f"http://127.0.0.1:{PORTAS['http']}{caminho}", headers={"Host": host})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.status, r.read(), r.headers
    except urllib.error.HTTPError as e:
        return e.code, e.read(), e.headers


def esperar_atu(cond, base=None, s=15):
    """GET atualizacoes (panel, or the TV's /api/atualizacoes with base=TV) until cond(state)."""
    d = {}
    for _ in range(s * 10):
        st, d = pedir("GET", "/api/atualizacoes" if base else "/painel/api/atualizacoes", base=base)
        if st == 200 and cond(d):
            return d
        time.sleep(0.1)
    return d


def testes_repos(tmp, painel):
    d = esperar_atu(lambda d: d.get("verificado"))
    checar(d.get("verificado") and not d.get("disponiveis") and d.get("intervalo_h") == 24 and not d.get("mostrar"),
           f"atualizações: a verificação ao subir o portal não rodou ({d})")
    COMMITS[("Teste", "apps")] = ("a" * 40, "2020-01-01T00:00:00Z")
    manifesto = {"name": "Apps de teste", "apps": [
        {"id": "relogio", "name": "Relógio", "description": "um relógio", "folder": "apps/relogio", "icon": "apps/relogio/icone.png",
         "color": "#336699", "section": "Extras"},
        {"id": "site", "name": "Site", "url": "https://example.com/tv/"}]}
    png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")
    TARBALLS[("Teste", "apps")] = {"openrange-apps.json": json.dumps(manifesto).encode(), "apps/relogio/index.html": b"<h1>relogio</h1>",
                                   "apps/relogio/app.js": b"var x = 1;", "apps/relogio/icone.png": png, "apps/relogio/.segredo": b"x",
                                   "link": None}
    TARBALLS[("teste", "ruim")] = {"openrange-apps.json": b'{"apps": [{"id": "X!", "name": "a", "folder": "a"}]}'}
    TARBALLS[("teste", "vazio")] = {"README.md": b"nada"}
    checar(pedir("POST", "/painel/api/repos", {"url": "https://gitlab.com/a"})[0] == 400, "repos: URL que não é do GitHub devia ser recusada")
    st, d = pedir("POST", "/painel/api/repos", {"url": "https://github.com/teste/naoexiste"})
    checar(st == 400 and "404" in d.get("erro", ""), f"repos: repositório inexistente ({st} {d})")
    st, d = pedir("POST", "/painel/api/repos", {"url": "teste/vazio"})
    checar(st == 400 and "openrange-apps.json" in d.get("erro", ""), f"repos: sem manifesto ({st} {d})")
    st, d = pedir("POST", "/painel/api/repos", {"url": "https://github.com/teste/ruim"})
    checar(st == 400 and "id" in d.get("erro", ""), f"repos: manifesto inválido ({st} {d})")
    st, d = pedir("POST", "/painel/api/repos", {"url": "https://github.com/Teste/apps.git"})
    meus = [a for a in d.get("apps", []) if a.get("repo") == "teste-apps"]
    checar(st == 200 and len(meus) == 2 and d["ultimo"]["novos"] == 2, f"repos: instalar ({st} {str(d)[:300]})")
    rel = next((a for a in meus if a["app"] == "relogio"), {})
    checar(rel.get("url") == "http://teste-apps.apps.openrange.lan/apps/relogio/" and rel.get("secao") == "Extras" and rel.get("icone_proprio"),
           f"repos: app da pasta ({rel})")
    checar(not (tmp / "apps-repos" / "teste-apps" / "link").exists(), "repos: link simbólico do pacote devia ser ignorado")
    st, corpo, hdr = pedir_host("teste-apps.apps.openrange.lan", "/apps/relogio/")
    checar(st == 200 and corpo == b"<h1>relogio</h1>" and "text/html" in hdr.get("Content-Type", ""), f"repos: app servido no host do repo ({st})")
    checar(pedir_host("teste-apps.apps.openrange.lan", "/lib/tv.js")[0] == 200, "repos: /lib/tv.js no host do repo")
    for ruim in ("/../../config/openrange.json", "/apps/relogio/.segredo", "/painel/api/estado", "/api/inicio"):
        checar(pedir_host("teste-apps.apps.openrange.lan", ruim)[0] == 404, f"repos: {ruim} devia dar 404 no host do repo")
    checar(pedir_host("outro.apps.openrange.lan", "/apps/relogio/")[0] == 404, "repos: host de outro repositório não vê estes arquivos")
    ip = painel._consulta_dns("teste-apps.apps.openrange.lan", "127.0.0.1", PORTAS["dns"])
    checar(ip and ip != "0.0.0.0", f"repos: DNS devia responder *.apps.openrange.lan com o PC ({ip!r})")
    # hidden + custom section survive an update; an app gone from the manifest goes away
    st, d = pedir("GET", "/painel/api/apps")
    lista = [dict(a, oculto=True, secao="Minha") if a.get("app") == "relogio" else a for a in d["apps"]]
    st, d = pedir("POST", "/painel/api/apps", {"apps": lista})
    checar(st == 200 and any(a.get("oculto") and a.get("repo") == "teste-apps" for a in d["apps"]), "repos: ocultar devia manter repo/oculto")
    st, ini = pedir("GET", "/api/inicio")
    checar(any(a["name"] == "Relógio" and a["oculto"] for a in ini["proprios"]), "/api/inicio: oculto não informado")
    manifesto["apps"] = manifesto["apps"][:1]
    manifesto["apps"][0]["name"] = "Relógio 2"
    TARBALLS[("Teste", "apps")]["openrange-apps.json"] = json.dumps(manifesto).encode()
    st, d = pedir("POST", "/painel/api/repos/teste-apps/atualizar")
    meus = [a for a in d.get("apps", []) if a.get("repo") == "teste-apps"]
    checar(st == 200 and len(meus) == 1 and meus[0]["name"] == "Relógio 2" and meus[0].get("oculto") and meus[0]["secao"] == "Minha"
           and d["ultimo"]["removidos"] == 1, f"repos: atualizar ({st} {meus})")
    checar(len(d.get("repos", [])) == 1 and d["repos"][0]["nome"] == "Apps de teste", f"repos: lista ({d.get('repos')})")
    r = d["repos"][0]
    checar(r.get("commit") == "a" * 40 and r["versao_rotulo"].startswith("aaaaaaa") and r.get("anterior") is None,
           f"repos: commit do tarball registrado; mesma versão de novo não guarda anterior ({r})")
    testes_atualizacoes(tmp, manifesto)
    st, d = pedir("POST", "/painel/api/repos/teste-apps/remover")
    checar(st == 200 and not any(a.get("repo") for a in d.get("apps", [])) and not (tmp / "apps-repos" / "teste-apps").exists()
           and not (tmp / "apps-repos" / ".anterior-teste-apps").exists() and not d.get("repos"), f"repos: remover ({st})")
    print("## repositórios ok (GitHub falso: instalar, host próprio, DNS, ocultar, atualizar mantendo escolhas, remover)")
    testes_nuvio(tmp)


def testes_atualizacoes(tmp, manifesto):
    """Update check (tools/atualizacoes.py), the banner's choices from the TV and the panel, install, undo, rollback."""
    TV = f"http://127.0.0.1:{PORTAS['http']}"                    # the test client is the TV (rede.tv_ip = 127.0.0.1)
    chave = ("Teste", "apps")

    def nova_versao(letra, data, nome):
        COMMITS[chave] = (letra * 40, data)
        manifesto["apps"][0]["name"] = nome
        TARBALLS[chave]["openrange-apps.json"] = json.dumps(manifesto).encode()
        pedir("POST", "/painel/api/atualizacoes/verificar")
        return esperar_atu(lambda d: d.get("verificado") and not d.get("verificando"))

    def app_relogio():
        return next((a for a in pedir("GET", "/painel/api/apps")[1]["apps"] if a.get("app") == "relogio"), {})

    def repo():
        return pedir("GET", "/painel/api/repos")[1]["repos"][0]

    d = nova_versao("b", "2030-01-01T00:00:00Z", "Relógio 3")
    p = (d.get("disponiveis") or [{}])[0]
    checar(p.get("slug") == "teste-apps" and p.get("chave") == "b" * 40 and p.get("atual", "").startswith("aaaaaaa")
           and p.get("nova", "").startswith("bbbbbbb de 01/01/2030") and d.get("mostrar"), f"atualizações: commit novo não achado ({d})")
    checar(repo().get("atualizacao", {}).get("chave") == "b" * 40, "atualizações: a lista de repositórios devia marcar a nova")
    checar(esperar_atu(lambda d: d.get("mostrar"), base=TV).get("mostrar"), "atualizações: /api/atualizacoes (TV) devia mostrar a faixa")
    # TV-side actions: header, no CORS
    checar(pedir("POST", "/api/atualizacoes/dispensar", {}, base=TV, cabecalhos={"X-OpenRange": None})[0] == 403,
           "atualizações: POST da TV sem X-OpenRange devia dar 403")
    st, _, hdr = pedir("OPTIONS", "/api/atualizacoes/instalar", bruto=True, base=TV,
                       cabecalhos={"Access-Control-Request-Method": "POST", "Origin": "http://teste-apps.apps.openrange.lan"})
    checar(st == 403 and not hdr.get("Access-Control-Allow-Origin"), f"atualizações: preflight de outra origem devia ser recusado ({st})")
    st, d = pedir("POST", "/api/atualizacoes/dispensar", {}, base=TV)
    checar(st == 200 and not d.get("mostrar") and len(d.get("disponiveis", [])) == 1, f"atualizações: Fechar ({st} {d})")
    d = nova_versao("c", "2030-02-01T00:00:00Z", "Relógio 4")
    checar(d.get("mostrar") and d["disponiveis"][0]["chave"] == "c" * 40, f"atualizações: versão mais nova que a fechada devia voltar ({d})")
    # install from the TV
    st, d = pedir("POST", "/api/atualizacoes/instalar", {}, base=TV)
    checar(st == 200 and (d.get("instalacao") or {}).get("total") == 1, f"atualizações: instalar ({st} {d})")
    d = esperar_atu(lambda d: d.get("instalacao") and not d["instalacao"]["ativa"], base=TV, s=30)
    ins = d.get("instalacao") or {}
    a, r = app_relogio(), repo()
    checar(len(ins.get("feitos", [])) == 1 and not ins.get("erros") and not d.get("disponiveis") and not d.get("mostrar")
           and a.get("name") == "Relógio 4" and a.get("oculto") and a.get("secao") == "Minha"
           and r["versao_rotulo"].startswith("ccccccc") and r["anterior"]["versao"].startswith("aaaaaaa"),
           f"atualizações: depois de instalar ({ins} · {a} · {r.get('versao_rotulo')} / {r.get('anterior')})")
    checar(pedir_host("teste-apps.apps.openrange.lan", "/.openrange-instalacao.json")[0] == 404, "repos: registro da instalação não pode ser servido")
    # undo from the TV: the previous version is back, the undone one doesn't bring the banner back
    st, d = pedir("POST", "/api/atualizacoes/desfazer", {}, base=TV)
    a, r = app_relogio(), repo()
    checar(st == 200 and len(d["instalacao"]["desfeitos"]) == 1 and a.get("name") == "Relógio 2" and a.get("oculto")
           and r["versao_rotulo"].startswith("aaaaaaa") and r["anterior"]["versao"].startswith("ccccccc")
           and len(d.get("disponiveis", [])) == 1 and not d.get("mostrar"), f"atualizações: desfazer ({st} {d} · {a.get('name')} · {r})")
    st, d = pedir("POST", "/api/atualizacoes/ok", {}, base=TV)
    checar(st == 200 and d.get("instalacao") is None, "atualizações: OK devia tirar o resultado")
    # rollback from the panel = redo here
    st, d = pedir("POST", "/painel/api/repos/teste-apps/restaurar")
    a = app_relogio()
    checar(st == 200 and d["ultimo"]["versao"].startswith("ccccccc") and a.get("name") == "Relógio 4"
           and d["repos"][0]["anterior"]["versao"].startswith("aaaaaaa") and not d["atualizacoes"]["disponiveis"],
           f"atualizações: restaurar pelo painel ({st} {d.get('ultimo')} {a} {d.get('atualizacoes')})")
    # "Lembrar amanhã"
    d = nova_versao("d", "2030-03-01T00:00:00Z", "Relógio 5")
    st, d = pedir("POST", "/painel/api/atualizacoes/adiar", {})
    checar(st == 200 and not d.get("mostrar") and d.get("adiado_ate", 0) > time.time() + 23 * 3600 and len(d["disponiveis"]) == 1,
           f"atualizações: Lembrar amanhã ({st} {d})")
    # interval
    st, _ = pedir("POST", "/painel/api/config", {"atualizacoes": {"intervalo_h": 6}})
    checar(st == 200 and pedir("GET", "/painel/api/atualizacoes")[1].get("intervalo_h") == 6
           and pedir("GET", "/painel/api/config")[1]["atualizacoes"]["intervalo_h"] == 6, "atualizações: intervalo de 6 h")
    checar(pedir("POST", "/painel/api/config", {"atualizacoes": {"intervalo_h": 0}})[0] == 400, "atualizações: intervalo 0 devia ser recusado")
    # an install from before commits were recorded: the commit's date against the install's date
    arq = tmp / "config" / "repos.json"
    reg = json.loads(arq.read_text())
    for r in reg["repos"]:
        r.pop("commit", None), r.pop("data_commit", None)
        r["atualizado"] = int(time.time())
    arq.write_text(json.dumps(reg))
    COMMITS[chave] = ("e" * 40, "2020-06-01T00:00:00Z")
    pedir("POST", "/painel/api/atualizacoes/verificar")
    d = esperar_atu(lambda d: not d.get("verificando"))
    checar(not d.get("disponiveis") and repo().get("commit") == "e" * 40, f"atualizações: instalação antiga com commit mais velho ({d} · {repo()})")
    # the launcher's "Opções" (green key): rollback, hide/show, store favorite; only the TV/PC with the header
    aid = app_relogio()["id"]
    st, m = pedir("GET", f"/api/apps/{aid}/opcoes", base=TV)
    acoes = [i["acao"] for i in m.get("itens", [])]
    checar(st == 200 and m.get("titulo") == "Relógio 4" and "restaurar" in acoes and "mostrar" in acoes and "verificar" in acoes
           and any(i["nome"].startswith("Restaurar versão aaaaaaa") for i in m["itens"]), f"opções: menu do app de repositório ({st} {m})")
    checar(pedir("POST", f"/api/apps/{aid}/opcoes/restaurar", {}, base=TV, cabecalhos={"X-OpenRange": None})[0] == 403, "opções: sem cabeçalho devia dar 403")
    checar(pedir("POST", f"/api/apps/{aid}/opcoes/atualizar", {}, base=TV)[0] == 409, "opções: ação fora do menu devia dar 409")
    st, d = pedir("POST", f"/api/apps/{aid}/opcoes/restaurar", {}, base=TV)
    checar(st == 200 and "restaurada" in d.get("msg", "") and app_relogio().get("name") == "Relógio 2", f"opções: restaurar pela TV ({st} {d})")
    st, d = pedir("POST", f"/api/apps/{aid}/opcoes/mostrar", {}, base=TV)
    checar(st == 200 and not app_relogio().get("oculto") and app_relogio().get("secao") == "Minha", f"opções: mostrar ({st} {d})")
    st, m = pedir("GET", "/api/apps/55/opcoes", base=TV)
    checar(st == 200 and [i["acao"] for i in m.get("itens", [])] == ["desfavoritar"], f"opções: favorito da loja ({st} {m})")
    st, d = pedir("POST", "/api/apps/55/opcoes/desfavoritar", {}, base=TV)
    checar(st == 200 and 55 not in json.loads((tmp / "config" / "openrange.json").read_text())["launcher"]["favoritos"], f"opções: tirar dos favoritos ({st} {d})")
    checar(pedir("GET", "/api/apps/123456/opcoes", base=TV)[0] == 404, "opções: app desconhecido devia dar 404")
    pedir("POST", "/painel/api/favoritos", {"favoritos": [55]})              # as the store tests below expect
    print("## opções do launcher ok (restaurar, mostrar, tirar favorito, 403/409/404)")
    print("## atualizações ok (ao subir, commit novo, Fechar, versão mais nova volta, instalar pela TV, desfazer, restaurar, Lembrar amanhã, intervalo)")


def testes_nuvio(tmp):
    """The official Nuvio TV: release package (.wgt) checked against GitHub's SHA-256, unpacked without the Tizen parts,
    served at nuviotv.apps.openrange.lan with OpenRange's platform layer (www/nuvio/) over it."""
    def wgt(bundle):
        b = io.BytesIO()
        with zipfile.ZipFile(b, "w") as z:
            for nome, dados in {"index.html": b"<h1>tizen</h1>", "config.xml": b"<widget/>", "main.js": b"tizen", "services/s.js": b"x",
                                "author-signature.xml": b"x", "app.bundle.js": bundle, "nuvio.env.js": b"window.ENV={}",
                                "css/bundle.css": b"body{}", "assets/libs/hls.min.js": b"/* real hls */", "icon.png": b"\x89PNG"}.items():
                z.writestr(nome, dados)
        return b.getvalue()

    def publicar(versao, pacote, digest=None):
        NUVIO["wgt"] = pacote
        NUVIO["release"] = {"tag_name": versao, "assets": [
            {"name": "NuvioTV-Tizen-x.zip", "browser_download_url": "http://127.0.0.1:1/errado"},
            {"name": f"NuvioTV-Tizen-{versao}.wgt", "browser_download_url": f"http://127.0.0.1:{PORTAS['github']}/dl/n.wgt",
             "digest": "sha256:" + (digest or hashlib.sha256(pacote).hexdigest())}]}

    host = "nuviotv.apps.openrange.lan"
    publicar("v9.1.0", wgt(b"var nuvio=1;"))
    st, d = pedir("POST", "/painel/api/repos", {"url": "https://github.com/NuvioMedia/NuvioTVSmart"})
    app = next((a for a in d.get("apps", []) if a.get("repo") == "nuviotv"), {})
    checar(st == 200 and app.get("url") == f"http://{host}/" and app.get("icone_proprio")
           and any(r.get("nome") == "Nuvio TV v9.1.0 (oficial)" for r in d.get("repos", [])), f"nuvio: instalar ({st} {str(d)[:300]})")
    pasta = tmp / "apps-repos" / "nuviotv"
    checar(not any((pasta / f).exists() for f in ("index.html", "config.xml", "main.js", "services", "author-signature.xml")),
           "nuvio: partes do Tizen deviam ficar de fora")
    st, corpo, hdr = pedir_host(host, "/")
    checar(st == 200 and b'src="app.html"' in corpo and b"1920px" in corpo, f"nuvio: moldura 1920x1080 do OpenRange ({st} {corpo[:120]!r})")
    st, corpo, hdr = pedir_host(host, "/app.html")
    checar(st == 200 and b"openrange/plataforma.js" in corpo and b"{PC_IP}" not in corpo and b"{FUSO_MIN}" not in corpo
           and b"app.bundle.js" in corpo, f"nuvio: app.html do OpenRange com IP/fuso ({st} {corpo[:120]!r})")
    checar(pedir_host(host, "/app.bundle.js")[1] == b"var nuvio=1;", "nuvio: arquivos do pacote servidos")
    st, corpo, _ = pedir_host(host, "/assets/libs/hls.min.js")
    checar(st == 200 and b"OpenRange" in corpo, "nuvio: hls.js do OpenRange por cima do original")
    checar(pedir_host(host, "/openrange/plataforma.js")[0] == 200 and pedir_host(host, "/config.xml")[0] == 404, "nuvio: camada/plataforma")
    publicar("v9.2.0", wgt(b"var nuvio=2;"), digest="0" * 64)
    pedir("POST", "/painel/api/atualizacoes/verificar")
    d = esperar_atu(lambda d: not d.get("verificando") and any(x["slug"] == "nuviotv" for x in d.get("disponiveis", [])))
    checar(any(x["slug"] == "nuviotv" and x["nova"] == "v9.2.0" and x["atual"] == "v9.1.0" for x in d.get("disponiveis", [])),
           f"nuvio: release novo devia aparecer como atualização ({d.get('disponiveis')})")
    st, d = pedir("POST", "/painel/api/repos/nuviotv/atualizar")
    checar(st == 400 and "SHA-256" in d.get("erro", "") and pedir_host(host, "/app.bundle.js")[1] == b"var nuvio=1;",
           f"nuvio: pacote com SHA-256 errado devia ser recusado sem tocar no instalado ({st} {d})")
    publicar("v9.2.0", wgt(b"var nuvio=2;"))
    st, d = pedir("POST", "/painel/api/repos/nuviotv/atualizar")
    checar(st == 200 and pedir_host(host, "/app.bundle.js")[1] == b"var nuvio=2;" and (pasta / "openrange-versao.txt").read_text().strip() == "v9.2.0"
           and sum(1 for a in d.get("apps", []) if a.get("repo") == "nuviotv") == 1, f"nuvio: atualizar ({st})")
    st, d = pedir("POST", "/painel/api/repos/nuviotv/restaurar")
    checar(st == 200 and pedir_host(host, "/app.bundle.js")[1] == b"var nuvio=1;" and (pasta / "openrange-versao.txt").read_text().strip() == "v9.1.0"
           and any(r.get("nome") == "Nuvio TV v9.1.0 (oficial)" and r["anterior"]["versao"] == "v9.2.0" for r in d.get("repos", [])),
           f"nuvio: voltar para a versão anterior ({st} {str(d.get('repos'))[:300]})")
    st, d = pedir("POST", "/painel/api/repos/nuviotv/restaurar")
    checar(st == 200 and pedir_host(host, "/app.bundle.js")[1] == b"var nuvio=2;", "nuvio: restaurar de novo refaz a atualização")
    st, d = pedir("POST", "/painel/api/repos/nuviotv/remover")
    checar(st == 200 and not pasta.exists() and not any(a.get("repo") for a in d.get("apps", [])), f"nuvio: remover ({st})")
    print("## Nuvio TV ok (release .wgt com SHA-256, sem partes Tizen, camada OpenRange por cima, atualizar, remover)")


if __name__ == "__main__":
    main()
