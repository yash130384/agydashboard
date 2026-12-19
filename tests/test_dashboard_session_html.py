#!/usr/bin/env python3
"""
QA-Regressionstest: behebt die kaputte Auth-Fixture, die bis hierher
versteckte Dashboard-HTML-Assertions laufen liess.

Ursache: mehrere UI-Tests setzen den Session-Cookie auf den Wert "0901".
user_service.validate_session verwirft Session-IDs mit len < 16
(user_service.py:409) - "0901" hat 4 Zeichen. Dadurch lieferte GET /
die LOGIN_HTML statt index.html und jede Assertion auf ein Element des
echten Dashboards schlug fehl, ohne dass der Fixture-Bug auffiel.

Diese Tests benutzen eine echte, kurzlebige Session und schlagen damit
dieselbe Code-Path-Assertion fehl, die mit "0901" nur scheinbar geprueft
wurde - jetzt mit korrektem Auth.
"""

import os
import secrets
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import app as main_app
from user_service import user_service

PASSWORD = "QaSessionTest123!"


class TestDashboardHtmlWithRealSession(unittest.TestCase):
    """GET / mit gueltiger Session liefert das echte Dashboard, nicht die Login-Seite."""

    @classmethod
    def setUpClass(cls):
        main_app.USE_FLASK = True
        cls.flask_app = main_app.app
        cls.flask_app.config["TESTING"] = True
        cls.user_service = main_app.user_service
        # Super-Admin-Testuser: eigene Credentials, kein Raten auf Produktivkonten.
        cls.username = f"qa_html_{secrets.token_hex(4)}"
        res = cls.user_service.create_user(
            username=cls.username,
            password=PASSWORD,
            display_name="QA HTML Session",
            allowed_services=["*"],
            notes="test_dashboard_session_html",
        )
        assert res.get("success"), f"Testuser konnte nicht angelegt werden: {res}"
        cls.user_id = res["user_id"]

    @classmethod
    def tearDownClass(cls):
        try:
            cls.user_service.delete_user(cls.user_id)
        except Exception:
            pass

    def _login_session(self):
        """Echte Session-Id fuer den Test-Super-Admin, Cookie-fertig."""
        res = self.user_service.authenticate(self.username, PASSWORD)
        self.assertTrue(res and res.get("success"), f"Test-Login fehlgeschlagen: {res}")
        return self.user_service.create_session(res["user"]["id"])

    def test_fake_pin_cookie_is_rejected_by_validate_session(self):
        """Regression: die alte Fixture nutzte '0901' - das ist keine gueltige Session."""
        self.assertIsNone(user_service.validate_session("0901"))

    def test_real_session_id_is_accepted(self):
        sid = self._login_session()
        self.assertGreaterEqual(len(sid), 16)
        self.assertIsNotNone(user_service.validate_session(sid))

    def test_dashboard_root_serves_dashboard_not_login_with_valid_session(self):
        client = self.flask_app.test_client()
        client.set_cookie("lcars_session", self._login_session())
        resp = client.get("/")
        self.assertEqual(resp.status_code, 200)
        html = resp.get_data(as_text=True)
        # Der <title> unterscheidet Login-Screen ("LCARS ACCESS AUTHORIZATION")
        # und Dashboard ("SYSTEM DASHBOARD") - kein assertIn/NotIn auf den
        # kompletten Body, der traegt eingebettete Tokens.
        self.assertIn("<title>SYSTEM DASHBOARD", html)
        # Nur der Login-Screen hat das Formular mit lcarsLoginForm.
        self.assertNotIn('id="lcarsLoginForm"', html)

    def test_espn_history_endpoint_returns_200_with_valid_session(self):
        """Regression: 403 != 200, weil /api/espn/history ohne Session gesperrt ist."""
        client = self.flask_app.test_client()
        client.set_cookie("lcars_session", self._login_session())
        resp = client.get("/api/espn/history")
        # Kein Body im Fehler-Log: /api/stats-Bereiche duerften Session-Daten
        # enthalten, die nicht ins Testlog gehoeren.
        self.assertEqual(resp.status_code, 200, f"status={resp.status_code}")
        data = resp.get_json()
        self.assertEqual(data["status"], "ok")
        self.assertIn("bot_status", data)
        self.assertIsInstance(data["history"], list)

    def test_free_agent_scan_button_present_with_valid_session(self):
        """Die UI-Assertions, die mit '0901' nie ausgefuehrt wurden."""
        client = self.flask_app.test_client()
        client.set_cookie("lcars_session", self._login_session())
        html = client.get("/").get_data(as_text=True)

        self.assertIn('id="btnFantasyScanFreeAgents"', html)
        self.assertIn("scanFantasyFreeAgents", html)
        self.assertIn('id="fantasyProposalAddDrop"', html)
        self.assertIn('id="fantasyProposalInName"', html)
        self.assertIn('id="fantasyProposalOutName"', html)
        self.assertIn("(+) HOLEN", html)
        self.assertIn("(-) DROPPEN", html)
        self.assertIn('id="fantasyProposalLabel"', html)
        self.assertIn('id="fantasyProposalApplyBtn"', html)
        self.assertIn('id="fantasyProposalDismissBtn"', html)

    def test_scan_freeagents_endpoint_reachable_with_valid_session(self):
        """Der Button darf nicht ins 403 laufen - Route existiert und antwortet."""
        client = self.flask_app.test_client()
        client.set_cookie("lcars_session", self._login_session())
        # limit=0 wird vor jedem Upstream-Call abgelehnt -> kein Live-Netzzugriff.
        resp = client.post("/api/espn/scan-freeagents", json={"limit": 0})
        self.assertEqual(resp.status_code, 400, f"status={resp.status_code}")
        self.assertIn("limit", resp.get_json()["message"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
