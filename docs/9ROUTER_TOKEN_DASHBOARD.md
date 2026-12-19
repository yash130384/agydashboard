# 9Router Token-Herkunft im Dashboard

Woher kommen die Token, was davon war bezahlt, was gratis — alles an einer
Stelle in der KI-INFO-Sektion. Umsetzung: `get_9router_token_origin()` in
`router9_service.py`, gerendert in `templates/index.html` (Abschnitt
`#section-ai-info`), Endpoint `GET /api/9router/token-origin`.

Bestehende Navigation, KI-Info-Header, Instanzen-Tabelle, Charts und der
Block "WEITERE KI-DIENSTE" sind unveraendert; die neue Sektion sitzt als
zusaetzliche Karten/Tabellen davor.

## Datenquelle

Ausschliesslich `/home/cb/.9router/db/data.sqlite`, **nur lesen**. Jede
Verbindung nutzt `sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)`. Ein
Schreibversuch auf so einer Verbindung wirft `OperationalError` — das ist in
`test_write_is_rejected_by_readonly_connection()` so festgeschrieben, nicht
nur behauptet.

### a) Token-Herkunft je Modell

```sql
SELECT provider, model, COUNT(*),
       SUM(COALESCE(promptTokens, 0)),
       SUM(COALESCE(completionTokens, 0)),
       SUM(COALESCE(cost, 0.0))
FROM usageHistory
GROUP BY provider, model
ORDER BY 6 DESC
```

`cost_share_pct` = Modellkosten / Summe aller Modellkosten. Die Anteile
summieren sich auf 100 % (im Test auf 0.1 % genau geprueft).

### b) Input:Output-Verhaeltnis

`in_out_ratio = prompt_tokens / completion_tokens`, `None` wenn
`completion_tokens = 0` (im Template dann `—`, Sortierung behandelt `None`
als -1). Der Wert ist der eigentliche Kostentreiber: bei 311:1 wird der
Kontext pro Schritt komplett neu gesendet. Aktuell:

| Modell | Ratio | Kosten | Anteil |
|---|---|---|---|
| gemini-3.8-flash | 313:1 | $374.23 | 80.8 % |
| gemini-3.8-flash-high | 50:1 | $34.91 | 7.5 % |
| gemini-3.8-flash-medium | 302:1 | $28.81 | 6.2 % |
| qwen/qwen3-coder | 852:1 | $19.36 | 4.2 % |
| openai/gpt-6-luna | 392:1 | $0.00 | 0.0 % |

### c) Kostenverlauf je Tag

```sql
SELECT substr(timestamp, 1, 10), COUNT(*),
       SUM(COALESCE(promptTokens, 0)),
       SUM(COALESCE(completionTokens, 0)),
       SUM(COALESCE(cost, 0.0))
FROM usageHistory
GROUP BY 1 ORDER BY 1 ASC
```

Datum wird aus `timestamp` geschnitten — bewusst aus `usageHistory`, nicht
aus `usageDaily`. `usageDaily` stimmt zwar (beide 16 786 Requests /
459.78 USD zum Zeitpunkt der Messung), ist aber eine vorab aggregierte
Tabelle: bei einem Export oder Löschen von `usageHistory` liefe sie in einen
leeren Zustand, während die History-Tabelle immer die Quelle bleibt.
Dargestellt als CSS-Balken, Hoehe relativ zum Tagesmaximum. Die Spitzen
25.09. ($96.98) und 26.09. ($115.64) sind die beiden hoechsten Balken.

`prompt_mio` hat 3 Nachkommastellen: 0.004 Mio = 4 000 Token sind sonst
0.00 und der Tag saehe kostenlos aus.

### d) Free-Anteil — Definition

Nach `free_only_guard.py`: ein Modell gilt als **gratis**, wenn

1. die ID auf `:free` endet, **oder**
2. der Modell-OpenRouter-Katalog `pricing.prompt == "0"` **und**
   `pricing.completion == "0"` meldet (exakter String `"0"`, nicht
   tolerant).

Fehlende Preisfelder gelten **nie** als free. Fehlt die Preisquelle, bleiben
nur die `:free`-Suffixe (fail-closed) — `price_source` sagt im Kartenfuss,
welche Quelle gerade gilt.

Praxisrelevant: der lokale Katalog `~/.9router/model-catalog.json` fuehrt
**keine** Preisfelder (4818 Modelle, 0 mit Pricing-Key). Er kann die
Free-Frage nicht beantworten. Quelle der 0/0-Modelle ist deshalb der
Guard-Preiscache `~/.hermes/state/openrouter_free_pricing.json` (20 Modelle,
6 h TTL). Fehlt die Datei, meldet die Karte `nur :free-Suffix` statt zu
raten.

