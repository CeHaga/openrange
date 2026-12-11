#!/usr/bin/env python3
"""mkvfiltro.py — a Matroska (MKV/WebM) video for the TV with its embedded subtitles switched off, byte for byte.

The TV's native player draws a MKV's embedded subtitle by itself (its default one, usually English) and exposes no
text track to JavaScript, so it can't be turned off from the page: with our own subtitle on top, both showed. The
portal (/api/video) proxies such a file and rewrites a few bytes of its Tracks header on the way:
  - every subtitle TrackEntry gets TrackType 0x21 ("metadata") and its CodecID's first letter X ("S_TEXT/UTF8" →
    "X_TEXT/UTF8"; demuxers like ffmpeg's go by CodecID): an unknown track, players skip it;
  - the one the user picked among the embedded ones (if any) stays a subtitle, with FlagDefault/FlagForced = 1, so the
    TV draws that one instead;
  - a CRC-32 element in Tracks becomes a Void element (same 1-byte ID length), so the edit doesn't break a checksum.
The TV draws none of them for us (it showed nothing when one was kept for it, and its font breaks accents), so
while the file streams through the PC the text of every embedded text subtitle is read from its blocks (Leitor) and
served to the page as cues (/api/video/legenda, `cues()`), which draws them with its own font.
Sizes and offsets never change, so Range requests (seeking) work as with the original file. The header is read once
per URL (first MiB) and the patches are cached; the final URL after redirects (debrid links) is cached too. A file with
nothing to change (not Matroska, no subtitles) is not proxied: the TV is redirected to it.

  python3 tools/mkvfiltro.py ARQUIVO.mkv [manter]     prints the subtitle tracks and the patches (debug)
"""
import re
import struct
import sys
import zlib
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import OrderedDict

CABECA = 1024 * 1024                       # bytes read to find Tracks
BLOCO = 256 * 1024
ID_EBML, ID_SEGMENT, ID_TRACKS, ID_CLUSTER = 0x1A45DFA3, 0x18538067, 0x1654AE6B, 0x1F43B675
ID_ENTRY, ID_TIPO, ID_PADRAO, ID_FORCADA, ID_CRC, ID_CODEC = 0xAE, 0x83, 0x88, 0x55AA, 0xBF, 0x86
ID_VOID = 0xEC
ID_NUMERO, ID_INFO, ID_ESCALA = 0xD7, 0x1549A966, 0x2AD7B1
ID_LINGUA, ID_BCP47, ID_NOME = 0x22B59C, 0x22B59D, 0x536E
ID_CODIFICACOES, ID_CODIFICACAO, ID_COMPRESSAO, ID_ALGORITMO, ID_AJUSTES = 0x6D80, 0x6240, 0x5034, 0x4254, 0x4255
TIPO_LEGENDA, TIPO_OCULTA, TIPO_AUDIO = 0x11, 0x21, 0x02
RE_VIDEO = re.compile(r"/Videos/[^/]+/stream(\.\w+)?$")


class Erro(Exception):
    pass


def _id(b, p):
    if p >= len(b):
        raise Erro("fim")
    x = b[p]
    n = 1
    while n <= 4 and not x & (0x80 >> (n - 1)):
        n += 1
    if n > 4 or p + n > len(b):
        raise Erro("id inválido")
    return int.from_bytes(b[p:p + n], "big"), n


def _tamanho(b, p):
    if p >= len(b):
        raise Erro("fim")
    x = b[p]
    n = 1
    while n <= 8 and not x & (0x80 >> (n - 1)):
        n += 1
    if n > 8 or p + n > len(b):
        raise Erro("tamanho inválido")
    v = x & (0xFF >> n)
    for k in range(1, n):
        v = (v << 8) | b[p + k]
    desconhecido = v == (1 << (7 * n)) - 1
    return (None if desconhecido else v), n


def _filhos(b, ini, fim):
    """(id, start of the element, start of its data, data size or None) of the elements in b[ini:fim]."""
    p = ini
    while p < fim:
        try:
            eid, ni = _id(b, p)
            tam, nt = _tamanho(b, p + ni)
        except Erro:
            return
        yield eid, p, p + ni + nt, tam
        if tam is None:
            return
        p += ni + nt + tam


ID_VIDEO, ID_LARGURA, ID_ALTURA = 0xE0, 0xB0, 0xBA
ID_COR, ID_TRANSFERENCIA = 0x55B0, 0x55BA          # Colour, TransferCharacteristics (16 = PQ, 18 = HLG: HDR)


