#!/usr/bin/env python3
"""Regressionstest: pulsecast_routes.py referenziert permissions_service.

Ursache: beim Refactor nach pulsecast_routes.py (Commit 3944658) wurde der
Import nicht mitgezogen. /api/pulsecast/status lief dadurch live in einen
NameError -> HTTP 500 (curl auf 127.0.0.1:5000 bestaetigt).
"""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import pulsecast_routes


class TestPulsecastRoutesImportHygiene(unittest.TestCase):
    def test_permissions_service_is_importable(self):
        # Bewusst kein assertIsNone: der Import muss erfolgreich sein, sonst
        # ist das Gate still deaktiviert.
        self.assertIsNotNone(
            pulsecast_routes.permissions_service,
            "permissions_service fehlt in pulsecast_routes - /api/pulsecast/status wirft NameError",
        )

    def test_every_global_name_in_registered_routes_resolves(self):
        """Alle Modul-Globals, die die Routen referenzieren, muessen existieren."""
        import inspect
        from flask import Flask

        src = inspect.getsource(pulsecast_routes)
        # Namen, die in api_pulsecast_status benutzt werden.
        used = ["permissions_service"]
        for name in used:
            self.assertIn(name, src, f"{name} wird nicht mehr referenziert - Test ist obsolet")
            self.assertTrue(hasattr(pulsecast_routes, name))

        # Route selbst registrieren: haelt den Test an einer echten Flask-App.
        flask_app = Flask(__name__)
        pulsecast_routes.register_pulsecast_routes(flask_app, lambda section: True)
        client = flask_app.test_client()
        resp = client.get("/api/pulsecast/status")
        self.assertNotEqual(
            resp.status_code, 500, f"/api/pulsecast/status 500: {resp.get_data(as_text=True)[:200]}"
        )


if __name__ == "__main__":
    unittest.main()
