#!/data/data/com.termux/files/usr/bin/bash
# Indirizzi pubblici in https per TwitchGestor, Howl-UP e Musicante dietro il Caddy che già c'è sul telefono:
#   https://gestor.<dominio>:<porta>  https://howlup.<dominio>:<porta>  https://musica.<dominio>:<porta>
# DuckDNS manda già tutti i "sotto-nomi" del tuo dominio al tuo indirizzo: basta un certificato *.dominio
# (lego, verifica DNS su DuckDNS come per Cullary) e tre blocchi nel Caddyfile. Stessa porta esterna di Cullary.
#   bash caddy-setup.sh cullary-xandred.duckdns.org          prima volta (certificato + Caddyfile)
#   bash caddy-setup.sh cullary-xandred.duckdns.org renew    rinnovo (lo fa il cron ogni notte)
set -euo pipefail

DOMAIN="${1:?scrivi il dominio, es. cullary-xandred.duckdns.org}"
ACTION="${2:-setup}"
DIR="$(cd "$(dirname "$0")/../.." && pwd)"
LEGO_PATH="${LEGO_PATH:-$HOME/certs/.lego}"
CADDYFILE="${CADDYFILE:-$HOME/caddy/Caddyfile}"
CADDY_PORT="${CADDY_PORT:-8443}"
TOKEN_FILE="$HOME/.duckdns-token"
WILD="*.$DOMAIN"
CERT="$LEGO_PATH/certificates/_.$DOMAIN.crt"
KEY="$LEGO_PATH/certificates/_.$DOMAIN.key"
PORT="$(grep -E '^PORT=' "$DIR/.env" 2>/dev/null | cut -d= -f2)"; PORT="${PORT:-3300}"
say() { printf '\n\033[1;35m==> %s\033[0m\n' "$*"; }

[ -f "$TOKEN_FILE" ] || { echo "Manca $TOKEN_FILE (il token di DuckDNS)."; exit 1; }
command -v lego >/dev/null || pkg install -y lego >/dev/null
# l'account di lego già usato per Cullary (la sua email è il nome della cartella)
EMAIL="${LEGO_EMAIL:-$(ls -d "$LEGO_PATH"/accounts/*/*/ 2>/dev/null | head -1 | xargs -r basename)}"
[ -n "$EMAIL" ] || { echo "Non trovo l'account di lego in $LEGO_PATH/accounts: lancia con LEGO_EMAIL=la-tua-email"; exit 1; }
export DUCKDNS_TOKEN="$(tr -d ' \n' < "$TOKEN_FILE")"
LEGO=(lego --path "$LEGO_PATH" --email "$EMAIL" --accept-tos --dns duckdns --dns.resolvers 1.1.1.1:53 --domains "$WILD")

if [ ! -f "$CERT" ]; then
  say "Certificato per $WILD (un paio di minuti: DuckDNS deve pubblicare la verifica)"
  "${LEGO[@]}" run
elif [ "$ACTION" = renew ]; then
  before="$(stat -c %Y "$CERT")"
  "${LEGO[@]}" renew --days 30 >/dev/null 2>&1 || true
  [ "$(stat -c %Y "$CERT")" = "$before" ] || sv restart caddy >/dev/null 2>&1 || true # rinnovato: Caddy lo rilegge
  exit 0
fi

if ! grep -q '# >>> TwitchGestor' "$CADDYFILE"; then
  say "Aggiungo TwitchGestor, Howl-UP e Musicante a $CADDYFILE (copia in $CADDYFILE.prima-di-twitchgestor)"
  cp "$CADDYFILE" "$CADDYFILE.prima-di-twitchgestor"
  {
    echo ""
    echo "# >>> TwitchGestor (scripts/termux/caddy-setup.sh) — per toglierlo cancella fino a '# <<< TwitchGestor'"
    for pair in "gestor:$PORT" "howlup:3100" "musica:3200"; do
      name="${pair%%:*}"; port="${pair##*:}"
      echo "$name.$DOMAIN:$CADDY_PORT {"
      echo "	tls $CERT $KEY"
      echo "	reverse_proxy 127.0.0.1:$port"
      echo "}"
    done
    echo "# <<< TwitchGestor"
  } >> "$CADDYFILE"
fi
if command -v caddy >/dev/null && ! caddy validate --config "$CADDYFILE" --adapter caddyfile >/dev/null 2>&1; then
  echo "Il Caddyfile non va: rimetto la copia di prima."
  cp "$CADDYFILE.prima-di-twitchgestor" "$CADDYFILE"
  exit 1
fi
sv restart caddy >/dev/null 2>&1 || true

say "Rinnovo automatico del certificato (cron, ogni notte)"
LINE="37 4 * * * bash $DIR/scripts/termux/caddy-setup.sh $DOMAIN renew >/dev/null 2>&1"
(crontab -l 2>/dev/null | grep -v 'caddy-setup.sh' ; echo "$LINE") | crontab -

say "Fatto"
echo "https://gestor.$DOMAIN  https://howlup.$DOMAIN  https://musica.$DOMAIN  (porta esterna, es. :16443)"
