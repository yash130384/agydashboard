PROJEKT: SoL-IP-Anpassung aus dem Nvidia-Peer verifizieren
ZIEL:  Funktioniert die Anpassung wirklich, und wo ist der belastbare Beleg?

== BEREITS GEMESSEN von jennifer am 2026-09-29 ==

Ausfuehrung von /home/cb/.hermes/profiles/jennifer/scripts/free_models_health.py:

  OpenRouter Free-Pool: 9 von 13 Modellen erreichbar
  Ranking (Score = 40% Verfuegbarkeit + 35% Code-Smoke + 25% Speed):
    1. nvidia/nemotron-3-super-120b-a12b:free   Score 0.95  1,81s  Smoke 100%
    2. inclusionai/ling-3.0-flash-sante:free    Score 0.90  3,07s  Smoke 100%
    3. cohere/north-mini-code:free              Score 0.88  3,81s  Smoke 100%
    4. nvidia/nemotron-3-ultra-550b-a55b:free   Score 0.86  4,75s  Smoke 100%
    5. qwen/qwen3.8-27b:free                   Score 0.83  6,16s  Smoke 100%
    6. dots-studio/dots-3-note-preview:free     Score 0.83  6,41s  Smoke 100%
    7. nvidia/nemotron-3.5-lightning:free       Score 0.75  218,35s Smoke 100%
    8. nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free  Score 0.65  0,38s Smoke 0%

  4 Modelle gerade tot (HTTP 429/403):
    poolside/laguna-s-2.1:free, poolside/laguna-xs-2.1:free,
    google/gemma-4-26b-a4b-it:free, google/gemma-4-31b-it:free

BEFUND: Alle drei getesteten nvidia-Modelle antworten mit Code-Smoke 100 %.
Die SoL-IP-Anpassung greift fuer NVIDIA offenbar. Offen bleibt aber, OB und
WIE sie wirkt, und ob der Effekt stabil ist.

AUFAELLIG: nvidia/nemotron-3.5-lightning:free braucht 218 Sekunden fuer eine
Anfrage. Das ist als Fallback unbrauchbar - es blockiert. Pruefe, ob das
dauerhaft ist oder ein Messaugenblick.

== AUFGABEN ==

1. Was ist die "SoL-IP-Anpassung" genau?
   SUCHE im System nach der Implementierung. Moegliche Orte:
     - /home/cb/.9router/ (settings.json, mitm/, db)
     - /home/cb/.hermes/profiles/jennifer/scripts/
     - systemd-Units und Environment von 9router.service
     - settings.data in der DB enthaelt: mitmEnabled: true,
       mitmCertInstalled: true, dnsToolEnabled: {"antigravity": true},
       cavemanEnabled: true, cavemanLevel: "full", ponytailEnabled: true,
       ponytailLevel: "full", headroomEnabled: true, tunnelEnabled: true
   Diese Schalter (mitm, caveman, ponytail, dnsTool, headroom) sind
   KANDIDATEN fuer die Anpassung. Klaere fuer JEDEN einzeln:
     - Was macht er?
     - Ist er aktiv?
     - Haengt er mit NVIDIA zusammen?
   LIEFERE: eine belegte Zuordnung, nicht eine Vermutung. Wenn du etwas nicht
   findest, sag das explizit.

2. Wirkung messen, nicht nur Erreichbarkeit
   Die bisherige Messung sagt nur: HTTP 200 und der Code stimmt. Das ist die
   unterste Stufe. Miss mehr:
   a) Ist die IP/Route fuer NVIDIA-Anfragen tatsaechlich anders als fuer
      andere Provider? Vergleich die effektive Ausgangs-IP bzw. den
      Proxy-Pfad fuer:
        - ein nvidia:free Modell
        - ein openrouter/free Modell
        - ein bezahltes openrouter Modell
      Werkzeuge: /home/cb/.9router/mitm/ ansehen, Settings, ggf.
      connectionProxyEnabled in providerConnections (aktuell: false fuer
      OpenRouter).
   b) Stabilitaet: Miss dieselben NVIDIA-Modelle ueber einen Zeitraum
      (mindestens 5 Messungen ueber einige Minuten) und protokolliere
      Schwankung. Ein Einzelwert von 1,81s beweist nichts.
   c) Ist die Aenderung des Providers erkennbar? Vergleich, ob ein
      nvidia-Modell mit und ohne die Anpassung unterschiedlich antwortet
      (Latenz, Header, Fehlerbild, Modell-Id in der Antwort).

3. nemotron-3.5-lightning:free genauer ansehen
   218 Sekunden ist ein Blocker fuer ein Fallback-Modell. Miss es
   mehrmals. Wenn es dauerhaft so langsam ist: Empfehlung, es aus der
   Kette zu nehmen (NIMMT NICHT selbst aendern - nur Empfehlung geben).
   ACHTUNG: Der Timeout des Health-Skripts koennte das erklaeren. Pruefe,
   ob es ein Timeout-Artefakt ist oder echte Latenz.

4. Belegkette herstellen
   Der Nutzer will wissen "funktioniert das". Liefere eine Aussage in drei
   Stufen:
     (a) messbar nachgewiesen  - mit Zahl und Test, den jeder wiederholen kann
     (b) plausibel, aber nicht isoliert beweisbar - mit Hinweis, welche
         Kontrollmessung noetig waere
     (c) nicht nachweisbar - mit Grund
   Vermische die Stufen nicht. Ein "scheint zu funktionieren" ist besser
   als eine erfundene Sicherheit.

== REGELN ==

- NUR LESEN und Testen. KEINE 9router-Einstellung aendern, KEINEN Key
  anfassen, KEINE Combo umstellen. Aenderungen empfiehlst du, jennifer
  fuehrt sie aus.
- KEINE Credentials im Bericht.
- KEINE Schreibzugriffe auf /home/cb/.9router/db/data.sqlite.
- Rate-Limits beachten: nicht 100 Requests in Sekunden. Der Free-Pool
  antwortet ohnehin oft mit 429.

BERICHT: /home/cb/Projects/agydashboard/docs/NVIDIA_SOLIP_VERIFIKATION.md
