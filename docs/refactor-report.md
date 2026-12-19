# Refactor- & Optimierungsbericht: `agydashboard`

**Datum:** 09.12.2026  
**Basis-Analyse:** [docs/optimization-proposal.md](optimization-proposal.md)  
**Baseline-Commit:** `311458f` (`tag: pre-refactor-20261209`)  
**Zielsystem:** Homeserver (7,6 GB RAM, `/usr/bin/python3`, `agydashboard.service` Port 5000 + LCARS Auth-Proxy Port 5050 + 24/7 Chromium-Kiosk).

---

## 1. Umgesetzte Maßnahmen nach Priorität

### P0 – Sofortmaßnahmen (CPU-, RAM- & Peak-Eliminierung)

- **P0-1: Voice-/Speech-Stack & WakeWord-Polling restlos entfernt**
  - Gelöscht: `gemini_live_routes.py`, `jarvis_routes.py`, `jarvis_daemon.py`, `jarvis_daemon_runner.py`, `kws.py`, `verify_jarvis_qa.py`, `static/jarvis.html`, `static/js/jarvis_ui.js`, `fixtures_audio/*`, `static/sounds/*`, `TEST_REPORT_VOICE_NAVIGATION.md`, `docs/RESEARCH_MOBILE_LOCAL_STT.md`, sowie alle 10 Voice-/Jarvis-/Cactus-Tests im Root.
  - Bereinigt: `app.py` (`CACTUS_AGENT`, `flask_sock`, `websockets.sync.client`, Route-Registrierungen entfernt), `permissions_service.py` (`gemini_live` & `jarvis` aus allen Sektions-Listen entfernt), `auth_proxy.py` (`jarvis` aus `DEFAULT_SUBDOMAIN_MAP` entfernt), `templates/index.html` (`topCommBadge`, `lcarsVoiceHud`, Chat-Mikrofon-Buttons, Sprach-Config-Card entfernt), `static/js/lcars_dashboard.js` (~2.138 Zeilen / 81,5 KB Voice-/WakeWord-/Cactus-Code inkl. 400/500 ms `pollWakewordStatus`-Intervalle entfernt).
- **P0-2: Doppel-Import-Bug (`__main__` vs. `app`) behoben & Fallback-Server entfernt**
  - Alle zirkulären `import app` / `from app import SERVICE_REGISTRY` in `tunnel_manager.py` und `scanner_service.py` durch explizite Dependency Injection (`set_service_registry()`, `configure(...)`) ersetzt.
  - Zusätzlich `sys.modules.setdefault("app", sys.modules[__name__])` in `app.py` und zentrales, lock-gesichertes `start_background_workers()` eingeführt (startet Worker erst in `run_server()`, nie bei Tests/Imports).
  - `auth_proxy.py`: `start_background()` thread-safe & idempotent gemacht; doppelten Import-Time-Start in `auth_routes.py` entfernt.
  - `fallback_handler.py` (48 KB) sowie `DASHBOARD_HTML` / `render_html_fallback()` aus `app.py` entfernt.
  - Verifiziert via `/proc/<pid>/task/*/comm`: `MetricsHistoryWorker` und `AlertMonitorWorker` laufen nur noch **einmal**.
- **P0-3: `ffmpeg`-Concurrency-Limit & `media_index.json`-Cache**
  - In `app.py`: `_FFMPEG_THUMB_SEMAPHORE = threading.Semaphore(2)` mit 60s Acquire-Timeout und `-threads 1` pro `ffmpeg`-Aufruf (verhindert parallele Thumbnail-Stürme und 2,1-GB-RAM-Spikes).
  - `_media_load_index()` via `os.stat(MEDIA_INDEX_FILE).st_mtime` im RAM gecacht statt 7,8 MB JSON bei jedem Request neu zu parsen.
  - Periodisches LRU-Pruning (`_media_prune_thumbs_if_needed()`) für `data_cache/media_thumbs/` (Limit: 50 MB / 1.500 Dateien).
- **P0-4: Ungenutzte Dauerläufer gestoppt**
  - `espn_service.py`: `enabled` Default von `True` auf `False` geändert; `start_poller()` startet keinen Thread ohne explizites `espn.enabled: true` in `config.json` (On-Demand bleibt funktionsfähig).
  - `fitness-daemon.service` per `systemctl --user disable --now fitness-daemon.service` dauerhaft gestoppt und deaktiviert (spart ~8,4 MB RSS + 11,2 MB Swap und beendet 401-Logspam).

