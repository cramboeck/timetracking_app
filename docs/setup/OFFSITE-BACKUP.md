# Off-Site-Backup auf den Proxmox-Server zu Hause

srv-docker01 sichert täglich **verschlüsselt** (restic) auf einen kleinen
Backup-Container (LXC) auf dem Proxmox-Server zu Hause — über NetBird.
Der Backup-Server läuft im **Nur-Anhängen-Modus**: srv-docker01 kann neue
Sicherungen ablegen, aber **keine löschen oder überschreiben**. Wer
srv-docker01 übernimmt, kommt an die Sicherungen zu Hause nicht heran.
Aufgeräumt (alte Stände löschen) wird nur auf dem Backup-Server selbst.

Gesichert werden: tägliche Datenbank-Dumps, Uploads (Anhänge, Logos, Belege),
Zertifikate, `.env.production` (verschlüsselt). Skript: `scripts/backup-offsite.sh`.

```
srv-docker01 ──NetBird──▶ backup-lxc :8000 (rest-server --append-only)
                            └── /srv/restic/srv-docker01  (restic-Repository)
```

---

## 1. LXC auf dem Proxmox-Server anlegen

Proxmox-Weboberfläche → **Create CT**:
- Template: Debian 12 oder 13, **unprivileged**
- Hostname: `backup-lxc`, 1 CPU, 512 MB RAM
- Disk: so groß wie nötig (Start: 100 GB reicht lange — DB-Dumps sind klein,
  Uploads wachsen langsam)
- Netzwerk: DHCP im Heimnetz

NetBird braucht im Container das TUN-Gerät. Auf dem **Proxmox-Host**
(`<ID>` = Container-Nummer):
```bash
cat >> /etc/pve/lxc/<ID>.conf <<'EOF'
lxc.cgroup2.devices.allow: c 10:200 rwm
lxc.mount.entry: /dev/net/tun dev/net/tun none bind,create=file
EOF
pct reboot <ID>
```

## 2. Im Container: NetBird + rest-server

```bash
apt update && apt full-upgrade -y
apt install -y curl apache2-utils restic

# NetBird (Setup-Key im NetBird-Dashboard erzeugen — NICHT in Chats kopieren)
curl -fsSL https://pkgs.netbird.io/install.sh | sh
netbird up --management-url https://netbird.ramboeck-it.com --setup-key <SETUP-KEY>
netbird status   # NetBird-IP notieren (100.x.y.z)

# rest-server (aktuelle Version: github.com/restic/rest-server/releases)
V=0.13.0
curl -fsSLO https://github.com/restic/rest-server/releases/download/v$V/rest-server_${V}_linux_amd64.tar.gz
tar xzf rest-server_${V}_linux_amd64.tar.gz
install -m 755 rest-server_${V}_linux_amd64/rest-server /usr/local/bin/

useradd --system --home /srv/restic --shell /usr/sbin/nologin restic
mkdir -p /srv/restic && chown restic:restic /srv/restic

# Zugang für srv-docker01 (Passwort in Keeper ablegen)
htpasswd -B -c /srv/restic/.htpasswd srv-docker01
chown restic:restic /srv/restic/.htpasswd && chmod 600 /srv/restic/.htpasswd

cat > /etc/systemd/system/rest-server.service <<'EOF'
[Unit]
Description=restic REST server (append-only)
After=network-online.target netbird.service

[Service]
User=restic
ExecStart=/usr/local/bin/rest-server --path /srv/restic --listen :8000 --append-only --private-repos --htpasswd-file /srv/restic/.htpasswd
Restart=on-failure
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/srv/restic

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload && systemctl enable --now rest-server
systemctl status rest-server --no-pager
```

`--private-repos`: der Benutzer `srv-docker01` sieht nur `/srv/restic/srv-docker01/`.

## 3. NetBird-Regel

NetBird-Dashboard → Access Control → neue Policy:
- Quelle: Gruppe von **srv-docker01** → Ziel: Gruppe von **backup-lxc**
- Protokoll **TCP**, Port **8000**, Richtung nur in diese Richtung

