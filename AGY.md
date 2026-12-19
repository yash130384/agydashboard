# AGY.md — Antigravity Projekt-Verknüpfung & Systemarchitektur

Projekt: agydashboard  
Pfad: `/home/yash/Projects/agydashboard`  
GitHub: `https://github.com/yash130384/agydashboard`  

## Zweck
Dashboard-Projekt. Antigravity nutzt dieses Verzeichnis als Workspace (Start mit `agy --project agydashboard` oder `cd` hierher + `agy`).

## Konventionen
- Sprache: Deutsch für Dokumentation, Englisch für Quellcode & Variablen.
- Commits: Conventional Commits `type: subject` (`fix:`, `feat:`, `docs:`, `chore:`).

---

# Architektur- & Implementierungsplan: Migration auf Cloudflare Named Tunnel (`dragonhouse.space`)

## 1. Zielsetzung & Übersicht

Alle Cloudflare-Tunnel des `agydashboard` werden vollständig von unzuverlässigen, temporären `*.trycloudflare.com` Quick-Tunnels auf den offiziellen Named Tunnel **`pimmel-tunnel`** unter der Domain **`dragonhouse.space`** umgestellt.

### Eckdaten der Infrastruktur
| Komponente | Pfad / Bezeichner | Zweck / Konfiguration |
|---|---|---|
| **Named Tunnel Name** | `pimmel-tunnel` | Fester Cloudflare Named Tunnel |
| **Tunnel UUID** | `b5c7fa60-f43e-487e-bad6-70975ca93823` | Cloudflare Tunnel ID |
| **Konfigurationsdatei** | `/home/yash/.cloudflared/config.yml` | Ingress-Regeln & Credentials |
| **Credentials Datei** | `/home/yash/.cloudflared/b5c7fa60-f43e-487e-bad6-70975ca93823.json` | Tunnel Auth Key |
| **Cloudflared Binary** | `/home/yash/bin/cloudflared` | CLI & Tunnel Connector Binary |
| **Systemd Service** | `cloudflared.service` (User Mode) | `systemctl --user restart cloudflared` |
| **Basis-Domain** | `dragonhouse.space` | Offizielle Domain mit Cloudflare DNS & TLS |

---

## 2. Definierte Service-Subdomains (2–4 Buchstaben)

Alle bekannten und primären Systemdienste erhalten prägnante Subdomains von 2 bis maximal 4 Buchstaben:

| Subdomain | Vollständige URL | Lokaler Port | Dienst / Prozess | Aktueller Status |
|---|---|---|---|---|
| **ha** | `https://ha.dragonhouse.space` | `8123` | Home Assistant Core (`hass`) | Bereits in `config.yml` & DNS aktiv |
| **ai** | `https://ai.dragonhouse.space` | `20128` | 9Router AI Gateway (`next-server`) | Bereits in `config.yml` & DNS aktiv |
| **dash** | `https://dash.dragonhouse.space` *(sowie `https://dragonhouse.space`)* | `5000` | agydashboard System Dashboard | `dragonhouse.space` aktiv; `dash` neu |
| **cast** | `https://cast.dragonhouse.space` | `3000` | xdcc-load-cast / PulseCast (`node`) | Neu anzulegen |
| **tele** | `https://tele.dragonhouse.space` | `8000` | TelemetryVault ACC Telemetry (`uvicorn`) | Neu anzulegen |
| **mat** | `https://mat.dragonhouse.space` | `5580` | Python Matter Server (`matter-server`) | Neu anzulegen |
| **head** | `https://head.dragonhouse.space` | `8787` | Headroom AI Context Compression | Neu anzulegen |

---

## 3. Architektur des dynamischen Named-Tunnel-Managers

Anstelle des bisherigen `CloudflaredTunnelManager`, der eigene Subprozesse mit `--url http://127.0.0.1:<port>` gestartet hat, übernimmt künftig ein thread-sicherer **`CloudflaredNamedTunnelManager`** die Verwaltung:

```mermaid
flowchart TD
    A[WebserverScanner entdeckt LISTEN Port] --> B{Port in Filterliste? 22, 111, 5432...}
    B -- Ja --> C[Ignorieren]
    B -- Nein --> D{Bereits in config.yml / Static Map?}
    D -- Ja --> E[Sofort https://subdomain.dragonhouse.space zurückgeben]
    D -- Nein --> F[Auto-Generierung: Eindeutiges 2-4 Buchstaben Kürzel]
    F --> G[DNS CNAME erstellen via cloudflared route dns]
    G --> H[config.yml sperren & Ingress Rule vor 404 einfügen]
    H --> I[Validation: cloudflared tunnel ingress validate]
    I -- Validierung OK --> J[systemctl --user restart cloudflared]
    I -- Fehler --> K[Backup config.yml.bak wiederherstellen & Warnung]
    J --> L[URL im Memory-Cache & UI-Chips aktualisieren]
    E --> M[UI-Chip: CF: https://subdomain.dragonhouse.space]
    L --> M
```

### 3.1 Subdomain-Generierungs-Algorithmus (2–4 Zeichen)
Für neu gefundene Webdienste erzeugt die Funktion `generate_subdomain(port, process_name, title)` automatisch ein valides Kürzel:
1. **Prioritäts-Lookup**: Prüfen, ob für den Port ein statischer Eintrag in `STATIC_PORT_SUBDOMAINS` existiert.
2. **Kandidaten aus Namen extrahieren**:
   - Bereinigen von `process_name` / `title` (nur `a-z0-9`, Kleinbuchstaben).
   - Generische Namen wie `python`, `node`, `docker`, `system` werden übersprungen.
   - Prägnante 3-4 Buchstaben-Präfixe (z.B. `grafana` -> `graf`, `ollama` -> `olla`, `plex` -> `plex`, `caddy` -> `cad`).
3. **Fallback bei Namenskollision oder generischen Diensten**:
   - `s` + letzte 2-3 Stellen des Ports (z.B. Port `8080` -> `s808`, Port `9000` -> `s900`, Port `4200` -> `s420`).
   - Garantiert strikt das Format: `^[a-z0-9]{2,4}$`.
4. **Kollisionsprüfung**:
   - Prüfung gegen alle bereits in `/home/yash/.cloudflared/config.yml` vorhandenen Hostnames und DNS-Reservierungen.

### 3.2 DNS-Provisionierung
Für jedes neue Kürzel wird folgender Befehl ausgeführt:
```bash
/home/yash/bin/cloudflared tunnel route dns -f pimmel-tunnel <subdomain>.dragonhouse.space
```
- `-f` (`--overwrite-dns`): Überschreibt eventuell verwaiste alte DNS-Records sicher.
- Nutzt die existierenden Credentials in `/home/yash/.cloudflared/cert.pem`.

### 3.3 Ingress-Regel in `config.yml` atomar einpflegen
Die Konfiguration `/home/yash/.cloudflared/config.yml` besitzt die Ingress-Struktur:
```yaml
tunnel: b5c7fa60-f43e-487e-bad6-70975ca93823
credentials-file: /home/yash/.cloudflared/b5c7fa60-f43e-487e-bad6-70975ca93823.json

ingress:
  - hostname: dragonhouse.space
    service: http://localhost:5000
  - hostname: dash.dragonhouse.space
    service: http://localhost:5000
  - hostname: ha.dragonhouse.space
    service: http://localhost:8123
  - hostname: ai.dragonhouse.space
    service: http://localhost:20128
  - hostname: cast.dragonhouse.space
    service: http://localhost:3000
  - hostname: tele.dragonhouse.space
    service: http://localhost:8000
  - hostname: mat.dragonhouse.space
    service: http://localhost:5580
  - hostname: head.dragonhouse.space
    service: http://localhost:8787
  # [Dynamische Ingress-Regeln werden hier eingefügt]
  - service: http_status:404
```
**Sicherheitsmechanismus:**
- Vor jedem Schreibvorgang wird `/home/yash/.cloudflared/config.yml.bak` erstellt.
- Neue Hostname-Einträge werden *vor* dem Catch-All `- service: http_status:404` eingefügt.
- Nach dem Schreiben erfolgt die Validierung via:
  ```bash
  /home/yash/bin/cloudflared tunnel --config /home/yash/.cloudflared/config.yml ingress validate
  ```
- Nur wenn die Validierung `OK` (Exit-Code 0) zurückgibt, wird der Daemon neu gestartet. Andernfalls erfolgt ein sofortiges Rollback.

### 3.4 Tunnel-Service Neustart
```bash
systemctl --user restart cloudflared
```
Erfolgt über Python `subprocess.run(["systemctl", "--user", "restart", "cloudflared"], check=True)`.
Ein Mutex (`threading.Lock`) und ein kurzes Cooldown-Debouncing (3–5 Sekunden) verhindern mehrfache Neustarts bei Scans mehrerer neuer Ports.

---

## 4. Vollständige Bereinigung aller alten Quick-Tunnel

1. **Beenden aller aktiven Quick-Tunnel-Prozesse**:
   - Suche aller Prozesse mit `cmdline` enthält `cloudflared` und `--url` oder `.trycloudflare.com` und Senden von `SIGTERM` / `SIGKILL`.
2. **Deaktivierung des alten systemd-Dienstes**:
   ```bash
   systemctl --user stop cloudflared-tunnels.service || true
   systemctl --user disable cloudflared-tunnels.service || true
   ```
3. **Bereinigung alter Dateien**:
   - Entfernen oder Leeren von `/tmp/cloudflared_*.log`.
   - Migration bzw. Aufräumen von `/home/yash/.cloudflared-urls/*.url`.
   - Ersetzen von `/home/yash/bin/cloudflared-tunnel.sh` durch ein Deprecation-Script oder Stilllegung.
4. **Code-Bereinigung in `app.py`**:
   - Entfernung aller Regex-Suchen nach `trycloudflare.com`.
   - Entfernung von `subprocess.Popen([self.binary_path, "tunnel", "--url", ...])`.

---

## 5. Änderungen im Detail (File by File)

### 5.1 `/home/yash/.cloudflared/config.yml`
- Eintragen der 7 festen Services (`dragonhouse.space`, `dash`, `ha`, `ai`, `cast`, `tele`, `mat`, `head`).
- Catch-All Regel `- service: http_status:404` am Ende sicherstellen.

### 5.2 DNS CNAMEs via Cloudflared CLI
Ausführen der initialen Registrierungen:
```bash
/home/yash/bin/cloudflared tunnel route dns -f pimmel-tunnel dash.dragonhouse.space
/home/yash/bin/cloudflared tunnel route dns -f pimmel-tunnel cast.dragonhouse.space
/home/yash/bin/cloudflared tunnel route dns -f pimmel-tunnel tele.dragonhouse.space
/home/yash/bin/cloudflared tunnel route dns -f pimmel-tunnel mat.dragonhouse.space
/home/yash/bin/cloudflared tunnel route dns -f pimmel-tunnel head.dragonhouse.space
```

### 5.3 `/home/yash/Projects/agydashboard/app.py`
1. **`SERVICE_REGISTRY`**:
   - Hinzufügen von `mat` (5580, `Matter Server`).
   - Vorkonfigurierte `cf_url`-Einträge:
     - `dashboard` (5000): `https://dash.dragonhouse.space`
     - `telemetry` (8000): `https://tele.dragonhouse.space`
     - `xdcc` (3000): `https://cast.dragonhouse.space`
     - `9router` (20128): `https://ai.dragonhouse.space`
     - `headroom` (8787): `https://head.dragonhouse.space`
     - `homeassistant` (8123): `https://ha.dragonhouse.space`
     - `matter` (5580): `https://mat.dragonhouse.space`
2. **Klasse `CloudflaredNamedTunnelManager`**:
   - `get_url(port)`: Liest statische & dynamische Zuordnungen aus `config.yml` oder Cache (`https://<subdomain>.dragonhouse.space`).
   - `ensure_tunnel(port, process_name="", title="")`: Prüft `config.yml`, generiert Subdomain falls unbekannt, erstellt DNS-Eintrag, fügt Ingress-Regel ein, validiert & startet `cloudflared.service` neu.
   - `kill_legacy_quick_tunnels()`: Tötet laufende Quick-Tunnel-Prozesse beim Start.
   - `stop_tunnel(port)`: Entfernt Ingress-Regel optional bei Dienst-Beendigung oder belässt sie persistent.
3. **`get_cloudflared_urls()`**:
   - Gibt das Mapping aller Ports/Dienste auf ihre `https://<subdomain>.dragonhouse.space` URLs zurück.
4. **`WebserverScanner.scan()` & `get_cloudflared_map()`**:
   - Verwendet direkt `cf_tunnel_manager.get_all_urls()` bzw. `ensure_tunnel(port)`.
   - Bereitstellung sauberer `cloudflared_url` Werte für alle erkannten Server.
5. **UI-Chips & Templates**:
   - Jinja2-Template & JavaScript-Aktualisierung:
     - Badge zeigt direkt den sauberen Link: `☁️ CF: https://<subdomain>.dragonhouse.space` (oder gekürzt `☁️ <subdomain>.dragonhouse.space`).
     - Kein Lade-Hänger mehr wegen fehlender Quick-Tunnel-Logs.

---

## 6. Verifikationsplan

### Schritt 1: DNS- und Tunnel-Auflösung
```bash
python3 -c "
import socket
for sub in ['dash', 'ha', 'ai', 'cast', 'tele', 'mat', 'head']:
    host = f'{sub}.dragonhouse.space'
    print(host, '->', socket.gethostbyname(host))
"
```
*Erwartung*: Alle 7 Subdomains lösen auf Cloudflare Edge IPs (z.B. `188.114.96.4` / `188.114.97.4`) auf.

### Schritt 2: Ingress-Konfiguration und Validierung
```bash
/home/yash/bin/cloudflared tunnel --config /home/yash/.cloudflared/config.yml ingress validate
```
*Erwartung*: `Validating rules... OK`.

### Schritt 3: Systemd-Status & Prozessprüfung
```bash
systemctl --user status cloudflared
systemctl --user status cloudflared-tunnels.service  # Soll inaktiv/disabled sein
ps aux | grep -E "cloudflared.*--url"               # Soll 0 Treffer liefern
```

### Schritt 4: End-to-End HTTP(S)-Aufrufe
Prüfung der HTTPS-Routen von extern/über Cloudflare:
- `https://dash.dragonhouse.space` -> HTTP 200 (agydashboard)
- `https://ha.dragonhouse.space` -> Home Assistant Login
- `https://ai.dragonhouse.space` -> 9Router Gateway
- `https://cast.dragonhouse.space` -> PulseCast / XDCC
- `https://tele.dragonhouse.space` -> TelemetryVault
- `https://mat.dragonhouse.space` -> Matter Server

### Schritt 5: Dynamische Auto-Generierung testen
Simulierter Testlauf: Starten eines Test-HTTP-Servers auf Port 8899:
```bash
python3 -m http.server 8899 &
```
- Überprüfen, ob `agydashboard` den Server erkennt.
- Überprüfen, ob ein 2-4 Buchstaben-Kürzel generiert wird.
- Überprüfen, ob `config.yml` aktualisiert und `cloudflared` neu gestartet wird.
- Beenden des Test-Servers.

### Schritt 6: Dashboard-UI Verifikation
Aufruf des Dashboards unter `http://localhost:5000` bzw. `https://dash.dragonhouse.space`:
- Überprüfung der Chips in der LCARS Webserver-Liste: Jeder Server zeigt einen `☁️ CF: https://<subdomain>.dragonhouse.space` Chip, der per Klick die Seite öffnet.

---

# PulseCast Media & XDCC Erweiterungen

## 1. Direkte Wiedergabe im lokalen Media Player (HTTP Range Streaming & M3U-Streamdateien)
- **Streaming-Proxy-Endpunkt**:
  `GET /api/pulsecast/media/stream/<path:filename>` (sowie `HEAD`)
  Leitet native HTTP Range Requests transparent an `http://127.0.0.1:3000/api/media/stream/<filename>` weiter.
  - Transparente Weiterleitung von Request-Headern (`Range`, `If-Range`) und Query-Parametern (`transcode=audio`, `ss=...`).
  - Durchreichen relevanter Response-Header (`206 Partial Content`, `Content-Range`, `Accept-Ranges: bytes`, `Content-Type`, `Content-Length`, `Cache-Control`, `ETag`, `Last-Modified`).
  - Flüssiges Seeken und latenzfreies Streaming.
- **M3U Stream-Datei Generator / Proxy**:
  `GET /api/pulsecast/media/stream.m3u`
  - Parameter: `filename` (z.B. `Filme/1108046_Coyote_vs_ACME_2026_NEU.mkv`), optional `title` (Anzeigetitel), optional `code` (Command Code z.B. `0901`).
  - Validiert Autorisierung (`_pulsecast_authorized()`).
  - Generiert `#EXTM3U` Playlist-Datei mit dynamischer Stream-URL (`http(s)://<host>/api/pulsecast/media/stream/<filename>?code=...`).
  - Response-Header: `Content-Type: application/x-mpegurl; charset=utf-8`, `Content-Disposition: attachment; filename="<clean_title>.m3u"`, `Cache-Control: no-cache`.
  - **1-Klick Wiedergabe**: Beim Anklicken/Download öffnet das Betriebssystem (Windows, macOS, Linux, Android) die Datei sofort im verknüpften Player (VLC, PotPlayer, IINA) mit voller nativer Audio-Unterstützung (AC3, E-AC3, DTS, TrueHD) und Seeking!
- **Audio-Transcode Proxy & Codec-Probing**:
  - `GET /api/pulsecast/media/probe/<path:filename>`:
    Fragt `http://127.0.0.1:3000/api/media/probe/<filename>` ab und liefert JSON `{ filename, needsAudioTranscode: true/false }` zurück (mittels `ffprobe`-Analyse unkompatibler Browser-Audiocodecs wie AC3, E-AC3, DTS).
  - `GET /api/pulsecast/media/transcode/<path:filename>` (sowie `HEAD`):
    Transparentes Streaming von `http://127.0.0.1:3000/api/media/transcode/<filename>` mit On-the-Fly Konvertierung von Video-Audiospuren nach AAC.
  - Query-Parameter `?transcode=audio` oder `?transcode=true` an `/api/pulsecast/media/stream/<filename>` wird transparent an Port 3000 durchgereicht.
- **LCARS Media Player Modal (`#pulsecastPlayerModal`)**:
  - **📥 1-Klick M3U Stream-Datei**: Prominenter LCARS Action-Button `📥 VLC / MEDIA PLAYER STREAM-DATEI (.M3U)` zum direkten Download der Playlist für externe Player.
  - **Web-Player (Browser)**: Integriertes LCARS HTML5 `<video controls autoplay playsinline>` Player-Modal direkt im Dashboard.
    - Automatisches Codec-Probing beim Start: Erkennt AC-3/DTS und schaltet automatisch auf Audio-Transcoding um.
    - Audio-Umschalter im UI: `🔊 TON: AAC (KOMPATIBEL)` / `🎬 TON: ORIGINAL (NATIV)` inklusive Beibehaltung der aktuellen Abspielposition (`currentTime`).
    - Visueller Status-Hinweis über aktiven Audiomodus (`🔊 Audio-Transcoding aktiv (AAC Stereo/5.1 für ruckelfreien Browser-Ton)`).
  - **App-Protokoll URL-Schemes**:
    - **VLC Media Player**: `vlc://<stream_url>`
    - **PotPlayer (Windows)**: `potplayer://<stream_url>`
    - **IINA (macOS)**: `iina://weblink?url=<encoded_url>`
    - **nPlayer (Mobile)**: `nplayer-<stream_url>`
    - Ergänzt um deutliche Hinweise: `(Nur wenn App-Protokoll registriert)`.
  - **Im neuen Tab öffnen**: Direkte Wiedergabe via `window.open(streamUrl, '_blank')`.
  - **Stream-URL kopieren**: Kopiert direkte HTTP Range Stream-URL in die Zwischenablage inkl. optischer Erfolgsanzeige.
- **UI-Aktion `▶ IN PLAYER ÖFFNEN`**:
  - In der Download-Warteschlange bei Status `completed` (FERTIG).
  - Im Katalog-Browser bei lokalen Mediendateien (`isXtream === false`).
  - Im Episoden-Modal bei lokal verfügbaren Serien-Episoden.

## 2. XDCC-Suche: Quellenauswahl & Movie Gods Top-Downloads
- **Quellenauswahl**:
  - LCARS-Pills in der XDCC-Suchmaske: `XDCC.EU Relay` (Standard) und `Movie Gods (IRC)`.
- **Movie Gods Top-Downloads / Favoriten**:
  - Bei aktiver Movie Gods Quelle wird der Bereich `⭐ MOVIE GODS TOP-DOWNLOADS / FAVORITEN` eingeblendet.
  - Button `⭐ TOP-DOWNLOADS / FAVORITEN LADEN` ruft `/api/pulsecast/search?q=!topdl&source=moviegods` ab.
  - LCARS-Tabelle mit Spalten: `GETS` (z.B. 265x), `DATEINAME`, `GRÖSSE`, `AKTION` (`🔍 SUCHEN`).
  - Klick auf einen Top-Download übernimmt den Dateinamen sofort in das Suchfeld, setzt die Quelle auf Movie Gods und führt die Suche nach Bots & Packs sofort aus.
- **Parametrisierung & Download**:
  - Übergabe von `source=moviegods` an `/api/pulsecast/search`.
  - Beim Download via `/api/pulsecast/download/xdcc` wird automatisch der Channel `#moviegods` gesetzt.

---

# Architektur- & Implementierungsplan: Zentrale User-Verwaltung & Cloudflare-Zugangsabsicherung (*.dragonhouse.space)

## 1. Zielsetzung & Geltungsbereich

Dieser Architektur- und Umsetzungsplan definiert das Sicherheitsmodell, den Authentifizierungs-Flow, die Benutzeroberfläche und die technische Infrastruktur für eine zentrale Benutzerverwaltung sowie die Absicherung aller externen Zugriffe über den Cloudflare Named Tunnel (`*.dragonhouse.space`).