### P1 – Architektur-, Cache-, SQLite- & Scanner-Optimierung

- **P1-1: `/api/stats` aufgesplittet & Tab-bewusstes Frontend-Polling**
  - Neue Endpunkte in `app.py`:
    - `GET /api/vitals` (**1,96 KB**, ~2 ms) für reine Live-Systemwerte (CPU, RAM, Disk, Temp, Uptime, Alerts, Solar-Badges).
    - `GET /api/telemetry/ai` (On-Demand, ~8 ms aus Cache) für 9Router, Hermes, RouteLLM, OpenRouter.
    - `GET /api/services/discovered` (On-Demand, ~8 ms) für Services & Scanner.
    - `GET /api/stats` bleibt aus Kompatibilitätsgründen erhalten.
  - `GET /` rendert nun nur noch mit `get_vitals_stats(include_history=True)` + leichten Template-Platzhaltern (HTML von **797 KB auf 382 KB**, -52 %).
  - Frontend (`static/js/lcars_dashboard.js` & `templates/index.html`): Polling-Intervall auf **8s** auf `/api/vitals` umgestellt; Page-Load-Init-Welle abgeschafft; KI-, Services-, Fantasy-, HA-, Solar-, DevTeam-, Knowledge- und Research-Daten werden nur noch beim Öffnen des jeweiligen Tabs geladen; alle Timer prüfen `!document.hidden && currentCategory === <tab>`; `/api/disks` nur im `system`-Tab mit 60s-Throttle.
- **P1-2: Cache- & Subprozess-Bugs behoben**
  - `app.py` `get_throttled_status()`: `FileNotFoundError` für `vcgencmd` (x86_64) dauerhaft gecacht (`_vcgencmd_unavailable = True`) – eliminiert >300.000 fehlgeschlagene Subprozesse.
  - `tunnel_manager.py`: `_load_config_cache()`, `get_url()` und `get_existing_hostnames()` cachen `~/.cloudflared/config.yml` strikt per `mtime`.
  - `routellm_service.py`: Cache-TTL auf **300s** erhöht und auch leere Journal-Ergebnisse gecacht.
  - `app.py` `compress_response()`: Gzip für Loopback/Kiosk (`127.0.0.1` / `::1`) übersprungen; für externe Requests erst ab **>= 2.048 Bytes** mit `compresslevel=1`.
  - `_service_status_cache` und `_ROOT_WRITE_CACHE` mit Größenlimits versehen.
- **P1-3: SQLite- & Home-Assistant-Hotspots entschärft**
  - `hermes_aux_service.py`: TTL `30s -> 600s` (thread-safe Lock), `state.db` nur noch einmal geöffnet, Jev-Abfrage auf bestehenden **FTS5-Trigram-Index** (`messages_fts_trigram`) statt `LIKE '%...%'`-Full-Scan umgestellt.
  - `app.py` `HermesManager`: Cache-TTL `5s -> 300s`.
  - `router9_service.py`: Cache-TTL `60s -> 300s`; 3 getrennte `usageHistory`-Full-Table-Scans in `get_9router_token_origin()` zu **einem einzigen Scan** zusammengefasst.
  - `ha_service.py`: `get_solar_summary()` fragt gezielt nur die benötigten Solar-/Akku-/Hausbedarfs-Entities (`/api/states/<entity_id>`) mit **30s-Cache** statt `get_all_states()` alle 3s ab.
- **P1-4: `WebserverDiscoveryScanner` gezähmt**
  - Intervall von `300s` auf **`1800s`** (30 Min) erhöht; initialer Scan läuft asynchron im Hintergrund-Thread.
  - Ports **5000** (agydashboard) und **5050** (Auth-Proxy) vom HTTP-Self-Probe ausgenommen.
  - **Automatisches Cloudflare-Tunnel-/DNS-Provisioning komplett deaktiviert** (Tunnel-Erstellung erfolgt nur noch explizit über `/api/services/assign-domain`).
  - Keine automatische `users.db`-Registrierung mehr für zufällige/ephemere Ports.

### P2 – WSGI-Server, systemd-Guardrails & Lazy-Blueprints