def _entradas(cabeca):
    """Every TrackEntry in the file's first bytes, as {tipo, codec, lingua, nome, largura, altura}."""
    seg = next(((d, t) for eid, _, d, t in _filhos(cabeca, 0, len(cabeca)) if eid == ID_SEGMENT), None)
    if not seg:
        return
    ini, tam = seg
    fim = len(cabeca) if tam is None else min(len(cabeca), ini + tam)
    for eid, _, d, t in _filhos(cabeca, ini, fim):
        if eid == ID_CLUSTER:
            break
        if eid != ID_TRACKS or t is None or d + t > len(cabeca):
            continue
        for fid, _, fd, ft in _filhos(cabeca, d, d + t):
            if fid != ID_ENTRY or ft is None:
                continue
            e = {"tipo": None, "codec": "", "lingua": "eng", "nome": "", "largura": 0, "altura": 0, "padrao": 1, "hdr": False}
            for cid, _, cd, ct in _filhos(cabeca, fd, fd + ft):
                texto = lambda: bytes(cabeca[cd:cd + ct]).rstrip(b"\0").decode("utf-8", "replace")
                if cid == ID_TIPO and ct and ct <= 8:
                    e["tipo"] = int.from_bytes(cabeca[cd:cd + ct], "big")
                elif cid == ID_CODEC and ct:
                    e["codec"] = texto()
                elif cid in (ID_LINGUA, ID_BCP47) and ct:
                    e["lingua"] = texto()
                elif cid == ID_NOME and ct:
                    e["nome"] = texto()
                elif cid == ID_PADRAO and ct and ct <= 8:
                    e["padrao"] = int.from_bytes(cabeca[cd:cd + ct], "big")
                elif cid == ID_VIDEO and ct:
                    for vid, _, vd, vt in _filhos(cabeca, cd, cd + ct):
                        if vid in (ID_LARGURA, ID_ALTURA) and vt and vt <= 8:
                            e["largura" if vid == ID_LARGURA else "altura"] = int.from_bytes(cabeca[vd:vd + vt], "big")
                        elif vid == ID_COR and vt:
                            for kid, _, kd, kt in _filhos(cabeca, vd, vd + vt):
                                if kid == ID_TRANSFERENCIA and kt and kt <= 8:
                                    e["hdr"] = int.from_bytes(cabeca[kd:kd + kt], "big") in (16, 18)
            yield e


def video_da_cabeca(cabeca):
    """The first video track in the file's first bytes: {codec, largura, altura, audios}, or None. Lets the page warn
    about what this TV can't decode (AV1, above 1080p: sound only, black picture) and name the audio tracks (the TV's
    audioTracks only says "Audio Track")."""
    try:
        todas = list(_entradas(cabeca))
    except Erro:
        return None
    v = next((e for e in todas if e["tipo"] == 1), None)
    if not v:
        return None
    audios = [e for e in todas if e["tipo"] == TIPO_AUDIO]
    try:
        duracao = duracao_de(cabeca)
    except Erro:
        duracao = 0.0
    return {"codec": v["codec"], "largura": v["largura"], "altura": v["altura"], "hdr": v["hdr"], "duracao": duracao,
            "audio_tv": _audio_da_tv(audios),
            "audios": [{"codec": e["codec"], "lingua": lingua_web(e), "nome": e["nome"], "padrao": e["padrao"],
                        "trocavel": audio_trocavel(audios, i)} for i, e in enumerate(audios)]}


def faixas_de_legenda(cabeca, tipo=TIPO_LEGENDA):
    """Subtitle (or `tipo`) TrackEntries in the file's first bytes: [{tipo: (offset, size), padrao, forcada}], plus
    CRC offsets. Raises Erro if Tracks isn't complete in `cabeca`."""
    seg = next(((d, t) for eid, _, d, t in _filhos(cabeca, 0, len(cabeca)) if eid == ID_SEGMENT), None)
    if not seg:
        raise Erro("não é Matroska (sem Segment)")
    ini, tam = seg
    fim = len(cabeca) if tam is None else min(len(cabeca), ini + tam)
    for eid, _, d, t in _filhos(cabeca, ini, fim):
        if eid == ID_CLUSTER:
            break
        if eid != ID_TRACKS:
            continue
        if t is None or d + t > len(cabeca):
            raise Erro("Tracks não cabe no começo do arquivo")
        faixas, crcs = [], []
        for fid, fp, fd, ft in _filhos(cabeca, d, d + t):
            if fid == ID_CRC:
                crcs.append(fp)
            if fid != ID_ENTRY or ft is None:
                continue
            campos, compressao = {}, None
            for cid, cp, cd, ct in _filhos(cabeca, fd, fd + ft):
                if cid in (ID_TIPO, ID_PADRAO, ID_FORCADA, ID_NUMERO) and ct and ct <= 8:
                    campos[cid] = (cd, ct, int.from_bytes(cabeca[cd:cd + ct], "big"))
                elif cid == ID_CODEC and ct:
                    campos[cid] = (cd, ct, bytes(cabeca[cd:cd + ct]).rstrip(b"\0").decode("latin-1"))
                elif cid == ID_CRC:
                    crcs.append(cp)
                elif cid == ID_CODIFICACOES and ct:
                    compressao = _compressao(cabeca, cd, cd + ct)
                elif cid in (ID_LINGUA, ID_BCP47, ID_NOME) and ct and ct < 512:
                    campos[cid] = (cd, ct, bytes(cabeca[cd:cd + ct]).rstrip(b"\0").decode("utf-8", "replace"))
            if ID_TIPO in campos and campos[ID_TIPO][2] == tipo:
                faixas.append({"tipo": campos[ID_TIPO][:2], "padrao": campos.get(ID_PADRAO, (None, 0))[:2],
                               "forcada": campos.get(ID_FORCADA, (None, 0))[:2], "codec": campos.get(ID_CODEC, (None, 0))[0],
                               "numero": campos.get(ID_NUMERO, (0, 0, 0))[2], "numero_pos": campos.get(ID_NUMERO, (None, 0))[:2],
                               "padrao_valor": campos.get(ID_PADRAO, (0, 0, 1))[2], "codec_nome": campos.get(ID_CODEC, (0, 0, ""))[2],
                               "compressao": compressao, "lingua": campos.get(ID_BCP47, campos.get(ID_LINGUA, (0, 0, "eng")))[2],
                               "nome": campos.get(ID_NOME, (0, 0, ""))[2]})
        return faixas, crcs
    raise Erro("sem Tracks no começo do arquivo")