### 1.1 Geltungsbereich (Scope-Matrix)
| Dienst / Subdomain | Lokaler Port | Status / Schutzmaßnahme | Begründung / Verhalten |
|---|---|---|---|
| **ha.dragonhouse.space** | 8123 | **Direkter Durchgriff (Ungeschützt)** | Besitzt bereits ein eigenes, vollwertiges Authentifizierungssystem (Home Assistant Auth). Bleibt direkt in `config.yml` auf Port 8123 geroutet. |
| **ai.dragonhouse.space** | 20128 | **Direkter Durchgriff (Ungeschützt)** | Besitzt eigenes Authentifizierungssystem (9Router Master Key / Auth). Bleibt direkt auf Port 20128 geroutet. |
| **dragonhouse.space** / **dash.dragonhouse.space** | 5000 | **Dashboard & Login-Zentrale** | Enthält den öffentlichen LCARS Login-Bildschirm (`/login`), die zentralen Auth-APIs sowie die Admin-Oberfläche hinter Command-Code `0901`. |
| **cast.dragonhouse.space** | 3000 | **GESCHÜTZT via Auth-Proxy** | PulseCast besitzt kein eigenes Multi-User-Login. Zugriff erfordert gültige LCARS-Session mit Berechtigung `pulsecast`. |
| **tele.dragonhouse.space** | 8000 | **GESCHÜTZT via Auth-Proxy** | TelemetryVault ACC Telemetriedienst besitzt kein Login. Zugriff erfordert LCARS-Session mit Berechtigung `telemetryvault`. |
| **mat.dragonhouse.space** | 5580 | **GESCHÜTZT via Auth-Proxy** | Matter Server Web-UI / WebSocket besitzt kein eigenes Login. Zugriff erfordert LCARS-Session mit Berechtigung `matter`. |
| **head.dragonhouse.space** | 8787 | **GESCHÜTZT via Auth-Proxy** | Headroom AI Service besitzt kein Login. Zugriff erfordert LCARS-Session mit Berechtigung `headroom`. |
| **port.dragonhouse.space** | 631 | **GESCHÜTZT via Auth-Proxy** | CUPS Druckerdienst Web-UI besitzt kein Internet-Login. Zugriff erfordert LCARS-Session mit Berechtigung `cups`. |
| *Künftige Webdienste* | dynamisch | **GESCHÜTZT (Default)** | Automatisch erkannte Webdienste werden per Default über den Auth-Proxy abgesichert (Secure by Default). |

### 1.2 Netzwerk-Verhalten: LAN vs. WAN (Zero-Interference-Prinzip)
- **Lokaler Netzwerk-Zugriff (LAN / `192.168.x.x` & `localhost`)**:
  - Lokale Geräte im Heimnetzwerk (Smart TVs, lokale Browser, ACC Telemetrie-Clients, HA-Integrationen, Drucker) verbinden sich direkt mit den lokalen IP-Adressen und Ports (z.B. `http://192.168.31.169:3000` oder `http://localhost:8000`).
  - Diese Verbindungen laufen physisch nicht über Cloudflare und berühren den Auth-Proxy nicht.
  - **Ergebnis**: Absolut freier, latenzfreier und unauthentifizierter Zugriff im gesamten lokalen Netzwerk, exakt wie gefordert.
- **Externer Zugriff (WAN / `*.dragonhouse.space`)**:
  - Alle externen Zugriffe treffen am Cloudflare Edge ein und werden über den Named Tunnel `pimmel-tunnel` (`cloudflared`) an den Host weitergeleitet.
  - Bei geschützten Subdomains leitet `cloudflared` den Traffic an den lokalen Auth-Reverse-Proxy (`127.0.0.1:5050`) weiter.

---

## 2. Systemarchitektur & Request-Flow

```mermaid
flowchart TD
    subgraph WAN["Externer WAN-Zugriff"]
        Client["Externer Browser / Client"]
    end

    subgraph CloudflareEdge["Cloudflare Edge (*.dragonhouse.space)"]
        CF["Cloudflare DNS & TLS Edge"]
    end

    subgraph Host["Host System (BiggerPimmel)"]
        CFTunnel["cloudflared pimmel-tunnel\n(Ingress Router)"]
        
        subgraph AuthComponents["LCARS Auth Subsystem"]
            AuthProxy["LCARS Auth-Proxy\n(127.0.0.1:5050 / asyncio)"]
            UserDB[("users.db (SQLite)\nUsers, Sessions, Audit")]
            AgyDash["agydashboard (Port 5000)\n• /login (LCARS UI)\n• /api/auth/*\n• /api/users/* (Code 0901)"]
        end

        subgraph DirectEndpoints["Direkte Dienste (Eigener Auth)"]
            HA["Home Assistant (Port 8123)"]
            AI["9Router (Port 20128)"]
        end

        subgraph ProtectedEndpoints["Geschützte Dienste"]
            PulseCast["PulseCast (Port 3000)"]
            Telemetry["TelemetryVault (Port 8000)"]
            Matter["Matter Server (Port 5580)"]
            Headroom["Headroom (Port 8787)"]
            CUPS["CUPS (Port 631)"]
        end
    end

    subgraph LAN["Lokales Heimnetzwerk (192.168.31.x)"]
        LANClient["Lokaler Client / Smart-TV / ACC"]
    end

    Client -->|HTTPS Request| CF
    CF -->|Tunnel Stream| CFTunnel

    %% Ingress Routing
    CFTunnel -->|ha.dragonhouse.space:8123| HA
    CFTunnel -->|ai.dragonhouse.space:20128| AI
    CFTunnel -->|dash.dragonhouse.space:5000| AgyDash
    CFTunnel -->|dragonhouse.space:5000| AgyDash

    CFTunnel -->|cast, tele, mat, head, port| AuthProxy

    %% Auth Proxy Validation
    AuthProxy <-->|Session & Rights Check| UserDB
    AuthProxy -- "Nicht eingeloggt (Browser GET)" -->|302 Redirect| AgyDash
    AuthProxy -- "Nicht eingeloggt (API/WS)" -->|401 Unauthorized| Client
    AuthProxy -- "Eingeloggt aber fehlendes Recht" -->|403 LCARS Access Denied| Client
    AuthProxy -- "Autorisiert" -->|HTTP / WS / Range Streaming| ProtectedEndpoints

    %% LAN Direct
    LANClient -.->|Direktzugriff ohne Auth| ProtectedEndpoints
    LANClient -.->|Direktzugriff| DirectEndpoints
    LANClient -.->|Direktzugriff| AgyDash
```

---

## 3. Technische Spezifikation des Auth-Reverse-Proxys (`auth_proxy.py` / Port 5050)

### 3.1 Technologie-Wahl & Performance
- **Engine**: Asynchroner Server basierend auf Standardbibliothek `asyncio` (`asyncio.start_server`).
- **Zero-External-Dependencies**: Läuft out-of-the-box mit Python 3.14 Standardbibliothek.
- **Vorteil gegenüber reinem WSGI/Flask**:
  - Echtes, transparentes **Full-Duplex WebSocket Proxying** (`Upgrade: websocket` Handshake + bidirektionales Socket-Piping).
  - Latenzfreies **HTTP Range Request Streaming** (Video/Audio) ohne RAM-Pufferung durch direkte TCP-Chunk-Weiterleitung.
  - Geringster Ressourcenverbrauch (unter 15 MB RAM, 0% CPU im Leerlauf).

### 3.2 Routing- und Subdomain-Auflösung
Der Proxy ermittelt den Zielport anhand des eingehenden HTTP `Host`-Headers:
```python
SUBDOMAIN_PORT_MAP = {
    "cast": {"port": 3000, "service": "pulsecast"},
    "tele": {"port": 8000, "service": "telemetryvault"},
    "mat": {"port": 5580, "service": "matter"},
    "head": {"port": 8787, "service": "headroom"},
    "port": {"port": 631, "service": "cups"},
}
```
- Neue, dynamisch gefundene Webdienste werden über `CloudflaredNamedTunnelManager` zur Laufzeit in das Mapping synchronisiert.

### 3.3 Authentifizierungs- & Autorisierungs-Algorithmus
1. **Header-Analyse**:
   - Extrahiere Cookie `lcars_session`.
   - Extrahiere Client-IP aus `Cf-Connecting-Ip` (Cloudflare-Header) oder `X-Forwarded-For`.
2. **Session-Validierung**:
   - Session-Lookup in Cache / `users.db`.
   - Prüfen: `expires_at > CURRENT_TIMESTAMP`.
   - Prüfen: `user.is_active == 1`.
3. **Fall 1: Keine oder abgelaufene Session**:
   - Handelt es sich um eine HTML-Browser-Anfrage (`Accept: text/html` oder GET auf Web-Ressource):
     ```http
     HTTP/1.1 302 Found
     Location: https://dash.dragonhouse.space/login?return_to=https%3A%2F%2Fcast.dragonhouse.space%2Faktueller%2Fpfad
     Cache-Control: no-store, no-cache, must-revalidate
     ```
   - Handelt es sich um eine API/Fetch-Anfrage oder WebSocket-Handshake:
     ```http
     HTTP/1.1 401 Unauthorized
     Content-Type: application/json

     {"error": "Unauthorized", "login_url": "https://dash.dragonhouse.space/login"}
     ```
4. **Fall 2: Gültige Session, aber fehlendes Service-Recht**:
   - User hat z.B. nur Berechtigung für `["pulsecast"]`, ruft aber `mat.dragonhouse.space` (Matter) auf:
   - Rückgabe von **HTTP 403 Forbidden** mit stilsicherer LCARS-Fehlerseite:
     ```html
     LCARS SICHERHEITSPROTOKOLL // ZUGRIFF VERWEIGERT
     STATUS: 403 FORBIDDEN // BENUTZER: {username}
     BERECHTIGUNG FÜR DIENST '{service}' NICHT VORHANDEN.
     ```
5. **Fall 3: Voll autorisiert**:
   - Transparentes Durchreichen an den lokalen Zielport (`127.0.0.1:<target_port>`).
   - Anreicherung nützlicher Upstream-Header:
     - `X-Forwarded-User: {username}`
     - `X-Forwarded-Host: {host}`
     - `X-Forwarded-Proto: https`

---

## 4. Datenmodell & Sicherheit (`users.db`)

### 4.1 SQLite Schema
Gespeichert unter `/home/cb/Projects/agydashboard/users.db` mit aktivierter WAL (`PRAGMA journal_mode=WAL;`).

```sql
-- 1. Benutzerverwaltung
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    hash_algo TEXT NOT NULL DEFAULT 'pbkdf2_sha256',
    display_name TEXT,
    is_active INTEGER NOT NULL DEFAULT 1,
    allowed_services TEXT NOT NULL DEFAULT '[]', -- JSON-Array, z.B. ["pulsecast", "telemetryvault"] oder ["*"]
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    last_login_at TIMESTAMP,
    notes TEXT
);

-- 2. Session-Store
CREATE TABLE IF NOT EXISTS sessions (
    session_id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMP NOT NULL,
    last_activity_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    ip_address TEXT,
    user_agent TEXT
);

-- 3. Audit & Security Log
CREATE TABLE IF NOT EXISTS auth_audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    username TEXT,
    event TEXT NOT NULL, -- LOGIN_SUCCESS, LOGIN_FAILED, LOGOUT, ACCESS_DENIED, USER_CREATED, USER_DELETED, PASSWORD_CHANGED
    target_service TEXT,
    ip TEXT,
    user_agent TEXT,
    details TEXT
);
```

### 4.2 Passwort-Sicherheit & Hashing-Algorithmus
- **Algorithmus**: `PBKDF2-HMAC-SHA256` mit 600.000 Iterationen (entspricht den aktuellen OWASP Password Storage Guidelines).
- **Salt**: 32 Bytes kryptografischer Zufall via `secrets.token_bytes(32)`.
- **Vergleich**: Konstanter Zeitvergleich via `hmac.compare_digest(calculated_hash, stored_hash)` zur Verhinderung von Side-Channel- / Timing-Angriffen.
- **Modularität**: Automatischer Upgrade-Pfad auf `Argon2id` oder `Bcrypt`, falls diese Bibliotheken im Python-Umfeld nachinstalliert werden.

### 4.3 Session-Management & Cookie-Sicherheit
- **Token-Erzeugung**: 256-Bit Entropie via `secrets.token_urlsafe(32)`.
- **Cookie-Attribute**:
  - `Name`: `lcars_session`
  - `Domain`: `.dragonhouse.space` (Führender Punkt garantiert Subdomain-weites Senden an `cast.dragonhouse.space`, `tele.dragonhouse.space`, etc.)
  - `Path`: `/`
  - `Secure`: `True` (Übertragung ausschließlich via HTTPS über Cloudflare)
  - `HttpOnly`: `True` (Nicht über clientseitiges JavaScript auslesbar, Schutz vor XSS)
  - `SameSite`: `Lax` (Ermöglicht automatische Übertragung bei Weiterleitungen von externen Links)
  - `Max-Age`: Konfigurierbar:
    - Standard: 86.400 Sekunden (24 Stunden).
    - Bei Option "Eingeloggt bleiben" (`remember=true`): 2.592.000 Sekunden (30 Tage).

---

## 5. Authentifizierungs-Flow & LCARS Login-Interface

### 5.1 Ablaufdiagramm (Auth-Flow)

```mermaid
sequenceDiagram
    autonumber
    actor User as Benutzer
    participant CF as Cloudflare Edge
    participant Proxy as Auth-Proxy (Port 5050)
    participant Dash as agydashboard (Port 5000)
    participant DB as users.db (SQLite)
    participant App as Ziel-Dienst (z.B. Port 3000)

    User->>CF: Aufruf https://cast.dragonhouse.space/downloads
    CF->>Proxy: Ingress HTTP GET (Host: cast.dragonhouse.space, kein Cookie)
    Proxy->>Proxy: Prüfe Cookie 'lcars_session' -> FEHLT
    Proxy-->>CF: 302 Redirect zu https://dash.dragonhouse.space/login?return_to=https://cast.dragonhouse.space/downloads
    CF-->>User: 302 Found
    User->>Dash: GET /login?return_to=https://cast.dragonhouse.space/downloads
    Dash-->>User: Rendert LCARS Login Terminal
    User->>Dash: POST /api/auth/login {user, pass, remember: true, return_to}
    Dash->>DB: Validiere Hash & erstelle Session
    DB-->>Dash: Session OK (Token: abc...)
    Dash-->>User: Set-Cookie: lcars_session=abc...; Domain=.dragonhouse.space; Secure; HttpOnly<br>JSON {redirect_url: "https://cast.dragonhouse.space/downloads"}
    User->>CF: Aufruf https://cast.dragonhouse.space/downloads (inkl. Cookie!)
    CF->>Proxy: Ingress HTTP GET (Cookie: lcars_session=abc...)
    Proxy->>DB: Validiere Token & prüfe Rechte für 'pulsecast'
    DB-->>Proxy: Valide & Berechtigt!
    Proxy->>App: Forward Request an 127.0.0.1:3000
    App-->>Proxy: Response Data (HTML/Media/JSON)
    Proxy-->>CF: Forward Response Data
    CF-->>User: Darstellung von PulseCast
```

### 5.2 Open-Redirect-Prävention
Der Parameter `return_to` wird vor dem Setzen des Weiterleitungs-Ziels streng validiert:
- Erlaubt sind ausschließlich URLs mit Hostname endend auf `.dragonhouse.space` (z.B. `https://cast.dragonhouse.space/*`) oder relative Pfade (z.B. `/`).
- Alle anderen Domains (z.B. `evil.com`) werden strikt verworfen und durch `https://dash.dragonhouse.space/` ersetzt.

---

## 6. LCARS Administrations-Oberfläche "USER-VERWALTUNG"

### 6.1 Autorisierungskonzept
- **Kein separater Master-Admin-Nutzer**: Die Administration erfolgt direkt über das existierende Sicherheitsmodell mit dem **Command Code `0901`**.
- Nach Eingabe des Command Codes im Dashboard (Bereich `CONFIG` unter `LCARS SICHERHEITSPROTOKOLL`) wird die Sektion `LCARS BENUTZER- & ZUGRIFFSVERWALTUNG` freigeschaltet.

### 6.2 UI-Komponenten in `app.py`
1. **Benutzerliste (LCARS Data Table)**:
   - Spalten:
     - `STATUS`: LCARS Badge (`AKTIV` grün / `GESPERRT` rot).
     - `BENUTZER`: Username und optionaler Anzeigename.
     - `BERECHTIGUNGEN`: Pills für zugeordnete Dienste (`PULSECAST`, `TELEMETRY`, `MATTER`, `HEADROOM`, `CUPS`, `ALLE`).
     - `LETZTER LOGIN`: Datum, Uhrzeit und Herkunfts-IP.
     - `AKTIONEN`:
       - `✏️ EDITIEREN`: Rechte und Details ändern.
       - `🔑 PASSWORT`: Direktes Zurücksetzen/Ändern des Passworts.
       - `🔄 TOGGLE`: Sofortiges Deaktivieren / Aktivieren.
       - `🗑️ LÖSCHEN`: Löschen mit LCARS Bestätigungs-Prompt.
2. **Modal "NEUER BENUTZER"**:
   - Benutzername (mind. 3 Zeichen, nur `a-z0-9_-`).
   - Initial-Passwort (mind. 6 Zeichen mit Sichtbarkeits-Toggle).
   - Berechtigungs-Matrix (Checkboxen):
     - `[ ] Alle Dienste (*)`
     - `[ ] PulseCast (cast.dragonhouse.space - Media & Downloads)`
     - `[ ] TelemetryVault (tele.dragonhouse.space - ACC Telemetrie)`
     - `[ ] Matter Server (mat.dragonhouse.space - Smart Home)`
     - `[ ] Headroom AI (head.dragonhouse.space - Context Engine)`
     - `[ ] CUPS Druckerdienst (port.dragonhouse.space - Druckerverwaltung)`
   - Notizfeld (z.B. "Familienmitglied", "Kollege").
3. **LCARS Audit-Log Terminal**:
   - Live-Stream der letzten 25 Authentifizierungs- und Zugriffsereignisse inkl. Farbcodierung (Erfolg grün, Fehlversuche rot, Sperren gelb).

---

## 7. REST-API-Schnittstellenspezifikation

### 7.1 Öffentliche Authentifizierungs-Endpunkte
| Methode | Endpunkt | Beschreibung | Request Body | Response |
|---|---|---|---|---|
| `GET` | `/login` | Rendert LCARS Login-Oberfläche (oder Redirect falls eingeloggt) | - | HTML |
| `POST` | `/api/auth/login` | Führt Login aus & setzt `.dragonhouse.space` Session-Cookie | `{"username", "password", "remember", "return_to"}` | `{"success": true, "redirect_url": "..."}` |
| `POST` | `/api/auth/logout` | Löscht Session in DB & entfernt Cookie | - | `{"success": true}` |
| `GET` | `/api/auth/me` | Gibt Profil und erlaubte Services des eingeloggten Nutzers zurück | Cookie | `{"authenticated": true, "user": {...}}` |

### 7.2 Administrative Benutzerverwaltung (Erfordert Command Code 0901)
*Header: `X-Command-Code: 0901` oder verifizierte Dashboard-Session.*

| Methode | Endpunkt | Beschreibung | Request Body |
|---|---|---|---|
| `GET` | `/api/users` | Liste aller angelegten Benutzer | - |
| `POST` | `/api/users` | Neuen Benutzer anlegen | `{"username", "password", "allowed_services", "notes"}` |
| `PUT` | `/api/users/<id>` | Benutzerdaten & Rechte bearbeiten | `{"allowed_services", "is_active", "notes"}` |
| `POST` | `/api/users/<id>/password` | Passwort eines Benutzers ändern | `{"new_password"}` |
| `DELETE` | `/api/users/<id>` | Benutzer unwiderruflich löschen | - |
| `GET` | `/api/users/audit-log` | Audit-Events und letzte Anmeldungen | - |

---

## 8. Konfigurationsanpassung: `config.yml` & `CloudflaredNamedTunnelManager`

### 8.1 Neue Ingress-Struktur in `/home/cb/.cloudflared/config.yml`
```yaml
tunnel: b5c7fa60-f43e-487e-bad6-70975ca93823
credentials-file: /home/cb/.cloudflared/b5c7fa60-f43e-487e-bad6-70975ca93823.json

ingress:
  # 1. Zentrale Dashboards & Login
  - hostname: dragonhouse.space
    service: http://localhost:5000
  - hostname: dash.dragonhouse.space
    service: http://localhost:5000

  # 2. Direkter Durchgriff (Dienste mit eigenem Login)
  - hostname: ha.dragonhouse.space
    service: http://localhost:8123
  - hostname: ai.dragonhouse.space
    service: http://localhost:20128

  # 3. GESCHÜTZTE DIENSTE (Routing über zentralen LCARS Auth-Proxy auf Port 5050)
  - hostname: cast.dragonhouse.space
    service: http://localhost:5050
  - hostname: tele.dragonhouse.space
    service: http://localhost:5050
  - hostname: mat.dragonhouse.space
    service: http://localhost:5050
  - hostname: head.dragonhouse.space
    service: http://localhost:5050
  - hostname: port.dragonhouse.space
    service: http://localhost:5050

  # 4. Catch-All Fallback
  - service: http_status:404
```

### 8.2 Anpassung im `CloudflaredNamedTunnelManager` (`app.py`)
- Beim automatischen Entdecken eines neuen Webdienstes wird geprüft, ob er in einer Whitelist für eigene Authentifizierung liegt.
- Alle ungeschützten Dienste werden in `config.yml` mit `service: http://localhost:5050` angelegt, während das interne Subdomain-zu-Port-Mapping dynamisch im Auth-Proxy registriert wird.

---

## 9. Risiken, Edge-Cases & Sicherheitsmaßnahmen

1. **Cookie-Kollisionen mit Subdomains**:
   - Das Cookie `lcars_session` gilt für `.dragonhouse.space`. Da Home Assistant (`ha`) und 9Router (`ai`) eigene Session-Cookies (`auth_token`, etc.) verwenden, stört das zusätzliche Cookie den Betrieb nicht.
2. **WebSocket Keep-Alive & Timeouts**:
   - Matter Server (`mat`) und PulseCast nutzen WebSockets.
   - Nach Validierung des initialen HTTP-Handshakes schaltet der Proxy auf reines, transparentes TCP-Socket-Streaming um (`asyncio.gather(pipe(r1, w2), pipe(r2, w1))`), sodass keine vorzeitigen HTTP-Timeouts Verbindungen abbrechen.
3. **HTTP Range Requests & Media Streaming**:
   - PulseCast überträgt Filme und Videos über Range Requests. Der Proxy liest und schreibt Datenströme in Chunks (64 KB) direkt durch, ohne den Gesamtrecord im Arbeitsspeicher zu halten.
4. **Timing Attacks**:
   - Alle Passwortvergleiche und Tokenprüfungen verwenden `hmac.compare_digest`.
5. **Cloudflare Header Trust**:
   - Client-IPs werden aus `Cf-Connecting-Ip` bezogen, da der Zugriff über den offiziellen Named Tunnel erfolgt.