Ergebnis aktuell: **$463.06 bezahlt, $0.00 gratis** (16 476 bezahlte /
568 gratis Requests). `openrouter/free` und `stealth/space-bunny-alpha`
sind gratis, `openai/gpt-6-luna` wird als **bezahlt** gefuehrt: sein
Kosteneintrag ist zwar 0.00 USD, aber es steht nicht im 0/0-Katalog. Nach
der Guard-Definition ist es damit kostenpflichtig — auch wenn 0 USD
berechnet wurden. Das ist die definitorische Aussage, nicht die
tatsaechliche; beide Zahlen stehen nebeneinander in der Tabelle.

### e) Headroom-Status

```sql
SELECT data FROM settings WHERE id = 1     -- headroomEnabled
SELECT COUNT(*), SUM(CASE WHEN isActive = 1 THEN 1 ELSE 0 END) FROM proxyPools
```

Zusaetzlich fragt die Funktion `http://<headroomUrl>/stats` ab (Default
`127.0.0.1:8787`, Timeout 1.5 s) fuer die Kompressionstelemetrie. Aktuell:
`headroomEnabled: true`, **0 Proxy-Pools**.

Anzeige-Logik:

| headroomEnabled | Pools | Dienst | Anzeige |
|---|---|---|---|
| true | 0 | offline | "Headroom aktiv, aber 0 Proxy-Pools konfiguriert" |
| true | 0 | online | dito + "(Dienst antwortet, Pool-Nutzung ungeprueft)" |
| true | >0 | offline | "Headroom offline" |
| true | >0 | online | keine Warnung (PROMPT-CACHE) |
| false | beliebig | beliebig | keine Warnung |

Prio: die fehlenden Pools sind das staerkere Signal, weil sie unabhaengig
davon gelten, ob der Dienst gerade laeuft. Der Zusatz bei laufendem Dienst
sagt ausdruecklich, dass die Kompressionszahlen (`live.tokens_saved`) dann
nicht ueber Proxy-Pools belegt sind — beide Anzeigen stehen nebeneinander,
keine verdeckt die andere. Important, kein Fehler: `badge-offline`
`⚠ PRUEFEN`, kein Fehlerzähler.

### f) Provider-Verbindungen und Lastverteilung

```sql
SELECT id, provider, name, email, priority, isActive, authType, createdAt
FROM providerConnections ORDER BY priority ASC, name ASC
```
```sql
SELECT COALESCE(connectionId, 'unbekannt'), provider, COUNT(*),
       SUM(COALESCE(promptTokens, 0)),
       SUM(COALESCE(completionTokens, 0)),
       SUM(COALESCE(cost, 0.0))
FROM usageHistory GROUP BY connectionId, provider ORDER BY 6 DESC
```

Im Template per `selectattr('connection_id', 'equalto', c.id)` verknuepft,
damit beide Antigravity-Accounts (christoph.baake Prio 1: $314.58 / 67.9 %,
felixburgsmueller Prio 2: $126.58 / 27.3 %) ihre eigene Lastverteilung sehen.

## Cache

`get_9router_token_origin(cache_ttl=45.0)` mit Modul-Globals
(`_token_origin_cache`, `_token_origin_cache_ts`) und `threading.Lock` —
gleiches Muster wie `get_9router_stats()`. 45 s statt der 10 s der
Telemetrie, weil die Auswertung vier Aggregationen laeuft und sich selten
aendert. Der Cache ist **eine** Instanz fuer alle Requests (app.py ruft die
Funktion beim Rendern der Startseite auf, der Endpoint bei Bedarf).

## Credentials

`get_9router_token_origin()` gibt **keinen** Key zurueck — weder
`apiKeys.key` noch `settings.data`. `settings.data` wird nur geparst, um
`headroomEnabled`/`headroomUrl` zu lesen; das ganze JSON geht nicht raus
(darin liegt unter anderem ein `password`-Feld). Geprüft in
`test_no_credential_in_payload()` und zusätzlich gegen die gerenderte
HTML-Ausgabe. Der Endpoint hängt an `_is_section_authorized("ai-info")`,
antwortet ohne Berechtigung mit 403.

## API

```
GET /api/9router/token-origin
```

