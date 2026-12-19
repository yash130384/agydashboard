#!/usr/bin/env python3
"""
RouteLLM-Routing- & Token-Savings-Telemetrie (LCARS-Dashboard).

Datenquellen und deren Grenzen — beide sind gemessen, nicht geraten:

1. Routing-Entscheidung (Weak vs. Strong)
   Der RouteLLM-Proxy (~/.local/share/routellm/proxy.py) bietet selbst KEINEN
   Statistik-Endpoint: /openapi.json kennt nur /v1/models und
   /v1/chat/completions. Jede Routing-Entscheidung landet aber als
   LiteLLM-Zeile im journald:
       "LiteLLM completion() model= ag/gemini-3.1-pro-low; provider = openai"
   Jede abgeschlossene Anfrage dagegen genau EINMAL als HTTP-200-Zeile
       "POST /v1/chat/completions HTTP/1.1" 200 OK
   model-Zeilen / 200-Zeilen == 2.0 (verifiziert, s. tests). Deshalb wird
   ueber die 200-Zeilen gezaehlt und die Modellverteilung ueber die
   model-Zeilen abgeleitet.

2. Token-Savings (Headroom)
   9router loggt pro Request die echten Token-Zahlen:
       [HEADROOM] reported token delta=1284 before=33279 after=31995 (3.9%)
   Verifiziert: delta == before - after fuer 100 % der Zeilen. before/after/
   delta stehen in EINER Zeile — keine Paarung ueber Zeilenreihenfolge
   noetig, also auch bei parallelen Chats belastbar.

3. Warum die DONE-Zeile NICHT als "Netto" taugt
   Die naheliegende Rechnung waere: Caveman-Ersparnis = after - IN (IN aus
   der DONE-Zeile). Gemessen ist das falsch: bei 74 von 591 Requests ist IN
   GROESSER als after, teils um das Doppelte (IN 95019 bei after 77982).
   Grund: 9router verarbeitet parallele Chats, DONE- und HEADROOM-Zeilen
   mischen sich, und IN ist zusaetzlich ein anderer Zaehler (CACHE-haltige
   Prompts). Eine Paarung ueber Zeilenreihenfolge liefert daher Zahlen,
   die nicht belegt sind — ein Caveman-Segment, das negativ waere oder
   das Doppelte behauptet, ist eine Luege in LCARS-Optik.
   "Netto an Modell" heisst hier deshalb after: die Prompt-Laenge direkt
   nach der Headroom-Kompression. Der wirklich abgerechnete Wert steht
   getrennt davon in get_9router_token_origin() (usageHistory IN) und wird
   bewusst NICHT in denselben Balken gemischt.

4. Caveman / Prompt Compression
   Es gibt KEINEN Token-Zaehler dafuer. Weder usageHistory noch 9router
   persistieren etwas; das pxpipe-Events-Log (events.jsonl) existiert auf
   diesem Host nicht. Die 9router-Logs zeigen pro Request nur
       ⚙ CAVEMAN:full · PONYTAIL:full
   also aktiv/aus, aber keine Token. Ergebnis: Segment wird als
   available=False geliefert und die UI sagt das explizit. Erfundene Zahlen
   waeren hier schlimmer als eine Luecke.

Alle Journal-Zugriffe sind read-only. Es werden keine Credentials
zurueckgegeben: nur aggregierte Zaehler.
"""

import os
import re
import subprocess
import sys
import threading
import time

from router9_service import format_tokens

_ROUTELLM_UNIT = "routellm.service"
_NINEROUTER_UNIT = "9router.service"

# LiteLLM schreibt die Modelwahl des Routers; "openai/ag/x" kommt vor, wenn
# der Proxy ein explizites Modell weitergibt, "ag/x" bei Router-Entscheidung.
_ROUTE_MODEL = re.compile(r"completion\(\)\s*model=\s*([^;\s]+)")
_ROUTE_OK = re.compile(r'"POST /v1/chat/completions HTTP/1\.1"\s+200\s+OK')
# "ag/gemini-3.1-pro-low" -> "gemini-3.1-pro-low" (openai/-Prefix abschneiden)
_PROVIDER_PREFIX = re.compile(r"^[a-z0-9_-]+/")

_HEADROOM = re.compile(
    r"\[HEADROOM\]\s+reported token delta=(-?\d+)\s+before=(\d+)\s+after=(\d+)\s+\(([\d.]+)%\)")


