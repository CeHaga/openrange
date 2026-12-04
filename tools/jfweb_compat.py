"""jfweb_compat.py — makes a web UI built for modern browsers run on the TV's engine (Chrome 56), for tools/jfweb.py.

Used only for servers whose /web/ is NOT the stock jellyfin-web (that one already targets Chrome 56): e.g. AIOStreams
serves its own React app with class fields, object spread, `?.`, `??` (SyntaxError on Chrome 56 → blank page) and
Tailwind CSS full of :is()/:where() (Chrome 56 drops those rules), gap, inset.

  - JS:  esbuild --target=chrome56 (syntax only; missing APIs come from the polyfills).
  - CSS: esbuild --target=chrome56, then here: :is()/:where() expanded into plain selectors, every selector in its own
         rule (one unknown selector no longer kills its siblings), :focus-visible → :focus, ::placeholder → the
         -webkit- one, mask-* → -webkit-mask-*, inset → top/right/bottom/left, flex/grid `gap` → a custom property the bridge turns into margins.
  - Polyfills: core-js (bundle) + www/jellyfin/web/extras.js, served as /__openrange/polyfills.js.
Results are cached on disk by content hash (~/.cache/openrange/jfweb/), so each file is converted once.
esbuild and core-js are downloaded once from the npm registry (pinned versions, checked against npm's sha512).
"""
import base64
import hashlib
import io
import json
import os
import platform
import re
import subprocess
import tarfile
import threading
import urllib.request
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
CACHE = Path(os.environ.get("OPENRANGE_CACHE") or Path.home() / ".cache" / "openrange")
CONVERTIDOS = CACHE / "jfweb"
ESBUILD_VERSAO = "0.28.2"
COREJS_VERSAO = "3.51.0"
EXTRAS = RAIZ / "www" / "jellyfin" / "web" / "extras.js"
VERSAO_REGRAS = "19"          # bump when the CSS/JS rules below change: old cache entries are ignored
_lock = threading.Lock()
_falhou = {}                 # what couldn't be downloaded (don't retry on every request)


# --- tools (downloaded once) ----------------------------------------------------------------------------
def _baixar_npm(pacote, versao, arquivo_no_pacote, destino):
    meta = json.loads(urllib.request.urlopen(f"https://registry.npmjs.org/{pacote}/{versao}", timeout=30).read())
    integridade = meta["dist"]["integrity"]                      # "sha512-<base64>"
    dados = urllib.request.urlopen(meta["dist"]["tarball"], timeout=120).read()
    algo, esperado = integridade.split("-", 1)
    if base64.b64encode(hashlib.new(algo, dados).digest()).decode() != esperado:
        raise RuntimeError(f"{pacote}@{versao}: o arquivo baixado não confere com o registro do npm")
    with tarfile.open(fileobj=io.BytesIO(dados)) as t:
        conteudo = t.extractfile(f"package/{arquivo_no_pacote}").read()
    destino.parent.mkdir(parents=True, exist_ok=True)
    tmp = destino.with_suffix(".tmp")
    tmp.write_bytes(conteudo)
    tmp.replace(destino)


def _ferramenta(nome, pacote, versao, arquivo, executavel=False):
    destino = CACHE / nome / versao / Path(arquivo).name
    if destino.is_file():
        return destino
    with _lock:
        if destino.is_file():
            return destino
        if nome in _falhou:
            raise RuntimeError(_falhou[nome])
        try:
            _baixar_npm(pacote, versao, arquivo, destino)
        except Exception as e:  # noqa: BLE001 (network, registry, tar: all mean "not available")
            _falhou[nome] = f"não consegui baixar {pacote}@{versao}: {e}"
            raise RuntimeError(_falhou[nome]) from e
        if executavel:
            destino.chmod(0o755)
    return destino


