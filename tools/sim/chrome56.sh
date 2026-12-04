#!/usr/bin/env bash
# chrome56.sh — an old Chromium (56.0.2924, the TV's QJY runtime is Chrome/56) in rootless podman, under Xvfb at
# 1280x720, with the DevTools protocol on 127.0.0.1:$PORTA (driven by tools/sim/chrome56/cdp.js). Used by the
# simulation gate to run pages that must work on the TV's engine (e.g. the server's own jellyfin-web in web mode).
#
#   tools/sim/chrome56.sh [subir]   start (downloads the browser to ~/.cache/openrange/chrome56 and builds the image once)
#   tools/sim/chrome56.sh parar     stop and remove the container
#   tools/sim/chrome56.sh ativo     exit 0 if the DevTools endpoint answers
# *.apps.openrange.lan (repository apps, Nuvio TV) resolves to this PC, as our DNS does for the TV.
# QJY's WebAssembly quirk is emulated per page by cdp.js comoTV().
# Not the TV: no proprietary codecs (no H.264/AAC/HEVC; VP9/Opus webm plays), no QJY natives, desktop keyboard.
set -euo pipefail
cd "$(dirname "$0")"
NOME=openrange-chrome56
IMAGEM=localhost/openrange-chrome56
PORTA="${CDP_PORTA:-9356}"
DIR="$HOME/.cache/openrange/chrome56"
# Chromium snapshot 433016 = 56.0.2924.0 (branch point of Chrome 56)
ZIP_URL=https://storage.googleapis.com/chromium-browser-snapshots/Linux_x64/433016/chrome-linux.zip
ativo() { curl -s -m 2 "http://127.0.0.1:$PORTA/json/version" | grep -q 'Chrome/56'; }

case "${1:-subir}" in
  parar) podman rm -f -t 2 "$NOME" >/dev/null 2>&1 || true; exit 0 ;;
  ativo) ativo; exit ;;
  subir) ;;
  *) echo "uso: $0 [subir|parar|ativo]" >&2; exit 2 ;;
esac

ativo && exit 0
if [[ ! -x "$DIR/chrome-linux/chrome" ]]; then
  mkdir -p "$DIR"
  curl -sSfL -o "$DIR/chrome-linux.zip" "$ZIP_URL" || { echo "ERRO: não baixei o Chromium 56" >&2; exit 1; }
  (cd "$DIR" && unzip -q -o chrome-linux.zip && rm -f chrome-linux.zip)
fi
if ! podman image exists "$IMAGEM"; then
  podman build -q -t "$IMAGEM" chrome56 >/dev/null || { echo "ERRO: não construí a imagem $IMAGEM" >&2; exit 1; }
fi
# --init: Chrome must not be PID 1 (it hung at startup that way); --shm-size: the video renderer crashed (SIGBUS) on 64 MB
podman run -d --replace --init --name "$NOME" --network host --shm-size=512m -v "$DIR/chrome-linux:/chrome:ro,z" "$IMAGEM" sh -c "
  Xvfb :9 -screen 0 1280x720x24 >/dev/null 2>&1 &
  for i in \$(seq 50); do [ -e /tmp/.X11-unix/X9 ] && break; sleep 0.1; done
  exec env DISPLAY=:9 DBUS_SESSION_BUS_ADDRESS=disabled: /chrome/chrome --no-sandbox --no-first-run --no-default-browser-check \
    --disable-gpu --disable-translate --disable-background-networking --autoplay-policy=no-user-gesture-required \
    --user-data-dir=/tmp/perfil --remote-debugging-port=$PORTA --window-position=0,0 --window-size=1280,720 \
    --host-resolver-rules='MAP *.apps.openrange.lan 127.0.0.1' --test-type --kiosk about:blank" >/dev/null
for _ in $(seq 120); do ativo && exit 0; sleep 0.5; done
echo "ERRO: o Chromium 56 não respondeu em :$PORTA (podman logs $NOME)" >&2
podman ps -a --filter "name=$NOME" --format '   contêiner: {{.Status}}' >&2
podman logs --tail 40 "$NOME" 2>&1 | grep -v -e bus.cc -e D-Bus -e dbus -e ALSA | tail -6 | sed 's/^/   /' >&2
curl -s -m 2 -o /dev/null -w '   DevTools: HTTP %{http_code}\n' "http://127.0.0.1:$PORTA/json/version" >&2
exit 1