def _strip_provider(model_id):
    """'openai/ag/gemini-3.8-flash' -> 'gemini-3.8-flash' (nur 1 Prefix)."""
    return _PROVIDER_PREFIX.sub("", model_id or "", count=1)


def _read_journal(unit, since, limit=20000):
    """journalctl read-only; leert die Liste bei jedem Fehler (Dienst aus)."""
    cmd = ["journalctl", "--user", "-u", unit, "--no-pager", "-o", "cat",
           "--since", since, "-n", str(limit)]
    try:
        out = subprocess.run(cmd, capture_output=True, text=True, timeout=8)
    except Exception as e:
        print(f"[WARN] RouteLLM journal {unit}: {e}", file=sys.stderr)
        return []
    if out.returncode != 0:
        return []
    return out.stdout.splitlines()


def parse_routing(lines):
    """RouteLLM-Journal -> Routing-Verteilung + Request-Zahlen.

    Zwei getrennte Quellen im Journal:
      * "POST /v1/chat/completions HTTP/1.1" 200 OK  -> genau EIN Zeile je
        abgeschlossenem Request. Das ist die verlaessliche Request-Zahl.
      * "LiteLLM completion() model= <x>"            -> die Modelwahl, aber
        MEHRFACH je Request (gemessen: exakt 2x, 164 Zeilen bei 82 Requests).
    Deshalb wird ueber die 200-Zeilen gezaehlt und die Modell-Haeufigkeit
    durch den gemessenen Faktor geteilt. log_lines_per_request macht den
    Faktor sichtbar: weicht er von 2 ab (Log-Rotation), ist die Verteilung
    entsprechend zu lesen — dann greift der Faktor nicht und die Zeilen
    werden als Rochszahl ausgewiesen.
    """
    ok_lines = 0
    per_model_lines = {}
    for ln in lines:
        if _ROUTE_OK.search(ln):
            ok_lines += 1
        m = _ROUTE_MODEL.search(ln)
        if m:
            name = _strip_provider(m.group(1))
            per_model_lines[name] = per_model_lines.get(name, 0) + 1

    total_lines = sum(per_model_lines.values())
    factor = (total_lines / ok_lines) if ok_lines else 0.0
    # Faktor ~2.0 = LiteLLM doppelte Zeile. Sonst ist das Log unvollstaendig
    # und eine Division wuerde eine Praezision vortaeuschen, die nicht da ist.
    trustworthy = bool(ok_lines) and 1.9 <= factor <= 2.1

    by_model = []
    for name, n in sorted(per_model_lines.items(), key=lambda kv: (-kv[1], kv[0])):
        by_model.append({
            "model": name,
            # Bei vertraeuenswuerdigem Faktor echte Requests, sonst die
            # Log-Zeilen als Rohzahl (im UI als "Log-Zeilen" erkennbar).
            "requests": round(n / factor) if trustworthy else n,
            "log_lines": n,
            "measured": trustworthy,
        })

    req_total = sum(m["requests"] for m in by_model) if trustworthy else total_lines
    for m in by_model:
        m["share_pct"] = round((m["requests"] / req_total * 100), 1) if req_total else 0.0

    return {
        # Abgeschlossene Requests aus den 200-Zeilen; ohne die gibt es die
        # Rohzahl der Log-Zeilen als Obergrenze.
        "requests": ok_lines or total_lines,
        "routed_requests": req_total,
        "by_model": by_model,
        "log_lines_per_request": round(factor, 2) if ok_lines else None,
        "counts_measured": trustworthy,
    }


def parse_savings(lines):
    """9router-Journal -> Token-Breakdown je HEADROOM-Ereignis.

    Bewusst OHNE Paarung ueber Zeilenreihenfolge: before/after/delta stehen
    in derselben HEADROOM-Zeile, eine Zuordnung zu einem "DONE" waere bei
    parallelen Chats eine Annahme (siehe Modul-Doc, Punkt 3).
    """
    items = []
    mismatches = 0
    for ln in lines:
        m = _HEADROOM.search(ln)
        if not m:
            continue
        delta, before, after, pct = int(m.group(1)), int(m.group(2)), int(m.group(3)), float(m.group(4))
        saved = before - after
        # Die Zeile nennt delta und before/after. Wenn die drei nicht
        # zusammenpassen, ist die Zeile nicht als Ersparnis verwertbar und
        # darf nicht in den Balken.
        if delta != saved:
            mismatches += 1
            continue
        items.append({
            "original_tokens": before,
            "headroom_saved": saved,
            # Kein Token-Zaehler vorhanden. Das Segment wird als nicht
            # verfuegbar gemeldet, statt eine Zahl zu erfinden.
            "caveman_saved": 0,
            "caveman_available": False,
            "net_tokens": after,
            "savings_pct": round((saved / before * 100), 2) if before else 0.0,
            "reported_pct": pct,
        })

    meta = {
        "events": len(items) + mismatches,
        "headroom_events": len(items),
        "delta_mismatches": mismatches,
    }
    return items, meta


