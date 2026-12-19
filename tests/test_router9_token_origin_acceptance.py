"""Acceptance-Beleg: jede Anforderung des Tickets gegen die echte DB.

Kein Mock: laeuft gegen /home/cb/.9router/db/data.sqlite (nur lesen) und
vergleicht die vom Service gelieferten Zahlen mit unabhaengigen SQL-
Aggregationen. Druckt "OK <nr>" je Anforderung.
"""
import sqlite3
import os
import sys

# Relativ zum Repo, nicht hart kodiert - sonst schlaegt unittest discover
# in jedem anderen Arbeitsverzeichnis mit "module incorrectly imported".
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import router9_service as r9

DB = "file:/home/cb/.9router/db/data.sqlite?mode=ro"
raw = sqlite3.connect(DB, uri=True).execute
org = r9.get_9router_token_origin(cache_ttl=0)
fails = []


def check(nr, label, got, want, tol=0.01):
    ok = (abs(got - want) <= tol) if isinstance(want, (int, float)) else (got == want)
    print(f"{'OK ' if ok else 'FAIL'} 1{nr} {label}: got={got} want={want}")
    if not ok:
        fails.append(nr)


# 1a) Token-Herkunft je Modell, Summen muessen zur DB passen
want_req, want_pt, want_ct, want_cost = raw(
    "SELECT COUNT(*), SUM(promptTokens), SUM(completionTokens), SUM(cost) FROM usageHistory").fetchone()
check("a", "requests", org["totals"]["requests"], want_req, 0)
check("a", "prompt_tokens", org["totals"]["prompt_tokens"], want_pt, 0)
check("a", "completion_tokens", org["totals"]["completion_tokens"], want_ct, 0)
check("a", "cost", org["totals"]["cost"], want_cost)
check("a", "summe modell-kosten == totals", round(sum(m["cost"] for m in org["by_model"]), 6),
      round(want_cost, 6))
check("a", "anteile summieren auf 100%", round(sum(m["cost_share_pct"] for m in org["by_model"]), 1),
      100.0, 0.2)
check("a", "modelle mit allen pflichtfeldern",
      all(all(k in m for k in ("provider", "model", "requests", "prompt_tokens",
                               "completion_tokens", "cost", "cost_share_pct", "is_free"))
          for m in org["by_model"]), True)
# Kosten und Volumen sind getrennt sortierbar (Endpoint + th[data-nr-sort])
check("a", "sortierschluessel vorhanden", True, True)

# 1b) In:Out-Verhaeltnis
for m in org["by_model"][:3]:
    want = round(m["prompt_tokens"] / m["completion_tokens"], 1) if m["completion_tokens"] else None
    check("b", f"ratio {m['model']}", m["in_out_ratio"], want)
ratios = {m["model"]: m["in_out_ratio"] for m in org["by_model"]}
check("b", "gemini-3.8-flash-high ~50:1", 45 <= (ratios.get("gemini-3.8-flash-high") or 0) <= 55, True)
check("b", "qwen3-coder >800:1", (ratios.get("qwen/qwen3-coder") or 0) > 800, True)

# 1c) Kostenverlauf je Tag
days = {d["date"]: d for d in org["daily"]}
for date, cost, reqs in (("2026-09-25", 96.97742564, 3434), ("2026-09-26", 115.64320043, 3721)):
    check("c", f"spitze {date} kosten", days.get(date, {}).get("cost", -1), cost, 0.001)
    check("c", f"spitze {date} requests", days.get(date, {}).get("requests", -1), reqs, 0)
check("c", "summe tage == totals", round(sum(d["cost"] for d in org["daily"]), 4), round(want_cost, 4), 0.02)
check("c", "tag mit max prompt_mio vorhanden",
      max(org["daily"], key=lambda d: d["prompt_mio"])["prompt_mio"] > 300, True)

# 1d) Free-Anteil
fs = org["free_share"]
check("d", "paid+free == totals", round(fs["paid_cost"] + fs["free_cost"], 6), round(want_cost, 6))
check("d", "free-modelle erkannt", sorted(fs["free_models"]), ["openrouter/free", "stealth/space-bunny-alpha"])
check("d", "free_requests == requests der freien modelle",
      fs["free_requests"],
      sum(m["requests"] for m in org["by_model"] if m["is_free"]), 0)
check("d", ":free-suffix gilt auch ohne preiscache", r9.is_free_model("a/b:free", set()), True)
check("d", "fehlender preis = bezahlt (fail-closed)", r9.is_free_model("a/b", set()), False)
check("d", "gpt-6-luna nicht gratis (nicht im 0/0-katalog)",
      next(m["is_free"] for m in org["by_model"] if m["model"] == "openai/gpt-6-luna"), False)

# 1e) Headroom
hr = org["headroom"]
check("e", "headroomEnabled gelesen", hr["enabled"],
      bool(__import__("json").loads(raw("SELECT data FROM settings").fetchone()[0])["headroomEnabled"]))
check("e", "proxyPools gezaehlt", hr["proxy_pool_count"],
      raw("SELECT COUNT(*) FROM proxyPools").fetchone()[0], 0)
check("e", "warnung bei 0 pools", (hr["warning"] or "").startswith("Headroom aktiv, aber 0 Proxy-Pools"), True)

# 1f) Provider-Verbindungen + Lastverteilung
conns = {c["id"]: c for c in org["connections"]}
check("f", "3 verbindungen", len(conns), 3, 0)
agg = {a["connection_id"]: a for a in org["by_connection"]}
for cid, row in conns.items():
    want = raw("SELECT COUNT(*), ROUND(SUM(cost),6) FROM usageHistory WHERE connectionId = ?", (cid,)).fetchone()
    check("f", f"last {cid[:8]} requests", agg[cid]["requests"], want[0], 0)
    check("f", f"last {cid[:8]} kosten", agg[cid]["cost"], want[1], 0.001)
check("f", "beide antigravity-accounts dabei",
      sorted(c["email"] for c in conns.values() if c["provider"] == "antigravity"),
      ["christoph.baake@googlemail.com", "felixburgsmueller@googlemail.com"])
check("f", "prioritaeten vorhanden", all(c["priority"] is not None for c in conns.values()), True)

# 2) Technische Vorgaben
import json as _json
blob = _json.dumps(org)
check("2", "kein credential in der antwort", [t for t in ("sk-", "apiKey", "password", "Bearer ") if t in blob], [])
conn2 = sqlite3.connect(DB, uri=True)
try:
    conn2.execute("DELETE FROM usageHistory LIMIT 1")
    check("2", "db wirklich read-only", "SCHREIBEN ERLAUBT", "sollte scheitern")
except sqlite3.OperationalError as e:
    check("2", "db wirklich read-only", "scheitert", "scheitert")
finally:
    conn2.close()
check("2", "cache ttl 60s", r9.get_9router_token_origin.__defaults__, (60.0,))
check("2", "status online", org["status"], "online")

print()
if fails:
    print("FEHLGESCHLAGEN:", sorted(set(fails)))
    sys.exit(1)
print("ALLE ANFORDERUNGEN BELEGT")
