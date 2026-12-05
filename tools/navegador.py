"""navegador.py — sites the TV can't play (DRM: Crunchyroll first) run in an invisible Firefox on the PC and are shown
on the TV (M4.1). Nothing appears on the PC's desktop and its speakers stay quiet: the PC stays usable.

- Display: a 1920x1080 X server of our own. Xvfb when the PC has it, else a rootful Xwayland inside a headless `cage`
  (Bazzite has no Xvfb; both checked 2026-12-04). Firefox is told to use X11 only: with WAYLAND_DISPLAY set it would
  open on the user's desktop.
- Browser: Firefox ESR (Mozilla's tarball, downloaded once to ~/.cache/openrange/navegador/firefox): ESR lets our
  unsigned extension in (xpinstall.signatures.required), Widevine downloads itself, and DRM'd video captured from
  its window is the real picture (Linux has no protected video path; checked with Shaka's Sintel, 2026-12-04).
  Its own profile (perfil/) keeps the user's logins. Zoom 1.5: the page lays out at 1280x720 CSS px, like the TV.
- Audio: a null sink (SINK) of the user's PipeWire/PulseAudio; Firefox plays into it (PULSE_SINK) and ffmpeg reads its
  monitor. Without the sink Firefox gets no sound server at all (never the PC's speakers).
- Extension (tools/navegador_ext/, packed here with this portal's port and a secret): D-pad navigation drawn in the
  page, the site's adapter, the video's state. Its background page long-polls /api/nav/ext/comandos for what the TV
  sends and posts the page's state to /api/nav/ext/estado (loopback + secret only).
- Navigation mode: the TV shows JPEG frames (ffmpeg x11grab → MJPEG, 1280x720, kept in memory); a frame request
  waits for a frame that differs from the one the TV has, so a key press shows up as soon as it is drawn.
- Video mode (the page plays a big video): the TV plays a live H.264 + AAC capture as HLS TS segments (1 s each),
  served as they are written, like tools/conversao.py's. Style "vivo" (sliding live playlist; the TV plays ~4.5 s
  behind) or "vod" (a long VOD playlist of segments still to come: tests only, it froze the TV for good). Pauses: the TV freezes its own <video> at
  once and plays on from its buffer when resumed (the stream is seconds behind the page); the "vivo" playlist leaves
  out the segments captured while the page was paused (a still picture) and marks the cut with
  EXT-X-DISCONTINUITY, so the TV's buffer runs straight from the pause into what came after it.
- Idle: captures stop when the TV stops asking; the page's video is paused when the TV leaves; Firefox and the
  display stop after PARADO_FECHA s without the TV.
Logs never carry page URLs' query strings (they may hold tokens)."""
import hashlib
import io
import json
import math
import os
import re
import secrets
import shutil
import signal
import subprocess
import tarfile
import threading
import time
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

import conversao

