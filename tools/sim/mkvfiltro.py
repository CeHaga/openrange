#!/usr/bin/env python3
"""mkvfiltro.py (sim) — the portal's /api/video against a fake media server: a MKV made by ffmpeg with two text
subtitles (English default, Portuguese), served with Range and behind a redirect (like debrid links). Checks that the
TV gets the same bytes but for the Tracks patches, that the subtitles' text is read on the way (/api/video/legenda), that ffprobe then sees no subtitle (leg=-1) or only the kept one
(leg=1), that Range slices match, that HEAD works and that non-video URLs are refused. Needs ffmpeg/ffprobe (skips
without them)."""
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
sys.path.insert(0, str(RAIZ / "tools"))
import mkvfiltro  # noqa: E402

P = {"http": 18187, "https": 18551, "celular": 18291, "jfweb": 18292, "midia": 18604}
falhas = 0


def ok(c, m):
    global falhas
    print(("  ok  " if c else "  ERRO ") + m)
    falhas += 0 if c else 1


def main():
    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        print("sem ffmpeg/ffprobe: pulado")
        return 0
    lw = [mkvfiltro.lingua_web({"lingua": l, "nome": n}) for l, n in
          [("und", "Portuguese (Brazilian)"), ("und", "Português"), ("und", "English SDH"), ("por", "Brasil"), ("und", "Forced")]]
    ok(lw == ["pt-BR", "pt", "en", "pt-BR", "und"], "idioma de faixa sem etiqueta (und) pelo nome: %s" % lw)
    tmp = Path(tempfile.mkdtemp(prefix="openrange-mkv-"))
    try:
        (tmp / "en.srt").write_text("1\n00:00:00,000 --> 00:00:04,000\nEnglish line\n")
        (tmp / "pt.srt").write_text("1\n00:00:00,000 --> 00:00:04,000\nLinha em português\n")
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=640x480:rate=25:duration=4",
                        "-f", "lavfi", "-i", "sine=duration=4", "-i", str(tmp / "en.srt"), "-i", str(tmp / "pt.srt"),
                        "-f", "lavfi", "-i", "anullsrc=duration=4:sample_rate=44100",
                        "-map", "0", "-map", "1", "-map", "4", "-map", "2", "-map", "3", "-c:v", "mpeg4", "-q:v", "1",
                        "-c:a", "mp2", "-c:s", "srt", "-metadata:s:a:0", "language=ita", "-metadata:s:a:1", "language=eng",
                        "-metadata:s:s:0", "language=eng", "-metadata:s:s:1", "language=por", "-disposition:s:0", "default",
                        str(tmp / "t.mkv")], check=True)
        orig = (tmp / "t.mkv").read_bytes()

        class Midia(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_HEAD(self):
                self.do_GET()

            def do_GET(self):
                if self.path.startswith("/Videos/r/stream.mkv"):           # the server redirects to the file host
                    self.send_response(302)
                    self.send_header("Location", f"http://127.0.0.1:{P['midia']}/arquivo/t.mkv?tok=x")
                    self.end_headers()
                    return
                if not self.path.startswith("/arquivo/t.mkv"):
                    self.send_response(404)
                    self.end_headers()
                    return
                m = re.match(r"bytes=(\d+)-(\d*)", self.headers.get("Range") or "")
                ini, fim = (int(m.group(1)), int(m.group(2)) if m.group(2) else len(orig) - 1) if m else (0, len(orig) - 1)
                fim = min(fim, len(orig) - 1)
                self.send_response(206 if m else 200)
                self.send_header("Content-Type", "video/x-matroska")
                self.send_header("Content-Length", str(fim - ini + 1))
                self.send_header("Accept-Ranges", "bytes")
                if m:
                    self.send_header("Content-Range", f"bytes {ini}-{fim}/{len(orig)}")
                self.end_headers()
                if self.command != "HEAD":
                    self.wfile.write(orig[ini:fim + 1])

        srv = http.server.ThreadingHTTPServer(("127.0.0.1", P["midia"]), Midia)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        env = dict(os.environ, DNS="0", PORTA_HTTP=str(P["http"]), PORTA_HTTPS=str(P["https"]), PORTA_CELULAR=str(P["celular"]),
                   PORTA_JFWEB=str(P["jfweb"]), PYTHONDONTWRITEBYTECODE="1")
        env.pop("INVOCATION_ID", None)
        portal = subprocess.Popen([sys.executable, str(RAIZ / "tools" / "portal.py")], cwd=RAIZ, env=env,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            for _ in range(50):
                try:
                    urllib.request.urlopen(f"http://127.0.0.1:{P['http']}/api/inicio", timeout=2)
                    break
                except OSError:
                    time.sleep(0.2)
            fonte = f"http://127.0.0.1:{P['midia']}/Videos/r/stream.mkv?Static=true&api_key=segredo"

            def pedir(leg, faixa=None, metodo="GET", u=fonte, aud=None):
                q = urllib.parse.urlencode(dict({"u": u, "leg": leg}, **({"aud": aud} if aud is not None else {})))
                req = urllib.request.Request(f"http://127.0.0.1:{P['http']}/api/video?{q}", method=metodo,
                                             headers={"Range": faixa} if faixa else {})
                try:
                    with urllib.request.urlopen(req, timeout=20) as r:
                        return r.status, dict(r.headers), r.read()
                except urllib.error.HTTPError as e:
                    return e.code, {}, b""

            def legendas(dados):
                (tmp / "x.mkv").write_bytes(dados)
                out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type:stream_tags=language", "-of", "json",
                                      str(tmp / "x.mkv")], capture_output=True, text=True).stdout
                return [s.get("tags", {}).get("language") for s in json.loads(out)["streams"] if s["codec_type"] == "subtitle"]

            ok(legendas(orig) == ["eng", "por"], f"MKV de teste com 2 legendas ({legendas(orig)})")
            st, h, todas = pedir(-1)
            dif = [i for i in range(min(len(todas), len(orig))) if todas[i] != orig[i]]
            ok(st == 200 and len(todas) == len(orig) and 0 < len(dif) <= 8 and max(dif) < 4096,
               f"leg=-1: mesmo tamanho, {len(dif)} bytes trocados no cabeçalho (depois do redirecionamento)")
            ok(legendas(todas) == [], f"leg=-1: o player não vê nenhuma legenda ({legendas(todas)})")
            subprocess.run(["ffmpeg", "-v", "error", "-i", str(tmp / "x.mkv"), "-f", "null", "-"], check=False)

            def falas(leg, desde=0, u=fonte):
                q = urllib.parse.urlencode({"u": u, "leg": leg, "desde": desde})
                with urllib.request.urlopen(f"http://127.0.0.1:{P['http']}/api/video/legenda?{q}", timeout=10) as r:
                    return json.loads(r.read())
            pt, en = falas(1), falas(0)
            ok(pt.get("n") == 1 and pt["cues"][0][2] == "Linha em português" and pt["cues"][0][:2] == [0.0, 4.0]
               and en["cues"][0][2] == "English line", f"/api/video/legenda: o texto das legendas do arquivo, lido de passagem ({pt} {en})")
            ok(falas(1, desde=1) == {"n": 1, "cues": []}, "/api/video/legenda?desde=n: só as falas novas")
            st, h, uma = pedir(1)
            ok(st == 200 and legendas(uma) == ["por"], f"leg=1: só a portuguesa ({legendas(uma)})")
            # two audio tracks (a tone, then silence): the TV plays only the first, so aud=1 swaps their numbers
            info = mkvfiltro.video_da_cabeca(orig[:mkvfiltro.CABECA])
            ok(info and info["largura"] == 640 and [a["lingua"] for a in info["audios"]] == ["it", "en"]
               and all(a["trocavel"] for a in info["audios"]) and info["audio_tv"] == 0, f"vídeo e áudios do cabeçalho ({info})")

            def volume(dados):
                (tmp / "a.mkv").write_bytes(dados)
                out = subprocess.run(["ffmpeg", "-v", "info", "-i", str(tmp / "a.mkv"), "-map", "0:a:0", "-af", "volumedetect",
                                      "-f", "null", "-"], capture_output=True, text=True).stderr
                m = re.search(r"max_volume: (-?[\d.]+|-inf) dB", out)
                return float(m.group(1)) if m and m.group(1) != "-inf" else -999.0
            st, h, troca = pedir(-1, aud=1)
            ok(st == 200 and len(troca) == len(orig) and volume(orig) > -30 and volume(troca) < -80 and legendas(troca) == [],
               f"aud=1: o 1º áudio do arquivo passa a tocar o 2º (silêncio; {volume(orig)} → {volume(troca)} dB), legendas ocultas")
            st, h, parte = pedir(-1, "bytes=1000-", aud=1)
            ok(st == 206 and parte == troca[1000:], f"aud=1 com Range: os mesmos bytes ({st} {len(parte)})")
            ok(len(orig) > mkvfiltro.CABECA, f"arquivo de teste maior que o começo guardado ({len(orig)} bytes)")
            # OpenSubtitles hash (Nuvio's subtitle addons): size + 64-bit sum of the first and last 64 KB
            import struct
            soma = len(orig)
            for bloco in (orig[:65536], orig[-65536:]):
                for (n,) in struct.iter_unpack("<Q", bloco):
                    soma = (soma + n) & 0xFFFFFFFFFFFFFFFF
            h = mkvfiltro.hash_os(fonte)
            ok(h and h["hash"] == "%016x" % soma and h["fileSize"] == len(orig), f"hash do OpenSubtitles do arquivo ({h})")
            st, h, parte = pedir(-1, "bytes=100-5000")
            ok(st == 206 and h.get("Content-Range", "").startswith("bytes 100-5000/") and parte == todas[100:5001],
               f"Range 100-5000: 206 e os mesmos bytes remendados ({st} {h.get('Content-Range')})")
            st, h, fim = pedir(-1, f"bytes={len(orig) - 1000}-")
            ok(st == 206 and fim == orig[-1000:], "Range no fim do arquivo: bytes originais")
            st, h, corpo = pedir(-1, metodo="HEAD")
            ok(st == 200 and corpo == b"" and h.get("Content-Length") == str(len(orig)), f"HEAD ({st} {h.get('Content-Length')})")
            ok(pedir(-1, u="http://127.0.0.1:1/etc/passwd")[0] == 400 and pedir(-1, u="file:///etc/passwd")[0] == 400,
               "URL que não é de vídeo Jellyfin recusada")
            log = (RAIZ / "logs" / "portal.log").read_text(errors="replace")[-20000:]
            ok("segredo" not in log, "o token da URL não vai para o portal.log")
        finally:
            portal.terminate()
            srv.shutdown()
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    print("ERRO: %d falha(s)" % falhas if falhas else "mkv ok")
    return 1 if falhas else 0


if __name__ == "__main__":
    sys.exit(main())
