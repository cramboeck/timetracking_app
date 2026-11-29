# Probe-Wiederherstellung (Restore-Drill)

> Ziel: einmal im Halbjahr beweisen, dass RamboFlow aus den Backups auf einem
> **fremden, leeren Server** wieder läuft — und messen, wie lange das dauert.
> Ablauf hier = Ablauf im Ernstfall, nur mit Sicherheitsbremsen (Abschnitt 0).
> Am Ende das Protokoll (Abschnitt 9) ausfüllen und ins Notfall-Handbuch übernehmen.

Testserver: VM auf dem Proxmox zu Hause, nur im Heimnetz/NetBird erreichbar.
Dauer beim ersten Mal: ca. 1–2 Stunden.

---

## 0. Sicherheitsbremsen — NICHT überspringen

Die Kopie enthält echte Zugangsdaten (Postfächer, sevDesk, Infinigate, NinjaOne)
in der Datenbank. Ohne Bremsen würde sie die **echten** Postfächer abrufen und
Mails verschieben, Syncs starten und Kunden anmailen.

| Bremse | Wie |
|---|---|
| Hintergrund-Jobs aus | `BACKGROUND_JOBS_ENABLED=false` (setzt `docker-compose.restore-drill.yml` automatisch) |
| Keine Mails an Kunden | `EMAIL_TEST_MODE=true`, `EMAIL_TEST_RECIPIENT=<deine Adresse>` |
| Kein Mailversand über Microsoft | `AZURE_*`, `GRAPH_MAIL_FROM` leer |
| Keine Push-Nachrichten an echte Geräte | `VAPID_*` leer |
| Kein Microsoft-Login gegen Prod | `ENTRA_*` leer |
| Nicht aus dem Internet erreichbar | VM ohne Portfreigabe, Zugriff nur im Heimnetz |
| In der Test-App **nicht** klicken | „Postfach abrufen“, „Mit NinjaOne abgleichen“, sevDesk/Infinigate-Sync, Rechnung erstellen |

## 1. Test-VM anlegen (Proxmox)

- **VM** (kein LXC — Docker läuft in VMs problemlos), Ubuntu Server 24.04
- 2 vCPU, 4 GB RAM, 40 GB Platte
- Docker installieren:
```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER && newgrp docker
sudo apt install -y restic git
```
Hinweis: srv-docker01 ist arm64, die VM vermutlich amd64 — egal, die Images
werden aus dem Quellcode gebaut bzw. sind Multi-Arch.

⏱️ **Startzeit notieren** (Protokoll: „Beginn“).

## 2. Backup holen

**A) Aus dem Off-Site-Backup (Normalfall)** — Zugang wie in
`docs/setup/OFFSITE-BACKUP.md`, Passwörter aus Keeper:
```bash
mkdir -p ~/drill && cd ~/drill
echo '<REPOSITORY-PASSWORT aus Keeper>' > restic.pass && chmod 600 restic.pass
export RESTIC_PASSWORD_FILE=~/drill/restic.pass
export RESTIC_REPOSITORY='rest:http://srv-docker01:<HTPASSWD-PW>@<IP backup-lxc>:8000/srv-docker01/'
restic snapshots                       # Stand des letzten Backups notieren (= RPO)
restic restore latest --target ~/drill/restore
```
Die VM muss dafür backup-lxc erreichen (Heimnetz-IP statt NetBird-IP verwenden).

**B) Fallback ohne Off-Site-Backup:** neuestes `backups/daily/*.sql.gz` per
`scp` von srv-docker01 bzw. aus einem Hetzner-Server-Backup.

Im Restore liegen danach (Pfade unter `~/drill/restore/`):
- `home/timetracking_app/timetracking_app/backups/daily/*.sql.gz` — Datenbank
- `var/lib/docker/volumes/timetracking_app_backend_uploads/_data/` — Uploads
- `home/timetracking_app/timetracking_app/.env.production` — Konfiguration

## 3. Code + Konfiguration

```bash
cd ~/drill
git clone -b claude/next-version-roadmap-ks0D0 https://github.com/cramboeck/timetracking_app.git app
cd app
cp ~/drill/restore/home/timetracking_app/timetracking_app/.env.production .env.drill
chmod 600 .env.drill
```
`.env.drill` anpassen (`nano .env.drill`) — Bremsen aus Abschnitt 0:
```
FRONTEND_URL=http://<VM-IP>:8088
PORTAL_URL=http://<VM-IP>:8088
BACKEND_URL=http://<VM-IP>:8088
CORS_ORIGINS=http://<VM-IP>:8088
EMAIL_TEST_MODE=true
EMAIL_TEST_RECIPIENT=<deine Adresse>
AZURE_TENANT_ID=
AZURE_CLIENT_ID=
AZURE_CLIENT_SECRET=
GRAPH_MAIL_FROM=
ENTRA_TENANT_ID=
ENTRA_CLIENT_ID=
ENTRA_CLIENT_SECRET=
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
```
(Vorhandene Zeilen ändern, nicht doppelt anlegen.) `DB_PASSWORD`, `JWT_SECRET`
etc. bleiben wie in Prod.