def esbuild():
    arq = {"x86_64": "linux-x64", "amd64": "linux-x64", "aarch64": "linux-arm64", "arm64": "linux-arm64",
           "armv7l": "linux-arm"}.get(platform.machine().lower())
    if not arq:
        raise RuntimeError(f"esbuild não tem binário para {platform.machine()}")
    return _ferramenta("esbuild", f"@esbuild/{arq}", ESBUILD_VERSAO, "bin/esbuild", executavel=True)


# Runs first on the page: globalThis (every converted bundle needs it) and a reporter that sends errors to the PC's
# log (POST /__openrange/log) until ponte.js takes over; core-js and extras each in their own try, so one failing
# on the TV doesn't take the other down and the reason reaches logs/portal.log.
PREAMBULO = b"""(function(){var w=window;if(typeof globalThis==='undefined')w.globalThis=w;var n=0;
w.__orErro=function(onde,e){if(n++>15)return;try{var x=new XMLHttpRequest();x.open('POST','/__openrange/log',true);
x.send(String(onde)+': '+String(e&&(e.stack||e.message)||e).slice(0,600));}catch(_){}};
w.addEventListener('error',function(ev){if(!w.__orPonte)w.__orErro('erro',ev.message+' @ '+String(ev.filename||'').replace(location.origin,'')+':'+ev.lineno);});
if(!w.queueMicrotask)w.queueMicrotask=function(f){Promise.resolve().then(f).catch(function(e){setTimeout(function(){throw e;});});};
var dp=Object.defineProperty,pulos=0;w.__orCoreJs=true;
Object.defineProperty=function(o,k,d){try{return dp(o,k,d);}catch(e){if(!w.__orCoreJs)throw e;
if(pulos++<3)w.__orErro('core-js pulou',String(k)+': '+e.message);return o;}};
})();
"""
# The TV's WebAssembly has non-configurable error classes (CompileError…); core-js redefines them for Error.cause and
# used to die halfway (no globalThis, queueMicrotask…). While core-js loads, a property it can't redefine is skipped.
FIM_COREJS = b"window.__orCoreJs=false;\n"


def polyfills():
    """Preamble + core-js + our extras, one file."""
    corejs = _ferramenta("core-js", "core-js-bundle", COREJS_VERSAO, "minified.js")
    extras = EXTRAS.read_bytes() if EXTRAS.is_file() else b""
    return (PREAMBULO + b"try{\n" + corejs.read_bytes() + b"\n}catch(e){__orErro('core-js',e)}\n" + FIM_COREJS
            + b"try{\n" + extras + b"\n}catch(e){__orErro('extras.js',e)}\n")


def preparar():
    """Downloads the tools now (portal start, in a thread) so the first page doesn't wait. Errors only logged later."""
    for f in (esbuild, polyfills):
        try:
            f()
        except RuntimeError:
            pass


# --- conversion with a disk cache -----------------------------------------------------------------------
def _cache(tipo, dados, fazer):
    chave = hashlib.sha256(VERSAO_REGRAS.encode() + tipo.encode() + dados).hexdigest()
    arq = CONVERTIDOS / f"{chave}.{tipo}"
    if arq.is_file():
        return arq.read_bytes()
    saida = fazer(dados)
    CONVERTIDOS.mkdir(parents=True, exist_ok=True)
    tmp = arq.with_suffix(f".{os.getpid()}.{threading.get_ident()}.tmp")
    tmp.write_bytes(saida)
    tmp.replace(arq)
    return saida


def _esbuild(dados, carregador):
    r = subprocess.run([str(esbuild()), f"--loader={carregador}", "--target=chrome56", "--log-level=error",
                        "--charset=utf8"] + (["--minify-whitespace"] if carregador == "css" else []),
                       input=dados, capture_output=True, timeout=120)
    if r.returncode != 0:
        raise RuntimeError("esbuild: " + r.stderr.decode(errors="replace")[:300])
    return r.stdout


