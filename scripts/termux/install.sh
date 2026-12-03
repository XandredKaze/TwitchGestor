#!/data/data/com.termux/files/usr/bin/bash
# TwitchGestor (con Howl-UP e Musicante) su un telefono Android con Termux.
# Si lancia da Termux (anche via SSH), con il tuo utente:
#   bash install.sh                                   solo in casa (http://<telefono>:3300)
#   bash install.sh cullary-xandred.duckdns.org 16443 anche da fuori, in https dietro Caddy
# Rilanciarlo non cancella niente: aggiorna e risistema i servizi.
set -euo pipefail

REPO="https://github.com/XandredKaze/TwitchGestor.git"
DIR="${TWITCHGESTOR_DIR:-$HOME/twitchgestor}"
DOMAIN="${1:-}"
PUBPORT="${2:-16443}"
PORT_DEFAULT=3300 # la 3000 sul telefono la usa Cullary
say() { printf '\n\033[1;35m==> %s\033[0m\n' "$*"; }

if [ -z "${PREFIX:-}" ] || [ ! -d "$PREFIX" ]; then echo "Va lanciato dentro Termux."; exit 1; fi

say "Pacchetti di Termux (git, Node.js, ffmpeg, Python per yt-dlp, servizi, rsync)"
pkg install -y git ffmpeg python termux-services rsync openssh net-tools >/dev/null # net-tools: ifconfig
command -v node >/dev/null || pkg install -y nodejs >/dev/null
echo "Node.js $(node -v)"
say "yt-dlp (per Musicante)"
pip install -q -U yt-dlp
echo "yt-dlp $(yt-dlp --version)"

if [ -d "$DIR/.git" ]; then
  say "TwitchGestor è già in $DIR: lo aggiorno"
  git -C "$DIR" fetch --quiet origin main
  git -C "$DIR" reset --hard --quiet origin/main
else
  say "Scarico TwitchGestor in $DIR"
  git clone --quiet "$REPO" "$DIR"
fi
cd "$DIR"
npm ci --omit=dev --no-audit --no-fund --loglevel=error

say "Impostazioni (.env)"
[ -f .env ] || cp .env.example .env
set_env() {
  if grep -q "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else printf '%s=%s\n' "$1" "$2" >> .env; fi
}
# .env.example ha PORT=3000, che sul telefono è di Cullary: vuota o 3000 diventa 3300, una porta scelta a mano resta
case "$(grep -E '^PORT=' .env | cut -d= -f2 || true)" in ''|3000) set_env PORT "$PORT_DEFAULT" ;; esac
PORT="$(grep -E '^PORT=' .env | cut -d= -f2)"
set_env HOST 0.0.0.0                 # OBS, Silver e il lettore dal PC di casa
set_env TWITCHGESTOR_MANAGED termux  # aggiornamenti dalla dashboard
set_env PUBLIC_URL "http://localhost:$PORT"
set_env MUSICANTE_YTDLP "$PREFIX/bin/yt-dlp" # quello di pip (si aggiorna una volta al giorno)
if ! grep -q '^DASHBOARD_TOKEN=.' .env; then
  set_env DASHBOARD_TOKEN "$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')" # password della dashboard
fi
if [ -n "$DOMAIN" ]; then
  set_env HOWLUP_PUBLIC_URL "https://howlup.$DOMAIN:$PUBPORT"
  set_env MUSICANTE_PUBLIC_URL "https://musica.$DOMAIN:$PUBPORT"
fi
TOKEN="$(grep -E '^DASHBOARD_TOKEN=' .env | cut -d= -f2-)"
mkdir -p data

say "Servizi (si avviano da soli con Termux:Boot)"
SV="$PREFIX/var/service"
LOGS="$PREFIX/var/log/sv"
service() { # nome, comando
  mkdir -p "$SV/$1/log" "$LOGS/$1"
  cat > "$SV/$1/run" <<RUN
#!$PREFIX/bin/sh
cd "$DIR" || exit 1
export NODE_ENV=production PATH="$PREFIX/bin:\$PATH" HOME="$HOME"
exec $2 2>&1
RUN
  cat > "$SV/$1/log/run" <<RUN
#!$PREFIX/bin/sh
exec svlogd -tt "$LOGS/$1"
RUN
  chmod +x "$SV/$1/run" "$SV/$1/log/run"
  rm -f "$SV/$1/down"
}
service twitchgestor "node src/index.js"
service howlup "node howlup/src/index.js"
service musicante "node musicante/src/index.js"
service twitchgestor-update "sh scripts/termux/update-loop.sh"
. "$PREFIX/etc/profile.d/start-services.sh" 2>/dev/null || export SVDIR="$SV"
sleep 6 # runsvdir vede i servizi nuovi entro 5 secondi
for s in twitchgestor howlup musicante twitchgestor-update; do sv restart "$s" >/dev/null 2>&1 || sv up "$s" >/dev/null 2>&1 || true; done

say "Controllo che TwitchGestor risponda"
for _ in $(seq 1 30); do
  if curl -fsS -m 3 "http://127.0.0.1:$PORT/api/system" -H "x-dashboard-token: $TOKEN" >/dev/null 2>&1; then break; fi
  sleep 2
done
# in Termux "ip" non c'è (e quello di Android non può leggere la rete); "ifconfig wlan0" non risponde, "ifconfig" sì
IP="$( (ifconfig 2>/dev/null || true) | awk '/^wlan0/ {w=1} w && /inet / {print $2; exit}')"
IP="${IP:-<ip del telefono>}"

say "Fatto!"
echo "Dashboard in casa:   http://$IP:$PORT/dashboard?token=$TOKEN"
echo "Howl-UP in casa:     http://$IP:3100/?token=$TOKEN"
echo "Musicante in casa:   http://$IP:3200/?token=$TOKEN"
if [ -n "$DOMAIN" ]; then
  echo "Da fuori (dopo caddy-setup.sh):"
  echo "  https://gestor.$DOMAIN:$PUBPORT/dashboard?token=$TOKEN"
  echo "  https://howlup.$DOMAIN:$PUBPORT/?token=$TOKEN"
  echo "  https://musica.$DOMAIN:$PUBPORT/?token=$TOKEN"
  echo "Per l'https:  bash scripts/termux/caddy-setup.sh $DOMAIN"
fi
echo "Log:  tail -f $LOGS/twitchgestor/current"
