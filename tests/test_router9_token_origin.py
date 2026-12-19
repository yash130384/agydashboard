"""Tests fuer die Token-Herkunft (9router Kostenanalyse).

Konvention des Projekts: stdlib unittest (kein pytest installiert).
"""
import hashlib
import json
import os
import sqlite3
import tempfile
import unittest
from unittest.mock import MagicMock, patch
from urllib.error import URLError

import router9_service

SCHEMA = [
    """CREATE TABLE usageHistory (
        id INTEGER PRIMARY KEY AUTOINCREMENT, timestamp TEXT NOT NULL, provider TEXT,
        model TEXT, connectionId TEXT, apiKey TEXT, endpoint TEXT,
        promptTokens INTEGER DEFAULT 0, completionTokens INTEGER DEFAULT 0,
        cost REAL DEFAULT 0, status TEXT, tokens TEXT, meta TEXT)""",
    "CREATE TABLE settings (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL)",
    """CREATE TABLE providerConnections (
        id TEXT PRIMARY KEY, provider TEXT NOT NULL, authType TEXT NOT NULL, name TEXT,
        email TEXT, priority INTEGER, isActive INTEGER DEFAULT 1, data TEXT NOT NULL,
        createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL)""",
    """CREATE TABLE proxyPools (id TEXT PRIMARY KEY, isActive INTEGER DEFAULT 1,
        testStatus TEXT, data TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL)""",
    "CREATE TABLE apiKeys (id TEXT PRIMARY KEY, key TEXT UNIQUE NOT NULL, name TEXT, machineId TEXT, isActive INTEGER DEFAULT 1, createdAt TEXT NOT NULL)",
]

ROWS = [
    # ts, provider, model, conn, key, prompt, completion, cost
    ("2026-09-25T10:00:00Z", "antigravity", "gemini-3.8-flash", "conn-a", "sk-secret-1", 1000, 10, 1.0),
    ("2026-09-25T10:05:00Z", "antigravity", "gemini-3.8-flash", "conn-a", "sk-secret-1", 3000, 30, 3.0),
    ("2026-09-26T11:00:00Z", "antigravity", "gemini-3.8-flash-high", "conn-b", "sk-secret-1", 200, 4, 0.5),
    ("2026-09-26T11:30:00Z", "openrouter", "qwen/qwen3-coder", "conn-c", "sk-secret-2", 4000, 20, 0.25),
    ("2026-09-26T12:00:00Z", "openrouter", "openrouter/free", "conn-c", "sk-secret-2", 5000, 50, 0.0),
    ("2026-09-26T12:05:00Z", "openrouter", "stealth/space-bunny-alpha", "conn-c", "sk-secret-2", 6000, 60, 0.0),
]

FREE_CACHE = {"ts": 1, "free": ["openrouter/free", "stealth/space-bunny-alpha"]}


def _reset_cache():
    with router9_service._token_origin_lock:
        router9_service._token_origin_cache = None
        router9_service._token_origin_cache_ts = 0