def _compressao(b, ini, fim):
    """A track's ContentEncodings → ("zlib", None) / ("tira", prefix bytes) / ("?", None); None if not compressed."""
    for eid, _, d, t in _filhos(b, ini, fim):
        if eid != ID_CODIFICACAO or t is None:
            continue
        for cid, _, cd, ct in _filhos(b, d, d + t):
            if cid != ID_COMPRESSAO or ct is None:
                continue
            algo, ajustes = 0, b""
            for kid, _, kd, kt in _filhos(b, cd, cd + ct):
                if kid == ID_ALGORITMO and kt:
                    algo = int.from_bytes(b[kd:kd + kt], "big")
                elif kid == ID_AJUSTES and kt:
                    ajustes = bytes(b[kd:kd + kt])
            return ("zlib", None) if algo == 0 else ("tira", ajustes) if algo == 3 else ("?", None)
    return None


def duracao_de(cabeca):
    """The Segment's Duration in seconds (Info → Duration × TimestampScale), 0 if the header doesn't say."""
    import struct
    seg = next(((d, t) for eid, _, d, t in _filhos(cabeca, 0, len(cabeca)) if eid == ID_SEGMENT), None)
    if seg:
        fim = len(cabeca) if seg[1] is None else min(len(cabeca), seg[0] + seg[1])
        for eid, _, d, t in _filhos(cabeca, seg[0], fim):
            if eid == ID_CLUSTER:
                break
            if eid == ID_INFO and t:
                for cid, _, cd, ct in _filhos(cabeca, d, min(d + t, len(cabeca))):
                    if cid == 0x4489 and ct in (4, 8):
                        v = struct.unpack(">f" if ct == 4 else ">d", bytes(cabeca[cd:cd + ct]))[0]
                        return max(0.0, v * escala_de(cabeca) / 1e9)
    return 0.0


def escala_de(cabeca):
    """The Segment's TimestampScale in ns (1 ms by default)."""
    seg = next(((d, t) for eid, _, d, t in _filhos(cabeca, 0, len(cabeca)) if eid == ID_SEGMENT), None)
    if seg:
        fim = len(cabeca) if seg[1] is None else min(len(cabeca), seg[0] + seg[1])
        for eid, _, d, t in _filhos(cabeca, seg[0], fim):
            if eid == ID_CLUSTER:
                break
            if eid == ID_INFO and t:
                for cid, _, cd, ct in _filhos(cabeca, d, min(d + t, len(cabeca))):
                    if cid == ID_ESCALA and ct and ct <= 8:
                        return int.from_bytes(cabeca[cd:cd + ct], "big") or 1000000
    return 1000000


