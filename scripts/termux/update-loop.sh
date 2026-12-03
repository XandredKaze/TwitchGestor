#!/data/data/com.termux/files/usr/bin/sh
# Servizio "twitchgestor-update": controlla gli aggiornamenti ogni 5 minuti, subito quando premi
# "Aggiorna ora" (file data/update-request), e aggiorna yt-dlp una volta al giorno.
cd "$(dirname "$0")/../.." || exit 1
while :; do
  bash scripts/termux/update.sh
  today="$(date +%F)"
  if [ "$(cat data/ytdlp-updated 2>/dev/null)" != "$today" ]; then
    pip install -q -U yt-dlp >/dev/null 2>&1 && echo "$today" > data/ytdlp-updated
  fi
  n=0
  while [ $n -lt 60 ] && [ ! -f data/update-request ]; do sleep 5; n=$((n + 1)); done
done
