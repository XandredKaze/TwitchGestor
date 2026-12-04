#!/data/data/com.termux/files/usr/bin/bash
# Indirizzi pubblici in https per TwitchGestor, Howl-UP e Musicante dietro il Caddy che già c'è sul telefono:
#   https://gestor.<dominio>:<porta>  https://howlup.<dominio>:<porta>  https://musica.<dominio>:<porta>
# DuckDNS manda già tutti i "sotto-nomi" del tuo dominio al tuo indirizzo: basta un certificato *.dominio
# (lego, verifica DNS su DuckDNS come per Cullary) e tre blocchi nel Caddyfile. Stessa porta esterna di Cullary.
#   bash caddy-setup.sh cullary-xandred.duckdns.org          prima volta (certificato + Caddyfile)
#   bash caddy-setup.sh cullary-xandred.duckdns.org renew    rinnovo (lo fa il cron ogni notte; registro in ~/certs)
# Serve lego v5 (quello di Termux).
set -euo pipefail

DOMAIN="${1:?scrivi il dominio, es. cullary-xandred.duckdns.org}"
ACTION="${2:-setup}"
DIR="$(cd "$(dirname "$0")/../.." && pwd)"
# lego v5 (quello di Termux) salva tutto in ./.lego della cartella da cui parte: la stessa del certificato di Cullary
LEGO_DIR="${LEGO_DIR:-$HOME/certs}"
CADDYFILE="${CADDYFILE:-$HOME/caddy/Caddyfile}"
CADDY_PORT="${CADDY_PORT:-8443}"
TOKEN_FILE="$HOME/.duckdns-token"
LOG="$LEGO_DIR/rinnovo-twitchgestor.log"
WILD="*.$DOMAIN"
CERT="$LEGO_DIR/.lego/certificates/_.$DOMAIN.crt"
KEY="$LEGO_DIR/.lego/certificates/_.$DOMAIN.key"
PORT="$(grep -E '^PORT=' "$DIR/.env" 2>/dev/null | cut -d= -f2 || true)"; PORT="${PORT:-3300}"
export SVDIR="${SVDIR:-$PREFIX/var/service}" # senza, "sv" non trova i servizi (succede da SSH e da cron)
say() { printf '\n\033[1;35m==> %s\033[0m\n' "$*"; }

[ -f "$TOKEN_FILE" ] || { echo "Manca $TOKEN_FILE (il token di DuckDNS)."; exit 1; }
command -v lego >/dev/null || pkg install -y lego >/dev/null
mkdir -p "$LEGO_DIR"
export DUCKDNS_TOKEN="$(tr -d ' \n' < "$TOKEN_FILE")"
# lego v5: le opzioni vanno dopo "run", che ottiene il certificato o lo rinnova solo quando serve (non c'è più "renew").
# Solo il nome *.dominio: DuckDNS tiene un solo record TXT, quindi nome e wildcard non vanno chiesti insieme.
lego_run() {
  (cd "$LEGO_DIR" && lego run --accept-tos ${LEGO_EMAIL:+--email "$LEGO_EMAIL"} \
    --dns duckdns --dns.resolvers 1.1.1.1:53 --domains "$WILD")
}

if [ ! -f "$CERT" ]; then
  say "Certificato per $WILD (un paio di minuti: DuckDNS deve pubblicare la verifica)"
  lego_run
elif [ "$ACTION" = renew ]; then
  before="$(stat -c %Y "$CERT")"
  if ! lego_run >> "$LOG" 2>&1; then
    echo "$(date '+%F %T') rinnovo di $WILD FALLITO (dettagli qui sopra)" >> "$LOG"
    echo "Rinnovo del certificato fallito: vedi $LOG" >&2
    exit 1
  fi
  [ "$(stat -c %Y "$CERT")" = "$before" ] || sv restart caddy >> "$LOG" 2>&1 # rinnovato: Caddy lo rilegge
  exit 0
fi

# I servizi stanno in un file loro (~/caddy/servizi/twitchgestor.caddy), separati da Cullary:
# il Caddyfile ha solo il blocco di Cullary e la riga "import servizi/*.caddy".
SERVIZI="$(dirname "$CADDYFILE")/servizi"
if ! grep -q '# >>> TwitchGestor' "$CADDYFILE" && [ ! -f "$SERVIZI/twitchgestor.caddy" ]; then
  say "Aggiungo TwitchGestor, Howl-UP e Musicante in $SERVIZI/twitchgestor.caddy (copia del Caddyfile in $CADDYFILE.prima-di-twitchgestor)"
  cp "$CADDYFILE" "$CADDYFILE.prima-di-twitchgestor"
  CREATED=1
  mkdir -p "$SERVIZI"
  {
    echo "# TwitchGestor, Howl-UP e Musicante (scripts/termux/caddy-setup.sh). Per toglierli cancella questo file."
    for pair in "gestor:$PORT" "howlup:3100" "musica:3200"; do
      name="${pair%%:*}"; port="${pair##*:}"
      echo "$name.$DOMAIN:$CADDY_PORT {"
      echo "	tls $CERT $KEY"
      echo "	reverse_proxy 127.0.0.1:$port"
      echo "}"
    done
  } > "$SERVIZI/twitchgestor.caddy"
  grep -q '^import servizi/\*\.caddy' "$CADDYFILE" \
    || printf '\n# Gli altri servizi: un file per servizio in ~/caddy/servizi/ (prima di "sv restart caddy": caddy validate)\nimport servizi/*.caddy\n' >> "$CADDYFILE"
fi
if [ -n "${CREATED:-}" ] && command -v caddy >/dev/null && ! caddy validate --config "$CADDYFILE" --adapter caddyfile >/dev/null 2>&1; then
  echo "Il Caddyfile non va: rimetto la copia di prima."
  cp "$CADDYFILE.prima-di-twitchgestor" "$CADDYFILE"
  rm -f "$SERVIZI/twitchgestor.caddy"
  exit 1
fi
sv restart caddy || echo "Non riesco a riavviare Caddy: fallo a mano con  sv restart caddy"

# Se un altro script del cron rinnova già *.dominio (es. ~/bin/cert-renew), non ne aggiungo un secondo.
OTHER="$(crontab -l 2>/dev/null | grep -v 'caddy-setup.sh' | grep -oE '(\$HOME|/)[^ ]+' | sed "s|^\$HOME|$HOME|" \
  | while read -r f; do [ -f "$f" ] && grep -qF "$WILD" "$f" && echo "$f"; done | head -1 || true)"
if [ -n "$OTHER" ]; then
  say "Il rinnovo di $WILD lo fa già $OTHER (cron): non aggiungo niente"
  (crontab -l 2>/dev/null | grep -v 'caddy-setup.sh' || true) | crontab -
else
  say "Rinnovo automatico del certificato (cron, ogni notte; registro in $LOG)"
  LINE="37 4 * * * bash $DIR/scripts/termux/caddy-setup.sh $DOMAIN renew >/dev/null 2>&1"
  (crontab -l 2>/dev/null | grep -v 'caddy-setup.sh' ; echo "$LINE") | crontab -
fi

say "Fatto"
echo "https://gestor.$DOMAIN  https://howlup.$DOMAIN  https://musica.$DOMAIN  (porta esterna, es. :16443)"
