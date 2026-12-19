#!/usr/bin/env python3
"""
Tests für Free-Agent-Fetch, Waiver-Scan-Heuristik und ADD_DROP-Ausführung.
Deckt die Safeguards ab: keine gelockten/IR-Spieler droppen, keine gesperrten
oder verletzten Free Agents hinzufügen, korrektes ESPN-FREEAGENT-Payload.
"""

import json
import os
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

from espn_service import EspnFantasyClient


def _roster_entry(slot_id, pid, name, locked=False, injury="ACTIVE", slots=None):
    return {
        "lineupSlotId": slot_id,
        "playerPoolEntry": {
            "lineupLocked": locked,
            "player": {
                "id": pid,
                "fullName": name,
                "injuryStatus": injury,
                "eligibleSlots": slots if slots is not None else [slot_id, 20]
            }
        }
    }


class TestFreeAgents(unittest.TestCase):
    def setUp(self):
        self.test_dir = tempfile.mkdtemp()
        self.config_path = os.path.join(self.test_dir, "config.json")
        with open(self.config_path, "w", encoding="utf-8") as f:
            json.dump({"espn_fantasy": {
                "league_id": 1, "team_id": 2, "season_year": 2026,
                "swid": "{SWID}", "espn_s2": "S2", "mode": "manual"
            }}, f, indent=2)
        self.client = EspnFantasyClient(config_path=self.config_path)

    def tearDown(self):
        shutil.rmtree(self.test_dir, ignore_errors=True)

    # ------------------------------------------------------------------
    def test_fetch_free_agents_parses_pool(self):
        payload = {"players": [
            {"status": "FREEAGENT", "lineupLocked": False, "player": {
                "id": 900, "fullName": "Alpha RB", "defaultPositionId": 2, "proTeamId": 15,
                "injuryStatus": "ACTIVE", "eligibleSlots": [2, 3, 20], "ownership": {"percentOwned": 12.5},
                "stats": [{"scoringPeriodId": 1, "statSplitTypeId": 1, "statSourceId": 1, "appliedTotal": 9.5},
                          {"scoringPeriodId": 2, "statSplitTypeId": 1, "statSourceId": 1, "appliedTotal": 99.0}]}},
            {"status": "WAIVERS", "lineupLocked": True, "player": {
                "id": 901, "fullName": "Beta WR", "defaultPositionId": 3, "proTeamId": 10,
                "injuryStatus": "ACTIVE", "eligibleSlots": [3, 4, 20], "stats": []}},
            {"status": "ONTEAM", "lineupLocked": True, "player": {
                "id": 902, "fullName": "Gamma", "defaultPositionId": 3, "proTeamId": 10,
                "injuryStatus": "ACTIVE", "eligibleSlots": [3], "stats": []}},
        ]}

        class _Resp:
            def __enter__(self_inner): return self_inner
            def __exit__(self_inner, *a): return False
            def read(self_inner): return json.dumps(payload).encode("utf-8")

        with patch("urllib.request.urlopen", return_value=_Resp()):
            res = self.client.fetch_free_agents(limit=10)

        self.assertEqual(res["status"], "ok")
        self.assertEqual(res["total_available"], 2)  # ONTEAM-Eintrag ausgefiltert
        self.assertEqual(len(res["free_agents"]), 2)
        top = res["free_agents"][0]
        self.assertEqual(top["player_id"], 900)
        self.assertEqual(top["position"], "RB")
        self.assertEqual(top["pro_team"], "MIA")
        self.assertEqual(top["projected"], 9.5)  # nur scoringPeriodId == 1
        self.assertFalse(top["on_waivers"])
        self.assertTrue(res["free_agents"][1]["on_waivers"])

    def test_fetch_free_agents_requires_auth(self):
        with open(self.config_path, "w", encoding="utf-8") as f:
            json.dump({"espn_fantasy": {"swid": "", "espn_s2": ""}}, f)
        res = self.client.fetch_free_agents()
        self.assertEqual(res["status"], "error")
        self.assertIn("Authentifizierungsdaten", res["error"])

    def test_fetch_free_agents_limit_and_cache(self):
        calls = []

        class _Resp:
            def __enter__(self_inner): return self_inner
            def __exit__(self_inner, *a): return False
            def read(self_inner): return json.dumps({"players": []}).encode("utf-8")

        def _urlopen(*a, **k):
            calls.append(1)
            return _Resp()

        with patch("urllib.request.urlopen", side_effect=_urlopen):
            self.client.fetch_free_agents(limit=5)
            self.client.fetch_free_agents(limit=5)  # Cache-Hit
        self.assertEqual(len(calls), 1)
        with patch("urllib.request.urlopen", side_effect=_urlopen):
            self.client.fetch_free_agents(limit=5, force=True)
        self.assertEqual(len(calls), 2)

    # ------------------------------------------------------------------
    def _wire_roster(self):
        self.client._last_raw_roster_entries = [
            _roster_entry(20, 100, "Locked Bench", locked=True, slots=[3, 20]),
            _roster_entry(20, 101, "Droppable Bench", locked=False, slots=[3, 20]),
            _roster_entry(21, 102, "IR Guy", locked=False, injury="INJURY_RESERVE", slots=[3, 20, 21]),
            _roster_entry(4, 103, "Starter", locked=False, slots=[3, 4, 20]),
        ]
        self.client._last_scoring_period_id = 1

    def test_validate_add_drop_rejects_locked_drop(self):
        self._wire_roster()
        res = self.client.validate_add_drop([
            {"playerId": 100, "type": "FREEAGENT", "fromLineupSlotId": 20, "toLineupSlotId": 0},
            {"playerId": 900, "type": "FREEAGENT", "fromLineupSlotId": -1, "toLineupSlotId": 20},
        ])
        self.assertFalse(res["valid"])
        self.assertIn("gelockt", res["error"])

    def test_validate_add_drop_rejects_ir_drop(self):
        self._wire_roster()
        res = self.client.validate_add_drop([
            {"playerId": 102, "type": "FREEAGENT", "fromLineupSlotId": 21, "toLineupSlotId": 0},
            {"playerId": 900, "type": "FREEAGENT", "fromLineupSlotId": -1, "toLineupSlotId": 20},
        ])
        self.assertFalse(res["valid"])
        self.assertIn("nicht gedroppt", res["error"])

    def test_validate_add_drop_rejects_own_roster_player_add(self):
        self._wire_roster()
        res = self.client.validate_add_drop([
            {"playerId": 101, "type": "FREEAGENT", "fromLineupSlotId": 20, "toLineupSlotId": 0},
            {"playerId": 103, "type": "FREEAGENT", "fromLineupSlotId": -1, "toLineupSlotId": 20},
        ])
        self.assertFalse(res["valid"])
        self.assertIn("kein Free Agent", res["error"])

    def test_validate_add_drop_requires_one_add_one_drop(self):
        self._wire_roster()
        res = self.client.validate_add_drop([
            {"playerId": 101, "type": "FREEAGENT", "fromLineupSlotId": 20, "toLineupSlotId": 0},
        ])
        self.assertFalse(res["valid"])
        self.assertIn("genau ein Drop- und ein Add-Item", res["error"])

    def test_validate_add_drop_accepts_valid_pair(self):
        self._wire_roster()
        res = self.client.validate_add_drop([
            {"playerId": 101, "type": "FREEAGENT", "fromLineupSlotId": 20, "toLineupSlotId": 0},
            {"playerId": 900, "type": "FREEAGENT", "fromLineupSlotId": -1, "toLineupSlotId": 20},
        ])
        self.assertTrue(res["valid"], res["error"])

    def test_validate_add_drop_accepts_native_schema(self):
        self._wire_roster()
        res = self.client.validate_add_drop([
            {"playerId": 900, "type": "ADD", "fromTeamId": 0, "toTeamId": 2, "fromLineupSlotId": -1, "toLineupSlotId": -1},
            {"playerId": 101, "type": "DROP", "fromTeamId": 2, "toTeamId": 0, "fromLineupSlotId": 20, "toLineupSlotId": -1},
        ])
        self.assertTrue(res["valid"], res.get("error"))

    def test_validate_add_drop_rejects_wrong_item_type(self):
        self._wire_roster()
        res = self.client.validate_add_drop([
            {"playerId": 101, "type": "LINEUP", "fromLineupSlotId": 20, "toLineupSlotId": 0},
            {"playerId": 900, "type": "FREEAGENT", "fromLineupSlotId": -1, "toLineupSlotId": 20},
        ])
        self.assertFalse(res["valid"])
        self.assertIn("FREEAGENT", res["error"])

    # ------------------------------------------------------------------
    def test_scan_creates_add_drop_proposals(self):
        roster = [
            {"player_id": 100, "name": "Locked Bench", "slot_id": 20, "is_starter": False,
             "is_ir": False, "is_locked": True, "projected": 0.0, "injury": "OUT"},
            {"player_id": 102, "name": "IR Guy", "slot_id": 21, "is_starter": False,
             "is_ir": True, "is_locked": False, "projected": 0.0, "injury": "INJURY_RESERVE"},
            {"player_id": 103, "name": "Starter", "slot_id": 4, "is_starter": True,
             "is_ir": False, "is_locked": False, "projected": 20.0, "injury": "ACTIVE"},
            {"player_id": 101, "name": "Droppable Bench", "slot_id": 20, "is_starter": False,
             "is_ir": False, "is_locked": False, "projected": 1.0, "injury": "OUT"},
        ]
        fas = [
            {"player_id": 900, "name": "Locked FA", "projected": 12.0, "injury": "ACTIVE",
             "lineup_locked": True, "on_waivers": False, "eligible_slots": [3, 20]},
            {"player_id": 901, "name": "Good FA", "projected": 8.0, "injury": "ACTIVE",
             "lineup_locked": False, "on_waivers": False, "eligible_slots": [3, 20]},
            {"player_id": 902, "name": "Waived FA", "projected": 30.0, "injury": "ACTIVE",
             "lineup_locked": False, "on_waivers": True, "eligible_slots": [3, 20]},
            {"player_id": 903, "name": "Injured FA", "projected": 25.0, "injury": "OUT",
             "lineup_locked": False, "on_waivers": False, "eligible_slots": [3, 20]},
            {"player_id": 904, "name": "QB Only", "projected": 20.0, "injury": "ACTIVE",
             "lineup_locked": False, "on_waivers": False, "eligible_slots": [0, 7]},
        ]
        with patch.object(self.client, "fetch", return_value={
                "status": "ok", "current_week": 3, "roster": roster}), \
             patch.object(self.client, "fetch_free_agents", return_value={
                "status": "ok", "total_available": 386, "free_agents": fas}):
            res = self.client.scan_waiver_proposals()

        self.assertEqual(res["status"], "ok")
        self.assertEqual(res["drop_candidates"], 1)  # nur "Droppable Bench"
        self.assertEqual(len(res["proposals"]), 1)
        prop = res["proposals"][0]
        self.assertEqual(prop["action"], "ADD_DROP")
        self.assertEqual(prop["player_in_name"], "Good FA")
        self.assertEqual(prop["player_out_name"], "Droppable Bench")
        self.assertEqual(prop["projected_gain"], 7.0)
        moves = prop["moves"]
        self.assertEqual(moves[0], {"playerId": 101, "type": "FREEAGENT",
                                    "fromLineupSlotId": 20, "toLineupSlotId": 0})
        self.assertEqual(moves[1], {"playerId": 901, "type": "FREEAGENT",
                                    "fromLineupSlotId": -1, "toLineupSlotId": 20})
        # Safeguards: gelockte, verletzte, waived und slot-fremde FAs wurden übersprungen
        self.assertNotIn(900, [m["playerId"] for m in moves])
        self.assertNotIn(902, [m["playerId"] for m in moves])
        self.assertNotIn(903, [m["playerId"] for m in moves])
        self.assertNotIn(904, [m["playerId"] for m in moves])
        # Audit-Trail
        actions = [e["action"] for e in self.client.get_decision_log()]
        self.assertIn("WAIVER_SCAN", actions)
        self.assertIn("PROPOSAL_CREATED", actions)

    def test_scan_skips_below_min_gain(self):
        roster = [
            {"player_id": 101, "name": "Good Bench", "slot_id": 20, "is_starter": False,
             "is_ir": False, "is_locked": False, "projected": 6.0, "injury": "ACTIVE"},
        ]
        fas = [
            {"player_id": 900, "name": "Marginal FA", "projected": 7.0, "injury": "ACTIVE",
             "lineup_locked": False, "on_waivers": False, "eligible_slots": [3, 20]},
        ]
        with patch.object(self.client, "fetch", return_value={
                "status": "ok", "current_week": 3, "roster": roster}), \
             patch.object(self.client, "fetch_free_agents", return_value={
                "status": "ok", "total_available": 1, "free_agents": fas}):
            res = self.client.scan_waiver_proposals()
        self.assertEqual(res["proposals"], [])
        self.assertEqual(res["drop_candidates"], 1)

    def test_scan_propagates_fetch_errors(self):
        with patch.object(self.client, "fetch", return_value={"status": "error", "message": "HTTP 401"}):
            res = self.client.scan_waiver_proposals()
        self.assertEqual(res["status"], "error")
        self.assertIn("401", res["error"])

    # ------------------------------------------------------------------
    def test_execute_roster_transaction_uses_freeagent_type(self):
        sent = {}

        class _Resp:
            def __enter__(self_inner): return self_inner
            def __exit__(self_inner, *a): return False
            def read(self_inner): return b'{"ok":1}'

        def _urlopen(req, *a, **k):
            sent["payload"] = json.loads(req.data.decode("utf-8"))
            return _Resp()

        items = [
            {"playerId": 101, "type": "FREEAGENT", "fromLineupSlotId": 20, "toLineupSlotId": 0},
            {"playerId": 900, "type": "FREEAGENT", "fromLineupSlotId": -1, "toLineupSlotId": 20},
        ]
        with patch("urllib.request.urlopen", side_effect=_urlopen):
            res = self.client.execute_roster_transaction(items, scoring_period_id=3, action="ADD_DROP")
        self.assertTrue(res["success"], res.get("error"))
        self.assertEqual(sent["payload"]["type"], "FREEAGENT")
        self.assertEqual(sent["payload"]["scoringPeriodId"], 3)
        expected_items = [
            {
                "playerId": 900,
                "type": "ADD",
                "fromTeamId": 0,
                "toTeamId": 2,
                "fromLineupSlotId": -1,
                "toLineupSlotId": -1
            },
            {
                "playerId": 101,
                "type": "DROP",
                "fromTeamId": 2,
                "toTeamId": 0,
                "fromLineupSlotId": 20,
                "toLineupSlotId": -1
            }
        ]
        self.assertEqual(sent["payload"]["items"], expected_items)

    def test_execute_roster_transaction_formats_native_add_drop(self):
        sent = {}

        class _Resp:
            def __enter__(self_inner): return self_inner
            def __exit__(self_inner, *a): return False
            def read(self_inner): return b'{"ok":1}'

        def _urlopen(req, *a, **k):
            sent["payload"] = json.loads(req.data.decode("utf-8"))
            return _Resp()

        items = [
            {"playerId": 900, "type": "ADD", "fromTeamId": 0, "toTeamId": 2, "fromLineupSlotId": -1, "toLineupSlotId": -1},
            {"playerId": 101, "type": "DROP", "fromTeamId": 2, "toTeamId": 0, "fromLineupSlotId": 20, "toLineupSlotId": -1},
        ]
        with patch("urllib.request.urlopen", side_effect=_urlopen):
            res = self.client.execute_roster_transaction(items, scoring_period_id=3)
        self.assertTrue(res["success"], res.get("error"))
        self.assertEqual(sent["payload"]["type"], "FREEAGENT")
        self.assertEqual(sent["payload"]["items"], items)

    def test_execute_roster_transaction_keeps_roster_type_for_lineup(self):
        sent = {}

        class _Resp:
            def __enter__(self_inner): return self_inner
            def __exit__(self_inner, *a): return False
            def read(self_inner): return b'{"ok":1}'

        def _urlopen(req, *a, **k):
            sent["payload"] = json.loads(req.data.decode("utf-8"))
            return _Resp()

        with patch("urllib.request.urlopen", side_effect=_urlopen):
            res = self.client.execute_roster_transaction(
                [{"playerId": 1, "type": "LINEUP", "fromLineupSlotId": 20, "toLineupSlotId": 4}],
                scoring_period_id=3)
        self.assertTrue(res["success"], res.get("error"))
        self.assertEqual(sent["payload"]["type"], "ROSTER")

    def test_apply_proposal_routes_add_drop(self):
        self._wire_roster()
        prop = {
            "id": "prop_waiver_test", "week": 3, "action": "ADD_DROP", "status": "pending",
            "moves": [
                {"playerId": 101, "type": "FREEAGENT", "fromLineupSlotId": 20, "toLineupSlotId": 0},
                {"playerId": 900, "type": "FREEAGENT", "fromLineupSlotId": -1, "toLineupSlotId": 20},
            ],
        }
        self.client.add_proposal(prop)
        with patch.object(self.client, "execute_roster_transaction",
                          return_value={"success": True, "data": {}}) as mock_exec, \
             patch.object(self.client, "validate_roster_move",
                          return_value={"valid": False, "error": "muss nicht laufen"}) as mock_roster_val, \
             patch.object(self.client, "fetch", return_value={}), \
             patch.object(self.client, "send_telegram_notification", return_value=True):
            res = self.client.apply_proposal("prop_waiver_test")
        self.assertTrue(res["success"], res.get("error"))
        mock_roster_val.assert_not_called()
        self.assertEqual(mock_exec.call_args.kwargs.get("action"), "ADD_DROP")
        applied = next(p for p in self.client.get_proposals() if p["id"] == "prop_waiver_test")
        self.assertEqual(applied["status"], "applied")

    def test_apply_proposal_blocks_invalid_add_drop(self):
        self._wire_roster()
        prop = {
            "id": "prop_waiver_bad", "week": 3, "action": "ADD_DROP", "status": "pending",
            "moves": [
                {"playerId": 100, "type": "FREEAGENT", "fromLineupSlotId": 20, "toLineupSlotId": 0},
                {"playerId": 900, "type": "FREEAGENT", "fromLineupSlotId": -1, "toLineupSlotId": 20},
            ],
        }
        self.client.add_proposal(prop)
        with patch.object(self.client, "execute_roster_transaction") as mock_exec:
            res = self.client.apply_proposal("prop_waiver_bad")
        self.assertFalse(res["success"])
        self.assertIn("Safeguard-Prüfung fehlgeschlagen", res["error"])
        mock_exec.assert_not_called()

    # ------------------------------------------------------------------
    # Auth-Gate (_is_section_authorized) wird im Test explizit freigegeben:
    # es hängt von der aktuellen Session ab und blockiert sonst jeden Aufruf.
    def test_flask_scan_freeagents_endpoint(self):
        from app import app
        app.config["TESTING"] = True
        flask_client = app.test_client()
        with patch("espn_routes._is_section_authorized", return_value=True), \
             patch("espn_routes.espn_client") as mock_client:
            mock_client.scan_waiver_proposals.return_value = {
                "status": "ok", "week": 3, "proposals": [{"id": "prop_x", "action": "ADD_DROP"}]}
            resp = flask_client.post("/api/espn/scan-freeagents", json={"limit": 25})
        self.assertEqual(resp.status_code, 200)
        body = resp.get_json()
        self.assertEqual(body["status"], "ok")
        self.assertEqual(body["proposals"][0]["action"], "ADD_DROP")
        mock_client.scan_waiver_proposals.assert_called_once_with(limit=25)

    def test_flask_scan_freeagents_rejects_bad_limit(self):
        from app import app
        app.config["TESTING"] = True
        flask_client = app.test_client()
        with patch("espn_routes._is_section_authorized", return_value=True):
            self.assertEqual(flask_client.post("/api/espn/scan-freeagents", json={"limit": 0}).status_code, 400)
            self.assertEqual(flask_client.post("/api/espn/scan-freeagents", json={"limit": "abc"}).status_code, 400)
            self.assertEqual(flask_client.post("/api/espn/scan-freeagents", json={"limit": 9999}).status_code, 400)

    def test_flask_scan_freeagents_upstream_error(self):
        from app import app
        app.config["TESTING"] = True
        flask_client = app.test_client()
        with patch("espn_routes._is_section_authorized", return_value=True), \
             patch("espn_routes.espn_client") as mock_client:
            mock_client.scan_waiver_proposals.return_value = {"status": "error", "error": "HTTP Error 401"}
            resp = flask_client.post("/api/espn/scan-freeagents", json={})
        self.assertEqual(resp.status_code, 502)
        self.assertEqual(resp.get_json()["error"], "HTTP Error 401")

    def test_flask_scan_freeagents_denied_without_permission(self):
        from app import app
        app.config["TESTING"] = True
        flask_client = app.test_client()
        with patch("espn_routes._is_section_authorized", return_value=False):
            resp = flask_client.post("/api/espn/scan-freeagents", json={})
        self.assertEqual(resp.status_code, 403)

    def test_flask_freeagents_endpoint(self):
        from app import app
        app.config["TESTING"] = True
        flask_client = app.test_client()
        with patch("espn_routes._is_section_authorized", return_value=True), \
             patch("espn_routes.espn_client") as mock_client:
            mock_client.fetch_free_agents.return_value = {
                "status": "ok", "total_available": 386, "free_agents": [{"player_id": 900}]}
            resp = flask_client.get("/api/espn/freeagents?limit=10")
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.get_json()["total_available"], 386)
        mock_client.fetch_free_agents.assert_called_once_with(limit=10)


    def test_validate_roster_move_valid_and_scoring_period(self):
        self._wire_roster()
        items = [{"playerId": 103, "toLineupSlotId": 20}] # Move Starter (slot 4) to Bench (20)
        res = self.client.validate_roster_move(items, scoring_period_id=4)
        self.assertTrue(res["valid"])
        self.assertEqual(items[0]["fromLineupSlotId"], 4) # Auto-filled from current slot 4
        self.assertEqual(items[0]["type"], "LINEUP")

    def test_validate_roster_move_accepts_to_slot_id_alias(self):
        self._wire_roster()
        items = [{"playerId": 103, "toSlotId": 20}]
        res = self.client.validate_roster_move(items, scoring_period_id=4)
        self.assertTrue(res["valid"])
        self.assertEqual(items[0]["toLineupSlotId"], 20)

    def test_validate_roster_swap_two_compatible_players(self):
        self._wire_roster()
        # Make player 101 eligible for slot 4 (WR)
        self.client._last_raw_roster_entries[1]["playerPoolEntry"]["player"]["eligibleSlots"] = [3, 4, 20]
        items = [
            {"playerId": 103, "toSlotId": 20},
            {"playerId": 101, "toSlotId": 4}
        ]
        res = self.client.validate_roster_move(items, scoring_period_id=1)
        self.assertTrue(res["valid"])
        self.assertEqual(items[0]["fromLineupSlotId"], 4)
        self.assertEqual(items[0]["toLineupSlotId"], 20)
        self.assertEqual(items[1]["fromLineupSlotId"], 20)
        self.assertEqual(items[1]["toLineupSlotId"], 4)

    def test_validate_roster_move_rejects_bad_scoring_period(self):
        self._wire_roster()
        items = [{"playerId": 101, "toLineupSlotId": 20}]
        res_neg = self.client.validate_roster_move(items, scoring_period_id=0)
        self.assertFalse(res_neg["valid"])
        self.assertIn("scoringPeriodId", res_neg["error"])
        res_str = self.client.validate_roster_move(items, scoring_period_id="xyz")
        self.assertFalse(res_str["valid"])

    def test_validate_roster_move_rejects_locked(self):
        self._wire_roster()
        items = [{"playerId": 100, "toLineupSlotId": 20}] # 100 is locked in _wire_roster
        res = self.client.validate_roster_move(items)
        self.assertFalse(res["valid"])
        self.assertIn("gelockt", res["error"])

    def test_flask_lineup_move_endpoint_success(self):
        from app import app
        app.config["TESTING"] = True
        flask_client = app.test_client()
        with patch("espn_routes._is_section_authorized", return_value=True), \
             patch("espn_routes.espn_client") as mock_client:
            mock_client.validate_roster_move.return_value = {"valid": True, "error": None}
            mock_client.execute_roster_transaction.return_value = {"success": True, "status": "executed"}
            resp = flask_client.post("/api/espn/lineup/move", json={
                "items": [{"playerId": 101, "toLineupSlotId": 20}],
                "scoringPeriodId": 5
            })
            self.assertEqual(resp.status_code, 200)
            self.assertTrue(resp.get_json()["success"])
            mock_client.validate_roster_move.assert_called_once_with([{"playerId": 101, "toLineupSlotId": 20}], scoring_period_id=5)
            mock_client.execute_roster_transaction.assert_called_once_with([{"playerId": 101, "toLineupSlotId": 20}], scoring_period_id=5, execution_type="EXECUTE")

    def test_flask_lineup_move_endpoint_validation_failure(self):
        from app import app
        app.config["TESTING"] = True
        flask_client = app.test_client()
        with patch("espn_routes._is_section_authorized", return_value=True), \
             patch("espn_routes.espn_client") as mock_client:
            mock_client.validate_roster_move.return_value = {"valid": False, "error": "Spieler ist gelockt"}
            resp = flask_client.post("/api/espn/lineup/move", json={
                "items": [{"playerId": 100, "toLineupSlotId": 20}]
            })
            self.assertEqual(resp.status_code, 400)
            self.assertFalse(resp.get_json()["success"])
            self.assertIn("gelockt", resp.get_json()["error"])
            mock_client.execute_roster_transaction.assert_not_called()


if __name__ == "__main__":
    unittest.main(verbosity=2)