def remendos(cabeca, manter=-1, audio=-1):
    """{absolute offset: new byte} that hide every embedded subtitle except the `manter`-th (0-based; -1 = none), and,
    with audio >= 0, make the TV play the audio-th audio track: the TV plays one (the first default), and its
    audioTracks lists just that one (TV 2026-12-03), so the page switches language by asking for the file again.
    Hiding the other audio tracks like subtitles stalls the TV's player (readyState 1 for good, data flowing), so the
    TrackNumbers of the TV's track and the chosen one are swapped instead: the chosen track's blocks then play
    through the TV's track. Only between tracks with the same CodecID (see audio_trocavel)."""
    faixas, crcs = faixas_de_legenda(cabeca)
    troca = _troca_de_audio(faixas_de_legenda(cabeca, TIPO_AUDIO)[0], audio) if audio >= 0 else None
    out = {}

    def valor(campo, v):
        pos, n = campo
        if pos is None:
            return
        for k, byte in enumerate(v.to_bytes(n, "big")):
            out[pos + k] = byte

    for i, f in enumerate(faixas):
        if i == manter:
            valor(f["padrao"], 1)
            valor(f["forcada"], 1)
        else:
            valor(f["tipo"], TIPO_OCULTA)
            if f["codec"] is not None:
                out[f["codec"]] = ord("X")
            valor(f["padrao"], 0)
            valor(f["forcada"], 0)
    if troca:
        a, b = troca
        valor(a["numero_pos"], b["numero"])
        valor(b["numero_pos"], a["numero"])
    if out:
        for c in crcs:
            out[c] = ID_VOID
    return out


def _audio_da_tv(audios):
    """The audio track the TV plays by itself: the first one flagged default, else the first."""
    return next((i for i, a in enumerate(audios) if a.get("padrao_valor", a.get("padrao", 1))), 0)


def audio_trocavel(audios, i):
    """Whether the i-th audio track can be played in place of the TV's own (same CodecID; see remendos)."""
    if not 0 <= i < len(audios):
        return False
    base = audios[_audio_da_tv(audios)]
    return audios[i]["codec_nome" if "codec_nome" in base else "codec"] == base["codec_nome" if "codec_nome" in base else "codec"]


def _troca_de_audio(audios, i):
    """(TV's track, chosen track) whose TrackNumbers to swap, or None (nothing to do, or not possible)."""
    base = _audio_da_tv(audios)
    if i == base or not audio_trocavel(audios, i):
        return None
    a, b = audios[base], audios[i]
    if a["numero_pos"][0] is None or b["numero_pos"][0] is None or a["numero_pos"][1] != b["numero_pos"][1]:
        return None
    return a, b


def aplicar(dados, inicio, mapa):
    """`dados` (bytes from absolute offset `inicio`) with the patches in `mapa` that fall inside it."""
    fim = inicio + len(dados)
    dentro = [(p, v) for p, v in mapa.items() if inicio <= p < fim]
    if not dentro:
        return dados
    b = bytearray(dados)
    for p, v in dentro:
        b[p - inicio] = v
    return bytes(b)


# --- subtitle text from the stream -------------------------------------------------------------------------
TEXTO = ("S_TEXT/", "S_SSA", "S_ASS", "D_WEBVTT")
_falas = OrderedDict()                       # url → {"faixas": [...], "escala": ns, "cues": {numero: Cues}}


class Cues:
    """One track's cues as they are read: kept in arrival order (the page asks for those after the ones it has)."""
    def __init__(self):
        self.lista, self.vistos = [], set()

    def por(self, ini, fim, texto):
        if ini not in self.vistos and texto:
            self.vistos.add(ini)
            self.lista.append((round(ini, 3), round(fim, 3), texto))


def _texto(faixa, dados):
    c = faixa.get("compressao")
    try:
        if c and c[0] == "zlib":
            dados = zlib.decompress(dados)
        elif c and c[0] == "tira":
            dados = c[1] + dados
        elif c:
            return ""
    except zlib.error:
        return ""
    t = dados.decode("utf-8", "replace").rstrip("\0").strip()
    if faixa["codec_nome"].startswith(("S_SSA", "S_ASS", "S_TEXT/SSA", "S_TEXT/ASS")):
        t = t.split(",", 8)[-1]                  # ReadOrder,Layer,Style,Name,MarginL,MarginR,MarginV,Effect,Text
        t = re.sub(r"\{[^}]*\}", "", t).replace("\\N", "\n").replace("\\n", "\n").replace("\\h", " ")
    return t.strip()


def _vint(b, p, marcador):
    """(value, length) of an EBML vint at b[p] (ID with its marker bits, size without), None if b ends first."""
    if p >= len(b):
        return None
    x, n = b[p], 1
    while n <= 8 and not x & (0x80 >> (n - 1)):
        n += 1
    if n > 8 or (marcador and n > 4):
        raise Erro("vint")
    if p + n > len(b):
        return None
    if marcador:
        return int.from_bytes(b[p:p + n], "big"), n
    v = x & (0xFF >> n)
    for k in range(1, n):
        v = (v << 8) | b[p + k]
    return (None if v == (1 << (7 * n)) - 1 else v), n


ID_TS, ID_SIMPLES, ID_GRUPO, ID_BLOCO, ID_DURACAO = 0xE7, 0xA3, 0xA0, 0xA1, 0x9B
CONTEM = {ID_CLUSTER, ID_GRUPO}
PULAR = {0xA7, 0xAB, 0xAF, 0xFA, 0xFB, 0xA4, 0x75A2, 0x75A1, 0x8E, 0xC8, ID_VOID, ID_CRC,
         0x1C53BB6B, 0x1254C367, 0x1941A469, 0x1043A770, 0x114D9B74, ID_INFO, ID_TRACKS}


