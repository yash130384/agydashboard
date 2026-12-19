#!/usr/bin/env python3
"""
9Router SQLite Telemetrie & Verbrauchs-Statistiken
Modularized from app.py
"""

import os
import sys
import time
import json
import sqlite3
import threading
from datetime import datetime

def format_tokens(n):
    if not isinstance(n, (int, float)):
        return "0"
    if n >= 1_000_000_000:
        return f"{n / 1_000_000_000:.2f}B"
    if n >= 1_000_000:
        return f"{n / 1_000_000:.2f}M"
    if n >= 1_000:
        return f"{n / 1_000:.1f}k"
    return str(int(n))

def format_usd(n):
    if not isinstance(n, (int, float)):
        return "$0.00"
    if abs(n) < 0.005 and n != 0:
        return f"${n:.4f}"
    return f"${n:.2f}"

_9router_stats_cache = None
_9router_stats_cache_ts = 0
_9router_stats_lock = threading.Lock()


def get_9router_stats(cache_ttl=300.0):
    """Liest Nutzungs-, Telemetrie- und Verbindungsdaten aus ~/.9router/db/data.sqlite mit 10s Cache."""
    global _9router_stats_cache, _9router_stats_cache_ts
    now = time.time()
    with _9router_stats_lock:
        if _9router_stats_cache is not None and (now - _9router_stats_cache_ts < cache_ttl):
            return _9router_stats_cache

    db_path = os.path.expanduser("~/.9router/db/data.sqlite")
    default_res = {
        "status": "offline",
        "error": "Datenbank nicht gefunden",
        "totals": {
            "requests": 0,
            "prompt_tokens": 0,
            "completion_tokens": 0,
            "cached_tokens": 0,
            "total_tokens": 0,
            "cost": 0.0,
            "cost_formatted": "$0.00",
            "tokens_formatted": "0",
            "prompt_formatted": "0",
            "completion_formatted": "0",
            "cached_formatted": "0",
            "saved_tokens": 0,
            "saved_tokens_formatted": "0",
            "cache_hit_rate": 0.0,
            "cache_hit_rate_formatted": "0.0%",
            "saved_cost": 0.0,
            "saved_cost_formatted": "$0.00",
            "saved_cost_pct": 0.0,
            "saved_cost_pct_formatted": "0.0%",
            "uncached_cost": 0.0,
            "uncached_cost_formatted": "$0.00",
        },
        "by_provider": {},
        "by_model": {},
        "by_instance": [],
        "by_api_key": [],
        "daily_timeline": [],
        "recent_history": [],
        "connections": [],
    }
    if not os.path.exists(db_path):
        return default_res

    try:
        conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2)
        try:
            c = conn.cursor()

            # 0. apiKeys: Mapping von API-Keys zu Namen & Status laden
            api_key_meta = {}
            try:
                c.execute("SELECT key, name, isActive FROM apiKeys")
                for row in c.fetchall():
                    k, name, is_act = row
                    api_key_meta[k] = {
                        "name": name or "Unbenannter Key",
                        "is_active": bool(is_act)
                    }
            except Exception:
                pass

            aggregated_by_instance = {}
            for k, meta in api_key_meta.items():
                aggregated_by_instance[k] = {
                    "key": k,
                    "name": meta["name"],
                    "is_active": meta["is_active"],
                    "requests": 0,
                    "prompt_tokens": 0,
                    "completion_tokens": 0,
                    "cached_tokens": 0,
                    "cost": 0.0,
                }

            # 1. usageDaily: Alle Tage aggregieren
            c.execute("SELECT dateKey, data FROM usageDaily ORDER BY dateKey ASC")
            daily_rows = c.fetchall()

            total_requests = 0
            total_prompt_tokens = 0
            total_completion_tokens = 0
            total_cached_tokens = 0
            total_cost = 0.0

            aggregated_by_provider = {}
            aggregated_by_model = {}
            daily_timeline = []

            for date_key, data_raw in daily_rows:
                try:
                    day_data = json.loads(data_raw)
                except Exception:
                    continue

                reqs = day_data.get("requests", 0)
                p_tokens = day_data.get("promptTokens", 0)
                c_tokens = day_data.get("completionTokens", 0)
                cached = day_data.get("cachedTokens", 0)
                cost = day_data.get("cost", 0.0)

                total_requests += reqs
                total_prompt_tokens += p_tokens
                total_completion_tokens += c_tokens
                total_cached_tokens += cached
                total_cost += cost

                daily_timeline.append({
                    "date": date_key,
                    "requests": reqs,
                    "prompt_tokens": p_tokens,
                    "completion_tokens": c_tokens,
                    "cached_tokens": cached,
                    "total_tokens": p_tokens + c_tokens,
                    "cost": round(cost, 6),
                    "cost_formatted": f"${cost:.4f}",
                })

                # byProvider
                for prov, p_info in day_data.get("byProvider", {}).items():
                    if prov not in aggregated_by_provider:
                        aggregated_by_provider[prov] = {
                            "provider": prov,
                            "requests": 0,
                            "promptTokens": 0,
                            "completionTokens": 0,
                            "cachedTokens": 0,
                            "cost": 0.0,
                        }
                    aggregated_by_provider[prov]["requests"] += p_info.get("requests", 0)
                    aggregated_by_provider[prov]["promptTokens"] += p_info.get("promptTokens", 0)
                    aggregated_by_provider[prov]["completionTokens"] += p_info.get("completionTokens", 0)
                    aggregated_by_provider[prov]["cachedTokens"] += p_info.get("cachedTokens", 0)
                    aggregated_by_provider[prov]["cost"] += p_info.get("cost", 0.0)

                # byModel
                for mod_key, m_info in day_data.get("byModel", {}).items():
                    raw_model = m_info.get("rawModel") or mod_key.split("|")[0]
                    prov = m_info.get("provider") or (mod_key.split("|")[1] if "|" in mod_key else "unknown")
                    if raw_model not in aggregated_by_model:
                        aggregated_by_model[raw_model] = {
                            "model": raw_model,
                            "provider": prov,
                            "requests": 0,
                            "promptTokens": 0,
                            "completionTokens": 0,
                            "cachedTokens": 0,
                            "cost": 0.0,
                        }
                    aggregated_by_model[raw_model]["requests"] += m_info.get("requests", 0)
                    aggregated_by_model[raw_model]["promptTokens"] += m_info.get("promptTokens", 0)
                    aggregated_by_model[raw_model]["completionTokens"] += m_info.get("completionTokens", 0)
                    aggregated_by_model[raw_model]["cachedTokens"] += m_info.get("cachedTokens", 0)
                    aggregated_by_model[raw_model]["cost"] += m_info.get("cost", 0.0)

                # byApiKey
                for ak_key, ak_info in day_data.get("byApiKey", {}).items():
                    raw_key = ak_info.get("apiKey") or (ak_key.split("|")[0] if "|" in ak_key else ak_key) or "unauthenticated"
                    if raw_key not in aggregated_by_instance:
                        meta = api_key_meta.get(raw_key, {})
                        aggregated_by_instance[raw_key] = {
                            "key": raw_key,
                            "name": meta.get("name") or (f"Unbekannt ({raw_key[:7]}...{raw_key[-4:]})" if len(raw_key) > 14 else raw_key),
                            "is_active": meta.get("is_active", True),
                            "requests": 0,
                            "prompt_tokens": 0,
                            "completion_tokens": 0,
                            "cached_tokens": 0,
                            "cost": 0.0,
                        }
                    aggregated_by_instance[raw_key]["requests"] += ak_info.get("requests", 0)
                    aggregated_by_instance[raw_key]["prompt_tokens"] += ak_info.get("promptTokens", 0)
                    aggregated_by_instance[raw_key]["completion_tokens"] += ak_info.get("completionTokens", 0)
                    aggregated_by_instance[raw_key]["cached_tokens"] += ak_info.get("cachedTokens", 0)
                    aggregated_by_instance[raw_key]["cost"] += ak_info.get("cost", 0.0)

            # 1b. Stündliche Timeline der letzten 24h für Dashboards
            hourly_24h = []
            try:
                c.execute("""
                    SELECT strftime('%Y-%m-%dT%H:00:00', timestamp) as hr,
                           SUM(promptTokens + completionTokens) as total_tok,
                           SUM(cost) as total_cost,
                           COUNT(*) as reqs
                    FROM usageHistory
                    WHERE timestamp >= datetime('now', '-24 hours')
                    GROUP BY hr
                    ORDER BY hr ASC
                """)
                for h_row in c.fetchall():
                    h_time, h_tok, h_c, h_reqs = h_row
                    # Format time label z.B. 14:00
                    lbl = h_time[11:16] if len(h_time) >= 16 else h_time
                    hourly_24h.append({
                        "timestamp": h_time,
                        "label": lbl,
                        "tokens": h_tok or 0,
                        "cost": round(h_c or 0.0, 4),
                        "requests": h_reqs or 0
                    })
            except Exception as e_hr:
                pass

            # 2. usageHistory: Letzte Requests auslesen
            c.execute("""
                SELECT id, timestamp, provider, model, promptTokens, completionTokens, cost, status, tokens, meta
                FROM usageHistory
                ORDER BY id DESC
                LIMIT 15
            """)
            history_rows = c.fetchall()
            recent_requests = []
            for row in history_rows:
                req_id, ts, prov, model, pt, ct, cost, status, tokens_raw, meta_raw = row
                cached_tok = 0
                total_tok = (pt or 0) + (ct or 0)
                if tokens_raw:
                    try:
                        tok_obj = json.loads(tokens_raw)
                        cached_tok = tok_obj.get("cached_tokens", 0)
                        if "total_tokens" in tok_obj:
                            total_tok = tok_obj["total_tokens"]
                    except Exception:
                        pass

                time_display = ts
                if ts and "T" in ts:
                    try:
                        dt = datetime.fromisoformat(ts.replace("Z", "+00:00")).astimezone()
                        time_display = dt.strftime("%d.%m %H:%M:%S")
                    except Exception:
                        time_display = ts.split("T")[1][:8] if len(ts) > 19 else ts

                recent_requests.append({
                    "id": req_id,
                    "timestamp": ts,
                    "time_display": time_display,
                    "provider": prov or "unknown",
                    "model": model or "unknown",
                    "prompt_tokens": pt or 0,
                    "completion_tokens": ct or 0,
                    "cached_tokens": cached_tok,
                    "total_tokens": total_tok,
                    "cost": round(cost or 0.0, 6),
                    "cost_formatted": f"${(cost or 0.0):.4f}",
                    "status": status or "ok"
                })

            # 3. providerConnections
            c.execute("""
                SELECT id, provider, authType, name, email, priority, isActive, data, createdAt, updatedAt
                FROM providerConnections
                ORDER BY priority ASC, name ASC
            """)
            conn_rows = c.fetchall()
            connections = []
            for row in conn_rows:
                conn_id, prov, auth_type, name, email, priority, is_active, data_raw, created_at, updated_at = row
                connections.append({
                    "id": conn_id,
                    "provider": prov,
                    "auth_type": auth_type,
                    "name": name or prov,
                    "email": email,
                    "priority": priority,
                    "is_active": bool(is_active),
                    "created_at": created_at,
                    "updated_at": updated_at
                })

            total_tokens = total_prompt_tokens + total_completion_tokens

            # Ersparnis durch Context/Prompt Caching ermitteln mit direkter SQL-Aggregation
            uncached_cost = 0.0
            try:
                c.execute("""
                    SELECT 
                        SUM(CASE WHEN LOWER(COALESCE(model, '')) LIKE '%high%' 
                                 THEN (COALESCE(promptTokens, 0) * 0.0000025 + COALESCE(completionTokens, 0) * 0.000010)
                                 ELSE (COALESCE(promptTokens, 0) * 0.0000005 + COALESCE(completionTokens, 0) * 0.000003) END)
                    FROM usageHistory;
                """)
                row = c.fetchone()
                if row and row[0] is not None:
                    uncached_cost = float(row[0])
            except Exception:
                pass

            if uncached_cost <= 0.0 and total_cached_tokens > 0:
                uncached_cost = total_cost + (total_cached_tokens * 0.00000045)

            estimated_saved_cost = max(0.0, uncached_cost - total_cost)
            cache_hit_rate = round((total_cached_tokens / total_prompt_tokens * 100), 1) if total_prompt_tokens > 0 else 0.0
            saved_cost_pct = round((estimated_saved_cost / uncached_cost * 100), 1) if uncached_cost > 0 else 0.0

            def fmt_num(n):
                if n >= 1_000_000:
                    return f"{n/1_000_000:.2f}M"
                elif n >= 1_000:
                    return f"{n/1_000:.1f}k"
                return str(n)

            by_instance = []
            for k, stats_item in aggregated_by_instance.items():
                total_tok = stats_item["prompt_tokens"] + stats_item["completion_tokens"]
                pct = round((total_tok / total_tokens * 100), 1) if total_tokens > 0 else 0.0
                prefix = f"{k[:7]}...{k[-4:]}" if len(k) > 14 else k
                by_instance.append({
                    "key": k,
                    "key_prefix": prefix,
                    "name": stats_item["name"],
                    "is_active": stats_item.get("is_active", True),
                    "requests": stats_item["requests"],
                    "requests_formatted": f"{stats_item['requests']:,}",
                    "prompt_tokens": stats_item["prompt_tokens"],
                    "completion_tokens": stats_item["completion_tokens"],
                    "cached_tokens": stats_item["cached_tokens"],
                    "total_tokens": total_tok,
                    "total_formatted": fmt_num(total_tok),
                    "prompt_formatted": fmt_num(stats_item["prompt_tokens"]),
                    "completion_formatted": fmt_num(stats_item["completion_tokens"]),
                    "cached_formatted": fmt_num(stats_item["cached_tokens"]),
                    "cost": round(stats_item["cost"], 6),
                    "cost_formatted": f"${stats_item['cost']:.4f}",
                    "percent": pct,
                    "percent_formatted": f"{pct:.1f}%"
                })

            by_instance.sort(key=lambda x: (x["total_tokens"], x["cost"]), reverse=True)

            res = {
                "status": "online",
                "totals": {
                    "requests": total_requests,
                    "prompt_tokens": total_prompt_tokens,
                    "completion_tokens": total_completion_tokens,
                    "cached_tokens": total_cached_tokens,
                    "saved_tokens": total_cached_tokens,
                    "total_tokens": total_tokens,
                    "cost": round(total_cost, 6),
                    "cost_formatted": f"${total_cost:.4f}",
                    "tokens_formatted": fmt_num(total_tokens),
                    "prompt_formatted": fmt_num(total_prompt_tokens),
                    "completion_formatted": fmt_num(total_completion_tokens),
                    "cached_formatted": fmt_num(total_cached_tokens),
                    "saved_tokens_formatted": fmt_num(total_cached_tokens),
                    "cache_hit_rate": cache_hit_rate,
                    "cache_hit_rate_formatted": f"{cache_hit_rate:.1f}%",
                    "saved_cost": round(estimated_saved_cost, 4),
                    "saved_cost_formatted": f"${estimated_saved_cost:.4f}",
                    "saved_cost_pct": saved_cost_pct,
                    "saved_cost_pct_formatted": f"{saved_cost_pct:.1f}%",
                    "uncached_cost": round(uncached_cost, 4),
                    "uncached_cost_formatted": f"${uncached_cost:.4f}",
                },
                "by_provider": aggregated_by_provider,
                "by_model": aggregated_by_model,
                "by_instance": by_instance,
                "by_api_key": by_instance,
                "daily_timeline": daily_timeline,
                "hourly_timeline_24h": hourly_24h,
                "recent_history": recent_requests,
                "connections": connections
            }

            with _9router_stats_lock:
                _9router_stats_cache = res
                _9router_stats_cache_ts = time.time()
            return res
        finally:
            conn.close()

    except Exception as e:
        print(f"[WARN] 9Router Stats Fehler: {e}", file=sys.stderr)
        err_res = dict(default_res)
        err_res["status"] = "error"
        err_res["error"] = str(e)
        return err_res