def js(dados):
    return _cache("js", dados, lambda d: reescrever_regex(_esbuild(remendar(d), "js").decode("utf-8")).encode("utf-8"))


# Small, exact patches for known UIs, on the original (minified) bundle. Each one is harmless where it doesn't match.
REMENDOS = [
    # AIOStreams: its TV mode (data-tv: larger focus rings, remote-friendly rows and sidebar, 1280 viewport, OK to
    # start typing) is only for webOS/Tizen hosts; we are its "android" host (NativeInterface) on a TV.
    (re.compile(rb'(\{name:"android",)(device:)'), rb'\1tv:!0,\2'),
]


def remendar(dados):
    for padrao, troca in REMENDOS:
        dados = padrao.sub(troca, dados)
    return dados


# Regex literals esbuild leaves alone although Chrome 56 can't compile them: \p{…} inside a character class
# (/[\p{L}\p{N}]+/u; esbuild only converts a bare \p{…}). V8 compiles a literal when it is first evaluated, so the
# error hits at run time (AIOStreams' search page). They become new RegExp(…), which extras.js approximates.
_REGEX_P = re.compile(r"""([(,=:\[!&|?{};]|\breturn|\btypeof)(\s*)/((?:[^/\\\n\[]|\\.|\[(?:[^\]\\\n]|\\.)*\])+)/([dgimsuy]*)""")


def reescrever_regex(texto):
    def troca(m):
        corpo = m.group(3)
        if "\\p{" not in corpo and "\\P{" not in corpo:
            return m.group(0)
        return m.group(1) + m.group(2) + "new RegExp(" + json.dumps(corpo) + ", " + json.dumps(m.group(4)) + ")"
    return _REGEX_P.sub(troca, texto)


def _css(dados):
    saida = reescrever_css(_esbuild(dados, "css").decode("utf-8"))
    if "--or-" in saida:
        saida = VARS_LAYOUT + saida
    return saida.encode("utf-8")


def css(dados):
    return _cache("css", dados, _css)


# --- CSS rewriting (after esbuild: minified, no comments) -------------------------------------------------
def _fechar(s, i):
    """Index just after the bracket that closes the one at s[i] ('(' or '{'), skipping strings."""
    abre, fecha = s[i], {"(": ")", "{": "}", "[": "]"}[s[i]]
    n, j = 0, i
    while j < len(s):
        c = s[j]
        if c == "\\":                             # escaped character (class names like h-\[max\(1rem\,2rem\)\])
            j += 2
            continue
        if c in "\"'":
            k = j + 1
            while k < len(s) and s[k] != c:
                k += 2 if s[k] == "\\" else 1
            j = k
        elif c == abre:
            n += 1
        elif c == fecha:
            n -= 1
            if n == 0:
                return j + 1
        j += 1
    return len(s)


def _dividir(s, sep=","):
    """Split at top-level separators (outside (), [] and strings)."""
    partes, nivel, atual, j = [], 0, [], 0
    while j < len(s):
        c = s[j]
        if c == "\\":
            atual.append(s[j:j + 2]); j += 2
            continue
        if c in "\"'":
            k = j + 1
            while k < len(s) and s[k] != c:
                k += 2 if s[k] == "\\" else 1
            atual.append(s[j:k + 1]); j = k + 1
            continue
        if c in "([":
            nivel += 1
        elif c in ")]":
            nivel -= 1
        if c == sep and nivel == 0:
            partes.append("".join(atual)); atual = []
        else:
            atual.append(c)
        j += 1
    partes.append("".join(atual))
    return [p.strip() for p in partes if p.strip()]


def _tem_combinador(s):
    return _ultimo_combinador(s) > 0


RE_ISWHERE = re.compile(r":(?:is|where|-webkit-any|matches)\(")
COMBINADORES = " >+~"


