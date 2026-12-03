#!/data/data/com.termux/files/usr/bin/bash
# Copia dal Raspberry al telefono quello che la copia di sicurezza non contiene: musica e grafiche degli overlay
# (possono essere gigabyte). Si lancia sul telefono; chiede la password del Raspberry.
#   bash copy-from-raspberry.sh xandred@twitchgestor.local
# Si può rilanciare: copia solo quello che manca o è cambiato.
set -euo pipefail
FROM="${1:?scrivi utente@raspberry, es. xandred@twitchgestor.local}"
DIR="$(cd "$(dirname "$0")/../.." && pwd)"
mkdir -p "$DIR/data/media"
echo "Copio musica e grafiche da $FROM (la prima volta può volerci molto: dipende da quanta musica hai)…"
rsync -a --info=progress2 --partial "$FROM:twitchgestor/data/media/" "$DIR/data/media/"
echo "Fatto. TwitchGestor vede i brani nuovi entro un minuto."