class Leitor:
    """Reads the Clusters of a byte stream that starts anywhere in the file (a Range request) and stores the text
    blocks of the subtitle tracks in `estado["cues"]`. Resyncs on the next Cluster ID when lost."""
    def __init__(self, estado):
        self.faixas = {f["numero"]: f for f in estado["faixas"] if f["codec_nome"].startswith(TEXTO) and f["numero"]}
        self.cues, self.escala = estado["cues"], estado["escala"] / 1e9
        self.buf, self.pular, self.sinc, self.ts, self.pendente = bytearray(), 0, False, None, None

    def alimentar(self, dados):
        if not self.faixas:
            return
        if self.pular:
            n = min(self.pular, len(dados))
            self.pular -= n
            dados = dados[n:]
            if not dados:
                return
        self.buf += dados
        try:
            self._rodar()
        except Exception:                                  # never let a parsing problem stop the video
            self.buf, self.sinc, self.pendente = bytearray(), False, None
        if len(self.buf) > 4 * 1024 * 1024:
            self.buf, self.sinc = self.buf[-8:], False

    def _publicar(self):
        if self.pendente:
            n, ini, fim, t = self.pendente
            self.cues.setdefault(n, Cues()).por(ini, fim, t)
            self.pendente = None

    def _rodar(self):
        b, p = self.buf, 0
        while True:
            if not self.sinc:
                k = b.find(b"\x1f\x43\xb6\x75", p)
                if k < 0:
                    p = max(p, len(b) - 3)
                    break
                p, self.sinc, self.ts = k, True, None
            try:
                a = _vint(b, p, True)
                z = a and _vint(b, p + a[1], False)
            except Erro:
                self.sinc, p = False, p + 1
                continue
            if not a or not z:
                break
            (eid, ni), (tam, nt) = a, z
            h = ni + nt
            if eid in CONTEM:
                self._publicar()
                if eid == ID_CLUSTER:
                    self.ts = None
                p += h
                continue
            if tam is None or tam > 512 * 1024 * 1024 or (eid not in PULAR and eid not in (ID_TS, ID_SIMPLES, ID_BLOCO, ID_DURACAO)):
                self.sinc, p = False, p + 1                # not where we thought: look for the next Cluster
                continue
            if eid in (ID_TS, ID_DURACAO) or (eid in (ID_SIMPLES, ID_BLOCO) and tam <= 65536):
                if eid in (ID_TS, ID_DURACAO) and tam > 8:
                    self.sinc, p = False, p + 1
                    continue
                if p + h + tam > len(b):
                    break
                d = bytes(b[p + h:p + h + tam])
                p += h + tam
                if eid == ID_TS:
                    self._publicar()
                    self.ts = int.from_bytes(d, "big")
                elif eid == ID_DURACAO:
                    if self.pendente:
                        n, ini, _, t = self.pendente
                        self.pendente = (n, ini, ini + int.from_bytes(d, "big") * self.escala, t)
                    self._publicar()
                else:
                    self._publicar()
                    self._bloco(d)
                continue
            self._publicar()
            if p + h + tam <= len(b):
                p += h + tam
            else:
                self.pular, p = p + h + tam - len(b), len(b)
                break
        del b[:p]

    def _bloco(self, d):
        tn = _vint(d, 0, False)
        if not tn or tn[0] not in self.faixas or self.ts is None or len(d) < tn[1] + 3:
            return
        n = tn[1]
        if d[n + 2] & 0x06:                                # laced: not used for subtitles
            return
        rel = int.from_bytes(d[n:n + 2], "big", signed=True)
        ini = (self.ts + rel) * self.escala
        texto = _texto(self.faixas[tn[0]], d[n + 3:])
        self.pendente = (tn[0], ini, ini + 4.0, texto)


BCP47 = {"por": "pt", "pob": "pt-BR", "eng": "en", "spa": "es", "fre": "fr", "fra": "fr", "ger": "de", "deu": "de", "ita": "it",
         "jpn": "ja", "kor": "ko", "chi": "zh", "zho": "zh", "rus": "ru", "ara": "ar", "dut": "nl", "nld": "nl", "pol": "pl",
         "tur": "tr", "swe": "sv", "nor": "no", "dan": "da", "fin": "fi", "gre": "el", "ell": "el", "heb": "he", "hun": "hu",
         "cze": "cs", "ces": "cs", "rum": "ro", "ron": "ro", "ukr": "uk", "hin": "hi", "tha": "th", "vie": "vi", "ind": "id"}