def _ultimo_combinador(s):
    """Index just after the last top-level combinator in s (0 if none)."""
    nivel, pos, j = 0, 0, 0
    while j < len(s):
        c = s[j]
        if c == "\\":
            j += 2
            continue
        if c in "([":
            nivel += 1
        elif c in ")]":
            nivel -= 1
        elif nivel == 0 and c in COMBINADORES:
            pos = j + 1
        j += 1
    return pos


RE_TIPO = re.compile(r"^(\*|[A-Za-z][\w-]*)")
RE_TIPO_INPUT = re.compile(r"^\[type=[\"']?(text|email|url|password|number|date|datetime-local|month|search|tel|time|week|"
                           r"checkbox|radio|file|range|color)[\"']?\]$")


def expandir_seletor(sel, limite=64):
    """':is()/:where()' → the equivalent plain selectors (a list). Unexpandable ones are returned unchanged."""
    m = RE_ISWHERE.search(sel)
    if not m:
        return [sel]
    ini = m.start()
    fim = _fechar(sel, m.end() - 1)
    args = _dividir(sel[m.end():fim - 1])
    # the compound selector the pseudo-class belongs to: sel[k:e]
    k = _ultimo_combinador(sel[:ini])
    e = fim
    while e < len(sel) and sel[e] not in COMBINADORES:
        e = _fechar(sel, e) if sel[e] in "([" else e + (2 if sel[e] == "\\" else 1)
    preso = k < ini or e > fim                        # attached to something (e.g. input:where(...)), not alone
    saida = []
    for a in args:
        if _tem_combinador(a) and not preso:
            novo = sel[:ini] + a + sel[fim:]
        elif _tem_combinador(a):
            # X:is(A B) = an X that is also a B under an A → "A X.B" (Tailwind's dark:/rtl: variants:
            # .dark\:x:is(.dark *) → .dark .dark\:x). Ancestors already in sel stay first (approximation).
            j = _ultimo_combinador(a)
            antes, ultimo = a[:j], a[j:]
            composto = sel[k:ini] + sel[fim:e]
            t1, t2 = RE_TIPO.match(composto), RE_TIPO.match(ultimo)
            if t2 and t2.group(0) != "*" and t1:
                return [sel]                          # two type selectors in one compound: leave it
            if t2:
                ultimo = ultimo[t2.end():]
            tipo = t2.group(0) if t2 and t2.group(0) != "*" else ""
            composto = tipo + composto + ultimo
            novo = sel[:k] + antes + (composto or "*") + sel[e:]
        else:
            tipo = RE_TIPO.match(a)
            if tipo and k < ini:                      # a type selector must lead its compound
                novo = sel[:k] + tipo.group(0) + sel[k:ini] + a[tipo.end():] + sel[fim:]
            elif m.group(0) == ":where(" and a == ":not([type])" and sel[k:ini] == "input":
                # input:where(:not([type])) can't weigh (0,0,1) without :where: as "input:not([type])" (0,1,1) it beat
                # the field's own bg-* classes (white search fields). Dropped: the forms plugin styles those fields
                # through .form-input too.
                continue
            elif m.group(0) == ":where(" and RE_TIPO_INPUT.match(a) and sel[k:ini] == "input":
                # input:where([type=text]) weighs like "input" (0,0,1) so utility classes override it (Tailwind's
                # forms plugin); "input[type=text]" would beat them. [type=text] alone ties with a class and the
                # later rule wins, as intended (these type values only exist on <input>).
                novo = sel[:k] + a + sel[fim:]
            else:
                novo = sel[:ini] + a + sel[fim:]
        saida.extend(expandir_seletor(novo, limite))
        if len(saida) > limite:
            return [sel]
    return saida


TROCAS_SELETOR = ((re.compile(r":focus-visible"), ":focus"),
                  (re.compile(r"::placeholder"), "::-webkit-input-placeholder"),
                  # :focus-within is Chrome 60: extras.js keeps the class or-fw on the focused element's ancestors
                  # (AIOStreams' TV-mode side rail only shows its highlight layer through group-focus-within)
                  (re.compile(r":focus-within"), ".or-fw"))
