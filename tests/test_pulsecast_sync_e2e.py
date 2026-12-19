import unittest
import urllib.request
import urllib.error
import json
import subprocess

class TestPulsecastSyncLiveE2E(unittest.TestCase):
    BASE_URL = "http://127.0.0.1:5000"
    AUTH_CODE = "0901"

    def test_01_sync_endpoint_unauthorized_without_code(self):
        req = urllib.request.Request(
            f"{self.BASE_URL}/api/pulsecast/sync",
            data=b"{}",
            headers={"Content-Type": "application/json"},
            method="POST"
        )
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(req)
        self.assertEqual(ctx.exception.code, 403)
        body = json.loads(ctx.exception.read().decode())
        self.assertFalse(body.get("success"))
        self.assertTrue(body.get("locked"))

    def test_02_sync_endpoint_live_post(self):
        req = urllib.request.Request(
            f"{self.BASE_URL}/api/pulsecast/sync",
            data=json.dumps({"xtreamSyncIntervalHours": 2}).encode(),
            headers={
                "Content-Type": "application/json",
                "X-Command-Code": self.AUTH_CODE
            },
            method="POST"
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            self.assertEqual(resp.status, 200)
            data = json.loads(resp.read().decode())
            self.assertIn("xtreamSyncIntervalHours", data)
            self.assertEqual(data["xtreamSyncIntervalHours"], 2)

    def test_03_xdcc_load_cast_logs_logged_sync(self):
        res = subprocess.run(
            ["journalctl", "--user", "-u", "pulsecast.service", "-n", "30", "--no-pager"],
            capture_output=True,
            text=True,
            timeout=5
        )
        self.assertEqual(res.returncode, 0)
        logs = res.stdout
        self.assertIn("[Xtream] Setting sync interval to 2 hours.", logs)
        self.assertIn("[Xtream] Cache updated", logs)

    def test_04_catalog_endpoint_live_after_sync(self):
        req = urllib.request.Request(
            f"{self.BASE_URL}/api/pulsecast/media-library?category=all&page=1&limit=5",
            headers={"X-Command-Code": self.AUTH_CODE},
            method="GET"
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            self.assertEqual(resp.status, 200)
            data = json.loads(resp.read().decode())
            self.assertIn("items", data)
            self.assertIn("availableSubcategories", data)
            self.assertGreater(len(data["items"]), 0)

if __name__ == "__main__":
    unittest.main()
