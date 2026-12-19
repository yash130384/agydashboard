# Optimierungs- & Architektur-Analyse: `agydashboard`

**Stand der Analyse:** 09.12.2026  
**Zielsystem:** Homeserver mit 7,6 GB RAM (starkes Swapping), `agydashboard.service` (Port `5000` + LCARS Auth-Proxy `5050`) + `fitness-daemon.service` + `lcars-kiosk.service` (24/7 Chromium-Kiosk auf `http://127.0.0.1:5000/`).  
**Umfang:** Reine Analyse – es wurden **keine Code-Änderungen** vorgenommen.

---

## Executive Summary (Ist-Zustand & Hauptursachen)

Die Live-Inspektion von `PID 144000` (`agydashboard.service`, Laufzeit ~9 Tage seit 29.11.2026 16:24) sowie der 9-Tage-Journal-Daten (**1.354.452 Logzeilen**) zeigt vier klar dominierende Ursachen für **7h 19min CPU-Zeit**, **88,9 MB Memory + 75,1 MB Swap** (Prozess-HWM 165,7 MB, aktuell ~40 MB RSS + 111,6 MB Swap) und **2,1 GB cgroup Peak-RAM**:

1. **Voice-/WakeWord-Polling-Sturm (Haupt-CPU-Fresser, ~85 % der CPU-Zeit):** `static/js/lcars_dashboard.js` pollt `GET /api/wakeword/status` dauerhaft alle **400–500 ms** ohne Sichtbarkeits- oder Tab-Check – insgesamt **1.153.063 Aufrufe in 9 Tagen**! Jeder einzelne Request spawnt `subprocess.run(["systemctl", "--user", "is-active", "wakeword-service.service"])`, globbt 21 Logdateien und liest mehrere Dateien von Platte, obwohl `WakeWordService` seit dem 01.10. nicht mehr aktiv war.
2. **Unbegrenzte parallele `ffmpeg`-Subprozesse (Hauptursache für 2,1 GB Peak-RAM):** `GET /api/media/thumb` (1.668 Aufrufe) spawnt `ffmpeg -threads 2` ohne Semaphore/Worker-Limit unter Flasks unbegrenztem `app.run(threaded=True)`. Beim Öffnen einer 60-Item-Seite im Media-Browser starten Dutzende `ffmpeg`-Prozesse gleichzeitig in derselben cgroup. Zudem parst `api_media_list` bei jedem Aufruf uncached die **7,8 MB `media_index.json`** (~35–50 MB Python-Objekte).
3. **Aufgeblähtes 3-Sekunden-`/api/stats`-Polling (152.497 Aufrufe = ~15,1 GB JSON in 9 Tagen):** Jede Antwort ist **99 KB** groß (davon 98 % KI-/Scanner-Daten, < 2 KB System-Vitals) und wird in Python mit `gzip level 5` komprimiert. Darin versteckt:
   - **152.497× `yaml.safe_load()`** auf die 398 Zeilen große `~/.cloudflared/config.yml` (bei *jedem* `/api/stats`!)
   - **> 300.000 fehlgeschlagene `vcgencmd`-Aufrufe** (existiert auf x86_64 nicht, Fehler wird nicht gecacht)
   - Alle 30s ein `LIKE '%[jev]...'` Full-Table-Scan über 56.919 Zeilen der **487 MB** `~/.hermes/state.db` (~138 ms)
   - Alle 5s Öffnen aller 13 Hermes-SQLite-DBs (~1 GB gesamt)
   - Alle 60s 4 Full-Table-Scans über 52.060 Zeilen in `data.sqlite` (37 MB, ~310 ms) + 2× `journalctl -n 20000` (bis 40.000 Zeilen, teils Timeouts; Leer-Ergebnisse werden nicht gecacht)
   - Alle 3s kompletter Home-Assistant-State-Fetch (`get_all_states`)
4. **Python Doppel-Import-Bug (`__main__` vs. `app`) & sinnlose Dauerläufer:** Durch `from app import SERVICE_REGISTRY` in `tunnel_manager.py` und `import app` in `scanner_service.py` wird `app.py` beim Start **zweimal komplett ausgeführt**. Dadurch laufen **`MetricsHistoryWorker` und `AlertMonitorWorker` doppelt** (8 statt 6 Threads), die Flask-App inkl. ~120 Routen existiert zweimal, und `DASHBOARD_HTML` (~1 MB) liegt doppelt ungenutzt im RAM. Zusätzlich pollt `EspnScorePoller` alle **35 Sekunden** die ESPN-API (~22.200 Requests in 9 Tagen, 0 UI-Zugriffe) und `fitness-daemon.service` scheitert alle 10 Min mit `UNAUTHENTICATED`.

---

## 1. Vollständige Inventarisierung & Klassifizierung

### Empirische Nutzungsbasis (9-Tage-Journal, 29.11. – 09.12.2026)

