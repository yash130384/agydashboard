PROJEKT: 9router Kosten- und Headroom-Analyse
REPO-PFAD: /home/cb/Projects/agydashboard (Dashboard)
ROUTER-DB: /home/cb/.9router/db/data.sqlite  (nur LESEN)
BERICHT (von Ticket 9A erstellt): docs/9ROUTER_KOSTENANALYSE.md

== AUFGABE ==

Alle 9router-Daten in der KI-Info-Sektion des Dashboards sichtbar machen.

ZIEL DES TICKETS: Der Nutzer will an EINER Stelle sehen, woher die Token
kommen, wie viel davon bezahlt war und wie viel gratis war. Heute ist das
nur by rohem SQL-Query sichtbar.

== VORHANDENE ANSCHLUSSSTELLE (nicht neu erfinden) ==

In /home/cb/Projects/agydashboard gibt es bereits:
  - router9_service.py mit der Funktion get_9router_stats(cache_ttl=10.0)
    und get_9router_api_key(). Zeile 38 bzw. 394.
  - app.py bindet sie in Zeile 1023 ein:
    from router9_service import get_9router_stats, get_9router_api_key
  - templates/index.html hat bereits eine KI-Info-Sektion
    (grep -i 'ki.info' trifft zu).

LIES diese drei Stellen zuerst und baue darauf auf. Aendere nicht die
bestehende Navigation oder das bestehende Layout.

== ANFORDERUNGEN ==

1. Daten, die im Dashboard gezeigt werden muessen

   a) TOKEN-HERKUNFT (die Kernfrage des Nutzers: "woher kommen die Token")
      Je Modell: Provider, Modellname, Anzahl Requests, Input-Token,
      Output-Token, Kosten USD, Anteil an den Gesamtkosten in Prozent.
      Sortierbar nach Kosten und nach Volumen.
      Quelle: SELECT provider, model, COUNT(*), SUM(promptTokens),
              SUM(completionTokens), SUM(cost) FROM usageHistory
              GROUP BY provider, model ORDER BY 4 DESC

   b) INPUT:OUTPUT-VERHAELTNIS je Modell
      Das ist der eigentliche Kostentreiber und im Dashboard bisher unsichtbar.
      Warum: Durchschnittlich 80k Input gegen 256 Output pro Request. Ein
      Verhaeltnis von 311:1 bei gemini-3.8-flash bedeutet, dass der Kontext
      bei jedem Schritt komplett neu gesendet wird. Als Balken oder Zahl
      darstellen, damit der Unterschied zwischen den Modellen sofort
      auffaellt (gemini-3.8-flash-high hat 50:1, qwen3-coder 853:1).

   c) KOSTENVERLAUF je Tag
      Datum, Requests, Input-Token in Mio, Kosten USD.
      Sparkline oder kleines Balkendiagramm. Die Spitzen 25.09. (96,98 USD)
      und 26.09. (115,64 USD) muessen erkennbar sein.

   d) FREE-ANTEIL
      Aktuell 459 USD Gesamt, davon 0 USD auf space-bunny-alpha,
      openrouter/free und gpt-6-luna. Als Kennzahl: "X USD kostenpflichtig,
      Y USD gratis". Zaehle Free-Modelle nach der Definition aus
      free_only_guard.py: ID endet auf ":free" ODER pricing prompt=0 UND
      completion=0. Fehlende Preisfelder gelten NICHT als free.

   e) HEADROOM-STATUS
      settings.data enthaelt headroomEnabled: true, aber die Tabelle
      proxyPools hat 0 Zeilen. Zeige das als deutlichen Hinweis:
      "Headroom aktiv, aber 0 Proxy-Pools konfiguriert".
      Quelle: SELECT data FROM settings  +  SELECT COUNT(*) FROM proxyPools
      Das ist eine Important-Anzeige, kein Fehler - aber es soll sichtbar
      sein, dass die Einstellung moeglicherweise nichts bewirkt.

   f) PROVIDER-VERBINDUNGEN
      Tabelle mit Provider, Konto/E-Mail, Prioritaet, aktiv, erzeugt am.
      Die zwei Antigravity-Accounts (christoph.baake, felixburgsmueller)
      und die Lastverteilung darauf (Requests und Kosten je connectionId).

2. Technische Vorgaben

   - Python (Flask, wie die anderen *_service.py und *_routes.py der App).
     KEINE neue Sprache, KEIN Frontend-Build. Das Dashboard ist
     Flask + statische Assets. Halte dich an das Muster von
     devteam_routes.py / espn_routes.py.
   - Lesezugriffe auf /home/cb/.9router/db/data.sqlite NUR LESEN.
     Nutze ein read-only URI: file:...?mode=ro  damit ein Bug im Code
     die Router-Datenbank nicht beschaedigen kann.
   - Es gibt bereits ein Caching-Muster (get_9router_stats(cache_ttl=10.0)).
     Baue darauf auf, damit das Dashboard die DB nicht bei jedem Reload
     belastet. Cache-TTL 30-60s ist fuer diese Auswertung ausreichend.
   - KEINE Credentials anzeigen. get_9router_api_key() liefert einen Key -
     der darf NICHT in HTML, JSON-Response oder Log landen. Wenn der Key
     fuer die Anzeige gebraucht wird: nur als "gesetzt / nicht gesetzt".

3. Verifikation

   - pytest oder die vorhandene Testkonvention der App fuer:
     * get_9router_stats() liefert die erwarteten Felder
     * die SQL-Aggregationen stimmen gegen eine handgebaute Mini-DB
     * KEINE Datenbank wird beschädigt (read-only-Test)
     * KEIN Credential erscheint in der API-Antwort
   - Bestehende Tests duerfen nicht brechen. Zuerst laufen lassen, dann
     aendern, dann nochmal.
   - Starte den Dienst neu und pruefe die Seite im Browser: Screenshot,
     keine Konsolenfehler, Zahlen plausibel (Summe muss zur Datenbank
     passen).

4. Dokumentation

   - Bericht/Abschnitt in docs/ ergaenzen, wie die Zahlen zustande kommen
     (welche SQL, welcher Cache, welche Definition von "free").
   - README.md ergaenzen, falls dort Dienste aufgelistet sind.

== REGELN ==

- KEINE Aenderungen an /home/cb/.9router. Nur lesen.
- KEINE Credentials in HTML, JSON, Logs oder Commits.
- Bestehende Navigation und bestehende KI-Info-Sektion nicht zerstoeren.
- Wenn eine Anzeigelogik fachlich falsch waere: melden statt raten.

BERICHT: docs/9ROUTER_TOKEN_DASHBOARD.md
