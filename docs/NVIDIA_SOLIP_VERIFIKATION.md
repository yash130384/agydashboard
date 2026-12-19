# NVIDIA-SoL-IP-Verifikation

Datum: 2026-09-29, Worker: free-coder, Auftrag: `t_a576b64f`
Nur gelesen und gemessen. Keine 9router-Einstellung geändert, kein Key
angefasst, keine Combo umgestellt, kein Schreibzugriff auf `data.sqlite`.

---

## Kernaussage vorweg

**Die Aufgabenstellung enthält einen Begriffsfehler: es gibt keine
"SoL-IP-Anpassung" im 9router.**

"SoL-Pi" ist ein NVIDIA-Forschungsprojekt (arXiv 2609.20519, NVlabs/SoL-Pi)
zur Token-Effizienz von Coding-Agenten. Es ist bei uns als **Erweiterung für
das `pi`-CLI installiert** — nicht als Router-Feature. Der 9router kennt
NVIDIA nur als Modell-Namensraum in OpenRouter-Katalogen; im Router-Quelltext
gibt es keinen einzigen NVIDIA-spezifischen Codepfad.

Was der Auftrag "Wirkung der Anpassung" misst, ist damit eine falsche
Prämisse. Die ehrliche Antwort lautet in drei Stufen:

| Stufe | Aussage |
|---|---|
| (a) **messbar nachgewiesen** | Die nvidia-Modelle erreichen OpenRouter über **denselben** Weg wie jedes andere Modell. Kein Special-Pfad, kein abweichende Route, kein Proxy. |
| (b) **plausibel, nicht isoliert beweisbar** | Der schnelle Rank-1-Status der nvidia-Modelle. Real gemessen, aber die Ursache (Modellqualität vs. Modellgröße vs. Zufall eines Einzel-Samples) ist nicht isoliert. |
| (c) **nicht nachweisbar** | Eine "Anpassung", die NVIDIA anders behandelt als andere Provider. Sie existiert im System nicht. |

---

## Aufgabe 1: Was ist die Anpassung? Belegte Zuordnung

### Der Begriff

`SoL-Pi` = "SoL-Pi: Scaling Auto-Research Loops for Efficient Agent Harnesses",
NVIDIA Corporation. Belege im System:

- `~/.pi/agent/settings.json` → `"packages": ["git:github.com/NVlabs/SoL-Pi"]`
- `~/.pi/agent/git/github.com/NVlabs/SoL-Pi/` → vollständiger Clone mit `AGENTS.md`, `README.md`
- `~/.pi/agent/sol-pi.json` → aktive Konfiguration:
  ```json
  {"version":1,"actionFusion":true,"observationPack":true,
   "evidencePreservingReducer":false,"onlineContextCompact":false,
   "cacheWriteReadRatio":12.5}
  ```
- Delegations-Log 2026-09-27 19:06: `deleg_998cf32f` — Recherche-Auftrag
  "Research practical feasibility and implementation of SoL-Pi in our local
  setup (specifically for `pi` ...)". Ergebnis dort: 158 Tests grün,
  `pi`-Version 0.87.1 kompatibel, Extension lädt.

SoL-Pi wirkt **innerhalb einer `pi`-Session** (Kontextverwaltung, Observation-Pack,
Action-Fusion). Es hat mit dem 9router und mit NVIDIA-Modellen als Anbieter
nichts zu tun. "NVIDIA" im Auftrag meint vermutlich die Herkunft des Papers —
nicht einen Provider-Sonderpfad.

### Die fünf Settings-Schalter einzeln

Alle fünf stehen in `settings.data` (Tabelle `settings`, id=1) und werden an
jeden Provider-Request durchgereicht (gefunden in
`app/.next-cli-build/server/chunks/8635.js`):
`cavemanEnabled:!!p.cavemanEnabled, cavemanLevel:..., ponytailEnabled:...,
ponytailEnabled, headroomEnabled:!!p.headroomEnabled,
headroomUrl:..., headroomCompressUserMessages, headroomTimeoutMs`.

