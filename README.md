# agydashboard

Dashboard-Projekt, entwickelt mit Antigravity (`agy` CLI).

## Setup
- Repo: https://github.com/yash130384/agydashboard
- Lokal: `~/Projects/agydashboard`
- AGY.md verknüpft das Verzeichnis mit dem Antigravity-Projekt `agydashboard`.

## Dienste (Flask)
- `router9_service.py` — Telemetrie und Kosten-Herkunft aus `~/.9router/db/data.sqlite` (nur lesen, `mode=ro`, 10 s bzw. 45 s Cache). Details: [docs/9ROUTER_TOKEN_DASHBOARD.md](docs/9ROUTER_TOKEN_DASHBOARD.md)
- Endpoint: `GET /api/9router/token-origin` (Sektion `ai-info`)
- `routellm_service.py` — Routing-Verteilung (Weak/Strong) und Headroom-Token-Savings aus `journalctl` (nur lesen, 60 s Cache je Fenster)
- Endpoint: `GET /api/routellm/stats?window=1h|6h|12h|24h|7d|30d` (Sektion `ai-info`)
- UI: Sektion KI-INFO, Tortendiagramm der Modellverteilung + gestapelter Balken Original → Headroom-Ersparnis → Netto
- Datenlücke: Caveman/Prompt-Compression hat keinen Token-Zähler; das Segment wird nicht gezeichnet, sondern in der UI als Lücke ausgewiesen