RAIZ = Path(__file__).resolve().parent.parent
EXT_FONTE = RAIZ / "tools" / "navegador_ext"
PASTA = Path(os.environ.get("NAVEGADOR_PASTA") or
             Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache") / "openrange" / "navegador")
# the Firefox ESR install (the simulation gate points it at the one already downloaded)
FIREFOX_DIR = Path(os.environ.get("NAVEGADOR_FIREFOX") or PASTA / "firefox")
FIREFOX_URL = "https://download.mozilla.org/?product=firefox-esr-latest-ssl&os=linux64&lang=en-US"
EXT_ID = "{4f8c2a1e-6b3d-4e0a-9c57-0e2d7a1b3c90}"   # the extension's id (a GUID; an e-mail-like one trips the privacy scan)
W, H = 1920, 1080                      # the browser's screen
TV_W, TV_H = 1280, 720                 # frames sent to the TV
QUADROS_Q = 6                          # MJPEG quality (2 best … 31): 4 ≈ 200 KB a frame, 6 ≈ 2/3 of that
ZOOM = 1.5                             # CSS px → screen px (the page lays out at 1280x720)
SINK = os.environ.get("NAVEGADOR_SINK") or "openrange_nav"   # the gate uses its own
QUADROS_FPS = 12
VIDEO_FPS = int(os.environ.get("NAVEGADOR_FPS") or 60)   # 24p films: a regular TV cadence, not 24→30 jumps
SEG = 1                                # seconds per live segment (the TV may ask 0.5 or 2: tests on the TV)
SEGS_OK = (0.5, 1.0, 2.0)
# The TV's player starts a live playlist at its FIRST segment (2026-12-04: 6 listed → ~8 s behind, 2 → ~4.5 s), so the
# window is what sets the delay; JANELA segments listed (the TV may ask 1–6 for tests)
JANELA = 6
VOD_SEGS = 4 * 3600                    # the "vod" style's playlist: 4 h
PARADO_QUADROS = 6                     # s without frame requests: the frame capture stops
PARADO_VIDEO = 10                      # s without segment requests: the live capture stops
# s without the TV: Firefox and the display stop (the TV page asks for its state at least every 20 s, so a minute of
# silence = it left without Back: the remote's Home key, the TV turned off)
PARADO_FECHA = int(os.environ.get("NAVEGADOR_FECHA") or 60)

# Sites the TV can open (the launcher's tile passes ?site=). The extension's adapters live in navegador_ext/sites.js.
SITES = {
    "crunchyroll": {"nome": "Crunchyroll", "url": "https://www.crunchyroll.com/", "dominios": ["crunchyroll.com"]},
}
if os.environ.get("NAVEGADOR_TESTE"):                  # the simulation gate's local test site
    SITES["teste"] = {"nome": "Teste", "url": os.environ["NAVEGADOR_TESTE"], "dominios": ["127.0.0.1"]}

PREFS = {
    "media.eme.enabled": True, "media.gmp-widevinecdm.enabled": True, "media.gmp-widevinecdm.visible": True,
    "media.autoplay.default": 0, "media.autoplay.blocking_policy": 0,
    "xpinstall.signatures.required": False, "extensions.autoDisableScopes": 0, "extensions.enabledScopes": 15,
    "extensions.startupScanScopes": 1,
    "layout.css.devPixelsPerPx": str(ZOOM), "general.smoothScroll": False, "ui.prefersReducedMotion": 1,
    "toolkit.cosmeticAnimations.enabled": False,
    "full-screen-api.allow-trusted-requests-only": False, "full-screen-api.warning.timeout": 0,
    "full-screen-api.transition-duration.enter": "0 0", "full-screen-api.transition-duration.leave": "0 0",
    "media.videocontrols.picture-in-picture.enabled": False,
    "media.videocontrols.picture-in-picture.video-toggle.enabled": False,
    "browser.translations.enable": False, "browser.translations.automaticallyPopup": False,
    "signon.rememberSignons": False, "dom.disable_beforeunload": True, "permissions.default.desktop-notification": 2,
    "geo.enabled": False, "cookiebanners.service.mode": 2, "cookiebanners.service.mode.privateBrowsing": 2,
    "intl.accept_languages": "pt-BR, pt, en-US, en",
    "browser.shell.checkDefaultBrowser": False, "browser.aboutwelcome.enabled": False,
    "trailhead.firstrun.didSeeAboutWelcome": True, "browser.startup.homepage_override.mstone": "ignore",
    "termsofuse.bypassNotification": True, "termsofuse.acceptedVersion": 999, "termsofuse.acceptedDate": "1764850000000",
    "datareporting.policy.dataSubmissionEnabled": False, "datareporting.policy.dataSubmissionPolicyBypassNotification": True,
    "toolkit.telemetry.reportingpolicy.firstRun": False, "app.update.auto": False, "app.update.enabled": False,
    "browser.sessionstore.resume_from_crash": False, "browser.sessionstore.max_resumed_crashes": 0,
    "browser.startup.couldRestoreSession.count": -1, "browser.tabs.warnOnClose": False,
    "browser.startup.page": 0, "browser.newtabpage.enabled": False,
    "browser.tabs.closeWindowWithLastTab": False, "browser.link.open_newwindow": 1,
    "browser.link.open_newwindow.restriction": 0,
    # we close Firefox by signal (the app closes with the TV): it counts those as crashed starts and, after a few,
    # relaunches itself in safe mode, extensions off → the TV never got the site (2026-12-04, recent_crashes 12)
    "toolkit.startup.max_resumed_crashes": -1, "toolkit.startup.recent_crashes": 0,
}

_base = {"porta": 80, "log": print}
_t = threading.Lock()
_mudou = threading.Condition(_t)        # the page's state or the command queue changed


def _log(m):
    _base["log"](f"navegador: {m}")


def configurar(porta_http, log=print):
    _base["porta"], _base["log"] = porta_http, log


def segredo():
    """Stable per install: packed into the extension (a new one would mean a new extension version every start)."""
    arq = PASTA / "segredo"
    try:
        s = arq.read_text().strip()
        if len(s) >= 32:
            return s
    except OSError:
        pass
    PASTA.mkdir(parents=True, exist_ok=True)
    s = secrets.token_hex(16)
    arq.write_text(s)
    arq.chmod(0o600)
    return s


def _runtime():
    """XDG_RUNTIME_DIR for cage and PipeWire (the system unit doesn't set it: the user's own one when it exists)."""
    r = os.environ.get("XDG_RUNTIME_DIR") or f"/run/user/{os.getuid()}"
    if os.path.isdir(r) and os.access(r, os.W_OK):
        return r
    r = PASTA / "run"
    r.mkdir(parents=True, exist_ok=True)
    r.chmod(0o700)
    return str(r)


def disponivel():
    """What is missing on this PC to run the browser (empty = ready, Firefox may still need its download)."""
    falta = []
    if not shutil.which("ffmpeg"):
        falta.append("ffmpeg")
    if not shutil.which("Xvfb") and not (shutil.which("cage") and shutil.which("Xwayland")):
        falta.append("Xvfb (ou cage + Xwayland)")
    return falta


class Navegador:
    def __init__(self):
        self.disp = None            # X display number
        self.proc_tela = None
        self.proc_ff = None
        self.modulo_som = None      # pactl module id of our sink (unloaded at the end)
        self.som = False
        self.fase = "parado"        # parado | baixando | abrindo | pronto | erro
        self.erro = ""
        self.visto = 0.0            # last request from the TV
        self.inicio = threading.Lock()
        # extension channel
        self.fila = []              # commands waiting for the extension
        self.prox_id = 1
        self.resultados = {}
        self.estado = {}            # the page's state, as the extension last reported it
        self.versao = 0             # bumped on every state change (the TV long-polls on it)
        self.ext_visto = 0.0
        # frames
        self.proc_q = None
        self.quadro = (0, b"", "")  # seq, jpeg, md5
        self.md5_enviado = ""       # the frame last sent to the TV
        self.site_url = ""          # the site the TV opened last
        self.saiu = False           # the TV left the app (Back at the site's start, or red)
        self.aberto_em = 0.0        # when the TV page last opened the app
        self.ext_ger = 0            # one per Firefox started: the extension's waits of an older one are void
        self.q_pedido = 0.0
        # live video
        self.proc_v = None
        self.sessao_v = None
        self.v_pedido = 0.0
        self.v_inicio = 0.0
        self.v_seg = SEG
        self.v_janela, self.v_inicio_hls = JANELA, None
        self.pausas = []            # [first, last] segments captured while the page was paused (last None: still)
        self.v_pausado = None       # the page's video paused, as last reported
        threading.Thread(target=self._zelador, daemon=True).start()

    # ---------- start / stop ----------
    def garantir(self):
        """Display, sound and Firefox up (blocks while starting; the first time includes Firefox's download)."""
        self.visto = time.time()
        self.saiu = False
        with self.inicio:
            if self.proc_ff and self.proc_ff.poll() is None and self._tela_viva():
                return True
            try:
                falta = disponivel()
                if falta:
                    raise RuntimeError("falta no PC: " + ", ".join(falta))
                self._baixar_firefox()
                self.fase = "abrindo"
                if not self._tela_viva():
                    self._iniciar_tela()
                self._iniciar_som()
                self._iniciar_firefox()
                self.fase, self.erro = "pronto", ""
                return True
            except Exception as e:
                self.fase, self.erro = "erro", str(e)
                _log(f"não abriu: {e}")
                return False

    def _tela_viva(self):
        return bool(self.disp and self.proc_tela and self.proc_tela.poll() is None
                    and os.path.exists(f"/tmp/.X11-unix/X{self.disp}"))

    def _baixar_firefox(self):
        exe = FIREFOX_DIR / "firefox"
        if exe.exists():
            return
        self.fase = "baixando"
        _log("baixando o Firefox ESR da Mozilla (uma vez, ~80 MB)")
        PASTA.mkdir(parents=True, exist_ok=True)
        FIREFOX_DIR.parent.mkdir(parents=True, exist_ok=True)
        tmp = FIREFOX_DIR.parent / "firefox.tar.xz.part"
        req = urllib.request.Request(FIREFOX_URL, headers={"User-Agent": "OpenRange"})
        with urllib.request.urlopen(req, timeout=60) as r, open(tmp, "wb") as f:
            shutil.copyfileobj(r, f, 1 << 20)
        with tarfile.open(tmp) as t:
            t.extractall(FIREFOX_DIR.parent, filter="tar")
        tmp.unlink()
        if not exe.exists():
            raise RuntimeError("o pacote do Firefox não tinha firefox/firefox")
        _log("Firefox ESR pronto")

    def _livre(self):
        for n in range(90, 140):
            if not os.path.exists(f"/tmp/.X11-unix/X{n}") and not os.path.exists(f"/tmp/.X{n}-lock"):
                return n
        raise RuntimeError("nenhum número de tela X livre")

    def _iniciar_tela(self):
        self._parar_tela()
        n = self._livre()
        env = {k: v for k, v in os.environ.items() if k not in ("WAYLAND_DISPLAY", "DISPLAY")}
        env["XDG_RUNTIME_DIR"] = _runtime()
        if shutil.which("Xvfb"):
            cmd = ["Xvfb", f":{n}", "-screen", "0", f"{W}x{H}x24", "-nolisten", "tcp"]
        else:
            env.update(WLR_BACKENDS="headless", WLR_LIBINPUT_NO_DEVICES="1", WLR_RENDERER="pixman")
            cmd = ["cage", "--", "Xwayland", f":{n}", "-geometry", f"{W}x{H}", "-fullscreen", "-nolisten", "tcp"]
        PASTA.mkdir(parents=True, exist_ok=True)
        self.proc_tela = subprocess.Popen(cmd, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                          stderr=open(PASTA / "tela.log", "wb"), start_new_session=True)
        for _ in range(100):
            if os.path.exists(f"/tmp/.X11-unix/X{n}"):
                break
            if self.proc_tela.poll() is not None:
                raise RuntimeError(f"a tela virtual não abriu ({cmd[0]}; veja {PASTA / 'tela.log'})")
            time.sleep(0.1)
        else:
            raise RuntimeError("a tela virtual não abriu em 10 s")
        time.sleep(0.3)
        self.disp = n
        _log(f"tela virtual :{n} ({cmd[0]}, {W}x{H})")

    def _pactl(self, *args):
        env = dict(os.environ, XDG_RUNTIME_DIR=_runtime())
        return subprocess.run(["pactl", *args], env=env, capture_output=True, text=True, timeout=10)

    def _iniciar_som(self):
        if self.som:
            return
        try:
            # one left by a portal that was killed: taken over, so closing the app removes it (it stayed in the
            # PC's sound menu for good, 2026-12-04)
            for linha in self._pactl("list", "short", "modules").stdout.splitlines():
                campos = linha.split("\t")
                if len(campos) > 2 and campos[1] == "module-null-sink" and f"sink_name={SINK} " in campos[2] + " ":
                    self.modulo_som, self.som = campos[0], True
                    return
            nome = "OpenRange-TV" if SINK == "openrange_nav" else "OpenRange-TV-teste"    # the gate's own
            r = self._pactl("load-module", "module-null-sink", f"sink_name={SINK}",
                            f"sink_properties=device.description={nome}")
            if r.returncode == 0:
                self.modulo_som, self.som = r.stdout.strip(), True
                _log(f"saída de som própria {SINK} (não toca no PC)")
            else:
                _log(f"sem saída de som própria ({r.stderr.strip()[:120]}): a TV fica sem som")
        except (OSError, subprocess.TimeoutExpired) as e:
            _log(f"sem pactl ({e}): a TV fica sem som")

    def _perfil(self):
        perfil = PASTA / "perfil"
        (perfil / "extensions").mkdir(parents=True, exist_ok=True)
        linhas = [f'user_pref("{k}", {json.dumps(v)});' for k, v in PREFS.items()]
        (perfil / "user.js").write_text("// written by tools/navegador.py on every start\n" + "\n".join(linhas) + "\n")
        for f in ("sessionstore.jsonlz4", "sessionCheckpoints.json"):
            (perfil / f).unlink(missing_ok=True)
        self._extensao(perfil / "extensions" / f"{EXT_ID}.xpi")
        return perfil

    def _extensao(self, destino):
        """Pack tools/navegador_ext with this portal's port and secret. The version follows the content, so Firefox
        takes a changed extension at its next start."""
        cfg = ("var OR_CFG = " + json.dumps({"porta": _base["porta"], "segredo": segredo(),
                                             "sites": {k: v["dominios"] for k, v in SITES.items()}}) + ";\n").encode()
        arquivos = {"config.js": cfg}
        for f in sorted(EXT_FONTE.rglob("*")):
            if f.is_file():
                arquivos[f.relative_to(EXT_FONTE).as_posix()] = f.read_bytes()
        h = hashlib.sha256(b"".join(k.encode() + v for k, v in sorted(arquivos.items()))).hexdigest()
        man = json.loads(arquivos["manifest.json"])
        man["version"] = f"1.{int(h[:6], 16)}.{int(h[6:12], 16) % 65536}"
        arquivos["manifest.json"] = json.dumps(man, indent=1).encode()
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            for nome, dados in arquivos.items():
                z.writestr(nome, dados)
        if not destino.exists() or destino.read_bytes() != buf.getvalue():
            destino.write_bytes(buf.getvalue())

    def _env_firefox(self, visivel=False):
        env = {k: v for k, v in os.environ.items() if k not in ("WAYLAND_DISPLAY", "DISPLAY", "PULSE_SINK")}
        env.update(XDG_RUNTIME_DIR=_runtime(), MOZ_CRASHREPORTER_DISABLE="1", MOZ_DISABLE_AUTO_SAFE_MODE="1")
        if not visivel:
            env.update(DISPLAY=f":{self.disp}", GDK_BACKEND="x11", MOZ_ENABLE_WAYLAND="0")
            if self.som:
                env["PULSE_SINK"] = SINK
            else:
                env["PULSE_SERVER"] = "unix:/nonexistent"     # no sound server rather than the PC's speakers
        return env

    def _iniciar_firefox(self):
        self._parar_firefox()
        with _mudou:
            self.estado = {}           # the old page is gone: /abrir must load the site again (it blanked, 2026-12-04)
            self.fila = []             # commands for the old page
            self.ext_ger += 1          # the old extension's waits end empty-handed
            _mudou.notify_all()
        perfil = self._perfil()
        cmd = [str(FIREFOX_DIR / "firefox"), "--profile", str(perfil), "--no-remote", "--kiosk",
               "--width", str(round(W / ZOOM)), "--height", str(round(H / ZOOM)), "about:blank"]   # CSS px
        self.proc_ff = subprocess.Popen(cmd, env=self._env_firefox(), stdin=subprocess.DEVNULL,
                                        stdout=subprocess.DEVNULL, stderr=open(PASTA / "firefox.log", "wb"),
                                        start_new_session=True)
        t0 = time.time()
        while time.time() - t0 < 30:                 # ready = the extension asked for commands
            if self.ext_visto > t0:
                _log(f"Firefox pronto em {time.time() - t0:.1f} s")
                return
            if self.proc_ff.poll() is not None:
                novo, t1 = None, time.time()
                while self.proc_ff.returncode == 0 and not novo and time.time() - t1 < 10:
                    novo = _dono_do_perfil(perfil)     # the relaunched one takes the profile's lock a moment later
                    time.sleep(0.2)
                if not novo:
                    raise RuntimeError(f"o Firefox fechou ao abrir (veja {PASTA / 'firefox.log'})")
                _log("o Firefox se reiniciou sozinho ao abrir: sigo com o novo")
                self.proc_ff = _Adotado(novo)
            time.sleep(0.1)
        raise RuntimeError("a extensão do OpenRange não respondeu em 30 s (Firefox aberto sem ela?)")

    def _parar_firefox(self):
        p, self.proc_ff = self.proc_ff, None
        _matar(p)
        perfil = PASTA / "perfil"
        dono = _dono_do_perfil(perfil)            # e.g. one that restarted itself: no --profile on its command line
        if dono:
            _matar(_Adotado(dono))
        if (perfil / "lock").is_symlink() or (perfil / "lock").exists():
            # another Firefox still using the profile (e.g. left from an earlier portal): stop it
            subprocess.run(["pkill", "-f", "--", f"--profile {perfil}"], capture_output=True)
            time.sleep(0.5)

    def _parar_tela(self):
        p, self.proc_tela = self.proc_tela, None
        _matar(p)
        self.disp = None

    def encerrar(self):
        self._parar_quadros()
        self._parar_video()
        # only a Firefox this portal started: any portal that stops (the gate's test portals too) runs this, and the
        # profile-wide cleanup in _parar_firefox killed the service's Firefox on the TV (2026-12-04)
        if self.proc_ff is not None:
            self._parar_firefox()
        self._parar_tela()
        if self.modulo_som:
            try:
                self._pactl("unload-module", self.modulo_som)
            except (OSError, subprocess.TimeoutExpired):
                pass
            self.modulo_som, self.som = None, False
        self.fase = "parado"

    def mostrar_no_pc(self):
        """The same profile in a normal window on the user's desktop (to log in to the sites). The invisible one is
        closed first (one profile, one Firefox); the TV opens it again when it needs it."""
        self.encerrar()
        if not (FIREFOX_DIR / "firefox").exists():
            self._baixar_firefox()
        env = self._env_firefox(visivel=True)
        rt = env["XDG_RUNTIME_DIR"]
        socks = sorted(p.name for p in Path(rt).glob("wayland-[0-9]") if p.is_socket()) if os.path.isdir(rt) else []
        if socks:
            env["WAYLAND_DISPLAY"] = socks[0]
        elif os.path.exists("/tmp/.X11-unix/X0"):
            env["DISPLAY"] = ":0"
        else:
            raise RuntimeError("não achei a tela do PC (sessão gráfica aberta?)")
        perfil = self._perfil()
        subprocess.Popen([str(FIREFOX_DIR / "firefox"), "--profile", str(perfil), "--no-remote",
                          *[v["url"] for v in SITES.values()]], env=env, stdin=subprocess.DEVNULL,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        _log("aberto no PC para entrar nas contas (o da TV volta quando ela pedir)")

    # ---------- extension channel ----------
    def comando(self, cmd):
        with _mudou:
            cid = self.prox_id
            self.prox_id += 1
            self.fila.append(dict(cmd, id=cid))
            _mudou.notify_all()
        return cid

    def resultado(self, cid, espera=10):
        fim = time.time() + espera
        with _mudou:
            while cid not in self.resultados and time.time() < fim:
                _mudou.wait(fim - time.time())
            return self.resultados.pop(cid, None)

    def ext_comandos(self, espera=20):
        # a wait of the Firefox that was closed may still sit here (its connection is dead): it must neither take the
        # commands meant for the new one nor make the new one look ready (both happened: the site never opened)
        ger = self.ext_ger
        self.ext_visto = time.time()
        fim = time.time() + espera
        with _mudou:
            while not self.fila and time.time() < fim and self.ext_ger == ger:
                _mudou.wait(min(1.0, fim - time.time()))
            if self.ext_ger != ger:
                return []
            fila, self.fila = self.fila, []
        return fila

    def ext_estado(self, dados):
        self.ext_visto = time.time()
        with _mudou:
            if "resultado" in dados:
                self.resultados[dados.get("id")] = dados["resultado"]
                if len(self.resultados) > 50:
                    self.resultados.pop(next(iter(self.resultados)))
            if isinstance(dados.get("estado"), dict):
                novo = dados["estado"]
                if novo.get("modo") != self.estado.get("modo"):
                    _log(f"modo {novo.get('modo')} ({_sem_query(novo.get('url', ''))})")
                pausado = (novo.get("video") or {}).get("pausado")
                if pausado is not None and pausado != self.v_pausado:
                    self.v_pausado = pausado
                    self._pausa(pausado)
                self.estado = novo
                self.versao += 1
            _mudou.notify_all()

    def estado_tv(self, desde, espera=20):
        """The page's state for the TV, waiting up to espera s for one newer than `desde`."""
        self.visto = time.time()
        fim = time.time() + espera
        with _mudou:
            while self.versao <= desde and time.time() < fim:
                _mudou.wait(min(1.0, fim - time.time()))
            return {"versao": self.versao, "fase": self.fase, "erro": self.erro, **self.estado}

    # ---------- frames ----------
    def quadro_novo(self, md5_tv, espera=2.0):
        """A JPEG frame different from the one the TV has (md5_tv; None = the last one sent here, for a TV page that
        loads frames as plain <img src> and can't read headers), or the current one after `espera` s."""
        self.visto = self.q_pedido = time.time()
        if not self._quadros_vivos():
            self._iniciar_quadros()
        if md5_tv is None:
            md5_tv = self.md5_enviado
        fim = time.time() + espera
        with _mudou:
            while (not self.quadro[1] or self.quadro[2] == md5_tv) and time.time() < fim:
                _mudou.wait(fim - time.time())
            q = self.quadro
        self.md5_enviado = q[2]
        return q

    def _quadros_vivos(self):
        return self.proc_q is not None and self.proc_q.poll() is None

    def _iniciar_quadros(self):
        with self.inicio:
            if self._quadros_vivos() or not self._tela_viva():
                return
            cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-f", "x11grab", "-draw_mouse", "0",
                   "-framerate", str(QUADROS_FPS), "-video_size", f"{W}x{H}", "-i", f":{self.disp}",
                   "-vf", f"scale={TV_W}:{TV_H}:flags=bicubic", "-c:v", "mjpeg", "-q:v", str(QUADROS_Q), "-f", "image2pipe", "-"]
            with _mudou:
                self.quadro = (self.quadro[0], b"", "")      # the last frame is old: wait for a fresh one
            self.proc_q = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                           stderr=subprocess.DEVNULL, start_new_session=True)
            threading.Thread(target=self._ler_quadros, args=(self.proc_q,), daemon=True).start()

    def _ler_quadros(self, p):
        buf = b""
        while True:
            d = p.stdout.read1(1 << 20) if hasattr(p.stdout, "read1") else p.stdout.read(65536)
            if not d:
                break
            buf += d
            while True:
                fim = buf.find(b"\xff\xd9")
                if fim < 0:
                    break
                jpg, buf = buf[:fim + 2], buf[fim + 2:]
                ini = jpg.find(b"\xff\xd8")
                if ini < 0:
                    continue
                jpg = jpg[ini:]
                md5 = hashlib.md5(jpg).hexdigest()
                with _mudou:
                    if md5 != self.quadro[2]:
                        self.quadro = (self.quadro[0] + 1, jpg, md5)
                        _mudou.notify_all()

    def _parar_quadros(self):
        p, self.proc_q = self.proc_q, None
        _matar(p)

    # ---------- live video ----------
    def video_sessao(self, seg=SEG, janela=JANELA, inicio=None):
        """A new live capture for the TV's video mode: its id (the old one stops)."""
        self.visto = self.v_pedido = time.time()
        with self.inicio:
            self._parar_video()
            sid = secrets.token_hex(6)
            pasta = PASTA / "hls" / sid
            shutil.rmtree(PASTA / "hls", ignore_errors=True)
            pasta.mkdir(parents=True)
            self.sessao_v = sid
            self.v_inicio = time.time()
            self.pausas, self.v_pausado = [], None
            self.v_seg = seg if seg in SEGS_OK else SEG
            self.v_janela = janela if isinstance(janela, int) and 1 <= janela <= 6 else JANELA
            self.v_inicio_hls = inicio if isinstance(inicio, float) and -10 <= inicio < 0 else None
            # the system unit has no XDG_RUNTIME_DIR: without it ffmpeg can't reach PipeWire's pulse socket
            self.proc_v = subprocess.Popen(self._cmd_video(pasta), stdin=subprocess.DEVNULL,
                                           stdout=subprocess.DEVNULL, stderr=open(pasta / "ffmpeg.err", "wb"),
                                           env=dict(os.environ, XDG_RUNTIME_DIR=_runtime()), start_new_session=True)
            threading.Thread(target=self._vigiar_video, args=(self.proc_v, pasta), daemon=True).start()
        _log(f"vídeo ao vivo {sid}: {VIDEO_FPS} fps, segmentos de {self.v_seg:g} s, janela {self.v_janela}{'' if self.v_inicio_hls is None else f', início {self.v_inicio_hls:g} s'}, {'com' if self.som else 'sem'} som, {conversao.codificador()}")
        return sid

    def _vigiar_video(self, p, pasta):
        p.wait()
        if p.returncode not in (0, -15, -9, 255):         # not stopped by us (SIGTERM → -15 or ffmpeg's own 255)
            try:
                err = (pasta / "ffmpeg.err").read_text(errors="replace").strip().splitlines()[-1:]
            except OSError:
                err = []
            _log(f"a captura ao vivo parou (código {p.returncode}): {err[0][:200] if err else 'sem mensagem'}")

    def _cmd_video(self, pasta):
        c = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-thread_queue_size", "64", "-f", "x11grab",
             "-draw_mouse", "0", "-framerate", str(VIDEO_FPS), "-video_size", f"{W}x{H}", "-i", f":{self.disp}"]
        if self.som:
            c += ["-thread_queue_size", "1024", "-f", "pulse", "-i", f"{SINK}.monitor"]
        else:
            c += ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"]
        if conversao.codificador() == "nvenc":
            c += ["-c:v", "h264_nvenc", "-preset", "p4", "-tune", "ll", "-rc", "cbr", "-b:v", "12M", "-maxrate", "12M",
                  "-bufsize", "12M", "-bf", "0"]
        else:
            c += ["-c:v", "libx264", "-preset", "veryfast", "-tune", "zerolatency", "-b:v", "8M", "-maxrate", "8M",
                  "-bufsize", "8M"]
        c += ["-pix_fmt", "yuv420p", "-profile:v", "high", "-g", str(int(VIDEO_FPS * self.v_seg)),
              "-force_key_frames", f"expr:gte(t,n_forced*{self.v_seg})", "-c:a", "aac", "-b:a", "192k", "-ac", "2",
              "-ar", "48000", "-f", "hls", "-hls_time", str(self.v_seg), "-hls_list_size", "0", "-start_number", "0",
              "-hls_segment_type", "mpegts", "-hls_flags", "temp_file",
              "-hls_segment_filename", str(pasta / "s%d.ts"), str(pasta / "ff.m3u8")]
        return c

    def _pausa(self, pausado):
        """The page paused or resumed: the segments wholly captured in between are cut from the live playlist (the
        one being written at the pause keeps its still tail, the one at the resume its still head: ≤ 1 s each)."""
        if not self._video_vivo() or not self.sessao_v:
            return
        feitos = self._feitos(PASTA / "hls" / self.sessao_v)
        k = feitos[-1] + 1 if feitos else 0                 # the segment being written now
        if pausado:
            if not self.pausas or self.pausas[-1][1] is not None:
                self.pausas.append([k + 1, None])
        elif self.pausas and self.pausas[-1][1] is None:
            if k - 1 >= self.pausas[-1][0]:
                self.pausas[-1][1] = k - 1
                _log(f"vídeo ao vivo: pausa cortada da transmissão (segmentos {self.pausas[-1][0]}–{k - 1})")
            else:
                self.pausas.pop()                             # too short to cut a whole segment

    def _cortado(self, k):
        return any(ini <= k and (fim is None or k <= fim) for ini, fim in self.pausas)

    def _video_vivo(self):
        return self.proc_v is not None and self.proc_v.poll() is None

    def _feitos(self, pasta):
        try:
            return [int(x) for x in re.findall(r"^s(\d+)\.ts$", (pasta / "ff.m3u8").read_text(), re.M)]
        except OSError:
            return []

    def playlist(self, sid, estilo):
        self.visto = self.v_pedido = time.time()
        if sid != self.sessao_v:
            return None
        pasta = PASTA / "hls" / sid
        if estilo == "vod":
            dur = f"{self.v_seg:.3f}"
            linhas = ["#EXTM3U", "#EXT-X-VERSION:3", f"#EXT-X-TARGETDURATION:{math.ceil(self.v_seg)}", "#EXT-X-PLAYLIST-TYPE:VOD",
                      "#EXT-X-MEDIA-SEQUENCE:0"]
            for k in range(int(VOD_SEGS / self.v_seg)):
                linhas += [f"#EXTINF:{dur},", f"s{k}.ts"]
            return "\n".join(linhas + ["#EXT-X-ENDLIST", ""])
        for _ in range(60):                            # live: wait for the first 2 segments
            feitos = self._feitos(pasta)
            if len(feitos) >= min(2, self.v_janela) or not self._video_vivo():
                break
            time.sleep(0.1)
        # sequence numbers count the kept segments only, so they stay the same from one reload to the next
        mantidos = [k for k in self._feitos(pasta) if not self._cortado(k)]
        ini = max(0, len(mantidos) - self.v_janela)
        cortes = [i for i in range(1, len(mantidos)) if mantidos[i] != mantidos[i - 1] + 1]
        linhas = ["#EXTM3U", "#EXT-X-VERSION:3", f"#EXT-X-TARGETDURATION:{math.ceil(self.v_seg)}", f"#EXT-X-MEDIA-SEQUENCE:{ini}",
                  f"#EXT-X-DISCONTINUITY-SEQUENCE:{sum(1 for i in cortes if i <= ini)}"]
        if self.v_inicio_hls is not None:
            linhas.append(f"#EXT-X-START:TIME-OFFSET={self.v_inicio_hls:.1f}")
        for i in range(ini, len(mantidos)):
            if i > ini and i in cortes:
                linhas.append("#EXT-X-DISCONTINUITY")
            linhas += [f"#EXTINF:{self.v_seg:.3f},", f"s{mantidos[i]}.ts"]
        return "\n".join(linhas + [""])

    def servir_segmento(self, h, sid, k):
        """Segment k of the live capture, sent as it is written (headers at once: the TV drops a request after
        2 s without them)."""
        self.visto = self.v_pedido = time.time()
        if sid != self.sessao_v:
            return conversao._simples(h, 404, b"sessao de video encerrada")
        pasta = PASTA / "hls" / sid
        arq, tmp = pasta / f"s{k}.ts", pasta / f"s{k}.ts.tmp"
        h.send_response(200)
        h.send_header("Content-Type", "video/mp2t")
        h.send_header("Cache-Control", "no-store")
        h.send_header("Access-Control-Allow-Origin", "*")
        h.send_header("Connection", "close")
        h.end_headers()
        if h.command == "HEAD":
            return
        t0, f, parcial = time.time(), None, False
        while f is None:
            for caminho, p in ((arq, False), (tmp, True)):
                try:
                    f, parcial = open(caminho, "rb"), p
                    break
                except FileNotFoundError:
                    pass
            if f is not None:
                break
            if not self._video_vivo() or sid != self.sessao_v or time.time() - t0 > 30 or conversao._fechou(h):
                return
            self.v_pedido = time.time()
            time.sleep(0.03)
        with f:
            while True:
                dados = f.read(256 * 1024)
                if dados:
                    h.wfile.write(dados)
                    continue
                if not parcial or not conversao._mesmo(tmp, f):
                    resto = f.read()
                    if resto:
                        h.wfile.write(resto)
                    break
                if not self._video_vivo() or time.time() - t0 > 30:
                    break
                time.sleep(0.03)
        espera = time.time() - t0
        if k == 0:
            _log(f"vídeo ao vivo {sid}: 1º segmento enviado {time.time() - self.v_inicio:.1f} s após o início")
        # segments far behind are no longer needed
        for velho in pasta.glob("s*.ts"):
            m = re.fullmatch(r"s(\d+)\.ts", velho.name)
            if m and int(m.group(1)) < k - 30:
                velho.unlink(missing_ok=True)
        return espera

    def _parar_video(self):
        p, self.proc_v = self.proc_v, None
        _matar(p)

    # ---------- housekeeping ----------
    def tv_saiu(self):
        """The TV left the app: Firefox, its display and its sound go away (the PC's RAM back), and the next open
        starts on the site's first page, like an app (user, 2026-12-04; every site of this browser)."""
        if time.time() - self.aberto_em < 3:
            return                             # a reload's late "left" after the new page already opened: ignored
        _log("a TV saiu do app: Firefox fechado")
        self.saiu = True                       # the janitor must not take it for a crash and open it again
        with self.inicio:
            self.encerrar()

    def _zelador(self):
        while True:
            time.sleep(2)
            agora = time.time()
            try:
                if self._quadros_vivos() and agora - self.q_pedido > PARADO_QUADROS:
                    self._parar_quadros()
                if self._video_vivo() and agora - self.v_pedido > PARADO_VIDEO:
                    _log(f"vídeo ao vivo {self.sessao_v}: parado (a TV não pede mais)")
                    self._parar_video()
                if self.proc_ff and agora - self.visto > PARADO_FECHA:
                    _log(f"fechado ({PARADO_FECHA} s sem a TV)")
                    self.encerrar()
                elif self.proc_ff and self.proc_ff.poll() is not None:
                    _log(f"o Firefox fechou sozinho (código {self.proc_ff.returncode})")
                    self.proc_ff = None
                    self.fase = "parado"
                    # the TV is on it (seen in the last 30 s): open it again on the same site, the TV page keeps going
                    # (once, 2026-12-04, Firefox closed itself a second after its first start with a changed extension)
                    if agora - self.visto < 30 and self.site_url and not self.saiu and self.garantir():
                        self.comando({"tipo": "abrir", "url": self.site_url})
                        _log("Firefox aberto de novo (a TV estava nele)")
            except Exception as e:      # never let the janitor die
                _log(f"zelador: {e}")

    def resumo(self):
        return {"fase": self.fase, "erro": self.erro, "falta": disponivel(),
                "firefox": (FIREFOX_DIR / "firefox").exists(), "tela": self.disp, "som": self.som,
                "modo": self.estado.get("modo"), "site": _sem_query(self.estado.get("url", ""))}


