#!/usr/bin/env python3
"""
Unit tests for ESPN Smart Free Agent Search (FLEX, 3-stage value calculation, LCARS dashboard).
"""

import json
import os
import shutil
import tempfile
import unittest
from unittest.mock import patch

from espn_service import EspnFantasyClient


class TestEspnSmartWaiver(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.mkdtemp()
        self.config_path = os.path.join(self.tmpdir, "config.json")
        with open(self.config_path, "w", encoding="utf-8") as f:
            json.dump({
                "espn_fantasy": {
                    "league_id": 12345,
                    "team_id": 1,
                    "season_year": 2026,
                    "swid": "{TEST-SWID}",
                    "espn_s2": "test_s2",
                    "mode": "manual"
                }
            }, f, indent=2)
        self.client = EspnFantasyClient(config_path=self.config_path)

    def tearDown(self):
        shutil.rmtree(self.tmpdir, ignore_errors=True)

    def test_smart_waiver_flex_compatibility(self):
        """Testet, dass ein FLEX-fähiger Free Agent (WR) einen RB auf der Bank ersetzen kann."""
        roster_data = [
            # Starters
            {"player_id": 101, "name": "Starter QB", "position": "QB", "slot": "QB", "slot_id": 0, "is_starter": True, "projected": 18.0},
            {"player_id": 102, "name": "Starter RB1", "position": "RB", "slot": "RB", "slot_id": 2, "is_starter": True, "projected": 14.0},
            {"player_id": 103, "name": "Starter WR1", "position": "WR", "slot": "WR", "slot_id": 4, "is_starter": True, "projected": 15.0},
            {"player_id": 104, "name": "Starter TE", "position": "TE", "slot": "TE", "slot_id": 6, "is_starter": True, "projected": 8.0},
            {"player_id": 105, "name": "Starter FLEX", "position": "RB", "slot": "FLEX", "slot_id": 23, "is_starter": True, "projected": 9.0},
            # Bench: Ein RB auf der Bank mit 3.0 Punkten
            {"player_id": 201, "name": "Bench RB", "position": "RB", "slot": "BENCH", "slot_id": 20, "is_starter": False, "is_ir": False, "is_locked": False, "projected": 3.0}
        ]

        # Free Agent: Ein WR mit 11.5 Punkten (FLEX-fähig: eligible_slots 4, 23, 20)
        fa_data = [
            {
                "player_id": 501,
                "name": "Hot FA WR",
                "position": "WR",
                "pro_team": "DET",
                "projected": 11.5,
                "injury": "ACTIVE",
                "lineup_locked": False,
                "on_waivers": False,
                "eligible_slots": [4, 23, 20]
            }
        ]

        with patch.object(self.client, "fetch", return_value={"status": "ok", "current_week": 5, "roster": roster_data}):
            with patch.object(self.client, "fetch_free_agents", return_value={"status": "ok", "total_available": 1, "free_agents": fa_data}):
                res = self.client.scan_waiver_proposals()

        self.assertEqual(res["status"], "ok")
        self.assertEqual(len(res["proposals"]), 1)
        prop = res["proposals"][0]

        # Cross-Position FLEX Check: WR holt RB von der Bank
        self.assertEqual(prop["player_in_name"], "Hot FA WR")
        self.assertEqual(prop["player_in_position"], "WR")
        self.assertEqual(prop["player_out_name"], "Bench RB")
        self.assertEqual(prop["player_out_position"], "RB")
        self.assertEqual(prop["bench_gain"], 8.5)
        self.assertEqual(prop["projected_gain"], 8.5)

    def test_three_stage_metrics_starter_upgrade(self):
        """Testet Stufe 1 (Starter Upgrade), Stufe 2 (Bench Gain) & Stufe 4 (Impact Score)."""
        roster_data = [
            {"player_id": 101, "name": "Top WR", "position": "WR", "slot": "WR", "slot_id": 4, "is_starter": True, "projected": 16.0},
            {"player_id": 102, "name": "Weak Starter WR", "position": "WR", "slot": "WR", "slot_id": 4, "is_starter": True, "projected": 7.0},
            {"player_id": 201, "name": "Drop Candidate", "position": "WR", "slot": "BENCH", "slot_id": 20, "is_starter": False, "is_ir": False, "is_locked": False, "projected": 2.0}
        ]

        fa_data = [
            {
                "player_id": 502,
                "name": "Super WR",
                "position": "WR",
                "projected": 12.0,
                "injury": "ACTIVE",
                "lineup_locked": False,
                "on_waivers": False,
                "eligible_slots": [4, 23, 20]
            }
        ]

        with patch.object(self.client, "fetch", return_value={"status": "ok", "current_week": 5, "roster": roster_data}):
            with patch.object(self.client, "fetch_free_agents", return_value={"status": "ok", "total_available": 1, "free_agents": fa_data}):
                res = self.client.scan_waiver_proposals()

        prop = res["proposals"][0]

        # Stufe 1: Starter Upgrade vs Weak Starter WR (12.0 - 7.0 = 5.0)
        self.assertIn("starter_upgrade", prop)
        self.assertTrue(prop["starter_upgrade"]["is_starter_upgrade"])
        self.assertEqual(prop["starter_upgrade"]["pts_vs_starter"], 5.0)
        self.assertEqual(prop["starter_upgrade"]["starter_name"], "Weak Starter WR")
        self.assertTrue(prop["is_starter_upgrade"])

        # Stufe 2: Bench Gain vs Drop Candidate (12.0 - 2.0 = 10.0)
        self.assertEqual(prop["bench_gain"], 10.0)

        # Stufe 4: Total Impact Score (0-100)
        self.assertIn("total_impact_score", prop)
        self.assertGreaterEqual(prop["total_impact_score"], 0)
        self.assertLessEqual(prop["total_impact_score"], 100)
        self.assertGreaterEqual(prop["total_impact_score"], 60.0)  # Starkes Starter-Upgrade

    def test_three_stage_metrics_bye_week_coverage(self):
        """Testet Stufe 3: Bye-Week-Coverage wenn Teamspieler in den nächsten 3 Wochen Bye hat."""
        # Woche 5: Starter RB hat Bye in Woche 6 (nächste Woche)
        roster_data = [
            {
                "player_id": 101,
                "name": "Starter RB with Bye",
                "position": "RB",
                "slot": "RB",
                "slot_id": 2,
                "is_starter": True,
                "projected": 12.0,
                "bye_week": 6
            },
            {
                "player_id": 201,
                "name": "Weak Bench RB",
                "position": "RB",
                "slot": "BENCH",
                "slot_id": 20,
                "is_starter": False,
                "is_ir": False,
                "is_locked": False,
                "projected": 3.0,
                "bye_week": 11
            }
        ]

        # Free Agent hat Bye in Woche 10 (nicht Woche 6) -> deckt Woche 6 ab!
        fa_data = [
            {
                "player_id": 503,
                "name": "Cover RB",
                "position": "RB",
                "projected": 8.0,
                "injury": "ACTIVE",
                "lineup_locked": False,
                "on_waivers": False,
                "eligible_slots": [2, 23, 20],
                "bye_week": 10
            }
        ]

        with patch.object(self.client, "fetch", return_value={"status": "ok", "current_week": 5, "roster": roster_data}):
            with patch.object(self.client, "fetch_free_agents", return_value={"status": "ok", "total_available": 1, "free_agents": fa_data}):
                res = self.client.scan_waiver_proposals()

        prop = res["proposals"][0]
        self.assertIn("bye_week_coverage", prop)
        bye_cov = prop["bye_week_coverage"]
        self.assertTrue(bye_cov["has_protection"])
        self.assertEqual(bye_cov["score"], 100)
        self.assertIn("KW 6", bye_cov["text"])
        self.assertIn(6, bye_cov["bye_weeks"])
        self.assertIn("Deckt anstehende Bye-Week ab (KW 6)", prop["reason"])

    def test_bench_depth_only_no_starter_upgrade(self):
        """Testet Vorschlag, der kein Starter-Upgrade ist (nur Bank-Tiefe)."""
        roster_data = [
            {"player_id": 101, "name": "Elite Starter QB", "position": "QB", "slot": "QB", "slot_id": 0, "is_starter": True, "projected": 24.0},
            {"player_id": 201, "name": "Backup QB", "position": "QB", "slot": "BENCH", "slot_id": 20, "is_starter": False, "is_ir": False, "is_locked": False, "projected": 4.0}
        ]

        fa_data = [
            {
                "player_id": 504,
                "name": "Better Backup QB",
                "position": "QB",
                "projected": 14.0,
                "injury": "ACTIVE",
                "lineup_locked": False,
                "on_waivers": False,
                "eligible_slots": [0, 20]
            }
        ]

        with patch.object(self.client, "fetch", return_value={"status": "ok", "current_week": 5, "roster": roster_data}):
            with patch.object(self.client, "fetch_free_agents", return_value={"status": "ok", "total_available": 1, "free_agents": fa_data}):
                res = self.client.scan_waiver_proposals()

        prop = res["proposals"][0]
        self.assertFalse(prop["starter_upgrade"]["is_starter_upgrade"])
        self.assertLess(prop["starter_upgrade"]["pts_vs_starter"], 0)
        self.assertEqual(prop["bench_gain"], 10.0)
        self.assertIn("Bank-Upgrade", prop["reason"])

    def test_ui_template_and_js_contract(self):
        """Verifiziert, dass templates/index.html & static/js/lcars_dashboard.js die LCARS-Stat-Bars & Tags enthalten."""
        html_path = os.path.join(os.path.dirname(__file__), "templates", "index.html")
        js_path = os.path.join(os.path.dirname(__file__), "static", "js", "lcars_dashboard.js")

        with open(html_path, "r", encoding="utf-8") as f:
            html_content = f.read()

        with open(js_path, "r", encoding="utf-8") as f:
            js_content = f.read()

        # HTML-Elemente für Stat-Bars & Status-Tags
        self.assertIn("id=\"fantasyProposalStatusTags\"", html_content)
        self.assertIn("id=\"fantasyProposalTagUpgrade\"", html_content)
        self.assertIn("id=\"fantasyProposalTagBye\"", html_content)
        self.assertIn("id=\"fantasyProposalTagImpact\"", html_content)
        self.assertIn("id=\"fantasyProposalStatBars\"", html_content)
        self.assertIn("id=\"fantasyProposalInBar\"", html_content)
        self.assertIn("id=\"fantasyProposalOutBar\"", html_content)

        # JS-Logik für Stat-Bars & Status-Tags
        self.assertIn("fantasyProposalStatusTags", js_content)
        self.assertIn("fantasyProposalStatBars", js_content)
        self.assertIn("[STARTER UPGRADE:", js_content)
        self.assertIn("[BANK TIEFE]", js_content)
        self.assertIn("[BYE-WEEK SCHUTZ:", js_content)
        self.assertIn("fantasyProposalInBar", js_content)
        self.assertIn("fantasyProposalOutBar", js_content)


if __name__ == "__main__":
    unittest.main()