6. **Graceful Fallback bei Teilausfall**:
   - Da Home Assistant (`ha`) und 9Router (`ai`) direkt in `config.yml` konfiguriert sind, bleiben sie selbst bei Wartungsarbeiten oder Neustarts des Auth-Proxys unterbrechungsfrei erreichbar.

---

## 10. Detaillierter Umsetzungs- und Verifikationsplan

### Phase 1: Datenhaltung & User-Service (`user_service.py`)
- Implementierung der SQLite-Datenbank `users.db` mit Tabellen `users`, `sessions`, `auth_audit_log`.
- PBKDF2-HMAC-SHA256 mit 600.000 Iterationen und 32-Byte Salting.
- Unit-Tests für Password-Hashing, Session-Generierung und Rechteabfrage.

### Phase 2: Asynchroner Auth Reverse Proxy (`auth_proxy.py`)
- Implementierung des Proxy-Servers auf `127.0.0.1:5050` mit `asyncio`.
- Parsing von HTTP Request-Headern (`Host`, `Cookie`, `Upgrade`).
- Session- und Rechte-Validierung.
- Weiterleitung von HTTP, Streaming & WebSockets an die Ziel-Ports (3000, 8000, 5580, 8787, 631).
- Automatisierter Test mit simulierten Requests (unauthentifiziert -> 302 / 401; authentifiziert -> 200).

### Phase 3: Login-Flow & API-Endpunkte in `app.py`
- Integration von `/login` mit LCARS-Benutzeroberfläche.
- Endpunkte `/api/auth/login`, `/api/auth/logout`, `/api/auth/me`.
- Setzen des sicheren Cookies für `.dragonhouse.space`.

### Phase 4: LCARS User-Verwaltung in `app.py` (Command Code 0901)
- Freischaltung der User-Verwaltung im Bereich `CONFIG` nach Eingabe von `0901`.
- Endpunkte `/api/users` (GET, POST, PUT, DELETE) und `/api/users/audit-log`.
- Interaktive UI: User anlegen, Rechte pro Dienst zuweisen, Passwort ändern, löschen.

### Phase 5: Tunnel-Umstellung & End-to-End Verifikation
- Aktualisierung von `/home/cb/.cloudflared/config.yml` (Geschützte Dienste auf Port 5050).
- Validierung via `/usr/bin/cloudflared tunnel --config /home/cb/.cloudflared/config.yml ingress validate`.
- Neustart via `systemctl --user restart cloudflared`.
- End-to-End-Prüfung aller Subdomains im Browser.

---

# Architektur- & Implementierungsplan: PulseCast LCARS "LOKAL"-Medienarchiv (`app.py`)

## 1. Zielsetzung & Kontext

Erweiterung der **PulseCast**-Sektion im LCARS-Dashboard (`app.py`) um einen eigenständigen Reiter **"LOKAL"** (Icon 📁), in dem ausschließlich lokal im Filesystem vorhandene, heruntergeladene Mediendateien (Filme, Serienepisoden, Audio) übersichtlich und performant dargestellt werden.

### Ausgangssituation
- Das LCARS-Dashboard bietet derzeit in `#pulsecastActiveContent` drei Reiter:
  1. `DOWNLOADS`: Aktive und abgeschlossene Transfers / Warteschlange.
  2. `KATALOG-BROWSER`: Remote-Kataloge (Filme / Serien aus Subraum-Relays wie Xtream/PulseCast).
  3. `XDCC-SUCHE`: IRC- und XDCC-Paketsuche.
- Die PulseCast-Backend-API (`xdcc-load-cast` auf Port 3000) scannt und indiziert das lokale Download-Verzeichnis automatisch und stellt die lokalen Medien über `/api/media-library?category=Lokal` (sowie `Lokal_Filme` und `Lokal_Serien`) bereit.
- Lokale Mediendateien können über den bestehenden nativen HTTP-Range-Stream-Endpunkt `/api/pulsecast/media/stream/<filename>` oder Transcode-Endpunkt `/api/pulsecast/media/transcode/<filename>` gestreamt werden.
- Es fehlt im Frontend bisher ein dedizierter LCARS-Reiter zur Verwaltung, Durchsuchung, Filterung und Wiedergabe der lokal vorhandenen Dateien.

---

## 2. System- & Komponentenarchitektur

```mermaid
flowchart TD
    User([LCARS Benutzer]) --> Subnav[PulseCast Subnav-Pills]
    Subnav -->|Klick '📁 LOKAL'| SwitchTab[switchPulsecastSubtab('local')]
    
    SwitchTab --> LoadData[loadPulsecastLocal(page)]
    LoadData --> API["GET /api/pulsecast/media-library\n?category=Lokal(_Filme|_Serien)&search=...&page=...&limit=40"]
    
    API --> BackendProxy["Flask / Python Handler (_pulsecast_proxy in app.py)"]
    BackendProxy --> NodeService["xdcc-load-cast Service (Port 3000)"]
    NodeService --> LocalFS["Lokales Dateisystem (/downloads/...)"]
    
    NodeService -->|JSON Payload mit items, counts, totalPages| LoadData
    
    LoadData --> UpdateBadges["Counts & Badges aktualisieren\n(Tab-Badge, Filter-Pills, Pagination)"]
    LoadData --> ViewCheck{"pulsecastLocalViewMode?"}
    
    ViewCheck -->|'grid'| RenderGrid["renderPulsecastLocalGrid(items)\n(Poster, Titel, Jahr, Größe, ▶ PLAYER / 📋 EPISODEN)"]
    ViewCheck -->|'list'| RenderList["renderPulsecastLocalList(items)\n(Tabelle: Typ, Dateiname, Format, Größe, Datum, ▶ ÖFFNEN)"]
    
    RenderGrid --> PlayerModal["openPulsecastPlayerModal(filename, title)"]
    RenderList --> PlayerModal
    RenderGrid --> SeriesModal["openPulsecastLocalSeriesModal(group)"]
    SeriesModal --> PlayerModal
```

---

## 3. DOM-Struktur in `DASHBOARD_HTML`

### 3.1 Subnav-Button
In `#pulsecastActiveContent` wird der Reiter-Button an zweiter Position (direkt nach `DOWNLOADS`) eingefügt:

```html
<button type="button" class="lcars-subnav-pill" id="pulsecast-tab-btn-local" onclick="switchPulsecastSubtab('local')">
  <span>📁</span> <span>LOKAL</span>
  <span id="pulsecastLocalCountBadge" style="background:rgba(0,0,0,0.5); padding:2px 8px; border-radius:12px; font-size:0.75rem; margin-left:4px;">0</span>
</button>
```

### 3.2 Subview-Container `#pulsecast-subview-local`
Wird als `<div id="pulsecast-subview-local" class="pulsecast-subview" style="display:none;">` zwischen Downloads und Katalog eingebettet:

```html
<!-- SUBVIEW 1b: LOKALE MEDIEN -->
<div id="pulsecast-subview-local" class="pulsecast-subview" style="display:none;">
  <div class="lcars-card" style="margin-bottom:1.25rem; padding:1rem; border-top:3px solid var(--c-butterscotch);">
    
    <!-- Filter & Toolbar -->
    <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:0.75rem; margin-bottom:1rem; background:rgba(0,0,0,0.3); padding:0.75rem; border-radius:6px; border:1px solid rgba(255,255,255,0.06);">
      
      <!-- Typ-Filter (ALLE / FILME / SERIEN) -->
      <div style="display:flex; gap:0.5rem; align-items:center; flex-wrap:wrap;">
        <button type="button" class="lcars-pill-btn active" id="local-pill-all" onclick="setPulsecastLocalCategory('Lokal')" style="height:38px; padding:0 1.2rem; font-size:0.85rem; background:var(--c-butterscotch); color:#000; font-weight:700;">
          📁 ALLE <span id="pulsecastLocalCountAll" style="margin-left:4px; font-size:0.75rem; opacity:0.85;"></span>
        </button>
        <button type="button" class="lcars-pill-btn" id="local-pill-Filme" onclick="setPulsecastLocalCategory('Lokal_Filme')" style="height:38px; padding:0 1.2rem; font-size:0.85rem; background:rgba(0,0,0,0.5); color:var(--c-primary); border:1px solid var(--c-primary);">
          🎬 FILME <span id="pulsecastLocalCountFilme" style="margin-left:4px; font-size:0.75rem; opacity:0.85;"></span>
        </button>
        <button type="button" class="lcars-pill-btn" id="local-pill-Serien" onclick="setPulsecastLocalCategory('Lokal_Serien')" style="height:38px; padding:0 1.2rem; font-size:0.85rem; background:rgba(0,0,0,0.5); color:var(--c-secondary); border:1px solid var(--c-secondary);">
          📺 SERIEN <span id="pulsecastLocalCountSerien" style="margin-left:4px; font-size:0.75rem; opacity:0.85;"></span>
        </button>
      </div>

      <!-- Ansichts-Umschalter (Raster vs. Liste) -->
      <div style="display:flex; gap:0.4rem; align-items:center;">
        <button type="button" class="lcars-pill-btn active" id="pulsecastLocalViewGridBtn" onclick="setPulsecastLocalViewMode('grid')" style="height:38px; padding:0 0.9rem; font-size:0.82rem; background:var(--c-gold); color:#000; font-weight:700;" title="Kachel-Rasteransicht">
          <span>⊞</span> <span>RASTER</span>
        </button>
        <button type="button" class="lcars-pill-btn" id="pulsecastLocalViewListBtn" onclick="setPulsecastLocalViewMode('list')" style="height:38px; padding:0 0.9rem; font-size:0.82rem; background:rgba(0,0,0,0.5); color:#aaa; border:1px solid rgba(255,255,255,0.2);" title="Kompakte Tabellen-/Listenansicht">
          <span>☰</span> <span>LISTE</span>
        </button>
      </div>

      <!-- Schnellsuche mit Enter & Reset -->
      <div style="display:flex; align-items:center; gap:0.4rem; min-width:240px; flex:1; max-width:380px;">
        <input type="text" id="pulsecastLocalSearchInput" placeholder="Lokale Medien suchen..." class="lcars-input" style="height:38px; font-size:0.85rem; flex:1;" onkeydown="if(event.key==='Enter') pulsecastLocalSearchTrigger();">
        <button type="button" class="left-action-btn" onclick="pulsecastLocalSearchTrigger()" style="height:38px; padding:0 0.9rem; font-size:0.82rem; border-color:var(--c-butterscotch); color:var(--c-butterscotch);" title="Suche ausführen">
          <span>🔍</span>
        </button>
        <button type="button" class="left-action-btn" onclick="pulsecastLocalSearchClear()" style="height:38px; padding:0 0.6rem; font-size:0.82rem; border-color:#888; color:#888;" title="Filter zurücksetzen">
          ✕
        </button>
      </div>
    </div>

    <!-- LCARS Loading State -->
    <div id="pulsecastLocalLoading" style="text-align:center; padding:3rem 1rem; display:none;">
      <div style="font-family:var(--font-family); font-size:1.1rem; color:var(--c-butterscotch); letter-spacing:0.06em; margin-bottom:0.5rem;">
        DATENKASKADE WIRD GELADEN...
      </div>
      <div style="font-family:var(--mono-family); font-size:0.85rem; color:#888;">
        Lokales Medienarchiv wird synchronisiert
      </div>
    </div>

    <!-- Ansicht 1: Kachel-Raster -->
    <div id="pulsecastLocalGrid" class="pulsecast-catalog-grid" style="min-height:280px; display:grid;">
      <!-- Dynamisch befüllte Kacheln -->
    </div>

    <!-- Ansicht 2: Kompakte Listenansicht (Tabelle) -->
    <div id="pulsecastLocalListContainer" style="overflow-x:auto; display:none;">
      <table class="services-table" id="pulsecastLocalTable" style="width:100%;">
        <thead>
          <tr style="position:sticky; top:0; background:#111; z-index:2;">
            <th style="width:55px; text-align:center;">TYP</th>
            <th>DATEINAME / TITEL</th>
            <th style="width:90px;">FORMAT</th>
            <th style="width:110px; color:#44dd88;">GRÖSSE</th>
            <th style="width:145px; color:var(--c-gold);">ÄNDERUNG</th>
            <th style="width:140px; text-align:right;">AKTION</th>
          </tr>
        </thead>
        <tbody id="pulsecastLocalTableBody">
          <!-- Dynamisch befüllte Zeilen -->
        </tbody>
      </table>
    </div>

    <!-- Empty State -->
    <div id="pulsecastLocalEmpty" style="text-align:center; padding:3rem 1rem; color:#888; font-family:var(--mono-family); display:none;">
      KEINE LOKALEN MEDIEN FÜR DIESE FILTERUNG VORHANDEN
    </div>

    <!-- Paginierungs-Leiste -->
    <div id="pulsecastLocalPaginationBar" style="display:flex; justify-content:center; align-items:center; gap:0.75rem; margin-top:1.5rem; flex-wrap:wrap;">
      <button type="button" class="left-action-btn" id="pulsecastLocalPrevPageBtn" onclick="pulsecastLocalChangePage(-1)" style="padding:0.4rem 1.1rem; font-size:0.85rem;">
        ◀ VORHERIGE
      </button>
      <span id="pulsecastLocalPageIndicator" style="font-family:var(--mono-family); font-size:0.9rem; color:var(--c-gold); padding:0 0.5rem;">
        SEITE 1 VON 1 (0 EINTRÄGE)
      </span>
      <button type="button" class="left-action-btn" id="pulsecastLocalNextPageBtn" onclick="pulsecastLocalChangePage(1)" style="padding:0.4rem 1.1rem; font-size:0.85rem;">
        NÄCHSTE ▶
      </button>
    </div>
  </div>
</div>
```

---

## 4. Frontend State & JavaScript-Funktionen

### 4.1 State-Variablen
```javascript
let pulsecastLocalCategory = 'Lokal';          // 'Lokal' (Alle) | 'Lokal_Filme' | 'Lokal_Serien'
let pulsecastLocalViewMode = 'grid';           // 'grid' | 'list'
let pulsecastLocalSearchQuery = '';
let pulsecastLocalPage = 1;
let pulsecastLocalTotalPages = 1;
let pulsecastLocalItemsCache = [];
```

### 4.2 Funktionsspezifikation

| Funktion | Parameter | Zweck |
|---|---|---|
| `switchPulsecastSubtab(subtab)` | `subtab: string` | Umschalten auf Subtab `'local'`. Ruft `loadPulsecastLocal(pulsecastLocalPage)` auf. |
| `setPulsecastLocalCategory(cat)` | `cat: string` | Setzt Filter (`'Lokal'`, `'Lokal_Filme'`, `'Lokal_Serien'`). Passt Button-Styling an. Setzt `page = 1` und triggert Ladevorgang. |
| `setPulsecastLocalViewMode(mode)` | `mode: 'grid' \| 'list'` | Schaltet zwischen Raster und Liste um, passt Styling der Umschaltbuttons an, blendet Container ein/aus und rendert den Cache neu. |
| `pulsecastLocalSearchTrigger()` | – | Liest Wert aus `#pulsecastLocalSearchInput`, setzt `page = 1`, führt `loadPulsecastLocal(1)` aus. |
| `pulsecastLocalSearchClear()` | – | Leert Input und Query, lädt Seite 1 neu. |
| `pulsecastLocalChangePage(delta)` | `delta: number` | Paginierung mit Bounds-Prüfung (`target >= 1 && target <= totalPages`). |
| `loadPulsecastLocal(page)` | `page: number` | Asynchroner Fetch gegen `/api/pulsecast/media-library` mit Fehlerbehandlung, Spinner-Steuerung, Badge-Update und Delegation ans Rendering. |
| `renderPulsecastLocalGrid(items)` | `items: Array` | Kachel-Rendering: Cover/Poster, Fallback-Icons, Jahr, Titel, Dateigröße/Episoden-Anzahl, "▶ IN PLAYER ÖFFNEN" oder "📋 EPISODEN". |
| `renderPulsecastLocalList(items)` | `items: Array` | Tabellen-Rendering: Typ-Icon, Dateiname / Pfad, Dateiendung/Format, lesbare Größe (`formatBytes`), formatiertes Datum, Aktions-Button. |
| `openPulsecastLocalGroupModal(idx)` | `idx: number` | Öffnet das Episoden-Modal für lokale Serien-Gruppen (`isGroup: true`), in dem alle Folgen direkt mit "▶ IN PLAYER ÖFFNEN" abspielbar sind. |
| `updatePulsecastLocalCounts(counts)` | `counts: Object` | Aktualisiert den Tab-Badge `#pulsecastLocalCountBadge` sowie die Filter-Zähler (`counts.Lokal`, `counts.Lokal_Filme`, `counts.Lokal_Serien`). |

---

## 5. Backend & API-Integration

### 5.1 Endpunkt-Routing in `app.py`
Die bestehende Flask-Route in Zeile 15528 leitet alle Parameter transparent an `xdcc-load-cast` weiter:
```python
@app.route("/api/pulsecast/media-library", methods=["GET"])
def api_pulsecast_media_library():
    params = {
        "category": request.args.get("category", "Filme"),
        "subcategory": request.args.get("subcategory", "all"),
        "search": request.args.get("search", ""),
        "page": request.args.get("page", 1),
        "limit": request.args.get("limit", 40)
    }
    return _pulsecast_proxy("GET", "/api/media-library", params=params, timeout=20)
```
Ebenso unterstützt die Fallback-Route (`BaseHTTPRequestHandler` Zeile 16130) transparente GET-Weiterleitungen an `http://127.0.0.1:3000/api/media-library?...`.

### 5.2 Datenstruktur der API-Antwort
```json
{
  "items": [
    {
      "filename": "Filme/Mayday (2026) NEU.mkv",
      "sizeBytes": 4294967295,
      "mtime": 1789899068000,
      "metadata": {
        "title": "Mayday",
        "category": "Lokal",
        "year": 2026,
        "isSeries": false,
        "posterUrl": "https://...",
        "subcategory": "Filme"
      },
      "isXtream": false
    },
    {
      "isGroup": true,
      "isXtream": false,
      "title": "Stuart Fails to Save the Universe",
      "posterUrl": "https://...",
      "year": 2026,
      "category": "Lokal",
      "subcategory": "Serien",
      "files": [
        {
          "filename": "Serien/Stuart Fails.../S01E06.mkv",
          "sizeBytes": 1757902664,
          "mtime": 1788459328000,
          "metadata": {
            "title": "Stuart Fails...",
            "seasonEpisode": "S01E06"
          }
        }
      ]
    }
  ],
  "totalItems": 467,
  "totalPages": 94,
  "currentPage": 1,
  "counts": {
    "all": 46927,
    "Lokal": 567,
    "Lokal_Filme": 174,
    "Lokal_Serien": 134,
    "Filme": 37200,
    "Serien": 5835
  }
}
```

---

## 6. UI/UX-Konventionen & LCARS-Design

1. **Farbschema**:
   - Primäre Akzentfarbe für LOKAL: `var(--c-butterscotch)` (`#eb943a`) und `var(--c-gold)` (`#e8b030`).
   - Filme-Akzent: `var(--c-primary)` (`#ff9900`).
   - Serien-Akzent: `var(--c-secondary)` (`#b464ff`).
   - Dateigrößen & Status: `#44dd88` (Grün) bzw. `var(--c-gold)`.
2. **Audio-Feedback**:
   - Aufruf von `playLcarsBeep(frequency, duration)` bei Interaktionen (Subtab-Wechsel, Filterwechsel, Paginierung).
3. **Escaping-Regeln für Multiline-Strings (`DASHBOARD_HTML`)**:
   - `DASHBOARD_HTML` ist in Python als `"""..."""` definiert.
   - **Strikte Regel**: Keine unescaped `\/` in JavaScript RegExp oder Strings verwenden! Für Pfad-Ersetzungen `replace(/^[\\/]+/g, '')` oder `startsWith('/')` nutzen.
   - Strings in HTML-Attributen und Onclick-Handlern mit `escapeHtml()` und `escapeJsString()` absichern.

---

## 7. Risiken, Edge-Cases & Absicherungen

| Risiko / Randfall | Ursache | Vermeidungsstrategie |
|---|---|---|
| **Sonderzeichen / Quotes in Dateinamen** | Dateinamen mit einfachen/doppelten Anführungszeichen, Umlauten oder Klammern brechen JS-Funktionsaufrufe | Verwendung der bestehenden Hilfsfunktion `escapeJsString()` und `escapeHtml()` für alle HTML-Attribute und Onclick-Handler. |
| **Python Multiline String Escaping** | `invalid escape sequence '\/'` Warnung/Syntaxfehler in Python 3.12+ | Absolute Vermeidung von `\/` in RegExp innerhalb von `DASHBOARD_HTML`. |
| **Große Bibliotheken / Ladezeit** | Hunderte lokale Dateien führen bei fehlender Paginierung zu DOM-Überlastung | Feste Limitierung auf `limit=40` pro Seite mit Server-Paginierung über den existierenden Endpunkt. |
| **Serien vs. Einzelfilme** | Serien liegen als Gruppen (`isGroup: true`) mit eingebetteten `files` vor | Kacheln zeigen für Serien "X Episoden" mit Button "📋 EPISODEN", der die Einzelfolgen mit separaten Player-Buttons öffnet. |
| **Leere Treffermenge / Offline-Relay** | Suchbegriff liefert keine Treffer oder Backend nicht erreichbar | LCARS Empty-State `#pulsecastLocalEmpty` bzw. automatische Status-Prüfung via `checkPulsecastStatus()`. |

---

## 8. Verifikations- und Testplan

### Phase 1: Statische Code- und Syntaxprüfung
- Python-Syntaxprüfung: `python3 -m py_compile app.py` (muss fehlerfrei ohne Warnings kompilieren).
- Regex-Escaping-Audit: Sicherstellen, dass kein `\/` in `app.py` neu eingeführt wurde.

### Phase 2: Backend-Endpunktprüfung
- Aufruf von `/api/pulsecast/media-library?category=Lokal&limit=5` via `curl`.
- Aufruf von `/api/pulsecast/media-library?category=Lokal_Filme&limit=5`.
- Aufruf von `/api/pulsecast/media-library?category=Lokal_Serien&limit=5`.
- Verifikation von `data.counts.Lokal` und `data.items`.

### Phase 3: Frontend- und Interaktionsprüfung
1. Dashboard im Browser öffnen: Tab "📁 LOKAL" muss neben DOWNLOADS sichtbar sein und den Zähler `(567)` tragen.
2. Klick auf "📁 LOKAL":
   - Subview `#pulsecast-subview-local` öffnet sich.
   - Filter "📁 ALLE (567)", "🎬 FILME (174)", "📺 SERIEN (134)" sind aktiv und klickbar.