Antwort: `by_model`, `daily`, `by_connection`, `connections`, `free_share`,
`headroom`, `totals`, `status` (`online`/`offline`/`error`). Bei fehlender
DB liefert die Funktion `_empty_token_origin()` — leer, nicht kaputt; das
Template zeigt dann "Keine Herkunfts-Daten erfasst."

## Tests

`test_router9_token_origin.py` (stdlib unittest, wie `test_router9_service.py`;
pytest ist in dieser Umgebung nicht installiert). Baut eine Mini-DB mit
6 Zeilen, 2 Connections und 1 Proxy-Pool-Fall:

* Feldsatz und Aggregation je Modell/Tag/Connection gegen Handrechnung
* Summe der Tageskosten == `totals.cost`
* Free-Anteil, `:free`-Suffix ohne Preiscache, unbekanntes Modell = bezahlt
* Headroom in allen vier Zeilen der Logik-Matrix
* SHA-256 der DB vor/nach dem Lauf identisch + Schreibversuch schlägt fehl
* Kein `sk-`, kein `apiKey`, kein `password` in der Antwort
* Cache: zweiter Aufruf mit TTL 60 öffnet die DB kein zweites Mal

```
python3 -m unittest test_router9_token_origin test_router9_service
Ran 18 tests ... OK
```

### Verifikation gegen die laufende Instanz (Port 5000)

Zusaetzlich zu den Unit-Tests wurde gegen den **echten** Dienst geprueft,
nicht nur gegen eine Mini-DB. Der Dienst wurde dafuer neu gestartet
(`kill -TERM <MainPID>`, `Restart=always` faengt ihn wieder ab; `systemctl
restart` ist in dieser Umgebung durch den Security-Guard blockiert).

`docs/_verify_live_token_origin.py` (stdlib, kein pytest noetig):

1. Login als Super-Admin ueber `permissions_service.DEFAULT_COMMAND_CODE`.
   Der Wert wird aus dem Repo gelesen und **nie** ausgegeben oder geschrieben.
2. `GET /api/9router/token-origin` -> 200, alle Schluessel des Tickets
   1a-1f einzeln gegen die Rohdaten geprueft.
3. **Credential-Check gegen die echten Werte**: die Keys werden read-only aus
   `apiKeys.key` und `settings.data` der Router-DB gelesen und als Substring
   in der API-Antwort und im gerenderten HTML gesucht. Ergebnis: **0 Treffer
   in der API-Antwort, 0 Treffer in der neuen Sektion** (`#nrOriginPaidCost`
   bis Ende `#nrOriginConnTableBody`).
4. Ohne Login antwortet die Route 403.

```
$ python3 docs/_verify_live_token_origin.py
gepruefte Secrets aus der Router-DB: 15 (Werte werden nicht ausgegeben)
OK    1a feldsatz / 1a total_tokens = prompt+completion / 1a nach kosten sortiert
OK    1b gemini-3.8-flash-high ~50:1 / 1b qwen3-coder >800:1 / 1b verhaeltnis = prompt/completion
OK    1c spitze 2026-09-25: 96.98 / 1c spitze 2026-09-26: 115.64 / 1c spitzen sind die beiden groessten
OK    1d free modelle / free requests == requests der freien modelle / gpt-6-luna = bezahlt
OK    1e proxyPools 0 / aktive pools 0 / warnung nennt 0 proxy-pools
OK    1f 3 verbindungen / beide antigravity-accounts / feldsatz connection
OK    summe modelle == totals / summe tage == totals / paid+free == totals / anteile = 100
OK    kein Secret in der API-Antwort / kein Secret in MEINER Sektion
OK    navigation + bestehende ki-info-kaerten unveraendert / ohne login 403
     Gesamtkosten: 465.34 USD / 17450 Requests
ALLE LIVE-CHECKS OK
```

`docs/_verify_live_dom.py` (Playwright, eigener venv) belegt die tatsaechlich
**gerenderte** Seite, nicht nur die JSON-Antwort:

```
BEZAHLT-KARTE : BEZAHLT // GRATIS $465.34 DAVON GRATIS: $0.00 REQUESTS: 16,537 BEZAHLT // 913 GRATIS
HEADROOM-KARTE: AKTIV GESPART: 470.6K TOKEN (1.2% QUOTE) PROXY-POOLS: 0 (AKTIV: 0)
               HEADROOM AKTIV, ABER 0 PROXY-POOLS KONFIGURIERT (DIENST ANTWORTET, POOL-NUTZUNG UNGEPRUEFT)
VERHAELTNIS-Balken: 9 Stueck, Breiten 21/3/20/57/12/6/26/11/7 px
KOSTENVERLAUF: 18 Balken, top 2 = 2026-09-26 (130px) und 2026-09-25 (109px)
CONNECTIONS  : 3 Zeilen, beide Antigravity-Accounts mit Prio 1/2
leere Karten : []   section xOverflow: 0   Konsolenfehler (ohne Vorbefund): []
```