LADOS = ("top", "right", "bottom", "left")


RE_COR = re.compile(r"(?<![\w-])(rgba?|hsla?)\(", re.I)
RE_TRINCA = re.compile(r"-?[\d.]+%?(?:deg)?\s+-?[\d.]+%?\s+-?[\d.]+%?")
RE_VIEWPORT = re.compile(r"(\d)[dsl]v(h|w|min|max)\b")
RE_LOGICO = re.compile(r"^(margin|padding|inset|border|scroll-margin|scroll-padding)-(inline|block)(?:-(start|end))?"
                       r"(?:-(width|color|style))?$")
TAMANHOS_LOGICOS = {"inline-size": "width", "block-size": "height", "min-inline-size": "min-width",
                    "max-inline-size": "max-width", "min-block-size": "min-height", "max-block-size": "max-height",
                    "border-start-start-radius": "border-top-left-radius", "border-start-end-radius": "border-top-right-radius",
                    "border-end-start-radius": "border-bottom-left-radius", "border-end-end-radius": "border-bottom-right-radius"}
# custom properties the runtime part (extras.js: grid and flex gap) reads; reset on every element so they don't inherit
VARS_LAYOUT = "*{--or-display:-;--or-tpl:-;--or-span:1;--or-row-gap:0px;--or-column-gap:0px;--or-justify:-}"


RE_HEX_ALFA = re.compile(r"(?<![\w-])(?<!url\()#([0-9a-fA-F]{8}|[0-9a-fA-F]{4})(?![\w-])")


def _hex_alfa(m):
    h = m.group(1)
    if len(h) == 4:
        h = "".join(c * 2 for c in h)
    r, g, b, a = (int(h[i:i + 2], 16) for i in range(0, 8, 2))
    return f"rgba({r},{g},{b},{round(a / 255, 3):g})"


def _cores(v):
    """'rgb(1 2 3 / .5)', 'rgb(var(--c) / .5)', 'hsl(…)' (CSS Color 4, Chrome 65) → the comma forms Chrome 56 reads;
    '#rrggbbaa' / '#rgba' (Chrome 62) → rgba()."""
    if "#" in v:
        v = RE_HEX_ALFA.sub(_hex_alfa, v)
    if not RE_COR.search(v):
        return v
    saida, i = [], 0
    while True:
        m = RE_COR.search(v, i)
        if not m:
            saida.append(v[i:])
            return "".join(saida)
        fim = _fechar(v, m.end() - 1)
        dentro = _cores(v[m.end():fim - 1])
        base = m.group(1).lower()[:3]
        saida.append(v[i:m.start()])
        if len(_dividir(dentro, ",")) > 1:            # already the old syntax
            saida.append(f"{m.group(1)}({dentro})")
        else:
            partes = _dividir(dentro, "/")
            cor = ",".join(_dividir(partes[0], " "))
            saida.append(f"{base}a({cor},{partes[1]})" if len(partes) > 1 else f"{base}({cor})")
        i = fim


RE_ENV = re.compile(r"(?<![\w-])env\(")
RE_MATEMATICA = re.compile(r"(?<![\w-])(min|max|clamp)\(")
# the TV's viewport, to pick the argument of min()/max()/clamp() that wins there (they exist only since Chrome 79)
UNIDADES_TV = {"px": 1, "rem": 16, "em": 16, "vh": 7.2, "vw": 12.8, "vmin": 7.2, "vmax": 12.8, "pt": 4 / 3, "": None}
RE_TOKEN_CALC = re.compile(r"\s*(?:(-?[\d.]+)([a-z]*)|(calc\(|\()|(\))|([-+*/]))")


