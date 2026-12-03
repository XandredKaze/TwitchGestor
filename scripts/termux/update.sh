#!/data/data/com.termux/files/usr/bin/bash
# Aggiorna TwitchGestor sul telefono (Termux). Lo lancia il servizio twitchgestor-update (update-loop.sh):
#   - subito, quando premi "Aggiorna ora" (file data/update-request)
#   - ogni 5 minuti: se c'è una versione nuova aggiorna subito (o solo all'ora scelta, se hai scelto "di notte"),
#     se l'aggiornamento automatico è attivo e mai durante la live
# Prima salva una copia di impostazioni e dati; se la versione nuova non parte, torna da sola a quella di prima.
# Come scripts/raspberry/update.sh, ma con i servizi di Termux (sv) e senza sudo.
set -uo pipefail

# lo script stesso può cambiare con l'aggiornamento: gira da una copia
if [ -z "${TG_UPDATE_COPY:-}" ]; then
  TG_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
  cp "$0" "$PREFIX/tmp/twitchgestor-update.sh"
  TG_DIR="$TG_DIR" TG_UPDATE_COPY=1 exec bash "$PREFIX/tmp/twitchgestor-update.sh" "$@"
fi

DIR="$TG_DIR"
cd "$DIR" || exit 1
export SVDIR="${SVDIR:-$PREFIX/var/service}"
REQUEST="$DIR/data/update-request"
MODE=auto
if [ -f "$REQUEST" ]; then MODE=manual; rm -f "$REQUEST"; fi
PORT="$(grep -E '^PORT=' .env 2>/dev/null | cut -d= -f2)"; PORT="${PORT:-3300}"
TOKEN="$(grep -E '^DASHBOARD_TOKEN=' .env 2>/dev/null | cut -d= -f2-)"
system_info() { curl -fsS -m 8 -H "x-dashboard-token: $TOKEN" "http://127.0.0.1:$PORT/api/system" 2>/dev/null; }
restart_all() { for s in twitchgestor howlup musicante; do sv restart "$s" >/dev/null 2>&1; done; }

RUNNING=0
trap '[ "$RUNNING" = 1 ] && status error "aggiornamento interrotto a metà: riprova con Aggiorna ora"' EXIT
status() {
  [ "$1" = running ] && RUNNING=1 || RUNNING=0
  node -e '
    const [file, result, message, mode, version] = process.argv.slice(1);
    require("fs").writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), result, message, mode, version }, null, 2));
  ' "$DIR/data/update-status.json" "$1" "${2:-}" "$MODE" "${3:-}"
  echo "aggiornamento: $1 ${2:-}"
}

if [ "$MODE" = auto ]; then
  read -r AUTO WHEN HOUR < <(node -e '
    let s = {}; try { s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); } catch {}
    console.log(s.auto !== false, s.when === "night" ? "night" : "always", Number.isInteger(s.hour) ? s.hour : 5);
  ' "$DIR/data/update-settings.json")
  [ "$AUTO" = true ] || exit 0
  if [ "$WHEN" = night ] && [ "$(date +%-H)" != "$HOUR" ]; then exit 0; fi
  if system_info | grep -q '"busy":true'; then exit 0; fi
fi

if ! git fetch --quiet origin main; then
  if [ "$MODE" = manual ]; then status error "GitHub non raggiungibile"; exit 1; fi
  exit 0
fi
OLD="$(git rev-parse HEAD)"
NEW="$(git rev-parse origin/main)"
if [ "$OLD" = "$NEW" ]; then
  [ "$MODE" = manual ] && status up-to-date
  exit 0
fi
BAD_FILE="$DIR/data/update-bad-commit"
if [ "$MODE" = auto ] && [ "$(cat "$BAD_FILE" 2>/dev/null)" = "$NEW" ]; then exit 0; fi
if [ "$MODE" = auto ] && system_info | grep -q '"busy":true'; then exit 0; fi

status running
BACKUPS="$DIR/data/backups"
mkdir -p "$BACKUPS"
BACKUP="$BACKUPS/prima-di-aggiornare-$(date +%Y%m%d-%H%M%S).tar.gz"
tar -czf "$BACKUP" --exclude=data/backups --exclude=data/media/music --exclude=data/media/overlay \
  --exclude=data/tts --exclude=data/piper --exclude=data/musicante/bin --exclude=data/musicante/lavoro \
  -C "$DIR" config data .env 2>/dev/null
ls -1t "$BACKUPS"/prima-di-aggiornare-*.tar.gz 2>/dev/null | tail -n +6 | xargs -r rm -f

# reinstalla i pacchetti solo se sono cambiati
deps_of() {
  node -e '
    const { execFileSync } = require("child_process");
    const show = (f) => { try { return JSON.parse(execFileSync("git", ["show", `${process.argv[1]}:${f}`], { encoding: "utf8" })); } catch { return {}; } };
    const lock = show("package-lock.json").packages ?? {};
    delete lock[""];
    console.log(JSON.stringify([show("package.json").dependencies ?? {}, lock]));
  ' "$1"
}
deps() {
  if [ "$(deps_of "$1")" != "$(deps_of "$2")" ] || [ ! -d node_modules ]; then
    npm ci --omit=dev --no-audit --no-fund --loglevel=error
  fi
}
started() {
  for _ in $(seq 1 45); do
    sleep 2
    if system_info | grep -q "\"commit\":\"$1\""; then
      sleep 10
      system_info | grep -q "\"commit\":\"$1\"" && return 0
    fi
  done
  return 1
}

if git reset --hard --quiet "$NEW" && deps "$OLD" "$NEW"; then
  restart_all
  if started "$NEW"; then
    VERSION="$(node -p 'require("./package.json").version')"
    rm -f "$BAD_FILE"
    status ok "" "$VERSION"
    exit 0
  fi
fi

# non è ripartito: torna alla versione di prima, con le impostazioni di prima
git reset --hard --quiet "$OLD"
deps "$NEW" "$OLD"
tar -xzf "$BACKUP" -C "$DIR" config/config.json 2>/dev/null
restart_all
started "$OLD"
echo "$NEW" > "$BAD_FILE"
status rollback "la versione nuova non partiva"
exit 1