3. Kachelansicht:
   - Cover, Titel, Jahr, Dateigröße werden gerendert.
   - Klick auf "▶ IN PLAYER ÖFFNEN" öffnet das LCARS Player-Modal mit funktionierender M3U/Stream-URL.
4. Listenansicht:
   - Klick auf "☰ LISTE" wechselt unterbrechungsfrei in die tabellarische Übersicht mit Dateinamen, Format, Größe, Datum und Öffnen-Button.
5. Suche & Filter:
   - Eingabe eines Begriffs (z.B. "Mayday") filtert die lokalen Medien korrekt.
   - Klick auf "✕" setzt Filter zurück.
6. Paginierung:
   - Seitenwechsel ◀ Vorherige / Nächste ▶ funktioniert mit korrekter Anzeige "SEITE X VON Y".

---

# Architektur- & Implementierungsplan: Google Gemini 3.8 Live Integration (SST: Schnittstelle + LCARS UI)

## 1. Zielsetzung & Übersicht

Integration des multimodalen Echtzeit-Sprachmodells **Google Gemini 3.8 Live** in das LCARS System Dashboard (`agydashboard`). Das System ermöglicht eine bidirektionale, latenzarme Sprachkommunikation (Speech-to-Speech / SST: Speech-to-Text & Text-to-Speech Relay) direkt aus dem Browser im authentischen Star Trek LCARS Bordcomputer-Design ("SUBRAUM COMM").

### 1.1 Kernanforderungen & Spezifikationen
| Parameter | Wert / Spezifikation |
|---|---|
| **Schnittstellen-Typ** | Bidirektionales Audio- und Text-Streaming via WebSockets |
| **Backend-Endpunkt** | `ws(s)://<host>:5000/api/gemini-live/ws` (via `flask-sock` / WebSocket Handler) |
| **Google Live API URL** | `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContent?key=<api_key>` |
| **Primäres Modell** | `gemini-3.8-live` (Ressource: `models/gemini-3.8-live`) |
| **Modell-Fallback** | **Kein Fallback** (Strikte Bindung an `gemini-3.8-live`) |
| **Audio-Eingabe (Browser -> Gemini)** | PCM 16-Bit Mono, 16.000 Hz Little-Endian (`audio/pcm;rate=16000`) |
| **Audio-Ausgabe (Gemini -> Browser)** | PCM 16-Bit Mono, 24.000 Hz Little-Endian (`audio/pcm;rate=24000`) |
| **Sicherheitskonfiguration** | Registrierung als `gemini_live` in `VALID_SECTIONS` (`permissions_service.py`) |
| **Zugangsschutz** | Standardmäßig in `locked_sections` (`config.json`), Freigabe nur via Command-Code `0901` |
| **Interaktionsmodi** | Push-to-Talk (PTT via Button / Leertaste) & Toggle-Live-Modus (Dauerhafte Duplex-Verbindung) |
| **LCARS UI-Elemente** | Nav-Button `SUBRAUM COMM`, Gate-View, Dual Audio-Visualizer (Pegelanzeige), Live-Transkriptionsterminal |

---

## 2. System- & Komponentenarchitektur

### 2.1 Datenfluss- und Streaming-Architektur

```mermaid
flowchart TD
    subgraph Frontend["LCARS Frontend (Browser)"]
        MIC[Mikrofon MediaStream] --> RESAMP[Web Audio Downsampler 16kHz PCM]
        RESAMP --> WS_CLIENT[WebSocket Client /api/gemini-live/ws]
        WS_CLIENT --> VIS_IN[Input Visualizer Pegel]
        
        WS_CLIENT --> AUDIO_QUEUE[Audio Queue 24kHz PCM]
        AUDIO_QUEUE --> AUDIO_CTX[AudioContext Destination Speaker]
        AUDIO_QUEUE --> VIS_OUT[Output Visualizer Pegel]
        WS_CLIENT --> TRANSCRIPT[Live Transkriptionsterminal]
    end

    subgraph Dashboard["agydashboard Server (Port 5000)"]
        AUTH_GATE{Command-Code 0901 autorisiert?}
        CF_IN[Cloudflare Named Tunnel / LAN] --> AUTH_GATE
        AUTH_GATE -- Nein --> WS_REJECT[HTTP 403 / Close Frame]
        AUTH_GATE -- Ja --> FLASK_SOCK[Flask-Sock / Relay Handler]
        
        FLASK_SOCK <--> RELAY_CORE[Bi-Directional Relay Engine]
        CFG[(config.json: gemini_live)] -.-> RELAY_CORE
    end

    subgraph GoogleCloud["Google Gemini Live API"]
        BIDI_EP[wss://generativelanguage.googleapis.com/.../BidiGenerateContent]
        GEMINI_MODEL["Modell: gemini-3.8-live"]
        BIDI_EP <--> GEMINI_MODEL
    end

    RELAY_CORE <-->|WSS + Setup + Audio/Text Frames| BIDI_EP
```

### 2.2 Sequenzdiagramm: Verbindungsaufbau, Session & Interruption

```mermaid
sequenceDiagram
    autonumber
    participant UI as LCARS Frontend
    participant Relay as Dashboard Backend (/api/gemini-live/ws)
    participant Perm as permissions_service
    participant Google as Gemini Live API (BidiGenerateContent)

    UI->>Relay: WS Connect /api/gemini-live/ws?code=0901
    Relay->>Perm: verify_code(0901) & is_locked("gemini_live")
    alt Code ungültig oder gesperrt
        Relay-->>UI: Close Frame / Error 4403 (Zugriff verweigert)
    else Autorisierung erfolgreich
        Relay->>Google: WSS Connect (?key=<API_KEY>)
        Relay->>Google: Setup Payload {"setup": {"model": "models/gemini-3.8-live", "generationConfig": {"responseModalities": ["AUDIO"]}}}
        Google-->>Relay: {"setupComplete": {}}
        Relay-->>UI: {"type": "setup_complete", "status": "ready"}
    end

    Note over UI,Google: Sprachübertragung (Push-to-Talk oder Continuous Live)
    loop Audio Streaming (Upstream)
        UI->>Relay: {"type": "audio", "data": "<base64 PCM 16kHz>"}
        Relay->>Google: {"realtimeInput": {"mediaChunks": [{"mimeType": "audio/pcm;rate=16000", "data": "..."}]}}
    end

    loop Modell-Antwort (Downstream)
        Google-->>Relay: {"serverContent": {"modelTurn": {"parts": [{"inlineData": {"data": "...", "mimeType": "audio/pcm;rate=24000"}}, {"text": "Transkript..."}]}}}
        Relay-->>UI: {"type": "model_turn", "audio": "<base64>", "rate": 24000, "text": "Transkript..."}
        UI->>UI: AudioBuffer 24kHz abspielen + Visualizer + Transkript anzeigen
    end

    Note over UI,Google: User unterbricht das Modell (Barge-In)
    UI->>Relay: Weiteres Audio senden (User spricht dazwischen)
    Google-->>Relay: {"serverContent": {"interrupted": true}}
    Relay-->>UI: {"type": "interrupted"}
    UI->>UI: Sofortige Stummschaltung aller laufenden/gequeuten AudioBuffer
```

---

## 3. Tech-Stack & Abhängigkeiten

### 3.1 Backend
- **Python-Laufzeitumgebung**: Python 3.14 (Arch Linux / Omarchy System-Python).
- **Web-Framework**: `Flask` 3.1.3 (bereits aktiv in `app.py`).
- **WebSocket-Unterstützung**: 
  - `flask-sock` (integriert sich direkt in die bestehende Werkzeug WSGI-Laufzeit von `app.run(threaded=True)` via Socket-Hijacking).
  - `simple-websocket` (Transport- und Frame-Engine für `flask-sock`).
  - `websockets` (Version 16+ / 17+, synchrone oder asynchrone Client-Engine `websockets.sync.client` für die ausgehende Verbindung zur Google Live API).
- **Installation der Pakete**:
  - `uv pip install --python /usr/bin/python3 --break-system-packages flask-sock websockets` (oder entsprechende Systempakete via `pacman -S python-simple-websocket python-websockets`).

### 3.2 Frontend
- **Web Audio API**:
  - `navigator.mediaDevices.getUserMedia`: Erfassung des Audio-Input-Streams mit Rauschunterdrückung (`noiseSuppression`), Echokompensation (`echoCancellation`) und automatischer Pegelanpassung (`autoGainControl`).
  - `AudioContext`: Generierung und Taktung des Audio-Graphs.
  - `AudioWorkletNode` / Inline Resampling: Konvertierung beliebiger Hardware-Abtastraten (44.1kHz, 48kHz) in striktes 16kHz PCM (Int16Array).
  - `AnalyserNode`: Frequenz- und RMS-Pegel-Extraktion für den LCARS Dual-Visualizer.
  - `AudioBufferSourceNode`: Jitter-freies Queuing von empfangenem 24kHz PCM Audio.

---

## 4. Konfigurations- & Zugriffsschutz-Konzept

### 4.1 Erweiterung von `config.json`
Ein neuer Konfigurationsabschnitt `"gemini_live"` wird auf oberster Ebene integriert:

```json
{
  "gemini_live": {
    "api_key": "<GEMINI_LIVE_API_KEY>",
    "model": "gemini-3.8-live",
    "voice": "Puck",
    "system_instruction": "Du bist der LCARS Bordcomputer der USS Antigravity. Du interagierst direkt mit dem Commander über Subraum-Audio. Antworte stets präzise, professionell, hilfsbereit und im authentischen Ton eines Starfleet Computer-Terminals auf Deutsch.",
    "temperature": 0.6
  },
  "permissions": {
    "command_code": "0901",
    "locked_sections": [
      "agents",
      "ai-info",
      "config",
      "fantasy",
      "homeassistant",
      "cycle",
      "pulsecast",
      "gemini_live"
    ]
  }
}
```

### 4.2 Integration in `permissions_service.py`
1. **Erweiterung von `VALID_SECTIONS`**:
   ```python
   VALID_SECTIONS = [
       "system",
       "services",
       "agents",
       "ai-info",
       "config",
       "fantasy",
       "solar",
       "homeassistant",
       "cycle",
       "pulsecast",
       "gemini_live",  # Neu für Subraum Comm
   ]
   ```
2. **Erweiterung von `DEFAULT_LOCKED_SECTIONS`**:
   `gemini_live` wird standardmäßig als geschützte Sektion hinterlegt.
3. **Validierungsmethode in `app.py`**:
   ```python
   def _gemini_live_authorized():
       if not permissions_service:
           return True
       with permissions_service.lock:
           if "gemini_live" not in permissions_service.locked_sections:
               return True
       code = (
           request.headers.get("X-Command-Code")
           or request.headers.get("X-Auth-Code")
           or request.args.get("code")
       )
       if not code and request.is_json:
           b = request.get_json(silent=True) or {}
           code = b.get("code")
       if not code:
           auth_hdr = request.headers.get("Authorization", "")
           if auth_hdr.startswith("Bearer "):
               code = auth_hdr.split(" ", 1)[1].strip()
       return permissions_service.verify_code(code)
   ```

---

## 5. Backend-Schnittstellenspezifikation (`app.py`)

### 5.1 Endpunkt-Definition
- **Route**: `@sock.route("/api/gemini-live/ws")`
- **Protokoll**: WebSocket (`ws://` bzw. `wss://`)
- **Query-Parameter**: `?code=<command_code>` (z.B. `0901`)

### 5.2 Handshake & Autorisierung
1. Überprüfung des übergebenen Command-Codes via `permissions_service.verify_code(code)`.
2. Bei Sperre und ungültigem Code: Senden eines JSON-Fehlers `{"type": "error", "error": "LCARS Zugriff verweigert: Ungültiger Command Code", "locked": true}` und sofortiges Schließen des WebSockets mit Code `4403`.
3. Auslesen von `api_key`, `model` (`gemini-3.8-live`), `voice` und `system_instruction` aus `config.json`.

### 5.3 Google Live API Verbindungsaufbau
- **WebSocket-Verbindungsziel**:
  `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContent?key=<api_key>`
- **Initiales Setup-Paket**:
  ```json
  {
    "setup": {
      "model": "models/gemini-3.8-live",
      "generationConfig": {
        "responseModalities": ["AUDIO"],
        "speechConfig": {
          "voiceConfig": {
            "prebuiltVoiceConfig": {
              "voiceName": "Puck"
            }
          }
        },
        "temperature": 0.6
      },
      "systemInstruction": {
        "parts": [
          {
            "text": "Du bist der LCARS Bordcomputer der USS Antigravity. Du interagierst direkt mit dem Commander über Subraum-Audio. Antworte stets präzise, professionell, hilfsbereit und im authentischen Ton eines Starfleet Computer-Terminals auf Deutsch."
          }
        ]
      }
    }
  }
  ```

### 5.4 Datenpakete & Übertragungsprotokoll

#### A. Client -> Backend -> Google (Audio-Input)
- **Client sendet**:
  ```json
  {
    "type": "audio",
    "data": "<Base64-kodierte 16-Bit PCM 16kHz Audiodaten>"
  }
  ```
- **Backend leitet weiter an Google**:
  ```json
  {
    "realtimeInput": {
      "mediaChunks": [
        {
          "mimeType": "audio/pcm;rate=16000",
          "data": "<Base64-kodierte PCM Chunks>"
        }
      ]
    }
  }
  ```

#### B. Google -> Backend -> Client (Audio-Output & Transkript)
- **Google liefert**:
  ```json
  {
    "serverContent": {
      "modelTurn": {
        "parts": [
          {
            "inlineData": {
              "mimeType": "audio/pcm;rate=24000",
              "data": "<Base64-kodierte 24kHz PCM Chunks>"
            }
          },
          {
            "text": "Bordcomputer bereit. Wie kann ich behilflich sein, Commander?"
          }
        ]
      },
      "interrupted": false,
      "turnComplete": true
    }
  }
  ```
- **Backend liefert an Client**:
  ```json
  {
    "type": "model_turn",
    "audio": "<Base64-kodierte 24kHz PCM Chunks>",
    "rate": 24000,
    "text": "Bordcomputer bereit. Wie kann ich behilflich sein, Commander?",
    "interrupted": false,
    "turnComplete": true
  }
  ```

#### C. Unterbrechung (Barge-In)
- Wenn Google `"interrupted": true` meldet, sendet das Backend an den Client:
  ```json
  {
    "type": "interrupted"
  }
  ```
- Das Frontend stoppt unverzüglich alle abgespielten und in der Warteschlange befindlichen Audio-Chunks.

---

## 6. LCARS Frontend UI-Spezifikation

### 6.1 LCARS Navigation & Banner
1. **Nav-Button im linken Frame**:
   ```html
   <button class="lcars-pill-btn pill-gemini-live" onclick="switchCategory('gemini_live')" id="btn-cat-gemini_live" style="display: none;">
     SUBRAUM COMM
   </button>
   ```
2. **Farbgebung**:
   - Akzentfarbe: `var(--c-secondary)` (Violett / African Violet `#baa4e5`) oder `var(--c-blue)` (`#8899ff`) mit Kontrast-Schriftzug `#000000`.
3. **Banner-Titel**:
   - `CATEGORY_NAMES['gemini_live'] = 'LCARS SUBRAUM-KOMMUNIKATION // GEMINI 3.8 LIVE';`

### 6.2 LCARS Command-Code Gate View
Befindet sich die Sektion `gemini_live` im Status "Gesperrt" und ist keine valide Session vorhanden, wird das Gate gerendert:
- `#geminiLiveGateView`:
  - Titel: `ZUGRIFF AUF SUBRAUM COMM VERWEIGERT`
  - Erklärung: `Die direkte Audioverbindung zur neuralen Schnittstelle Gemini 3.8 Live erfordert Autorisierung mit dem LCARS Command Code.`
  - Passwort-/Code-Feld mit "AUTORISIEREN" Button.

### 6.3 Aktiver Arbeitsbereich (`#geminiLiveActiveContent`)

Das Interface gliedert sich in drei LCARS-Bedienbereiche:

```
+-----------------------------------------------------------------------------------+
| LCARS SUBRAUM-KOMMUNIKATION // GEMINI 3.8 LIVE                    [ONLINE // PUCK]|
+-----------------------------------------------------------------------------------+
|  [ MODUS: PUSH-TO-TALK ]  [ MODUS: DAUERHAFT LIVE ]  [ 🎤 MUTE ]  [ ⏹ TRENNEN ]    |
+------------------------------------+----------------------------------------------+
| 1. AUDIO VISUALIZER & PEGELEINHEIT | 2. TERMINAL LOG & LIVE-TRANSKRIPTION        |
|                                    |                                              |
| EINGANG (MIKROFON 16 kHz):         | [01:54:10] SYSTEM: Subraum-Kanal aktiv.     |
| [ |||||||||||||||||||||||||| ] 42% | [01:54:12] COMMANDER: Statusbericht Warp-    |
|                                    |            antrieb anfordern.                |
| AUSGANG (GEMINI 3.8 LIVE 24 kHz):  | [01:54:14] COMPUTER: Warp-Kern arbeitet mit |
| [ |||||||||||||||||||||||||| ] 78% |            98,4 Prozent Effizienz. Keine     |
|                                    |            Anomalien detektiert.             |
| STATUS: TRANSMITTING AUDIO...      |                                              |
|                                    | [ Textnachricht eingeben... ] [ SENDEN ]     |
+------------------------------------+----------------------------------------------+
| [ 🎙 SPRECHEN (LEERTASTE GEDRÜCKT HALTEN / BUTTON HALTEN) ]                       |
+-----------------------------------------------------------------------------------+
```

### 6.4 Web Audio Erfassungs- & Abspiel-Engine

#### Mikrofon-Erfassung & 16kHz Downsampling
```javascript
// Web Audio Downsampler für Gemini 16kHz PCM
function initAudioRecording(stream) {
  const audioCtx = getAudioCtx();
  const sourceNode = audioCtx.createMediaStreamSource(stream);
  
  // Analyser für Input-Visualizer
  const inputAnalyser = audioCtx.createAnalyser();
  inputAnalyser.fftSize = 64;
  sourceNode.connect(inputAnalyser);

  // ScriptProcessor / AudioWorklet für PCM Chunks
  const bufferSize = 2048;
  const scriptNode = audioCtx.createScriptProcessor(bufferSize, 1, 1);
  
  scriptNode.onaudioprocess = (audioEvent) => {
    if (!isRecordingActive) return;
    const inputData = audioEvent.inputBuffer.getChannelData(0);
    
    // Resampling von Hardware SampleRate auf 16000 Hz
    const pcm16 = downsampleTo16k(inputData, audioCtx.sampleRate);
    const base64Audio = int16ToBase64(pcm16);
    
    if (geminiLiveWs && geminiLiveWs.readyState === WebSocket.OPEN) {
      geminiLiveWs.send(JSON.stringify({
        type: 'audio',
        data: base64Audio
      }));
    }
  };

  sourceNode.connect(scriptNode);
  scriptNode.connect(audioCtx.destination);
}
```

#### Audio-Wiedergabe & Jitter Buffer
```javascript
let nextPlaybackTime = 0;
let activeAudioSources = [];

function playGeminiAudioChunk(base64Audio, sampleRate = 24000) {
  const audioCtx = getAudioCtx();
  if (audioCtx.state === 'suspended') audioCtx.resume();

  const pcmBytes = base64ToInt16(base64Audio);
  const float32 = new Float32Array(pcmBytes.length);
  for (let i = 0; i < pcmBytes.length; i++) {
    float32[i] = pcmBytes[i] / 32768.0;
  }

  const audioBuffer = audioCtx.createBuffer(1, float32.length, sampleRate);
  audioBuffer.copyToChannel(float32, 0);

  const source = audioCtx.createBufferSource();
  source.buffer = audioBuffer;
  source.connect(outputAnalyserNode);
  outputAnalyserNode.connect(audioCtx.destination);

  const now = audioCtx.currentTime;
  const startTime = Math.max(now, nextPlaybackTime);
  source.start(startTime);
  nextPlaybackTime = startTime + audioBuffer.duration;

  activeAudioSources.push(source);
  source.onended = () => {
    const idx = activeAudioSources.indexOf(source);
    if (idx !== -1) activeAudioSources.splice(idx, 1);
  };
}

function stopAllGeminiAudio() {
  activeAudioSources.forEach(s => {
    try { s.stop(); } catch(e) {}
  });
  activeAudioSources = [];
  const audioCtx = getAudioCtx();
  if (audioCtx) nextPlaybackTime = audioCtx.currentTime;
}
```

---

## 7. Risiken, Edge-Cases & Absicherungen

| Risiko / Randfall | Ursache | Vermeidungsstrategie |
|---|---|---|
| **Fehlende WebSocket-Bibliotheken** | `flask-sock` oder `websockets` nicht in `/usr/bin/python3` installiert | Automatischer Check und sichere Bereitstellung via `uv pip install --python /usr/bin/python3 --break-system-packages flask-sock websockets`. |
| **API-Key Schutz** | API-Key könnte im Frontend exponiert werden | Der API-Key verbleibt **ausschließlich** serverseitig in `config.json`. Der Browser verbindet sich nur zum lokalen Dashboard-Endpunkt `/api/gemini-live/ws`. |
| **Kein Fallback auf andere Modelle** | Gemini 3.8 Live meldet Überlastung oder Quota-Fehler | Anforderung strikt umgesetzt: Kein Modell-Fallback. Fehler wird transparent mit LCARS-Alarm im Terminal gemeldet. |
| **Mikrofon-Berechtigung im Browser** | `getUserMedia` erfordert HTTPS oder localhost | Graceful Error Handling: Prüfung auf `window.isSecureContext`. Wenn über IP im LAN aufgerufen, LCARS-Hinweis auf `https://dash.dragonhouse.space` einblenden. |
| **Audio-Jitter & Knackser** | Netzwerk-Latenz führt zu ungleichmäßigen Chunks | Zeitgesteuertes AudioBuffer-Scheduling (`nextPlaybackTime = Math.max(now, nextPlaybackTime) + chunkDuration`) garantiert unterbrechungsfreie Wiedergabe. |
| **Barge-In (User unterbricht KI)** | User spricht während das Modell noch Audio generiert | Sofortiges Abfangen des `interrupted: true` Events -> Aufruf von `stopAllGeminiAudio()` und Leeren der Wiedergabewarteschlange. |
| **Python Multiline String Escaping** | `DASHBOARD_HTML` in `app.py` stolpert über `\/` in Javascript-Regex | Strikte Einhaltung der Escaping-Regeln: Keine unescaped `\/` in Strings oder Regex innerhalb von `app.py`. |