# Track names → language, for files that tag every subtitle "und" (seen on the TV: 38 of them) — English and native
# names; the first match wins, so Brazilian Portuguese comes before plain Portuguese.
NOMES_LINGUA = [(r"bra[sz]il|pt-br|\bpob\b", "pt-BR"), (r"portugu", "pt"), (r"english|ingl[eê]s", "en"),
                (r"latin|latino|es-419", "es-419"), (r"spanish|espa[nñ]ol|castellano|espanhol", "es"),
                (r"french|fran[cç]ais|franc[eê]s", "fr"), (r"german|deutsch|alem[aã]o", "de"),
                (r"italian|italiano", "it"), (r"japanese|japon[eê]s|日本", "ja"), (r"korean|coreano|한국", "ko"),
                (r"chinese|chin[eê]s|中文", "zh"), (r"russian|русск|russo", "ru"), (r"arabic|[aá]rabe|عرب", "ar"),
                (r"dutch|nederlands|holand[eê]s", "nl"), (r"polish|polski|polon[eê]s", "pl"),
                (r"turkish|t[uü]rk", "tr"), (r"swedish|svenska|sueco", "sv"), (r"danish|dansk|dinamarqu", "da"),
                (r"norwegian|norsk|noruegu", "no"), (r"finnish|suomi|finland", "fi"), (r"greek|ελλην|grego", "el"),
                (r"hebrew|עברית|hebraico", "he"), (r"hungarian|magyar|h[uú]ngaro", "hu"),
                (r"czech|[cč]e[sš]tina|tcheco", "cs"), (r"romanian|rom[aâ]n", "ro"), (r"ukrainian|україн", "uk"),
                (r"hindi|हिन्दी", "hi"), (r"thai|ไทย|tailand", "th"), (r"vietnam", "vi"), (r"indonesia", "id")]


def lingua_web(f):
    """A subtitle track's language as a web page expects it (BCP 47), Brazilian Portuguese told apart by its name;
    untagged ("und") tracks get one from their name when it says."""
    l = (f.get("lingua") or "und").strip()
    l = BCP47.get(l.lower(), l)
    if l.lower() in ("und", "mis", "mul", "zxx", ""):
        nome = f.get("nome") or ""
        for padrao, codigo in NOMES_LINGUA:
            if re.search(padrao, nome, re.I):
                return codigo
        return "und"
    if l.lower() in ("pt", "por") and re.search(r"bra[sz]il|\bbr\b|pt-br|brasileiro", f.get("nome") or "", re.I):
        l = "pt-BR"
    return l


def faixas(url):
    """The embedded subtitles of a video that went through the PC: [{ordinal, lingua, nome, texto}], None if unknown."""
    with _trava:
        e = _falas.get(url)
    if not e:
        return None
    return [{"ordinal": i, "lingua": lingua_web(f), "nome": f.get("nome") or "", "texto": f["codec_nome"].startswith(TEXTO)
             and (f.get("compressao") or ("",))[0] != "?"} for i, f in enumerate(e["faixas"])]


def video(url):
    """{codec, largura, altura} of a video that went through the PC (Matroska), None if unknown."""
    with _trava:
        e = _falas.get(url)
    return e and e.get("video")


def cues(url, ordinal, desde=0):
    """(total, cues after the first `desde`) of the `ordinal`-th embedded subtitle of `url` read so far; (total, None)
    if that subtitle is not text (image subtitles can't be drawn by the page); (0, []) before the video started."""
    with _trava:
        e = _falas.get(url)
    if not e:
        return 0, []
    if not 0 <= ordinal < len(e["faixas"]):
        return 0, None
    f = e["faixas"][ordinal]
    if not f["codec_nome"].startswith(TEXTO) or (f.get("compressao") or ("",))[0] == "?":
        return 0, None
    c = e["cues"].get(f["numero"])
    lista = list(c.lista) if c else []
    return len(lista), lista[desde:]


# --- proxy ------------------------------------------------------------------------------------------------
_cache = OrderedDict()                      # (url, manter, audio) → (final url, patches, time)
# url → {"final", "cabeca" (first CABECA bytes), "total", "tipo", "quando"}: another subtitle/audio choice needs no new
# trip to the origin, and the start of the file goes out from here while the origin is opened for the rest. The TV
# gives up on a video whose first byte takes ~6 s (MEDIA_ERR 4; TV 2026-12-03, debrid links answering in 3+ s, twice).
_cabecas = OrderedDict()
_trava = threading.Lock()
VALIDADE = 3 * 3600


def _abrir(url, faixa=None, timeout=20):
    h = {"User-Agent": "OpenRange"}
    if faixa:
        h["Range"] = faixa
    return urllib.request.urlopen(urllib.request.Request(url, headers=h), timeout=timeout)


