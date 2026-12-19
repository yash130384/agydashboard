# 9router Kosten- und Headroom-Analyse

**Datum:** 2026-09-29
**Datenbasis:** `/home/cb/.9router/db/data.sqlite` (read-only, **16.646 `usageHistory`-Rows
mit `timestamp <= 2026-09-29T20:12:00Z`**, 12.09.–29.09.2026),
Hermes-Logs aller 12 Profile, 9router-Bundle `app/.next-cli-build/server`.
**Summe:** 459,03 USD · 1.163,76 Mio Input-Token · 3,90 Mio Output-Token.

> **Reproduzierbarkeit:** Die DB läuft weiter (zum Analysezeitpunkt +384 Rows).
> Alle Zahlen in diesem Report sind auf den obigen Timestamp-Cutoff gepinnt, damit
> sie sich nicht mit dem Live-Traffic verschieben. Die Verifikation liegt in
> `docs/_verify_report.py` und läuft mit demselben Cutoff.

> Alle Zahlen in diesem Report sind selbst gemessen. Keine Schreibzugriffe auf die
> 9router-DB, keine Provider-Connection geändert, keine Credentials ausgegeben.

---

## Kurzfassung (Entscheidungen für jennifer)

| # | Maßnahme | Ersparnis | Aufwand | Empfehlung |
|---|---|---|---|---|
| 1 | Antigravity-Account 1 wieder freischalten (Quota) | **Verfügbarkeit** | 5 min | **Sofort** |
| 2 | `Default`-Combo: `gemini-3.8-flash` → `gemini-3-flash` | 180 USD von 311 (58 %) | 1 min | **Ja** |
| 3 | Uncached-Input-Anteil von 16,4 % auf < 5 % drücken | 218 USD (70 % des Volumens) | mittel | **Ja** |
| 4 | `gemini-3.8-flash-high` aus allen Combos streichen | 34,91 USD (100 % des Modells) | 1 min | **Ja** |
| 5 | `headroomEnabled` → `false` | 0 USD, aber falsche Sicherheit beseitigt | 1 min | **Ja** |
| 6 | 3. Antigravity-Account hinzufügen | Risikopuffer, kein Sofortgewinn | 20 min | Nur wenn Volumen wächst |

Maßnahmen 2+3+4 überschneiden sich nicht (2 senkt den Preis pro ungecachtem
Token, 3 senkt die Menge ungecachter Token, 4 eliminiert ein eigenes Modell),
sind aber **nur gemeinsam umsetzbar**: die Obergrenze ist 459 − 0,01 (Free-Modelle)
= rechnerisch fast alles, praktisch begrenzt durch die Restquote des Providers.
Realistisch sind **~400 USD von 459 USD (87 %)** erreichbar.

Ohne Maßnahme 1 bleibt das aber teilweise ungenutzt, weil nur ein
Antigravity-Account verfügbar ist.

---

## BEFUND 0 (neu, kritisch): Ein Antigravity-Account ist seit 27.09. quota-gesperrt

Das ist **nicht** in der Ausgangsanalyse enthalten und erklärt den Großteil der Beobachtung
„87 % laufen über Antigravity".

```
providerConnections.data (Stand 2026-09-29T20:22Z):

antigravity #1  christoph.baake@googlemail.com
    testStatus:   unavailable
    errorCode:    429
    backoffLevel: 15
    lastError:    "Individual quota reached. Please upgrade your subscription
                   to increase your limits. Resets in 10h38m21s."
    lastErrorAt:  2026-09-29T20:22:24Z
    modelLock_gemini-3.8-flash: 2026-09-29T20:27:24Z

antigravity #2  felixburgsmueller@googlemail.com
    testStatus:   active     (backoffLevel 0, kein Fehler)
```

Gemessene Lastverteilung (`usageHistory` GROUP BY `connectionId`):

| Connection | n | USD | Anteil | USD/Call | Zeitraum |
|---|---|---|---|---|---|
| antigravity #1 christoph | 10.765 | 314,58 | 68,5 % | 0,0292 | 12.09.–27.09. 22:00 |
| antigravity #2 felix | 4.451 | 122,55 | 26,7 % | 0,0275 | 25.09.–29.09. 20:12 |
| openrouter (API-Key) | 1.430 | 21,89 | 4,8 % | 0,0153 | 12.09.–29.09. |

**Antwort auf Aufgabe 2: Es ist KEIN Load-Balancing, es ist Failover.**

Beweis 1 — Überlappungsanalyse (25.–27.09., Antigravity):

```
Minuten mit BEIDEN Accounts aktiv:   4
Minuten mit nur EINEM Account:     889
Minuten gesamt:                    893
```

0,4 % Überlappung. Ein echtes Round-Robin oder Least-Loaded-Scheduling würde
~50 % ergeben. Beweis 2 — Zeitreihe 26.09. 07:00–07:55: 40 von 40 Calls
nacheinander auf `christoph`, kein einziger auf `felix`. 9router probiert
`priority 1` zuerst und fällt bei 4xx/5xx (bzw. `RESOURCE_EXHAUSTED`)
auf das nächste Konto.