def _aggregate_savings(items):
    """Summe + Mittel je Request + Anteile am Original."""
    if not items:
        return {
            "requests": 0,
            "original_tokens": 0,
            "headroom_saved": 0,
            "net_tokens": 0,
            "saved_tokens": 0,
            "savings_pct": 0.0,
            "avg_original_tokens": 0,
            "avg_net_tokens": 0,
            "headroom_pct_of_original": 0.0,
            "original_formatted": "0",
            "headroom_formatted": "0",
            "net_formatted": "0",
        }
    n = len(items)
    orig = sum(i["original_tokens"] for i in items)
    head = sum(i["headroom_saved"] for i in items)
    net = sum(i["net_tokens"] for i in items)
    saved = orig - net
    return {
        "requests": n,
        "original_tokens": orig,
        "headroom_saved": head,
        "net_tokens": net,
        "saved_tokens": max(0, saved),
        "savings_pct": round((max(0, saved) / orig * 100), 2) if orig else 0.0,
        "avg_original_tokens": round(orig / n),
        "avg_net_tokens": round(net / n),
        "headroom_pct_of_original": round((head / orig * 100), 2) if orig else 0.0,
    }


# Cache je Fenster: /api/system-stats fragt dauerhaft 24h, der Endpoint
# erlaubt 1h..30d. Ohne Schluessel nach window liefert ein 7d-Request die
# 24h-Zahlen des letzten system-stats-Aufrufs — die Beschriftung im UI
# wuerde dann etwas behaupten, das nicht den Daten entspricht.
_cache = {}
_cache_ts = {}
_lock = threading.Lock()


def _empty(window="24h"):
    return {
        "status": "offline",
        "window": window,
        "routing": {"requests": 0, "routed_requests": 0, "by_model": [],
                    "log_lines_per_request": None, "counts_measured": False},
        "savings": _aggregate_savings([]),
        "recent": [],
        "coverage": {"events": 0, "headroom_events": 0, "delta_mismatches": 0},
        "caveman_available": False,
        "caveman_reason": "9router zaehlt Caveman-Token nicht (kein Telemetrie-Wert vorhanden)",
    }


def get_routellm_stats(window="24h", cache_ttl=300.0):
    """RouteLLM-Routing + Token-Savings aus journald. Read-only, kein Key."""
    now = time.time()
    with _lock:
        hit = _cache.get(window)
        if hit is not None and (now - _cache_ts.get(window, 0) < cache_ttl):
            return hit

    res = _empty(window)
    since = f"-{window}"
    route_lines = _read_journal(_ROUTELLM_UNIT, since)
    nr_lines = _read_journal(_NINEROUTER_UNIT, since)

    if not route_lines and not nr_lines:
        res["error"] = "Kein Journal-Eintrag fuer routellm/9router gefunden"
        with _lock:
            _cache[window] = res
            _cache_ts[window] = time.time()
        return res

    routing = parse_routing(route_lines)
    items, coverage = parse_savings(nr_lines)
    savings = _aggregate_savings(items)
    savings["original_formatted"] = format_tokens(savings["original_tokens"])
    savings["headroom_formatted"] = format_tokens(savings["headroom_saved"])
    savings["net_formatted"] = format_tokens(savings["net_tokens"])

    # Nur die groessten Ereignisse zeigen — ein Balken je HEADROOM-Ereignis
    # waere bei >600 Zeilen unbrauchbar, die Summe steht ohnehin oben.
    recent = sorted(items, key=lambda i: i["original_tokens"], reverse=True)[:12]

    res.update({
        "status": "online",
        "routing": routing,
        "savings": savings,
        "coverage": coverage,
        "recent": recent,
    })
    with _lock:
        _cache[window] = res
        _cache_ts[window] = time.time()
    return res


if __name__ == "__main__":
    import json
    print(json.dumps(get_routellm_stats(cache_ttl=0), indent=2))