| Endpoint / Feature | Aufrufe (9 Tage) | Bewertung |
|---|---:|---|
| `GET /api/wakeword/status` | **1.153.063** | Voice-Altlast (Kiosk-Polling alle 400–500 ms) |
| `GET /api/stats` | **152.497** | Kiosk-Polling alle 3s (Monolith, 99 KB/Resp.) |
| `GET /api/disks` | **26.202** | Kiosk-Polling alle ~30s |
| `GET /` | **4.806** | Größtenteils Selbst-Probes des Scanners (2× alle 5 Min) |
| `GET /api/media/thumb` | **1.668** | Aktive Nutzung (Media-Browser) |
| `GET /api/pulsecast/downloads` | **673** | Aktive Nutzung (PulseCast) |
| `GET /api/media/list`, `/media-browser`, `/api/media/play` | **115** | Aktive Nutzung (Media-Browser) |
| `GET /files`, `/api/files/roots`, `/api/files/list`, `POST /trash` | **104** | Aktive Nutzung (File Explorer) |
| `GET /api/pulsecast/*` (library, status, search, download) | **69** | Aktive Nutzung (PulseCast) |
| Auth (`/api/auth/login`, `/login`, `/api/users*`, `/api/auth/me`) | **92** | Kernfunktion (SSO / Auth-Portal) |
| `GET /api/fitness/*` (`location-track`, `summary`, `trends`) | **36** | Gelegentlich / Page-Load-Init (9× Init + 18× Track) |
| `GET /api/solar/*`, `/api/homeassistant/config`, `/api/cycle/partners`, `/api/chat/models`, `/api/permissions/status` | **je 9** | Exakt die 9 Page-Load-Inits von `index.html`! |
| `GET /api/devteam/stats`, `/api/devteam/tasks` | **je 6** | Sehr selten / Page-Load |
| `GET /api/fantasy*`, `/api/espn/*` | **0** | **Nie genutzt** (trotz 35s-Poller!) |
| `GET /api/knowledge*`, `/api/research*` | **0** | **Nie genutzt** |
| `GET /api/jarvis/*`, `/ws/jarvis`, `/api/gemini-live/ws`, `/api/voice/*`, `/api/cactus/*` | **0** (nur 9× Init `gemini-live/status`) | **Komplett ungenutzt** (Voice) |

*(Hinweis: Zusätzlich ~500+ Bot-Scans pro Woche aus dem Internet auf `/wp-admin`, `/.env`, `/.git/config` über `dash.dragonhouse.space` -> schlagen direkt auf Flask durch.)*

---

### (a) Kernfunktionen (Bleiben, werden aber entschlackt & optimiert)

| Modul / Datei | Rolle | Bewertung / Handlungsbedarf |
|---|---|---|
| `app.py` (Core, Vitals, Disks, Alerts, History) | Flask-App, System-Metriken (CPU/RAM/Disk/Temp/Uptime), 24h-History, Red-Alert-Monitor, File-Explorer (`/files`), Media-Browser (`/media-browser`) | **Kern.** Aufsplitten in Blueprints; Doppel-Import beheben; `/api/stats` in leichtes `/api/vitals` (~1–2 KB) + lazy Tab-Endpoints trennen; `ffmpeg`-Semaphore & Media-Index-Cache ergänzen. |
| `auth_proxy.py` | Asyncio Reverse-Proxy auf `127.0.0.1:5050` für Cloudflare Named Tunnel (`*.dragonhouse.space`) inkl. Session-Check & WebSocket-Forwarding | **Kern** (kritisch für externe Dienste via Cloudflare). Sehr sparsam (3s CPU in 9 Tagen!). Nur `"jarvis"` aus `DEFAULT_SUBDOMAIN_MAP` entfernen. |
| `auth_routes.py`, `user_service.py`, `permissions_service.py`, `login_page.py` | Multi-User-Auth, SQLite-Sessions (`users.db`), API-Keys, Rollen/Sektions-Rechte, LCARS Login-UI | **Kern.** `users.db` bereinigen (75 Test-User, 167 registrierte Dienste), Retention für `auth_audit_log` (derzeit 6.728 Zeilen) hinzufügen, Voice-Sektionen (`gemini_live`, `jarvis`) entfernen. |
| `ha_service.py`, `device_routes.py` (HA & Solar-Teil) | Home-Assistant REST-Client, Balkonsolar-Summary (Top-Right Badges), Solar-Detail & Historie, Smart-Home-Steuerung | **Kern.** `get_solar_summary()` nicht alle 3s alle HA-States ziehen lassen (gezielte Entity-Abfrage oder 15–30s Cache). |
| `pulsecast_routes.py` | Proxy-Endpoints für lokalen PulseCast-Dienst (Port `3000`): Downloads, Mediathek, XDCC-Suche, Streaming | **Kern (aktiv genutzt: >740 Hits).** Schlank, kein Hintergrund-Thread; nur bei Bedarf laden. |
| `scanner_service.py`, `tunnel_manager.py` | Lokale Service-Erkennung & Cloudflare-Tunnel-Verwaltung (`dragonhouse.space`) | **Kern (eingeschränkt).** **Dringend entschärfen:** Intervall auf 30 Min oder On-Demand; **kein Auto-Provisioning** von DNS/Ingress/`cloudflared restart` für Zufallsports; Port 5000/5050 nicht via `GET /` proben; `config.yml` via `mtime` cachen statt 152.497× parsen! |
| `router9_service.py`, `hermes_aux_service.py`, `routellm_service.py` + `HermesManager` / `OpenRouterManager` (in `app.py`) | KI-Telemetrie (9Router Kosten/Token-Herkunft, Hermes-Profile & Aux/Jev, RouteLLM/Headroom-Savings, OpenRouter-Budget, Chat-Proxy) | **Kern (KI-Info/KI-Agenten), aber nur On-Demand!** Komplett aus dem 3s-`/api/stats`-Loop entfernen; nur laden, wenn Tab `ai-info` / `hermes` / `9router` aktiv geöffnet ist, mit längerem Cache (5 Min) und optimierten SQL-Abfragen (kein `LIKE '%...%'` Full-Scan auf 487 MB `state.db`). |
| `templates/index.html`, `file_explorer.html`, `media_browser.html`, `static/js/lcars_dashboard.js`, `static/css/*`, `static/chart.umd.min.js` | LCARS Frontend-Oberfläche | **Kern.** Voice-UI & totes Polling entfernen; Tab-basiertes Lazy-Fetching (nur aktiver Tab pollt). |