def _medir(expr):
    """Pixels of a length expression at 1280x720 (calc, + - * /), or None (%, var(), unknown units)."""
    toks, i = [], 0
    expr = expr.strip()
    while i < len(expr):
        m = RE_TOKEN_CALC.match(expr, i)
        if not m or m.end() == i:
            return None
        toks.append(m.groups())
        i = m.end()
    pos = [0]

    def prim():
        if pos[0] >= len(toks):
            raise ValueError
        num, un, abre, fecha, op = toks[pos[0]]
        pos[0] += 1
        if abre:
            v = soma()
            if pos[0] >= len(toks) or not toks[pos[0]][3]:
                raise ValueError
            pos[0] += 1
            return v
        if num is None:
            raise ValueError
        if un not in UNIDADES_TV:
            raise ValueError
        return (float(num), un == "") if UNIDADES_TV[un] is None else (float(num) * UNIDADES_TV[un], False)

    def prod():
        v, puro = prim()
        while pos[0] < len(toks) and toks[pos[0]][4] in ("*", "/"):
            op = toks[pos[0]][4]
            pos[0] += 1
            w, puro2 = prim()
            v = v * w if op == "*" else v / w
            puro = puro and puro2
        return v, puro

    def soma():
        v, puro = prod()
        while pos[0] < len(toks) and toks[pos[0]][4] in ("+", "-"):
            op = toks[pos[0]][4]
            pos[0] += 1
            w, _ = prod()
            v = v + w if op == "+" else v - w
            puro = False
        return v, puro
    try:
        v, puro = soma()
        return None if pos[0] != len(toks) else (v if not puro or v == 0 else None)
    except (ValueError, ZeroDivisionError):
        return None


def _matematica(v):
    """env(x, fb) → fb (or 0px); min()/max()/clamp() → the argument that wins on the TV's screen."""
    while True:
        m = RE_ENV.search(v)
        if not m:
            break
        fim = _fechar(v, m.end() - 1)
        args = _dividir(v[m.end():fim - 1])
        v = v[:m.start()] + (args[1] if len(args) > 1 else "0px") + v[fim:]
    m = RE_MATEMATICA.search(v)
    if not m:
        return v
    fim = _fechar(v, m.end() - 1)
    args = [_matematica(a) for a in _dividir(v[m.end():fim - 1])]
    f = m.group(1)
    if f == "clamp" and len(args) == 3:
        mi, val, ma = (_medir(a) for a in args)
        if None in (mi, val, ma):
            escolha = args[1]
        else:
            escolha = args[0] if val < mi else args[2] if val > ma else args[1]
    else:
        medidas = [_medir(a) for a in args]
        conhecidas = [x for x in medidas if x is not None]
        if not args:
            escolha = "0"
        elif None in medidas and conhecidas and all(re.fullmatch(r"[\d.]+%", a) for a, x in zip(args, medidas) if x is None):
            # min(100%, 30rem): on a 1280px screen the fixed size is usually the smaller one; max(): the percentage
            escolha = (args[medidas.index(min(conhecidas))] if f == "min"
                       else next(a for a, x in zip(args, medidas) if x is None))
        elif None in medidas:
            escolha = args[0]
        else:
            i = medidas.index(max(medidas) if f == "max" else min(medidas))
            escolha = args[i]
    if re.search(r"\s[-+*/]\s|^[^(]*[*/]", escolha) and not escolha.startswith("calc("):
        escolha = f"calc({escolha})"
    return _matematica(v[:m.start()] + escolha + v[fim:])


PREFIXO_WEBKIT = {"mask", "mask-image", "mask-size", "mask-position", "mask-repeat", "mask-origin", "mask-clip"}


def _span(valor):
    m = re.match(r"span\s+(\d+)", valor)
    if m:
        return m.group(1)
    if re.match(r"1\s*/\s*-1", valor):
        return "999"
    return "1"