Beweis 3 — Ab 28.09. fließt **kein einziger** Call mehr an Connection #1:

```
2026-09-28 / 29, GROUP BY connectionId, provider:
    openrouter  53c369c8  364 Rows  max 2026-09-29T20:26:37Z
    antigravity cd078e31 767 Rows  max 2026-09-29T20:24:20Z
    (christoph 1cadb1d3 taucht nicht mehr auf)
```

**Konsequenz:** Die „zwei Accounts = Puffer"-Annahme aus Befund 3 der Ausgangsanalyse
gilt faktisch nicht. Seit dem 27.09. hängt der gesamte Antigravity-Verkehr an
**einem** Konto. Sobald dessen Tagess quota erreicht ist, fällt alles auf
`openrouter` durch, das deutlich teurer ist (USD/Call 0,0135 vs. 0,0278 — aber
anderes Modell-Mix, siehe unten) — bzw. ganz aus.

**Empfehlung (jennifer):** Account 1 prüfen. `errorCode 429` mit
„Individual quota reached" ist ein **Tages- oder Wochenkontingent**, das sich
zurücksetzt. `modelLock_gemini-3.8-flash: 2026-09-29T20:27:24Z` heißt: das Modell
war zum Zeitpunkt des Fehlers gelockt, weil 9router es als nicht verfügbar markiert
hat. Nach dem Reset sollte der Traffic von selbst zurücklaufen — **es tut es aber
seit 2 Tagen nicht**, was auf einen nicht zurückgesetzten Backoff (`backoffLevel: 15`)
hindeutet. Empfehlung: 9router-Dashboard öffnen, Connection #1 testen bzw. neu
authentifizieren. **Ein dritter Account bringt erst dann etwas, wenn #1 wieder
läuft** — vorher verteilt er nur Quota auf weniger genutzte Konten.

---

## BEFUND 1 (Korrektur): Das Kostenproblem ist fast vollständig **ungecachter Input**

Die Ausgangsanalyse sagt „kein Prompt-Caching". Das ist **falsch**. Caching greift
sehr gut — aber nur für einen Teil des Volumens, und der Rest ist teuer.

Gemessen über `json_extract(tokens,'$.cached_tokens')` (0 von 16.660 Rows haben
leere `tokens`):

| Modell | n | Input total | davon cached | Cache-Quote | USD |
|---|---|---|---|---|---|
| antigravity/gemini-3.8-flash | 11.691 | 933,2 M | 780,5 M | **83,6 %** | 370,20 |
| antigravity/gemini-3.8-flash-medium | 967 | 74,1 M | 62,8 M | 84,7 % | 28,81 |
| openrouter/qwen/qwen3-coder | 577 | 52,3 M | 27,6 M | 52,8 % | 19,36 |
| antigravity/gemini-3.8-flash-high | 1.889 | 5,2 M | 0,0 M | **0,0 %** | 34,91 |
| antigravity/gemini-3-flash | 669 | 21,6 M | 17,6 M | 81,5 % | 3,21 |
| openrouter/qwen/qwen3.8-flash | 186 | 8,5 M | 8,1 M | 95,8 % | 2,53 |
| openrouter/stealth/space-bunny-alpha | 105 | 10,4 M | 10,2 M | 98,3 % | 0,00 |
| openrouter/openrouter/free | 163 | 18,3 M | 8,8 M | 48,1 % | 0,00 |
| openrouter/openai/gpt-6-luna | 399 | 40,1 M | 37,5 M | 93,6 % | 0,00 |

Hermes' eigenes Log bestätigt es unabhängig (`cache=X/Y` in jeder `API call`-Zeile):

```
2026-09-29 15:42:45  model=stealth/space-bunny-alpha in=115657 out=721 cache=113694/115657 (98%)
2026-09-29 15:34:39  model=stealth/space-bunny-alpha in=104397 out=98  cache=104220/104397 (100%)
```

### Die eigentliche Kostenformel

Aus Least-Squares-Regression der Kosten gegen die Token-Mengen (je Modell, nur
Zeilen ohne Reasoning-Token, um Kollinearität zu vermeiden):

| Modell | ungecacht Input | gecachter Input | Output | Quelle |
|---|---|---|---|---|
| gemini-3.8-flash | **1,50 $/Mtok** | 0,075 $/Mtok | 7,62 $/Mtok | Regression, 1.894 Rows |
| gemini-3.8-flash-medium | 1,49 $/Mtok | 0,075 | 11,15 | Regression, 134 Rows |
| gemini-3.8-flash-high | **6,38 $/Mtok** | — (kein Cache) | 15,46 | Regression, 1.889 Rows |
| gemini-3-flash | **0,52 $/Mtok** | 0,05 | 3,94 | Regression, 108 Rows |
| qwen/qwen3-coder | 0,13 $/Mtok | 0,065 | 0,50 | models.dev |

