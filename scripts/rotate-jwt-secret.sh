#!/usr/bin/env bash
# JWT_SECRET rotieren — ohne dass der Wert je angezeigt wird.
#
# Aufruf (im Repo-Verzeichnis auf dem Server, OHNE sudo davor):
#   ./scripts/rotate-jwt-secret.sh
#
# Was passiert:
#   1. Sicherung von .env.production (nur für dich lesbar)
#   2. Neuer Zufallswert (openssl, 64 Byte) ersetzt JWT_SECRET
#   3. Backend wird mit der neuen Konfiguration neu erstellt + Health-Check
#
# Folgen: App-Nutzer merken nichts (die App holt sich per Refresh-Token, der
# in der Datenbank liegt, still einen neuen Zugang). Portal-Kunden müssen sich
# neu anmelden. Offene Links aus Mails zu Kundenbewertung und Portal-
# Registrierung funktionieren nicht mehr, laufende MFA-Anmeldungen neu starten.
# NICHT betroffen: API-Zugänge (rbf_…, MCP), Passwort-Reset- und
# Einladungslinks, gespeicherte Daten — nichts ist mit dem Secret verschlüsselt.
set -euo pipefail

cd "$(dirname "$0")/.."
ENV_FILE=".env.production"
COMPOSE=(sudo docker compose -f docker-compose.production.yml --env-file "$ENV_FILE")

if [ "$(id -u)" -eq 0 ]; then
  echo "Bitte ohne sudo starten (das Skript fragt selbst nach, wo nötig)." >&2
  exit 1
fi
[ -f "$ENV_FILE" ] || { echo "$ENV_FILE nicht gefunden (im Repo-Verzeichnis starten)." >&2; exit 1; }
[ -w "$ENV_FILE" ] || { echo "$ENV_FILE ist nicht beschreibbar: sudo chown $(whoami) $ENV_FILE" >&2; exit 1; }
command -v openssl >/dev/null || { echo "openssl fehlt." >&2; exit 1; }

echo "JWT_SECRET wird neu erzeugt. App-Nutzer bleiben angemeldet, Portal-Kunden müssen sich neu anmelden."
read -r -p "Fortfahren? (ja/nein) " answer
[ "$answer" = "ja" ] || { echo "Abgebrochen."; exit 0; }

umask 077
backup="${ENV_FILE}.bak-$(date +%Y%m%d-%H%M%S)"
cp -p "$ENV_FILE" "$backup"
chmod 600 "$backup"

new_secret="$(openssl rand -hex 64)"
tmp="$(mktemp "${ENV_FILE}.tmp.XXXXXX")"
# Hex-Wert enthält keine Sonderzeichen → sichere Ersetzung; fehlende Zeile wird ergänzt
awk -v s="$new_secret" '
  /^JWT_SECRET=/ { print "JWT_SECRET=" s; done = 1; next }
  { print }
  END { if (!done) print "JWT_SECRET=" s }
' "$ENV_FILE" > "$tmp"
cat "$tmp" > "$ENV_FILE"   # Inhalt ersetzen, Rechte/Besitzer der Datei bleiben
rm -f "$tmp"
unset new_secret

if [ "$(grep -c '^JWT_SECRET=' "$ENV_FILE")" -ne 1 ]; then
  echo "Unerwarteter Zustand in $ENV_FILE — stelle Sicherung wieder her." >&2
  cp -p "$backup" "$ENV_FILE"
  exit 1
fi
echo "✓ Neues Secret gesetzt (Sicherung: $backup)"

echo "Backend wird neu erstellt …"
"${COMPOSE[@]}" up -d --no-deps --force-recreate backend

for i in $(seq 1 30); do
  if sudo docker exec ramboflow-backend wget -q -O- http://localhost:3001/health >/dev/null 2>&1; then
    echo "✓ Backend läuft mit neuem Secret."
    echo
    echo "Hinweis: Die Sicherung $backup enthält das ALTE Secret."
    echo "Nach erfolgreichem Test löschen:  rm $backup"
    exit 0
  fi
  sleep 2
done

echo "✗ Backend antwortet nicht. Logs: sudo docker logs --tail 50 ramboflow-backend" >&2
echo "  Zurück zum alten Stand:" >&2
echo "    cp -p $backup $ENV_FILE" >&2
echo "    ${COMPOSE[*]} up -d --no-deps --force-recreate backend" >&2
exit 1
