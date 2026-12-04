"""conversao.py — the PC converts what the TV can't play (AV1, above 1080p, HDR, DTS/TrueHD audio…) into HLS
with TS segments, the one adaptive format its native player takes (docs/tv-platform.md, "Video").

How a video gets here: before setting <video src>, the app asks the portal (/api/video/decidir for Jellyfin,
/openrange/video/decidir for Nuvio TV), which reads the MKV header (tools/mkvfiltro.py); when motivo() names
something the TV can't play, the app plays <prefix>/<sid>/index.m3u8 instead. (A redirect to the playlist doesn't
work: the TV's player treats a URL as HLS only when "m3u8" is in it — 2026-12-04, error 4 right after fetching the
playlist.) Duration, seeking and resume come from the playlist.

- The playlist lists the whole video in SEG-second segments, from the duration in the file's header (or ffprobe).
- Segments are made on demand by one ffmpeg per session. A request for a segment far from what ffmpeg is producing
  (a seek) restarts it there: input seek, timestamps shifted to the segment's start (-output_ts_offset), keyframes
  forced every SEG seconds so segments start on them and line up across restarts (checked: each starts within one
  frame of k·SEG).
- ffmpeg reads the file through the portal itself (/api/video, internal key), so the embedded subtitles keep being
  read on the way as before (mkvfiltro's Leitor) and the origin's redirects/first bytes are handled in one place.
- ffmpeg is paused (SIGSTOP) when it gets AHEAD segments ahead of the TV, segments the TV is done with are deleted,
  and an idle session's ffmpeg is stopped; the segments it made stay until the session expires.
- Encoder: NVENC when the PC has an NVIDIA card that ffmpeg can use, else libx264. With NVENC, codecs NVDEC decodes
  stay on the GPU: scale_cuda (above 1080p → fits 1920x1080) and HDR (PQ/HLG) tone-mapped by tonemap_opencl when
  OpenCL works (else zscale + tonemap on the CPU, at 1080p); a GPU run that dies before its first segment falls back
  to the CPU path. 4K HDR on the RTX 3060: 7.8× realtime, first segment 2.4 s (CPU path: ~2×, 3.8–4.7 s). Audio
  becomes AAC stereo, the chosen track only.
- One TV plays one video: a conversion it stopped asking for while another plays is stopped after LARGADA s; the
  other audio tracks' conversions of a source are stopped as soon as one is asked for (an audio switch).
- On/off: config/openrange.json "conversao": {"ativa": true}, read on every request (control panel, "Apps").
The source URL carries tokens: it is never logged and never part of a session's path (sid is a hash)."""
import hashlib
import json
import os
import re
import secrets
import select
import shutil
import signal
import socket
import subprocess
import threading
import time
import urllib.parse
from pathlib import Path