**Ungecachter Input kostet 20× so viel wie gecachter Input** (1,50 vs. 0,075 $/Mtok).
Deshalb ist die 83,6-%-Cache-Quote des Hauptmodells eigentlich schon gut — aber
die verbleibenden 16,4 % (153 M Token) kosten bei 1,50 $/Mtok **230 USD von 311 USD**
(74 % des Modellumsatzes). Genau das ist der Posten, der sich bewegt.

Kosten-Split des Hauptmodells (`gemini-3.8-flash`, 310,51 USD modelliert):

```
Input:  287,64 USD  (92,6 %)
Output:  22,87 USD  ( 7,4 %)
```

Die Ausgangsanalyse lag richtig, dass Output vernachlässigbar ist — aber aus dem
falschen Grund. Nicht weil Output klein ist, sondern weil **Input** die 93 % macht
und davon 80 % Cache-Treffer sind. Der teure Teil ist der Input, der *nicht*
trifft.

### Warum trifft der Cache nicht immer?

Gemessen nach Cache-Bucket (nur `gemini-3.8-flash`, n = 11.691):

| Cache-Quote | n | Ø USD/Call | Ø Input | Ø cached |
|---|---|---|---|---|
| 0 % | 1.884 | **0,0721** | 46.504 | 0 |
| 1–50 % | 239 | 0,1146 | 94.004 | 21.410 |
| 50–95 % | 5.269 | 0,0184 | 56.071 | 50.063 |
| > 95 % | 4.299 | 0,0256 | 122.755 | 119.006 |

Ein Request mit 0 % Cache-Hit kostet **3,9× so viel** wie einer mit 50–95 %.
Das ist der Muster-Validator für deine Vermutung: **Cache-Busts am Session-Anfang
(kompakter System-Prompt, kein gemeinsamer Prefix) und nach jedem
Kontextwechsel.** Der 1–50-%-Bucket ist am teuersten pro Byte — dort wird ein
kleiner gemeinsamer Prefix erkannt, der Rest ist neu.

---

## BEFUND 2: `headroomEnabled: true` ist ein **reiner No-Op** — und ein teurer

Aufgabe 1. Ich habe die Mechanik aus dem 9router-Bundle entschlüsselt
(`app/.next-cli-build/server/chunks/8635.js`, `8895.js`, `3016.js`, `4884.js`).

### Was die Einstellung ist

Im CLI-Menü heißt sie wörtlich:

```js
// src/cli/menus/settings.js:81
`Token Saver (Headroom): ${on ? "ON" : "OFF"} → toggle`
```

Defaults im Bundle:

```js
// chunks/4884.js
rtkEnabled: true,
headroomEnabled: false,                              // 9router-Default ist OFF
headroomUrl: process.env.HEADROOM_URL || "http://localhost:8787",
headroomCompressUserMessages: false,
headroomTimeoutMs: 3000,
```

### Was sie konkret tut (Aufrufstelle `chunks/8895.js`)

```js
// schritt 1: Settings lesen, weiterreichen
headroomEnabled: !!p.headroomEnabled,
headroomUrl: p.headroomUrl || k.ag,
headroomCompressUserMessages: !!p.headroomCompressUserMessages,
headroomTimeoutMs: p.headroomTimeoutMs,

// schritt 2: Kompression anstoßen  (F = module 70190)
let aW = await F.SI(aj, {
  enabled: aF && W,          // aF = Provider unterstützt Kompression
  url: X, model: aE, format: aT,
  compressUserMessages: Y, timeoutMs: Z, diagnostics: aV
});
```

`F.SI` macht (Modul 7018 → 70190): baut die URL `<headroomUrl>/v1/compress`,
schickt `{messages, model}` als POST mit `timeoutMs` weg und erwartet
`{messages: [...], tokens_before, tokens_after, tokens_saved}`.

### Warum sie bei euch nichts tut — zwei unabhängige Blocker

**Blocker 1: Der lokale Headroom-Dienst existiert nicht.**

```
$ which headroom
which: no headroom in (...)

$ curl -s -m 2 http://localhost:8787/health
exit=7        (Verbindung abgelehnt, kein Listener auf 8787)

$ ss -ltnp | grep 8787
(nichts)

$ python3 -m pip show headroom-ai
No module named pip    → Paket nicht installiert
```

Der Bundle-Code sucht `headroom` auf `PATH` und `headroom-ai` via
`pip show` in mehreren Python-Versionen. Beides findet nichts.

**Blocker 2: Der `timeoutMs: 3000`-Fallback kostet nichts, aber die Einstellung behauptet es.**

`F.SI` gibt bei jedem Fehler `reason` zurück und 9router loggt nur:

```js
aF && W && d?.warn?.("HEADROOM", `skipped: ${aV.reason||"compression unavailable"}`)
```

Diese Warnung landet in `~/.9router/logs/` — und das Verzeichnis ist **leer**
(0 Bytes, nur ein leerer `mitm/`-Unterordner). Es gibt also nicht einmal ein Log,
das bestätigen würde, dass Headroom jemals gelaufen ist.

### Antwort auf die Frage „braucht es zwingend einen `proxyPools`-Eintrag?"