class _Adotado:
    """A Firefox we didn't start ourselves: the one that took over when the one we started relaunched itself (it
    exits 0 and a new process holds the profile; seen with its safe-mode restart, 2026-12-04). Popen-like enough for
    _matar and the janitor."""
    def __init__(self, pid):
        self.real = pid
        self.pid, self.grupo = pid, False
        try:
            g = os.getpgid(pid)
            if g != os.getpgrp():            # its own group (never ours): _matar signals the whole group
                self.pid, self.grupo = g, True
        except OSError:
            pass
        self.returncode = None

    def poll(self):
        if self.returncode is None and not Path(f"/proc/{self.real}").exists():
            self.returncode = 0
        return self.returncode

    def wait(self, timeout=None):
        fim = time.time() + (timeout or 1e9)
        while self.poll() is None:
            if time.time() > fim:
                raise subprocess.TimeoutExpired("firefox", timeout)
            time.sleep(0.1)
        return self.returncode


def _dono_do_perfil(perfil):
    """The pid of the Firefox holding the profile's lock (symlink "ip:+pid"), if it is alive and ours."""
    try:
        pid = int(os.readlink(perfil / "lock").rsplit("+", 1)[1])
        exe = os.readlink(f"/proc/{pid}/exe")
    except (OSError, ValueError, IndexError):
        return None
    return pid if Path(exe).resolve().parent == FIREFOX_DIR.resolve() else None


