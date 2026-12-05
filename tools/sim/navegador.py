#!/usr/bin/env python3
"""navegador.py (sim) — the PC browser for DRM sites (tools/navegador.py, M4.1) with the real Firefox ESR on a local
test site, through a test portal (its own profile, display and audio sink). Checks: the browser opens invisibly
(its own X display, no window on the desktop's); frames are 1280x720 JPEGs of the page and a new one comes after a
key; the D-pad ring moves right/down and OK follows a link; a page with a big playing video switches the TV to video
mode; the live capture is H.264 1920x1080 + AAC with the page's sound (a tone), as a live playlist and as the
long VOD-style one; seek and play/pause reach the page's video; text typed on the TV lands in the page's field;
Back goes back; the TV leaving pauses the video and stops the captures; the extension's channel and the dev
commands refuse requests without the secret; nothing is left running after the portal stops.
Needs ffmpeg and Xvfb or cage + Xwayland; uses the Firefox already downloaded (~/.cache/openrange/navegador/firefox)
or downloads it. Skips without them."""
import http.server
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(RAIZ / "tools"))
FECHA = 15                                    # NAVEGADOR_FECHA here: s without TV requests before Firefox closes
P = {"http": 18211, "https": 18571, "celular": 18311, "jfweb": 18312, "site": 18620}
falhas = 0


def ok(c, m):
    global falhas
    print(("  ok  " if c else "  ERRO ") + m, flush=True)
    if not c:
        falhas += 1


INDEX = """<!DOCTYPE html><html><head><meta charset="utf-8"><title>Teste OpenRange</title><style>
body{margin:0;background:#20304a;color:#fff;font:24px sans-serif} .linha{display:flex;gap:40px;padding:60px 80px 0}
button,a{display:inline-block;width:240px;height:120px;background:#3b5b8c;color:#fff;border:0;font-size:24px;text-align:center;line-height:120px;text-decoration:none}
input{margin:60px 80px;width:500px;height:60px;font-size:28px}</style></head><body>
<div class="linha"><button id="b1">Um</button><button id="b2">Dois</button><button id="b3">Três</button></div>
<div class="linha"><a id="assistir" href="video.html">Assistir</a></div>
<input id="busca" type="text" placeholder="buscar">
<div id="trilho" style="display:flex;gap:40px;padding:0 80px;overflow-x:auto;scroll-snap-type:x mandatory;scrollbar-width:none"><a href="#c1" id="c1" style="flex:none;scroll-snap-align:start">C1</a><a href="#c2" id="c2" style="flex:none;scroll-snap-align:start">C2</a><a href="#c3" id="c3" style="flex:none;scroll-snap-align:start">C3</a><a href="#c4" id="c4" style="flex:none;scroll-snap-align:start">C4</a><a href="#c5" id="c5" style="flex:none;scroll-snap-align:start">C5</a><a href="#c6" id="c6" style="flex:none;scroll-snap-align:start">C6</a><a href="#c7" id="c7" style="flex:none;scroll-snap-align:start">C7</a><a href="#c8" id="c8" style="flex:none;scroll-snap-align:start">C8</a></div></body></html>"""
VIDEO = """<!DOCTYPE html><html><head><meta charset="utf-8"><title>Vídeo de teste</title><style>
body{margin:0;background:#000} video{width:100vw;height:100vh;display:block}</style></head><body>
<video id="v" src="clip.webm" autoplay></video></body></html>"""