- **P2-1: Begrenzter WSGI-Server, `requests`-Abkopplung & systemd-Guardrails**
  - `waitress` konnte nicht über `/usr/bin/python3 -m pip install --user waitress` installiert werden, da `/usr/bin/python3` ohne `pip`-Modul ausgeliefert ist (Regel 1: kein `sudo`, sauber dokumentiert).
  - Stattdessen in `app.py`: automatische `waitress`-Erkennung (`threads=6`), falls später installiert, plus eingebauter **`BoundedWSGIServer`** (Werkzeug `BaseWSGIServer` + `ThreadPoolExecutor(max_workers=6)`) – begrenzt Worker-Threads hart auf 6 ohne externe Pakete.
  - `requests` aus `app.py` entfernt und `pulsecast_routes.py` komplett auf `urllib.request` (Stdlib) umgestellt – **`requests`/`urllib3` werden beim Start nicht mehr geladen**.
  - `~/.config/systemd/user/agydashboard.service`: `MemoryHigh=180M`, `MemoryMax=300M`, `CPUQuota=50%` eingetragen, `daemon-reload` + Restart durchgeführt und via `systemctl --user show` verifiziert.
- **P2-2: Lazy-Blueprints / On-Demand Sub-Apps**
  - `espn_routes`/`espn_service`, `fitness_routes`/`fitness_service`, `devteam_routes`, `knowledge_routes`/`knowledge_service`/`research_service` sowie `cycle_service` (in `device_routes.py`) werden erst beim **ersten Request** auf den jeweiligen Pfad importiert und registriert.
  - Verifiziert via Import-Check: `Heavy/lazy modules loaded at import: []`.

### P3 – Repo-, Datenbank- & `config.yml`-Hygiene

- **P3-1: Aufräumen & Retention**
  - Gelöscht: tote Root-Skripte (`patch_app.py`, `set_command_code.py`, `update_config*.py`), Backups/Logs/Test-Artefakte (`app.py.bak`, `config.json.bak`, `*.log`, `END_TO_END_TEST_RESULTS.txt`, `MOTION_ALARM_VERIFICATION.txt`, `TEST_REPORT_*.md`, `test_motion_alarm*`, `test_alarm.html`, `test_ha_event.json`, `templates/base.html`, `test-results/`), 60+ Einwegskripte `docs/_probe_*` / `_verify_*` / `_gen_*` sowie 9 veraltete Ad-hoc-Testskripte.
  - Konsolidiert: verbleibende 31 `test_*.py` + `lcars_test_auth.py` nach `tests/` verschoben.
  - `users.db` bereinigt (Backup `/tmp/users.db.pre-refactor.bak`): 70 Test-User gelöscht (`75 -> 5` echte Accounts: `admin`, `cb`, `felix`, `nils`, `timo`), 134 Scanner-Müll-Services gelöscht (`167 -> 33`), `auth_audit_log` auf 1.000 Zeilen gekürzt (`6.728 -> 1.000`) + `VACUUM` (**962 KB -> 205 KB**, -79 %). Automatische Retention (`AUDIT_LOG_MAX_ROWS = 1000`) in `user_service.py` eingebaut.
  - `~/.cloudflared/config.yml` bereinigt (Backup `~/.cloudflared/config.yml.pre-refactor.bak`): 145 automatisch angelegte `[sp]NNN.dragonhouse.space -> 5050` Müll-Regeln entfernt (`197 -> 52` Regeln, 398 -> ~108 Zeilen).

---

## 2. Skin-, Farb- & Layout-Prüfung (WCAG AA)

Alle **8 Themes** in `static/css/lcars.css` & `static/css/vision_glass.css` (`classic`, `nemesis`, `lowerdecks`, `lowerdecks-padd`, `picard`, `voyager`, `redalert`, `vision-glass`) sowie alle Nebenseiten (`login_page.py`, `templates/file_explorer.html`, `templates/media_browser.html`, `templates/devteam-report.html`) wurden mathematisch nach WCAG 2.1 Kontrastverhältnis (Ziel: normaler Text >= 4,5:1, große Überschriften >= 3,0:1) geprüft und behoben.

### Gefundene & behobene Kontrastprobleme (Vorher / Nachher)

