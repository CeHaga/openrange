#!/usr/bin/env python3
"""atualizacoes.py — automatic update check for the apps installed from GitHub repositories (tools/repos.py, nuvio.py).

When the portal starts (after ESPERA_INICIAL seconds) and then every `atualizacoes.intervalo_h` hours of
config/openrange.json (default 24, set in the control panel), every repository in config/repos.json is compared with
GitHub:
  - Nuvio TV: the latest release's tag vs the installed version;
  - other repositories: the latest commit of the branch (or HEAD) in the GitHub API vs the commit the installed tarball
    came from (repos.py records it; for an install older than that, the commit date vs the install date, and a commit
    that isn't newer becomes the recorded one).
Found updates show as a banner at the top of the TV launcher (www/inicio/, through /api/atualizacoes on portal.py) and
of the control panel (/painel/api/atualizacoes). The state is shared, so a choice on one hides the banner on both:
  instalar   updates every repository with an update (repos.atualizar), in a background thread; the result stays on
             the banner until "ok", or "desfazer", which restores the versions kept by the update (repos.restaurar);
  adiar      hides the banner for ADIAR_S (24 h): "Lembrar amanhã";
  dispensar  hides it until a newer version than the ones listed shows up: "Fechar".
An update stays listed (badge in the panel's repository list) while it isn't installed, also after "Fechar" or a
rollback (a rollback dismisses the version it undid, so the banner doesn't come back for it).

State: config/atualizacoes.json (last check, updates found, the user's choices); the install's progress is in memory.
OPENRANGE_GITHUB_API=http://127.0.0.1:PORT → GitHub API from there (simulation gate; Nuvio uses OPENRANGE_NUVIO_API).
OPENRANGE_ATUALIZACOES_ESPERA=<s> → delay of the start-up check (default 20 s).

  python3 tools/atualizacoes.py verificar     one check now, printing the result
"""
import datetime
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import config  # noqa: E402
import nuvio  # noqa: E402
import repos  # noqa: E402

ARQ = repos.RAIZ / "config" / "atualizacoes.json"
API = os.environ.get("OPENRANGE_GITHUB_API", "https://api.github.com")
ESPERA_INICIAL = float(os.environ.get("OPENRANGE_ATUALIZACOES_ESPERA", "20"))
ADIAR_S = 24 * 3600
INTERVALO_PADRAO = 24
INTERVALO_MIN, INTERVALO_MAX = 1, 24 * 30

_trava = threading.Lock()
_acordar = threading.Event()
_estado = None                     # persisted part, loaded on first use
_vivo = {"verificando": False, "instalacao": None, "log": print}


# --- persisted state -----------------------------------------------------------------------------------------
def _carregar():
    global _estado
    if _estado is None:
        try:
            d = json.loads(ARQ.read_text())
        except (OSError, ValueError):
            d = {}
        _estado = {"verificado": int(d.get("verificado") or 0), "erro": str(d.get("erro") or ""),
                   "disponiveis": d.get("disponiveis") if isinstance(d.get("disponiveis"), dict) else {},
                   "dispensado": d.get("dispensado") if isinstance(d.get("dispensado"), dict) else {},
                   "adiado_ate": int(d.get("adiado_ate") or 0)}
    return _estado


def _salvar():
    repos._gravar_json(ARQ, _estado)


def intervalo_h():
    try:
        v = int((config.carregar(regerar_antigos=False).get("atualizacoes") or {}).get("intervalo_h", INTERVALO_PADRAO))
    except (SystemExit, TypeError, ValueError):
        return INTERVALO_PADRAO
    return min(max(v, INTERVALO_MIN), INTERVALO_MAX)


def intervalo_mudou():
    """The panel saved a new interval: the scheduler recomputes its next check."""
    _acordar.set()