# ---------------------------------------------------------------------------
# Token-Herkunft (Kostenanalyse)
# ---------------------------------------------------------------------------
# Free-Erkennung nach free_only_guard.py: ID endet auf ":free" ODER das Modell
# steht im Guard-Preiscache (OpenRouter-Katalog meldet prompt=0 UND
# completion=0 als exakten String "0"). Fehlende Preisfelder gelten NIE als
# free — der lokale 9router-Katalog (~/.9router/model-catalog.json) fuehrt
# ueberhaupt keine Preisfelder, darum ist der Guard-Cache die einzige
# Preisquelle. Fehlt er, bleiben `:free`-Suffixe das einzige Signal.
_FREE_PRICING_CACHE = os.path.expanduser("~/.hermes/state/openrouter_free_pricing.json")
FREE_SUFFIX = ":free"

_token_origin_cache = None
_token_origin_cache_ts = 0
_token_origin_lock = threading.Lock()


def _load_free_model_ids():
    """Set der 0/0-Modelle laut Guard-Preiscache. Bei Fehler: leer (fail-closed)."""
    try:
        with open(_FREE_PRICING_CACHE, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        return {m for m in data.get("free", []) if isinstance(m, str)}
    except Exception:
        return set()


def is_free_model(model_id, free_ids=None):
    """`:free`-Suffix ODER im Guard-Katalog mit Preis 0/0. Unbekannt = kostenpflichtig."""
    mid = (model_id or "").strip()
    if not mid:
        return False
    if mid.endswith(FREE_SUFFIX):
        return True
    return mid in (_load_free_model_ids() if free_ids is None else free_ids)


def _empty_token_origin():
    return {
        "status": "offline",
        "by_model": [],
        "daily": [],
        "by_connection": [],
        "connections": [],
        "free_share": {
            "paid_cost": 0.0,
            "free_cost": 0.0,
            "paid_requests": 0,
            "free_requests": 0,
            "free_models": [],
            "price_source": "unbekannt (kein Guard-Preiscache)",
        },
        "headroom": {
            "enabled": False,
            "proxy_pool_count": 0,
            "active_proxy_pools": 0,
            "warning": None,
        },
        "totals": {"requests": 0, "prompt_tokens": 0, "completion_tokens": 0, "cost": 0.0},
    }


def get_9router_token_origin(cache_ttl=300.0):
    """Token-Herkunft je Modell/Tag/Connection, Free-Anteil und Headroom-Status.

    Liest ausschliesslich read-only (file:...?mode=ro) aus ~/.9router/db/data.sqlite.
    Enthaelt KEINE Credentials: API-Keys werden nirgends zurueckgegeben, nur
    die (bereits maskierte) Key-Praefix-Anzeige aus get_9router_stats().
    """
    global _token_origin_cache, _token_origin_cache_ts
    now = time.time()
    with _token_origin_lock:
        if _token_origin_cache is not None and (now - _token_origin_cache_ts < cache_ttl):
            return _token_origin_cache

    db_path = os.path.expanduser("~/.9router/db/data.sqlite")
    if not os.path.exists(db_path):
        return _empty_token_origin()

    free_ids = _load_free_model_ids()
    res = _empty_token_origin()
    try:
        conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2)
        try:
            c = conn.cursor()

            # Ein einziger Scan über usageHistory statt 3 separater Full-Table-Scans
            c.execute("""
                SELECT provider, model, substr(timestamp, 1, 10),
                       COALESCE(connectionId, 'unbekannt'),
                       COALESCE(promptTokens, 0),
                       COALESCE(completionTokens, 0),
                       COALESCE(cost, 0.0)
                FROM usageHistory
            """)
            agg_model = {}
            agg_day = {}
            agg_conn = {}
            total_cost = 0.0
            for prov, model, day, cid, pt, ct, cost in c:
                pt = int(pt or 0)
                ct = int(ct or 0)
                cost = float(cost or 0.0)
                total_cost += cost

                mk = (prov, model)
                mv = agg_model.get(mk)
                if mv is None:
                    agg_model[mk] = [1, pt, ct, cost]
                else:
                    mv[0] += 1; mv[1] += pt; mv[2] += ct; mv[3] += cost

                dv = agg_day.get(day)
                if dv is None:
                    agg_day[day] = [1, pt, ct, cost]
                else:
                    dv[0] += 1; dv[1] += pt; dv[2] += ct; dv[3] += cost

                ck = (cid, prov)
                cv = agg_conn.get(ck)
                if cv is None:
                    agg_conn[ck] = [1, pt, ct, cost]
                else:
                    cv[0] += 1; cv[1] += pt; cv[2] += ct; cv[3] += cost

            by_model = []
            for (prov, model), (reqs, pt, ct, cost) in sorted(agg_model.items(), key=lambda kv: kv[1][3], reverse=True):
                by_model.append({
                    "provider": prov or "unknown",
                    "model": model or "unknown",
                    "requests": reqs,
                    "prompt_tokens": pt,
                    "completion_tokens": ct,
                    "total_tokens": pt + ct,
                    "prompt_formatted": format_tokens(pt),
                    "completion_formatted": format_tokens(ct),
                    "cost": round(cost, 6),
                    "cost_formatted": format_usd(cost),
                    "cost_share_pct": round((cost / total_cost * 100), 2) if total_cost > 0 else 0.0,
                    "in_out_ratio": (round(pt / ct, 1) if ct > 0 else None),
                    "is_free": is_free_model(model, free_ids),
                })
            res["by_model"] = by_model

            daily = []
            for d, (reqs, pt, ct, cost) in sorted(agg_day.items(), key=lambda kv: kv[0] or ""):
                daily.append({
                    "date": d,
                    "requests": reqs,
                    "prompt_tokens": pt,
                    "prompt_mio": round(pt / 1_000_000, 3),
                    "completion_tokens": ct,
                    "cost": round(cost, 6),
                    "cost_formatted": format_usd(cost),
                })
            res["daily"] = daily

            by_conn = []
            for (cid, prov), (reqs, pt, ct, cost) in sorted(agg_conn.items(), key=lambda kv: kv[1][3], reverse=True):
                by_conn.append({
                    "connection_id": cid,
                    "provider": prov or "unknown",
                    "requests": reqs,
                    "prompt_tokens": pt,
                    "completion_tokens": ct,
                    "prompt_formatted": format_tokens(pt),
                    "cost": round(cost, 6),
                    "cost_formatted": format_usd(cost),
                    "cost_share_pct": round((cost / total_cost * 100), 2) if total_cost > 0 else 0.0,
                })
            res["by_connection"] = by_conn

            # f) Provider-Verbindungen
            c.execute("""
                SELECT id, provider, name, email, priority, isActive, authType, createdAt
                FROM providerConnections
                ORDER BY priority ASC, name ASC
            """)
            res["connections"] = [
                {
                    "id": r[0],
                    "provider": r[1],
                    "name": r[2] or r[1],
                    "email": r[3],
                    "priority": r[4],
                    "is_active": bool(r[5]),
                    "auth_type": r[6],
                    "created_at": r[7],
                }
                for r in c.fetchall()
            ]

            # e) Headroom-Status & Telemetrie
            try:
                c.execute("SELECT data FROM settings WHERE id = 1")
                row = c.fetchone()
                settings = json.loads(row[0]) if row and row[0] else {}
            except Exception:
                settings = {}
            enabled = bool(settings.get("headroomEnabled"))
            hr_url = settings.get("headroomUrl") or "http://127.0.0.1:8787"
            try:
                c.execute("SELECT COUNT(*), SUM(CASE WHEN isActive = 1 THEN 1 ELSE 0 END) FROM proxyPools")
                pool_row = c.fetchone()
            except Exception:
                pool_row = (0, 0)
            pool_count = int((pool_row or (0, 0))[0] or 0)
            active_pools = int((pool_row or (0, 0))[1] or 0)

            hr_live = {"online": False}
            try:
                import urllib.request
                with urllib.request.urlopen(f"{hr_url.rstrip('/')}/stats", timeout=1.5) as hr_resp:
                    hr_data = json.loads(hr_resp.read().decode())
                    hr_comp = hr_data.get("summary", {}).get("compression", {})
                    hr_disp = hr_data.get("display_session", {})
                    hr_lat = hr_data.get("latency", {})
                    hr_live = {
                        "online": True,
                        "requests": hr_comp.get("requests_compressed", 0),
                        "tokens_saved": hr_comp.get("total_tokens_removed", 0),
                        "tokens_saved_formatted": format_tokens(hr_comp.get("total_tokens_removed", 0)),
                        "tokens_before": hr_comp.get("total_tokens_before", 0),
                        "tokens_before_formatted": format_tokens(hr_comp.get("total_tokens_before", 0)),
                        "avg_saved_pct": hr_comp.get("avg_compression_pct", 0.0),
                        "cost_saved": hr_disp.get("compression_savings_usd", 0.0),
                        "cost_saved_formatted": format_usd(hr_disp.get("compression_savings_usd", 0.0)),
                        "avg_latency_ms": round(hr_lat.get("average_ms", 0.0), 1),
                        "best_detail": hr_comp.get("best_detail", "")
                    }
            except Exception:
                pass

            headroom = {
                "enabled": enabled,
                "url": hr_url,
                "live": hr_live,
                "proxy_pool_count": pool_count,
                "active_proxy_pools": active_pools,
                "warning": None,
            }
            # 1e des Tickets: die Einstellung allein beweist nicht, dass
            # Headroom arbeitet. Ohne Pool greift sie vermutlich nirgends —
            # Important, kein Fehler. Ein Offline-Headroom ist dagegen ein
            # eigener, echter Befund und bleibt die staerkere Meldung.
            if enabled and pool_count == 0 and not hr_live.get("online"):
                headroom["warning"] = "Headroom aktiv, aber 0 Proxy-Pools konfiguriert"
            elif enabled and pool_count == 0:
                headroom["warning"] = (
                    "Headroom aktiv, aber 0 Proxy-Pools konfiguriert"
                    " (Dienst antwortet, Pool-Nutzung ungeprueft)"
                )
            elif enabled and not hr_live.get("online"):
                headroom["warning"] = "Headroom offline"
            res["headroom"] = headroom

            paid_cost = free_cost = 0.0
            paid_req = free_req = 0
            free_models = set()
            for m in by_model:
                if m["is_free"]:
                    free_cost += m["cost"]
                    free_req += m["requests"]
                    free_models.add(m["model"])
                else:
                    paid_cost += m["cost"]
                    paid_req += m["requests"]
            res["free_share"] = {
                "paid_cost": round(paid_cost, 6),
                "free_cost": round(free_cost, 6),
                "paid_cost_formatted": format_usd(paid_cost),
                "free_cost_formatted": format_usd(free_cost),
                "paid_requests": paid_req,
                "free_requests": free_req,
                "free_models": sorted(free_models),
                "price_source": "Guard-Preiscache" if free_ids else "nur :free-Suffix",
            }
            res["totals"] = {
                "requests": sum(m["requests"] for m in by_model),
                "prompt_tokens": sum(m["prompt_tokens"] for m in by_model),
                "completion_tokens": sum(m["completion_tokens"] for m in by_model),
                "cost": round(total_cost, 6),
            }
            res["status"] = "online"
        finally:
            conn.close()
    except Exception as e:
        print(f"[WARN] 9Router Token-Origin Fehler: {e}", file=sys.stderr)
        err = _empty_token_origin()
        err["status"] = "error"
        err["error"] = str(e)
        return err

    with _token_origin_lock:
        _token_origin_cache = res
        _token_origin_cache_ts = time.time()
    return res


def get_9router_api_key():
    """Ermittelt den API-Key für den lokalen 9Router Proxy (Port 20128)."""
    env_key = os.environ.get("ROUTER_API_KEY") or os.environ.get("NINEROUTER_API_KEY") or os.environ.get("HERMES_API_KEY")
    if env_key:
        return env_key
    db_path = os.path.expanduser("~/.9router/db/data.sqlite")
    if os.path.exists(db_path):
        try:
            conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2)
            c = conn.cursor()
            c.execute("SELECT key FROM apiKeys ORDER BY rowid ASC LIMIT 1;")
            row = c.fetchone()
            conn.close()
            if row and row[0]:
                return row[0]
        except Exception:
            pass
    return "sk-a83b72936d0528ea-bhpytf-49c7be05"