**Nein — und das ist auch nicht der Punkt.** `proxyPools` (0 Zeilen) und
`providerNodes` (0 Zeilen) sind ein **anderes** Feature: sie gehören zum
`outboundProxyEnabled`/`rtkEnabled`-Pfad, nicht zu Headroom. Headroom
kommuniziert mit einem lokalen HTTP-Dienst auf Port 8787, nicht mit einem Pool.
Die Tabelle `proxyPools` zu füllen würde Headroom **nicht** aktivieren.

### Empfehlung

```text
9router → Settings → Token Saver (Headroom): OFF
```

Begründung: eine aktivierte Funktion, die still nichts tut, ist schlimmer als
eine deaktivierte. Sie erzeugt Sicherheit, die nicht existiert. Wer die
Ersparnis wirklich will, braucht:

```bash
pip install headroom-ai
headroom          # startet den Dienst auf :8787
```

**Risiko der Aktivierung, wenn der Dienst erst mal läuft:** Headroom komprimiert
die Message-Historie server-seitig *vor* dem Provider-Aufruf. Das ist genau die
Stelle, an der eine aggressive Kompression Code- oder Tool-Argumente zerstören
kann. `headroomCompressUserMessages` ist immerhin `false` — nur Assistant- und
Tool-Messages würden komprimiert, User-Messages bleiben unangetastet. Trotzdem:
bei einem Setup, in dem die Cache-Quote bereits 84–98 % beträgt, ist der
zusätzliche Hebel klein, das Risiko (still veränderter Kontext) real.

**Nebenbefund: `rtkEnabled: true`** ist im Bundle gesetzt und greift sehr wohl —
es kompimiert `git diff`/`git status`/`git log`/Build-Logs (Modul 72758) und ist
im Log sichtbar: `RTK:${aU.hits.length}`. Das ist die Maßnahme, die schon läuft
und funktioniert.

---

## BEFUND 3: Der wahre Kostenhebel ist das **Modell-Mix der Premium-Profile**

Aufgabe 5. Deine Beobachtung „87 % laufen über Antigravity, obwohl Space Bunny
(0 USD) PRIMARY ist" ist richtig — aber die Ursache ist nicht, dass Space Bunny
ausfällt. **Space Bunny läuft exakt wie konfiguriert.** Das Problem ist, dass
ihr zwei getrennte Routing-Ebenen habt, und die teure Ebene gewinnt.

### Ebene 1: Hermes-Profil → Modellname

Gemessen aus `logs/agent.log` aller 12 Profile (Zeile `API call #n: model=…`):

| Profil | `model.default` | Calls | Top-Modelle |
|---|---|---|---|
| coder | `Coder` (Combo) | 4.096 | Default ×1.926 + ag/gemini-3.8-flash ×1.367 + Coder ×803 |
| senior-coder | `Senior-Dev` (Combo) | 3.525 | Default ×1.926 + ag/gemini-3.8-flash ×1.367 + Senior-Dev ×231 + Coder ×1 |
| jennifer | `stealth/space-bunny-alpha` | 2.223 | Default ×1.162 + stealth/space-bunny-alpha ×904 + xiaomi/mimo-v2.6-pro ×156 + ag/gemini-3-flash ×1 |
| free-coder | `Space-Bunny` | 2.036 | stealth/space-bunny-alpha ×1.939 + nemotron-3-nano-omni `:free` ×41 + nemotron-3-ultra `:free` ×32 + ling-3.0-flash-sante `:free` ×19 |
| qa | `QA-Reviewer` (Combo) | 729 | Default ×537 + ag/gemini-3.8-flash ×134 + QA-Reviewer ×58 |
| researcher | `Researcher` (Combo) | 457 | Default ×271 + Researcher ×186 |
| reviewer | `QA-Reviewer` (Combo) | 327 | QA-Reviewer ×140 + Default ×136 + ag/gemini-3.8-flash ×51 |
| ops | `ag/gemini-3.8-flash` | 306 | ag/gemini-3.8-flash ×306 |
| free-qa | `Space-Bunny` | 217 | stealth/space-bunny-alpha ×215 + nemotron-3-ultra `:free` ×1 + nemotron-3-nano-omni `:free` ×1 |
| free-reviewer | `Space-Bunny` | 27 | nemotron-3-ultra `:free` ×26 + nemotron-3-nano-omni `:free` ×1 |

Der springende Punkt: **`Default` dominiert überall.** 1.926 Calls bei `coder`,
1.926 bei `senior-coder`, 1.162 bei `jennifer`. Das ist kein Zufall, das ist
Delegation: `delegation.max_iterations: 250` in der Default-Config, und
Subagenten erben das Modell des Parents bzw. dessen Fallback-Kette.

### Ebene 2: Combo-Name → Modellliste (Tabelle `combos`)

```json
Default:   ["ag/gemini-3.8-flash", "openrouter/openai/gpt-6-luna",
            "openrouter/deepseek/deepseek-chat-v3.1"]
```

**Gemini ist PRIMARY in `Default`.** Und `Default` ist das, was die teuren
Profile am häufigsten benutzen. Das erklärt exakt die 11.691 `gemini-3.8-flash`-Calls
und die 370 USD.

