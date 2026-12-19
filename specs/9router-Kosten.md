PROJEKT: 9router Kosten- und Headroom-Analyse
ZIEL:  Ist unsere 9router-Konfiguration ideal? Gibt es Headroom, den wir nutzen
       koennen, und wo lassen sich Token sparen?
REPO-PFAD: /home/cb/Projects/agydashboard (Dashboard)
ROUTER-DB: /home/cb/.9router/db/data.sqlite  (nur LESEN)

== IST-ZUSTAND, bereits von jennifer gemessen (nicht neu erheben) ==

Gemessen am 2026-09-29, 16643 Requests:

  Provider/Modell                        n      Input(M)   Output    Kosten USD
  antigravity/gemini-3.8-flash       11691      933,2     3,001     370,20
  antigravity/gemini-3.8-flash-medium   967       74,1     0,245      28,81
  openrouter/qwen/qwen3-coder           577       52,3     0,061      19,36
  openrouter/openai/gpt-6-luna          399       40,1     0,102       0,00
  antigravity/gemini-3-flash            669       21,6     0,124       3,21
  openrouter/openrouter/free            163       18,3     0,110       0,00
  openrouter/space-bunny-alpha          102       10,3     0,067       0,00
  openrouter/qwen/qwen3.8-flash         186        8,5     0,089       2,53
  antigravity/gemini-3.8-flash-high    1889        5,2     0,104      34,91

  SUMME: rund 1,15 Mrd Input-Token, 4,3 Mio Output-Token, rund 459 USD.

  Kosten je Tag (Spitze): 2026-09-26 = 115,64 USD / 3721 Requests
                          2026-09-25 =  96,98 USD / 3434 Requests

== BEFUND 1: Das Kostenproblem ist Kontext, nicht Output ==

Verhaeltnis Input:Output je Modell (Summe Input / Summe Output):

  gemini-3.8-flash          311 : 1     <- Hauptposten
  gemini-3.8-flash-medium   302 : 1
  gpt-6-luna                392 : 1
  qwen3-coder               853 : 1     <- extrem
  gemini-3-flash            174 : 1
  openrouter/free           166 : 1
  space-bunny-alpha         155 : 1
  qwen3.8-flash              96 : 1
  gemini-3.8-flash-high      50 : 1     <- am besten

Durchschnittlich 80k Input-Token pro Request bei nur 256 Output-Token.
Das ist das Kennzeichen eines Clients, der bei jedem Schritt den GESAMTEN
Kontext neu sendet. Entweder:
  a) kein Prompt-Caching (Cache-Treffer wuerden als billige Tokens zaehlen),
  b) Kontext wird nie gekuerzt, waechst monoton,
  c) System-Prompt + Tool-Definitionen werden pro Schritt neu aufgebaut.

== BEFUND 2: Headroom ist aktiviert, aber es gibt keine Pools ==

  settings.data enthaelt:  "headroomEnabled": true
  Tabelle proxyPools:     0 Zeilen
  Tabelle providerNodes:  0 Zeilen
  providerConnections:
    antigravity/1  christoph.baake@googlemail.com   oauth  aktiv, prioritaet 1
    antigravity/2  felixburgsmueller@googlemail.com oauth  aktiv, prioritaet 2
    openrouter/1   OpenRouter                          apikey aktiv

  Heisst: Headroom ist eingeschaltet, aber es existiert kein einziger Proxy-Pool.
  Entweder laeuft Headroom ins Leere, oder es braucht erst einen Pool, bevor
  es etwas bewirkt. DAS IST ZU KLAEREN, nicht zu vermuten.

== BEFUND 3: Zwei Antigravity-Accounts sind bereits ein Puffer ==

Beide Accounts sind aktiv (christoph seit 12.09., felix seit 25.09.). Das ist
bereits ein Load-Balancing-Puffer, aber es ist UNBEKANNT, ob die Last
tatsaechlich verteilt wird. usageHistory.group by connectionId zeigt, ob
Request 1 oder 2 das Volumen traegt. Bei concentration-Risiko waere eine
dritte Verbindung oder eine Verteilung nach Freigrenze sinnvoll.

== AUFGABEN ==

