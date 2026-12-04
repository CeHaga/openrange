#!/usr/bin/env python3
"""conversao.py (sim) — the PC's conversion of what the TV can't play (tools/conversao.py) through a test portal:
an AV1 MKV (two audio tracks: a tone, then silence; one text subtitle) and an H.264 one served by a fake media server
with Range. Checks: /api/video/decidir says HLS for AV1 and nothing for H.264; the playlist covers the duration in
SEG-second segments; segments are H.264 + AAC whose timestamps sit at k·SEG (also after a jump straight to a later
segment, which restarts ffmpeg there); aud=1 converts the second audio track; the file's subtitle is still read on
the way (/api/video/legenda); Nuvio TV's host gets /openrange/hls; the panel switch (config "conversao.ativa") turns
it off without a restart; no ffmpeg is left after the portal stops; the source URL's token never reaches the log.
Needs ffmpeg/ffprobe with an AV1 encoder (skips without them)."""
import http.server
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent.parent
P = {"http": 18197, "https": 18561, "celular": 18301, "jfweb": 18302, "midia": 18614}
SEG = 4
falhas = 0


def ok(c, m):
    global falhas
    print(("  ok  " if c else "  ERRO ") + m)
    falhas += 0 if c else 1


def ffmpeg_tem(encoder):
    r = subprocess.run(["ffmpeg", "-hide_banner", "-encoders"], capture_output=True, text=True)
    return re.search(r"\s" + re.escape(encoder) + r"\s", r.stdout) is not None


