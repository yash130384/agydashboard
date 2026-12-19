#!/usr/bin/env python3
"""
Test Suite for Personal Area ("Persönlicher Bereich") in LCARS System Dashboard.
Tests:
- Permission definition for 'personal' in PermissionsService
- Navigation to 'personal' via Cactus voice/text commands
- Left pillar structure: Personal accordion button and grouped sub-items
- Main content sections: section-personal with subnav and overview cards
- Direct HTTP endpoint GET / rendering personal area HTML components
"""

import unittest
from app import app
from permissions_service import VALID_SECTIONS, PermissionsService
from lcars_test_auth import create_admin_session, revoke_test_user


class TestPersonalArea(unittest.TestCase):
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

    def test_permissions_valid_sections(self):
        self.assertIn("personal", VALID_SECTIONS)
        self.assertTrue({"ai", "9router", "hermes", "ide", "ai-info"}.issubset(VALID_SECTIONS))
        perm = PermissionsService()
        status = perm.get_public_status()
        self.assertIsInstance(status.get("locked_sections"), list)

    def test_left_pillar_personal_group_rendered(self):
        resp = self.client.get("/")
        self.assertEqual(resp.status_code, 200)
        html = resp.get_data(as_text=True)

        # Check personal parent button in sidebar
        self.assertIn('id="btn-cat-personal"', html)
        self.assertIn('handlePersonalPillClick()', html)
        self.assertIn('id="personal-subpillar"', html)

        # AI sections are grouped under accordion
        self.assertIn('id="btn-cat-ai"', html)
        self.assertIn('id="ai-subpillar"', html)
        self.assertIn('id="btn-cat-ai-info"', html)
        self.assertIn('id="btn-cat-db"', html)

        # Check personal subpillar items (Fantasy and Solar retained per Task 1 cleanup)
        self.assertIn('id="btn-cat-fantasy"', html)
        self.assertIn('id="btn-cat-solar"', html)

    def test_main_personal_section_rendered(self):
        resp = self.client.get("/")
        self.assertEqual(resp.status_code, 200)
        html = resp.get_data(as_text=True)

        # Check section-personal exists
        self.assertIn('id="section-personal"', html)
        self.assertIn("LCARS PERSÖNLICHER BEREICH", html)

        # Check overview cards
        self.assertIn('id="personalFantasyTeam"', html)
        self.assertIn('id="personalSolarPv"', html)
        self.assertIn('id="personalHaStatus"', html)
        self.assertIn('id="personalCyclePartner"', html)
        self.assertIn('id="personalPulsecastStatus"', html)

        # Check subnav in personal child sections
        self.assertIn('id="section-fantasy"', html)
        self.assertIn('id="section-solar"', html)
        self.assertIn('id="section-homeassistant"', html)
        self.assertIn('id="section-cycle"', html)
        self.assertIn('id="section-pulsecast"', html)
        self.assertIn('id="section-fitness"', html)


if __name__ == "__main__":
    unittest.main()