def preparar(url, manter, log=print, audio=-1):
    """(final url, patches) for `url`, read once and cached. Patches {} if the file isn't a readable Matroska."""
    chave = (url, manter, audio)
    with _trava:
        c = _cache.get(chave)
        # _falas keeps fewer videos than _cache: a cached video whose subtitle state was dropped is prepared again,
        # otherwise its cues are never read and the page shows no subtitle when the user goes back to it
        if c and time.time() - c[2] < VALIDADE and (not c[1] or url in _falas):
            if url in _falas:
                _falas.move_to_end(url)
            return c[0], c[1]
    final, mapa = url, {}
    try:
        with _trava:
            cab = _cabecas.get(url)
        if cab and time.time() - cab["quando"] < VALIDADE:
            final, cabeca = cab["final"], cab["cabeca"]
        else:
            with _abrir(url, f"bytes=0-{CABECA - 1}") as r:
                final = r.geturl()
                cabeca = r.read(CABECA)
                total = _total(r, len(cabeca))
                tipo = r.headers.get("Content-Type") or "video/x-matroska"
            with _trava:
                _cabecas[url] = {"final": final, "cabeca": cabeca, "total": total, "tipo": tipo, "quando": time.time()}
                _cabecas.move_to_end(url)
                while len(_cabecas) > 4:
                    _cabecas.popitem(last=False)
        mapa = remendos(cabeca, manter, audio)
        faixas = faixas_de_legenda(cabeca)[0]
        n = len(faixas)
        with _trava:
            if url not in _falas:
                _falas[url] = {"faixas": faixas, "escala": escala_de(cabeca), "cues": {}, "video": video_da_cabeca(cabeca)}
            _falas.move_to_end(url)
            while len(_falas) > 6:
                _falas.popitem(last=False)
        if n:
            log(f"video: {n} legenda(s) embutida(s), {'mantida a ' + str(manter + 1) + 'ª' if 0 <= manter < n else 'todas ocultas'} "
                f"({len(mapa)} bytes trocados)")
        elif not mapa:
            log("video: sem legendas no arquivo, vai direto")
        if audio >= 0:
            log(f"video: áudio {audio + 1} escolhido ({'aplicado' if mapa else 'arquivo com um áudio só'})")
    except Erro as e:
        log(f"video: sem mudanças no arquivo ({e})")
    except (urllib.error.URLError, OSError) as e:
        raise Erro(f"origem falhou: {getattr(e, 'reason', e)}") from None
    with _trava:
        _cache[chave] = (final, mapa, time.time())
        while len(_cache) > 32:
            _cache.popitem(last=False)
    return final, mapa


_hashes = OrderedDict()                     # url → {"hash", "fileSize", "filename"}


def hash_os(url):
    """The file's OpenSubtitles hash (size + 64-bit sum of its first and last 64 KB), which subtitle addons match
    releases by: OpenSubtitles v3 answered 0 subtitles for an episode without it and 40 with it (2026-12-03). Nuvio
    computes it with ranged fetches the TV can't make to another origin (CORS); the first bytes are usually kept here
    already (_cabecas), so it costs one small request. {hash, fileSize, filename} or None."""
    with _trava:
        if url in _hashes:
            return _hashes[url]
        cab = _cabecas.get(url)
    T = 65536
    if cab and cab.get("total") and len(cab["cabeca"]) >= T:
        final, total, primeiro = cab["final"], cab["total"], cab["cabeca"][:T]
    else:
        with _abrir(url, f"bytes=0-{T - 1}", timeout=8) as r:
            final, primeiro, total = r.geturl(), r.read(T), _total(r, 0)
    if not total or total < 2 * T or len(primeiro) < T:
        return None
    with _abrir(final, f"bytes={total - T}-{total - 1}", timeout=8) as r:
        ultimo = r.read(T)
    if len(ultimo) < T:
        return None
    soma = total
    for bloco in (primeiro, ultimo):
        for (n,) in struct.iter_unpack("<Q", bloco):
            soma = (soma + n) & 0xFFFFFFFFFFFFFFFF
    nome = urllib.parse.unquote(urllib.parse.urlsplit(url).path.rsplit("/", 1)[-1])
    out = {"hash": "%016x" % soma, "fileSize": total,
           "filename": nome if re.search(r"\.(mkv|mp4|avi|webm|m4v|ts)$", nome, re.I) else None}
    with _trava:
        _hashes[url] = out
        while len(_hashes) > 16:
            _hashes.popitem(last=False)
    return out


def _total(r, lidos):
    """The file's size from a ranged answer (Content-Range …/N, or a 200's Content-Length), or None."""
    m = re.search(r"/(\d+)\s*$", r.headers.get("Content-Range") or "")
    if m:
        return int(m.group(1))
    if r.status == 200 and r.headers.get("Content-Length"):
        return int(r.headers["Content-Length"])
    return None