SEG = 4                                  # seconds per segment
BASE_TS = 10                             # added to every timestamp: never negative (the muxer would shift run 0)
AHEAD = 45                               # segments ffmpeg may run ahead of the TV (3 min) before it is paused
ATRAS = 45                               # segments kept behind the TV's last request
PARADO_MATA = 120                        # s without requests: ffmpeg stopped
PARADO_ESQUECE = 4 * 3600                # s without requests: session and its files gone
MAX_ATIVAS = 2                           # ffmpeg processes at once (the oldest is stopped)
LARGADA = 8                              # s without requests while another conversion plays: that one is dropped
# CONVERSAO_PASTA / CONVERSAO_CONFIG: the simulation gate's own (a test portal must not touch the real one's)
PASTA = Path(os.environ.get("CONVERSAO_PASTA") or
             Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache") / "openrange" / "conversao")
CONFIG = Path(os.environ.get("CONVERSAO_CONFIG") or Path(__file__).resolve().parent.parent / "config" / "openrange.json")
SEGREDO = secrets.token_hex(16)          # ffmpeg's own requests to /api/video carry it (loopback only)

VIDEO_OK = ("V_MPEG4/ISO/AVC", "V_MPEGH/ISO/HEVC", "V_VP9")
AUDIO_OK = ("A_AAC", "A_AC3", "A_EAC3", "A_MPEG/L3", "A_FLAC", "A_OPUS")   # docs/tv-platform.md "Video"
NOMES = {"V_AV1": "AV1", "V_MPEG2": "MPEG-2", "V_MPEG4/ISO/ASP": "MPEG-4 ASP", "V_MS/VFW/FOURCC": "VfW",
         "V_VP8": "VP8", "A_DTS": "DTS", "A_TRUEHD": "TrueHD", "A_VORBIS": "Vorbis", "A_OPUS": "Opus",
         "A_PCM/INT/LIT": "PCM", "A_MLP": "MLP"}

_sessoes = {}
_trava = threading.Lock()
_cfg = {"mtime": None, "ativa": True, "registro": False}
_base = {"url": "http://127.0.0.1:80", "log": print}
_cod = {}


def configurar(porta_http, log=print):
    """Called once by the portal: where ffmpeg reaches /api/video, the log, a clean work folder, the janitor."""
    global PASTA
    _base["url"] = f"http://127.0.0.1:{porta_http}"
    _base["log"] = log
    if not os.environ.get("CONVERSAO_PASTA"):
        PASTA = PASTA / str(porta_http)            # one folder per portal: a test portal never touches the service's
    shutil.rmtree(PASTA, ignore_errors=True)
    threading.Thread(target=_zelador, daemon=True).start()


def _log(m):
    _base["log"](f"conversão: {m}")


def ativa():
    """The panel's switch (config/openrange.json "conversao.ativa", default on), re-read when the file changes."""
    try:
        mt = CONFIG.stat().st_mtime_ns
        if mt != _cfg["mtime"]:
            _cfg["mtime"] = mt
            c = json.loads(CONFIG.read_text()).get("conversao") or {}
            _cfg["ativa"] = bool(c.get("ativa", True))
            _cfg["registro"] = bool(c.get("registro"))
    except (OSError, ValueError):
        pass
    return _cfg["ativa"]


def registro():
    """"conversao": {"registro": true} logs every segment request (for diagnosis; off by default)."""
    ativa()
    return _cfg["registro"]


def _mesmo(caminho, f):
    """Is this path still the file f has open?"""
    try:
        return os.stat(caminho).st_ino == os.fstat(f.fileno()).st_ino
    except OSError:
        return False


def _fechou(h):
    """Has the TV closed this request's connection (it gave up on the segment, e.g. after a seek)?"""
    try:
        if not select.select([h.connection], [], [], 0)[0]:
            return False
        return h.connection.recv(1, socket.MSG_PEEK) == b""
    except (OSError, ValueError):
        return True


def disponivel():
    return bool(shutil.which("ffmpeg") and shutil.which("ffprobe"))


def codificador():
    """'nvenc' when ffmpeg can encode H.264 on an NVIDIA card here, else 'x264' (tested once)."""
    if "v" not in _cod:
        try:
            r = subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i",
                                "color=s=256x144:d=0.2", "-c:v", "h264_nvenc", "-f", "null", "-"],
                               capture_output=True, timeout=20)
            _cod["v"] = "nvenc" if r.returncode == 0 else "x264"
        except (OSError, subprocess.TimeoutExpired):
            _cod["v"] = "x264"
        _log("codificador " + ("NVENC (placa NVIDIA)" if _cod["v"] == "nvenc" else "libx264 (processador)"))
    return _cod["v"]


# Codecs NVDEC decodes on cards that have NVENC (decode straight to GPU memory, then scale_cuda): from the MKV
# CodecID or ffprobe's codec_name. Anything else is decoded by the CPU (the frames aren't CUDA frames then).
NVDEC = ("V_AV1", "V_MPEGH/ISO/HEVC", "V_MPEG4/ISO/AVC", "V_VP9", "V_MPEG2", "av1", "hevc", "h264", "vp9", "mpeg2video")
TONEMAP_CPU = ("zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,"
               "zscale=t=bt709:m=bt709:r=tv,format=yuv420p")


