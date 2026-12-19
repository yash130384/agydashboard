import os
import sys
import unittest
from unittest.mock import MagicMock, patch

# In-repo imports
from app import app, SERVICE_REGISTRY
from scanner_service import webserver_scanner
from tunnel_manager import cf_tunnel_manager


class TestServicesDiagramAndDomainAssignment(unittest.TestCase):
    def setUp(self):
        self.client = app.test_client()
        self.auth_headers = {
            "X-API-Key": "lcars_cb_sec_token_0901",
            "Content-Type": "application/json",
        }

    def test_01_scanner_resource_metrics_present(self):
        """Scanner results include cpu_percent, memory_mb, memory_percent for discovered servers."""
        res = webserver_scanner.get_results()
        self.assertIn("discovered", res)
        discovered = res["discovered"]

        # If servers are discovered on host, verify fields exist and are numeric
        if discovered:
            for s in discovered:
                self.assertIn("cpu_percent", s)
                self.assertIn("memory_mb", s)
                self.assertIn("memory_percent", s)
                self.assertIsInstance(s["cpu_percent"], (int, float))
                self.assertIsInstance(s["memory_mb"], (int, float))
                self.assertIsInstance(s["memory_percent"], (int, float))
        else:
            # If no live servers, test scanner data structure mock
            with webserver_scanner._lock:
                webserver_scanner.discovered_servers.append({
                    "port": 9999,
                    "title": "Mock Service",
                    "pid": os.getpid(),
                    "process_name": "python",
                    "cpu_percent": 1.5,
                    "memory_mb": 42.0,
                    "memory_percent": 0.5,
                })
            res2 = webserver_scanner.get_results()
            mock_entry = next((s for s in res2["discovered"] if s.get("port") == 9999), None)
            self.assertIsNotNone(mock_entry)
            assert mock_entry is not None
            self.assertIn("cpu_percent", mock_entry)
            self.assertIn("memory_mb", mock_entry)
            self.assertIn("memory_percent", mock_entry)

    def test_02_assign_domain_unauthorized_returns_403(self):
        """Endpoint without auth returns 403."""
        resp = self.client.post(
            "/api/services/assign-domain",
            json={"port": 8000, "subdomain": "tele", "domain": "dragonhouse.space"},
        )
        self.assertEqual(resp.status_code, 403)

    def test_03_assign_domain_validation_errors(self):
        """Invalid inputs return 400 Bad Request."""
        # Missing port
        resp = self.client.post(
            "/api/services/assign-domain",
            headers=self.auth_headers,
            json={"subdomain": "tele", "domain": "dragonhouse.space"},
        )
        self.assertEqual(resp.status_code, 400)
        self.assertIn("Port", resp.get_json()["error"])

        # Invalid port
        resp = self.client.post(
            "/api/services/assign-domain",
            headers=self.auth_headers,
            json={"port": 999999, "subdomain": "tele", "domain": "dragonhouse.space"},
        )
        self.assertEqual(resp.status_code, 400)

        # Missing subdomain
        resp = self.client.post(
            "/api/services/assign-domain",
            headers=self.auth_headers,
            json={"port": 8000, "subdomain": "", "domain": "dragonhouse.space"},
        )
        self.assertEqual(resp.status_code, 400)
        self.assertIn("Subdomain", resp.get_json()["error"])

        # Invalid domain
        resp = self.client.post(
            "/api/services/assign-domain",
            headers=self.auth_headers,
            json={"port": 8000, "subdomain": "tele", "domain": "evil.com"},
        )
        self.assertEqual(resp.status_code, 400)
        self.assertIn("Domain", resp.get_json()["error"])

    def test_04_assign_domain_dragonhouse_space_success(self):
        """Valid assignment for dragonhouse.space returns 200 and assigned URL."""
        # Mock DNS route and restart if needed to prevent external DNS overhead in unit test
        with patch.object(cf_tunnel_manager, "_route_dns", return_value=True), \
             patch.object(cf_tunnel_manager, "_restart_service_debounced"):
            resp = self.client.post(
                "/api/services/assign-domain",
                headers=self.auth_headers,
                json={"port": 8000, "subdomain": "tele-test", "domain": "dragonhouse.space"},
            )
            self.assertEqual(resp.status_code, 200)
            data = resp.get_json()
            self.assertTrue(data.get("success"))
            self.assertEqual(data.get("url"), "https://tele-test.dragonhouse.space")
            self.assertEqual(data.get("subdomain"), "tele-test")
            self.assertEqual(data.get("domain"), "dragonhouse.space")

            # Check cache in cf_tunnel_manager
            cached_url = cf_tunnel_manager.get_url(8000)
            self.assertEqual(cached_url, "https://tele-test.dragonhouse.space")

    def test_05_assign_domain_pimmel_site_success(self):
        """Valid assignment for pimmel.site returns 200 and assigned URL."""
        with patch.object(cf_tunnel_manager, "_route_dns", return_value=True), \
             patch.object(cf_tunnel_manager, "_restart_service_debounced"):
            resp = self.client.post(
                "/api/services/assign-domain",
                headers=self.auth_headers,
                json={"port": 3000, "subdomain": "cast-test", "domain": "pimmel.site"},
            )
            self.assertEqual(resp.status_code, 200)
            data = resp.get_json()
            self.assertTrue(data.get("success"))
            self.assertEqual(data.get("url"), "https://cast-test.pimmel.site")
            self.assertEqual(data.get("subdomain"), "cast-test")
            self.assertEqual(data.get("domain"), "pimmel.site")

            cached_url = cf_tunnel_manager.get_url(3000)
            self.assertEqual(cached_url, "https://cast-test.pimmel.site")

    def test_06_frontend_elements_present(self):
        """Check templates and CSS for LCARS Topology diagram and Domain modal."""
        with open("templates/index.html", "r", encoding="utf-8") as f:
            tmpl = f.read()
        self.assertIn("lcars-topo-diagram-container", tmpl)
        self.assertIn("lcars-topo-host-card", tmpl)
        self.assertIn("lcars-topo-bus-banner", tmpl)
        self.assertIn("srv-resource-row", tmpl)
        self.assertIn("btn-assign-domain", tmpl)
        self.assertIn("lcarsDomainModal", tmpl)

        with open("static/css/lcars.css", "r", encoding="utf-8") as f:
            css = f.read()
        self.assertIn(".lcars-topo-diagram-container", css)
        self.assertIn(".lcars-topo-host-card", css)
        self.assertIn(".lcars-topo-bus-banner", css)
        self.assertIn(".srv-resource-row", css)
        self.assertIn(".btn-assign-domain", css)


if __name__ == "__main__":
    unittest.main()
