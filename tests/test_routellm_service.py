"""Tests fuer RouteLLM-Routing- und Token-Savings-Auswertung.

Konvention des Projekts: stdlib unittest (kein pytest installiert).
Getestet werden die Parser gegen echte, aus journald kopierte Logzeilen —
keine erfundenen Formatvarianten.
"""
import unittest
from unittest.mock import patch

import routellm_service

# Echtes Journal-Muster (9router): eine Zeile enthaelt delta+before+after.
HEADROOM_LINES = [
    "[00:14:25] ℹ️  [HEADROOM] reported token delta=1284 before=33279 after=31995 (3.9%) | body=185228B→181056B messages=120387B→116215B tools=64729B→64729B toolHistory=98047B→93875B effective=2.3%",
    "[00:14:28] ℹ️  [HEADROOM] reported token delta=1288 before=37220 after=35932 (3.5%) | body=198855B→194672B effective=2.1%",
    "[00:14:34] ℹ️  [HEADROOM] reported token delta=555 before=78537 after=77982 (0.7%) | body=343335B→341841B effective=0.4%",
    "[00:15:01] ⚠️  [HEADROOM] reported token delta, but outbound JSON shrank <5%; provider may bill near-original payload | body=185228B→181056B effective=2.3%",
    "[00:15:02] ℹ️  [HEADROOM] reported token delta=0 before=1000 after=1000 (0.0%) | body=1B→1B",
]

# Echtes Journal-Muster (routellm): LiteLLM schreibt die Modelwahl doppelt,
# der HTTP-200-Log genau einmal. 3 Strong- und 2 Weak-Requests.
_Q = chr(34)
ROUTE_LINES = [
    'INFO:     127.0.0.1:45530 - ' + _Q + 'POST /v1/chat/completions HTTP/1.1' + _Q + ' 200 OK',
    "00:09:17 - LiteLLM:INFO: utils.py:4382 -",
    "LiteLLM completion() model= ag/gemini-3.1-pro-low; provider = openai",
    "INFO:LiteLLM:",
    "LiteLLM completion() model= ag/gemini-3.1-pro-low; provider = openai",

    'INFO:     127.0.0.1:45534 - ' + _Q + 'POST /v1/chat/completions HTTP/1.1' + _Q + ' 200 OK',
    "LiteLLM completion() model= ag/gemini-3.1-pro-low; provider = openai",
    "INFO:LiteLLM:",
    "LiteLLM completion() model= ag/gemini-3.1-pro-low; provider = openai",

    'INFO:     127.0.0.1:45538 - ' + _Q + 'POST /v1/chat/completions HTTP/1.1' + _Q + ' 200 OK',
    "LiteLLM completion() model= ag/gemini-3.1-pro-low; provider = openai",
    "INFO:LiteLLM:",
    "LiteLLM completion() model= ag/gemini-3.1-pro-low; provider = openai",

    'INFO:     127.0.0.1:45540 - ' + _Q + 'POST /v1/chat/completions HTTP/1.1' + _Q + ' 200 OK',
    "LiteLLM completion() model= ag/gemini-3.8-flash; provider = openai",
    "INFO:LiteLLM:",
    "LiteLLM completion() model= ag/gemini-3.8-flash; provider = openai",

    'INFO:     127.0.0.1:45542 - ' + _Q + 'POST /v1/chat/completions HTTP/1.1' + _Q + ' 200 OK',
    "LiteLLM completion() model= ag/gemini-3.8-flash; provider = openai",
    "INFO:LiteLLM:",
    "LiteLLM completion() model= ag/gemini-3.8-flash; provider = openai",

    'INFO:     127.0.0.1:45544 - ' + _Q + 'GET / HTTP/1.1' + _Q + ' 404 Not Found',
]


def _reset_cache():
    with routellm_service._lock:
        routellm_service._cache = {}
        routellm_service._cache_ts = {}