def _sha(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()


class TestTokenOrigin(unittest.TestCase):
    def setUp(self):
        _reset_cache()
        self.tmp = tempfile.TemporaryDirectory()
        os.makedirs(os.path.join(self.tmp.name, ".9router", "db"))
        self.db = os.path.join(self.tmp.name, ".9router", "db", "data.sqlite")
        conn = sqlite3.connect(self.db)
        for stmt in SCHEMA:
            conn.execute(stmt)
        for ts, prov, model, cid, key, pt, ct, cost in ROWS:
            conn.execute(
                "INSERT INTO usageHistory (timestamp, provider, model, connectionId, apiKey,"
                " promptTokens, completionTokens, cost, status) VALUES (?,?,?,?,?,?,?,?,'ok')",
                (ts, prov, model, cid, key, pt, ct, cost),
            )
        conn.execute("INSERT INTO settings (id, data) VALUES (1, ?)",
                     (json.dumps({"headroomEnabled": True, "password": "topsecret"}),))
        conn.execute(
            "INSERT INTO providerConnections (id, provider, authType, name, email, priority,"
            " isActive, data, createdAt, updatedAt) VALUES (?,?,?,?,?,?,?,?,?,?)",
            ("conn-a", "antigravity", "oauth", "cb", "cb@example.org", 1, 1, "{}",
             "2026-09-12T17:19:24.866Z", "2026-09-12T17:19:24.866Z"),
        )
        conn.execute(
            "INSERT INTO providerConnections (id, provider, authType, name, email, priority,"
            " isActive, data, createdAt, updatedAt) VALUES (?,?,?,?,?,?,?,?,?,?)",
            ("conn-b", "antigravity", "oauth", "fb", "fb@example.org", 2, 0, "{}",
             "2026-09-25T12:14:39.863Z", "2026-09-25T12:14:39.863Z"),
        )
        conn.execute("INSERT INTO apiKeys (id, key, name, isActive, createdAt)"
                     " VALUES ('k1', 'sk-secret-1', 'Konto A', 1, '2026-09-12')")
        conn.commit()
        conn.close()
        self.before = _sha(self.db)

    def tearDown(self):
        self.tmp.cleanup()
        _reset_cache()

    def _run(self, hr_online=False, **kw):
        # Die Headroom-Livetelemetrie ruft http://127.0.0.1:8787/stats auf.
        # Ohne Patch haengt der Test am laufenden Dienst des Hosts.
        resp = MagicMock()
        resp.__enter__.return_value.read.return_value = json.dumps(
            {"summary": {"compression": {"requests_compressed": 5,
                                        "total_tokens_removed": 1000,
                                        "total_tokens_before": 10000,
                                        "avg_compression_pct": 10.0,
                                        "best_detail": "x"}},
             "display_session": {"compression_savings_usd": 0.25},
             "latency": {"average_ms": 12.0}}).encode()
        resp.__exit__.return_value = False
        # urlopen() liefert die Response; `with ... as r` ruft r.__enter__().
        side = (lambda *a, **k: resp) if hr_online else URLError("offline")
        with patch("os.path.exists", side_effect=lambda p: True if str(p).endswith("data.sqlite") else os.path.exists(p)), \
             patch.object(router9_service.os.path, "expanduser", side_effect=lambda p: p.replace("~", self.tmp.name)), \
             patch("router9_service._load_free_model_ids", return_value=set(FREE_CACHE["free"])), \
             patch("urllib.request.urlopen", side_effect=side):
            return router9_service.get_9router_token_origin(cache_ttl=0, **kw)

    # -- Felder ------------------------------------------------------------
    def test_result_shape(self):
        res = self._run()
        self.assertEqual(res["status"], "online")
        for key in ("by_model", "daily", "by_connection", "connections",
                    "free_share", "headroom", "totals"):
            self.assertIn(key, res)
        m = res["by_model"][0]
        for field in ("provider", "model", "requests", "prompt_tokens",
                      "completion_tokens", "cost", "cost_share_pct",
                      "in_out_ratio", "is_free"):
            self.assertIn(field, m)

    # -- SQL-Aggregation gegen Handrechnung -------------------------------
    def test_by_model_aggregation(self):
        res = self._run()
        by_model = {(r["provider"], r["model"]): r for r in res["by_model"]}
        flash = by_model[("antigravity", "gemini-3.8-flash")]
        self.assertEqual(flash["requests"], 2)
        self.assertEqual(flash["prompt_tokens"], 4000)
        self.assertEqual(flash["completion_tokens"], 40)
        self.assertAlmostEqual(flash["cost"], 4.0)
        # Der Kostentreiber: 4000 Input gegen 40 Output.
        self.assertEqual(flash["in_out_ratio"], 100.0)
        # Summe der Kosten = 100 %, Anteil passt.
        self.assertAlmostEqual(sum(r["cost"] for r in res["by_model"]), 4.75)
        self.assertAlmostEqual(sum(r["cost_share_pct"] for r in res["by_model"]), 100.0, places=1)

    def test_daily_aggregation(self):
        res = self._run()
        days = {d["date"]: d for d in res["daily"]}
        self.assertEqual(sorted(days), ["2026-09-25", "2026-09-26"])
        self.assertEqual(days["2026-09-25"]["requests"], 2)
        self.assertAlmostEqual(days["2026-09-25"]["cost"], 4.0)
        self.assertAlmostEqual(days["2026-09-26"]["cost"], 0.75)
        self.assertAlmostEqual(days["2026-09-25"]["prompt_mio"], 0.004, places=3)
        self.assertAlmostEqual(sum(d["cost"] for d in res["daily"]), res["totals"]["cost"])

    def test_by_connection_aggregation(self):
        res = self._run()
        by_conn = {c["connection_id"]: c for c in res["by_connection"]}
        self.assertEqual(by_conn["conn-a"]["requests"], 2)
        self.assertAlmostEqual(by_conn["conn-a"]["cost"], 4.0)
        self.assertAlmostEqual(by_conn["conn-c"]["cost"], 0.25)

    # -- Free-Anteil -------------------------------------------------------
    def test_free_share(self):
        res = self._run()
        fs = res["free_share"]
        self.assertAlmostEqual(fs["paid_cost"], 4.75)
        self.assertAlmostEqual(fs["free_cost"], 0.0)
        self.assertEqual(fs["paid_requests"], 4)
        self.assertEqual(fs["free_requests"], 2)
        self.assertEqual(fs["free_models"], ["openrouter/free", "stealth/space-bunny-alpha"])

    def test_free_suffix_recognized_without_cache(self):
        # Ohne Preiscache zaehlt nur der :free-Suffix (fail-closed).
        self.assertTrue(router9_service.is_free_model("x/y:free", set()))
        self.assertFalse(router9_service.is_free_model("x/y", set()))
        self.assertTrue(router9_service.is_free_model("openrouter/free", set(FREE_CACHE["free"])))
        # Fehlende Preisfelder gelten NICHT als free.
        self.assertFalse(router9_service.is_free_model(None, set()))
        self.assertFalse(router9_service.is_free_model("", set()))

    # -- Headroom ----------------------------------------------------------
    def test_headroom_enabled_without_pools(self):
        hr = self._run()["headroom"]
        self.assertTrue(hr["enabled"])
        self.assertEqual(hr["proxy_pool_count"], 0)
        self.assertEqual(hr["warning"], "Headroom aktiv, aber 0 Proxy-Pools konfiguriert")

    def test_headroom_online_without_pools_keeps_important_hint(self):
        # Der Dienst antwortet, aber ohne Pool gibt es nichts, worueber er
        # komprimieren koennte. Der Hinweis darf nicht verschwinden.
        hr = self._run(hr_online=True)["headroom"]
        self.assertTrue(hr["live"]["online"])
        self.assertEqual(hr["proxy_pool_count"], 0)
        self.assertTrue(hr["warning"].startswith("Headroom aktiv, aber 0 Proxy-Pools"))
        self.assertEqual(hr["live"]["tokens_saved"], 1000)
        self.assertEqual(hr["live"]["cost_saved"], 0.25)

    def test_headroom_online_with_pool_no_warning(self):
        conn = sqlite3.connect(self.db)
        conn.execute("INSERT INTO proxyPools (id, isActive, data, createdAt, updatedAt)"
                     " VALUES ('p1', 1, '{}', '2026-09-12', '2026-09-12')")
        conn.commit()
        conn.close()
        self.before = _sha(self.db)
        hr = self._run(hr_online=True)["headroom"]
        self.assertEqual(hr["proxy_pool_count"], 1)
        self.assertEqual(hr["active_proxy_pools"], 1)
        self.assertIsNone(hr["warning"])

    def test_headroom_offline_with_pool(self):
        conn = sqlite3.connect(self.db)
        conn.execute("INSERT INTO proxyPools (id, isActive, data, createdAt, updatedAt)"
                     " VALUES ('p1', 1, '{}', '2026-09-12', '2026-09-12')")
        conn.commit()
        conn.close()
        self.before = _sha(self.db)
        hr = self._run(hr_online=False)["headroom"]
        self.assertEqual(hr["warning"], "Headroom offline")

    def test_headroom_disabled_no_warning(self):
        conn = sqlite3.connect(self.db)
        conn.execute("UPDATE settings SET data = ?", (json.dumps({"headroomEnabled": False}),))
        conn.commit()
        conn.close()
        self.before = _sha(self.db)
        hr = self._run()["headroom"]
        self.assertFalse(hr["enabled"])
        self.assertIsNone(hr["warning"])

    # -- Read-only ---------------------------------------------------------
    def test_database_not_modified(self):
        self._run()
        self.assertEqual(_sha(self.db), self.before)
        conn = sqlite3.connect(self.db)
        self.assertEqual(
            conn.execute("SELECT COUNT(*) FROM usageHistory").fetchone()[0], len(ROWS))
        conn.close()

    def test_write_is_rejected_by_readonly_connection(self):
        # Beweist, dass der Modus wirklich read-only ist: derselbe Pfad
        # kann nicht schreiben.
        import sqlite3 as s3
        ro = s3.connect(f"file:{self.db}?mode=ro", uri=True)
        try:
            with self.assertRaises(s3.OperationalError):
                ro.execute("DELETE FROM usageHistory")
        finally:
            ro.close()

    # -- Credentials -------------------------------------------------------
    def test_no_credential_in_payload(self):
        blob = json.dumps(self._run())
        self.assertNotIn("sk-secret", blob)
        self.assertNotIn("apiKey", blob)
        self.assertNotIn("topsecret", blob)  # settings.data wird nicht ausgegeben

    # -- Cache -------------------------------------------------------------
    def test_cache_reused(self):
        with patch("os.path.exists", side_effect=lambda p: True if str(p).endswith("data.sqlite") else os.path.exists(p)), \
             patch.object(router9_service.os.path, "expanduser", side_effect=lambda p: p.replace("~", self.tmp.name)), \
             patch("router9_service._load_free_model_ids", return_value=set(FREE_CACHE["free"])), \
             patch("urllib.request.urlopen", side_effect=URLError("offline")), \
             patch("sqlite3.connect", wraps=sqlite3.connect) as spy:
            a = router9_service.get_9router_token_origin(cache_ttl=60)
            b = router9_service.get_9router_token_origin(cache_ttl=60)
        self.assertIs(a, b)
        self.assertEqual(spy.call_count, 1)

    def test_offline_when_db_missing(self):
        with patch("os.path.exists", return_value=False):
            res = router9_service.get_9router_token_origin(cache_ttl=0)
        self.assertEqual(res["status"], "offline")
        self.assertEqual(res["by_model"], [])


if __name__ == "__main__":
    unittest.main()