| Schalter | Was er macht | Aktiv | NVIDIA-Bezug |
|---|---|---|---|
| `mitmEnabled` + `mitmCertInstalled` | MITM-Proxy für Antigravity-Token-Mitschnitt. Startet einen lokalen TLS-Abfang-Proxy mit eigener RootCA. | ja (1) | **keiner.** Der MITM-Server listet 5 Hosts, alle Antigravity/Amazon: `api.individual.githubcopilot.com`, `cloudcode-pa.googleapis.com`, `daily-cloudcode-pa.googleapis.com`, `codewhisperer.us-east-1.amazonaws.com`, `q.us-east-1.amazonaws.com`. `grep -c openrouter` → **0**, `grep -c nvidia` → **0**. |
| `cavemanEnabled` (Level `full`) | Terse-Stil-System-Prompt, ~65 % weniger Output-Tokens (laut Dashboard-Text, Quelle github.com/JuliusBrussee/caveman). Provider-neutral. | ja (1) | **keiner.** Wird im Router an *jeden* Request gehängt, unabhängig von Modell oder Provider. |
| `ponytailEnabled` (Level `full`) | Zweiter Stil-Token-Saver, gleiche Mechanik (github.com/DietrichGebert/ponytail). | ja (1) | **keiner.** |
| `dnsToolEnabled: {"antigravity": true}` | DNS-Tool nur für den Antigravity-Provider. | ja, nur antigravity | **keiner.** Der Schlüssel ist literally der Providername; für `nvidia` ist nichts gesetzt. |
| `headroomEnabled` | Prompt-Kompression über lokalen Headroom-Proxy (`headroom proxy --port 8787`), `headroomUrl: http://localhost:8787`, Timeout 3 s. | ja (1), Port 8787 lauscht (PID 1090933) | **keiner.** Läuft als generischer Request-Vorfilter vor dem Provider-Call. |
| `tunnelEnabled` | Cloudflare-Tunnel, publishes den Router nach außen. | ja | **keiner.** |

**Alle sechs Schalter sind provider-neutral.** Kein einziger verzweigt nach
`nvidia`. Der 9router-Code enthält keine Stelle, die NVIDIA anders behandelt
als `inclusionai` oder `cohere`.

---

## Aufgabe 2a: Ist die Route für NVIDIA anders? — NEIN

Messungen vom 2026-09-29, alle read-only:

**Egress:**
```
api.ipify.org, 3 Aufrufe: 185.82.16.52 / 185.82.16.52 / 185.82.16.52
```
Eine einzige Ausgangs-IP. Kein Rotieren, kein Proxy-Pool.

**TLS:**
```
openssl s_client -connect openrouter.ai:443
subject=CN=openrouter.ai
issuer=C=US, O=Google Trust Services, CN=WE1
```
Echtes Google-Zertifikat. Eine MITM-Umschreibung würde die
9router-RootCA (`~/.9router/mitm/rootCA.crt`) zeigen. Tut sie nicht.

**DNS:** `openrouter.ai` → `104.18.2.115`, `104.18.3.115` (Cloudflare, Normalfall).
Kein `/etc/hosts`-Eintrag, kein nftables-Redirect auf eine eigene IP.

**Proxy-Schalter in der DB (read-only abgefragt):**
```
connectionProxyEnabled(openrouter) = 0
outboundProxyEnabled                = nicht gesetzt (Default false)
```
**Proxy-Variablen:** keine in `9router.service`-Unit, keine in der Shell.

**A/B-Test, gleiches Modell, gleicher Prompt, 3 Runden:**

| Runde | über 9router | direkt an OpenRouter |
|---|---|---|
| 1 | 0.92 s (ttfb 0.44) | 0.50 s (ttfb 0.35) |
| 2 | 0.51 s (ttfb 0.47) | 0.52 s (ttfb 0.32) |
| 3 | 0.86 s (ttfb 0.51) | 0.60 s (ttfb 0.31) |

Differenz ~0.1–0.4 s, mit Überschneidung der Wertebereiche. Das ist der
lokale HTTP-Hop, kein Provider-Sonderpfad.

**Kontrollbeweis:** Derselbe Aufruf mit drei verschiedenen Modellen über
9router — `openrouter/nvidia/nemotron-3-super-120b-a12b:free` (1.42 s),
`openrouter/inclusionai/ling-3.0-flash-sante:free` (1.44 s),
`openrouter/stealth/space-bunny-alpha` (0.92 s). Alle HTTP 200, alle über
denselben Code-Pfad.

### ⚠ Nebenbefund mit Produktionswirkung

Die Fallback-Kette in `spacebunny_primary.py` und in den Combo-Modellen
`Space bunny` / `Space-Bunny` (DB `combos`) verwendet die Modell-IDs **ohne**
Provider-Präfix:

```
"nvidia/nemotron-3-super-120b-a12b:free"
```

Der 9router interpretiert das erste Segment als Providername und antwortet:

```
HTTP 404 {"error":{"message":"No active credentials for provider: nvidia",
                    "code":"model_not_found"}}
```