def _declaracoes(bloco):
    """Rewrites one rule's declarations. Returns (declarations, extra rules as (selector suffix, declarations))."""
    novas, extras, gap = [], [], None
    for d in _dividir(bloco, ";"):
        nome, _, valor = d.partition(":")
        nome = nome.strip()
        valor = valor.strip()
        if not nome.startswith("--"):
            nome = nome.lower()
        valor = _cores(valor)
        if "v" in valor:
            valor = RE_VIEWPORT.sub(r"\1v\2", valor)
        if "(" in valor and ("env(" in valor or "min(" in valor or "max(" in valor or "clamp(" in valor):
            valor = _matematica(valor)
        d = f"{nome}:{valor}"
        puro = valor.replace("!important", "").strip()
        lg = RE_LOGICO.match(nome)
        if nome.startswith("--"):
            if not puro:                              # "--x:" (minified "--x: ") is invalid on Chrome 56, "--x: " works
                d = f"{nome}: {valor}"
            elif RE_TRINCA.fullmatch(valor):            # "90 90 90" for rgb(var(--x) / a) → "90,90,90"
                d = f"{nome}:{','.join(valor.split())}"
            novas.append(d)
        elif nome == "inset":
            v = valor.split()
            v = {1: v * 4, 2: v * 2, 3: v + v[1:2], 4: v}.get(len(v), v)
            novas.extend(f"{l}:{x}" for l, x in zip(LADOS, v))
        elif lg:
            base, eixo, ponta, sufixo = lg.groups()
            lados = ("left", "right") if eixo == "inline" else ("top", "bottom")
            if ponta:
                pares = [(lados[0] if ponta == "start" else lados[1], valor)]
            elif base == "border":
                pares = [(l, valor) for l in lados]
            else:
                v = _dividir(valor, " ")
                pares = list(zip(lados, v * 2 if len(v) == 1 else v))
            for lado, x in pares:
                prop = lado if base == "inset" else f"{base}-{lado}"
                novas.append(f"{prop}{'-' + sufixo if sufixo else ''}:{x}")
        elif nome in PREFIXO_WEBKIT:                  # Chrome 56 knows only -webkit-mask*: unmasked overlays hide images
            novas.append(d)
            novas.append(f"-webkit-{d}")
        elif nome in TAMANHOS_LOGICOS:
            novas.append(f"{TAMANHOS_LOGICOS[nome]}:{valor}")
        elif nome in ("gap", "grid-gap"):
            v = puro.split()
            gap = (v[0], v[-1])
            novas.append(d)
        elif nome in ("row-gap", "column-gap", "grid-row-gap", "grid-column-gap"):
            novas.append(d)
            novas.append(f"--or-{nome.replace('grid-', '')}:{puro}")
        elif nome == "display":
            if puro in ("grid", "inline-grid"):       # no grid before Chrome 57: a wrapping flexbox, laid out by extras.js
                novas.append("display:" + ("flex" if puro == "grid" else "inline-flex"))
                novas.append("flex-wrap:wrap")
                novas.append(d)
                novas.append("--or-display:grid")
            else:
                novas.append(d)
                novas.append("--or-display:-")
        elif nome in ("justify-items", "place-items"):  # centred grid items (dialogs): extras.js uses auto margins
            novas.append(d)
            novas.append(f"--or-justify:{_dividir(puro, ' ')[-1]}")
            if nome == "place-items":                 # place-* shorthands: Chrome 59; the align half works on flex
                imp = " !important" if "!important" in valor else ""
                novas.append(f"align-items:{_dividir(puro, ' ')[0]}{imp}")
        elif nome in ("place-content", "place-self"):  # (icons in inputs: grid + place-content:center)
            v, imp = _dividir(puro, " "), " !important" if "!important" in valor else ""
            eixo = nome.split("-")[1]
            novas.append(d)
            novas.append(f"align-{eixo}:{v[0]}{imp}")
            novas.append(f"justify-{eixo}:{v[-1]}{imp}")
            if eixo == "content":                     # Chrome 56 skips align-content on a one-line abspos box
                novas.append(f"align-items:{v[0]}{imp}")
        elif nome == "grid-template-columns":
            novas.append(d)
            novas.append(f"--or-tpl:{puro}")
        elif nome == "grid-column":
            novas.append(d)
            novas.append(f"--or-span:{_span(puro)}")
        elif nome == "content-visibility":            # Chrome 85; "hidden" implies size containment: kept-alive
            novas.append(d)                           # pages (AIOStreams keeps the previous page under the new one)
            if puro == "hidden":                      # would otherwise stretch the document → scroll into the void
                novas.append("max-height:0;overflow:hidden")
        elif nome == "aspect-ratio":                  # Chrome 88: the padding-top box trick
            novas.append(d)
            r = puro.replace("auto", "").strip()
            try:
                a, _, b = r.partition("/")
                pct = 100 * float(b or 1) / float(a)
                extras.append(("::before", f'content:"";float:left;padding-top:{pct:.4g}%'))
                extras.append(("::after", 'content:"";display:block;clear:both'))
                # on a ::before/::after itself (Tailwind before:aspect-video: AIOStreams' episode focus ring) the
                # empty box gets its height from padding-top (% of the width)
                extras.append((None, f"padding-top:{pct:.4g}%"))
            except (ValueError, ZeroDivisionError):
                pass
        else:
            novas.append(d)
    if gap:
        novas.append(f"--or-row-gap:{gap[0]}")
        novas.append(f"--or-column-gap:{gap[1]}")
    return ";".join(novas), extras