1. Headroom-Mechanik klaeren
   LIES: /home/cb/.9router/db/data.sqlite (settings, proxyPools, providerNodes)
   LIES: 9router-Binary/Quellcode falls vorhanden
        (ls -la /home/cb/.9router/bin, Prozessargs von 9router.service)
   FRAGE: Was macht headroomEnabled konkret? Braucht es zwingend einen
   proxyPools-Eintrag? Wenn ja: Was waere ein sinnvoller Pool (Anzahl, Art)?
   Wenn nein: Ist die Einstellung ein reiner No-Op und sollte abgeschaltet
   werden, damit sie nicht Sicherheit vortaeuscht?
   LIEFERE: klare Antwort + exakte Konfigurationsschritte falls Aenderung noetig.

2. Lastverteilung auf die zwei Antigravity-Accounts messen
   SQL: SELECT connectionId, COUNT(*), SUM(promptTokens), SUM(cost)
        FROM usageHistory GROUP BY connectionId
   FRAGE: Ist die Last auf Account 1 konzentriert? Wenn ja, wie gross ist das
   Risiko eines Rate-Limits, und aendert sich die Bewertung, wenn man
   request-cost (oben 370 + 34 + 28 USD) auf beide verteilt?
   LIEFERE: Zahlen und Bewertung, ob ein weiterer Account noetig ist.

3. Headroom-Nutzen quantifizieren
   FRAGE: Wieviel der 459 USD sind theoretisch durch besseres Routing
   einsparbar, wenn (a) die Free-Modelle bevorzugt werden, wo sie ausreichen,
   (b) Gemini nur fuer Aufgaben genutzt wird, die es wirklich braucht?
   BERUECKSICHTIGE: Free-Modelle sind langsamer (nvidia lightning: 218s!).
   Also: nicht nur Kosten, sondern Kosten-pro-Minute-Arbeit.

4. Token-Sparmassnahmen, gerichtet
   PRUEFE je Massnahme: Wirkt sie auf Input oder Output? Wie viel?
   a) Prompt-Caching: Schickt Hermes/OpenRouter cached_content? Gibt es einen
      Hinweis in usageHistory, ob Cache-Tokens separat gebucht werden?
      Wenn Anthropic/OpenAI-Caching greift, senkt das die Input-Kosten
      drastisch OHNE Modellwechsel.
   b) Kontextkuerzung: Wo ist das Hermes-Config-Feld fuer max_turns /
      Kontextlimit? Aktuell max_turns: 150 bei den Profilen.
      80k Input bei 256 Output deutet auf viele Schritte mit wachsendem
      Kontext. LASS dich NICHT von max_turns verwirren - das ist Tool-Iteration,
      nicht Token.
   c) System-Prompt-Groesse: Miss die tatsaechliche Groesse des
      System-Prompts eines Worker-Profils (free-coder). Wenn der SOUL.md
      sehr gross ist, kostet das bei JEDEM Schritt erneut.
   d) Tool-Ergebnisse kuerzen: Sind grosse Tool-Ausgaben (execute_code mit
      stdout) im Kontext? Ein 50KB-stdout kostet 12.500 Token pro Schritt.
   LIEFERE: Tabelle Massnahme -> geschätzte Ersparnis -> Aufwand -> Risiko.

5. Model-Mix-Empfehlung
   Die Combos (Tabelle combos) haben aktuell:
     - "Coder" fuehrt mit space-bunny-alpha, dann qwen3-coder, dann Gemini
     - "Senior-Dev" fuehrt mit space-bunny-alpha, dann Gemini
     - "QA-Reviewer" fuehrt mit space-bunny-alpha, dann Gemini
   FRAGE: Ist die Reihenfolge richtig? Der Messwert zeigt, dass 87 % des
   Volumens ueber Antigravity laufen, obwohl Space Bunny (0 USD) PRIMARY ist.
   Das heisst: Space Bunny faellt staendig aus und es wird auf Gemini
   durchgerutscht. WARUM? (Health-Skript sagt: 9/13 Free-Modelle erreichbar,
   nvidia nemotron-3-super ist auf Platz 1 mit Score 0.95 und 1,81s.)
   LIEFERE: Ursache und Empfehlung.

== REGELN ==

- NUR LESEN in /home/cb/.9router. KEINE Provider-Connection aendern, KEINEN
  Key anfassen, KEINEN Combo umstellen. Du analysierst und schreibst einen
  Bericht mit konkreten Empfehlungenschritten; das Aendern macht jennifer.
- KEINE Credentials in den Bericht. Wenn ein Key noetig ist: nur Praefix
  und Laenge, nie den Wert.
- KEINE Schreibzugriffe auf 9router-Datenbank.
- Bericht ablegen als: /home/cb/Projects/agydashboard/docs/9ROUTER_KOSTENANALYSE.md
