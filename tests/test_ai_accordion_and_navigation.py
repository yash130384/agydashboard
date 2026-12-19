#!/usr/bin/env python3
"""
Regression test suite for KI Accordion, direct child navigation,
Cactus voice routing, legacy aliases, and permissions in LCARS System Dashboard.
"""

import json
import re
import subprocess
import unittest
from app import app
from permissions_service import VALID_SECTIONS, PermissionsService
from lcars_test_auth import create_admin_session, revoke_test_user


class TestAiAccordionAndNavigation(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Echte Session: "0901" ist keine gueltige Session-Id (validate_session
        # verlangt len >= 16), damit war GET / immer die Login-Seite.
        sid, cls._user_id, _ = create_admin_session()
        cls.client = app.test_client()
        cls.client.set_cookie("lcars_session", sid)

    @classmethod
    def tearDownClass(cls):
        revoke_test_user(cls._user_id)

    def test_left_pillar_ai_accordion_rendered(self):
        resp = self.client.get("/")
        self.assertEqual(resp.status_code, 200)
        html = resp.get_data(as_text=True)

        # Accordion parent
        self.assertIn('id="nav-ai-group"', html)
        self.assertIn('id="btn-cat-ai"', html)
        self.assertIn("handleAiPillClick()", html)
        self.assertIn('id="aiFoldIcon"', html)
        self.assertIn('id="ai-subpillar"', html)

        # Direct child items inside subpillar
        for child in ("ai-info",):
            with self.subTest(child=child):
                self.assertIn(f'id="btn-cat-{child}"', html)
                self.assertIn(f"switchCategory('{child}')", html)

        # Legacy fallback button exists and is hidden
        self.assertIn('id="btn-cat-agents"', html)
        self.assertIn('style="display: none;"', html)

    def test_main_ai_sections_and_subnav_rendered(self):
        resp = self.client.get("/")
        self.assertEqual(resp.status_code, 200)
        html = resp.get_data(as_text=True)

        # Main overview section and cards
        self.assertIn('id="section-ai"', html)
        self.assertIn("LCARS KÜNSTLICHE INTELLIGENZ // BEREICHSÜBERSICHT", html)
        self.assertIn("⚡ 9ROUTER COMM-LINK", html)
        self.assertIn("🤖 HERMES SYSTEM-AGENTEN", html)
        self.assertIn("🚀 ANTIGRAVITY IDE", html)
        self.assertIn("📊 KI-INFO &amp; TELEMETRIE", html)

        # Dedicated sub-sections exist
        for sec in ("9router", "hermes", "ide", "ai-info"):
            with self.subTest(section=sec):
                self.assertIn(f'id="section-{sec}"', html)

    def test_permissions_valid_sections_and_ui_checkboxes(self):
        expected_ai_sections = {"ai", "9router", "hermes", "ide", "agents", "ai-info"}
        self.assertTrue(expected_ai_sections.issubset(VALID_SECTIONS))

        perm = PermissionsService()
        status = perm.get_public_status()
        self.assertIsInstance(status.get("locked_sections"), list)

        # Verify UI checkboxes in HTML
        resp = self.client.get("/")
        html = resp.get_data(as_text=True)
        for sec in ("ai", "9router", "hermes", "ide", "ai-info", "agents"):
            with self.subTest(perm_checkbox=sec):
                self.assertIn(f'id="permLock_{sec}"', html)
                self.assertIn(f'value="{sec}"', html)

    def test_frontend_js_legacy_mapping_and_permission_guard(self):
        with open("static/js/lcars_dashboard.js", "r", encoding="utf-8") as f:
            js = f.read()

        # Legacy category agents mapped to 9router in switchCategory
        self.assertIn("if (catId === 'agents') {", js)
        self.assertIn("catId = '9router';", js)

        # Legacy alias hidden in applyPermissionsVisibility
        self.assertIn("if (secId === 'agents') {", js)
        self.assertIn("btn.style.display = 'none';", js)

    def test_javascript_syntax_with_node_check(self):
        proc = subprocess.run(
            ["node", "--check", "static/js/lcars_dashboard.js"],
            text=True,
            capture_output=True,
        )
        self.assertEqual(proc.returncode, 0, f"lcars_dashboard.js failed node --check: {proc.stderr}")


if __name__ == "__main__":
    unittest.main()