def _pedido(faixa, total):
    """(start, end inclusive) asked by a Range header within `total` bytes, or None if it isn't a simple one."""
    if not faixa:
        return 0, total - 1
    m = re.fullmatch(r"\s*bytes=(\d+)-(\d*)\s*", faixa)
    if not m:
        return None
    ini, fim = int(m.group(1)), int(m.group(2)) if m.group(2) else total - 1
    return (ini, min(fim, total - 1)) if ini < total and ini <= fim else None


def _servir_do_comeco(h, url, final, mapa, cab, faixa, est, t0, so_cabecalho):
    """Answers a request that starts inside the kept first bytes: those go out at once (patched), the origin is opened
    for the rest only then. False if this request can't be answered so (the caller goes to the origin)."""
    total, cabeca = cab.get("total"), cab["cabeca"]
    pedido = _pedido(faixa, total) if total else None
    if not pedido or pedido[0] >= len(cabeca):
        return False
    ini, fim = pedido
    h.send_response(206 if faixa else 200)
    h.send_header("Content-Type", cab["tipo"])
    h.send_header("Content-Length", str(fim - ini + 1))
    if faixa:
        h.send_header("Content-Range", f"bytes {ini}-{fim}/{total}")
    h.send_header("Accept-Ranges", "bytes")
    h.send_header("Access-Control-Allow-Origin", "*")
    h.end_headers()
    if so_cabecalho:
        return True
    with _trava:
        estado = _falas.get(url)
    leitor = Leitor(estado) if estado else None
    parte = cabeca[ini:min(fim + 1, len(cabeca))]
    est["primeiro"] = time.time() - t0
    h.wfile.write(aplicar(parte, ini, mapa))
    est["bytes"] += len(parte)
    if leitor:
        leitor.alimentar(parte)
    pos = ini + len(parte)
    if pos > fim:
        return True
    with _abrir(final, f"bytes={pos}-{fim}", timeout=30) as r:
        if r.status != 206:
            raise Erro(f"origem não respeitou o Range ({r.status})")
        while True:
            dados = r.read(BLOCO)
            if not dados:
                break
            h.wfile.write(aplicar(dados, pos, mapa))
            est["bytes"] += len(dados)
            if leitor:
                leitor.alimentar(dados)
            pos += len(dados)
    return True


def servir(h, url, manter, log=print, so_cabecalho=False, audio=-1):
    """Answers the request on handler `h` (BaseHTTPRequestHandler) with `url`, patched. Range is passed through.
    Leaves {"bytes", "primeiro" (s to the first byte), "redir"} in h.estat_video for the portal's log line."""
    t0 = time.time()
    est = h.estat_video = {"bytes": 0, "primeiro": None, "redir": False}
    final, mapa = preparar(url, manter, log, audio)
    if not mapa:                                      # nothing to change (not a MKV, or no subtitles): straight there
        est["redir"] = True
        h.send_response(302)
        h.send_header("Location", final)
        h.send_header("Content-Length", "0")
        h.end_headers()
        return
    faixa = h.headers.get("Range")
    with _trava:
        cab = _cabecas.get(url)
    if cab and _servir_do_comeco(h, url, final, mapa, cab, faixa, est, t0, so_cabecalho):
        return
    try:
        r = _abrir(final, faixa, timeout=30)
    except urllib.error.HTTPError as e:
        if final != url and e.code in (403, 404, 410):            # expired redirect target: start over
            with _trava:
                _cache.pop((url, manter, audio), None)
            final, mapa = preparar(url, manter, log, audio)
            r = _abrir(final, faixa, timeout=30)
        else:
            raise
    with r:
        inicio = 0
        cr = r.headers.get("Content-Range") or ""
        m = re.match(r"bytes (\d+)-", cr)
        if m:
            inicio = int(m.group(1))
        h.send_response(r.status)
        for k in ("Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "Last-Modified", "ETag"):
            if r.headers.get(k):
                h.send_header(k, r.headers[k])
        if not r.headers.get("Accept-Ranges"):
            h.send_header("Accept-Ranges", "bytes")
        h.send_header("Access-Control-Allow-Origin", "*")
        h.end_headers()
        if so_cabecalho:
            return
        with _trava:
            estado = _falas.get(url)
        leitor = Leitor(estado) if estado else None
        pos = inicio
        while True:
            dados = r.read(BLOCO)
            if not dados:
                break
            if est["primeiro"] is None:
                est["primeiro"] = time.time() - t0
            h.wfile.write(aplicar(dados, pos, mapa))
            est["bytes"] += len(dados)
            if leitor:
                leitor.alimentar(dados)
            pos += len(dados)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(2)
    with open(sys.argv[1], "rb") as f:
        cab = f.read(CABECA)
    fx, cr = faixas_de_legenda(cab)
    print(f"{len(fx)} legenda(s): {fx}; CRC em {cr}")
    print("remendos:", remendos(cab, int(sys.argv[2]) if len(sys.argv) > 2 else -1))