class TestRoutingParser(unittest.TestCase):
    def test_by_model_counts_and_shares(self):
        r = routellm_service.parse_routing(ROUTE_LINES)
        # 6 strong / 4 weak Log-Zeilen, Faktor 2.0 -> 3 strong / 2 weak
        self.assertEqual([m["requests"] for m in r["by_model"]], [3, 2])
        self.assertEqual([m["log_lines"] for m in r["by_model"]], [6, 4])
        self.assertEqual(r["by_model"][0]["model"], "gemini-3.1-pro-low")
        self.assertEqual(r["by_model"][0]["share_pct"], 60.0)
        self.assertEqual(r["by_model"][1]["share_pct"], 40.0)
        self.assertTrue(r["counts_measured"])

    def test_requests_counted_from_http_200_lines(self):
        r = routellm_service.parse_routing(ROUTE_LINES)
        # 5x 200 OK, die 404-Zeile darf nicht mitzaehlen.
        self.assertEqual(r["requests"], 5)
        self.assertEqual(r["routed_requests"], 5)

    def test_log_lines_per_request_exposes_double_logging(self):
        r = routellm_service.parse_routing(ROUTE_LINES)
        self.assertEqual(r["log_lines_per_request"], 2.0)

    def test_empty_journal(self):
        r = routellm_service.parse_routing([])
        self.assertEqual(r["requests"], 0)
        self.assertEqual(r["by_model"], [])
        self.assertIsNone(r["log_lines_per_request"])
        self.assertFalse(r["counts_measured"])

    def test_only_200_lines_without_model(self):
        # Log-Rotation: 200-Zeilen da, Modellzeilen weg. Dann darf die
        # Verteilung nicht stillschweigend 0/0 behaupten.
        lines = ['INFO: 127.0.0.1:1 - ' + _Q + 'POST /v1/chat/completions HTTP/1.1' + _Q + ' 200 OK']
        r = routellm_service.parse_routing(lines)
        self.assertEqual(r["requests"], 1)
        self.assertEqual(r["by_model"], [])

    def test_irregular_factor_does_not_fake_precision(self):
        # Faktor 1.0 (nur eine Zeile je Request) ist ebenfalls plausibel
        # messbar — aber Faktor 5 heisst Log-Rotation. Dann wird nicht
        # dividiert und die Rohzahl ausgewiesen.
        lines = ['INFO: x - ' + _Q + 'POST /v1/chat/completions HTTP/1.1' + _Q + ' 200 OK',
                 "LiteLLM completion() model= ag/a; provider = openai",
                 "LiteLLM completion() model= ag/a; provider = openai",
                 "LiteLLM completion() model= ag/b; provider = openai",
                 "LiteLLM completion() model= ag/b; provider = openai",
                 "LiteLLM completion() model= ag/c; provider = openai",
                 "LiteLLM completion() model= ag/c; provider = openai",
                 "LiteLLM completion() model= ag/d; provider = openai",
                 "LiteLLM completion() model= ag/d; provider = openai",
                 "LiteLLM completion() model= ag/e; provider = openai",
                 "LiteLLM completion() model= ag/e; provider = openai"]
        r = routellm_service.parse_routing(lines)
        self.assertEqual(r["log_lines_per_request"], 10.0)
        self.assertFalse(r["counts_measured"])
        self.assertEqual(r["routed_requests"], 10)
        self.assertEqual(sum(m["requests"] for m in r["by_model"]), 10)


class TestStripProvider(unittest.TestCase):
    def test_strips_single_prefix(self):
        self.assertEqual(routellm_service._strip_provider("openai/ag/gemini-3.1-pro-low"),
                         "ag/gemini-3.1-pro-low")
        self.assertEqual(routellm_service._strip_provider("ag/gemini-3.8-flash"),
                         "gemini-3.8-flash")

    def test_handles_none(self):
        self.assertEqual(routellm_service._strip_provider(None), "")