def opencl():
    """Can ffmpeg tone-map HDR on the GPU (tonemap_opencl) here? Tested once. 4K HDR on the RTX 3060 (2026-12-04):
    CPU zscale/tonemap 1.9–2.2× realtime, first segment 3.8–4.7 s; OpenCL 7.8×, 2.4 s, same picture (PSNR 37 dB)."""
    if "ocl" not in _cod:
        try:
            r = subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-init_hw_device", "opencl=ocl",
                                "-filter_hw_device", "ocl", "-f", "lavfi", "-i", "color=s=256x144:d=0.2",
                                "-vf", "format=p010le,setparams=color_trc=smpte2084:color_primaries=bt2020:colorspace=bt2020nc,"
                                       "hwupload,tonemap_opencl=tonemap=hable:t=bt709:m=bt709:p=bt709:format=nv12,hwdownload,format=nv12",
                                "-f", "null", "-"], capture_output=True, timeout=30)
            _cod["ocl"] = r.returncode == 0
        except (OSError, subprocess.TimeoutExpired):
            _cod["ocl"] = False
        _log("HDR: tone-map " + ("na placa (OpenCL)" if _cod["ocl"] else "no processador"))
    return _cod["ocl"]


def estado():
    with _trava:
        n = sum(1 for s in _sessoes.values() if s.proc and s.proc.poll() is None)
    return {"ativa": ativa(), "disponivel": disponivel(), "codificador": _cod.get("v"), "convertendo": n}


def motivo(info, audio=-1):
    """Why the TV can't play this file as it is ('' = it can), from mkvfiltro.video()'s header summary."""
    if not info:
        return ""
    c = info.get("codec") or ""
    if not c.startswith(VIDEO_OK):
        return NOMES.get(c, c.replace("V_", "") or "vídeo desconhecido")
    if (info.get("largura") or 0) > 1920 or (info.get("altura") or 0) > 1088:
        return f"{info['largura']}x{info['altura']}"
    if info.get("hdr"):
        return "HDR"
    aud = info.get("audios") or []
    i = audio if 0 <= audio < len(aud) else info.get("audio_tv", 0)
    if aud and 0 <= i < len(aud) and not aud[i]["codec"].startswith(AUDIO_OK):
        return "áudio " + NOMES.get(aud[i]["codec"], aud[i]["codec"].replace("A_", ""))
    return ""


def de_url(url):
    """The newest session of a source URL (any audio): {motivo, codificador} for the page's notice, or None."""
    with _trava:
        ss = [s for s in _sessoes.values() if s.url == url]
    if not ss:
        return None
    s = max(ss, key=lambda x: x.criada)
    return {"motivo": s.motivo, "codificador": codificador()}


def sessao(url, audio, motivo_, info=None):
    """sid of the session converting `url` with its audio-th audio track (created on first use; ffmpeg started at
    the beginning so the first segment is on its way while the TV reads the playlist)."""
    sid = hashlib.sha256(f"{url}\0{audio}".encode()).hexdigest()[:20]
    with _trava:
        s = _sessoes.get(sid)
        if s:
            s.visto = time.time()
            return sid
        s = _sessoes[sid] = Sessao(sid, url, audio, motivo_, info or {})
    try:
        s.sondar()
    except Exception:
        with _trava:
            _sessoes.pop(sid, None)
        raise
    # Another audio track of the same source (an audio switch): the TV leaves the old one now, so its ffmpeg stops
    # now instead of after LARGADA (TV 2026-12-04, Elle 4K HDR: both on the card for 6 s, the switch took 17 s)
    with _trava:
        irmas = [x for x in _sessoes.values() if x is not s and x.url == url and x.proc and x.proc.poll() is None]
    for x in irmas:
        _parar(x, "a TV trocou de áudio")
    s.garantir(0)
    return sid


def responder(h, sid, nome):
    """GET <prefix>/<sid>/<nome> on the portal's handler h: the playlist or a segment."""
    with _trava:
        s = _sessoes.get(sid)
    if not s:
        return _simples(h, 404, b"sessao de conversao desconhecida")
    s.visto = time.time()
    if nome == "index.m3u8":
        return _simples(h, 200, s.playlist().encode(), "audio/mpegurl")   # what the TV took (Mux test streams)
    m = re.fullmatch(r"s(\d+)\.ts", nome)
    if not m or int(m.group(1)) >= s.n_segs():
        return _simples(h, 404, b"segmento inexistente")
    return s.servir(h, int(m.group(1)))


def _simples(h, status, corpo, ctype="text/plain; charset=utf-8"):
    h.send_response(status)
    h.send_header("Content-Type", ctype)
    h.send_header("Content-Length", str(len(corpo)))
    h.send_header("Cache-Control", "no-store")
    h.send_header("Access-Control-Allow-Origin", "*")
    h.end_headers()
    if h.command != "HEAD":
        h.wfile.write(corpo)


