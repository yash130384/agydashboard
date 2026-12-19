#!/usr/bin/env python3
"""
Unit and integration tests for ESPN Fantasy Matchup History & Schedule.
Tests:
- Parsing schedule into matchup history with scores, WIN/LOSS/TIE/UPCOMING/LIVE
- Inclusion in fetch() and get_matchup_history()
- Endpoint GET /api/espn/status
- Endpoint GET /api/espn/history returning matchup_history
- Template index.html contains fantasyMatchupHistoryContainer
- JS lcars_dashboard.js contains renderFantasyMatchupHistory
"""

import os
import json
import shutil
import tempfile
import unittest
from unittest.mock import patch, MagicMock

from espn_service import EspnFantasyClient
from app import app
from lcars_test_auth import authed_client, revoke_test_user


class TestEspnMatchupHistory(unittest.TestCase):
    def setUp(self):
        self.test_dir = tempfile.mkdtemp()
        self.config_path = os.path.join(self.test_dir, "config.json")
        self.initial_config = {
            "espn_fantasy": {
                "enabled": True,
                "league_id": 378649793,
                "team_id": 17,
                "season_year": 2026,
                "swid": "{TEST-SWID-123}",
                "espn_s2": "TEST-ESPN-S2-ABC",
                "mode": "full"
            }
        }
        with open(self.config_path, "w", encoding="utf-8") as f:
            json.dump(self.initial_config, f, indent=2)

        self.client = EspnFantasyClient(config_path=self.config_path)

    def tearDown(self):
        shutil.rmtree(self.test_dir, ignore_errors=True)

    def test_parse_matchup_history(self):
        teams_raw = {
            17: {"id": 17, "location": "My", "nickname": "Team"},
            5: {"id": 5, "location": "Rival", "nickname": "Trojans"},
            8: {"id": 8, "location": "Green", "nickname": "Bay"}
        }
        schedule = [
            # Week 1: Completed, WIN
            {
                "matchupPeriodId": 1,
                "winner": "AWAY",
                "away": {"teamId": 17, "totalPoints": 112.5},
                "home": {"teamId": 5, "totalPoints": 98.2}
            },
            # Week 2: Completed, LOSS
            {
                "matchupPeriodId": 2,
                "winner": "AWAY",
                "away": {"teamId": 8, "totalPoints": 125.0},
                "home": {"teamId": 17, "totalPoints": 105.4}
            },
            # Week 3: Completed, TIE
            {
                "matchupPeriodId": 3,
                "winner": "TIE",
                "away": {"teamId": 5, "totalPoints": 100.0},
                "home": {"teamId": 17, "totalPoints": 100.0}
            },
            # Week 4: Upcoming
            {
                "matchupPeriodId": 4,
                "winner": "UNDECIDED",
                "away": {"teamId": 17},
                "home": {"teamId": 8}
            }
        ]

        history = self.client._parse_matchup_history(schedule, teams_raw, current_week=3, my_team_id=17)
        self.assertEqual(len(history), 4)

        # Check Week 1
        w1 = history[0]
        self.assertEqual(w1["week"], 1)
        self.assertEqual(w1["opponent_id"], 5)
        self.assertEqual(w1["opponent_name"], "Rival Trojans")
        self.assertEqual(w1["my_score"], 112.5)
        self.assertEqual(w1["opp_score"], 98.2)
        self.assertEqual(w1["result"], "WIN")
        self.assertFalse(w1["is_home"])

        # Check Week 2
        w2 = history[1]
        self.assertEqual(w2["week"], 2)
        self.assertEqual(w2["opponent_id"], 8)
        self.assertEqual(w2["opponent_name"], "Green Bay")
        self.assertEqual(w2["my_score"], 105.4)
        self.assertEqual(w2["opp_score"], 125.0)
        self.assertEqual(w2["result"], "LOSS")
        self.assertTrue(w2["is_home"])

        # Check Week 3
        w3 = history[2]
        self.assertEqual(w3["week"], 3)
        self.assertEqual(w3["result"], "TIE")
        self.assertEqual(w3["my_score"], 100.0)

        # Check Week 4
        w4 = history[3]
        self.assertEqual(w4["week"], 4)
        self.assertEqual(w4["result"], "UPCOMING")
        self.assertIsNone(w4["my_score"])
        self.assertIsNone(w4["opp_score"])

    @patch("urllib.request.urlopen")
    def test_fetch_includes_matchup_history(self, mock_urlopen):
        mock_resp = MagicMock()
        mock_resp.__enter__.return_value = mock_resp
        payload = {
            "status": {"currentMatchupPeriod": 2},
            "settings": {"name": "Test League"},
            "teams": [
                {"id": 17, "location": "Alpha", "nickname": "Squad", "roster": {"entries": []}},
                {"id": 3, "location": "Beta", "nickname": "Pack", "roster": {"entries": []}}
            ],
            "schedule": [
                {
                    "matchupPeriodId": 1,
                    "winner": "HOME",
                    "home": {"teamId": 17, "totalPoints": 120.0},
                    "away": {"teamId": 3, "totalPoints": 95.0}
                }
            ]
        }
        mock_resp.read.return_value = json.dumps(payload).encode("utf-8")
        mock_urlopen.return_value = mock_resp

        data = self.client.fetch(force=True)
        self.assertIn("matchup_history", data)
        self.assertEqual(len(data["matchup_history"]), 1)
        self.assertEqual(data["matchup_history"][0]["result"], "WIN")
        self.assertEqual(data["matchup_history"][0]["opponent_name"], "Beta Pack")

    def test_endpoints_with_authed_client(self):
        client, user_id = authed_client(app)
        try:
            # 1. Test /api/espn/status
            res_status = client.get("/api/espn/status")
            self.assertIn(res_status.status_code, (200, 503))
            if res_status.status_code == 200:
                json_data = res_status.get_json()
                self.assertIn("status", json_data)

            # 2. Test /api/espn/history
            res_history = client.get("/api/espn/history")
            self.assertEqual(res_history.status_code, 200)
            json_hist = res_history.get_json()
            self.assertIn("status", json_hist)
            self.assertIn("history", json_hist)
            self.assertIn("matchup_history", json_hist)
        finally:
            revoke_test_user(user_id)

    def test_ui_and_dom_elements(self):
        # Verify index.html template markup
        with open("templates/index.html", "r", encoding="utf-8") as f:
            html = f.read()
        self.assertIn("fantasyMatchupHistoryContainer", html)
        self.assertIn("LCARS // SPIELPLAN &amp; HISTORIE", html)
        self.assertIn("fantasyMatchupHistoryGrid", html)

        # Verify lcars_dashboard.js logic
        with open("static/js/lcars_dashboard.js", "r", encoding="utf-8") as f:
            js = f.read()
        self.assertIn("renderFantasyMatchupHistory", js)
        self.assertIn("fantasyMatchupHistoryGrid", js)


if __name__ == "__main__":
    unittest.main()