---

## 8. Detaillierter Implementierungs- und Verifikationsplan

### Phase 1: Abhängigkeiten & Systemumgebung
- Installation der erforderlichen Python-Module (`flask-sock`, `websockets`, `simple-websocket`) in die Zielumgebung `/usr/bin/python3`.
- Verifikation via Import-Test: `python3 -c "import flask_sock; from websockets.sync.client import connect; print('OK')"`.

### Phase 2: Konfiguration & Zugriffsschutz
- Eintrag des neuen Blocks `"gemini_live"` in `config.json` mit Model `gemini-3.8-live` und API-Key (in `config.local.json` bzw. Umgebungsvariable).
- Hinzufügen von `"gemini_live"` zu `VALID_SECTIONS` in `permissions_service.py`.
- Ergänzung von `"gemini_live"` in `permissions.locked_sections` in `config.json`.
- Syntax- und Funktionstest von `permissions_service.py`.

### Phase 3: Backend WebSocket-Relay (`app.py`)
- Initialisierung von `Sock(app)` in `app.py`.
- Implementierung der Autorisierungsfunktion `_gemini_live_authorized()` für WebSocket- und HTTP-Anfragen.
- Erstellung der WebSocket-Route `@sock.route("/api/gemini-live/ws")`:
  - Handshake-Validierung (Command-Code Prüfung).
  - Outbound-Verbindung zu `wss://generativelanguage.googleapis.com/.../BidiGenerateContent`.
  - Senden des Setup-Frames mit Modell `models/gemini-3.8-live`.
  - Zwei Worker-Threads/Loops für simultanes Upstream- und Downstream-Relay.
  - Sauberes Schließen und Freigeben der Ressourcen bei Verbindungsabbruch.

### Phase 4: LCARS Frontend DOM & UI-Elemente
- Hinzufügen des Nav-Buttons `btn-cat-gemini_live` ("SUBRAUM COMM") in die LCARS-Sidebar.
- Einbindung von `gemini_live` in `CATEGORY_NAMES` und `applyPermissionsVisibility()`.
- Hinzufügen der Checkbox für `gemini_live` in die Berechtigungsverwaltung der CONFIG-Sektion.
- Implementierung der Section `#section-gemini_live` mit Header, Status-Badges, `#geminiLiveGateView` und `#geminiLiveActiveContent`.
- Gestaltung des Control-Panels (Push-to-Talk vs. Live-Modus, Mute, Disconnect).

### Phase 5: Web Audio API, Visualizer & Transkription
- Implementierung der Mikrofon-Pipeline (16kHz Downsampler, Int16 PCM Base64 Encoder).
- Implementierung der Audio-Ausgabe-Pipeline (24kHz PCM Decoder, Queue-Scheduler, Barge-In Handler).
- Implementierung des LCARS Dual-Visualizers (Echtzeit-Pegel für Mikrofon und Gemini-Stimme über Canvas/Segment-Bars).
- Implementierung des Transkriptions-Terminals mit Scrolling, Rollenfarben und Statusanzeige.
- Implementierung der PTT-Steuerung (Maus-Hold und Leertaste Event Listener).

### Phase 6: Verifikation & Systemtests
1. **Syntax- & Kompilierungsprüfung**:
   - `python3 -m py_compile app.py permissions_service.py` fehlerfrei.
2. **Rechteprüfung**:
   - Dashboard aufrufen: `SUBRAUM COMM` Button ist bei gesperrtem Zustand unsichtbar oder führt zum Command-Code Modal.
   - Eingabe von `0901` schaltet den Bereich frei.
   - WebSocket-Aufruf ohne Code oder mit falschem Code wird mit 4403 abgewiesen.
3. **Audio-Streaming-Prüfung**:
   - Klick auf "SUBRAUM-KANAL ÖFFNEN" stellt Verbindung zu Gemini Live her (Status wechselt auf BEREIT).
   - Spracheingabe (PTT oder Continuous): Pegel schlägt im Input-Visualizer aus.
   - Modell antwortet: Live-Transkript erscheint und Stimme wird über AudioContext sauber abgespielt.
   - Visualizer zeigt den Ausgangspegel synchron zur Sprachausgabe an.
   - Barge-In Test: Dazwischensprechen bricht die laufende Sprachausgabe sofort ab.
4. **Service-Stabilität**:
   - Neustart von `agydashboard.service` via `systemctl --user restart agydashboard.service`.
   - Prüfung von `journalctl --user -u agydashboard.service -n 50` auf sauberen Start.

---

## 9. Gemini Live Turn-Management & VAD-Implementierung (Fix 2026-09-21)

### 9.1 Problemursachen
1. **Fehlendes TurnComplete-Signal**: Google Gemini 3.8 Live (BidiGenerateContent API) erfordert nach dem Senden von Audiochunks im `realtimeInput` ein explizites Abschluss-Signal (`clientContent: { turnComplete: true }`), um den User-Turn abzuschließen und die Modell-Antwort zu generieren. Sowohl im PTT- als auch im Dauerhaft-Live-Modus fehlte dieses Signal, wodurch Google unendlich auf weitere Audiodaten wartete.
2. **WebSocket-Timeout-Abbruch**: Bei `flask-sock` / `simple-websocket` liefert `ws.receive(timeout=1.0)` bei Timeout `None` zurück, während die Verbindung noch offen ist. Ein fehlerhaftes `break` beendete die Session fälschlicherweise während des Wartens auf das Modell.

### 9.2 Backend-Erweiterungen (`app.py` - `api_gemini_live_ws`)
- **Weiterleitung von Turn-Events**: Beim Empfang von `{"type": "end_of_turn"}` oder `{"type": "turn_complete"}` vom Dashboard-Client wird sofort an Google Gemini weitergeleitet:
  ```python
  gemini_ws.send(json.dumps({
      "clientContent": {
          "turnComplete": True
      }
  }))
  ```
- **Strukturierte Protokollierung**:
  - `[GEMINI LIVE] Session setup complete (model: gemini-3.8-live, voice: Puck)`
  - `[GEMINI LIVE] User turn complete, waiting for model response`
  - `[GEMINI LIVE] Model turn complete`
  - `[GEMINI LIVE] Model output interrupted by user`
- **Robuste Timeout-Behandlung**: Bei `client_raw is None` wird geprüft, ob `ws.connected` noch aktiv ist, bevor die Schleife verlassen wird.

### 9.3 Frontend-Erweiterungen (`DASHBOARD_HTML`)
- **Push-to-Talk (`stopPtt`)**:
  - Tracking von gesendeten Audiodaten via `pttAudioSent`.
  - Beim Loslassen der Taste / des Buttons: Sofortiges Absenden von `end_of_turn`, Wechsel der LCARS-Statusanzeige auf `"BORDCOMPUTER DENKT..."` und Statusbadge auf `"DENKT..."`.
- **Dauerhaft-Live-Modus (Clientseitige VAD)**:
  - RMS-Berechnung im `onaudioprocess`-Audio-Loop (`VAD_THRESHOLD = 0.018`).
  - Wenn Sprachpegel die Schwelle überschreitet: `isSpeaking = true`, Anzeige `"COMMANDER SPRICHT..."`.
  - Wenn danach für >= 750ms Stille herrscht: Automatisches Senden von `end_of_turn`, Status `"BORDCOMPUTER DENKT..."` und `isSpeaking = false`.
  - Akustische Entkopplung: Während der Bordcomputer spricht (`isModelSpeaking`), wird die VAD pausiert, um Feedback-Schleifen von Lautsprechern zu verhindern.
- **Audio Playback & TypedArray Alignment**:
  - `base64ToInt16`: Exakte Ausrichtung via `new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2))`.
  - Statusanzeigen:
    - Bei Eintreffen von `model_audio`: Status `"BORDCOMPUTER SPRICHT..."` (Badge `"SPRICHT..."`).
    - Bei `turn_complete`: Status zurück auf `"BEREIT // ZUHÖREN"` (Badge `"BEREIT // PUCK"`).
- **Initialstatus & LCARS UI**:
  - Initialer Indikator auf `"BEREIT // ZUHÖREN"`.

### 9.4 Qualität & Verifikation
- **Skript-Syntaxprüfung**: `node --check` auf allen aus dem gerenderten Dashboard-HTML extrahierten Skripten (8.452 Zeilen JavaScript fehlerfrei, 0 Syntaxfehler).
- **End-to-End WebSocket Test**: Python-Integrationstest verifiziert:
  1. Setup-Frame Empfang (`gemini-3.8-live`, `Puck`)
  2. Audio-Übertragung (16 kHz PCM)
  3. `end_of_turn` Signal
  4. 25-27 Chunks 24 kHz PCM Audio erfolgreich empfangen (364+ kB)
  5. `turn_complete` Signal erfolgreich empfangen
- **Systemd Service**: `systemctl --user restart agydashboard.service` fehlerfrei aktiv.

---

# Architektur- und Implementierungsplan: ESPN Fantasy KI-Manager

## 1. Zielsetzung & Funktionsumfang

Das LCARS Dashboard (`agydashboard`) verfügt über eine aktive Live-Anbindung an die private ESPN Fantasy Football API v3 für die Liga **"Incomplete Pass"** (16 Teams, Liga-ID `378649793`, Team-ID `17`, Saison `2026`). Das bestehende System liest Matchup-, Roster-, Punkte- und Tabellendaten aus und steuert bei Score-Erhöhungen ein Home-Assistant-Lichtsignal (`light.esstisch`).

Dieses Feature transformiert die ESPN Fantasy Integration von einem rein passiven Display zu einem intelligenten, proaktiven **KI-Manager** mit einem **3-Stufen-Modus-Schalter**:

```
[ MANUAL ] ──▶ [ SEMI-AI ] ──▶ [ FULL-AI ]
```

### Die drei Betriebsmodi im Detail:
1. **`manual` (Passiv / Monitor)**:
   - Reines Monitoring von Live-Scores, Kader und Tabellen.
   - Keine automatischen Analysen oder Transaktionen.
   - Kein Schreibzugriff auf die ESPN API.
2. **`semi` (Co-Pilot / Vorschlagsmodus)**:
   - Die KI analysiert periodisch vor Spieltagen (Dienstag nach Waiver, Donnerstag vor TNF, Sonntag vor Kickoffs, Montag vor MNF) das eigene Team, den Gegner, Verletzungsberichte und freie Spieler.
   - Bei erkannten Handlungsbedarfen (z.B. Starter verletzt, deutliche Matchup-Vorteile auf der Bank) generiert die KI konkrete Start/Sit- oder Waiver-Vorschläge inklusive Begründung und Konfidenz-Score.
   - Der Vorschlag wird per Telegram gemeldet und im LCARS Dashboard als auffälliges Interaktions-Banner dargestellt.
   - Keine automatische Ausführung: Die Transaktion wird erst nach expliziter Bestätigung durch den Benutzer (`[ FREIGEBEN & AUSFÜHREN ]`) an ESPN übermittelt.
3. **`full` (Autonomer Agent)**:
   - Die KI überwacht selbstständig die Kickoff-Zeitfenster aller aktiven Spieler (T-60 Min, T-30 Min, T-10 Min).
   - Bei verletzten Spielern (`OUT`, `INJURY_RESERVE`, `DOUBTFUL`) oder taktischen Vorteilen tauscht die KI autonom den Starter gegen den optimalen gesunden Bankspieler aus.
   - Jeder Move durchläuft vor der Übermittlung an `lm-api-writes` eine strikte Safeguard-Validierungsmatrix (Lock-Status, Slot-Eligibility, IR-Regeln).
   - Nach erfolgreicher Ausführung sendet der Manager eine Erfolgs- und Statusmeldung mit Begründung via Telegram und protokolliert die Aktion im LCARS Audit-Trail.

---

## 2. Systemarchitektur & Interaktionsfluss

### 2.1 Gesamtsystem-Übersicht

```mermaid
flowchart TD
    subgraph LCARS ["LCARS Dashboard (Frontend)"]
        UI_Switch["3-Stufen Modus-Schalter\n[MANUAL | SEMI | FULL]"]
        UI_Banner["Vorschlags-Banner (Semi-Modus)\n[Freigeben / Verwerfen]"]
        UI_Card["ESPN Fantasy Card\n(Matchup, Roster, KI-Status)"]
        UI_Audit["KI-Audit & History Drawer"]
    end

    subgraph Backend ["agydashboard Backend (Flask & Daemon)"]
        API_Mode["/api/espn/mode\n(GET / POST)"]
        API_Proposals["/api/espn/proposals\n(GET / POST apply/dismiss)"]
        API_Analyze["/api/espn/analyze\n(POST On-Demand)"]
        ConfigMgr["Config Manager\n(config.json)"]
        Scheduler["Hintergrund-Scheduler\n(EspnAiScheduler in espn_service.py)"]
        DecisionEngine["KI-Entscheidungs-Engine\n(Gemini 3.8 Flash via 9Router)"]
        Safeguards["Safeguard- & Validierungsmatrix"]
        WriteClient["ESPN Transaction Client\n(lm-api-writes)"]
    end

    subgraph AI ["9Router & LLM Hub (Port 20128)"]
        NineRouter["9Router Proxy (http://127.0.0.1:20128)"]
        GeminiFlash["ag/gemini-3.8-flash-high"]
    end

    subgraph External ["Externe APIs & Kommunikationskanäle"]
        ESPN_R["ESPN Read API\nlm-api-reads.fantasy.espn.com"]
        ESPN_W["ESPN Write API\nlm-api-writes.fantasy.espn.com"]
        TelegramGate["Telegram / Hermes-Gateway (PiMMEL)"]
        HA["Home Assistant\n(light.esstisch Flash)"]
    end

    UI_Switch -->|POST /api/espn/mode| API_Mode
    API_Mode --> ConfigMgr
    Scheduler -->|Kickoff-Timer / Intervall| DecisionEngine
    DecisionEngine -->|Lese aktuellen Kader & Gegner| ESPN_R
    DecisionEngine -->|Structured Prompt| NineRouter
    NineRouter --> GeminiFlash
    GeminiFlash -->|JSON Recommendation| DecisionEngine
    DecisionEngine --> Safeguards
    
    Safeguards -->|Modus SEMI: Vorschlag speichern| API_Proposals
    API_Proposals --> UI_Banner
    Safeguards -->|Modus SEMI: Benachrichtigung| TelegramGate
    UI_Banner -->|Klick: Freigeben| API_Proposals
    API_Proposals --> WriteClient

    Safeguards -->|Modus FULL: Autonom ausführen| WriteClient
    WriteClient -->|POST ROSTER Transaction| ESPN_W
    WriteClient -->|Aktionsbericht| TelegramGate
    WriteClient --> UI_Audit
```

### 2.2 Sequenzdiagramm: Semi-Modus (Vorschlag & Freigabe)

```mermaid
sequenceDiagram
    autonumber
    actor User as Commander (User)
    participant LCARS as LCARS Dashboard
    participant Backend as Flask API & Service
    participant 9Router as 9Router (Port 20128)
    participant ESPN as ESPN API
    participant Telegram as Telegram Bot / Hermes

    Backend->>Backend: Scheduler erkennt bevorstehenden Spieltag (z.B. So 18:00)
    Backend->>ESPN: Lese Kader, Gegner & Verletzungsstatus
    ESPN-->>Backend: Roster-Daten (Nico Collins = OUT)
    Backend->>9Router: Prompt mit Kader, Matchup & Projektionen
    9Router-->>Backend: JSON: Empfehle Swap Nico Collins -> Jameson Williams
    Backend->>Backend: Safeguards prüfen (Slots, Lock-Zeiten, IR): VALID
    Backend->>Backend: Speichere Proposal in espn_proposals.json
    Backend->>Telegram: Sende Vorschlag mit Details & LCARS-Link
    Telegram-->>User: Push-Nachricht erhalten
    User->>LCARS: Öffnet Sektion FANTASY
    LCARS->>Backend: GET /api/espn/proposals
    Backend-->>LCARS: Aktiver Vorschlag
    LCARS->>User: Zeigt goldenes Vorschlags-Banner
    User->>LCARS: Klick auf [ FREIGEBEN & AUSFÜHREN ]
    LCARS->>Backend: POST /api/espn/proposals/<id>/apply
    Backend->>ESPN: POST /transactions/ (executionType: EXECUTE)
    ESPN-->>Backend: HTTP 200 OK (Transaktion bestätigt)
    Backend->>LCARS: Status: ERFOLGREICH
    Backend->>Telegram: "✅ Move erfolgreich ausgeführt"
```

### 2.3 Sequenzdiagramm: Full-Modus (Autonomer Kickoff-Schutz)

```mermaid
sequenceDiagram
    autonumber
    participant Scheduler as Kickoff-Scheduler
    participant Engine as Safeguard- & KI-Engine
    participant 9Router as 9Router (Gemini 3.8 Flash)
    participant ESPN_W as ESPN lm-api-writes
    participant Telegram as Telegram Benachrichtigung

    Scheduler->>Engine: Kickoff-Check T-15 Minuten vor NFL-Spielen
    Engine->>Engine: Prüfe Starter auf Verletzungen (OUT / IR / DOUBTFUL)
    alt Starter ist verletzt (z.B. RB2 Chuba Hubbard OUT)
        Engine->>9Router: Ermittle besten Ersatzspieler auf der Bank
        9Router-->>Engine: Vorschlag: Ty Johnson (RB) starten
        Engine->>Engine: Safeguards: Ty Johnson nicht gelockt? Slot berechtigt?
        Engine->>ESPN_W: Dry-Run (executionType: VALIDATE)
        ESPN_W-->>Engine: HTTP 200 OK
        Engine->>ESPN_W: Live-Ausführung (executionType: EXECUTE)
        ESPN_W-->>Engine: Transaktion verarbeitet
        Engine->>Engine: Schreibe Audit-Log in espn_decision_log.json
        Engine->>Telegram: "🏈 [FULL-AUTONOM] Kickoff-Optimierung: Chuba Hubbard (OUT) durch Ty Johnson ersetzt."
    else Alle Starter fit & aktiv
        Engine->>Engine: Keine Aktion erforderlich, Lineup optimal
    end
```

---

## 3. Konfiguration & Datenmodell

### 3.1 Erweiterung in `config.json`
Die Sektion `espn_fantasy` in `/home/cb/Projects/agydashboard/config.json` wird um die Modus- und KI-Steuerungsparameter erweitert:

```json
{
  "espn_fantasy": {
    "enabled": true,
    "league_id": 378649793,
    "team_id": 17,
    "season_year": 2026,
    "swid": "{553C1E20-D00A-4967-8DEB-7B50CB7C5914}",
    "espn_s2": "AEAgQbeHCIrgaePAfzf1jGiVgIXZHv1%2Fb%2FMKQqE5y3o%2BikszTjFrlNubnn6zhkwFO44Mmgeyp0I67iLVPFdi8rMZ35Ybn791r%2Bme9n7RhB4xwWMFeRGYA8aY7cBwOK%2FluIRBBkatk98g9Jr2GKcumt8l%2F0EfaY9woFIjTVciAlkduD6992NYqolAklw6xbENwSj66vG563%2FOqer82hZ%2BcnrnjlVNNSbwp0dfGVqCPjSSiR68ALYIqWju2lWVkC0jCh1oIasi2lO1B6biDYDQ9IUv8nQdGhmhpJgikUEkidht1ZRV4xKkZSLfnVqkSNXULY6aNzYwDRe414TgfTBOdYsa",
    "flash_light": "light.esstisch",
    "flash_duration": 1.2,
    "flash_enabled": true,
    "poll_interval": 35,
    "mode": "manual",
    "ai_model": "ag/gemini-3.8-flash-high",
    "kickoff_check_buffer_minutes": 15,
    "telegram_notifications": true,
    "telegram_bot_token": "",
    "telegram_chat_id": ""
  }
}
```

### 3.2 Persistente Zustandsdateien
1. **`espn_proposals.json`**:
   Speichert aktive, noch nicht bearbeitete Vorschläge im `semi`-Modus:
   ```json
   {
     "active_proposals": [
       {
         "id": "prop_20260921_w2_01",
         "created_at": 1790025600,
         "week": 2,
         "status": "pending",
         "reason": "Nico Collins ist offiziell OUT. Jameson Williams bietet das höchste Upside auf WR/FLEX.",
         "confidence": 0.94,
         "moves": [
           {
             "player_in_id": 4426515,
             "player_in_name": "Jameson Williams",
             "from_slot": 20,
             "to_slot": 4
           },
           {
             "player_out_id": 4430878,
             "player_out_name": "Nico Collins",
             "from_slot": 4,
             "to_slot": 20
           }
         ]
       }
     ]
   }
   ```
2. **`espn_decision_log.json`**:
   Audit-Trail aller analysierten und ausgeführten Aktionen für Transparenz im Dashboard.

---

## 4. ESPN API Interaktion: Roster Moves & Lineup Updates

### 4.1 Endpunkt & Autorisierung
Für schreibende Transaktionen nutzt die ESPN Fantasy Plattform die dedizierte Write-Domain:
- **URL**: `https://lm-api-writes.fantasy.espn.com/apis/v3/games/ffl/seasons/{season}/segments/0/leagues/{league_id}/transactions/`
- **Methode**: `POST`
- **Header**:
  ```http
  Content-Type: application/json
  Accept: application/json
  User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36
  Cookie: SWID={swid}; espn_s2={espn_s2};
  ```

### 4.2 Transaktions-Payload für Start/Sit Lineup-Swaps
Ein Spielerwechsel zwischen Startaufstellung und Bank erfordert immer **zwei Items** (eingehender und ausgehender Spieler):

```json
{
  "isLeagueManager": false,
  "teamId": 17,
  "type": "ROSTER",
  "scoringPeriodId": 2,
  "executionType": "EXECUTE",
  "items": [
    {
      "playerId": 4426515,
      "type": "LINEUP",
      "fromLineupSlotId": 20,
      "toLineupSlotId": 4
    },
    {
      "playerId": 4430878,
      "type": "LINEUP",
      "fromLineupSlotId": 4,
      "toLineupSlotId": 20
    }
  ]
}
```