| Theme / Komponente | Token / Element | Vorher (Kontrast) | Nachher (Kontrast) |
|---|---|---|---:|
| **Classic** | `--c-red` auf Card `#12121a` | `#cf4f4f` (**4,33:1** ❌) | `#ef6a6a` (**5,97:1** ✅) |
| **Nemesis** | `--c-blue` auf Card / Schwarz auf Pill | `#0048f0` (**2,83:1** / **3,19:1** ❌) | `#6fa3ff` (**7,52:1** / **8,48:1** ✅) |
| **Nemesis** | `--c-butterscotch` | `#2266ff` (**3,91:1** / **4,41:1** ❌) | `#5c9bff` (**6,90:1** / **7,78:1** ✅) |
| **Nemesis** | `--c-red` | `#da2537` (**3,82:1** / **4,30:1** ❌) | `#f46270` (**5,97:1** / **6,73:1** ✅) |
| **Lower Decks PADD** | `--c-butterscotch` (PulseCast/DevTeam Pills) | `#455580` (**2,54:1** / **2,86:1** ❌) | `#7e99d6` (**6,56:1** / **7,39:1** ✅) |
| **Picard** | `--c-blue` | `#2a7193` (**3,44:1** / **3,88:1** ❌) | `#56b4dc` (**8,09:1** / **9,12:1** ✅) |
| **Red Alert** | `--c-primary` & `--elbow-top` | `#cf3030` (**3,65:1** / **4,12:1** ❌) | `#f26060` (**5,73:1** / **6,46:1** ✅) |
| **Red Alert** | `--c-almond` | `#881111` (**1,89:1** / **2,14:1** ❌) | `#ff8a7a` (**8,49:1** / **9,57:1** ✅) |
| **Vision Glass (Light)** | `--c-blue` / `--c-almond` auf Hellglas `#f9fcff` | `#0284c7` (**3,98:1** ❌) / `#0d9488` (**3,64:1** ❌) | `#0369a1` (**5,73:1** ✅) / `#0f766e` (**5,27:1** ✅) |
| **Vision Glass (Light)** | Muted Labels (`.vital-badge-label`, `.card-metric-sub`, `footer`) | `#707881` (**4,35:1** ❌) | `#475569` (**7,28:1** ✅) |
| **Vision Glass (Light)** | Inline `#fff`/`#eee`/`#ccc`/`#aaa`/`#888`/`#666` in Cards, Inputs, Modals, Chat, Theme-Buttons | Weiß/Hellgrau auf weißem Glas (**1,03–3,4:1** ❌) | Konsequente Light-Mode-Overrides (`#151c22` / `#475569`, **7,3–16,7:1** ✅) |
| **Alle Dark-Themes** | `.lcars-msg-time`, `footer`, `.perm-desc` | `rgba(255,255,255,0.5)` (**4,15:1** ❌) / `#888` | Semantisches `--c-text-muted` (`#a3adc0`, **8,1:1** ✅) |
| **Login (`login_page.py`)** | `.lcars-footer`, `.btn-reset` | `#777777` (**4,36:1** ❌), Weiß auf `#cf4f4f` (**4,30:1** ❌) | `#a3adc0` (**8,1:1** ✅), Schwarz auf `#ef6a6a` (**6,73:1** ✅) |
| **DevTeam Report** | `--lcars-gray-2` | `#666666` (**3,69:1** ❌) | `#9ea8b8` (**8,5:1** ✅) |

### Weitere UI-/Kiosk-Verbesserungen

- **Focus-Visible & Disabled:** Bisher `0` `:focus-visible`-Regeln – nun einheitliche, kontraststarke Fokus-Ringe (`2px solid` + Halo) und klare `:disabled`-Zustände (`opacity: 0.52`, `cursor: not-allowed`) in allen Themes und Nebenseiten (`index.html`, `login_page.py`, `file_explorer.html`, `media_browser.html`, `devteam-report.html`).
- **Charts (Chart.js):** `setLcarsTheme()` synchronisiert `Chart.defaults.color`, `borderColor` sowie alle aktiven Chart-Achsen, Grid-Linien und Legenden dynamisch beim Theme-Wechsel (volle Lesbarkeit in Vision Glass Light Mode!).
- **Kiosk-Stabilität:** `font-variant-numeric: tabular-nums` auf Live-Vitals, Metriken, Stardate und Tabellen verhindert horizontales Zittern bei Wertänderungen; einheitlicher Tabellen-Hover in Dark & Light.