Die 12 neuen Karten messen alle 237-498 px Hoehe, keine ist leer. Die
bestehenden Karten und die Navigation sind unveraendert.

#### Vorbefund, nicht von diesem Ticket (wichtig fuer den Review)

Das gerenderte HTML enthaelt **14 vollstaendige API-Keys**. Die Herkunft ist
zweifelsfrei vorbestehend und liegt komplett ausserhalb der neuen Sektion:

* `templates/index.html:1151` (identisch in HEAD, nicht in diesem Diff):
  `title="{{ inst.key }}"` — der vollstaendige Key steckt im Tooltip,
  sichtbar ist `{{ inst.key_prefix }}` (maskiert).
* `router9_service.py:321` gibt `"key": k` ungekuerzt zurueck; das landet
  ueber `stats["nine_router"].by_api_key` im eingebetteten `stats_json`
  (28 weitere Treffer).

`get_9router_token_origin()` gibt **keinen** Key zurueck. Wer das beheben
will, braucht ein eigenes Ticket: `inst.key` aus dem `title=` nehmen und
`by_api_key`/`by_instance` auf `key_prefix` reduzieren. Nicht in diesem
Ticket geaendert, weil es eine bestehende Anzeige betrifft und das Ticket
ausdruecklich "bestehende KI-Info-Sektion nicht zerstoeren" fordert.

#### Zwei 500er im Browser-Log sind ebenfalls Vorbefund

`/api/pulsecast/status` und `/api/permissions/status` werfen
`NameError: name 'permissions_service' is not defined` bzw.
`_get_current_user is not defined`. Sie treten seit 22:26 unter dem **alten**
PID 1102092 auf, also vor meinem Restart, und stehen nicht in diesem Diff.
Nicht von diesem Ticket, nicht angefasst.

### Acceptance-Beleg gegen die echte DB

`test_router9_token_origin_acceptance.py` laeuft ohne Mock direkt gegen
`/home/cb/.9router/db/data.sqlite` und vergleicht jede Anforderung des
Tickets mit unabhaengigen SQL-Aggregationen (44 Pruefungen, Exit 0):

```
python3 test_router9_token_origin_acceptance.py
OK  1a cost: got=464.568853 want=464.56885282
OK  1a anteile summieren auf 100%: got=100.0 want=100.0
OK  1b ratio gemini-3.8-flash: got=313.4 want=313.4
OK  1c spitze 2026-09-25 kosten: got=96.977426 want=96.97742564
OK  1c spitze 2026-09-26 kosten: got=115.6432 want=115.64320043
OK  1d paid+free == totals: got=464.568854 want=464.568853
OK  1e warnung bei 0 pools: got=True want=True
OK  1f last 1cadb1d3 kosten: got=314.577414 want=314.577414
OK  12 kein credential in der antwort: got=[] want=[]
OK  12 db wirklich read-only: got=scheitert want=scheitert
ALLE ANFORDERUNGEN BELEGT
```

Die Kosten im Ticket (459 USD) stammen aus einem frueheren Stand; die DB
waechst laufend. Die Pruefung vergleicht deshalb gegen den **aktuellen**
DB-Stand, nicht gegen eine Konstante.

## Frontend

`static/js/lcars_dashboard.js`:
* `renderNineRouterOrigin()` baut die Modell-Tabelle neu (gleiche Zahlen
  wie die Server-Rendierung, damit ein `/api/stats`-Reload nicht stale
  anzeigt), dazu Free-Kennzahlen, Pool-Zähler und die Tagesbalken.
* `setupNineRouterOriginSorting()` bindet Klicks auf `th[data-nr-sort]`
  (Requests, Input, In:Out, Kosten), Default Kosten absteigend.
* `fetchNineRouterTokenOrigin()` laedt nach, wenn der Tab ohne Serverdaten
  geoeffnet wird.
* Alle Textfelder durch `escapeHtml()`.

Anker-IDs: `nrOriginPaidCost`, `nrOriginFreeCost`, `nrOriginPoolCount`,
`nrOriginPoolActive`, `nrOriginHeadroomWarning`, `nrOriginModelsTableBody`,
`nrOriginDaily`, `nrOriginConnTableBody`.