def _matar(p):
    if p and p.poll() is None:
        sinal = os.killpg if getattr(p, "grupo", True) else os.kill
        try:
            sinal(p.pid, signal.SIGTERM)
            p.wait(timeout=5)
        except (OSError, subprocess.TimeoutExpired):
            try:
                sinal(p.pid, signal.SIGKILL)
            except OSError:
                pass


def _sem_query(url):
    s = urllib.parse.urlsplit(url or "")
    return f"{s.netloc}{s.path}" if s.netloc else ""


NAV = Navegador()


# ---------- HTTP (called by tools/portal.py) ----------
def _json(h, corpo, status=200):
    conversao._simples(h, status, json.dumps(corpo, ensure_ascii=False).encode(), "application/json; charset=utf-8")


def _local(h):
    return h.client_address[0] == "127.0.0.1"


def get(h, caminho, q):
    """GET /api/nav/…"""
    um = lambda k, d="": q.get(k, [d])[0]
    if caminho == "/api/nav/ext/comandos":
        if not (_local(h) and um("s") == segredo()):
            return _json(h, {"erro": "não autorizado"}, 403)
        return _json(h, NAV.ext_comandos(float(um("espera", "20"))))
    if caminho == "/api/nav/abrir":
        site = SITES.get(um("site"))
        if site:
            NAV.site_url, NAV.aberto_em = site["url"], time.time()
        if not site:
            return _json(h, {"erro": "site desconhecido"}, 404)
        if not NAV.garantir():
            return _json(h, {"erro": NAV.erro, "fase": NAV.fase}, 503)
        url = NAV.estado.get("url", "")
        if not any(urllib.parse.urlsplit(url).netloc.endswith(d) for d in site["dominios"]) or um("inicio") == "1":
            NAV.comando({"tipo": "abrir", "url": site["url"]})
        NAV.comando({"tipo": "tv"})                    # the TV is (back) on it: the extension resends its state
        return _json(h, {"ok": True, "versao": NAV.versao})
    if caminho == "/api/nav/estado":
        return _json(h, NAV.estado_tv(int(um("desde", "0") or 0), float(um("espera", "20"))))
    if caminho == "/api/nav/quadro":
        tem = um("tem")
        antes = NAV.md5_enviado
        seq, jpg, md5 = NAV.quadro_novo(None if tem == "ultimo" else tem, float(um("espera", "2")))
        if tem == "ultimo" and md5 == antes:
            jpg = b""                # the <img> way: nothing new = 204, the TV keeps its frame and asks again
        h.send_response(200 if jpg else 204)
        h.send_header("Content-Type", "image/jpeg")
        h.send_header("Content-Length", str(len(jpg)))
        h.send_header("Cache-Control", "no-store")
        h.send_header("X-Quadro", md5)
        h.send_header("Access-Control-Allow-Origin", "*")
        h.send_header("Access-Control-Expose-Headers", "X-Quadro")
        h.end_headers()
        if h.command != "HEAD":
            h.wfile.write(jpg)
        return
    if caminho == "/api/nav/video":
        if not NAV._tela_viva():
            return _json(h, {"erro": "navegador parado"}, 503)
        try:
            seg = float(um("seg") or SEG)
            janela = int(um("janela") or JANELA)
            inicio = float(um("inicio")) if um("inicio") else None
        except ValueError:
            seg, janela, inicio = SEG, JANELA, None
        sid = NAV.video_sessao(seg, janela, inicio)
        estilo = "vod" if um("estilo") == "vod" else "vivo"
        return _json(h, {"hls": f"/api/nav/hls/{sid}/index.m3u8?estilo={estilo}"})
    m = re.fullmatch(r"/api/nav/hls/([0-9a-f]{12})/(index\.m3u8|s(\d+)\.ts)", caminho)
    if m:
        if m.group(3) is None:
            pl = NAV.playlist(m.group(1), um("estilo"))
            if pl is None:
                return conversao._simples(h, 404, b"sessao de video encerrada")
            return conversao._simples(h, 200, pl.encode(), "audio/mpegurl")
        NAV.servir_segmento(h, m.group(1), int(m.group(3)))
        return
    if caminho == "/api/nav/resultado" and _local(h) and um("s") == segredo():      # tools/navctl.py
        return _json(h, NAV.resultado(int(um("id", "0") or 0), float(um("espera", "10"))))
    return _json(h, {"erro": "não encontrado"}, 404)