Identisch für `inclusionai/...` → 404. Funktionierend ist nur die Form mit
`openrouter/`-Präfix (200, s. Tabelle oben).

Die Kette in `spacebunny_primary.py:33-42` ist also **als Fallback tot** —
jeder Eintrag würde 404 liefern. `free_only_guard.py` prüft nur auf `:free`-Suffix
bzw. Preis 0/0 und meldet das nicht, weil `nvidia/...:free` formal free ist.

**Empfehlung an jennifer (nicht ausgeführt):** In `spacebunny_primary.py`
`FREE_CHAIN` und in `free_only_guard.chain_of()` die IDs auf
`openrouter/<modell>` umstellen, und im Guard einen Präfix-Check ergänzen,
der genau die 404-Antwort des Routers als Fehler wertet. Alternativ die
Combo-Einträge in der DB korrigieren.

Beleg zum Reproduzieren:
```bash
curl -s http://127.0.0.1:20128/v1/chat/completions \
  -H "Authorization: Bearer $OPENAI_API_KEY" -H "Content-Type: application/json" \
  -d '{"model":"nvidia/nemotron-3-super-120b-a12b:free","messages":[{"role":"user","content":"pong"}],"max_tokens":12}'
# → 404 No active credentials for provider: nvidia
```

---

## Aufgabe 2b: Stabilität — 6 Runden über 12 Minuten

Smoke-Prompt wie im Health-Skript, `max_tokens: 800`, direkt an OpenRouter
(nicht über den Router, um den Router als Störgröße auszuschließen).
Rohdaten: `~/.hermes/profiles/free-coder/cache/scratch/latency_series.json`.

| Modell | n | min | Median | max | s | Spread |
|---|---|---|---|---|---|---|
| `nvidia/nemotron-3-super-120b-a12b:free` | 6 | 1.71 s | 1.96 s | 2.55 s | 0.30 | **1×** |
| `nvidia/nemotron-3-ultra-550b-a55b:free` | 6 | 3.23 s | 4.96 s | 12.38 s | 3.45 | 4× |
| `nvidia/nemotron-3.5-lightning:free` | 6 | 26.15 s | 72.64 s | 152.09 s | 47.22 | **6×** |
| `inclusionai/ling-3.0-flash-sante:free` (Kontrolle) | 6 | 2.84 s | 3.92 s | 4.85 s | 0.64 | 2× |

Einzelwerte (Gesamtdauer, Runde 1–6), um Schwankung sichtbar zu machen:

- `nemotron-3-super`: 1.81 / 1.71 / 1.86 / 2.07 / 2.07 / 2.55 s — eng, immer < 3 s
- `nemotron-3-ultra`: 4.00 / 12.38 / 4.89 / 5.04 / 3.23 / 8.36 s — zwei Ausreißer
- `nemotron-3.5-lightning`: 152.09 / 46.91 / 123.08 / 75.91 / 26.15 / 69.37 s
- `ling-3.0-flash-sante` (Kontrolle): 3.79 / 3.96 / 2.84 / 4.85 / 3.88 / 4.01 s

**Befund:** `nemotron-3-super` ist stabil und schnell — der 1,81-s-Wert aus
jennifers Lauf ist reproduzierbar, nicht ein Messaugenblick. Bei
`nemotron-3-ultra` und `lightning` ist die Streuung so groß, dass Einzelwerte
als Qualitätsaussage wertlos sind.

---

## Aufgabe 3: nemotron-3.5-lightning — Timeout-Artefakt oder echte Latenz?

**Echte Latenz. Kein Timeout-Artefakt.**

`free_models_health.py` setzt `TIMEOUT = 45` als Socket-Timeout bei
`urllib.request.urlopen`. Ein streamendes Modell, das alle < 45 s ein Byte
liefert, läuft daran vorbei — das erklärt 218 s als *messbaren Wert*, nicht
als Artefakt. Meine Messung trennt deshalb TTFB und Gesamtdauer:

| | median TTFB | median total |
|---|---|---|
| `nemotron-3-super` | 0.33 s | 1.96 s |
| `nemotron-3.5-lightning` | **Median 40.6 s** (3.05 – 54.63 s) | **Median 72.64 s** |

Der TTFB-Anteil schwankt: in 5 von 6 Runden liegt er zwischen 23.87 s und
54.63 s (Median 43.1 s), in Runde 5 nur 3.05 s bei 26.15 s Gesamtdauer.
Der Großteil der Verzögerung entsteht also **vor** dem ersten Byte, der Rest
ist Generierung.