class TestSavingsParser(unittest.TestCase):
    def test_headroom_line_is_own_source_of_truth(self):
        items, meta = routellm_service.parse_savings(HEADROOM_LINES)
        # Nur echte HEADROOM-Zeilen; die Warnung ohne Zahlen zaehlt nicht.
        self.assertEqual(len(items), 4)
        self.assertEqual(meta["headroom_events"], 4)
        self.assertEqual(meta["delta_mismatches"], 0)

    def test_before_after_delta(self):
        items, _ = routellm_service.parse_savings(HEADROOM_LINES)
        first = items[0]
        self.assertEqual(first["original_tokens"], 33279)
        self.assertEqual(first["net_tokens"], 31995)
        self.assertEqual(first["headroom_saved"], 1284)
        self.assertAlmostEqual(first["savings_pct"], 3.86, places=2)

    def test_no_caveman_number_invented(self):
        items, _ = routellm_service.parse_savings(HEADROOM_LINES)
        for i in items:
            self.assertEqual(i["caveman_saved"], 0)
            self.assertFalse(i["caveman_available"])

    def test_mismatched_delta_is_dropped(self):
        # before-after=100, behauptet wird delta=999. Darf nicht zaehlen.
        lines = ["[HEADROOM] reported token delta=999 before=1100 after=1000 (9.1%)"]
        items, meta = routellm_service.parse_savings(lines)
        self.assertEqual(items, [])
        self.assertEqual(meta["delta_mismatches"], 1)
        self.assertEqual(meta["events"], 1)

    def test_zero_saving_counts_as_event(self):
        items, _ = routellm_service.parse_savings(["[HEADROOM] reported token delta=0 before=1000 after=1000 (0.0%)"])
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["headroom_saved"], 0)

    def test_no_pairing_with_done_line(self):
        # Eine DONE-Zeile darf das Ergebnis nicht veraendern: der Parser
        # wertet ausschliesslich HEADROOM-Zeilen aus.
        lines = HEADROOM_LINES + ["📊 DONE 2672ms · TTFT 1612ms · IN 48013 (CACHE ↻44889) · OUT 200"]
        a, _ = routellm_service.parse_savings(HEADROOM_LINES)
        b, _ = routellm_service.parse_savings(lines)
        self.assertEqual(a, b)


class TestAggregateSavings(unittest.TestCase):
    def test_sum_and_average(self):
        items, _ = routellm_service.parse_savings(HEADROOM_LINES)
        agg = routellm_service._aggregate_savings(items)
        self.assertEqual(agg["requests"], 4)
        self.assertEqual(agg["original_tokens"], 33279 + 37220 + 78537 + 1000)
        self.assertEqual(agg["headroom_saved"], 1284 + 1288 + 555 + 0)
        self.assertEqual(agg["net_tokens"], 31995 + 35932 + 77982 + 1000)
        self.assertEqual(agg["saved_tokens"], agg["headroom_saved"])
        self.assertEqual(agg["avg_original_tokens"],
                         round((33279 + 37220 + 78537 + 1000) / 4))
        self.assertEqual(agg["avg_net_tokens"], round((31995 + 35932 + 77982 + 1000) / 4))

    def test_empty_aggregate_has_all_keys(self):
        agg = routellm_service._aggregate_savings([])
        for k in ("requests", "original_tokens", "headroom_saved", "net_tokens",
                  "saved_tokens", "savings_pct", "avg_original_tokens",
                  "avg_net_tokens", "headroom_pct_of_original"):
            self.assertIn(k, agg)
        self.assertEqual(agg["requests"], 0)
        self.assertEqual(agg["savings_pct"], 0.0)