def entrada(url):
    """What ffmpeg reads: the source through the portal (subtitles read on the way; all hidden from ffmpeg)."""
    return f"{_base['url']}/api/video?" + urllib.parse.urlencode({"u": url, "leg": -1, "pc": SEGREDO})


class Sessao:
    def __init__(self, sid, url, audio, motivo_, info):
        self.sid, self.url, self.audio, self.motivo, self.info = sid, url, audio, motivo_, info
        self.pasta = PASTA / sid             # PASTA as configurar() left it
        self.criada = self.visto = time.time()
        self.proc = None
        self.inicio = 0                  # first segment of the running ffmpeg
        self.pedido = 0                  # last segment the TV asked for
        self.maior = -1                  # highest one asked for since ffmpeg (re)started: the TV's buffer front
        self.frente = None               # that front when ffmpeg was last restarted
        self.t_inicio = 0.0
        self.parado = False              # SIGSTOP'ed
        self.duracao = 0.0
        self.hdr = False
        self.dims = (0, 0)
        self.codec = str(info.get("codec") or "")
        self.gpu = None                  # decode/scale (and tone-map) on the GPU: decided when ffmpeg first starts
        self.trava = threading.Lock()

    # --- what the file is ---
    def sondar(self):
        """Duration, size and colour of the video: from the MKV header when it says (no time lost: the TV gives up on
        a request after ~6 s), else ffprobe through the portal."""
        t0 = time.time()
        i = self.info
        if i.get("duracao") and i.get("largura") and i.get("altura"):
            self.duracao, self.dims, self.hdr = float(i["duracao"]), (int(i["largura"]), int(i["altura"])), bool(i.get("hdr"))
            self.pasta.mkdir(parents=True, exist_ok=True)
            return self._anunciar(t0, "cabeçalho")
        r = subprocess.run(["ffprobe", "-v", "error", "-probesize", "2000000", "-analyzeduration", "0",
                            "-show_entries", "format=duration:stream=codec_type,codec_name,width,height,color_transfer",
                            "-of", "json", entrada(self.url)], capture_output=True, text=True, timeout=40)
        try:
            j = json.loads(r.stdout or "{}")
        except ValueError:
            j = {}
        self.duracao = float((j.get("format") or {}).get("duration") or 0)
        v = next((x for x in j.get("streams", []) if x.get("codec_type") == "video"), {})
        self.dims = (int(v.get("width") or self.info.get("largura") or 0), int(v.get("height") or self.info.get("altura") or 0))
        self.hdr = v.get("color_transfer") in ("smpte2084", "arib-std-b67") or bool(self.info.get("hdr"))
        self.codec = self.codec or str(v.get("codec_name") or "")
        if self.duracao <= 0:
            raise RuntimeError("ffprobe não leu a duração do vídeo")
        self.pasta.mkdir(parents=True, exist_ok=True)
        self._anunciar(t0, "ffprobe")

    def _anunciar(self, t0, fonte):
        _log(f"sessão {self.sid[:8]}: {self.motivo}, {self.dims[0]}x{self.dims[1]}{' HDR' if self.hdr else ''}, "
             f"{self.duracao / 60:.0f} min, áudio {self.audio + 1 if self.audio >= 0 else 'padrão'} "
             f"({fonte}, {time.time() - t0:.1f} s), {codificador()}")

    def n_segs(self):
        # a tail under 0.5 s joins the last segment: ffmpeg may make no segment of its own for it (the TV would wait)
        return max(1, int(-(-(self.duracao - 0.5) // SEG)))

    def playlist(self):
        n = self.n_segs()
        linhas = ["#EXTM3U", "#EXT-X-VERSION:3", f"#EXT-X-TARGETDURATION:{SEG}", "#EXT-X-MEDIA-SEQUENCE:0",
                  "#EXT-X-PLAYLIST-TYPE:VOD"]
        for k in range(n):
            d = SEG if k < n - 1 else max(0.1, self.duracao - SEG * (n - 1))
            linhas += [f"#EXTINF:{d:.3f},", f"s{k}.ts"]
        return "\n".join(linhas + ["#EXT-X-ENDLIST", ""])

    # --- ffmpeg ---
    def _filtros(self):
        w, h = self.dims
        tam = ""
        if w > 1920 or h > 1080:
            if w * 1080 >= h * 1920:
                w2, h2 = 1920, max(2, round(1920 * h / w / 2) * 2)
            else:
                w2, h2 = max(2, round(1080 * w / h / 2) * 2), 1080
            tam = f"{w2}:{h2}"
        f = ["setpts=PTS-STARTPTS"]
        if self.gpu:                       # CUDA frames: scaled on the GPU (NVENC has no 10-bit H.264: nv12)
            if not self.hdr:
                f.append(f"scale_cuda={tam + ':' if tam else ''}format=nv12")
            else:
                f.append(f"scale_cuda={tam + ':' if tam else ''}format=p010,hwdownload,format=p010le")
                f.append("hwupload,tonemap_opencl=tonemap=hable:desat=0:t=bt709:m=bt709:p=bt709:r=tv:format=nv12,"
                         "hwdownload,format=nv12" if opencl() else TONEMAP_CPU)
            return ",".join(f)
        if tam:
            f.append("scale=" + tam)
        f.append(TONEMAP_CPU if self.hdr else "format=yuv420p")
        return ",".join(f)

    def _comando(self, k):
        t = k * SEG
        cod = codificador()
        c = ["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", "-y"]
        if self.gpu is None:
            self.gpu = cod == "nvenc" and self.codec.startswith(NVDEC)
        if cod == "nvenc":
            c += ["-hwaccel", "cuda"]
            if self.gpu:
                c += ["-hwaccel_output_format", "cuda"]
                if self.hdr and opencl():
                    c += ["-init_hw_device", "opencl=ocl", "-filter_hw_device", "ocl"]
        c += ["-reconnect", "1", "-reconnect_on_network_error", "1", "-reconnect_delay_max", "5"]
        c += ["-ss", str(t)]                   # also at 0: the same timestamp path as after a seek (0.125 s apart otherwise)
        aud = self.audio if self.audio >= 0 else int(self.info.get("audio_tv") or 0)
        c += ["-i", entrada(self.url), "-map", "0:v:0", "-map", f"0:a:{aud}?",
              "-vf", self._filtros(), "-af", "asetpts=PTS-STARTPTS"]
        if cod == "nvenc":
            c += ["-c:v", "h264_nvenc", "-preset", "p4", "-rc", "vbr", "-cq", "23", "-b:v", "8M", "-maxrate", "12M",
                  "-bufsize", "16M", "-forced-idr", "1"]
        else:
            c += ["-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-maxrate", "12M", "-bufsize", "16M"]
        c += ["-profile:v", "high", "-g", "600", "-force_key_frames", f"expr:gte(t,n_forced*{SEG})",
              "-c:a", "aac", "-ac", "2", "-b:a", "192k", "-sn", "-dn", "-max_muxing_queue_size", "4096",
              "-output_ts_offset", str(t + BASE_TS), "-f", "hls", "-hls_time", str(SEG), "-hls_list_size", "0",
              "-start_number", str(k), "-hls_segment_type", "mpegts", "-hls_flags", "temp_file",   # s<k>.ts = complete
              "-hls_segment_filename", str(self.pasta / "s%d.ts"), str(self.pasta / f"ff{k}.m3u8")]
        return c

    def _parar_ffmpeg(self):
        p, self.proc = self.proc, None
        if p and p.poll() is None:
            try:
                p.send_signal(signal.SIGCONT)
                p.terminate()
                p.wait(timeout=5)
            except (OSError, subprocess.TimeoutExpired):
                p.kill()
        self.parado = False
        for f in self.pasta.glob("*.tmp"):      # the segment it was writing stays incomplete: never served as done
            f.unlink(missing_ok=True)

    def _iniciar(self, k):
        self.frente = self.maior if self.proc and self.maior >= 0 else None
        self.maior = k
        self._parar_ffmpeg()
        for f in self.pasta.glob("ff*.m3u8"):
            f.unlink(missing_ok=True)
        _limitar_ativas(self)
        self.inicio = k
        self.err = open(self.pasta / "ffmpeg.err", "wb")
        self.proc = subprocess.Popen(self._comando(k), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                     stderr=self.err, start_new_session=True)
        self.t_inicio = time.time()

    def _prontos(self):
        """Segment numbers ffmpeg has finished (listed in its own playlists)."""
        feitos = set()
        for f in self.pasta.glob("ff*.m3u8"):
            try:
                feitos.update(int(x) for x in re.findall(r"^s(\d+)\.ts$", f.read_text(), re.M))
            except OSError:
                pass
        return feitos

    def _produzindo(self):
        """The segment the running ffmpeg is on (None if it isn't running)."""
        if not self.proc or self.proc.poll() is not None:
            return None
        feitos = [x for x in self._prontos() if x >= self.inicio]
        return (max(feitos) + 1) if feitos else self.inicio

    def garantir(self, k):
        """Make sure segment k is done or on its way: restart ffmpeg at k unless it gets there soon."""
        with self.trava:
            if (self.pasta / f"s{k}.ts").exists():           # ffmpeg renames s<k>.ts.tmp when it is complete
                return
            atual = self._produzindo()
            if atual is not None and atual <= k <= atual + 2:
                if self.parado:
                    self._continuar()
                return
            # Right after a seek the TV may still ask for its old buffer front once more (TV 2026-12-04: 323 ↔ 364
            # ping-pong, each request restarting ffmpeg): that is no reason to leave the new position.
            if (atual is not None and self.frente is not None and abs(k - self.frente) <= 3
                    and time.time() - self.t_inicio < 5):
                return
            if atual is not None or self.proc:
                _log(f"sessão {self.sid[:8]}: pulo para {k * SEG // 60}:{k * SEG % 60:02d} (reinício no segmento {k})")
            self._iniciar(k)

    def _continuar(self):
        if self.proc and self.parado:
            try:
                self.proc.send_signal(signal.SIGCONT)
            except OSError:
                pass
            self.parado = False

    def servir(self, h, k):
        """Segment k, sent as it is written (no Content-Length): a whole segment takes longer than the TV waits
        right after a restart."""
        self.pedido = k
        t0 = time.time()
        reg = registro()
        if reg:
            _log(f"sessão {self.sid[:8]}: pedido s{k} (ffmpeg em {self._produzindo()}, desde {self.inicio})")
        self.garantir(k)
        self.maior = max(self.maior, k)
        _largadas(self)
        arq, tmp = self.pasta / f"s{k}.ts", self.pasta / f"s{k}.ts.tmp"
        # headers at once: the TV drops a segment request after 2.0 s without an answer (TV 2026-12-04, 4 tries
        # then the next segment), and the first segment after a restart takes 0.1–1.7 s
        h.send_response(200)
        h.send_header("Content-Type", "video/mp2t")
        h.send_header("Cache-Control", "no-store")
        h.send_header("Access-Control-Allow-Origin", "*")
        h.send_header("Connection", "close")
        h.end_headers()
        if h.command == "HEAD":
            return
        reinicios, f, parcial = 0, None, False
        while f is None:
            try:
                f, parcial = open(arq, "rb"), False
                break
            except FileNotFoundError:
                pass
            try:
                f, parcial = open(tmp, "rb"), True    # still being written: sent as it grows
                break
            except FileNotFoundError:
                pass
            p = self.proc
            if p is None or p.poll() is not None:
                if p is not None:
                    _log(f"sessão {self.sid[:8]}: ffmpeg parou antes do segmento {k}: {self._erro()}")
                    self.proc = None
                    if self.gpu and p.returncode and not (self.pasta / f"ff{self.inicio}.m3u8").exists():
                        self.gpu = False      # the GPU path failed on this file: the CPU path from now on
                        _log(f"sessão {self.sid[:8]}: conversão pela placa falhou, seguindo pelo processador")
                reinicios += 1
                if reinicios > 2:
                    _log(f"sessão {self.sid[:8]}: s{k} não saiu (a conversão falhou)")
                    return
                self.garantir(k)
            if time.time() - t0 > 30:
                _log(f"sessão {self.sid[:8]}: s{k} não ficou pronto em 30 s")
                return
            if _fechou(h):                    # the TV gave up on it (a seek): don't keep a thread waiting for it
                if reg:
                    _log(f"sessão {self.sid[:8]}: s{k} abandonado pela TV após {time.time() - t0:.1f} s")
                return
            time.sleep(0.05)
        espera = time.time() - t0
        enviados = 0
        with f:
            while True:
                dados = f.read(256 * 1024)
                if dados:
                    h.wfile.write(dados)
                    enviados += len(dados)
                    continue
                if not parcial or not _mesmo(tmp, f):  # renamed (complete: our file is the whole segment) or dropped
                    resto = f.read()
                    if resto:
                        h.wfile.write(resto)
                        enviados += len(resto)
                    break
                if self.proc is None or self.proc.poll() is not None or time.time() - t0 > 60:
                    break
                time.sleep(0.05)
        if reg:
            _log(f"sessão {self.sid[:8]}: s{k} enviado ({espera:.1f} s até o 1º byte, {time.time() - t0:.1f} s no total, "
                 f"{enviados / 1e6:.1f} MB)")
        elif k == self.inicio or espera > 2:
            _log(f"sessão {self.sid[:8]}: segmento {k} começou a sair em {espera:.1f} s ({enviados / 1e6:.1f} MB)")

    def _erro(self):
        try:
            texto = (self.pasta / "ffmpeg.err").read_text(errors="replace")
        except OSError:
            return "?"
        texto = re.sub(r"https?://\S+", "<url>", texto).strip().splitlines()
        return " | ".join(texto[-3:])[:300] or "sem mensagem"

    # --- upkeep (janitor thread) ---
    def cuidar(self, agora):
        with self.trava:
            vivo = self.proc is not None and self.proc.poll() is None
            if vivo and agora - self.visto > PARADO_MATA:
                self._parar_ffmpeg()
                vivo = False
            if vivo:
                atual = self._produzindo() or self.inicio
                if not self.parado and atual - self.pedido > AHEAD:
                    self.proc.send_signal(signal.SIGSTOP)
                    self.parado = True
                elif self.parado and atual - self.pedido < AHEAD - 10:
                    self._continuar()
            for f in self.pasta.glob("s*.ts"):
                m = re.fullmatch(r"s(\d+)\.ts", f.name)
                if m and int(m.group(1)) < self.pedido - ATRAS:
                    f.unlink(missing_ok=True)

    def encerrar(self):
        with self.trava:
            self._parar_ffmpeg()
        shutil.rmtree(self.pasta, ignore_errors=True)


def encerrar_tudo():
    """Every ffmpeg stopped and the work folder removed (the portal is going down)."""
    with _trava:
        todas = list(_sessoes.values())
        _sessoes.clear()
    for s in todas:
        try:
            s._parar_ffmpeg()
        except Exception:
            pass
    shutil.rmtree(PASTA, ignore_errors=True)


def _limitar_ativas(nova):
    with _trava:
        vivas = sorted((s for s in _sessoes.values() if s is not nova and s.proc and s.proc.poll() is None),
                       key=lambda s: s.visto)
    for s in vivas[:max(0, len(vivas) - (MAX_ATIVAS - 1))]:
        if s.trava.acquire(timeout=2):
            try:
                s._parar_ffmpeg()
            finally:
                s.trava.release()


def _largadas(ativa):
    """One TV plays one video: a conversion it stopped asking for while another one is being played is stopped now,
    not after PARADO_MATA (TV 2026-12-04: after Nuvio's audio switch the 4K conversion of the other track ran on, two
    4K ffmpeg on the card and CPU, segments 1.6 → 2.6 s each, restarts 4.6 → 8.3 s)."""
    agora = time.time()
    with _trava:
        outras = [s for s in _sessoes.values() if s is not ativa and s.proc and s.proc.poll() is None
                  and agora - s.visto > LARGADA]
    for s in outras:
        _parar(s, "a TV está em outra conversão")


def _parar(s, porque):
    if s.trava.acquire(timeout=2):
        try:
            s._parar_ffmpeg()
            _log(f"sessão {s.sid[:8]}: parada ({porque})")
        finally:
            s.trava.release()


def _zelador():
    while True:
        time.sleep(2)
        agora = time.time()
        with _trava:
            todas = list(_sessoes.items())
        for sid, s in todas:
            try:
                if agora - s.visto > PARADO_ESQUECE:
                    s.encerrar()
                    with _trava:
                        _sessoes.pop(sid, None)
                else:
                    s.cuidar(agora)
            except Exception as e:                          # the janitor must not die
                _log(f"zelador: {e}")
