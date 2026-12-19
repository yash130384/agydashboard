import unittest
from unittest.mock import patch
import router9_service

class TestRouter9Service(unittest.TestCase):
    def test_get_9router_stats_offline_or_online(self):
        with router9_service._9router_stats_lock:
            router9_service._9router_stats_cache = None
            router9_service._9router_stats_cache_ts = 0

        stats = router9_service.get_9router_stats(cache_ttl=0)
        self.assertIsInstance(stats, dict)
        self.assertIn("status", stats)
        self.assertIn("totals", stats)

    def test_recent_requests_parsing(self):
        with router9_service._9router_stats_lock:
            router9_service._9router_stats_cache = None
            router9_service._9router_stats_cache_ts = 0

        fake_ts = "2025-01-15T12:00:00Z"
        tokens_json = '{"cached_tokens": 10, "total_tokens": 50}'
        fake_row = (1, fake_ts, "openai", "gpt-4", 20, 30, 0.001, "ok", tokens_json, "{}")

        with patch("os.path.exists", return_value=True), \
             patch("sqlite3.connect") as mock_connect:
            mock_conn = mock_connect.return_value
            mock_cursor = mock_conn.cursor.return_value

            def mock_execute(query, *args):
                mock_cursor.fetchall.return_value = []
                mock_cursor.fetchone.return_value = (0, 0, 0, 0.0)
                if "FROM usageHistory" in query and "LIMIT 15" in query:
                    mock_cursor.fetchall.return_value = [fake_row]
                return mock_cursor

            mock_cursor.execute.side_effect = mock_execute

            stats = router9_service.get_9router_stats(cache_ttl=0)
            self.assertEqual(stats["status"], "online")
            reqs = stats.get("recent_history", [])
            self.assertEqual(len(reqs), 1)
            self.assertEqual(reqs[0]["cached_tokens"], 10)
            self.assertEqual(reqs[0]["total_tokens"], 50)
            self.assertIn(".", reqs[0]["time_display"])

if __name__ == "__main__":
    unittest.main()