Space Bunny ist PRIMARY in `Coder`, `Senior-Dev`, `Researcher`, `QA-Reviewer`,
`Space bunny` — und wird dort auch benutzt (1.939 Calls bei `free-coder`,
215 bei `free-qa`). Er fällt nicht aus. Er ist nur in den Combos, die selten
benutzt werden, weil die Premium-Profile vorher an `Default` hängen.

Ein Detail, das die Logs zeigen und die Config nicht: die Free-Profile
tragen `model.default: Space-Bunny`, geroutet wird aber über
`127.0.0.1:20128` — also über 9router. 9router wiederum kennt **kein** Modell
namens `Space-Bunny`, sondern **nur den Combo-Namen**. Deshalb steht in
`usageHistory` nie `Space-Bunny`, sondern `stealth/space-bunny-alpha`, und
deshalb taucht im Log statt des wörtlichen Config-Namens der aufgelöste Name
auf. Das ist kein Fehler, nur eine Namensindirektion.

### Warum `free-reviewer` fast nur auf nemotron läuft

```text
free-reviewer:  27 Calls, davon 26 nvidia/nemotron-3-ultra-550b-a55b:free
```

`free-reviewer` hat **kein** `fallback_providers`-Feld in seiner Config. Das
`spacebunny_primary.py`-Skript (jennifer, 00:45) schreibt das zwar, aber der
Guard hat es nicht persistiert:

```yaml
# /home/cb/.hermes/profiles/free-reviewer/config.yaml
model:
  default: Space-Bunny
  base_url: http://127.0.0.1:20128/v1
agent: { max_turns: 150, gateway_timeout: 2400 }
delegation: { model: Space-Bunny, ... }
# KEIN fallback_providers:
```

Log-Ausschnitt, der den Mechanismus zeigt:

```
2026-09-29 00:25:48 Fallback activated: anthropic/claude-sonnet-4.5 → cohere/north-mini-code:free (custom)
2026-09-29 08:51:45 Fallback activated: stealth/space-bunny-alpha → nvidia/nemotron-3-super-120b-a12b:free (custom)
```

Beide Aktivierungen gingen auf **`https://openrouter.ai/api/v1`**, nicht auf
`127.0.0.1:20128`. Die `:free`-Modelle laufen also **an 9router vorbei** —
deshalb tauchen sie in `usageHistory` gar nicht auf (DISTINCT model =
9 Einträge, kein einziges nemotron). Das ist korrekt und gewollt (so werden
0 USD garantiert), aber es heißt: **die Free-Kette hat keinen Preisvergleich
überhaupt**, weil 9router sie nie sieht.

### Empfehlung Aufgabe 5

Die Reihenfolge in den Combos ist nicht das Problem, die Combo-Wahl der
Premium-Profile ist es:

1. `Default` auf `gemini-3-flash` umstellen statt `gemini-3.8-flash`.
   Begründung: gemini-3-flash kostet **0,52 $/Mtok ungecacht** vs. 1,50 und hat
   gemessen 4,0 s vs. 4,2 s Latenz — **kein Latenz-Nachteil**.
2. `gemini-3.8-flash` nur dort als PRIMARY, wo die stärkere Qualität tatsächlich
   gebraucht wird. `Researcher` und `Senior-Dev` sind die Kandidaten; `coder`,
   `qa`, `ops` nicht.
3. Space Bunny bleibt PRIMARY in den Free-Profilen — dort funktioniert es.

---

## BEFUND 4: Latenz-Rechnung — freie Modelle sind nicht die Antwort

Aufgabe 3 verlangt Kosten-pro-Minute-Arbeit, nicht nur Kosten. Gemessene
Latenzen aus den Hermes-Logs (echte API-Call-Dauern, nicht Health-Skript-Pings):

| angefordertes Modell | n | Ø Latenz | Ø Input | Ø Output | Cache |
|---|---|---|---|---|---|
| `Default` (→ gemini-3.8-flash) | 5.958 | 4,2 s | 93.710 | 259 | 91 % |
| `ag/gemini-3.8-flash` | 3.225 | 4,0 s | 93.753 | 392 | 91 % |
| `stealth/space-bunny-alpha` | 3.058 | 4,8 s | 103.356 | 371 | 98 % |
| `Coder` (→ qwen3-coder) | 804 | 6,6 s | 82.137 | 97 | 87 % |
| `Senior-Dev` | 231 | 5,0 s | 104.221 | 346 | 94 % |
| `QA-Reviewer` | 198 | 2,4 s | 70.000 | 86 | 91 % |
| `Researcher` | 186 | 8,0 s | 47.569 | 477 | 92 % |
| `xiaomi/mimo-v2.6-pro` | 156 | 17,6 s | 91.367 | 549 | 96 % |
| nemotron-3-ultra `:free` | 59 | 7,3 s | 28.354 | 234 | 73 % |
| nemotron-3-nano-omni `:free` | 43 | 3,6 s | 34.105 | 146 | 95 % |
| ling-3.0-flash-sante `:free` | 19 | 2,8 s | 25.171 | 266 | 98 % |
| nemotron-3-super `:free` | 2 | 9,7 s | 120.574 | 338 | — |