So erreicht srv-docker01 nur den Backup-Port — nichts sonst im Heimnetz.

## 4. srv-docker01 einrichten

```bash
sudo apt install -y restic
sudo mkdir -p /etc/ramboflow && sudo chmod 700 /etc/ramboflow

# Repository-Passwort erzeugen (verschlüsselt die Daten) — SOFORT in Keeper
sudo sh -c 'openssl rand -base64 32 > /etc/ramboflow/restic.pass && chmod 600 /etc/ramboflow/restic.pass'
sudo cat /etc/ramboflow/restic.pass   # → Keeper „RamboFlow – Off-Site-Backup“, dann Terminal leeren

# Zugang zum Backup-Server (NetBird-IP + htpasswd-Passwort aus Schritt 2)
sudoedit /etc/ramboflow/restic.env
```
Inhalt von `/etc/ramboflow/restic.env`:
```
RESTIC_REPOSITORY=rest:http://srv-docker01:<HTPASSWD-PASSWORT>@<NETBIRD-IP-BACKUP-LXC>:8000/srv-docker01/
RESTIC_PASSWORD_FILE=/etc/ramboflow/restic.pass
# optional, Leerzeichen-getrennt (z. B. BookStack-Daten):
# OFFSITE_EXTRA_PATHS="/pfad/zu/bookstack"
```
```bash
sudo chmod 600 /etc/ramboflow/restic.env

# Erster Lauf (legt das Repository an)
sudo /home/timetracking_app/timetracking_app/scripts/backup-offsite.sh
sudo /home/timetracking_app/timetracking_app/scripts/backup-offsite.sh status

# Täglich 02:30
sudo crontab -e
# 30 2 * * * /home/timetracking_app/timetracking_app/scripts/backup-offsite.sh >> /var/log/ramboflow-offsite.log 2>&1
```
HTTP statt HTTPS ist hier in Ordnung: der Verkehr läuft im verschlüsselten
NetBird-Tunnel, und restic verschlüsselt die Daten ohnehin vor dem Senden.

**Gegenprobe Nur-Anhängen** (muss scheitern):
```bash
sudo bash -c 'set -a; . /etc/ramboflow/restic.env; restic forget --keep-last 1 --prune'
# → Fehler (z. B. „403 Forbidden“) = richtig so
```

## 5. Aufräumen — nur auf backup-lxc

```bash
# Repository-Passwort aus Keeper auf backup-lxc ablegen
install -m 600 /dev/null /root/restic.pass && nano /root/restic.pass

cat > /etc/cron.weekly/restic-prune <<'EOF'
#!/bin/sh
restic -r /srv/restic/srv-docker01 --password-file /root/restic.pass \
  forget --keep-daily 14 --keep-weekly 8 --keep-monthly 12 --prune
chown -R restic:restic /srv/restic/srv-docker01
EOF
chmod 755 /etc/cron.weekly/restic-prune
```

## 6. Wiederherstellen

Von srv-docker01 (Lesen ist erlaubt) oder direkt auf backup-lxc:
```bash
sudo bash -c 'set -a; . /etc/ramboflow/restic.env; restic snapshots'
sudo bash -c 'set -a; . /etc/ramboflow/restic.env; restic restore latest --target /tmp/restore'
ls /tmp/restore/home/timetracking_app/timetracking_app/backups/daily/
# DB einspielen: scripts/restore-database.sh <dump.sql.gz>
```
Ist srv-docker01 komplett weg: auf einem neuen Server restic installieren,
`restic.env` + `restic.pass` aus Keeper anlegen, `restic restore latest`.

## 7. Kontrolle

- `sudo scripts/backup-offsite.sh status` — letzter Stand sollte von heute/gestern sein
- `sudo scripts/backup-offsite.sh check` — prüft Repository + liest 5 % der Daten
- Log: `/var/log/ramboflow-offsite.log`

⚠️ Ohne **Repository-Passwort** (`restic.pass`) sind die Sicherungen nicht lesbar.
Es gehört in Keeper — zusätzlich zum htpasswd-Passwort.