def main():
    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        print("sem ffmpeg/ffprobe: pulado")
        return 0
    av1 = "libsvtav1" if ffmpeg_tem("libsvtav1") else "libaom-av1" if ffmpeg_tem("libaom-av1") else ""
    if not av1:
        print("ffmpeg sem codificador AV1: pulado")
        return 0
    tmp = Path(tempfile.mkdtemp(prefix="openrange-conv-"))
    portal = srv = None
    try:
        (tmp / "pt.srt").write_text("1\n00:00:01,000 --> 00:00:03,000\nLinha convertida\n")
        base = ["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=25:duration=12",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=12", "-f", "lavfi", "-i", "anullsrc=duration=12:sample_rate=48000"]
        subprocess.run(base + ["-i", str(tmp / "pt.srt"), "-map", "0", "-map", "1", "-map", "2", "-map", "3",
                               "-c:v", av1] + (["-preset", "12"] if av1 == "libsvtav1" else ["-cpu-used", "8"]) +
                       ["-g", "50", "-c:a", "aac", "-c:s", "srt", "-metadata:s:a:0", "language=ita",
                        "-metadata:s:a:1", "language=eng", "-metadata:s:s:0", "language=por", str(tmp / "av1.mkv")], check=True,
                       capture_output=True)
        subprocess.run(base[:12] + ["-map", "0", "-map", "1", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac",
                                   str(tmp / "h264.mkv")], check=True)
        # big (noise) and served slowly: ffmpeg is still running while the TV seeks back over it
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "nullsrc=s=320x240:r=25:d=20,geq=random(1)*255:128:128",
                        "-f", "lavfi", "-i", "sine=frequency=440:duration=20", "-f", "lavfi", "-i",
                        "anullsrc=duration=20:sample_rate=48000", "-map", "0", "-map", "1", "-map", "2", "-c:v", av1] +
                       (["-preset", "12", "-crf", "20"] if av1 == "libsvtav1" else ["-cpu-used", "8", "-crf", "20"]) +
                       ["-g", "50", "-c:a", "aac", str(tmp / "lento.mkv")], check=True, capture_output=True)
        # HDR (PQ, 10-bit) above 1080p: scaled and tone-mapped (on the GPU when there is one)
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=2560x1440:rate=25:duration=4",
                        "-f", "lavfi", "-i", "sine=frequency=440:duration=4", "-vf",
                        "setparams=color_trc=smpte2084:color_primaries=bt2020:colorspace=bt2020nc,format=yuv420p10le", "-c:v", av1] +
                       (["-preset", "12"] if av1 == "libsvtav1" else ["-cpu-used", "8"]) +
                       ["-g", "50",
                        "-c:a", "aac", str(tmp / "hdr.mkv")], check=True, capture_output=True)
        arquivos = {n: (tmp / n).read_bytes() for n in ("av1.mkv", "h264.mkv", "lento.mkv", "hdr.mkv")}

        class Midia(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_HEAD(self):
                self.do_GET()

            def do_GET(self):
                m = re.match(r"/Videos/(\w+)/stream\.mkv", self.path)
                nome = m and {"av1": "av1.mkv", "h264": "h264.mkv", "lento": "lento.mkv", "hdr": "hdr.mkv"}.get(m.group(1))
                if not nome:
                    self.send_response(404)
                    self.end_headers()
                    return
                dados = arquivos[nome]
                r = re.match(r"bytes=(\d+)-(\d*)", self.headers.get("Range") or "")
                ini, fim = (int(r.group(1)), int(r.group(2)) if r.group(2) else len(dados) - 1) if r else (0, len(dados) - 1)
                fim = min(fim, len(dados) - 1)
                self.send_response(206 if r else 200)
                self.send_header("Content-Type", "video/x-matroska")
                self.send_header("Content-Length", str(fim - ini + 1))
                self.send_header("Accept-Ranges", "bytes")
                if r:
                    self.send_header("Content-Range", f"bytes {ini}-{fim}/{len(dados)}")
                self.end_headers()
                if self.command == "HEAD":
                    return
                if nome != "lento.mkv":
                    return self.wfile.write(dados[ini:fim + 1])
                for i in range(ini, fim + 1, 64 * 1024):      # ~2.5 MB/s: ~2× the video's pace
                    try:
                        self.wfile.write(dados[i:min(i + 64 * 1024, fim + 1)])
                    except OSError:
                        return
                    time.sleep(0.025)

        srv = http.server.ThreadingHTTPServer(("127.0.0.1", P["midia"]), Midia)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        cfg = tmp / "openrange.json"
        cfg.write_text(json.dumps({"conversao": {"ativa": True}}))
        pasta = tmp / "conversao"
        env = dict(os.environ, DNS="0", PORTA_HTTP=str(P["http"]), PORTA_HTTPS=str(P["https"]), PORTA_CELULAR=str(P["celular"]),
                   PORTA_JFWEB=str(P["jfweb"]), PYTHONDONTWRITEBYTECODE="1", VIDEO_LOCAL="1",
                   CONVERSAO_CONFIG=str(cfg), CONVERSAO_PASTA=str(pasta))
        env.pop("INVOCATION_ID", None)
        portal = subprocess.Popen([sys.executable, str(RAIZ / "tools" / "portal.py")], cwd=RAIZ, env=env,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(50):
            try:
                urllib.request.urlopen(f"http://127.0.0.1:{P['http']}/api/inicio", timeout=2)
                break
            except OSError:
                time.sleep(0.2)

        def get(caminho, host=None, bruto=False):
            req = urllib.request.Request(f"http://127.0.0.1:{P['http']}{caminho}", headers={"Host": host} if host else {})
            try:
                with urllib.request.urlopen(req, timeout=60) as r:
                    corpo = r.read()
                    return r.status, corpo if bruto else corpo.decode("utf-8", "replace")
            except urllib.error.HTTPError as e:
                return e.code, b"" if bruto else ""

        fonte = lambda n: f"http://127.0.0.1:{P['midia']}/Videos/{n}/stream.mkv?Static=true&api_key=segredo123"

        def decidir(n, aud=None, host=None, prefixo="/api"):
            q = urllib.parse.urlencode(dict({"u": fonte(n)}, **({"aud": aud} if aud is not None else {})))
            st, corpo = get(f"{prefixo}/video/decidir?{q}", host)
            return json.loads(corpo) if st == 200 and corpo else None

        def sondar(dados, nome):
            (tmp / nome).write_bytes(dados)
            out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=index,codec_type,codec_name:packet=pts_time,stream_index",
                                  "-of", "json", str(tmp / nome)], capture_output=True, text=True).stdout
            j = json.loads(out or "{}")
            cods = sorted({s["codec_name"] for s in j.get("streams", [])})
            iv = next((s["index"] for s in j.get("streams", []) if s.get("codec_type") == "video"), 0)
            pts = [float(p["pts_time"]) for p in j.get("packets", []) if p.get("stream_index") == iv and "pts_time" in p]
            return cods, (min(pts) if pts else None)

        def volume(dados):
            (tmp / "v.ts").write_bytes(dados)
            out = subprocess.run(["ffmpeg", "-v", "info", "-i", str(tmp / "v.ts"), "-map", "0:a:0", "-af", "volumedetect",
                                  "-f", "null", "-"], capture_output=True, text=True).stderr
            m = re.search(r"max_volume: (-?[\d.]+|-inf) dB", out)
            return float(m.group(1)) if m and m.group(1) != "-inf" else -999.0

        ok(decidir("h264") == {}, "H.264: a TV toca direto, sem conversão")
        d = decidir("av1")
        ok(bool(d and re.fullmatch(r"/api/hls/[0-9a-f]{20}/index\.m3u8", d.get("hls", "")) and d.get("motivo") == "AV1"),
           f"AV1: conversão pelo PC ({d})")
        st, pl = get(d["hls"]) if d else (0, "")
        segs = re.findall(r"^s(\d+)\.ts$", pl, re.M)
        ok(st == 200 and len(segs) == 3 and "#EXT-X-ENDLIST" in pl and "#EXT-X-PLAYLIST-TYPE:VOD" in pl,
           f"playlist VOD: {len(segs)} segmentos de {SEG} s para 12 s")
        pasta_hls = d["hls"].rsplit("/", 1)[0] if d else ""
        st0, s0 = get(pasta_hls + "/s0.ts", bruto=True)
        cods, pts0 = sondar(s0, "s0.ts")
        st2, s2 = get(pasta_hls + "/s2.ts", bruto=True)
        _, pts2 = sondar(s2, "s2.ts")
        ok(st0 == 200 and cods == ["aac", "h264"] and pts0 is not None and pts2 is not None and abs((pts2 - pts0) - 2 * SEG) < 0.05,
           f"segmentos H.264 + AAC alinhados em k·{SEG} s ({cods}, s0 {pts0}, s2 {pts2})")
        ok(volume(s0) > -30, f"áudio padrão: o 1º do arquivo (tom: {volume(s0)} dB)")
        d1 = decidir("av1", aud=1)
        ok(bool(d1 and d1["hls"] != d["hls"] and d1["hls"].endswith("?aud=1")), f"aud=1: outra sessão ({d1})")
        pasta1 = d1["hls"].split("?")[0].rsplit("/", 1)[0] if d1 else ""
        st, s2b = get(pasta1 + "/s2.ts", bruto=True)               # straight to the last segment: ffmpeg restarts there
        cods2, pts2b = sondar(s2b, "s2b.ts")
        ok(st == 200 and cods2 == ["aac", "h264"] and pts2b is not None and abs(pts2b - pts2) < 0.05,
           f"pulo direto ao 3º segmento: mesmo tempo que sem pulo ({pts2b} ≈ {pts2})")
        ok(volume(s2b) < -80, f"aud=1: o 2º áudio do arquivo (silêncio: {volume(s2b)} dB)")
        q = urllib.parse.urlencode({"u": fonte("av1"), "leg": 0})
        st, leg = get(f"/api/video/legenda?{q}")
        cues = json.loads(leg).get("cues", []) if st == 200 else []
        ok(any(c[2] == "Linha convertida" for c in cues), f"a legenda do arquivo continua lida pelo PC ({cues})")
        dn = decidir("av1", host="nuviotv.apps.openrange.lan", prefixo="/openrange")
        ok(bool(dn and dn.get("hls", "").startswith("/openrange/hls/")), f"Nuvio TV: /openrange/video/decidir → /openrange/hls ({dn})")
        st, pln = get(dn["hls"], host="nuviotv.apps.openrange.lan") if dn else (0, "")
        ok(st == 200 and "s0.ts" in pln, "Nuvio TV: a playlist no endereço do Nuvio")
        # A seek back over segments already deleted, while ffmpeg runs ahead (TV 2026-12-04: the PC waited for a
        # segment nobody would make; the TV gave up every 2 s), and a segment of the previous run after the restart
        # (its answer stayed open until the new run listed it)
        dl = decidir("lento")
        pl_ = dl["hls"].rsplit("/", 1)[0] if dl else ""
        sessao = pasta / pl_.rsplit("/", 1)[-1]
        st, a0 = get(pl_ + "/s0.ts", bruto=True)
        for _ in range(200):
            if (sessao / "s2.ts").exists():
                break
            time.sleep(0.05)
        rodando = bool(subprocess.run(["pgrep", "-f", str(sessao)], capture_output=True).stdout)
        (sessao / "s0.ts").unlink(missing_ok=True)                  # what the janitor does to segments far behind
        t = time.time()
        st, b0 = get(pl_ + "/s0.ts", bruto=True)
        t_volta = time.time() - t
        ok(rodando and st == 200 and len(b0) > 100000 and t_volta < 10,
           f"voltar a um segmento apagado com o ffmpeg adiante: reinicia ali ({t_volta:.1f} s, {len(b0) // 1000} KB)")
        t = time.time()
        st, b1 = get(pl_ + "/s1.ts", bruto=True)
        t_s1 = time.time() - t
        ok(st == 200 and len(b1) > 100000 and t_s1 < 1.5,
           f"segmento pronto da execução anterior: sai inteiro e a resposta termina ({t_s1:.1f} s, {len(b1) // 1000} KB)")
        # an audio switch: the other track's ffmpeg stops at once (TV 2026-12-04: both 4K runs on the card for 6 s)
        antes = bool(subprocess.run(["pgrep", "-f", str(sessao)], capture_output=True).stdout)
        da = decidir("lento", aud=1)
        depois = bool(subprocess.run(["pgrep", "-f", str(sessao)], capture_output=True).stdout)
        ok(bool(da) and antes and not depois, f"troca de áudio: a conversão do outro áudio para na hora ({antes} → {depois})")
        dh = decidir("hdr")
        st, sh = get(dh["hls"].rsplit("/", 1)[0] + "/s0.ts", bruto=True) if dh else (0, b"")
        (tmp / "hdr.ts").write_bytes(sh)
        pr = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                             "stream=codec_name,width,height,pix_fmt", "-of", "csv=p=0", str(tmp / "hdr.ts")],
                            capture_output=True, text=True).stdout.strip().splitlines()
        pr = pr[0].strip(",") if pr else ""
        ok(st == 200 and pr == "h264,1920,1080,yuv420p",
           f"HDR 2560x1440 10-bit: convertido para H.264 1920x1080 8-bit ({dh and dh.get('motivo')}; {pr or 'nada'})")
        time.sleep(0.05)
        cfg.write_text(json.dumps({"conversao": {"ativa": False}}))
        os.utime(cfg, ns=(time.time_ns() + 10**9, time.time_ns() + 10**9))
        ok(decidir("av1") == {}, "chave do painel desligada: nada é convertido (sem reiniciar)")
        portal.terminate()
        portal.wait(timeout=10)
        time.sleep(0.5)
        vivos = subprocess.run(["pgrep", "-f", str(pasta)], capture_output=True, text=True).stdout.split()
        ok(not vivos and not pasta.exists(), f"portal parado: nenhum ffmpeg ficou ({len(vivos)}) e a pasta saiu")
        log = (RAIZ / "logs" / "portal.log").read_text(errors="replace")[-40000:]
        ok("segredo123" not in log, "o token da URL não vai para o portal.log")
    finally:
        if portal and portal.poll() is None:
            portal.terminate()
        if srv:
            srv.shutdown()
        shutil.rmtree(tmp, ignore_errors=True)
    print("ERRO: %d falha(s)" % falhas if falhas else "conversão ok")
    return 1 if falhas else 0


if __name__ == "__main__":
    sys.exit(main())