# --- the check -------------------------------------------------------------------------------------------------
def _api(caminho):
    req = urllib.request.Request(API + caminho, headers={"User-Agent": "OpenRange", "Accept": "application/vnd.github+json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        if e.code in (403, 429):
            raise repos.Erro("o GitHub limitou as consultas (60 por hora sem conta); tento de novo na próxima verificação") from None
        raise repos.Erro(f"o GitHub respondeu {e.code}" + (" (repositório não existe mais ou ficou privado)" if e.code == 404 else "")) from None
    except (urllib.error.URLError, OSError, ValueError) as e:
        raise repos.Erro(f"sem resposta do GitHub: {getattr(e, 'reason', e)}") from None


def _data(iso):
    return datetime.datetime.fromisoformat(str(iso).replace("Z", "+00:00")).timestamp()


def checar_repo(r):
    """{atual, nova, chave} if GitHub has a newer version than the installed one, else None. Raises repos.Erro."""
    if r.get("slug") == nuvio.SLUG:
        versao = nuvio.ultimo_release()[0]
        return None if versao == r.get("versao") else {"atual": repos.versao_de(r), "nova": versao, "chave": versao}
    dono, repo, ref = repos.analisar_url(r.get("url"))
    c = _api(f"/repos/{dono}/{repo}/commits/{ref or 'HEAD'}")
    try:
        sha, data = str(c["sha"]), str(c["commit"]["committer"]["date"])
    except (KeyError, TypeError):
        raise repos.Erro("resposta inesperada do GitHub") from None
    if r.get("commit"):
        if sha == r["commit"]:
            if not r.get("data_commit"):
                repos.anotar(r["slug"], data_commit=data)
            return None
    elif _data(data) <= (r.get("atualizado") or 0):              # legacy install: it has at least this commit
        repos.anotar(r["slug"], commit=sha, data_commit=data)
        return None
    return {"atual": repos.versao_de(r), "nova": repos.versao_de({"commit": sha, "data_commit": data}), "chave": sha}


def _marcar_verificando():
    with _trava:
        if _vivo["verificando"]:
            return False
        _vivo["verificando"] = True
        return True


def verificar(log=None, marcado=False):
    """Checks every repository now (one check at a time). Returns the public state."""
    log = log or _vivo["log"]
    if not marcado and not _marcar_verificando():
        return estado()
    try:
        achados, erros = {}, []
        for r in repos.registros():
            try:
                novo = checar_repo(r)
            except repos.Erro as e:
                erros.append(f"{r.get('nome') or r.get('slug')}: {e}")
                continue
            if novo:
                achados[r["slug"]] = dict(novo, slug=r["slug"], nome=_nome(r))
        with _trava:
            st = _carregar()
            st.update(verificado=int(time.time()), disponiveis=achados, erro="; ".join(erros)[:500])
            for slug in list(st["dispensado"]):                     # dismissals of repositories that are gone
                if not repos.registro(slug):
                    del st["dispensado"][slug]
            _salvar()
        log(f"atualizações: {len(achados)} disponível(is)" + (f" ({', '.join(a['nome'] + ' ' + a['nova'] for a in achados.values())})" if achados else "")
            + (f"; ERRO {'; '.join(erros)}" if erros else ""))
    finally:
        _vivo["verificando"] = False
    return estado()


def _nome(r):
    return "Nuvio TV" if r.get("slug") == nuvio.SLUG else (r.get("nome") or r.get("slug"))


# --- public state ----------------------------------------------------------------------------------------------
def _pendentes(st):
    """Updates found by the last check that are still not installed (an install or rollback since then counts)."""
    res = []
    for slug, d in st["disponiveis"].items():
        r = repos.registro(slug)
        if r and repos.chave_de(r) != d.get("chave"):
            res.append(dict(d, atual=repos.versao_de(r)))
    return res


def estado():
    with _trava:
        st = _carregar()
        pend = _pendentes(st)
        agora = time.time()
        novas = [d for d in pend if st["dispensado"].get(d["slug"]) != d["chave"]]
        return {"verificado": st["verificado"], "verificando": _vivo["verificando"], "erro": st["erro"],
                "intervalo_h": intervalo_h(), "proxima": st["verificado"] + intervalo_h() * 3600 if st["verificado"] else 0,
                "disponiveis": pend, "adiado_ate": st["adiado_ate"] if st["adiado_ate"] > agora else 0,
                "mostrar": bool(novas) and agora >= st["adiado_ate"], "instalacao": _vivo["instalacao"], "agora": int(agora)}


# --- the user's choices ----------------------------------------------------------------------------------------
def adiar():
    with _trava:
        _carregar()["adiado_ate"] = int(time.time() + ADIAR_S)
        _salvar()
    return estado()


def dispensar():
    with _trava:
        st = _carregar()
        for d in _pendentes(st):
            st["dispensado"][d["slug"]] = d["chave"]
        _salvar()
    return estado()


def instalar(slugs=None, log=None):
    """Installs the pending updates (or just `slugs`) in a background thread. Returns (status, state)."""
    log = log or _vivo["log"]
    with _trava:
        ins = _vivo["instalacao"]
        if ins and ins.get("ativa"):
            return 409, dict(estado_sem_trava(), erro_acao="já estou instalando")
        alvo = [d for d in _pendentes(_carregar()) if not slugs or d["slug"] in slugs]
        if not alvo:
            return 409, dict(estado_sem_trava(), erro_acao="nenhuma atualização pendente")
        _vivo["instalacao"] = {"ativa": True, "inicio": int(time.time()), "total": len(alvo), "atual": alvo[0]["nome"],
                               "feitos": [], "erros": [], "desfeitos": []}
    threading.Thread(target=_instalar, args=(alvo, log), daemon=True).start()
    return 200, estado()


def estado_sem_trava():
    st = _carregar()
    return {"disponiveis": _pendentes(st), "instalacao": _vivo["instalacao"]}


def _instalar(alvo, log):
    ins = _vivo["instalacao"]
    for d in alvo:
        ins["atual"] = d["nome"]
        try:
            r = repos.atualizar(d["slug"], log)
            ins["feitos"].append({"slug": d["slug"], "nome": d["nome"], "versao": r.get("versao") or d["nova"],
                                  "anterior": d["atual"]})
        except Exception as e:                                   # one failure must not stop the others
            msg = str(e) if isinstance(e, repos.Erro) else f"{type(e).__name__}: {e}"
            ins["erros"].append({"slug": d["slug"], "nome": d["nome"], "erro": msg})
            log(f"atualizações: ERRO ao atualizar {d['slug']}: {msg}")
    ins.update(ativa=False, atual="", fim=int(time.time()))
    log(f"atualizações: instaladas {len(ins['feitos'])}, falharam {len(ins['erros'])}")


def restaurar(slug, log=None):
    """Rollback of one repository (repos.restaurar); the version undone is dismissed so the banner stays away."""
    r = repos.restaurar(slug, log or _vivo["log"])
    with _trava:
        st = _carregar()
        if r.get("chave_desfeita"):         # the last check's entry (if it was this version) is pending again, quietly
            st["dispensado"][slug] = r["chave_desfeita"]
        _salvar()
    return r


def desfazer(log=None):
    """Restores what the last install from the banner updated."""
    with _trava:
        ins = _vivo["instalacao"]
        if not ins or ins.get("ativa") or not ins.get("feitos"):
            return 409, dict(estado_sem_trava(), erro_acao="nada para desfazer")
        feitos, ins["feitos"] = ins["feitos"], []
    for f in feitos:
        try:
            restaurar(f["slug"], log)
            ins["desfeitos"].append(f)
        except Exception as e:
            msg = str(e) if isinstance(e, repos.Erro) else f"{type(e).__name__}: {e}"
            ins["erros"].append({"slug": f["slug"], "nome": f["nome"], "erro": f"não voltou: {msg}"})
    return 200, estado()


def ok():
    """The user saw the install's result: the banner goes away."""
    with _trava:
        if _vivo["instalacao"] and not _vivo["instalacao"].get("ativa"):
            _vivo["instalacao"] = None
    return estado()


def acao(nome, dados=None, log=None):
    """(status, state) for POST <base>/atualizacoes/<nome>, from the panel or the TV."""
    if nome == "verificar":
        if _marcar_verificando():
            threading.Thread(target=verificar, args=(log, True), daemon=True).start()
        return 200, estado()
    if nome == "instalar":
        slugs = (dados or {}).get("slugs")
        return instalar([str(s) for s in slugs] if isinstance(slugs, list) else None, log)
    if nome == "desfazer":
        return desfazer(log)
    fn = {"adiar": adiar, "dispensar": dispensar, "ok": ok}.get(nome)
    return (200, fn()) if fn else (404, {"erro": "ação desconhecida"})


# --- scheduler -------------------------------------------------------------------------------------------------
def iniciar(log=print):
    """portal.py: a check ESPERA_INICIAL s after start-up, then every intervalo_h hours."""
    _vivo["log"] = log

    def laco():
        time.sleep(ESPERA_INICIAL)
        while True:
            try:
                verificar(log)
            except Exception as e:                               # the loop must survive anything
                log(f"atualizações: ERRO na verificação: {e!r}")
            while True:
                falta = _carregar()["verificado"] + intervalo_h() * 3600 - time.time()
                if falta <= 0:
                    break
                if _acordar.wait(min(falta, 600)):            # wakes up for a new interval; 10 min caps a PC suspend
                    _acordar.clear()
    threading.Thread(target=laco, daemon=True, name="atualizacoes").start()


if __name__ == "__main__":
    if sys.argv[1:] == ["verificar"]:
        print(json.dumps(verificar(), ensure_ascii=False, indent=2))
    else:
        print(__doc__)
        sys.exit(2)