---

### (b) Selten / nie genutzt (Kandidaten für Lazy-Loading, Deaktivierung oder Auslagerung)

| Modul / Feature | 9-Tage-Nutzung | Aktuelle Kosten | Empfehlung |
|---|---|---|---|
| **ESPN Fantasy Football** (`espn_service.py` 115 KB / 2.536 Z., `espn_routes.py`, `espn_*.json` 130 KB) | **0 Requests** | **Hoch:** `EspnScorePoller`-Thread läuft 24/7 alle **35s** (~22.200 externe HTTPS-Calls in 9 Tagen, 1m24s CPU), weil `enabled` default `True` trotz fehlender Config! | **Poller sofort standardmäßig deaktivieren** (`enabled: false` default). Modul optional/lazy laden (oder ganz entfernen, falls NFL-Saison vorbei / ungenutzt). |
| **Fitness / Mi Fitness / Google Fit** (`fitness_service.py` 35 KB, `fitness_routes.py`, `fitness_daemon.py` + `fitness-daemon.service`) | 36 Requests (davon 18× Page-Init, 18× `location-track`) | **Mittel:** Separater systemd-Dienst (`fitness-daemon.service`) belegt **8,4 MB RSS + 11,2 MB Swap** (Peak 24,7 MB) und scheitert alle 10 Min mit `401 UNAUTHENTICATED` gegen Google Fit; ruft zudem `psql` als Subprozess auf. | `fitness-daemon.service` deaktivieren bis OAuth repariert/gebraucht wird; Routen lazy laden; Leaflet (`static/leaflet/`, 166 KB) nur im Fitness-Tab laden. |
| **Knowledge Base & Research** (`knowledge_service.py`, `knowledge_routes.py`, `research_service.py`) | **0 Requests** | Niedrig im Idle, aber `lcars_dashboard.js` startet beim Page-Load `startKnowledgeAutoRefresh()` und `startResearchAutoRefresh()`! | Lazy-Blueprint (nur bei Klick auf Tab laden); Auto-Refresh-Timer beim Start entfernen. |
| **DevTeam Kanban** (`devteam_routes.py`, `templates/devteam-report.html`, `assets/forms/report-issue.json`) | 6 Requests | Niedrig im Idle, startet aber `startDevteamAutoRefresh()` beim Page-Load; liest externe SQLite-DBs. | Lazy-Blueprint; Polling nur wenn Tab sichtbar. |
| **Zyklus-Tracker** (`cycle_service.py`, `cycle_tracker.json`, Routen in `device_routes.py`) | 9 Requests (nur Page-Load-Init) | Sehr niedrig (kleine JSON-Datei, kein Thread). | Lazy laden (nur wenn Tab `cycle` geöffnet wird). |
| **Motion Alarm** (`static/js/motion_alarm.js`, `static/audio/rogue_one_alarm.mp3`, `templates/base.html`) | **0 Requests** (in `index.html` eingebunden, `base.html` tot) | Niedrig (JS-Listener + 17 KB MP3), aber `base.html` ist tot. | Prüfen ob benötigt; `base.html` und `test_motion_alarm*` entfernen. |
| **HTTP-Fallback-Server** (`fallback_handler.py` 48 KB / 843 Z., `DASHBOARD_HTML` in `app.py`) | **0** (Flask ist immer installiert) | **~2 MB RAM** dauerhaft (doppeltes Laden von `DASHBOARD_HTML`), 48 KB Wartungsballast. | **Komplett entfernen.** |

---

### (c) Voice- & Speech-Komponenten (Komplett entfernen!)

Alle folgenden Dateien, Abhängigkeiten und Integrationen gehören zum Voice-/Speech-Ökosystem und sollen gemäß Anforderung **restlos entfernt** werden:

#### 1. Backend-Module (komplett löschen)
- `gemini_live_routes.py` (62,6 KB, 1.336 Zeilen) – Gemini Live WebSocket Relay, Cactus Needle 3, Faster-Whisper STT, Groq STT, kaputtes `/api/voice/stream` (leakt `ffmpeg`!), sowie `/api/wakeword/status` & `/api/wakeword/command`
- `jarvis_routes.py` (13,1 KB, 321 Zeilen) – Jarvis STT/Chat/Piper-TTS & `/api/jarvis/ws`, `/ws/jarvis`
- `jarvis_daemon.py` (8,9 KB, 224 Zeilen) – ALSA/Piper/`rec`/`kws.py` Hardware-Daemon
- `jarvis_daemon_runner.py` (186 B) – Standalone-Starter für `jarvis_daemon`
- `kws.py` (2,0 KB) – OpenWakeWord/ONNX + `alsaaudio` Keyword-Spotter
- `verify_jarvis_qa.py` (6,8 KB) – QA-Skript für Jarvis

#### 2. Frontend-, Audio- & Doku-Artefakte (komplett löschen)
- `static/jarvis.html` (13,4 KB) & `static/js/jarvis_ui.js` (14,6 KB)
- `fixtures_audio/` (komplettes Verzeichnis, 124 KB: `action_back.webm`, `action_refresh.webm`, `nav_solar.webm`, `nav_system.webm`, `paginate_next.webm`, `silent.wav`)
- `static/sounds/` (`lcars_beep.wav`, `communicator_chirp.mp3`, `computer_ack.mp3` – nur von `jarvis_daemon.py` / Voice-UI genutzt; prüfen ob Web-Audio-Beeps im Dashboard bleiben)
- `TEST_REPORT_VOICE_NAVIGATION.md` (6,6 KB) & `docs/RESEARCH_MOBILE_LOCAL_STT.md` (7,6 KB)