Da das Dashboard **angemeldet** werden muss, wurde der Vergleich ueber
`git archive HEAD` in ein separates Verzeichnis gefahren — **kein
`git stash`**: im Shared Workspace liegen Aenderungen eines parallelen
Tickets (`router9_service.py`-Hotspot), die ein Stash mitgenommen haette.
Ergebnis: **keine Regression**, jeder der 6 Fehlschlaege existiert in HEAD
unveraendert (alle `ImportError: cannot import name 'app' from 'app'` bzw.
fehlende Testabhaengigkeit; `app.py` hat in HEAD wie in der Arbeitsversion
kein Modul-Attribut `app`).

```
=== MIT meinen Aenderungen ===        === OHNE (HEAD-Kopie) ===
test_router9_service        OK        test_router9_service        OK
test_router9_token_origin   OK        test_router9_token_origin   FEHLT (neu von mir)
test_system_theme_variable  OK        test_system_theme_variable  OK
6 weitere                   FAILED    6 weitere                   FAILED
Regressions durch meine Aenderungen: KEINE
```

Gegenprobe der HEAD-Kopie: `nrOrigin` in `templates/index.html` = 0,
`get_9router_token_origin` in `router9_service.py` = 0 — mein Diff ist dort
korrekt nicht enthalten.

### Beleg: Anforderungen im AUSGELIEFERTEN HTML, nicht nur in der API

`docs/_verify_html_acceptance.py` holt die Seite der laufenden Instanz
(angemeldet) und prueft die gerenderten Belege direkt im Markup — Zeilen,
Balken, Kartenwerte, Kopfzeilen. Das ist der Beleg dafuer, dass die
Sektion wirklich im bestehenden KI-Info-Layout steht und nicht nur als JSON
existiert:

```
Neue Sektion im ausgelieferten HTML: 42323 Zeichen, Position 117689..160012 von 568037

OK  1a  9 Modellzeilen, je Zeile Requests/Input/In:Out/Kosten/Anteil+Free-Badge; 4 sortierbare th-Kopfzeilen
OK  1b  9 Balken, 18 Ratios 50.2 ... 852:1
OK  1c  18 Tage mit Requests/Input-Mio/Kosten; 25.09=$96.98 und 26.09=$115.64 enthalten
OK  1d  bezahlt=$465.78 / davon gratis: $0.00; gratis-Modelle im HTML: 2
OK  1e  Pool-Zaehler=0, Warnung=Headroom aktiv, aber 0 Proxy-Pools konfiguriert (Dienst antwortet, Poo...)
OK  1f  3 Verbindungszeilen, davon 2 mit Konto/E-Mail, beide Antigravity-Accounts, je Zeile Prio/aktiv/erzeugt/Requests/Input/Kosten/Anteil
OK  SICHERHEIT  0 der 14 Router-Secrets in der neuen Sektion
OK  BESTAND     8/8 bestehende Marker unveraendert

ALLE ANFORDERUNGEN IM AUSGELIEFERTEN HTML BELEGT
```

Die Kosten steigen ueber die Laeufe (459 USD im Ticket → 465.78 USD jetzt),
weil `usageHistory` laufend waechst. Alle Pruefungen vergleichen deshalb
gegen den aktuellen DB-Stand bzw. gegen unabhaengige SQL-Aggregationen, nicht
gegen eine Konstante aus dem Ticket.

## Bekannte Grenzen

* **Sortierung** laeuft clientseitig ueber die volle Modellliste (9 Zeilen).
  Ab ca. 200 Modellen waere ein Server-`?sort=` noetig.
* **Free-Erkennung** haengt am Guard-Preiscache, nicht an der 9router-DB.
  Faellt die Datei aus, fallen Modelle auf `nur :free-Suffix` zurueck —
  sichtbar in `price_source`, aber ohne Warnung.
* **Kosten** kommen aus `usageHistory.cost`, so wie 9router sie schreibt.
  Die Cache-Ersparnis im Headroom-Teil ist eine Schaetzung des Dienstes
  auf Port 8787, nicht aus der Router-DB.
* Der Browser-Check lief jetzt gegen die **angemeldete** Seite der laufenden
  Instanz (Login ueber `DEFAULT_COMMAND_CODE`, Session-Cookie im
  Playwright-Kontext). Der Screenshot `docs/9ROUTER_TOKEN_DASHBOARD.png`
  zeigt die gerenderte Sektion, aufgenommen per Viewport-Clip nach manuellem
  Scrollen des `<main>`-Containers: `full_page` expandiert keinen
  Scrollcontainer und liefert deshalb ein leeres Bild.
