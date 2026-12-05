#!/usr/bin/env python3
"""repos.py — OpenRange app repositories: apps for the TV published in a GitHub repository.

A repository lists its apps in `openrange-apps.json` at its root (format: docs/apps-repo.md). The control panel adds
one by URL (https://github.com/<owner>/<repo>, optionally /tree/<branch>); this PC downloads the repository's tarball
from GitHub, checks the manifest, unpacks it into apps-repos/<slug>/ and lists its apps in config/apps-proprios.json
(with "repo": <slug>, so updating or removing the repository updates or removes them; the user's choices — section,
hidden, order, TV home screen — are kept on update).

Every install records the commit it came from (the tarball's pax "comment", or Nuvio's release tag) in
config/repos.json, which tools/atualizacoes.py compares with GitHub. An update keeps the version it replaces in
apps-repos/.anterior-<slug>/ (with .openrange-instalacao.json: its registry entry and manifest), and `restaurar`
swaps the two back (rollback; doing it again redoes the update). Names starting with "." are never served.

Apps that live in the repository are served by tools/portal.py at http://<slug>.apps.openrange.lan/<folder>/: one
origin per repository (our DNS answers *.apps.openrange.lan with this PC), so a third-party app can't read the
localStorage of our own apps (Jellyfin tokens) nor of another repository's apps. /lib/ (tv.js, fonts) and /relatorio
work on those hosts too. The official Nuvio TV repository is special: its release build is installed (tools/nuvio.py).

  python3 tools/repos.py adicionar <url>   |   atualizar <slug>   |   restaurar <slug>   |   remover <slug>   |   listar
OPENRANGE_REPOS_BASE=http://127.0.0.1:PORT → tarballs from there instead of codeload.github.com (simulation gate).
"""
import io
import json
import os
import re
import shutil
import sys
import tarfile
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path, PurePosixPath

sys.path.insert(0, str(Path(__file__).resolve().parent))
import config  # noqa: E402

RAIZ = Path(__file__).resolve().parent.parent
PASTA = RAIZ / "apps-repos"
REGISTRO = RAIZ / "config" / "repos.json"
APPS = RAIZ / "config" / "apps-proprios.json"
ICONES = RAIZ / "config" / "icones"
DOMINIO = config.DOMINIO_APPS
MANIFESTO = "openrange-apps.json"
INSTALACAO = ".openrange-instalacao.json"     # inside each installed folder: {"registro": {...}, "manifesto": {...}}
BASE = os.environ.get("OPENRANGE_REPOS_BASE", "https://codeload.github.com")
MAX_TARBALL = 60 * 1024 * 1024
MAX_EXTRAIDO = 200 * 1024 * 1024
MAX_ARQUIVOS = 8000
MAX_APPS = 50
MAX_ICONE = 300 * 1024
ID_MIN = 990001
TIPOS_ICONE = {".png": "png", ".jpg": "jpg", ".jpeg": "jpg", ".webp": "webp", ".svg": "svg"}
RE_COR = re.compile(r"^#[0-9a-fA-F]{6}$")
RE_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")
RE_PARTE = re.compile(r"^[A-Za-z0-9._-]{1,100}$")
_trava = threading.Lock()


class Erro(Exception):
    """A problem the user can fix (bad URL, bad manifest, download failed): the message goes to the panel."""


# --- URL and names ---------------------------------------------------------------------------------------
def analisar_url(url):
    """'https://github.com/o/r[.git][/tree/<ref>]' or 'o/r' → (owner, repo, ref or '')."""
    u = str(url or "").strip()
    u = re.sub(r"^(https?://)?(www\.)?github\.com/", "", u, flags=re.I).strip("/")
    partes = u.split("/")
    if len(partes) < 2:
        raise Erro("endereço do GitHub inválido: use https://github.com/<dono>/<repositório>")
    dono, repo = partes[0], re.sub(r"\.git$", "", partes[1])
    ref = ""
    if len(partes) >= 4 and partes[2] == "tree":
        ref = "/".join(partes[3:])
    elif len(partes) > 2:
        raise Erro("endereço do GitHub inválido: só o repositório (ou …/tree/<branch>)")
    if not RE_PARTE.match(dono) or not RE_PARTE.match(repo) or (ref and not re.match(r"^[A-Za-z0-9._/-]{1,100}$", ref)):
        raise Erro("endereço do GitHub inválido")
    return dono, repo, ref


def fazer_slug(dono, repo):
    """DNS label for the repository's host: lowercase letters, digits and '-', at most 63."""
    s = re.sub(r"[^a-z0-9]+", "-", f"{dono}-{repo}".lower()).strip("-")
    return s[:63].strip("-") or "repo"