### 4.3 Slot-ID Referenztabelle (ESPN Fantasy Football)
| Slot ID | Label | Berechtigte Positionen / Bedeutung |
|---|---|---|
| `0` | **QB** | Quarterback (`POS 1`) |
| `1` | **TQB** | Team Quarterback |
| `2` | **RB** | Running Back (`POS 2`) |
| `3` | **RB/WR** | Running Back oder Wide Receiver |
| `4` | **WR** | Wide Receiver (`POS 3`) |
| `5` | **WR/TE** | Wide Receiver oder Tight End |
| `6` | **TE** | Tight End (`POS 4`) |
| `7` | **OP** | Offensive Player / Superflex (QB/RB/WR/TE) |
| `16` | **D/ST** | Defense / Special Teams (`POS 16`) |
| `17` | **K** | Kicker (`POS 5`) |
| `20` | **BENCH** | Bank (inaktiv für Punktwertung) |
| `21` | **IR** | Injured Reserve (nur für `OUT` / `INJURY_RESERVE`) |
| `23` | **FLEX** | Flex-Position (RB/WR/TE) |

### 4.4 Dry-Run Prüfung via `VALIDATE`
Vor jeder echten Ausführung kann der Payload mit `"executionType": "VALIDATE"` gesendet werden. ESPN führt eine serverseitige Konsistenzprüfung durch (z.B. Gültigkeit der Slots, Sperrstatus) und liefert Status 200 zurück, ohne die Aufstellung tatsächlich zu verändern.

---

## 5. KI-Entscheidungs-Engine (9Router / Gemini 3.8 Flash)

### 5.1 Infrastruktur & Modell
- **Gateway**: Lokaler 9Router Proxy auf Port `20128` (`http://127.0.0.1:20128/v1/chat/completions`).
- **Primärmodell**: `ag/gemini-3.8-flash-high` (hohe analytische Tiefe, minimale Latenz, exzellente Befolgung von JSON-Schemas).
- **Fallback**: Bei Unerreichbarkeit des 9Routers greift ein regelbasierter Notfall-Optimizer (Heuristik).

### 5.2 Prompt-Konstruktion & Kontext
Der Prompt übergibt dem LLM das vollständige Bild:
1. Eigene Aufstellung gegliedert nach Startern, Bank und IR mit:
   - `name`, `pro_team`, `slot`, `injuryStatus` (`ACTIVE`, `QUESTIONABLE`, `DOUBTFUL`, `OUT`, `INJURY_RESERVE`)
   - `actualPoints`, `projectedPoints`, `eligibleSlots`, `lineupLocked`
2. Matchup-Status: Eigener Score & Projektion vs. Gegner Score & Projektion, Siegchance.
3. Kickoff-Zeiten der NFL-Partien aus `proGamesByScoringPeriod`.

### 5.3 System Prompt & Structured Output Schema
```json
{
  "system_instruction": "Du bist der Starfleet LCARS Fantasy Football Taktik-Offizier der USS Antigravity. Analysiere das Kader nach strengen sportwissenschaftlichen und mathematischen Kriterien. Ein verletzter Starter mit Status OUT oder INJURY_RESERVE MUSS IMMER gegen einen fitten Bankspieler ausgetauscht werden. Nutze für Moves nur Spieler, die noch nicht gelockt sind (lineupLocked == false) und deren eligibleSlots mit dem Ziel-Slot übereinstimmen. Antworte ausschließlich mit einem validen JSON-Objekt.",
  "response_format": {
    "type": "json_object"
  }
}
```

**JSON Output Schema**:
```json
{
  "assessment": "Strategische Kurzzusammenfassung der Lage",
  "win_probability_impact": "+4.2%",
  "recommended_moves": [
    {
      "action": "SWAP",
      "player_in_id": 4426515,
      "player_in_name": "Jameson Williams",
      "from_slot_in": 20,
      "to_slot_in": 4,
      "player_out_id": 4430878,
      "player_out_name": "Nico Collins",
      "from_slot_out": 4,
      "to_slot_out": 20,
      "rationale": "Nico Collins ist offiziell OUT. Williams hat ein vorteilhaftes Matchup.",
      "projected_gain": 11.8
    }
  ],
  "waiver_targets": [],
  "confidence": 0.95
}
```

### 5.4 Regelbasierter Notfall-Fallback
Sollte der 9Router oder die KI temporär ausfallen (z.B. Offline-Netzwerk, HTTP 502), wird der `full`-Modus nicht blockiert:
- **Heuristische Regel**:
  Wenn ein Starter den Status `OUT` oder `INJURY_RESERVE` hat, sucht die Heuristik auf der Bank nach dem fitten Spieler (`ACTIVE` oder `QUESTIONABLE`), der den passenden `eligibleSlot` besitzt und die **höchste offizielle ESPN-Projektion** aufweist. Dieser wird als Notfall-Wechsel eingereicht.

---

## 6. Risiken, Safeguards & Validierungs-Engine

Um fatale Fehlentscheidungen, ungültige Roster-Zustände oder Disqualifikationen in der Liga auszuschließen, ist der Ausführung eine mehrstufige Safeguard-Engine vorgeschaltet:

```mermaid
flowchart TD
    Start[Vorgeschlagener Roster Move] --> C1{Kickoff erfolgt oder\nlineupLocked == true?}
    C1 -- Ja --> E1[ABBRUCH: Spieler ist gelockt\nKeine Transaktion möglich]
    C1 -- Nein --> C2{toLineupSlotId in\nplayer.eligibleSlots?}
    C2 -- Nein --> E2[ABBRUCH: Ungültiger Slot\nPositions-Inkompatibilität]
    C2 -- Ja --> C3{Ist Ziel-Slot == 21 IR?}
    C3 -- Ja --> C4{Hat Spieler injuryStatus\nOUT oder INJURY_RESERVE?}
    C4 -- Nein --> E3[ABBRUCH: Gesunder Spieler\ndarf nicht auf IR gesetzt werden]
    C4 -- Ja --> C5
    C3 -- Nein --> C5{Prüfung Gegenpart:\nWird verletzter Starter ersetzt?}
    C5 --> C6{Pre-Flight Dry Run:\nexecutionType == VALIDATE}
    C6 -- ESPN meldet Fehler (z.B. 400/401) --> E4[ABBRUCH & ALERT: Transaktion abgelehnt]
    C6 -- ESPN meldet 200 OK --> OK[FREIGABE: Ausführung an ESPN lm-api-writes]
```

### 6.1 Die Kern-Safeguards im Detail:
1. **Lineup Lock Safeguard (Gestartete Spiele)**:
   - Die ESPN API liefert in `playerPoolEntry` das native Flag `lineupLocked: true/false`.
   - Zusätzlich wird der Kickoff-Timestamp des NFL-Teams (`proGamesByScoringPeriod.date`) geprüft. Liegt dieser in der Vergangenheit oder weniger als 60 Sekunden in der Zukunft, wird der Move strikt verweigert.
2. **Positions- & Slot-Eligibility Safeguard**:
   - Die Liste `player.eligibleSlots` definiert verbindlich, welche Positionen ein Spieler bekleiden kann. Ein Move auf einen Slot, der nicht in diesem Array enthalten ist, wird im Vorfeld blockiert.
3. **IR-Slot Schutz**:
   - Ein gesunder Spieler auf einem IR-Slot (Slot 21) markiert das Roster in ESPN als "Ineligible Roster" und blockiert alle nachfolgenden Transaktionen. Daher darf ein Spieler nur dann auf IR geschoben werden, wenn `injuryStatus in ["OUT", "INJURY_RESERVE"]` zutrifft.
4. **Rate Limiting & Cooldown**:
   - Zwischen zwei Transaktionen wird ein Mindestabstand von 10 Sekunden erzwungen.
   - Pro Spieltag sind maximal 5 autonome Swaps im `full`-Modus erlaubt, um Endlos-Schleifen bei Scoring-Schwankungen zu unterbinden.
5. **Cookie-Validierung & Expiry Protection**:
   - Alle 6 Stunden sowie vor jeder Transaktion erfolgt ein Lese-Check (`mMatchup`).
   - Meldet ESPN HTTP 401 oder 403, wird der Modus automatisch auf `manual` zurückgesetzt, alle Automatismen gestoppt und ein rotes Warnbanner im Dashboard aktiviert: *"ESPN Authentifizierung abgelaufen – bitte SWID / espn_s2 in config.json aktualisieren"*.

---

## 7. Backend REST-API Spezifikation (`app.py`)

Folgende Endpunkte werden in `app.py` implementiert:

| Endpunkt | Methode | Beschreibung | Payload / Rückgabe |
|---|---|---|---|
| `/api/espn/mode` | `GET` | Liefert aktuellen Betriebsmodus & Status | `{"status": "ok", "mode": "manual"\|"semi"\|"full", "updated_at": "..."}` |
| `/api/espn/mode` | `POST` | Ändert Betriebsmodus & speichert in `config.json` | Request: `{"mode": "semi"}`<br>Response: `{"success": true, "mode": "semi"}` |
| `/api/espn/analyze` | `POST` | Startet manuelle KI-Analyse des aktuellen Rosters | Request: `{}`<br>Response: `{"status": "ok", "recommendation": {...}}` |
| `/api/espn/proposals` | `GET` | Ruft offene Vorschläge für den Semi-Modus ab | `{"proposals": [...]}` |
| `/api/espn/proposals/<id>/apply` | `POST` | Genehmigt Vorschlag und führt ihn via ESPN API aus | `{"success": true, "message": "Lineup aktualisiert"}` |
| `/api/espn/proposals/<id>/dismiss` | `POST` | Verwirft einen Vorschlag | `{"success": true, "dismissed": "<id>"}` |
| `/api/espn/lineup/move` | `POST` | Direkter Roster-Move mit optionalem Dry-Run | Request: `{"items": [...], "dry_run": false}` |
| `/api/espn/history` | `GET` | Audit-Trail der letzten KI-Entscheidungen & Moves | `{"history": [...]}` |

---

## 8. LCARS Frontend Integration (Dashboard UI)

### 8.1 Drei-Stufen Modus-Schalter im Card-Header
In der ESPN Fantasy Card (`<section class="lcars-section" id="section-fantasy">`) wird im Header ein dreiteiliger LCARS Pill-Schalter platziert:

```html
<div class="espn-mode-switcher-container">
  <span class="lcars-pill-tag" style="margin-right:0.5rem;">KI-MODUS:</span>
  <div class="lcars-btn-group">
    <button type="button" class="lcars-subnav-pill mode-btn active" id="btn-espn-mode-manual" onclick="setEspnMode('manual')">
      MANUAL
    </button>
    <button type="button" class="lcars-subnav-pill mode-btn" id="btn-espn-mode-semi" onclick="setEspnMode('semi')">
      SEMI-AI
    </button>
    <button type="button" class="lcars-subnav-pill mode-btn" id="btn-espn-mode-full" onclick="setEspnMode('full')">
      FULL-AI
    </button>
  </div>
  <span id="espnModeBadge" class="espn-mode-indicator badge-manual">
    ● PASSIV // REINES MONITORING
  </span>
</div>
```

### 8.2 Vorschlags-Banner im Semi-Modus
Wenn im `semi`-Modus ein aktiver Vorschlag vorliegt, blendet das Dashboard oberhalb der Aufstellung ein goldenes LCARS-Aktions-Banner ein:

```html
<div id="espnProposalBanner" class="lcars-card proposal-alert" style="display:none;">
  <div style="display:flex; justify-content:space-between; align-items:flex-start;">
    <div>
      <div style="font-size:0.75rem; color:var(--c-gold); font-weight:700; letter-spacing:0.08em;">
        ⚠️ KI-EMPFEHLUNG // FREIGABE ERFORDERLICH
      </div>
      <div id="proposalReasonText" style="font-size:1.05rem; color:#fff; margin-top:0.3rem; font-weight:600;">
        Nico Collins ist OUT. Tausche gegen Jameson Williams (WR).
      </div>
      <div id="proposalGainText" style="font-size:0.85rem; color:var(--c-blue); margin-top:0.2rem;">
        Erwarteter Punktgewinn: +11.8 PTS
      </div>
    </div>
    <div style="display:flex; gap:0.5rem;">
      <button class="lcars-pill-btn pill-green" onclick="applyEspnProposal()" style="font-size:0.8rem; padding:0.4rem 0.9rem;">
        ⚡ FREIGEBEN
      </button>
      <button class="lcars-pill-btn pill-red" onclick="dismissEspnProposal()" style="font-size:0.8rem; padding:0.4rem 0.9rem;">
        ✕ VERWERFEN
      </button>
    </div>
  </div>
</div>
```

---

## 9. Benachrichtigungsintegration (Telegram & Home Assistant)

### 9.1 Versandwege
- **Primär**: Direkter Telegram Bot API Call (`https://api.telegram.org/bot<token>/sendMessage`) oder über den lokalen User-Service `hermes-gateway` auf PiMMEL.
- **Sekundär**: Home Assistant Service `notify.telegram` bzw. Persistent Notification.

### 9.2 Nachrichten-Templates
- **Semi-Modus Proposal**:
  ```text
  🏈 [LCARS ESPN KI-MANAGER // SEMI]
  Spieltag 2: Aufstellungs-Optimierung empfohlen!

  🔄 Move: Jameson Williams (Bench ➔ WR)
     für: Nico Collins (WR ➔ Bench [OUT])
  
  💡 Begründung: Collins fällt wegen Oberschenkelverletzung aus. Williams projiziert 11.8 PTS gegen schwache Pass-Defense.
  
  👉 Freigeben im Dashboard: https://dash.dragonhouse.space#fantasy
  ```
- **Full-Modus Autonomer Vollzug**:
  ```text
  ⚡ [LCARS ESPN KI-MANAGER // FULL-AUTONOM]
  Kickoff-Schutz ausgeführt (T-15 Min):
  
  ✅ Nico Collins (OUT) auf die Bank verschoben.
  ✅ Jameson Williams als Starter auf WR aufgestellt.
  
  Status: Transaktion von ESPN bestätigt.
  ```

---

## 10. Detaillierter Implementierungs- und Testplan

### Phase 1: Datenmodell & Konfiguration in `espn_service.py`
1. Erweiterung der Klasse `EspnFantasyClient`:
   - `get_mode()` und `set_mode(mode)`.
   - Speichern von `espn_fantasy.mode` in `config.json`.
   - Persistenzmethoden für `espn_proposals.json` und `espn_decision_log.json`.

### Phase 2: ESPN Write-Client & Transaktions-Engine
1. Implementierung der Methode `execute_roster_transaction(items, execution_type="EXECUTE")`:
   - POST Request an `lm-api-writes.fantasy.espn.com`.
   - Beachtung von `swid` und `espn_s2` Headern.
   - Fehler-Parsing und Mapping von ESPN HTTP Statuscodes.

### Phase 3: Safeguard- & Validierungsmodul
1. Implementierung von `validate_roster_move(items, roster_entries)`:
   - Abgleich gegen `eligibleSlots`.
   - Prüfung von `lineupLocked` und Kickoff-Timestamps.
   - Validierung der IR-Slot-Sonderregeln.

### Phase 4: KI-Entscheidungs-Engine (Gemini 3.8 Flash)
1. Implementierung von `analyze_roster_with_ai(roster_data, matchup_data)`:
   - JSON-Prompt-Aufbereitung.
   - Aufruf von `forward_chat_completion` via 9Router (Port 20128) mit Modell `ag/gemini-3.8-flash-high`.
   - Parsing und Validierung des LLM-Outputs.
   - Fallback-Heuristik bei Ausfall des KI-Proxys.

### Phase 5: Hintergrund-Scheduler
1. Erweiterung des Daemon-Threads in `espn_service.py`:
   - Überwachung von NFL-Spielplänen und Kickoff-Timestamps.
   - Triggering der Safeguards & Moves im `full`-Modus.
   - Triggering der Proposals im `semi`-Modus.

### Phase 6: Flask API-Routen in `app.py`
1. Registrierung aller neuen Endpunkte (`/api/espn/mode`, `/api/espn/analyze`, `/api/espn/proposals`, etc.).
2. Absicherung über das Berechtigungssystem (`permissions_service`).

### Phase 7: LCARS Dashboard Frontend
1. HTML-Markup für den 3-Stufen Schalter und das Proposals-Banner in `section-fantasy`.
2. CSS-Styling für Modus-Pills (`manual`, `semi`, `full`) und Alert-Banner.
3. JavaScript-Logik in `app.py` für State-Synchronisation, Modus-Wechsel und Banner-Aktionen.

### Phase 8: Verifikation & Systemtests
1. **Statische Code-Prüfung**: `python3 -m py_compile app.py espn_service.py`.
2. **Unit-Tests**:
   - Validierung aller Safeguard-Regeln mit synthetischen Roster-Objekten.
   - Test des Modus-Wechsels und Persistenz in `config.json`.
3. **API-Endpunkttests**: Curl-Aufrufe aller neuen Routen.
4. **Live-Dry-Run**: Durchführung einer Test-Validierung gegen die echte ESPN API mit `executionType: "VALIDATE"`.
5. **Systemd-Service Verifikation**: Neustart von `agydashboard.service` und Log-Kontrolle.

---

# Architektur- & Implementierungsplan: 9Router Instanzen- & Verursacher-Aufschlüsselung (Token- & Kosten-Tracking)

## 1. Zielsetzung & Problemstellung

Im aktuellen System aggregiert die Funktion `get_9router_stats()` in `app.py` sämtliche Token, Requests und Kosten ausschließlich global über Provider und Modelle (`byProvider`, `byModel`). Da bisher alle lokalen KI-Agenten und Bots (**Hermes**, **Bud**, **Terence**) denselben Default-API-Key (`sk-a83b72936d0528ea-bhpytf-49c7be05`) nutzten, war eine Differenzierung nach dem eigentlichen Verursacher (welcher Agent verbraucht wie viele Token und Kosten?) unmöglich.

### Kernziele der Implementierung
1. **Verursacher-Transparenz**: Aufschlüsselung des Verbrauchs nach individuellen Instanzen / Agenten (Hermes, Bud, Terence, Jennifer etc.) im LCARS Dashboard.
2. **API-Key Provisionierung**: Trennung der API-Keys für alle Bots in 9Router und Hinterlegung in deren individuellen `.env` / `config.yaml`-Dateien.
3. **LCARS UI-Integration**: Einbettung einer stilkonformen LCARS-Tabelle "9ROUTER INSTANZEN / VERURSACHER TOKEN-VERBRAUCH" in `#section-ai-info`.
4. **Dynamisches Polling**: Nahtloses Live-Update der Instanzen-Tabelle im bestehenden Telemetrie-Zyklus ohne DOM-Flackern (Dirty-Checking).

---

## 2. System- & Datenfluss-Architektur

```mermaid
flowchart TD
    subgraph Agents["Autonome Agenten & Bots"]
        Hermes["Hermes (Default)\nsk-a83...be05"]
        Bud["Bud (Telegram)\nsk-bud..."]
        Terence["Terence (Telegram)\nsk-ter..."]
        Jennifer["Jennifer (Hermes Profile)\nsk-jen..."]
    end

    subgraph Router["9Router AI Gateway (Port 20128)"]
        Proxy["Proxy Endpoint /v1/chat/completions"]
        KeyAuth["API-Key Validierung & Zuordnung"]
        DBWriter["SQLite Writer"]
    end

    subgraph Storage["Persistenz (~/.9router/db/data.sqlite)"]
        TblKeys[("apiKeys\n(id, key, name, machineId, isActive)")]
        TblDaily[("usageDaily\n(dateKey, data -> byApiKey)")]
        TblHistory[("usageHistory\n(id, timestamp, apiKey, model, tokens...)")]
    end

    subgraph Dashboard["agydashboard (Port 5000)"]
        Backend["app.py: get_9router_stats()\n• Query apiKeys (Key -> Name)\n• Aggregation aus usageDaily.byApiKey\n• Erstellung by_instance Liste"]
        Template["Template #section-ai-info\n• LCARS Instanzen-Tabelle"]
        FrontendJS["renderNineRouterStats(nrData)\n• Dirty-Checking Fingerprint\n• Dynamisches DOM-Update"]
    end

    Hermes & Bud & Terence & Jennifer -->|HTTP Request mit individuellem API-Key| Proxy
    Proxy --> KeyAuth
    KeyAuth --> DBWriter
    DBWriter --> TblDaily
    DBWriter --> TblHistory

    TblKeys & TblDaily & TblHistory -->|sqlite3 (mode=ro)| Backend
    Backend -->|stats.nine_router.by_instance| Template
    Backend -->|JSON /api/stats| FrontendJS
    FrontendJS -->|Live DOM Update| Template
```

---

## 3. Datenmodell & Aggregationslogik in `get_9router_stats()` (`app.py` L1529–1790)

### 3.1 SQLite-Tabellenstruktur
In `~/.9router/db/data.sqlite` existieren folgende relevante Schemata:
- **`apiKeys`**:
  `CREATE TABLE apiKeys (id TEXT PRIMARY KEY, key TEXT UNIQUE NOT NULL, name TEXT, machineId TEXT, isActive INTEGER DEFAULT 1, createdAt TEXT NOT NULL);`
- **`usageDaily`**:
  `CREATE TABLE usageDaily (dateKey TEXT PRIMARY KEY, data TEXT NOT NULL);`
  Im JSON-Feld `data` existiert das Objekt `byApiKey`. Jedes Element ist geschlüsselt nach `<apiKey>|<rawModel>|<provider>` und enthält:
  ```json
  {
    "apiKey": "sk-a83b72936d0528ea-bhpytf-49c7be05",
    "rawModel": "gemini-3.8-flash-high",
    "provider": "antigravity",
    "requests": 139,
    "promptTokens": 385579,
    "completionTokens": 7970,
    "cachedTokens": 0,
    "cost": 2.693271
  }
  ```

### 3.2 Implementierungsschritte in Python

1. **Mapping von API-Keys zu Namen laden**:
   ```python
   c.execute("SELECT key, name, isActive FROM apiKeys")
   api_key_meta = {}
   for row in c.fetchall():
       k, name, is_act = row
       api_key_meta[k] = {
           "name": name or "Unbenannter Key",
           "is_active": bool(is_act)
       }
   ```

2. **Aggregation aus `usageDaily.data.byApiKey`**:
   Für jeden Tag in `usageDaily` wird das JSON-Objekt `byApiKey` durchlaufen. Die Kennzahlen werden pro `raw_key` summiert:
   - `requests`
   - `prompt_tokens`
   - `completion_tokens`
   - `cached_tokens`
   - `cost`

3. **Vollständige Instanzen-Liste (`by_instance`) aufbauen**:
   - Auch Keys aus `apiKeys`, die bisher noch keine Anfragen gesendet haben (0 Requests), werden initialisiert, damit neu angelegte Bots sofort sichtbar sind.
   - Keys, die in `byApiKey` existieren, aber nicht mehr in `apiKeys` (z.B. gelöschte Keys), erhalten einen Fallback-Namen (`"Gelöschter Key"` oder `"Unbekannt"`).