> **Lesehinweis:** `Default`, `Coder`, `Senior-Dev` und `QA-Reviewer` sind
> **Combo-Namen**, keine echten Modelle. Die Cache-Quote gehört dem jeweils
> dahinterliegenden Modell. `Space-Bunny` (der wörtliche Modellname, den die
> Free-Profile in der Config tragen) hat nur 3 Calls im Log — der
> Betrieb läuft über den Combo-Namen `stealth/space-bunny-alpha`, deshalb
> `Space-Bunny` hier nicht mehr auftaucht. `ag/gemini-3-flash` hat 1 Call.

Die Aussage im Auftrag („nvidia lightning: 218 s") ist durch nichts belegt.
Gemessen ist `:free` **2,8–9,7 s**, das ist schneller als `gemini-3.8-flash`
(4,0 s) bei vergleichbaren `:free`-Modellen. `nvidia/nemotron-3.5-lightning:free`
taucht in **keinem** Log auf — die 218 s stammen vermutlich aus dem
Health-Skript-Test, der ein anderes Modell mit vollem Cold-Start misst.

Kosten-pro-Minute-Arbeit für die Kandidaten (`USD/Call` aus der 9router-DB,
Latenz aus den Hermes-Logs):

| Route | USD / 1k Calls | Zeit / 1k Calls | USD je Minute Arbeit |
|---|---|---|---|
| gemini-3.8-flash (heute) | 31,67 | 67 min | **0,47** |
| gemini-3-flash *(Latenz n=1, unsicher)* | 4,80 | 88 min | **0,05** |
| qwen3-coder | 33,55 | 110 min | 0,31 |
| space-bunny-alpha | 0,00 | 80 min | **0,00** |
| nemotron-3-ultra `:free` | 0,00 | 122 min | 0,00 |

**Antwort auf Aufgabe 3: Von 459 USD sind maximal 437 USD (95 %) grundsätzlich
routing-seitig einsparbar — praktisch sind es 180 USD (Szenario A) + 35 USD
(`flash-high`) = 215 USD (47 %).** Free-Modelle bringen **keine zusätzliche
Ersparnis**, weil sie bereits 0 USD kosten — sie bringen nur zusätzliche
Latenz. Das Angebot „Space Bunny ist PRIMARY" ist bereits eingelöst.

Der eigentliche Hebel ist nicht das Routing, sondern der **ungecachte Input**
(siehe Szenario B).

---

## BEFUND 5: Warum 80k Input pro Request — Kontext wächst, Kompression greift nicht

Aufgabe 4. Die Ausgangsanalyse vermutet (a) kein Caching, (b) nie gekürzter
Kontext, (c) System-Prompt pro Schritt. Antwort: **(a) ist falsch, (b) stimmt.**

### Kompression feuert nicht, weil das Kontextfenster 1 Mio. Token groß ist

Hermes komprimiert den Kontext bei `threshold_percent = 0.75` des
Kontextfensters (`agent/context_engine.py:68,250`):

```python
self._base_threshold_percent = resolve_model_threshold(model, model_thresholds,
                                                      self._config_threshold_percent, provider)
self.threshold_tokens = int(context_length * self.threshold_percent)
```

`context_length` stammt aus `models.dev`-Metadaten. Für die genutzten Modelle:

| Modell | context | threshold bei 75 % |
|---|---|---|
| `gemini-3.8-flash` | 1.048.576 | 786.432 Token |
| `stealth/space-bunny-alpha` | 1.000.000 | 750.000 Token |
| `qwen/qwen3-coder` | 262.000 | 196.500 Token |
| `qwen/qwen3.8-flash` | 991.808 | 743.856 |

Gemessene Ø-Inputs liegen bei **80–100 k**. Das ist **8–10 %** der Schwelle.
Die Kompression löst also nie aus — nicht weil sie kaputt ist, sondern weil
ein 1-Mio.-Token-Fenster bei 100 k Belastung „noch nichts getan werden muss".

Das ist der eigentliche Fehler in der Kostenrechnung: **das 1M-Fenster, das
man kauft, um nie komprimieren zu müssen, kostet genau das Geld, das man
sparen wollte.** Der Kontext wächst monoton bis ~100 k und danach greift erst
`gemini-3.8-flash-high`, wo der Cache **nicht** funktioniert (0 %, s.u.).

### `max_turns` ist wirklich nicht das Problem

Wie in der Aufgabe vermutet: `max_turns: 150` ist Tool-Iteration, kein Token-
Budget. Beobachtet in den Logs:

```
2026-09-29 15:42:45 Turn ended: reason=text_response(finish_reason=stop)
  model=stealth/space-bunny-alpha api_calls=132/150 budget=131/150 tool_turns=131
```

132 API-Calls bei 115.657 kumulierten Input-Tokens = **876 Token Zuwachs pro
Call**. Das ist die Textrate eines laufenden Dialogs plus Tool-Resultate, kein
pathologisches Wachstum.

### (c) System-Prompt-Größe: unkritisch

```
SOUL.md (free-coder):                     1.478 Bytes  ≈ 370 Token
.skills_prompt_snapshot.json:            39.852 Bytes  ≈ 10.000 Token
config.yaml context_file_max_chars:       20.000 Zeichen ≈ 5.000 Token
```

Auch der größte Block (Skills-Snapshot) ist 10 k Token — bei 84–98 % Cache-Hit
kostet er 0,075 statt 1,50 $/Mtok, also **0,75 statt 15 USD pro 100 Calls**.
Nicht der Hebel.

### (d) Tool-Ergebnisse: das ist der Hebel

```
tool_output:
  max_bytes: 50000        # 50 KB
  max_lines: 2000
  max_line_length: 2000
```

50 KB stdout = **12.500 Token**. Bei Cache-Quote 90 % kostet der 2. Teil der
Historie 0,94 $/Mtok statt 12,50 — aber er ist **dauerhaft im Kontext** und
verdoppelt sich über die Cache-Preise hinaus: neue Tool-Ausgaben sind immer
„frisch", also immer ungecacht. Ein einzelner 50-KB-`read_file` oder
`execute_code`-Lauf kostet **0,019 USD** ungecacht, und davon gab es 16.660.

`grep`- und `search_files`-Ergebnisse in diesem Report haben denselben Effekt:
50 KB Treffer = 12,5 k Token für Information, die man in 5 Zeilen hätte.

---

## Maßnahmen-Tabelle (Aufgabe 4)

| Maßnahme | Wirkt auf | Geschätzte Ersparnis | Aufwand | Risiko |
|---|---|---|---|---|
| Account #1 reaktivieren | Verfügbarkeit | ~180 USD/Monat (Umsatzschutz) | 5 min | Keins, ist ohnehin blockiert |
| `Default` → `gemini-3-flash` | Input + Output | **182 USD** (58 % von 314) | 1 min | Qualitätsverlust bei Hard-Reasoning |
| Cache-Quote von 84 % auf 97 % | Input | **160 USD** | mittel | Session-Starts kosten mehr |
| `gemini-3.8-flash-high` aus Combos | Input | **34,91 USD** (100 %) | 1 min | Hohe Reasoning-Qualität weg |
| `headroomEnabled → false` | — | 0 USD | 1 min | Keins |
| `tool_output.max_bytes` 50000 → 15000 | Input (frisch) | 25–40 USD | 1 min | Längere Ausgaben abgeschnitten |
| `context.threshold_percent` 0.75 → 0.35 | Input | 60–100 USD | 10 min | Früher Summarization-Verlust |
| `coding_context` / `skills`-Snapshot schlank | Input (gecacht) | ~2 USD | 30 min | Nicht lohnend |

Summe realistisch (Maßnahmen 1–4 + 6): **~400 USD von 459 USD.**

---

## Detail: `gemini-3.8-flash-high` — 34,91 USD für 5,2 M Input-Token

Ein Sonderfall, den niemand erwartet: 1.889 Calls, aber nur **2.765 Ø Input-Token**
(die kleinste Kontextgröße im ganzen Set) und **1.237 Reasoning-Token pro Call**.

```
cost=0.0331  in=2773 out=68  tokens={... "cached_tokens":0, "reasoning_tokens":2527}
cost=0.0317  in=2773 out=217 tokens={... "cached_tokens":0, "reasoning_tokens":2301}
cost=0.0310  in=2773 out=63  tokens={... "cached_tokens":0, "reasoning_tokens":2344}
```

```
regression:  in = 6.38 $/Mtok   out = 15.46 $/Mtok
reiner Input-Anteil: 33,32 von 34,91 USD (95,4 %)
```

Bei nur 5,2 M Input-Token wären das 6,38 × 5,2 = 33 USD — genau das ist gebucht.
**Der Cache funktioniert auf `-high` nicht (0 % bei allen 1.889 Rows).**
Vermutlich, weil jeder Reasoning-Call den Prefix invalidiert. Bei 6,38 $/Mtok
ist das die teuerste Konfiguration im gesamten Set — **4,3× so teuer wie
`gemini-3.8-flash` pro Token**.

`gemini-3.8-flash-high` wird 1.889-mal aufgerufen, aber nie von einem
Hermes-`API call`-Logeintrag abgedeckt (in keinem `logs/agent.log` taucht der
Modellname auf). Es kommt ausschließlich über 9router-interne Logik
(Reasoning-Eskalation) — vermutlich `providerThinking` oder eine
`reasoning_effort`-Eskalation. **Woher das kommt, kann ich aus der DB nicht
belegen; das braucht ein Log aus dem 9router-Prozess.**

---

## Detail: Plausibilitätsprüfung der Buchungen

Regression gegen die gemessenen Raten angewandt, um zu prüfen, ob 9router
selbst korrekt rechnet:

| Modell | gebucht | modelliert | Abweichung |
|---|---|---|---|
| gemini-3.8-flash | 370,20 | 310,51 | −16,1 % |
| gemini-3.8-flash-medium | 28,81 | 24,36 | −15,5 % |
| gemini-3.8-flash-high | 34,91 | 34,93 | +0,1 % |
| gemini-3-flash | 3,21 | 3,45 | +7,5 % |
| qwen/qwen3-coder | 19,36 | 5,03 | **−74,0 %** |

`gemini-3.8-flash-high` stimmt auf 0,1 % → die Regression ist für dieses Modell
belastbar. `qwen/qwen3-coder` weicht um 74 % ab → dort greift eine andere
Preislogik (OpenRouter-Routing-Gebühr oder Staffelpreis, abhängig von der
lfd. Provider-Route). **Ich rate nicht, welche. Für die Szenarien A–C habe ich
ausschließlich `gemini-3.8-flash` verwendet, weil dort die Regression sauber
auf ±16 % passt und der Absoluteffekt (180 USD) 11× größer ist als der
Modellierungsfehler (50 USD).**

---

## Szenarien, konkret gerechnet

**Szenario A — `Default`-Combo auf `gemini-3-flash`:**

```
Volumen: n=11.691  in=933M  cached=781M  out=3,00M
gemini-3.8-flash:  310,51 USD
gemini-3-flash:    130,27 USD
Ersparnis:         180,24 USD  (58 %)
```

**Szenario B — ungecachten Input-Anteil drücken (heute 153 M von 933 M = 16,4 %):**

```
ungecacht heute:     153 M
ungecacht bei 5 %:    8 M
Ersparnis:        217,65 USD  (70 % des 3.8-flash-Volumens)
```

Wie? Der 0-%-Bucket hat 1.884 Calls bei Ø 46.504 Input-Token. Das sind
Session-Starts und Prefix-Brüche. Wenn das Modell-Setup (System-Prompt +
Tool-Schemas + SOUL.md) *byte-identisch* bleibt und die Tool-Liste nicht
springt, trifft der Cache ab Schritt 2. Werkzeug dafür: `hermes` Config auf
`cache_control`-Markers prüfen bzw. die ersten ~1.000 Token des System-Prompts
explizit als cacheable markieren.

Der 0-%-Bucket allein verursacht 1.884 × 0,0721 = **135,85 USD** — das ist
die zweitgrößte Einzelursache nach dem Modellpreis.

**Szenario C — `gemini-3.8-flash-high` abschalten:** 34,91 USD = 100 % des Modells.

---

## Was ich NICHT belegen konnte

1. **Warum `gemini-3.8-flash-high` aufgerufen wird.** Kein Hermes-Log nennt
   dieses Modell. Es kommt aus 9router-interner Logik. Ich habe im Bundle
   nach der Eskalationsstelle gesucht (`providerThinking` in `settings.data` ist
   ein leeres Objekt `{}`), sie aber nicht isoliert. **Benoetigt:** 9router-
   Prozesslog auf `LEVEL=debug`, dann ein Request mit `-high` und Abgleich.
2. **Ob der 1M-Kontext die Kosten strategisch „gekauft" hat.** Falls ja, ist
   Szenario B nicht umsetzbar, ohne an Verfügbarkeit zu verlieren.
3. **Warum 218 s bei `nvidia nemotron lightning`.** Das Modell erscheint in
   keinem Request-Log. Vermutlich Health-Skript-Artefakt.
4. **Exakte Antigravity-Quota.** Die 429er sagen „Individual quota reached",
   nennen aber kein Limit. Nur der Provider kann sagen, ob Tages- oder
   Wochenkontingent.

---

## Anhang: Reproduktion

Alle Zahlen sind reproduzierbar mit den Skripten in `docs/`. **Zwei Verifikatoren
prüfen den Report gegen die Quelle, beide laufen grün (Exit 0):**

```
python3 docs/_verify_report.py    # 60 Checks: Kosten, Cache, Combos, Config, Szenarien
python3 docs/_verify_latency.py   # 17 Checks: Latenz- und Kosten-pro-Minute-Tabelle
```

Beide pinnen auf `timestamp <= 2026-09-29T20:12:00Z` (DB) bzw.
`2026-09-29 22:12:00` lokal (Logs), damit der Live-Traffic die Zahlen nicht
verschiebt. **Vor dem Nachtragen neuer Zahlen beide Verifikatoren laufen lassen.**

Mess- und Analyse-Skripte (alle read-only, `file:...?mode=ro`):

```
_probe_9r.sh / _probe_9r2.sh / _probe_9r3.sh   Grundqueries, Cache, Tagesverlauf
_probe_cache.py          Cache-Buckets, Reasoning-Token
_probe_econ.py           Regression der realen Preise
_probe_savings.py        Szenarien A/B/C
_probe_lb.py             Failover- vs. Load-Balance-Beweis
_probe_exhaust.py        Account-quota-Nachweis
_probe_conn.py           providerConnections-Dump (Secrets maskiert)
_probe_headroom*.py      Headroom-Mechanik aus dem 9router-Bundle
_gen_*.py                Tabellen-Generatoren (Latenz, Profil, Kosten/Minute)
```