---

## 3. Messwerte Vorher vs. Nachher

| Metrik | Vorher (`PID 144000`, 9d21h) | Nachher (`PID 1050965`, nach Lasttest) | Veränderung |
|---|---:|---:|---|
| **Prozess-RSS (`ps`)** | 71,9 MB (+ 80,8 MB Swap) | **39,7 MB** (59,4 MB direkt nach Boot, 0 MB Swap) | **-45 % RSS**, kein Swap |
| **cgroup `MemoryCurrent`** | 659,0 MB (status: 1.020,8 MB) | **47,7 MB** idle / 187,9 MB nach vollem SQLite-Scan | **-93 %** idle / unter `MemoryHigh=180M` |
| **cgroup `MemoryPeak`** | **2,16 GiB** (`2.321.391.616 B`) | **58,1 MB** idle / **190,2 MB** nach Voll-Scan | **-91,8 % Peak-RAM** |
| **Threads (`NLWP` / `TasksCurrent`)** | **8** (2× Duplikate + ESPN-Poller) | **5** idle / **6** aktiv (1× History, 1× Alert, 1× Scanner, 1× AuthProxy, Main + max. 6 WSGI-Worker) | **0 Duplikate** |
| **CPU-Zeit** | 7h 19m 50s (2,3 % Dauerlast) | 0,55s Boot / ~0,85s über 2m17s Idle | **> 90 % Reduktion** |
| **Live-Poll-Größe & Intervall** | `/api/stats` **98,0 KB** / 3s + `/api/wakeword/status` / 400 ms | `/api/vitals` **1,96 KB** / 8s (~2,1 ms) | **-99,3 % Traffic** |
| **`GET /` HTML-Größe** | 796,9 KB | **382,5 KB** | **-52 %** |
| **systemd Guardrails** | keine (`infinity`) | `MemoryHigh=180M`, `MemoryMax=300M`, `CPUQuota=50%` | Aktiv & verifiziert |
| **`fitness-daemon.service`** | aktiv (8,4 MB RSS + 11,2 MB Swap) | **inactive / disabled** | **-19,6 MB** RAM+Swap |
| **`users.db` Größe** | 962,6 KB (75 User, 167 Svcs, 6.728 Audit) | **204,8 KB** (5 User, 33 Svcs, 1.000 Audit) | **-79 %** |
| **`~/.cloudflared/config.yml`** | 398 Zeilen (197 Regeln) | ~108 Zeilen (**52 Regeln**) | **-145 Müll-Regeln** |

### Verifizierte Kernrouten & Kiosk-Check

- `GET /` -> `200` (382 KB, vollständiges HTML, alle CSS/JS eingebunden, kein Jinja-Leak, kein `pollWakewordStatus`/`topCommBadge`)
- `GET /api/vitals` -> `200` (1.956 B, 2,1 ms)
- `GET /api/stats` -> `200` (97,7 KB, Legacy kompatibel)
- `GET /api/telemetry/ai` -> `200` (78,4 KB, 8,0 ms aus Cache)
- `GET /api/services/discovered` -> `200` (17,3 KB, 8,0 ms)
- `GET /api/disks` -> `200` (1.537 B)
- `GET /media-browser` -> `200` (10,3 KB), `GET /files` -> `200` (10,3 KB), `GET /api/pulsecast/downloads` -> `200` (4,6 KB)
- Lazy-Routen: `GET /api/devteam/stats` -> `200`, `GET /api/knowledge/stats` -> `200`
- Auth-Proxy `http://127.0.0.1:5050/` -> `404` (aktiv und erreichbar)
- JS-Syntaxcheck: `node --check static/js/lcars_dashboard.js` -> OK.

---

## 4. Offene Punkte

