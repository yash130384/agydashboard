"""
Service zur Analyse von Hermes Auxiliary Models und Jev Decision-Routing.
Ermittelt Token-Volumen, eingesparte Kosten und Routing-Statistiken für das Dashboard.
"""
from __future__ import annotations

import os
import re
import sqlite3
import threading
import time
import yaml
from typing import Any, Dict, List

_aux_cache: Dict[str, Any] | None = None
_aux_cache_ts: float = 0.0
_aux_lock = threading.Lock()


def get_hermes_aux_and_jev_stats(cache_ttl: float = 600.0) -> Dict[str, Any]:
    global _aux_cache, _aux_cache_ts
    now = time.time()
    with _aux_lock:
        if _aux_cache is not None and (now - _aux_cache_ts < cache_ttl):
            return _aux_cache

    config_path = os.path.expanduser("~/.hermes/config.yaml")
    state_db_path = os.path.expanduser("~/.hermes/state.db")

    # 1. Configured Aux Models
    aux_config = {}
    jev_config = {}
    if os.path.exists(config_path):
        try:
            with open(config_path, "r", encoding="utf-8") as f:
                cfg = yaml.safe_load(f) or {}
                raw_aux = cfg.get("auxiliary", {})
                for k in ["compression", "title_generation", "curator", "monitor", "web_extract"]:
                    if k in raw_aux:
                        aux_config[k] = {
                            "provider": raw_aux[k].get("provider", "auto"),
                            "model": raw_aux[k].get("model", "default"),
                        }
                raw_plugins = cfg.get("plugins", {}).get("entries", {})
                jev_config = raw_plugins.get("jev", {}).get("settings", {})
        except Exception:
            pass

    # 2. Query Auxiliary Usage & Jev Decision Routing from state.db (einmaliges Öffnen, FTS5-Trigram statt Full-Scan)
    aux_summary = {
        "total_calls": 0,
        "total_tokens": 0,
        "total_tokens_formatted": "0",
        "groq_free_tokens": 0,
        "groq_free_tokens_formatted": "0",
        "estimated_savings_usd": 0.0,
        "tasks": [],
    }
    jev_summary = {
        "enabled": bool(jev_config),
        "model": jev_config.get("jev_model", "typesafe/jev-1.13"),
        "total_routed_simple": 0,
        "tokens_bypassed": 0,
        "tokens_bypassed_formatted": "0",
        "estimated_savings_usd": 0.0,
    }

    if os.path.exists(state_db_path):
        conn = None
        try:
            conn = sqlite3.connect(f"file:{state_db_path}?mode=ro", uri=True, timeout=2)
            cur = conn.cursor()

            # Aggregate auxiliary calls (task != '')
            try:
                cur.execute("""
                    SELECT
                        task, billing_provider, model,
                        COUNT(*),
                        SUM(COALESCE(input_tokens, 0)),
                        SUM(COALESCE(output_tokens, 0)),
                        SUM(COALESCE(estimated_cost_usd, 0.0))
                    FROM session_model_usage
                    WHERE task != ''
                    GROUP BY task, billing_provider, model
                    ORDER BY 4 DESC;
                """)
                rows = cur.fetchall()

                total_calls = 0
                total_tokens = 0
                groq_free_tokens = 0
                tasks_list = []
                for t, prov, m, cnt, inp, outp, cost in rows:
                    t_tokens = int(inp or 0) + int(outp or 0)
                    total_calls += int(cnt or 0)
                    total_tokens += t_tokens
                    is_free = (prov == "groq" or (m and ":free" in m))
                    if is_free:
                        groq_free_tokens += t_tokens

                    tasks_list.append({
                        "task": t,
                        "provider": prov or "unknown",
                        "model": m or "unknown",
                        "calls": int(cnt or 0),
                        "tokens": t_tokens,
                        "tokens_formatted": _format_tokens(t_tokens),
                        "cost": round(float(cost or 0.0), 4),
                        "is_free": is_free,
                    })

                estimated_savings = (groq_free_tokens / 1_000_000.0) * 2.00
                aux_summary = {
                    "total_calls": total_calls,
                    "total_tokens": total_tokens,
                    "total_tokens_formatted": _format_tokens(total_tokens),
                    "groq_free_tokens": groq_free_tokens,
                    "groq_free_tokens_formatted": _format_tokens(groq_free_tokens),
                    "estimated_savings_usd": round(estimated_savings, 2),
                    "tasks": tasks_list[:8],
                }
            except Exception:
                pass

            # Jev Decision Routing: bevorzugt FTS5-Trigram-Index (vermeidet Full-Table-Scan über 487 MB)
            try:
                cur.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='messages_fts_trigram'")
                if cur.fetchone():
                    cur.execute(
                        "SELECT COUNT(*) FROM messages_fts_trigram WHERE content MATCH ?;",
                        ('"[jev] Decision API rates this request as simple"',),
                    )
                else:
                    cur.execute(
                        "SELECT COUNT(*) FROM messages WHERE content LIKE '%[jev] Decision API rates this request as simple%';"
                    )
                simple_decisions = cur.fetchone()[0] or 0
                bypassed = simple_decisions * 1800
                jev_savings = (bypassed / 1_000_000.0) * 2.00
                jev_summary["total_routed_simple"] = simple_decisions
                jev_summary["tokens_bypassed"] = bypassed
                jev_summary["tokens_bypassed_formatted"] = _format_tokens(bypassed)
                jev_summary["estimated_savings_usd"] = round(jev_savings, 3)
            except Exception:
                pass
        except Exception:
            pass
        finally:
            if conn is not None:
                try:
                    conn.close()
                except Exception:
                    pass

    result = {
        "aux_config": aux_config,
        "aux_summary": aux_summary,
        "jev_summary": jev_summary,
    }

    with _aux_lock:
        _aux_cache = result
        _aux_cache_ts = time.time()
    return result

def _format_tokens(n: int) -> str:
    if n >= 1_000_000:
        return f"{n / 1_000_000:.2f}M"
    if n >= 1_000:
        return f"{n / 1_000:.1f}k"
    return str(n)