Kein Timeout im Skript kann die 218 s erklären — ein Socket-Timeout von 45 s
würde abbrechen, nicht 218 s durchlaufen lassen. Die 218 s sind echt, und
schlimmer: mein niedrigster Wert lag bei 26 s, jennifers bei 218 s. Die
Spanne ist Faktor 8.

**Empfehlung (nicht ausgeführt, 9router bleibt unangetastet):**
`nvidia/nemotron-3.5-lightning:free` aus `FREE_CHAIN` in
`spacebunny_primary.py:39` und aus den Combos `Space bunny` / `Space-Bunny`
entfernen. Begründung: Median 72 s bei einem Median der Kette von 2–5 s. Als
Fallback blockiert es den Retry-Pfad, statt ihn zu retten. Auch
`nemotron-3-ultra` (Median 4.96 s, max 12.38 s) ist grenzwertig, aber
weniger schlimm.

**Zweite Empfehlung:** `free_models_health.py` hat zwei Skalierungsprobleme,
beide am selben Modell sichtbar:
- `speed` ist bei `log10(lat)/log10(15)` **ab 15 s hart bei 0.0 abgeschnitten**
  (negativer Log ergibt negative Werte, `max(0.0, …)` klemmt). Nachgerechnet:
  26.15 s → 0.75, 72.64 s → 0.75, 218.35 s → 0.75. Der Score kann einen
  8-fachen Latenzunterschied nicht unterscheiden.
- `TIMEOUT = 45` ist ein reiner Socket-Timeout, keine Gesamtdeadline. Bei
  streaming-fähigen Modellen läuft er nicht als Gesamtgrenze.

Empfehlung: eine Gesamtdeadline setzen (Socket-Timeout 30 s, harter Abbruch
nach z. B. 120 s Gesamtlaufzeit) und über 3 Runden den Median statt eines
Einzelwerts mitteln.

---

## Aufgabe 4: Belegkette

### (a) messbar nachgewiesen

1. **Route ist nicht NVIDIA-spezifisch.** Egress-IP konstant
   (`185.82.16.52`), TLS-Issuer unverändert (`Google Trust Services CN=WE1`),
   DNS normal (`104.18.2.115/3.115`), 0 openrouter-Treffer im MITM-Server,
   `connectionProxyEnabled=false`, keine Proxy-Env. A/B-Test zeigt 0.1–0.4 s
   Differenz mit überlappenden Bereichen.
   *Jeder kann wiederholen:* `bash ~/.hermes/profiles/free-coder/cache/scratch/net_probe.sh`
   und `.../ab_probe.sh`.

2. **`nemotron-3-super` ist stabil schnell.** 6 Messungen, Median 1.96 s,
   Spannweite 1.71–2.55 s, s = 0.30 s. Der 1,81-s-Wert ist reproduzierbar.
   *Wiederholen:* `python3 ~/.hermes/profiles/free-coder/cache/scratch/latency_series.py 6 60`

3. **`nemotron-3.5-lightning` ist dauerhaft unbrauchbar.** Median 72.64 s,
   max 152.09 s, Median TTFB 40.6 s, über 6 Messungen. Kein Timeout-Artefakt.

4. **Alle Settings-Schalter sind provider-neutral.** Belegt über
   Grep-Auszug aus dem Router-Chunk, der `cavemanEnabled`,
   `ponytailEnabled`, `headroomEnabled` ohne jede Provider-Bedingung an jeden
   Request hängt, plus die Host-Liste des MITM-Servers (nur Antigravity/Amazon).

5. **Die NVIDIA-Modelle sind für den Router nie gelaufen.** `usageHistory`
   (16 707 Zeilen, 2026-09-12 bis 2026-09-29) enthält **null** Zeilen mit
   `nvidia` oder `nemotron`. Nur `antigravity/gemini-*` und
   `openrouter/{stealth/space-bunny-alpha, qwen/*, openai/*, openrouter/free}`.
   Beleg:
   ```sql
   select count(*) from usageHistory where model like '%nvidia%';  -- 0
   ```
   Die Rank-Liste aus dem Health-Skript kam also nie durch den Router — sie
   misst OpenRouter direkt.

### (b) plausibel, aber nicht isoliert beweisbar