#### 3. Voice-Tests im Root (10 Dateien – komplett löschen)
- `test_cactus_ui_navigation.py`
- `test_gemini_auth.py`
- `test_jarvis_pipeline.py`
- `test_jarvis_qa.py`
- `test_subspace_audio_player_ui.py`
- `test_subspace_audio_stream_e2e.py`
- `test_voice_endpoint.py`
- `test_voice_navigation_e2e.py`
- `test_voice_stream.py`
- `test_voice_stt.py`

#### 4. Einbindungen / Code-Reste in verbleibenden Dateien (bereinigen)
- `app.py`:
  - `flask_sock` (`Sock(app)`) und `websockets.sync.client` komplett entfernen (**kein einziges verbleibendes Modul nutzt WebSockets über `flask_sock`!** – spart ~19 MB RSS)
  - `CACTUS_AGENT = None` (Z. 121), Imports & Aufrufe von `register_gemini_live_routes` (Z. 2855–2866) und `register_jarvis_routes` (Z. 2867–2868) entfernen
- `static/js/lcars_dashboard.js`:
  - `pollWakewordStatus()` + `setInterval(pollWakewordStatus, 400)` (Z. 11503, 11613) + `setInterval(pollWakewordStatus, 500)` (Z. 14330) entfernen (**beseitigt sofort 1,15 Mio. Requests / ~6,4h CPU!**)
  - `initLcarsVoiceComm()`, `checkGeminiLiveStatus()`, Cactus-/Whisper-/Subraum-Audio-/MediaRecorder-/SpeechRecognition-Code entfernen (~2.000+ Zeilen JS!)
- `templates/index.html`: Voice-/WakeWord-/Subraum-Comm-/Cactus-UI-Elemente und Nav-Buttons entfernen
- `permissions_service.py`: `"gemini_live"` und `"jarvis"` aus `DEFAULT_LOCKED_SECTIONS`, `VALID_SECTIONS`, `SECTION_PARENT`, `SECTION_CHILDREN`, `DASHBOARD_CATEGORIES` entfernen
- `auth_proxy.py`: `"jarvis"` aus `DEFAULT_SUBDOMAIN_MAP` (Z. 33) entfernen
- `systemd` (extern, Hinweis für Admin): `wakeword-service.service` & `jarvis-web.service` prüfen/deaktivieren, falls nicht anderweitig benötigt.

---

## 2. Detaillierte Analyse der Speicher- & Performance-Fresser

### 2.1 Dauerhaft laufende Threads & Loops (Ist-Zustand: 8 Threads in `PID 144000`)