4. **Metriken & Prozentanteile berechnen**:
   ```python
   by_instance = []
   for k, stats in aggregated_by_key.items():
       total_tok = stats["prompt_tokens"] + stats["completion_tokens"]
       pct = round((total_tok / total_tokens * 100), 1) if total_tokens > 0 else 0.0
       
       # Key-Prefix zur sicheren Anzeige (z.B. sk-a83b...be05)
       prefix = f"{k[:7]}...{k[-4:]}" if len(k) > 14 else k
       
       by_instance.append({
           "key": k,
           "key_prefix": prefix,
           "name": stats["name"],
           "is_active": stats.get("is_active", True),
           "requests": stats["requests"],
           "prompt_tokens": stats["prompt_tokens"],
           "completion_tokens": stats["completion_tokens"],
           "cached_tokens": stats["cached_tokens"],
           "total_tokens": total_tok,
           "total_formatted": fmt_num(total_tok),
           "prompt_formatted": fmt_num(stats["prompt_tokens"]),
           "completion_formatted": fmt_num(stats["completion_tokens"]),
           "cached_formatted": fmt_num(stats["cached_tokens"]),
           "cost": round(stats["cost"], 6),
           "cost_formatted": f"${stats['cost']:.4f}",
           "percent": pct,
           "percent_formatted": f"{pct:.1f}%"
       })

   # Sortierung absteigend nach total_tokens, sekundär cost
   by_instance.sort(key=lambda x: (x["total_tokens"], x["cost"]), reverse=True)
   ```

5. **Erweiterung von `default_res` und `res`**:
   - `default_res["by_instance"] = []`
   - `res["by_instance"] = by_instance` (sowie Alias `res["by_api_key"] = by_instance` zur Abwärtskompatibilität).

---

## 4. LCARS UI-Integration im Template (`app.py` L5531–5791)

### 4.1 Positionierung
Die neue LCARS-Kachel wird in `#section-ai-info` direkt unter den Hauptkacheln (nach Zeile 5605 bzw. vor den externen KI-Diensten in Zeile 5608) platziert.

### 4.2 HTML-Struktur der LCARS-Tabelle

```html
<!-- 9ROUTER INSTANZEN / VERURSACHER TOKEN-VERBRAUCH -->
<div class="lcars-card" style="margin-top:1.25rem; width:100%; min-width:0; overflow-x:auto;">
  <div class="card-head" style="margin-bottom:0.75rem; justify-content:space-between; flex-wrap:wrap; gap:0.5rem;">
    <div style="display:flex; align-items:center; gap:0.5rem;">
      <span class="card-head-title" style="color:var(--c-primary); font-size:1.1rem;">
        9ROUTER INSTANZEN / VERURSACHER TOKEN-VERBRAUCH
      </span>
      <span class="card-head-icon">🤖</span>
    </div>
    <div style="display:flex; align-items:center; gap:0.5rem;">
      <span class="badge-status badge-online">ODN AGENTEN-AUFSCHLÜSSELUNG</span>
    </div>
  </div>

  <table class="data-table" style="width:100%; border-collapse:collapse; font-size:0.85rem;">
    <thead>
      <tr style="border-bottom:2px solid var(--c-primary); text-align:left; color:var(--c-gold); font-size:0.8rem; letter-spacing:0.05em;">
        <th style="padding:0.6rem 0.5rem;">INSTANZ / AGENT</th>
        <th style="padding:0.6rem 0.5rem;">API-KEY</th>
        <th style="padding:0.6rem 0.5rem; text-align:right;">REQUESTS</th>
        <th style="padding:0.6rem 0.5rem; text-align:right;">PROMPT</th>
        <th style="padding:0.6rem 0.5rem; text-align:right;">COMPLETION</th>
        <th style="padding:0.6rem 0.5rem; text-align:right; color:var(--c-blue);">CACHED</th>
        <th style="padding:0.6rem 0.5rem; text-align:right; color:var(--c-primary); font-weight:700;">GESAMT</th>
        <th style="padding:0.6rem 0.5rem; text-align:right; color:var(--c-gold);">KOSTEN</th>
        <th style="padding:0.6rem 0.5rem; width:130px; text-align:center;">ANTEIL</th>
      </tr>
    </thead>
    <tbody id="nineRouterInstancesTableBody">
      {% if stats.nine_router and stats.nine_router.by_instance %}
        {% for inst in stats.nine_router.by_instance %}
        <tr style="border-bottom:1px solid rgba(255,255,255,0.08); font-family:var(--mono-family);">
          <td style="padding:0.55rem 0.5rem; font-weight:700; color:var(--c-primary);">
            <span style="display:inline-block; width:8px; height:8px; border-radius:50%; background:{% if inst.is_active %}#00e676{% else %}#ff5252{% endif %}; margin-right:6px;"></span>
            {{ inst.name }}
          </td>
          <td style="padding:0.55rem 0.5rem; color:#aaa; font-size:0.8rem;" title="{{ inst.key }}">{{ inst.key_prefix }}</td>
          <td style="padding:0.55rem 0.5rem; text-align:right;">{{ inst.requests|number_format }}</td>
          <td style="padding:0.55rem 0.5rem; text-align:right;">{{ inst.prompt_formatted }}</td>
          <td style="padding:0.55rem 0.5rem; text-align:right;">{{ inst.completion_formatted }}</td>
          <td style="padding:0.55rem 0.5rem; text-align:right; color:var(--c-blue);">{{ inst.cached_formatted }}</td>
          <td style="padding:0.55rem 0.5rem; text-align:right; font-weight:700; color:var(--c-primary);">{{ inst.total_formatted }}</td>
          <td style="padding:0.55rem 0.5rem; text-align:right; color:var(--c-gold);">{{ inst.cost_formatted }}</td>
          <td style="padding:0.55rem 0.5rem; text-align:center;">
            <div style="display:flex; align-items:center; gap:6px;">
              <div style="flex:1; background:rgba(255,255,255,0.1); height:6px; border-radius:3px; overflow:hidden;">
                <div style="width:{{ inst.percent }}%; background:var(--c-primary); height:100%;"></div>
              </div>
              <span style="font-size:0.75rem; min-width:38px; text-align:right;">{{ inst.percent_formatted }}</span>
            </div>
          </td>
        </tr>
        {% endfor %}
      {% else %}
        <tr><td colspan="9" style="padding:1rem; text-align:center; color:#888;">Keine Instanzen-Daten erfasst.</td></tr>
      {% endif %}
    </tbody>
  </table>
</div>
```

---

## 5. Client-seitiges JavaScript (`renderNineRouterStats()`, L11547–11685)

### 5.1 Implementierung & Dirty-Checking
Im Client-Script wird `renderNineRouterStats(nrData)` erweitert. Um unnötiges Neu-Rendern bei jedem 3-Sekunden-Polling zu verhindern, wird ein String-Fingerprint (`lastNrInstancesFingerprint`) genutzt:

```javascript
// Variable im oberen Skriptbereich definieren:
let lastNrInstancesFingerprint = '';

// Innerhalb von renderNineRouterStats(nrData):
const instTbody = document.getElementById('nineRouterInstancesTableBody');
if (instTbody && nrData.by_instance) {
  const instFp = nrData.by_instance.map(i => `${i.key_prefix}:${i.requests}:${i.total_tokens}:${i.cost}`).join('|');
  if (instFp !== lastNrInstancesFingerprint) {
    lastNrInstancesFingerprint = instFp;
    if (nrData.by_instance.length === 0) {
      instTbody.innerHTML = '<tr><td colspan="9" style="padding:1rem; text-align:center; color:#888;">Keine Instanzen-Daten erfasst.</td></tr>';
    } else {
      let iHtml = '';
      nrData.by_instance.forEach(inst => {
        const dotColor = inst.is_active ? '#00e676' : '#ff5252';
        iHtml += `
          <tr style="border-bottom:1px solid rgba(255,255,255,0.08); font-family:var(--mono-family);">
            <td style="padding:0.55rem 0.5rem; font-weight:700; color:var(--c-primary);">
              <span style="display:inline-block; width:8px; height:8px; border-radius:50%; background:${dotColor}; margin-right:6px;"></span>
              ${escapeHtml(inst.name)}
            </td>
            <td style="padding:0.55rem 0.5rem; color:#aaa; font-size:0.8rem;" title="${escapeHtml(inst.key)}">${escapeHtml(inst.key_prefix)}</td>
            <td style="padding:0.55rem 0.5rem; text-align:right;">${Number(inst.requests || 0).toLocaleString()}</td>
            <td style="padding:0.55rem 0.5rem; text-align:right;">${escapeHtml(inst.prompt_formatted || '0')}</td>
            <td style="padding:0.55rem 0.5rem; text-align:right;">${escapeHtml(inst.completion_formatted || '0')}</td>
            <td style="padding:0.55rem 0.5rem; text-align:right; color:var(--c-blue);">${escapeHtml(inst.cached_formatted || '0')}</td>
            <td style="padding:0.55rem 0.5rem; text-align:right; font-weight:700; color:var(--c-primary);">${escapeHtml(inst.total_formatted || '0')}</td>
            <td style="padding:0.55rem 0.5rem; text-align:right; color:var(--c-gold);">${escapeHtml(inst.cost_formatted || '$0.00')}</td>
            <td style="padding:0.55rem 0.5rem; text-align:center;">
              <div style="display:flex; align-items:center; gap:6px;">
                <div style="flex:1; background:rgba(255,255,255,0.1); height:6px; border-radius:3px; overflow:hidden;">
                  <div style="width:${inst.percent || 0}%; background:var(--c-primary); height:100%;"></div>
                </div>
                <span style="font-size:0.75rem; min-width:38px; text-align:right;">${inst.percent_formatted || '0.0%'}</span>
              </div>
            </td>
          </tr>
        `;
      });
      instTbody.innerHTML = iHtml;
    }
  }
}
```

### 5.2 Wichtige Platzierungsregel
> [!IMPORTANT]
> Sämtliche neuen JavaScript-Funktionen, Event-Handler und Variablen **MÜSSEN zwingend VOR `bootDashboard()` (ca. Zeile 18011 in `app.py`)** platziert werden! Ein Hinzufügen nach `bootDashboard()` führt dazu, dass Funktionen beim Aufruf der Initialisierungs-Routinen noch nicht deklariert sind.

---

## 6. Bot-Konfiguration & Key-Provisionierung (Hermes, Bud, Terence, Jennifer)

### 6.1 Bestehende Situation
- **Hermes**: Nutzt `sk-a83b72936d0528ea-bhpytf-49c7be05` in `/home/cb/.hermes/.env`. Dieser Key ist in `~/.9router/db/data.sqlite` in der Tabelle `apiKeys` bereits als `"Hermes"` benannt.
- **Bud & Terence**: Nutzen bisher dieselbe Umgebungsvariable `OPENAI_API_KEY=sk-a83b72936d0528ea-bhpytf-49c7be05` in ihren `.env`-Dateien.
- **Jennifer**: Läuft als Hermes-Profil unter `/home/cb/.hermes/profiles/jennifer` und benötigt einen eigenen Key.

### 6.2 Key-Erzeugung in 9Router
9Router verwendet für API-Keys das Schema:
`sk-<machineId>-<6_stellige_zufallsfolge>-<8_stelliger_hexcode>` (z.B. `sk-a83b72936d0528ea-bud001-c841e921`).

**Verfahren zur Key-Erstellung:**
1. **Via Web-UI**: In `https://ai.dragonhouse.space` (bzw. `http://localhost:20128`) unter Menü **API Keys** -> **+ Add Key** die Namen vergeben:
   - `Bud`
   - `Terence`
   - `Jennifer`
2. **Via automatisiertes CLI/Python-Skript (direkt in SQLite)**:
   ```bash
   python3 -c "
   import sqlite3, uuid, secrets, datetime

   db = '/home/cb/.9router/db/data.sqlite'
   conn = sqlite3.connect(db)
   c = conn.cursor()
   machine_id = 'a83b72936d0528ea'
   now = datetime.datetime.now(datetime.timezone.utc).isoformat().replace('+00:00', 'Z')

   bots = ['Bud', 'Terence', 'Jennifer']
   for name in bots:
       c.execute('SELECT key FROM apiKeys WHERE name = ?', (name,))
       row = c.fetchone()
       if not row:
           key_id = str(uuid.uuid4())
           rand_part = secrets.token_hex(3)
           rand_suffix = secrets.token_hex(4)
           new_key = f'sk-{machine_id}-{rand_part}-{rand_suffix}'
           c.execute(
               'INSERT INTO apiKeys (id, key, name, machineId, isActive, createdAt) VALUES (?, ?, ?, ?, 1, ?)',
               (key_id, new_key, name, machine_id, now)
           )
           print(f'Created key for {name}: {new_key}')
       else:
           print(f'Key for {name} already exists: {row[0]}')
   conn.commit()
   conn.close()
   "
   ```

### 6.3 Zuweisungs-Matrix für `.env` und `config.yaml`

| Instanz / Bot | Konfigurationsdatei | Parameter | Wert |
|---|---|---|---|
| **Hermes (Default)** | `/home/cb/.hermes/.env` | `OPENAI_API_KEY` | `sk-a83b72936d0528ea-bhpytf-49c7be05` *(bleibt unverändert)* |
| **Bud** | `/home/cb/bots/bud/data/.env` | `OPENAI_API_KEY` | Neuer Key (z.B. `sk-a83b72936d0528ea-bud...`) |
| **Terence** | `/home/cb/bots/terence/data/.env` | `OPENAI_API_KEY` | Neuer Key (z.B. `sk-a83b72936d0528ea-ter...`) |
| **Jennifer** | `/home/cb/.hermes/profiles/jennifer/.env` | `OPENAI_API_KEY` | Neuer Key (z.B. `sk-a83b72936d0528ea-jen...`) |

*(Hinweis: In den zugehörigen `config.yaml`-Dateien verweist `api_key: ${OPENAI_API_KEY}` dynamisch auf diese Variablen).*

### 6.4 Service-Neustarts nach Key-Aktualisierung
Nach dem Eintragen der Keys werden die Bot-Gateways neu geladen:
```bash
# Jennifer Service neu starten
systemctl --user restart hermes-gateway-jennifer.service

# Bud & Terence (sofern als User-Services oder Screen/PM2 verwaltet)
# Beispiel:
kill $(cat /home/cb/bots/bud/data/gateway.pid 2>/dev/null) 2>/dev/null || true
kill $(cat /home/cb/bots/terence/data/gateway.pid 2>/dev/null) 2>/dev/null || true
```

---

## 7. Risiken, Edge-Cases & Absicherungsmaßnahmen

1. **SQLite Concurrency & Locks**:
   - Die Datei `~/.9router/db/data.sqlite` wird aktiv von 9Router beschrieben.
   - **Absicherung**: Verbindung strictly mit `file:{db_path}?mode=ro` (Read-Only URI) und kurzem Timeout (`timeout=2`) öffnen.
2. **Leere oder unbenannte Keys**:
   - Falls Anfragen ohne Key oder mit einem unbekannten Key eintreffen:
   - **Absicherung**: `raw_key = item.get("apiKey") or "unauthenticated"`. Falls kein Eintrag in `apiKeys` existiert, Anzeige von `Unbekannter Key (${prefix})`.
3. **Division durch 0 bei Prozentwerten**:
   - Falls 9Router frisch installiert ist oder 0 Token verzeichnet wurden:
   - **Absicherung**: `pct = round((total_tok / total_tokens * 100), 1) if total_tokens > 0 else 0.0`.
4. **DOM-Flackern & Chart-Synchronisation**:
   - Polling erfolgt client-seitig alle 3 bis 5 Sekunden.
   - **Absicherung**: String-Fingerprinting verhindert das Neuschreiben des DOMs (`innerHTML`), wenn sich keine Werte geändert haben.
5. **Reihenfolge der Deklarationen im JavaScript**:
   - **Absicherung**: Striktes Einhalten der Regel: Alle neuen Rendering-Funktionen vor `bootDashboard()`.

---

## 8. Detaillierter Umsetzungs- & Verifikationsplan

### Phase 1: Key-Erzeugung & Bot-Konfiguration
1. Erzeugen der 3 separaten Keys für Bud, Terence und Jennifer in `~/.9router/db/data.sqlite`.
2. Hinterlegen der Keys in den jeweiligen `.env`-Dateien (`/home/cb/bots/bud/data/.env`, `/home/cb/bots/terence/data/.env`, `/home/cb/.hermes/profiles/jennifer/.env`).
3. Neustart der Bot-Prozesse.

### Phase 2: Backend-Erweiterung (`app.py`)
1. Anpassen von `get_9router_stats()` (L1529–1790):
   - `SELECT key, name, isActive FROM apiKeys` einbinden.
   - Iteration über `byApiKey` in `usageDaily`.
   - Generieren der Liste `by_instance`.
2. Hinzufügen von `by_instance: []` in `default_res`.
3. Syntaxprüfung via `python3 -m py_compile app.py`.

### Phase 3: Template-Integration (`app.py` L5531–5791)
1. Einfügen der LCARS-Kachel `9ROUTER INSTANZEN / VERURSACHER TOKEN-VERBRAUCH` in `#section-ai-info` nach Zeile 5605.
2. Jinja2 SSR-Schleife für flackerfreies Initial-Rendering implementieren.

### Phase 4: Frontend-JavaScript (`app.py` L11547–11685)
1. Ergänzen von `renderNineRouterStats(nrData)` um das Rendering von `nineRouterInstancesTableBody`.
2. Validieren, dass der Code vor Zeile 18011 (`bootDashboard()`) liegt.

### Phase 5: Verifikation & Systemtests
1. **Python-Kompilierung**:
   ```bash
   python3 -m py_compile /home/cb/Projects/agydashboard/app.py
   ```
2. **Backend-Testaufruf**:
   ```bash
   python3 -c "from app import get_9router_stats; s = get_9router_stats(0); import json; print(json.dumps(s.get('by_instance', []), indent=2))"
   ```
   *Erwartung*: JSON-Array mit allen Keys (Hermes, Bud, Terence, Jennifer) inklusive formatierten Werten.
3. **Dashboard-Neustart & Log-Check**:
   ```bash
   systemctl --user restart agydashboard.service
   systemctl --user status agydashboard.service
   ```
4. **Browser-Test**:
   - Aufruf von `https://dash.dragonhouse.space` (bzw. `http://localhost:5000`).
   - Navigieren zu `KI-INFO`.
   - Sichtprüfung der neuen Kachel "9ROUTER INSTANZEN / VERURSACHER TOKEN-VERBRAUCH".
   - Prüfen, ob nach Test-Prompts an Bud oder Terence die Token und Kosten exakt der jeweiligen Instanz gutgeschrieben werden.



---

## Umsetzung HAUS-1

### Geänderte & neu angelegte Dateien
- `permissions_service.py`: Sektion `house` in `VALID_SECTIONS`, `SECTION_PARENT` (`personal`), `SECTION_CHILDREN["personal"]` und `DASHBOARD_CATEGORIES` ergänzt (nicht in `DEFAULT_LOCKED_SECTIONS`).
- `house_routes.py` (neu): `register_house_routes(app, ha_service, is_section_authorized)` mit deterministischer HA-Geräte-Gruppierung inkl. Stem-Normalisierung (`_belegung`, `_temperatur`, `_batterie`, Duplikat-Suffixe), Sonder-Marker `solar`, deterministischem Raum-Raster-Auto-Layout (0,35 m Innenabstand) und atomarer Persistenz in `data/house_map_state.json`.
- `app.py`: `ASSET_VERSION` von `"4"` auf `"5"` erhöht und `register_house_routes(app, ha_service, _is_section_authorized)` direkt nach `register_heating_routes` registriert.
- `templates/index.html`: `static/css/house.css?v={{ asset_version }}` eingebunden, Nav-Pill `#btn-cat-house` in `#personal-subpillar` ergänzt sowie neue `<section class="lcars-section" id="section-house">` (Header, Ebenen-Toolbar, 2D-SVG-Planfläche `#houseSvg2d`, Rauminfo, Gerätesuche, zugewiesene & nicht zugewiesene Listen) vor `</main>` eingefügt.
- `static/js/lcars_dashboard.js`: `CATEGORY_NAMES`, `switchCategory`, `personalCategories`, `personalSubSections`, `priorityOrder` und `visibilitychange`-Hook erweitert; alle `house*`-Variablen und eigenständigen Funktionen (`loadHouseData`, `renderHouseSvg`, `renderHouseList`, `handleHouseAssign`, `selectHouseLevel`, `setHouseEditMode`, Drag-&-Drop-Pointer-Handling, 30-s-Polling) sauber vor `bootDashboard()` ergänzt.
- `static/css/house.css` (neu): Responsive Grid-Layout (`.house-workspace`), SVG-Styling für Räume/Treppenschraffur/Fenster/Eingang/Kompass/Marker/Edit-Modus, Kind-Farbvariablen, kompakte Listen-Zeilen, Chips und kontrastreiche Selects/Inputs für `classic` und `vision-glass`.

### Neue Endpunkte
- `GET /api/house/plan` – liefert `data/floorplan.json` (200 / 403 / 500).
- `GET /api/house/rooms` – liefert flache Raumliste inkl. `level`, `rect`, `area`, `kind`, `assignable`, `color`.
- `GET /api/house/devices` – liefert gruppierte Live-HA-Geräte inkl. `solar`, Positionen/Auto-Layout, `values`, `battery` und `counts` (`total`, `assigned`, `unassigned`).
- `POST /api/house/assign` – weist ein Gerät einem zuweisbaren Raum zu (oder entfernt die Zuordnung bei `null`/`""`), löscht `x`/`y` (Auto-Layout greift) und schreibt atomar in `data/house_map_state.json`.
- `POST /api/house/position` – klemmt `x`/`y` auf das Raumrechteck (0,10 m Innenabstand), rundet auf 0,05 m und speichert atomar.

### Verifikation & Testausgaben
1. `python3 -m py_compile app.py house_routes.py permissions_service.py` → `PY_COMPILE_OK` (Exit 0)
2. `node --check static/js/lcars_dashboard.js` → `NODE_CHECK_OK` (Exit 0)
3. `systemctl --user restart agydashboard.service` → `active`, `GET http://127.0.0.1:5000/` → `200`, `GET /static/css/house.css` → `200`
4. `GET /api/house/plan` → `levels: 3`; `GET /api/house/rooms` → `rooms: 17, assignable: 14`
5. `GET /api/house/devices` → `{'assigned': 13, 'total': 44, 'unassigned': 31} 44`, erste 8 IDs: `['esstisch', 'wohnzimmer', 'sensor_5', 'kuche', 'schlafzimmer', 'sensor_6', 'flur_oben', 'cleo']`
6. Ungültige Requests:
   - `POST /api/house/assign` (`device_id="gibtsnicht"`) → `404`
   - `POST /api/house/assign` (`device_id="kuche", room="eg_treppe"`) → `400`
   - `POST /api/house/position` unbekanntes Gerät → `404`, unzugewiesenes Gerät → `400`, nicht-numerisches `x` → `400`