1. **Warum die nvidia-Modelle im Smoke-Test so gut abschneiden.** Drei
   Modelle mit 100 % Code-Smoke, ein Modell mit 0 % bei 0.38 s. Naheliegend
   ist ein Formatierungseffekt (120B-A12B ist ein Reasoning-Modell, das
   strukturiert ausgibt; das 30B-Omni-Reasoning-Modell nicht). **Nötige
   Kontrollmessung:** derselbe Smoke-Prompt gegen `nemotron-3-super` mit
   deaktivierter Reasoning-Unterstützung bzw. mit einem Nicht-Coding-Prompt.
   Alternativ: derselbe Prompt gegen das gleiche Modell über den OpenRouter-
   Chat-Endpoint statt den Completion-Endpoint. Ohne diese Kontrolle bleibt
   offen, ob der Score die Codequalität oder das Antwortformat misst.

2. **Ob der Router für nvidia langsamer ist als direkt.** Die A/B-Differenz
   (0.1–0.4 s) ist mit 3 Runden nicht vom Rauschen trennbar. **Nötige
   Kontrollmessung:** 20 Runden, Median statt Einzelwert, beide Pfade
   interleaved.

### (c) nicht nachweisbar

1. **Dass eine "SoL-IP-Anpassung" NVIDIA anders behandelt.** Sie existiert
   nicht. SoL-Pi ist eine `pi`-Extension, kein 9router-Feature. Der Auftrag
   suchte im 9router etwas, das im `pi` liegt.

2. **Ob SoL-Pi selbst wirkt.** SoL-Pi ist in `~/.pi/agent/sol-pi.json` mit
   `actionFusion: true` und `observationPack: true` aktiv, und die
   Ledger-Dateien unter
   `~/.pi/agent/sessions/*/sol-pi/*/observation-pack/` füllen sich (395
   Einträge: 29 `full`, 366 `placeholder` — also echte Kompression).
   **Aber:** Es gibt keinen A/B-Vergleich mit deaktivierter Erweiterung und
   keinen Token-Messpunkt vor/nach. Dass die Mechanik läuft, ist belegt;
   dass sie Token spart, ist es nicht. Ein Verzeichnisvergleich
   `~/.pi/agent/sessions/` mit und ohne `observationPack` wäre die
   Kontrollmessung.

3. **Ob `nemotron-3-super` langfristig stabil kostenlos bleibt.** OpenRouter
   kennzeichnet `:free`-Modelle als Ratenlimit-pflichtig; `:free` ist eine
   Router-Konvention, keine Zusage. Die 6 Messungen belegen 12 Minuten, nicht
   Wochen.

---

## Empfehlungen an jennifer (nichts ausgeführt)

| # | Empfehlung | Begründung | Priorität |
|---|---|---|---|
| 1 | `FREE_CHAIN` und Combo-Einträge auf `openrouter/<modell>` umstellen | aktueller Stand liefert 404 `No active credentials for provider: nvidia` — die Fallback-Kette ist tot | hoch |
| 2 | `nemotron-3.5-lightning:free` aus Kette und Combos entfernen | Median 72 s, max 152 s; blockiert den Retry-Pfad | hoch |
| 3 | `free_only_guard.py`: Prefix-Prüfung ergänzen (404 des Routers als Verstoß) | Guard prüft nur `:free`/Preis 0/0, das 404 fällt durch | mittel |
| 4 | `free_models_health.py`: `speed`-Skalierung entsättigen (derzeit hart bei 0 ab 15 s) + Gesamtdeadline + Median über Runden | Score ist bei 26 s, 72 s und 218 s identisch 0.75 — der Latenz-Unterschied ist unsichtbar | mittel |
| 5 | SoL-Pi-A/B-Messung: Token-Verbrauch mit `observationPack: false` vs. `true` | bisher nur „läuft", nicht „spart" | mittel |
| 6 | Task-Titel korrigieren: „SoL-Pi" statt „SoL-IP" | vermeidet die nächste Fehlsuche | niedrig |

---

## Anhang: verwendete Skripte

Alle read-only, alle im Scratch des Workers, beliebig wiederholbar:

- `~/.hermes/profiles/free-coder/cache/scratch/net_probe.sh` — Egress, TLS, Proxy-Schalter, MITM-Hosts
- `~/.hermes/profiles/free-coder/cache/scratch/latency_series.py` — Latenz-Reihe, TTFB vs. Gesamtdauer
- `~/.hermes/profiles/free-coder/cache/scratch/ab_probe.sh` — A/B 9router vs. direkt
- `~/.hermes/profiles/free-coder/cache/scratch/route_probe5.sh` — Prefix-Nachweis 404 vs. 200
- `~/.hermes/profiles/free-coder/cache/scratch/latency_series.json` — Rohdaten der 6 Runden
