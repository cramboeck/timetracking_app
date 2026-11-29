#!/bin/bash
#
# Off-Site-Backup → restic REST-Server (Proxmox-LXC zu Hause, über NetBird)
# ========================================================================
#
# Sichert verschlüsselt (restic) und nur ANHÄNGEND (rest-server --append-only):
# srv-docker01 kann Backups hinzufügen, aber keine löschen oder überschreiben.
# Aufräumen (forget/prune) läuft ausschließlich auf dem Backup-Server.
#
# Gesichert werden:
#   - die täglichen Datenbank-Dumps (backups/daily, von backup-gfs.sh)
#   - Docker-Volume backend_uploads (Ticket-/Geräte-Anhänge, Logos, Belege)
#   - Docker-Volume letsencrypt (Zertifikate)
#   - .env.production (Geheimnisse — im restic-Repository verschlüsselt)
#   - optional weitere Pfade aus OFFSITE_EXTRA_PATHS (z. B. BookStack)
#
# Konfiguration: /etc/ramboflow/restic.env (root, chmod 600), siehe
# docs/setup/OFFSITE-BACKUP.md
#
# Cron (root, täglich 02:30):
#   30 2 * * * /home/timetracking_app/timetracking_app/scripts/backup-offsite.sh >> /var/log/ramboflow-offsite.log 2>&1
#
# Aufruf ohne Argument = Sicherung; "status" = Snapshots anzeigen;
# "check" = Repository prüfen (liest 5 % der Daten zurück).

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(dirname "$SCRIPT_DIR")"
ENV_FILE="${RESTIC_ENV_FILE:-/etc/ramboflow/restic.env}"

log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*"; }

if [ "$(id -u)" -ne 0 ]; then
  echo "Bitte als root ausführen (sudo), sonst sind Docker-Volumes und .env.production nicht lesbar." >&2
  exit 1
fi
if [ ! -r "$ENV_FILE" ]; then
  echo "Konfiguration fehlt: $ENV_FILE (siehe docs/setup/OFFSITE-BACKUP.md)" >&2
  exit 1
fi
# shellcheck disable=SC1090
set -a; . "$ENV_FILE"; set +a
: "${RESTIC_REPOSITORY:?RESTIC_REPOSITORY fehlt in $ENV_FILE}"
: "${RESTIC_PASSWORD_FILE:?RESTIC_PASSWORD_FILE fehlt in $ENV_FILE}"

if ! command -v restic >/dev/null 2>&1; then
  echo "restic ist nicht installiert: sudo apt install restic" >&2
  exit 1
fi

case "${1:-backup}" in
  status)
    restic snapshots --compact
    restic stats --mode raw-data 2>/dev/null | tail -n 4 || true
    exit 0
    ;;
  check)
    restic check --read-data-subset=5%
    exit 0
    ;;
  backup) ;;
  *)
    echo "Aufruf: $0 [backup|status|check]" >&2
    exit 1
    ;;
esac

volume_path() {
  docker volume inspect -f '{{ .Mountpoint }}' "$1" 2>/dev/null || true
}

PATHS=()
add_path() {
  if [ -n "$1" ] && [ -e "$1" ]; then
    PATHS+=("$1")
  else
    log "⚠️  übersprungen (nicht vorhanden): ${1:-<leer>}"
  fi
}

add_path "$APP_DIR/backups/daily"
add_path "$(volume_path timetracking_app_backend_uploads)"
add_path "$(volume_path timetracking_app_letsencrypt)"
add_path "$APP_DIR/.env.production"
for extra in ${OFFSITE_EXTRA_PATHS:-}; do add_path "$extra"; done

# Ohne Datenbank-Dump ist das Backup wertlos → abbrechen statt still weiterlaufen
if [ ! -d "$APP_DIR/backups/daily" ] || [ -z "$(ls -A "$APP_DIR/backups/daily" 2>/dev/null)" ]; then
  log "❌ Keine Datenbank-Dumps in $APP_DIR/backups/daily — läuft backup-gfs.sh?"
  exit 1
fi

# Repository beim ersten Lauf anlegen (append-only erlaubt init)
if ! restic cat config >/dev/null 2>&1; then
  log "Repository noch nicht vorhanden — wird angelegt"
  restic init
fi

log "Sicherung startet: ${PATHS[*]}"
restic backup \
  --host srv-docker01 \
  --tag ramboflow \
  --exclude-caches \
  --one-file-system \
  "${PATHS[@]}"

log "✅ Sicherung abgeschlossen"
restic snapshots --compact --latest 1