def reescrever_css(s):
    saida, i = [], 0
    while i < len(s):
        j = s.find("{", i)
        if j < 0:
            saida.append(s[i:])
            break
        cabeca = s[i:j].strip()
        fim = _fechar(s, j)
        corpo = s[j + 1:fim - 1]
        if cabeca.startswith("@"):
            if re.match(r"@(media|supports|document|layer|(-webkit-)?keyframes)\b", cabeca):
                saida.append(cabeca + "{" + reescrever_css(corpo) + "}")
            else:                                     # @font-face, @keyframes, @page…: as they are
                saida.append(cabeca + "{" + corpo + "}")
        elif ";" in cabeca and "{" not in cabeca:     # a stray statement before the rule (e.g. @import …;)
            saida.append(cabeca + "{" + corpo + "}")
        else:
            decl, extras = _declaracoes(corpo)
            seletores = []
            for sel in _dividir(cabeca):
                for t, n in TROCAS_SELETOR:
                    sel = t.sub(n, sel)
                for e in expandir_seletor(sel):
                    if e not in seletores:
                        seletores.append(e)
            saida.extend(f"{x}{{{decl}}}" for x in seletores)
            for sufixo, d in extras:
                if sufixo is None:
                    saida.extend(f"{x}{{{d}}}" for x in seletores if re.search(r"::?(before|after)$", x))
                else:
                    saida.extend(f"{x}{sufixo}{{{d}}}" for x in seletores if "::" not in x)
        i = fim
    return "".join(saida)


def inline_scripts(html):
    """Converts inline <script> bodies in index.html (only classic scripts without src)."""
    def troca(m):
        abre, corpo = m.group(1), m.group(2)
        if "src=" in abre or not corpo.strip() or re.search(r'type="(?!text/javascript|module)', abre):
            return m.group(0)
        try:
            return abre + js(corpo.encode()).decode() + "</script>"
        except RuntimeError:
            return m.group(0)
    return re.sub(r"(<script\b[^>]*>)(.*?)</script>", troca, html, flags=re.S)


if __name__ == "__main__":     # python3 tools/jfweb_compat.py [arquivo.css|arquivo.js] → converted to stdout
    import sys
    if len(sys.argv) > 1:
        dados = Path(sys.argv[1]).read_bytes()
        sys.stdout.buffer.write(css(dados) if sys.argv[1].endswith(".css") else js(dados))
    else:
        print(esbuild(), len(polyfills()))