## 4. Volumes + Uploads

```bash
./scripts/setup-volumes.sh
UP=$(docker volume inspect -f '{{ .Mountpoint }}' timetracking_app_backend_uploads)
sudo cp -a ~/drill/restore/var/lib/docker/volumes/timetracking_app_backend_uploads/_data/. "$UP"/
sudo ls "$UP"     # tickets/, assets/, customer-logos/, invoices/ …
```

## 5. Datenbank einspielen

```bash
DC="docker compose -f docker-compose.production.yml -f docker-compose.restore-drill.yml --env-file .env.drill"
$DC up -d database
sleep 15
DUMP=$(ls -t ~/drill/restore/home/timetracking_app/timetracking_app/backups/daily/*.sql.gz | head -1)
DB_CONTAINER=ramboflow-db ./scripts/restore-database.sh "$DUMP"     # fragt „ja/nein“
```

## 6. App starten

```bash
$DC up -d --build backend frontend nginx
$DC ps
docker logs ramboflow-backend 2>&1 | grep -E "Hintergrund-Jobs deaktiviert|Email Test Mode"
```
**Muss** erscheinen: `⏸️  Hintergrund-Jobs deaktiviert` und `Email Test Mode: Enabled`.
Sonst sofort `$DC stop backend` und Abschnitt 0/3 prüfen.

⏱️ **Zeit notieren** („App erreichbar“). Browser: `http://<VM-IP>:8088`

## 7. Prüfliste

- [ ] Login mit deinem Passwort-Konto (Microsoft-Login ist absichtlich aus)
- [ ] Zeiten: letzter Eintrag vorhanden — Datum/Uhrzeit notieren (→ Datenverlust = RPO)
- [ ] Kunden, Projekte, Tickets vollständig (Stichprobe + Zahlen unten)
- [ ] Ticket-Anhang öffnen (Bild + PDF)
- [ ] Kundenlogos sichtbar
- [ ] Rechnungseingang: Beleg-PDF öffnet
- [ ] Gerät mit Etikett öffnen
- [ ] Kundenportal-Login (`http://<VM-IP>:8088/portal`) mit einem Test-Portalkonto

Zahlen vergleichen (Test-VM vs. Prod, gleiche Abfrage auf beiden):
```bash
docker exec ramboflow-db psql -U timetracking -d timetracking -c "
SELECT (SELECT count(*) FROM customers WHERE deleted_at IS NULL) kunden,
       (SELECT count(*) FROM time_entries) zeiten,
       (SELECT count(*) FROM tickets) tickets,
       (SELECT count(*) FROM assets) geraete,
       (SELECT max(start_time) FROM time_entries) letzte_zeit;"
```

## 8. Aufräumen — Pflicht

Die VM enthält **alle Kundendaten und Zugangsdaten**:
```bash
$DC down
```
Danach die **VM in Proxmox löschen** (Destroy, inkl. Platten) und
`~/drill/restic.pass` ist damit ebenfalls weg.

## 9. Protokoll (pro Durchlauf ausfüllen)

| Feld | Wert |
|---|---|
| Datum / durchgeführt von | |
| Backup-Quelle (A restic / B Fallback) | |
| Stand des Backups (Snapshot-Zeit) | |
| Beginn → App erreichbar (Dauer = RTO) | |
| Letzter Zeiteintrag im Restore (Datenverlust = RPO) | |
| Zahlen Kunden/Zeiten/Tickets/Geräte — Prod vs. Restore | |
| Prüfliste vollständig? Abweichungen | |
| Probleme + was an der Anleitung geändert wurde | |
| VM gelöscht? | |

## Unterschiede im echten Ernstfall

- Neuer Server bei Hetzner statt Proxmox-VM; `.env.production` **unverändert**
  verwenden, `docker-compose.restore-drill.yml` **weglassen**
  (Jobs + Mails sollen ja laufen).
- Zertifikate: Volume `letsencrypt` aus dem Backup zurückspielen
  (`var/lib/docker/volumes/timetracking_app_letsencrypt/_data/`) oder mit
  `scripts/add-portal-cert.sh` neu ausstellen.
- DNS (`app`, `portal`, `docs`) auf die neue IP, Hetzner Cloud Firewall
  anhängen, NetBird auf dem neuen Server einrichten.
- Danach `./scripts/deploy.sh` wie gewohnt.