def post(h, caminho, corpo):
    """POST /api/nav/…"""
    try:
        dados = json.loads(corpo or b"{}")
    except ValueError:
        return _json(h, {"erro": "json inválido"}, 400)
    if not isinstance(dados, dict):
        return _json(h, {"erro": "json inválido"}, 400)
    if caminho == "/api/nav/ext/estado":
        if not (_local(h) and dados.get("s") == segredo()):
            return _json(h, {"erro": "não autorizado"}, 403)
        NAV.ext_estado(dados)
        return _json(h, {"ok": True})
    if caminho == "/api/nav/tecla":
        NAV.visto = time.time()
        tecla = dados.get("tecla")
        if tecla in ("playpause", "tela-cheia"):           # to the frame with the video
            cmd = {"tipo": "video", "acao": "alternar" if tecla == "playpause" else "tela-cheia"}
        elif isinstance(tecla, str) and re.fullmatch(r"[a-z-]{1,16}", tecla):
            cmd = {"tipo": "tecla", "tecla": tecla}
        elif isinstance(dados.get("texto"), str):
            cmd = {"tipo": "texto", "texto": dados["texto"][:500], "enviar": bool(dados.get("enviar"))}
        elif isinstance(dados.get("t"), (int, float)):
            cmd = {"tipo": "seek", "t": float(dados["t"])}
        else:
            return _json(h, {"erro": "nada a enviar"}, 400)
        return _json(h, {"id": NAV.comando(cmd)})
    if caminho == "/api/nav/player":                    # the TV's player panel: the site's menus, answered at once
        NAV.visto = time.time()
        acao = dados.get("acao")
        if acao not in ("opcoes", "escolher", "proximo"):
            return _json(h, {"erro": "ação desconhecida"}, 400)
        cmd = {"tipo": "player", "acao": acao}
        if acao == "escolher":
            if not isinstance(dados.get("menu"), str) or not isinstance(dados.get("item"), int):
                return _json(h, {"erro": "menu/item"}, 400)
            cmd.update(menu=dados["menu"][:200], item=dados["item"])
        r = NAV.resultado(NAV.comando(cmd), 12)
        return _json(h, r if r is not None else {"erro": "a página não respondeu"}, 200 if r is not None else 504)
    if caminho == "/api/nav/sair":
        NAV.tv_saiu()
        return _json(h, {"ok": True})
    # tools/navctl.py: any command, "js" included, only with the secret (a web page in the PC's own browser can POST
    # to 127.0.0.1, but can't read ~/.cache/openrange/navegador/segredo)
    if caminho == "/api/nav/comando" and _local(h) and dados.pop("s", None) == segredo():
        return _json(h, {"id": NAV.comando(dados)})
    return _json(h, {"erro": "não encontrado"}, 404)