7. Round-Trip `solar` ohne Zustandsänderung:
   - Ausgangswert: `dg_terrasse (2.6, 1.2)`
   - `POST /api/house/assign` `{"device_id":"solar","room":"dg_terrasse"}` → `200` (`x: 2.33, y: 1.28`)
   - `GET /api/house/devices` → `solar` in `dg_terrasse`
   - `POST /api/house/position` `{"device_id":"solar","x":2.6,"y":1.2}` → `200` (`x: 2.6, y: 1.2`)
   - `data/house_map_state.json` weiterhin valides JSON mit `solar: {'room': 'dg_terrasse', 'x': 2.6, 'y': 1.2}`
8. HTML-Checks auf `GET /`: `section-house: 1`, `btn-cat-house: 1`, `house.css: 1`
9. Funktionspositionen in `static/js/lcars_dashboard.js` (alle außerhalb/vor `bootDashboard()`):
   - `13577: async function loadHouseData(force = false)`
   - `13664: function setHouseEditMode(enabled)`
   - `13716: function renderHouseSvg()`
   - `13996: async function handleHouseAssign(deviceId, room)`
   - `14230: function bootDashboard()`

### Offene Punkte
- 3D-Ansicht (Separater Folgeauftrag; Toolbar-Struktur mit `#houseBtn2d` und Arbeitsbereich sind dafür vorbereitet).
- Optionale direkte Geräte-Steuerung (z. B. Licht/Switch schalten per Klick auf Marker) ist nicht Teil von HAUS-1 und kann bei Bedarf ergänzt werden.
- Visuelle End-to-End-Prüfung von Drag-&-Drop im Browser für `classic` und `vision-glass`.

---

## Umsetzung HAUS-2

### Geänderte Dateien
- `templates/index.html`: Importmap für `three` (`/static/js/vendor/three.module.min.js`) und `three/addons/controls/OrbitControls.js` (`/static/js/vendor/OrbitControls.js`) im `<head>` direkt nach `chart.umd.min.js` eingefügt; `#houseBtn3d` neben `#houseBtn2d` (beide mit `onclick="setHouseView(...)"`), `#houseView3d` und Tooltip-Container `#house3dTip` in `#houseMapPane` ergänzt; Badge `#houseUiVersion` auf `UI v2 · 2D/3D` aktualisiert.
- `static/css/house.css`: `.house-map-pane` auf `position: relative` gesetzt; Styling für `.house-view3d`, `.house-view3d canvas`, `.house-3d-tip` (inkl. `strong`, `.house-chip` und Kontrast-Absicherung für `vision-glass`) ergänzt.
- `static/js/lcars_dashboard.js`: Top-Level-State `houseView` und `house3d` bei Zeile ~13415 ergänzt; Three.js-3D-Implementierung vollständig vor `bootDashboard()` integriert (`loadHouseThree`, `setHouseView`, `stopHouse3DRender`, `disposeHouse3D`, `house3dSignature`, `renderHouse3D` sowie Hilfsfunktionen für Raum-/Wand-/Treppen-/Terrassen-/Solar-Geometrien, Canvas-Label-Sprites, Raycasting-Hover-Tooltip per DOM/`textContent`, Klick-Auswahl mit `#houseRoomInfo`-Gerätedetails und Listen-Scroll, Resize-Observer/Retry und WebGL-Fallback); Integration in `switchCategory`, `loadHouseData`, `selectHouseLevel` und `setHouseEditMode`.
- `app.py`: `ASSET_VERSION` von `"5"` auf `"6"` erhöht (Cache-Busting).

### Neue Funktionen (alle vor `bootDashboard()` in `static/js/lcars_dashboard.js`)
- `14552: async function loadHouseThree()`
- `14566: function stopHouse3DRender()`
- `14577: function disposeHouse3D()`
- `14608: function house3dSignature()`
- `14624: async function setHouseView(mode)`
- `14659: async function renderHouse3D(retryAttempt = 0)`
- `15006: function bootDashboard()`

### Verifikation & Testausgaben
1. `python3 -m py_compile app.py house_routes.py permissions_service.py` → `PY_COMPILE_OK` (Exit 0)
   `node --check static/js/lcars_dashboard.js` → `NODE_CHECK_OK` (Exit 0)
2. `systemctl --user restart agydashboard.service` → `active`
   `GET http://127.0.0.1:5000/` → HTTP `200`
3. HTML & Vendor-Checks auf `http://127.0.0.1:5000/`:
   - `grep -c 'type="importmap"'` → `1`
   - `grep -c 'houseView3d'` → `1`
   - `grep -c 'houseBtn3d'` → `1`
   - `GET /static/js/vendor/three.module.min.js` → HTTP `200`
   - `GET /static/js/vendor/three.core.min.js` → HTTP `200`
   - `GET /static/js/vendor/OrbitControls.js` → HTTP `200`
   - Asset-Version & Badge: `house.css?v=6`, `UI v2 · 2D/3D`
4. Funktionspositionen (`grep -n`): alle 5 3D-Kernfunktionen (Zeilen 14552–14659) liegen vor `bootDashboard()` (Zeile 15006).
5. Regressionstest `/api/house/assign` & `/api/house/devices`:
   - `POST /api/house/assign` `{"device_id":"solar","room":"dg_terrasse"}` → HTTP `200` (`{"device_id":"solar","ok":true,"room":"dg_terrasse","x":2.33,"y":1.28}`)
   - `GET /api/house/devices` → `solar` hat `room=dg_terrasse` (`2.33, 1.28`)
   - Gespeicherte Solar-Position danach per `POST /api/house/position` wieder auf `(2.6, 1.2)` (HTTP `200`) zurückgestellt.

### Offene Punkte
- Visuelle End-to-End-Prüfung der 3D-Szene (OrbitControls, Hover-Tooltip, Klick-Highlighting, Ebenenwechsel EG/OG/DG und Solar-Ausrichtung SSW) im Browser für `classic` und `vision-glass`.
- Optionale direkte Geräte-Steuerung aus der 2D-/3D-Ansicht heraus (nicht Teil von HAUS-2).

---

## Umsetzung HAUS-3A

### Vermessung & Datenmodell (`data/floorplan.json`, Schema 2)
- **Grundlage**: Originalfotos `data/floorplans_src/{eg,og,dg}.jpg` (Maßstabsbalken 0–2 m + Wohnflächentabelle) und kontrastverstärkte Grundriss-Zuschnitte `data/floorplans_src/{eg,og,dg}_plan_bw.jpg`.
- **Einheitliches Haus-Koordinatensystem**: Ursprung links oben an `outline`, `x` nach rechts, `y` nach unten, Plan-oben = SSW (`202,5°`).
  - `footprint`: `width = 4.67 m` (Außenbreite über alle drei Ebenen), `depth = 11.06 m` (aus den Maßketten abgeleitet: EG `6,85 + 0,24 + 3,535 = 10,625 m` und OG `3,075 + 0,15 + 2,93 + 0,15 + 1,67 + 0,10 + 2,55 = 10,625 m` lichte Tiefe zzgl. 2× `0,22 m` Außenwand).
  - `walls`: `{"outer": 0.22, "inner": 0.10}` (15-cm- und 24-cm-Innenwände laut Plan durch entsprechende Polygon-Abstände abgebildet).
  - `dg` `outline`: endet bei `y = 10,07 m` an der gedämmten Kniestockwand (unbeheizter roter Dachstreifen unten entfällt); Dachterrasse oben innerhalb `outline`.
- **Maßstab (`px_per_m` in `*_plan_bw.jpg`) & Elemente je Ebene**:
  - **EG (`eg_plan_bw.jpg`)**: `184.2 px/m` — 6 Räume (`eg_wohnen`, `eg_ab`, `eg_diele`, `eg_wc`, `eg_technik`, `eg_kuche`), 3 Türen (`d_eg_eingang`, `d_eg_wohnen`, `d_eg_wc`; Durchgang Wohnen–Küche im Plan offen ohne Türblatt), 4 Fenster (`w_eg_wohnen_top` bodentief, `w_eg_wohnen_right`, `w_eg_wc_bottom`, `w_eg_kuche_bottom`), 1 Treppe (`s_eg` in `eg_diele`, 10 Stufen, aufwärts).
  - **OG (`og_plan_bw.jpg`)**: `178.6 px/m` — 5 Räume (`og_eltern`, `og_flur`, `og_bad`, `og_hwr` inkl. rechtem Schacht-Ausschnitt, `og_kind`), 4 Türen (`d_og_eltern`, `d_og_bad`, `d_og_hwr`, `d_og_kind`), 3 Fenster (`w_og_eltern_top`, `w_og_bad_right`, `w_og_kind_bottom`), 1 Treppe (`s_og` in `og_flur`, 15 Stufen, aufwärts).
  - **DG (`dg_plan_bw.jpg`)**: `192.5 px/m` — 4 Räume (`dg_terrasse` mit `area_note: "5,97 m² (1/2 angerechnet)"`, `dg_studio` L-förmig inkl. linkem 2,17-m-Bereich, `dg_keller` rechts 2,40 m laut Plan, `dg_technik` `HZG · SP` an der rechten Wand ausgeklinkt), 2 Türen (`d_dg_terrasse`, `d_dg_keller`), 2 Fenster (`w_dg_studio_terrace` bodentief in der Terrassenfassade, `w_dg_studio_right`), 1 Treppe (`s_dg` in `dg_studio`, 8 Stufen, abwärts).
- **Flächenvergleich Polygon vs. Broschürentabelle** (alle 13 Wohnflächen-Räume innerhalb ±15 %):
  - EG: `eg_wohnen` 25,68 vs. 28,68 m² (-10,5 %), `eg_ab` 1,50 vs. 1,50 m² (+0,1 %), `eg_diele` 7,09 vs. 6,57 m² (+7,9 %), `eg_wc` 1,64 vs. 1,60 m² (+2,4 %), `eg_kuche` 6,25 vs. 7,15 m² (-12,6 %).
  - OG: `og_eltern` 12,99 vs. 14,36 m² (-9,6 %), `og_flur` 8,55 vs. 7,52 m² (+13,7 %; Broschüre zieht Treppenöffnung nach WoFlV ab, Polygon schließt `s_og` ein), `og_bad` 6,83 vs. 7,03 m² (-2,9 %), `og_hwr` 3,56 vs. 3,70 m² (-3,8 %), `og_kind` 10,79 vs. 11,91 m² (-9,4 %).
  - DG: `dg_terrasse` 10,83 vs. 11,94 m² (-9,3 %), `dg_studio` 22,04 vs. 20,68 m² (+6,6 %), `dg_keller` 5,09 vs. 5,73 m² (-11,2 %).
  - Pseudo-Treppenräume (`eg_treppe`, `dg_treppe`) entfernt.

### Geänderte & neu angelegte Dateien
- `data/floorplan.json`: komplett auf Schema 2 mit vermessenen Polygonen, `bbox`, `outline`, `walls`, `doors`, `windows`, `stairs` und `trace` umgestellt.
- `tools/validate_floorplan.py` (neu): Stdlib-Validator für alle 6 Prüfregeln (Inklusion in `outline`, Überlappungsfreiheit, Flächenabweichung ≤ 15 %, Tür-/Fenster-/Treppen-Geometrie, Mindestanzahlen, Pflicht-IDs).
- `house_routes.py`: `/api/house/rooms` liefert `polygon` und `bbox` (statt `rect`); polygonbasiertes Auto-Layout (`_compute_room_auto_positions` + `_pull_point_into_polygon`) und Punkt-in-Polygon-Positionierung mit binärer Suche Richtung Schwerpunkt (0,10 m Randabstand, 0,05-m-Raster) in `POST /api/house/position`.
- `static/js/lcars_dashboard.js`: 2D-Renderer `renderHouseSvg()` (vor `bootDashboard()`, 3D-Code unberührt) auf `<polygon>`-Räume, sichtbare Außen-/Innenwände (`house-wall-outline`, `house-wall-inner`, `house-wall-fill`), Türen mit Wandlücke/Blatt/Viertelkreis-Schwenkbogen, Doppel-Cyan-Fenster, Treppen mit Tritten/Pfeil/`AUF`/`AB`, Flächenschwerpunkt-Labels, `.house-lamp`-Leuchtenindikator für `kind === "light"` sowie Polygon-Hit-Test/Clamping beim Edit-Drag umgestellt.
- `static/css/house.css`: Regeln für `.house-wall-outline`, `.house-wall-inner`, `.house-wall-fill`, `.house-room-underlay`, `.house-room-poly`, `.house-door`, `.house-door-gap`, `.house-door-leaf`, `.house-door-arc`, `.house-window`, `.house-window-gap`, `.house-window-glass`, `.house-stair-tread`, `.house-stair-arrow`, `.house-stair-label` und `.house-lamp` (inkl. Vision-Glass-Overrides).
- `app.py`: `ASSET_VERSION` von `"8"` auf `"9"` erhöht.

### Verifikation & Testausgaben
1. `python3 -m py_compile app.py house_routes.py permissions_service.py` → `PY_COMPILE_OK` (Exit 0)
   `node --check static/js/lcars_dashboard.js` → `NODE_CHECK_OK` (Exit 0)
   `python3 tools/validate_floorplan.py` → `OK 3 Ebenen, 15 Räume, 9 Türen, 9 Fenster, 3 Treppen` (Exit 0)
2. `systemctl --user restart agydashboard.service` → `active`, `GET /` → HTTP `200`, `GET /api/house/plan` → `2 3 15 9 9 3`
3. `GET /api/house/devices` → `counts: {'assigned': 14, 'total': 38, 'unassigned': 24}` (alle 14 zugeordneten Geräte liegen innerhalb ihres Raum-Polygons; `GET /api/house/rooms` liefert 15 Räume ohne `eg_treppe`/`dg_treppe`)
4. Round-Trip: `POST /api/house/position` (`solar` `2.6, 1.2`) → `200`; `POST /api/house/assign` (`solar` → `dg_studio`) → `200`; Clamp-Test außerhalb L-Polygon `(3.5, 8.5)` → `200` `(2.65, 6.9)` innerhalb `dg_studio`; Rückzuordnung auf `dg_terrasse` + Position `(2.6, 1.2)` → `200`; Endzustand `solar = {'room': 'dg_terrasse', 'x': 2.6, 'y': 1.2}`.
5. HTML-Check: `grep -c 'houseSvg2d'` = `1`, Asset-Version `house.css?v=9`.
6. Funktionspositionen: `13900: function renderHouseSvg()`, `15390: function bootDashboard()` (einmalig, `renderHouseSvg` vor `bootDashboard`).


---

## Umsetzung HAUS-3B

### Blender-3D-Generator & GLB-Modell
- `tools/build_house_glb.py` (neu): Blender-5.3-Python-Script (nur `bpy`, `bmesh`, `mathutils`, `json`, `sys`, `os`, `math`, `struct`), das `data/floorplan.json` (Schema 2) in ein Y-up-GLB (`static/models/house.glb`) überführt:
  - Koordinaten: Plan `(x, y)` → Blender `(x, -y, z)` in Metern; bei GLB-Export (`export_yup=True`) entspricht dies Three.js `(plan_x, höhe, plan_y)`.
  - Ebenen-Stapel in Z: `EG` `0.00 m`, `OG` `2.85 m`, `DG` `5.70 m` (`z_off += wall_height + 0.25`), organisiert in Kollektionen `House` → `EG`, `OG`, `DG`.
  - Wände (`<PRÄFIX>_walls`): Extrudierte `outline` abzüglich aller Raum-Prismen (inkl. Außenwand-Freischnitt an der offenen Dachterrasse und triangulierter nicht-konvexer Polygone wie `eg_wohnen`, `eg_diele`, `og_hwr`, `dg_studio`, `dg_keller`) sowie zweitem Boolean-Difference (`EXACT` mit Fallback `MANIFOLD`) für alle Tür- und Fensteröffnungen; Material `wall` (`#c3cad6`).
  - Brüstung (`DG_parapet`): 0,85 m hohe, 0,22 m tiefe Parapet-Balken entlang der offenen Außenkanten der Dachterrasse (`dg_terrasse`).
  - Türen (`<PRÄFIX>_door_<id>`): 9 Türblätter (0,045 m dick, 2,0 m hoch, Material `door` `#b98a56`), jeweils 80° um das konfigurierte Scharnier (`hinge`) in den Zielraum (`swing`) geöffnet.
  - Fenster (`<PRÄFIX>_glass_<id>`): 9 Glasscheiben (0,02 m dick, Material `glass` `#a9d6f5`, Alpha `0.30`, `BLEND`, Roughness `0.05`).
  - Böden (`<PRÄFIX>_floor_<room_id>`): 15 Raum-Prismen (Dicke 0,06 m, Oberkante `z_off`, Raumfarben bzw. `floor_outdoor` `#8a6a4a` für `dg_terrasse`).
  - Treppen (`<PRÄFIX>_stairs_<id>`): 3 Stufen-Meshes (`s_eg`, `s_og` aufwärts; `s_dg` spiegelbildlich abwärts innerhalb des Treppenpolygons), Material `stair` (`#7f8ea3`).
  - Integrierte Selbstprüfung (GLB-Magic, Dateigröße 20 KB–5 MB, 3 Ebenen-Präfixe, Node-Zahlen für Wände/Böden/Türen/Glas/Treppen, Non-Zero-Exit bei Fehlern).
- `tools/build_house_glb.sh` (neu, ausführbar): Wrapper zum Aufruf von `/usr/bin/blender -b --factory-startup` mit bereinigter Python-Umgebung (`env -u PYTHONPATH -u PYTHONHOME -u VIRTUAL_ENV PATH=/usr/bin:/bin`).
- `static/models/house.glb` (neu): Generiertes 3D-Modell (107.932 Bytes / 105,4 KB, 40 GLB-Nodes, 1.806 Dreiecke).

### Frontend- & Backend-Anpassungen
- `templates/index.html`: Importmap um `"three/addons/": "/static/js/vendor/addons/"` erweitert (für `GLTFLoader.js` und relatives `../utils/BufferGeometryUtils.js`).
- `app.py`: `ASSET_VERSION` von `"9"` auf `"10"` erhöht; `/static/models/house.glb` wird direkt über Flasks Static-Handler mit `Content-Type: model/gltf-binary` ausgeliefert.
- `static/js/lcars_dashboard.js` (alle Funktionen eigenständig vor `bootDashboard()`):
  - `loadHouseThree()` lädt zusätzlich `three/addons/loaders/GLTFLoader.js` in `house3d.GLTFLoader`.
  - `_house3dLoadGLB()` lädt `/static/models/house.glb` einmalig mit geteiltem `house3d.glbLoading`-Promise und cached `house3d.glbRoot`; bei Ladefehler Status `3D-MODELL FEHLT` (2D bleibt bedienbar).
  - `renderHouse3D()` entfernt den alten prozeduralen Raum-/Wand-/Boden-/Treppenbau, schaltet Sichtbarkeit im GLB je Ebene über Präfix `EG_`/`OG_`/`DG_` (Container bleiben sichtbar), berechnet die Bounding-Box gezielt über sichtbare Meshes (`levelBaseY = box.min.y + 0.06`), positioniert die Kamera von der Terrassen-/SSW-Seite nur bei Ebenen-/Größenwechsel (`camKey = houseLevel + ':' + Math.round(radius * 100)`), hebt Marker, Raum-Labels und die Solar-Anlage auf `levelBaseY` an und beschränkt Raycasting auf `house3d.markerRoot`.
  - Beleuchtung: Für jedes Gerät mit `kind === 'light'` wird eine Deckenleuchte (Zylinder r=0,14, h=0,04 bei `levelBaseY + wallHeight - 0.06`, `#d9b26a`, emissive `#ffd28a`, Intensität `1.6` an / `0.12` aus) erzeugt; bis zu maximal 4 aktive Lichter pro Ebene erhalten zusätzlich ein warmes `THREE.PointLight(0xffd08a, 5.0, 5.5, 2.0)`. Das 💡-Symbol bleibt im Marker-Label erhalten.
  - `disposeHouse3D()` gibt nur Overlay-Geometrien/-Materialien/-Texturen frei und löst `glbRoot` aus der Szene, ohne den GLB-Cache zu zerstören.

### Verifikation & Testausgaben
1. `bash tools/build_house_glb.sh` → Exit `0`:
   `[build_house_glb] OK: 3 Ebenen (EG,OG,DG), 40 Objekte (40 GLB-Nodes), 1806 Dreiecke, Böden=15, Türen=9, Glas=9, Treppen=3, Größe=107932 Bytes (105.4 KB) -> static/models/house.glb`
2. Stdlib-GLB-Parse: `GLB_PARSE_OK magic=glTF ver=2 bytes=107932 nodes=40 floors=15 doors=9 glass=9 stairs=3` (inkl. `EG_walls`, `OG_walls`, `DG_walls`, `DG_parapet`, `DG_floor_dg_terrasse`, `EG_glass_w_eg_wohnen_top`, `EG_door_d_eg_eingang` und je Ebene 1× `_stairs_`).
3. `python3 -m py_compile app.py house_routes.py permissions_service.py` → `PY_COMPILE_OK`; `node --check static/js/lcars_dashboard.js` → `NODE_CHECK_OK`.
4. `systemctl --user restart agydashboard.service` → `active`; `GET /` → `200`; `GET /static/models/house.glb` → `200 model/gltf-binary` (107.932 Bytes); `GLTFLoader.js` & `BufferGeometryUtils.js` → `200`.
5. HTML & Funktionsreihenfolge: `three/addons/` = `1`, `importmap` = `1`, `house.css?v=10`; Positionen in `static/js/lcars_dashboard.js`:
   - `14918: async function loadHouseThree()`
   - `14934: async function _house3dLoadGLB()`
   - `15020: function disposeHouse3D()`
   - `15043: async function setHouseView(mode)`
   - `15078: async function renderHouse3D(retryAttempt = 0)`
   - `15394: function bootDashboard()` (einmalig)
6. Regression & Holdout:
   - `python3 tools/validate_floorplan.py` → `OK 3 Ebenen, 15 Räume, 9 Türen, 9 Fenster, 3 Treppen` (Exit `0`)
   - `python3 ~/.hermes/cache/scratch/test_house_v2_live.py` → `160/160 Checks bestanden` (Exit `0`)