| TID / Thread-Name | Quelle | Intervall | Problem |
|---|---|---|---|
| `144000` `python3` (Main) | `app.run(threaded=True)` | Request-basiert | Werkzeug Dev-Server, spawnt pro Request unbegrenzt Worker-Threads; **1,33 Mio. gzip-Kompressionen** in 9 Tagen. |
| `144032` `LcarsAuthProxyT` | `auth_proxy.py:401` | Event-Loop | **OK** (nur 3s CPU in 9 Tagen). |
| `144034` `MetricsHistoryW` | `app.py:1351` (`__main__`) | 10s | Ruft u.a. `get_throttled_status()` -> fehlgeschlagenes `vcgencmd` alle 10s! |
| `144215` `MetricsHistoryW` | `app.py:1351` (`app` Modul!) | 10s | **DUPLIKAT durch Doppel-Import!** Doppelte CPU & doppelter 24h-Deque im RAM. |
| `144036` `AlertMonitorWor` | `app.py:1615` (`__main__`) | 10s | Evaluates zusätzlich zu `MetricsHistory.record_current()` (doppelte Arbeit!), spawnt Gateway-Check-Threads. |
| `144218` `AlertMonitorWor` | `app.py:1615` (`app` Modul!) | 10s | **DUPLIKAT durch Doppel-Import!** |
| `144037` `EspnScorePoller` | `espn_service.py:2484` | 35s | **22.200+ externe ESPN-HTTP-Calls** in 9 Tagen bei **0 UI-Zugriffen**; liest `config.json` 2× pro Schleife. |
| `144213` `WebserverScanne` | `scanner_service.py:345` | 300s (Scan #2845) | 5m33s eigene CPU; HTTP-probt **alle ~25 lokalen Ports** inkl. Port 5000 (sich selbst -> 2× `GET /` Voll-Render alle 5 Min!); mutiert `config.yml`, registriert DNS-CNAMEs & startet `cloudflared.service` neu! |
| *(extern)* `fitness-daemon` | `fitness-daemon.service` | 600s | Eigener Python-Prozess (8,4 MB RSS + 11,2 MB Swap), scheitert alle 10 Min mit `401 UNAUTHENTICATED`. |

### 2.2 Warum das Peak-RAM auf 2,1 GB explodierte

1. **Parallele `ffmpeg`-Prozesse in `api_media_thumb` (`app.py:2454-2486`):** Keine Begrenzung gleichzeitiger Thumbnail-Generierungen (`-threads 2`, `timeout=90`). Eine Media-Browser-Seite fordert bis zu 60 Thumbnails parallel an -> mehrere Dutzend `ffmpeg`-Prozesse in derselben systemd-cgroup -> **1–2 GB RAM-Spike + massives Swapping**.
2. **Uncached 7,8 MB `media_index.json` (`app.py:2391-2396`):** Wird bei jedem `/api/media/list`- und `/api/media/flags`-Aufruf komplett per `json.load()` neu eingelesen (~35–50 MB Python-Heap pro gleichzeitigem Request).
3. **Latente RAM-Bomben in `gemini_live_routes.py`:** Sobald `/api/voice/transcribe` (Fallback Tier 3) oder `/api/cactus/process` einmal getroffen wird, laden `WHISPER_MODEL` (`faster_whisper` base int8: **~400–550 MB RSS**) bzw. `CACTUS_AGENT` (Needle 3 aus externem `.venv`) dauerhaft in globale Variablen und werden **nie wieder freigegeben**.
4. **Doppel-Import-Bug (`__main__` + `app`):** Verdoppelt Flask-App, ~120 Routen, `DASHBOARD_HTML` (2× 1 MB ungenutzt), `MetricsHistory` (2× 8.640 Samples) und `AlertMonitor`.
5. **Große SQLite-Page-Cache-Druckwellen:** Full-Table-Scans auf **487 MB** `~/.hermes/state.db` (`hermes_aux_service.py`) + 12 weitere Profil-DBs (~1 GB gesamt, `HermesManager` alle 5s!) + 37 MB `data.sqlite` belasten Linux-Page-Cache und verdrängen aktive Prozesse in den Swap.

### 2.3 In-Memory-Caches, Dateien & DBs ohne Limit / mit Cache-Bugs

| Objekt / Speicherort | Problem | Auswirkung |
|---|---|---|
| `_throttled_cache` (`app.py:373-399`) | Cache-Timestamp wird bei Fehler (`FileNotFoundError` für `vcgencmd`) **nicht gesetzt** | > 300.000 sinnlose Subprocess-Versuche in 9 Tagen |
| `routellm_service._cache` (`routellm_service.py:263-265`) | Leere Journal-Ergebnisse werden **nicht gecacht** (früher `return`) | Bei inaktivem Dienst 2× `journalctl` bei jedem `/api/stats` |
| `cf_tunnel_manager.get_all_urls()` (`tunnel_manager.py:487-491`) | Ruft bei **jedem** Aufruf `_load_config_cache()` -> öffnet & parst `config.yml` (398 Zeilen) neu | **152.497 YAML-Parses** von Disk in 9 Tagen |
| `DASHBOARD_HTML` (`app.py:1948`) | Eager-Load von `index.html` + `lcars_dashboard.js` (1 MB) beim Import – unter Flask **komplett ungenutzt** | ~2 MB (wegen Doppel-Import) verschwendeter RAM |
| `_service_status_cache` (`app.py:693`), `_ROOT_WRITE_CACHE` (`app.py:2233`) | Dicts ohne Größenlimit / Eviction | Langsames Wachstum bei wechselnden Pfaden/Ports |
| `users.db` (940 KB) | `auth_audit_log`: **6.728 Zeilen** (kein Pruning); `registered_services`: **167 Zeilen** (Scanner-Müll); `users`: **75 Zeilen** (Test-Rückstände) | Unbegrenztes Wachstum + langsame Lookups |
| `data_cache/media_thumbs/` (21 MB, 1.561 Dateien) | Kein LRU-/Größen-Limit | Unbegrenztes Plattenwachstum |
| `~/.cloudflared/config.yml` (398 Zeilen!) | Automatisches Anhängen von Zufallsports (`s080`, `s765`, `s050`, …) durch Scanner | Bläht Ingress-Config auf, triggert `cloudflared`-Restarts |
| `agydashboard.service` (systemd Unit) | Keine `MemoryHigh` / `MemoryMax` / `CPUQuota` Limits | Ein Spike kann den gesamten 7,6-GB-Server in Swap-Thrashing ziehen |

### 2.4 Schwere & redundante Python-Bibliotheken (gemessen mit `/usr/bin/python3`)

| Bibliothek | Import-Zeit | Eigenes RSS (Basis-Python ~12 MB) | Nutzung & Bewertung |
|---|---:|---:|---|
| `faster_whisper` | 700 ms | **65,1 MB** (+ ~400 MB Modell!) | Nur `gemini_live_routes.py` -> **komplett raus** |
| `numpy` | 314 ms | **32,4 MB** | Nur `gemini_live_routes.py` & `kws.py` -> **komplett raus** |
| `flask_sock` (+ `simple_websocket`) | 305 ms | **39,0 MB** (inkl. Flask) | Nur für Voice/Jarvis WS -> **komplett raus** |
| `websockets` | 43 ms | **15,7 MB** | Nur für `gemini_live_routes.py` -> **komplett raus** |
| `requests` (+ `urllib3`/`charset_normalizer`) | 176 ms | **29,5 MB** | In `app.py` importiert, aber fast überall wird bereits `urllib.request` genutzt! Nur `pulsecast_routes.py` & `fitness_service.py` nutzen `requests` (nach Voice-Entfernung leicht ersetzbar oder lazy). |
| `flask` | 359 ms | **36,2 MB** | Kern (bleibt) |
| `psutil` / `yaml` | 32–36 ms | **14,7 MB** | Kern (bleiben, `yaml` nur lazy/mtime-gecacht nutzen) |

---

## 3. Import- & Registrierungsprüfung (`app.py`) – Tote Dateien

### 3.1 Aktiv von `app.py` importierte / registrierte Module (27 Module)

- **Core/Auth:** `app`, `auth_proxy`, `auth_routes`, `login_page`, `permissions_service`, `user_service`
- **System/Netzwerk:** `scanner_service`, `tunnel_manager`
- **KI-Telemetrie:** `router9_service`, `hermes_aux_service`, `routellm_service`
- **Smart Home / Dienste / Medien:** `ha_service`, `device_routes`, `pulsecast_routes`
- **Selten/Nie genutzt (aber aktiv registriert):** `espn_service`, `espn_routes`, `fitness_service`, `fitness_routes`, `cycle_service`, `devteam_routes`, `knowledge_service`, `knowledge_routes`, `research_service`
- **Voice (aktiv registriert, komplett zu entfernen):** `gemini_live_routes`, `jarvis_routes`, `jarvis_daemon`
- **Nur im toten `else:`-Zweig (`not USE_FLASK`):** `fallback_handler` (48 KB – **faktisch tot!**)

### 3.2 Zweiter systemd-Einstiegspunkt (`fitness-daemon.service`)
- `fitness_daemon.py` -> `fitness_service.py` -> `ha_service.py`

### 3.3 Echte tote Dateien (nie von `app.py` oder `fitness_daemon.py` importiert)

1. **8 ungenutzte Root-Python-Skripte:**
   - `jarvis_daemon_runner.py` (Voice, tot)
   - `kws.py` (Voice, nutzt nicht installierte `openwakeword`/`alsaaudio`)
   - `verify_jarvis_qa.py` (Voice QA-Skript)
   - `lcars_test_auth.py` (Ad-hoc Auth-Test)
   - `patch_app.py` (alter Einmal-Patch)
   - `set_command_code.py` (Einmal-Skript)
   - `update_config.py`, `update_config2.py` (alte Config-Migrations-Skripte)
   - Plus `fallback_handler.py` (48 KB, toter `http.server`-Zweig)
2. **49 `test_*.py`-Dateien direkt im Projekt-Root** (plus 6 weitere in `tests/`):
   - **10 Voice-Tests** -> löschen (Liste unter 1c)
   - **39 sonstige `test_*.py`** im Root -> nach `tests/` verschieben oder veraltete Ad-hoc-Skripte (`test_endpoint.py`, `test_routes.py`, `test_sock_stack.py`, `test_sys_python.py`, `test_sync.py`, `test_user.py`, `test_auth_section.py`) löschen
3. **Verwaiste Test-/Backup-/Log-Artefakte im Root:**
   - Backups: `app.py.bak` (91 KB), `config.json.bak` (2,4 KB)
   - Alte Logs: `agy_audit.log`, `agy_run1.log`, `agy_run2.log`, `dashboard.log`
   - Test-Reports & HTML/JS-Testreste: `END_TO_END_TEST_RESULTS.txt`, `MOTION_ALARM_VERIFICATION.txt`, `TEST_REPORT_*.md` (4 Dateien), `test_alarm.html`, `test_motion_alarm.html`, `test_motion_alarm_e2e.js`, `test_motion_alarm_suite.js`, `test_ha_event.json`
4. **60+ Einweg-Probe-/Verify-Skripte in `docs/`:**
   - `docs/_probe_*.py` (32 Dateien), `docs/_probe_*.sh` (3 Dateien), `docs/_verify_*.py` (13 Dateien), `docs/_verify_*.js` (2 Dateien), `docs/_gen_*.py` (3 Dateien), `docs/_dump_routellm_live.py`, `docs/_final_numbers.py`, `docs/_qa_repro_mode_lock_deadlock.py`
5. **Tote Templates & Static-Assets:**
   - `templates/base.html` (18,3 KB – nirgends gerendert oder geerbt)
   - `static/jarvis.html`, `static/js/jarvis_ui.js`, `static/sounds/*`, `fixtures_audio/*`

---

## 4. Priorisierter Optimierungsplan

| Prio | Maßnahme | Betroffene Dateien | Erwartete Ersparnis (CPU / RAM / I/O) | Risiko | Aufwand |
|---|---|---|---|---|---|
| **P0-1** | **Voice-/Speech-Stack & WakeWord-Polling komplett entfernen** (Backend, Routen, `flask_sock`, `websockets`, Frontend-Timer 400/500 ms, Audio-Fixtures, 10 Tests) | `gemini_live_routes.py`, `jarvis_routes.py`, `jarvis_daemon.py`, `jarvis_daemon_runner.py`, `kws.py`, `verify_jarvis_qa.py`, `app.py`, `static/js/lcars_dashboard.js`, `templates/index.html`, `permissions_service.py`, `auth_proxy.py`, `fixtures_audio/`, `static/jarvis.html`, `static/js/jarvis_ui.js`, `static/sounds/`, 10× `test_*voice/jarvis/cactus*.py` | **CPU: -80 bis -85 %** (~6,4h/9d weg!), **Log-Volumen: -85 %** (1,15 Mio. Zeilen weg), **RAM: -15 bis -25 MB** Basis (+ eliminiert 500 MB Whisper/Cactus-Risiko) | Niedrig | **M** |
| **P0-2** | **Doppel-Import-Bug (`__main__` vs. `app`) beheben** (kein `import app` in Submodulen; Dependency Injection oder gemeinsames `state.py`/`config.py`) + `fallback_handler.py` & `DASHBOARD_HTML` entfernen | `tunnel_manager.py`, `scanner_service.py`, `app.py`, `fallback_handler.py` | **Threads: 8 → 6**, **RAM: -10 bis -20 MB**, **CPU: -5 %** (keine doppelten Worker mehr) | Niedrig | **S** |
| **P0-3** | **`ffmpeg`-Concurrency-Limit & `media_index.json`-Cache** (`threading.Semaphore(2)` für `api_media_thumb`, `mtime`-gecachter Media-Index im RAM statt `json.load` pro Request, Cache-Limit für `media_thumbs/`) | `app.py` (Z. 2380–2540) | **Peak-RAM: 2,1 GB → < 250 MB!** (verhindert Swap-Stürme komplett) | Niedrig | **S** |
| **P0-4** | **Dauerläufer stoppen:** `EspnScorePoller` default `enabled=False` (nur on-demand); `fitness-daemon.service` deaktivieren bis Auth behoben | `espn_service.py`, `app.py` (Z. 1617), `fitness-daemon.service` | **Threads: -1**, **RAM: -20 MB** (inkl. Fitness-Daemon RSS+Swap), **-22.200 externe HTTPS-Calls/9d** | Niedrig | **S** |
| **P1-1** | **`/api/stats` aufsplitten & Kiosk-Polling beruhigen:** leichtes `/api/vitals` (~1,5 KB, alle 5–10s statt 3s); KI-/9Router-/Hermes-/RouteLLM-/Scanner-Daten **nur** in eigenen Endpoints laden, wenn der jeweilige Tab aktiv ist; Page-Load-Init-Welle in `lcars_dashboard.js` abschaffen | `app.py`, `static/js/lcars_dashboard.js` | **CPU: -60 % der Restlast**, **Traffic/JSON: 15,1 GB → < 0,3 GB/9d**, massive Entlastung von Chromium-Kiosk & Python-GC | Mittel | **M** |
| **P1-2** | **Cache- & Subprozess-Bugs fixen:** (a) `vcgencmd` auf non-ARM/Fehler dauerhaft cachen; (b) `cf_tunnel_manager._load_config_cache()` via `mtime` cachen (statt 152k YAML-Parses); (c) `routellm_service` auch Leer-Ergebnisse cachen; (d) `gzip` erst ab > 2 KB und `compresslevel=1` (oder `None` für localhost!) | `app.py`, `tunnel_manager.py`, `routellm_service.py` | **-300.000 `vcgencmd`-Calls**, **-152.000 YAML-Parses**, **CPU deutlich reduziert** | Niedrig | **S** |
| **P1-3** | **SQLite-Hotspots entschärfen:** `hermes_aux_service.py` (`LIKE '%[jev]%'` auf 487 MB `state.db`) auf FTS5-Trigram-Index (`messages_fts_trigram`) oder 10-Min-Cache umstellen; `HermesManager` TTL `5s → 300s`; `router9_service` Queries zusammenfassen (1 Scan statt 4) + TTL `60s → 300s`; `ha_service.get_solar_summary()` gezielte 3 Entities statt `get_all_states()` | `hermes_aux_service.py`, `app.py`, `router9_service.py`, `ha_service.py` | **Disk-/Page-Cache-I/O: -95 %** (schont RAM & reduziert Swap-Druck drastisch), **Latenz: ~450 ms → < 20 ms** | Niedrig | **M** |
| **P1-4** | **`WebserverDiscoveryScanner` zähmen:** Intervall `300s → 1800s` (oder On-Demand-Button); Port 5000 & 5050 vom HTTP-`GET /`-Probe ausschließen; **Auto-Cloudflared-Tunnel-Erstellung abschalten** (nur explizit über `/api/services/assign-domain`!) | `scanner_service.py`, `tunnel_manager.py` | **CPU: -5m/9d**, **-4.800 unnötige Voll-Renders von `/`**, keine ungefragten `cloudflared`-Restarts mehr | Niedrig | **S** |
| **P2-1** | **Produktions-WSGI-Server & systemd-Guardrails:** Werkzeug Dev-Server durch **Waitress** (`threads=6`) oder **Gunicorn** (`1 worker, 4-6 threads`) ersetzen; in `agydashboard.service` `MemoryHigh=180M`, `MemoryMax=300M`, `CPUQuota=50%` setzen; `requests` ggf. durch `urllib` ersetzen | `app.py`, `~/.config/systemd/user/agydashboard.service`, `pulsecast_routes.py`, `fitness_service.py` | **RAM: -15 bis -30 MB** (kein `requests`, begrenzte Thread-Stacks), harter Schutz gegen OOM/Swap-Stürme | Mittel | **M** |
| **P2-2** | **Selten genutzte Features als Lazy-Blueprints kapseln** (`espn`, `fitness`, `knowledge`, `research`, `devteam`, `cycle`) – erst bei erstem Request auf den jeweiligen Pfad importieren | `app.py`, `*_routes.py`, `*_service.py` | **Startup-RAM: -5 bis -15 MB**, sauberere Modularität | Mittel | **M** |
| **P3-1** | **Repo- & DB-Hygiene:** Tote Skripte, `.bak`, `.log`, `templates/base.html`, `docs/_probe_*`/`_verify_*` löschen; 39 Root-Tests in `tests/` konsolidieren; `users.db` bereinigen (`auth_audit_log` max 1.000 Zeilen, Test-User & verwaiste `registered_services` aufräumen); `~/.cloudflared/config.yml` ausmisten | Root-Verzeichnis, `docs/`, `tests/`, `users.db`, `~/.cloudflared/config.yml` | Disk- & Wartungs-Hygiene, schnellere `users.db`-Queries & `config.yml`-Parses | Niedrig | **S** |

---

## 5. Vorgeschlagene Ziel-Architektur

### Leitprinzipien für einen 7,6-GB-Homeserver
1. **Kein permanentes Hintergrund-Polling für nicht-sichtbare Tabs.** Nur ein einzelner, schlanker System-Sampler (alle 15–30s) + der eventbasierte `auth_proxy` laufen dauerhaft.
2. **Striktes Trennen von Live-Vitals (< 2 KB) und schweren Telemetrie-Queries (On-Demand + 5-Min-Cache).**
3. **Keine unbegrenzten Subprozesse oder Threads** (Waitress/Gunicorn mit max. 6 Threads + `Semaphore(2)` für `ffmpeg` + systemd `MemoryMax`).
4. **Kein Voice-/Audio-/ML-Stack im Dashboard-Prozess.**

### Architektur-Übersicht

```mermaid
flowchart TD
    Kiosk["Chromium Kiosk / Browser"] -->|"/api/vitals (alle 10s, ~1.5 KB)"| WSGI["WSGI Server (Waitress, 6 Threads, Port 5000)"]
    Kiosk -->|"On-Demand bei Tab-Wechsel"| WSGI
    CF["Cloudflared Tunnel"] -->|"*.dragonhouse.space"| Proxy["LcarsAuthProxy (asyncio, Port 5050)"]
    Proxy -->|"Auth OK (users.db)"| LocalSvcs["Lokale Dienste (3000, 8000, 8123, 9119...)"]

    subgraph Core["Kern-Module (immer geladen, ~50-65 MB RSS)"]
        WSGI --> Vitals["System Vitals & Alert/History (1 Thread, 15s)"]
        WSGI --> Auth["Auth / Users / Permissions (users.db)"]
        WSGI --> FilesMedia["Files & Media Browser (Semaphore=2 für ffmpeg, mtime-Index-Cache)"]
        WSGI --> HA["HA / Solar (gezielte Entity-Abfrage, 15s Cache)"]
        WSGI --> Pulse["PulseCast Proxy"]
    end

    subgraph Lazy["Lazy / On-Demand Module (Import & Query erst bei Tab-Klick)"]
        WSGI -.->|"Tab: KI-Info / 9Router / Hermes"| AI["9Router / Hermes / RouteLLM (5-Min Cache, FTS5)"]
        WSGI -.->|"Tab: Services (Button / 30-Min)"| Scan["Service Scanner (kein Auto-Tunnel, kein Self-Probe)"]
        WSGI -.->|"Optional"| Opt["DevTeam / Cycle / Knowledge / Research / Fitness / ESPN (Poller AUS)"]
    end
```

### Zusammenfassung: Was bleibt – Was fliegt – Was wird lazy geladen

- **Bleibt (Core, dauerhaft aktiv):**
  - `auth_proxy.py` (Port 5050, asyncio)
  - `auth_routes.py`, `user_service.py`, `permissions_service.py`, `login_page.py`
  - Schlanker `app.py`-Kern (`wsgi` + `/api/vitals`, `/api/disks`, `/api/history`, `/api/alerts`, `/files`, `/media-browser` mit `ffmpeg`-Semaphore & Index-Cache)
  - `ha_service.py` (Solar-Top-Vitals + Smart Home) & `pulsecast_routes.py`
  - **Nur 2–3 Hintergrund-Threads insgesamt:** `LcarsAuthProxyThread`, ein zusammengelegter `SystemMonitorWorker` (History + Alerts alle 15s, **kein** Doppel-Import!), optional `WebserverScanner` (30 Min, rein lesend ohne Auto-Tunnel).
- **Fliegt komplett raus:**
  - **Kompletter Voice-/Speech-Stack:** `gemini_live_routes.py`, `jarvis_routes.py`, `jarvis_daemon.py`, `jarvis_daemon_runner.py`, `kws.py`, `verify_jarvis_qa.py`, `fixtures_audio/`, `static/jarvis.html`, `static/js/jarvis_ui.js`, `static/sounds/`, 10 Voice-Tests, Voice-JS/-HTML in `lcars_dashboard.js` & `index.html`, Dependencies `flask_sock`, `websockets`, `faster_whisper`, `numpy`.
  - **Toter Code & Ballast:** `fallback_handler.py`, `DASHBOARD_HTML` Eager-Load, `templates/base.html`, 8 ungenutzte Root-Skripte, `.bak`/`.log`-Dateien, 60+ `docs/_probe_*`/`_verify_*`-Einwegskripte.
  - **Ungenutzte Dauerläufer:** `EspnScorePoller` (default aus), `fitness-daemon.service` (systemd stoppen/deaktivieren).
- **Wird lazy / on-demand geladen:**
  - KI-Telemetrie (`router9_service`, `hermes_aux_service`, `routellm_service`, `HermesManager`, `OpenRouterManager`): **raus aus `/api/stats`**, nur abrufen wenn Tab `ai-info`/`hermes`/`9router` offen ist (5-Min-Cache).
  - Service-Discovery (`scanner_service`) & Tunnel-Zuordnung (`tunnel_manager`): 30-Min-Intervall oder manueller Trigger; `config.yml` `mtime`-gecacht; Tunnel-Erstellung nur manuell.
  - Sekundär-Module (`devteam_routes`, `knowledge_*`, `research_*`, `cycle_service`, `fitness_*`, `espn_*`): Lazy-Blueprint-Import erst beim ersten Aufruf; Frontend-Timer nur aktiv, solange der jeweilige Tab sichtbar ist (`!document.hidden && currentCategory === ...`).

### Erwartetes Gesamtergebnis nach Umsetzung
- **RSS-Verbrauch:** von ~150–388 MB (Peak **2,1 GB**) auf dauerhaft **~55–85 MB RSS** (Peak **< 250 MB**, abgesichert durch `MemoryMax=300M`).
- **CPU-Zeit (9 Tage):** von **7h 19min** auf **< 15–25 Minuten** (**> 90 % Reduktion**).
- **Threads:** von **8** (davon 2 Duplikate + 1 sinnloser ESPN-Poller) auf **3** (plus max. 6 begrenzte WSGI-Worker).
- **Journal-Volumen (9 Tage):** von **1,35 Mio. Zeilen** auf **< 30.000 Zeilen** (**-98 %**).