class TestGetStats(unittest.TestCase):
    def setUp(self):
        _reset_cache()

    def tearDown(self):
        _reset_cache()

    def test_offline_without_journal(self):
        with patch.object(routellm_service, "_read_journal", return_value=[]):
            res = routellm_service.get_routellm_stats(cache_ttl=0)
        self.assertEqual(res["status"], "offline")
        self.assertIn("error", res)
        self.assertEqual(res["routing"]["by_model"], [])
        self.assertEqual(res["savings"]["requests"], 0)

    def test_online_composes_routing_and_savings(self):
        def fake_read(unit, since, limit=20000):
            return ROUTE_LINES if unit == routellm_service._ROUTELLM_UNIT else HEADROOM_LINES

        with patch.object(routellm_service, "_read_journal", side_effect=fake_read):
            res = routellm_service.get_routellm_stats(cache_ttl=0)
        self.assertEqual(res["status"], "online")
        self.assertEqual(res["routing"]["requests"], 5)
        self.assertEqual(res["savings"]["requests"], 4)
        self.assertEqual(res["savings"]["headroom_saved"], 3127)
        self.assertEqual(res["savings"]["headroom_formatted"], "3.1k")
        self.assertFalse(res["caveman_available"])
        self.assertTrue(res["caveman_reason"])
        # 12 groesste Ereignisse, hier nur 4 vorhanden.
        self.assertEqual(len(res["recent"]), 4)

    def test_recent_sorted_desc_by_original(self):
        def fake_read(unit, since, limit=20000):
            return [] if unit == routellm_service._ROUTELLM_UNIT else HEADROOM_LINES

        with patch.object(routellm_service, "_read_journal", side_effect=fake_read):
            res = routellm_service.get_routellm_stats(cache_ttl=0)
        origs = [i["original_tokens"] for i in res["recent"]]
        self.assertEqual(origs, sorted(origs, reverse=True))

    def test_cache_reused(self):
        with patch.object(routellm_service, "_read_journal", return_value=ROUTE_LINES) as spy:
            a = routellm_service.get_routellm_stats(cache_ttl=60)
            b = routellm_service.get_routellm_stats(cache_ttl=60)
        self.assertIs(a, b)
        # 2 Units x 1 Aufruf = 2, beim zweiten Mal keiner mehr.
        self.assertEqual(spy.call_count, 2)

    def test_window_passed_to_journal(self):
        seen = {}

        def fake_read(unit, since, limit=20000):
            seen[unit] = since
            return []

        with patch.object(routellm_service, "_read_journal", side_effect=fake_read):
            routellm_service.get_routellm_stats(window="7d", cache_ttl=0)
        self.assertEqual(seen[routellm_service._ROUTELLM_UNIT], "-7d")
        self.assertEqual(seen[routellm_service._NINEROUTER_UNIT], "-7d")

    def test_cache_is_per_window(self):
        # Regression: /api/system-stats pollt dauerhaft 24h. Ohne
        # Fensterschluessel im Cache liefert ein 7d-Request danach die
        # 24h-Zahlen — Beschriftung und Daten waeren nicht mehr deckungsgleich.
        def fake_read(unit, since, limit=20000):
            return ROUTE_LINES if unit == routellm_service._ROUTELLM_UNIT else HEADROOM_LINES

        with patch.object(routellm_service, "_read_journal", side_effect=fake_read) as spy:
            a = routellm_service.get_routellm_stats(window="24h", cache_ttl=60)
            b = routellm_service.get_routellm_stats(window="7d", cache_ttl=60)
            a2 = routellm_service.get_routellm_stats(window="24h", cache_ttl=60)
        self.assertIsNot(a, b)
        self.assertIs(a, a2)
        self.assertEqual(a["window"], "24h")
        self.assertEqual(b["window"], "7d")
        # 3 Fenster-fremde Aufrufe: 24h (2 Units) + 7d (2 Units); der
        # zweite 24h-Aufruf kommt aus dem Cache.
        self.assertEqual(spy.call_count, 4)

    def test_payload_has_no_credentials(self):
        def fake_read(unit, since, limit=20000):
            return ROUTE_LINES if unit == routellm_service._ROUTELLM_UNIT else HEADROOM_LINES

        with patch.object(routellm_service, "_read_journal", side_effect=fake_read):
            blob = str(routellm_service.get_routellm_stats(cache_ttl=0))
        for secret in ("sk-", "apiKey", "password", "Authorization"):
            self.assertNotIn(secret, blob)


if __name__ == "__main__":
    unittest.main()