def main():
    falta = [x for x in ("ffmpeg", "ffprobe") if not shutil.which(x)]
    if not shutil.which("Xvfb") and not (shutil.which("cage") and shutil.which("Xwayland")):
        falta.append("Xvfb ou cage+Xwayland")
    if falta:
        print("navegador: pulado (falta " + ", ".join(falta) + ")")
        return 0
    tmp = Path(tempfile.mkdtemp(prefix="sim-navegador-"))
    portal = None
    try:
        site = tmp / "site"
        site.mkdir()
        (site / "index.html").write_text(INDEX)
        (site / "video.html").write_text(VIDEO)
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=24:duration=60",
                        "-f", "lavfi", "-i", "sine=frequency=440:duration=60", "-c:v", "libvpx-vp9", "-deadline", "realtime",
                        "-cpu-used", "8", "-b:v", "500k", "-c:a", "libopus", str(site / "clip.webm")], check=True)

        class Site(http.server.SimpleHTTPRequestHandler):
            def __init__(self, *a, **k):
                super().__init__(*a, directory=str(site), **k)

            def log_message(self, *a):
                pass
        srv = http.server.ThreadingHTTPServer(("127.0.0.1", P["site"]), Site)
        threading.Thread(target=srv.serve_forever, daemon=True).start()

        pasta = tmp / "navegador"
        real_ff = Path.home() / ".cache" / "openrange" / "navegador" / "firefox"
        env = dict(os.environ, DNS="0", PORTA_HTTP=str(P["http"]), PORTA_HTTPS=str(P["https"]),
                   PORTA_CELULAR=str(P["celular"]), PORTA_JFWEB=str(P["jfweb"]), PYTHONDONTWRITEBYTECODE="1",
                   NAVEGADOR_PASTA=str(pasta), NAVEGADOR_SINK="openrange_nav_sim", NAVEGADOR_FECHA=str(FECHA),
                   NAVEGADOR_TESTE=f"http://127.0.0.1:{P['site']}/index.html", CONVERSAO_PASTA=str(tmp / "conversao"))
        if (real_ff / "firefox").exists():
            env["NAVEGADOR_FIREFOX"] = str(real_ff)
        env.pop("INVOCATION_ID", None)
        x11_antes = set(os.listdir("/tmp/.X11-unix")) if os.path.isdir("/tmp/.X11-unix") else set()
        # a sink left by a killed portal: this portal takes it over and removes it when it stops (checked at the end)
        if shutil.which("pactl"):
            subprocess.run(["pactl", "load-module", "module-null-sink", "sink_name=openrange_nav_sim",
                            "sink_properties=device.description=OpenRange-TV-teste"], capture_output=True)
        portal = subprocess.Popen([sys.executable, str(RAIZ / "tools" / "portal.py")], cwd=RAIZ, env=env,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        base = f"http://127.0.0.1:{P['http']}"
        for _ in range(50):
            try:
                urllib.request.urlopen(base + "/api/inicio", timeout=2)
                break
            except OSError:
                time.sleep(0.2)

        def req(metodo, caminho, corpo=None, espera=60, bruto=False):
            r = urllib.request.Request(base + caminho, method=metodo,
                                       data=json.dumps(corpo).encode() if corpo is not None else None)
            try:
                with urllib.request.urlopen(r, timeout=espera) as resp:
                    dados = resp.read()
                    return resp.status, (dados if bruto else json.loads(dados or b"null")), resp.headers
            except urllib.error.HTTPError as e:
                return e.code, (e.read() if bruto else json.loads(e.read() or b"null")), e.headers

        def estado():
            return req("GET", "/api/nav/estado?espera=0")[1]

        def esperar(cond, s=15):
            fim = time.time() + s
            while time.time() < fim:
                e = estado()
                if cond(e):
                    return e
                time.sleep(0.2)
            return estado()

        segredo = lambda: (pasta / "segredo").read_text().strip()

        def js(codigo):
            st, r, _ = req("POST", "/api/nav/comando", {"tipo": "js", "codigo": codigo, "s": segredo()})
            return req("GET", f"/api/nav/resultado?id={r['id']}&espera=10&s={segredo()}")[1]

        def tecla(t):
            req("POST", "/api/nav/tecla", {"tecla": t})

        t0 = time.time()
        st, r, _ = req("GET", "/api/nav/abrir?site=teste", espera=300)
        ok(st == 200 and r.get("ok"), f"abrir: o navegador do PC abriu ({time.time() - t0:.1f} s; {r})")
        x11_depois = set(os.listdir("/tmp/.X11-unix"))
        novas = sorted(x11_depois - x11_antes)
        ffs = subprocess.run(["pgrep", "-af", "--", f"--profile {pasta}"], capture_output=True, text=True).stdout
        env_ok = seguro = False
        for linha in ffs.splitlines():
            pid = linha.split()[0]
            try:
                amb = (Path("/proc") / pid / "environ").read_bytes().split(b"\0")
                env_ok = any(f"DISPLAY=:{x[1:]}".encode() in amb for x in novas) and \
                    not any(x.startswith(b"WAYLAND_DISPLAY=") for x in amb)
                seguro = b"MOZ_DISABLE_AUTO_SAFE_MODE=1" in amb
                break
            except (OSError, IndexError):
                pass
        ok(bool(novas) and env_ok, f"invisível: Firefox numa tela X própria {novas}, sem WAYLAND_DISPLAY (não abre no desktop)")
        uj = (pasta / "perfil" / "user.js").read_text() if (pasta / "perfil" / "user.js").exists() else ""
        ok(seguro and '"toolkit.startup.max_resumed_crashes", -1' in uj,
           "fechar o Firefox à força não o leva ao modo de segurança (que desliga a extensão)")
        e = esperar(lambda e: e.get("url", "").endswith("/index.html"))
        ok(e.get("url", "").endswith("/index.html") and e.get("titulo") == "Teste OpenRange", f"página do site de teste ({e.get('url')})")

        st, jpg, h = req("GET", "/api/nav/quadro?espera=3", bruto=True)
        (tmp / "q1.jpg").write_bytes(jpg)
        pr = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0",
                             str(tmp / "q1.jpg")], capture_output=True, text=True).stdout.strip()
        cor = subprocess.run(["ffmpeg", "-v", "error", "-i", str(tmp / "q1.jpg"), "-vf", "crop=8:8:1240:20,scale=1:1",
                              "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True).stdout
        ok(st == 200 and pr == "1280,720" and len(cor) == 3 and abs(cor[0] - 0x20) < 12 and abs(cor[2] - 0x4a) < 12,
           f"quadro: JPEG {pr} com a página (fundo {cor.hex() if cor else '?'} ≈ 20304a)")
        md5 = h.get("X-Quadro")
        # the TV's <img> way: the PC remembers the frame it sent; nothing new within `espera` = 204
        for _ in range(4):                    # the page may still be drawing (the ring appears on its own)
            st_u, _, _ = req("GET", "/api/nav/quadro?espera=1&tem=ultimo", bruto=True)
            if st_u == 204:
                break
        ok(st_u == 204, f"quadro por <img> (tem=ultimo): nada novo = 204, a TV fica com o que tem ({st_u})")

        e = esperar(lambda e: e.get("foco"), 5)
        f0 = e.get("foco") or {}
        foco_id = js("return document.activeElement && document.activeElement.id")
        ok(foco_id == "b1", f"página nova: o anel aparece sozinho no primeiro item ({foco_id})")
        time.sleep(0.5)                       # the frame with the ring, then the next one must come from the key
        st, _, h = req("GET", f"/api/nav/quadro?espera=3&tem={md5}", bruto=True)
        md5 = h.get("X-Quadro")
        tecla("dir")
        t = time.time()
        st, jpg2, h2 = req("GET", f"/api/nav/quadro?espera=3&tem={md5}", bruto=True)
        t_q = time.time() - t
        ok(st == 200 and h2.get("X-Quadro") != md5 and t_q < 1.5, f"quadro novo depois da tecla em {t_q * 1000:.0f} ms")
        e = esperar(lambda e: (e.get("foco") or {}).get("x", 0) > f0.get("x", 0), 5)
        f1 = e.get("foco") or {}
        foco_id = js("return document.activeElement && document.activeElement.id")
        ok(f1.get("x", 0) > f0.get("x", 0) and foco_id == "b2", f"D-pad: → move o anel para a direita ({f0.get('x')} → {f1.get('x')}, {foco_id})")
        tecla("baixo")
        time.sleep(0.5)
        foco_id = js("return document.activeElement && document.activeElement.id")
        ok(foco_id == "assistir", f"D-pad: ↓ vai para o link de baixo ({foco_id})")

        tecla("baixo")
        e = esperar(lambda e: e.get("editavel"), 5)
        ok(e.get("editavel"), "campo de texto em foco: a TV sabe que é editável (abre o teclado dela)")
        req("POST", "/api/nav/tecla", {"texto": "frieren"})
        time.sleep(0.5)
        valor = js("return document.getElementById('busca').value")
        ok(valor == "frieren", f"texto digitado na TV chega ao campo da página ({valor!r})")
        # a row with "scroll-snap: x mandatory" (Crunchyroll's): it must move along with the ring
        tecla("baixo")
        for _ in range(5):
            tecla("dir")
            time.sleep(0.3)
        time.sleep(0.5)
        fila = js("var t=document.getElementById('trilho'), a=document.activeElement, r=a.getBoundingClientRect();"
                  "return [t.scrollLeft, r.left >= 0 && r.right <= innerWidth, a.id]")
        ok(fila and fila[0] > 0 and fila[1] and fila[2] in ("c6", "c7"), f"fileira com scroll-snap anda com o anel ({fila})")
        for _ in range(7):
            tecla("esq")
            time.sleep(0.2)
        tecla("cima")
        time.sleep(0.4)
        tecla("cima")
        time.sleep(0.4)
        tecla("ok")
        e = esperar(lambda e: e.get("url", "").endswith("/video.html"), 10)
        ok(e.get("url", "").endswith("/video.html"), f"OK segue o link ({e.get('url')})")
        e = esperar(lambda e: e.get("modo") == "video", 15)
        ok(e.get("modo") == "video" and (e.get("video") or {}).get("dur") == 60, f"vídeo grande tocando: modo vídeo ({e.get('modo')}, {e.get('video')})")

        st, v, _ = req("GET", "/api/nav/video?estilo=vivo")
        hls = (v or {}).get("hls", "")
        st, pl, _ = req("GET", hls, bruto=True)
        pl = pl.decode(errors="replace")
        segs = [x for x in pl.splitlines() if x.endswith(".ts")]
        ok(st == 200 and "#EXT-X-ENDLIST" not in pl and len(segs) >= 2, f"playlist ao vivo: {len(segs)} segmentos, sem ENDLIST")
        pasta_hls = hls.split("?")[0].rsplit("/", 1)[0]
        n = int(segs[-1][1:-3]) if segs else 0
        st, ts, _ = req("GET", f"{pasta_hls}/s{n + 1}.ts", bruto=True, espera=20)
        (tmp / "s.ts").write_bytes(ts)
        pr = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_name,width,height", "-of", "csv=p=0",
                             str(tmp / "s.ts")], capture_output=True, text=True).stdout.split()
        ok(st == 200 and pr[:2] == ["h264,1920,1080", "aac"], f"segmento ao vivo: {pr} ({len(ts) // 1000} KB), entregue assim que gravado")
        amb_som = dict(os.environ, XDG_RUNTIME_DIR=os.environ.get("XDG_RUNTIME_DIR") or f"/run/user/{os.getuid()}")
        som = shutil.which("pactl") and subprocess.run(["pactl", "list", "short", "sinks"], capture_output=True, text=True,
                                                       env=amb_som).returncode == 0
        if som:
            out = subprocess.run(["ffmpeg", "-hide_banner", "-i", str(tmp / "s.ts"), "-af", "volumedetect", "-f", "null", "-"],
                                 capture_output=True, text=True).stderr
            vol = float(out.split("max_volume:")[1].split("dB")[0]) if "max_volume:" in out else -999
            ok(vol > -40, f"som da página na captura, pela saída própria ({vol} dB)")
        else:
            print("  --  som: pulado (sem PipeWire/PulseAudio)")
        st, v2, _ = req("GET", "/api/nav/video?estilo=vod")
        st, pl2, _ = req("GET", v2["hls"], bruto=True)
        pl2 = pl2.decode(errors="replace")
        t = time.time()
        st, s0, _ = req("GET", v2["hls"].split("?")[0].rsplit("/", 1)[0] + "/s0.ts", bruto=True, espera=20)
        ok("#EXT-X-ENDLIST" in pl2 and pl2.count(".ts") > 3600 and st == 200 and len(s0) > 10000,
           f"estilo vod: playlist longa com ENDLIST; s0 em {time.time() - t:.1f} s ({len(s0) // 1000} KB)")

        req("POST", "/api/nav/tecla", {"t": 40})
        e = esperar(lambda e: abs(((e.get("video") or {}).get("t") or 0) - 40) < 3, 5)
        ok(abs(((e.get("video") or {}).get("t") or 0) - 40) < 3, f"seek da TV chega ao vídeo da página ({(e.get('video') or {}).get('t')})")
        tecla("playpause")
        e = esperar(lambda e: (e.get("video") or {}).get("pausado"), 5)
        ok((e.get("video") or {}).get("pausado") is True, "play/pause da TV pausa o vídeo da página")
        time.sleep(3.5)                                  # a pause of 3.5 s: whole segments of a still picture
        tecla("playpause")
        e = esperar(lambda e: (e.get("video") or {}).get("pausado") is False, 5)
        time.sleep(2.5)
        st, plp, _ = req("GET", v2["hls"].replace("estilo=vod", "estilo=vivo"), bruto=True)
        plp = plp.decode(errors="replace")
        nums = [int(x[1:-3]) for x in plp.splitlines() if x.endswith(".ts")]
        ok("#EXT-X-DISCONTINUITY\n" in plp and any(b - a > 1 for a, b in zip(nums, nums[1:])),
           f"pausa cortada da transmissão: a playlist ao vivo pula os segmentos parados ({nums})")
        # the TV's player panel, no adapter here: the <video>'s speed as the one menu, a choice reaches the page
        st, op, _ = req("POST", "/api/nav/player", {"acao": "opcoes"}, espera=20)
        m = ((op or {}).get("menus") or [{}])[0]
        ok(st == 200 and m.get("id") == "velocidade" and [i["nome"] for i in m["itens"] if i.get("marcado")] == ["1x"],
           f"painel do player: menus da página respondem na hora ({st}, {m.get('id')}, {len(m.get('itens') or [])} itens)")
        st, op, _ = req("POST", "/api/nav/player", {"acao": "escolher", "menu": "velocidade", "item": 4}, espera=20)
        marc = [i["nome"] for i in ((op or {}).get("menus") or [{}])[0].get("itens", []) if i.get("marcado")]
        ok(st == 200 and marc == ["1,5x"] and js("return document.getElementById('v').playbackRate") == 1.5,
           f"painel do player: a escolha (1,5x) muda o vídeo da página ({st}, {marc})")
        js("document.getElementById('v').playbackRate = 1; return 1")
        tecla("voltar")
        e = esperar(lambda e: e.get("url", "").endswith("/index.html") and e.get("modo") == "nav", 10)
        ok(e.get("url", "").endswith("/index.html") and e.get("modo") == "nav",
           f"Voltar: página anterior, modo navegação ({e.get('modo')}, {e.get('url')}, {js('return history.length')})")
        js("location.href = 'video.html'; return 1")
        e = esperar(lambda e: (e.get("video") or {}).get("pausado") is False, 15)
        # another portal on the same profile that stops without having opened Firefox (the gate's test portals do)
        # must leave this one's alone (it killed the service's, under the TV, 2026-12-04)
        outro = subprocess.run([sys.executable, "-c", "import sys; sys.path.insert(0, sys.argv[1]); import navegador; "
                                "navegador.Navegador().encerrar()", str(RAIZ / "tools")],
                               env=dict(os.environ, NAVEGADOR_PASTA=str(pasta)), capture_output=True, text=True, timeout=30)
        time.sleep(1)
        vivo = subprocess.run(["pgrep", "-f", "--", f"--profile {pasta}"], capture_output=True, text=True).stdout.strip()
        ok(outro.returncode == 0 and vivo and js("return 1") == 1,
           f"outro portal que encerra sem ter aberto o Firefox não fecha o deste ({outro.returncode}, {bool(vivo)})")
        req("POST", "/api/nav/sair", {})
        time.sleep(1.5)

        def sobras():
            caps = subprocess.run(["pgrep", "-af", "x11grab"], capture_output=True, text=True).stdout
            caps = [c for c in caps.splitlines() if str(pasta) in c or f":{novas[0][1:] if novas else 'x'} " in c]
            ff = subprocess.run(["pgrep", "-af", "--", f"--profile {pasta}"], capture_output=True, text=True).stdout.strip()
            tela = [x for x in novas if os.path.exists(f"/tmp/.X11-unix/{x}")]
            return caps, ff, tela
        caps, ff, tela = sobras()
        ok(not caps and not ff and not tela, f"a TV saiu do app: Firefox, tela e capturas fechados na hora "
                                             f"(RAM do PC de volta) ({len(caps)}, {ff[:60]!r}, {tela})")
        st, _, _ = req("GET", "/api/nav/abrir?site=teste", espera=120)
        e = esperar(lambda e: e.get("url", "").endswith("/index.html"), 30)
        ok(st == 200 and e.get("url", "").endswith("/index.html"),
           f"abrir de novo: começa na página inicial do site, não onde parou ({e.get('url')})")
        novas = sorted(set(os.listdir("/tmp/.X11-unix")) - x11_antes) if os.path.isdir("/tmp/.X11-unix") else novas
        time.sleep(FECHA + 5)                   # no TV requests: the TV left without Back (Home key, TV off)
        caps, ff, tela = sobras()
        ok(not ff, f"sem a TV por {FECHA} s: Firefox fechado sozinho ({ff[:60]!r})")

        st1, _, _ = req("GET", "/api/nav/ext/comandos?espera=0&s=errado")
        st2, _, _ = req("POST", "/api/nav/comando", {"tipo": "js", "codigo": "return 1"})
        st3, _, _ = req("POST", "/api/nav/ext/estado", {"estado": {"modo": "video"}})
        st4, _, _ = req("POST", "/api/nav/tecla", {"tecla": "x; alert(1)"})
        ok(st1 == 403 and st2 == 404 and st3 == 403 and st4 == 400,
           f"sem o segredo: canal da extensão e comandos de teste recusados ({st1}, {st2}, {st3}, {st4})")

        portal.terminate()
        portal.wait(timeout=20)
        time.sleep(1)
        vivos = subprocess.run(["pgrep", "-af", str(pasta)], capture_output=True, text=True).stdout.strip()
        tela = [x for x in novas if os.path.exists(f"/tmp/.X11-unix/{x}")]
        sink = subprocess.run(["pactl", "list", "short", "sinks"], capture_output=True, text=True, env=amb_som).stdout if som else ""
        ok(not vivos and not tela and "openrange_nav_sim" not in sink,
           f"portal parado: Firefox, tela e capturas fechados, saída de som removida ({vivos[:80]!r}, {tela})")
    finally:
        if portal and portal.poll() is None:
            portal.kill()
        shutil.rmtree(tmp, ignore_errors=True)
    print(f"ERRO: {falhas} falha(s)" if falhas else "navegador ok")
    return 1 if falhas else 0


if __name__ == "__main__":
    sys.exit(main())