1. **`waitress` WSGI-Paket (optional):** `/usr/bin/python3` besitzt kein `pip`-Modul (Arch-System-Python, Regel 1 verbietet `sudo`). Der Dienst läuft bereits sauber über den eingebauten `BoundedWSGIServer` (`max_workers=6`). Falls gewünscht, kann ein Admin später einmalig `sudo pacman -S python-waitress` installieren – `app.py` erkennt `waitress` dann automatisch ohne Code-Änderung.
2. **Chromium-Kiosk-Reload:** `lcars-kiosk.service` war während des Umbaus `inactive (dead)` (nicht gestartet). Falls ein lokaler Browser-Tab noch die alte Seite aus dem Cache offen hat, einmal neu laden, damit die entfernten `/api/wakeword/status`-Polls auch clientseitig verschwinden.
3. **`cloudflared` Reload (optional):** `~/.cloudflared/config.yml` wurde auf 52 Regeln bereinigt; der nächste reguläre `cloudflared`-Restart übernimmt die kompakte Ingress-Liste (ein Backup liegt unter `~/.cloudflared/config.yml.pre-refactor.bak`).
4. **Google-Fit-OAuth (`fitness-daemon.service`):** Bleibt deaktiviert, bis der abgelaufene OAuth-Refresh-Token erneuert wird; die On-Demand-Routen `/api/fitness/*` sind über Lazy-Loading weiterhin erreichbar.

---

## 5. Geänderte, gelöschte & verschobene Dateien (Übersicht)

- **Geänderte Kerndateien (18):** `app.py`, `auth_proxy.py`, `auth_routes.py`, `device_routes.py`, `espn_service.py`, `ha_service.py`, `hermes_aux_service.py`, `login_page.py`, `permissions_service.py`, `pulsecast_routes.py`, `routellm_service.py`, `router9_service.py`, `scanner_service.py`, `tunnel_manager.py`, `user_service.py`, `static/js/lcars_dashboard.js`, `static/css/lcars.css`, `static/css/vision_glass.css`, `templates/index.html`, `templates/file_explorer.html`, `templates/media_browser.html`, `templates/devteam-report.html` (+ extern: `~/.config/systemd/user/agydashboard.service`, `users.db`, `~/.cloudflared/config.yml`).
- **Gelöscht (~120 Dateien):** Kompletter Voice-/Speech-Stack (`gemini_live_routes.py`, `jarvis_routes.py`, `jarvis_daemon*.py`, `kws.py`, `verify_jarvis_qa.py`, `static/jarvis.html`, `static/js/jarvis_ui.js`, `fixtures_audio/*`, `static/sounds/*`, 10 Voice-Tests), `fallback_handler.py`, `templates/base.html`, Backups/Logs/Test-Artefakte (`*.bak`, `TEST_REPORT_*.md`, `test_motion_alarm*`, 9 Ad-hoc-Testskripte, 4 tote Root-Skripte) sowie 60+ `docs/_probe_*` / `_verify_*` / `_gen_*`-Einwegskripte.
- **Nach `tests/` verschoben (32 Dateien):** `lcars_test_auth.py` + 31 verbleibende `test_*.py`.

---

## 6. Commit-Verlauf (`311458f..HEAD`)

```text
f428f08 style(a11y): fix WCAG AA contrast across all 8 themes, Vision Glass light mode, focus/disabled states, and charts
ca75a4c chore(P3-1): repo & DB hygiene — remove dead scripts/probes/backups, consolidate tests/, add audit_log retention
d64903c perf(P2-1/P2-2): add bounded 6-thread WSGI server, drop requests at startup, lazy-load secondary modules
7c6da8b fix(auth_proxy): make start_background thread-safe and remove duplicate import-time start in auth_routes
11071db fix(index): use empty dict for lazy nine_router_origin placeholder
938239f fix(index): provide lightweight template placeholders for lazy AI/services sections
b70faba fix(ha_service): remove unsupported timeout kwarg in get_solar_summary
137de3d perf(P1-4): set scanner interval to 1800s, skip self-probe 5000/5050, disable auto-tunnel creation
d0d4e6e perf(P1-2/P1-3): fix vcgencmd/yaml/routellm/gzip caches and optimize SQLite/HA hotspots
ac98f59 perf(P1-1): split /api/stats into lightweight /api/vitals + on-demand telemetry and tab-aware polling
4c09342 perf(P0-4): disable EspnScorePoller by default (on-demand) and disable fitness-daemon
f245010 perf(P0-3): add ffmpeg semaphore(2), mtime media_index cache, and thumb LRU pruning
b2c3203 fix(P0-2): eliminate double-import bug via DI and remove fallback_handler/DASHBOARD_HTML
26f9ba9 refactor(P0-1): remove Voice/Speech stack and wakeword polling completely
```