def host_do_repo(slug):
    return f"{slug}.{DOMINIO}"


# --- download and unpack ---------------------------------------------------------------------------------
def baixar(dono, repo, ref):
    url = f"{BASE}/{dono}/{repo}/tar.gz/{ref or 'HEAD'}"
    req = urllib.request.Request(url, headers={"User-Agent": "OpenRange"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            dados = r.read(MAX_TARBALL + 1)
    except urllib.error.HTTPError as e:
        raise Erro(f"o GitHub respondeu {e.code} para {dono}/{repo}" + (f" ({ref})" if ref else "") +
                   (": repositório não existe ou é privado" if e.code == 404 else "")) from None
    except (urllib.error.URLError, OSError) as e:
        raise Erro(f"não consegui baixar {dono}/{repo}: {getattr(e, 'reason', e)}") from None
    if len(dados) > MAX_TARBALL:
        raise Erro(f"repositório grande demais (mais de {MAX_TARBALL // 1024 // 1024} MB)")
    return dados


def extrair(dados, destino):
    """Unpacks a GitHub tarball (one top folder, dropped) into destino. Regular files and folders only: no links,
    nothing outside destino, size and count limits. Returns the commit SHA GitHub puts in the pax header ('' if none)."""
    try:
        t = tarfile.open(fileobj=io.BytesIO(dados), mode="r:gz")
    except (tarfile.TarError, OSError, EOFError):
        raise Erro("o download não é um .tar.gz válido") from None
    total = n = 0
    with t:
        for m in t:
            partes = PurePosixPath(m.name).parts[1:]
            if not partes or m.isdir():
                continue
            if not m.isfile():
                continue                                        # links, devices: ignored
            if any(p in ("..", "") or p.startswith("/") for p in partes):
                raise Erro("o pacote tem caminhos inválidos")
            n += 1
            total += m.size
            if n > MAX_ARQUIVOS or total > MAX_EXTRAIDO:
                raise Erro("repositório grande demais para instalar")
            alvo = destino.joinpath(*partes)
            alvo.parent.mkdir(parents=True, exist_ok=True)
            f = t.extractfile(m)
            with open(alvo, "wb") as saida:
                shutil.copyfileobj(f, saida)
        commit = str(t.pax_headers.get("comment", ""))
    return commit if re.match(r"^[0-9a-f]{40}$", commit) else ""


def _relativo(raiz, caminho, oque):
    c = str(caminho or "").strip().strip("/")
    if not c or c.startswith(".") or "\\" in c or any(p in ("..", ".") for p in c.split("/")):
        raise Erro(f"{oque}: caminho inválido ({caminho!r})")
    alvo = (raiz / c).resolve()
    if not alvo.is_relative_to(raiz.resolve()) or not alvo.exists():
        raise Erro(f"{oque}: {c} não existe no repositório")
    return c, alvo


def ler_manifesto(raiz):
    """Validated manifest: {name, apps: [{id, name, description, folder|url, icon, color, section}]}."""
    arq = raiz / MANIFESTO
    if not arq.is_file():
        raise Erro(f"o repositório não tem {MANIFESTO} na raiz (veja docs/apps-repo.md)")
    try:
        m = json.loads(arq.read_text(encoding="utf-8"))
    except (ValueError, UnicodeDecodeError) as e:
        raise Erro(f"{MANIFESTO} inválido: {e}") from None
    if not isinstance(m, dict) or not isinstance(m.get("apps"), list) or not m["apps"]:
        raise Erro(f"{MANIFESTO}: falta a lista \"apps\"")
    if len(m["apps"]) > MAX_APPS:
        raise Erro(f"{MANIFESTO}: no máximo {MAX_APPS} apps")
    apps, ids = [], set()
    for i, a in enumerate(m["apps"]):
        if not isinstance(a, dict):
            raise Erro(f"app {i + 1}: inválido")
        aid = str(a.get("id", "")).strip()
        if not RE_ID.match(aid) or aid in ids:
            raise Erro(f"app {i + 1}: \"id\" precisa ser único, minúsculas/dígitos/-, até 40 ({aid!r})")
        ids.add(aid)
        nome = str(a.get("name", "")).strip()
        if not 1 <= len(nome) <= 60:
            raise Erro(f"app {aid}: \"name\" de 1 a 60 caracteres")
        app = {"id": aid, "name": nome, "description": str(a.get("description", "")).strip()[:300]}
        if a.get("folder"):
            pasta, alvo = _relativo(raiz, a["folder"], f"app {aid}")
            if not (alvo / "index.html").is_file():
                raise Erro(f"app {aid}: {pasta}/index.html não existe")
            app["folder"] = pasta
        elif re.match(r"^https?://\S+$", str(a.get("url", ""))):
            app["url"] = str(a["url"])
        else:
            raise Erro(f"app {aid}: precisa de \"folder\" (pasta no repositório) ou \"url\" (http/https)")
        if a.get("icon"):
            icone, alvo = _relativo(raiz, a["icon"], f"app {aid}: icon")
            if alvo.suffix.lower() not in TIPOS_ICONE or alvo.stat().st_size > MAX_ICONE:
                raise Erro(f"app {aid}: ícone precisa ser PNG/JPEG/WebP/SVG até {MAX_ICONE // 1024} KB")
            app["icon"] = icone
        cor = str(a.get("color") or "")
        if cor and not RE_COR.match(cor):
            raise Erro(f"app {aid}: \"color\" precisa ser #rrggbb")
        app["color"] = cor or "#444c56"
        secao = str(a.get("section", "")).strip()[:40]
        if secao:
            app["section"] = secao
        apps.append(app)
    return {"name": str(m.get("name", "")).strip()[:60], "apps": apps}


# --- registry and the apps list ----------------------------------------------------------------------------
def _ler_json(arq, padrao):
    try:
        return json.loads(arq.read_text())
    except (OSError, ValueError):
        return padrao


def _gravar_json(arq, dados):
    arq.parent.mkdir(parents=True, exist_ok=True)
    tmp = arq.with_suffix(f".{os.getpid()}.tmp")
    tmp.write_text(json.dumps(dados, ensure_ascii=False, indent=2) + "\n")
    tmp.replace(arq)


def _icone_de(app_id):
    for ext in set(TIPOS_ICONE.values()):
        p = ICONES / f"{app_id}.{ext}"
        if p.is_file():
            return p
    return None


def _mesclar(slug, manifesto, raiz):
    """Puts the repository's apps in apps-proprios.json. Returns (added, updated, removed) counts."""
    dados = _ler_json(APPS, {"apps": []})
    lista = dados.setdefault("apps", [])
    meus = {a.get("app"): a for a in lista if a.get("repo") == slug}
    ids = {a.get("id") for a in lista if isinstance(a.get("id"), int)}
    proximo = max(ids | {ID_MIN - 1}) + 1
    novos = atualizados = 0
    vistos = set()
    for m in manifesto["apps"]:
        if "folder" in m:
            url = f"http://{host_do_repo(slug)}/" + ("" if m["folder"] == "." else m["folder"] + "/")
        else:
            url = m["url"]
        a = meus.get(m["id"])
        if a is None:
            a = {"id": proximo, "repo": slug, "app": m["id"], "inicio": False}
            if m.get("section"):
                a["secao"] = m["section"]
            proximo += 1
            lista.append(a)
            novos += 1
        else:
            atualizados += 1
        a.update({"name": m["name"], "url": url, "description": m["description"], "cor": m["color"]})
        vistos.add(m["id"])
        velho = _icone_de(a["id"])
        if m.get("icon"):
            orig = raiz / m["icon"]
            ext = TIPOS_ICONE[orig.suffix.lower()]
            if velho and velho.suffix != "." + ext:
                velho.unlink()
            ICONES.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(orig, ICONES / f"{a['id']}.{ext}")
        elif velho:
            velho.unlink()
    removidos = [a for a in lista if a.get("repo") == slug and a.get("app") not in vistos]
    for a in removidos:
        lista.remove(a)
        p = _icone_de(a.get("id"))
        if p:
            p.unlink()
    _gravar_json(APPS, dados)
    return novos, atualizados, len(removidos)


def registros():
    return _ler_json(REGISTRO, {"repos": []}).get("repos", [])


def registro(slug):
    return next((r for r in registros() if r.get("slug") == slug), None)


def _registrar(r):
    reg = _ler_json(REGISTRO, {"repos": []})
    lista = reg.get("repos", [])
    i = next((i for i, x in enumerate(lista) if x.get("slug") == r["slug"]), None)
    if i is None:
        lista.append(r)
    else:
        lista[i] = r
    reg["repos"] = lista
    _gravar_json(REGISTRO, reg)


def anotar(slug, **campos):
    """Adds fields to a registry entry (tools/atualizacoes.py: the commit a legacy install is known to be at)."""
    with _trava:
        r = registro(slug)
        if r:
            r.update(campos)
            _registrar(r)


def versao_de(r):
    """Short label of an installed version: release tag, or commit (+ its date), or the install date."""
    if not r:
        return ""
    if r.get("versao"):
        return str(r["versao"])
    if r.get("commit"):
        data = str(r.get("data_commit") or "")
        return r["commit"][:7] + (f" de {data[8:10]}/{data[5:7]}/{data[:4]}" if len(data) >= 10 else "")
    return "instalada em " + time.strftime("%d/%m/%Y", time.localtime(r.get("atualizado") or 0))


def chave_de(r):
    """What identifies an installed version for the update check: release tag or commit SHA ('' = unknown)."""
    return str((r or {}).get("versao") or (r or {}).get("commit") or "")


def _pasta_anterior(slug):
    return PASTA / f".anterior-{slug}"


def anterior(slug):
    """Registry entry of the version kept for rollback, or None."""
    if not re.match(r"^[a-z0-9-]{1,63}$", slug or "") or not (_pasta_anterior(slug) / INSTALACAO).is_file():
        return None
    return _ler_json(_pasta_anterior(slug) / INSTALACAO, {}).get("registro")


def listar():
    reg = registros()
    apps = _ler_json(APPS, {"apps": []}).get("apps", [])
    for r in reg:
        r["apps"] = [{"id": a["id"], "name": a.get("name"), "oculto": bool(a.get("oculto"))} for a in apps if a.get("repo") == r["slug"]]
        r["versao_rotulo"] = versao_de(r)
        ant = anterior(r["slug"])
        r["anterior"] = {"versao": versao_de(ant), "atualizado": ant.get("atualizado")} if ant else None
    return {"repos": reg, "dominio": DOMINIO}


def instalar_pasta(slug, tmp, manifesto, reg):
    """Call with _trava held and the new version unpacked in tmp (inside PASTA). Swaps it in; the installed version
    is kept as the previous one (rollback) unless it is the same version. Lists the apps and records reg.
    Returns (added, updated, removed) counts."""
    final, ant = PASTA / slug, _pasta_anterior(slug)
    _gravar_json(tmp / INSTALACAO, {"registro": reg, "manifesto": manifesto})
    if final.exists():
        velho = _ler_json(final / INSTALACAO, {}).get("registro") or registro(slug)
        if velho and chave_de(velho) and chave_de(velho) == chave_de(reg):
            lixo = PASTA / f".{slug}-velho"                        # same version again: nothing to roll back to
            shutil.rmtree(lixo, ignore_errors=True)
            final.rename(lixo)
            shutil.rmtree(lixo, ignore_errors=True)
        else:
            if velho and not (final / INSTALACAO).is_file():       # installed before rollback existed
                _gravar_json(final / INSTALACAO, {"registro": velho})
            shutil.rmtree(ant, ignore_errors=True)
            final.rename(ant)
    tmp.rename(final)
    contas = _mesclar(slug, manifesto, final)
    _registrar(reg)
    return contas


def adicionar(url, log=print):
    dono, repo, ref = analisar_url(url)
    if f"{dono}/{repo}".lower() == "nuviomedia/nuviotvsmart":      # official Nuvio TV: its release build (tools/nuvio.py)
        import nuvio
        return nuvio.instalar(log)
    slug = fazer_slug(dono, repo)
    dados = baixar(dono, repo, ref)
    with _trava:
        PASTA.mkdir(parents=True, exist_ok=True)
        tmp = Path(tempfile.mkdtemp(prefix=f".{slug}-", dir=PASTA))
        try:
            commit = extrair(dados, tmp)
            manifesto = ler_manifesto(tmp)
            velho = registro(slug) or {}
            reg = {"slug": slug, "url": f"https://github.com/{dono}/{repo}" + (f"/tree/{ref}" if ref else ""),
                   "nome": manifesto["name"] or f"{dono}/{repo}", "atualizado": int(time.time())}
            if commit:
                reg["commit"] = commit
                if velho.get("commit") == commit and velho.get("data_commit"):
                    reg["data_commit"] = velho["data_commit"]
            n, at, rem = instalar_pasta(slug, tmp, manifesto, reg)
        except BaseException:
            shutil.rmtree(tmp, ignore_errors=True)
            raise
    log(f"repos: {slug} instalado ({versao_de(reg)}; {n} novos, {at} atualizados, {rem} removidos)")
    return {"slug": slug, "versao": versao_de(reg), "novos": n, "atualizados": at, "removidos": rem}


def atualizar(slug, log=print):
    r = next((x for x in _ler_json(REGISTRO, {"repos": []}).get("repos", []) if x.get("slug") == slug), None)
    if not r:
        raise Erro("repositório não encontrado")
    return adicionar(r["url"], log)


def restaurar(slug, log=print):
    """Rollback: the version kept by the last update comes back and the current one becomes the kept one."""
    with _trava:
        final, ant = PASTA / slug, _pasta_anterior(slug)
        if not registro(slug):
            raise Erro("repositório não encontrado")
        if not anterior(slug) or not final.is_dir():
            raise Erro("não há versão anterior guardada deste repositório")
        info = _ler_json(ant / INSTALACAO, {})
        reg = dict(info["registro"], slug=slug)
        manifesto = info.get("manifesto")
        if not manifesto:                                          # kept from an install older than rollback
            if slug == "nuviotv":
                import nuvio
                manifesto = nuvio.manifesto(reg.get("versao", "?"))
            else:
                manifesto = ler_manifesto(ant)
        atual = _ler_json(final / INSTALACAO, {}).get("registro") or registro(slug)
        if not (final / INSTALACAO).is_file():
            _gravar_json(final / INSTALACAO, {"registro": atual})
        troca = PASTA / f".troca-{slug}"
        shutil.rmtree(troca, ignore_errors=True)
        final.rename(troca)
        ant.rename(final)
        troca.rename(ant)
        n, at, rem = _mesclar(slug, manifesto, final)
        _registrar(reg)
    log(f"repos: {slug} restaurado para {versao_de(reg)} (desfeita: {versao_de(atual)})")
    return {"slug": slug, "versao": versao_de(reg), "desfeita": versao_de(atual), "chave_desfeita": chave_de(atual),
            "novos": n, "atualizados": at, "removidos": rem}


def remover(slug, log=print):
    with _trava:
        reg = _ler_json(REGISTRO, {"repos": []})
        if not any(r.get("slug") == slug for r in reg.get("repos", [])):
            raise Erro("repositório não encontrado")
        reg["repos"] = [r for r in reg["repos"] if r.get("slug") != slug]
        _gravar_json(REGISTRO, reg)
        dados = _ler_json(APPS, {"apps": []})
        fora = [a for a in dados.get("apps", []) if a.get("repo") == slug]
        dados["apps"] = [a for a in dados.get("apps", []) if a.get("repo") != slug]
        _gravar_json(APPS, dados)
        for a in fora:
            p = _icone_de(a.get("id"))
            if p:
                p.unlink()
        if re.match(r"^[a-z0-9-]{1,63}$", slug):
            shutil.rmtree(PASTA / slug, ignore_errors=True)
            shutil.rmtree(_pasta_anterior(slug), ignore_errors=True)
    log(f"repos: {slug} removido ({len(fora)} apps)")
    return {"removidos": len(fora)}


# --- serving -------------------------------------------------------------------------------------------------
# OpenRange's own files laid over a downloaded app (they win): Nuvio TV's platform layer (tools/nuvio.py)
SOBREPOSICOES = {"nuviotv": RAIZ / "www" / "nuvio"}


def _dentro(raiz, caminho):
    raiz = raiz.resolve()
    alvo = (raiz / caminho.lstrip("/")).resolve()
    if not alvo.is_relative_to(raiz) or any(p.startswith(".") for p in alvo.relative_to(raiz).parts):
        return None
    if alvo.is_dir():
        alvo = alvo / "index.html"
    return alvo if alvo.is_file() else None


def sobreposto(alvo):
    """True for a file of an OpenRange overlay (portal.py fills {PC_IP}/{FUSO_MIN} in its .html)."""
    return any(alvo.is_relative_to(p.resolve()) for p in SOBREPOSICOES.values())


def arquivo(host, caminho):
    """File for GET http://<slug>.apps.openrange.lan<caminho>, or None. Folders → index.html."""
    host = (host or "").lower()
    if not host.endswith("." + DOMINIO):
        return None
    slug = host[: -len(DOMINIO) - 1]
    if not re.match(r"^[a-z0-9-]{1,63}$", slug):
        return None
    if not (PASTA / slug).is_dir():
        return None
    if slug in SOBREPOSICOES:
        alvo = _dentro(SOBREPOSICOES[slug], caminho)
        if alvo:
            return alvo
    return _dentro(PASTA / slug, caminho)


def main(args):
    try:
        if args[:1] == ["adicionar"] and len(args) == 2:
            print(adicionar(args[1]))
        elif args[:1] == ["atualizar"] and len(args) == 2:
            print(atualizar(args[1]))
        elif args[:1] == ["restaurar"] and len(args) == 2:
            print(restaurar(args[1]))
        elif args[:1] == ["remover"] and len(args) == 2:
            print(remover(args[1]))
        elif args[:1] == ["listar"]:
            print(json.dumps(listar(), ensure_ascii=False, indent=2))
        else:
            print(__doc__)
            return 2
    except Erro as e:
        print(f"ERRO: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
