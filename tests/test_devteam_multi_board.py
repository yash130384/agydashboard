import json
import os
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch

from flask import Flask

sys.path.insert(0, os.path.abspath('.'))

import devteam_routes


def _create_mock_db(db_path, tasks_data):
    conn = sqlite3.connect(db_path)
    cur = conn.cursor()
    cur.execute("""
        CREATE TABLE tasks (
            id TEXT PRIMARY KEY,
            title TEXT,
            status TEXT,
            assignee TEXT,
            workspace_path TEXT,
            workspace_kind TEXT,
            created_at REAL,
            started_at REAL,
            completed_at REAL,
            body TEXT,
            priority INTEGER DEFAULT 0
        )
    """)
    cur.execute("""
        CREATE TABLE task_comments (
            id TEXT PRIMARY KEY,
            task_id TEXT,
            author TEXT,
            body TEXT,
            created_at REAL
        )
    """)
    cur.execute("""
        CREATE TABLE task_events (
            id TEXT PRIMARY KEY,
            task_id TEXT,
            run_id TEXT,
            kind TEXT,
            payload TEXT,
            created_at REAL
        )
    """)

    for t in tasks_data:
        cur.execute("""
            INSERT INTO tasks (id, title, status, assignee, workspace_path, created_at, started_at, completed_at, body, priority)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            t.get("id"),
            t.get("title"),
            t.get("status", "triage"),
            t.get("assignee", "coder"),
            t.get("workspace_path", "/tmp/ws"),
            t.get("created_at", 1000.0),
            t.get("started_at"),
            t.get("completed_at"),
            t.get("body", "desc"),
            t.get("priority", 0)
        ))
    conn.commit()
    conn.close()


class TestDevteamMultiBoard(unittest.TestCase):

    def setUp(self):
        self.app = Flask(__name__)
        self.tmpdir = tempfile.TemporaryDirectory()

        self.boards_dir = os.path.join(self.tmpdir.name, "boards")
        self.std_board_dir = os.path.join(self.boards_dir, "dev-team")
        self.free_board_dir = os.path.join(self.boards_dir, "dev-team-free")
        self.solar_board_dir = os.path.join(self.boards_dir, "solarexplorer")

        os.makedirs(self.std_board_dir, exist_ok=True)
        os.makedirs(self.free_board_dir, exist_ok=True)
        os.makedirs(self.solar_board_dir, exist_ok=True)

        self.std_db = os.path.join(self.std_board_dir, "kanban.db")
        self.free_db = os.path.join(self.free_board_dir, "kanban.db")
        self.solar_db = os.path.join(self.solar_board_dir, "kanban.db")

        # Mock metadata
        with open(os.path.join(self.std_board_dir, "board.json"), "w", encoding="utf-8") as f:
            json.dump({"slug": "dev-team", "name": "Dev Team"}, f)
        with open(os.path.join(self.free_board_dir, "board.json"), "w", encoding="utf-8") as f:
            json.dump({"slug": "dev-team-free", "name": "Dev Team Free"}, f)
        with open(os.path.join(self.solar_board_dir, "board.json"), "w", encoding="utf-8") as f:
            json.dump({"slug": "solarexplorer", "name": "Solar Explorer"}, f)

        _create_mock_db(self.std_db, [
            {"id": "std-1", "title": "Std Task 1", "status": "running", "assignee": "coder", "created_at": 100.0},
            {"id": "std-2", "title": "Std Task 2", "status": "done", "assignee": "reviewer", "created_at": 200.0},
        ])

        _create_mock_db(self.free_db, [
            {"id": "free-1", "title": "Free Task 1", "status": "ready", "assignee": "free-coder", "created_at": 150.0},
            {"id": "free-2", "title": "Free Task 2", "status": "running", "assignee": "free-reviewer", "created_at": 250.0},
            {"id": "free-3", "title": "Free Task 3", "status": "blocked", "assignee": "free-coder", "created_at": 300.0},
        ])

        _create_mock_db(self.solar_db, [
            {"id": "solar-1", "title": "Solar Orbit Math", "status": "running", "assignee": "free-coder", "created_at": 350.0},
            {"id": "solar-2", "title": "Solar Planet Text", "status": "done", "assignee": "free-coder", "created_at": 450.0},
        ])

        self.patch_boards_dir = patch("devteam_routes.DEVTEAM_BOARDS_DIR", self.boards_dir)
        self.patch_std = patch("devteam_routes.DEVTEAM_DB_PATH", self.std_db)
        self.patch_free = patch("devteam_routes.DEVTEAM_FREE_DB_PATH", self.free_db)
        self.patch_auth = patch("devteam_routes._is_authorized", return_value=True)

        self.patch_boards_dir.start()
        self.patch_std.start()
        self.patch_free.start()
        self.patch_auth.start()

    def tearDown(self):
        self.patch_boards_dir.stop()
        self.patch_std.stop()
        self.patch_free.stop()
        self.patch_auth.stop()
        self.tmpdir.cleanup()

    def test_dynamic_board_discovery_and_api_boards(self):
        """Test _get_available_boards and /api/devteam/boards dynamic discovery."""
        boards = devteam_routes._get_available_boards()
        self.assertIn("dev-team", boards)
        self.assertIn("dev-team-free", boards)
        self.assertIn("solarexplorer", boards)

        with self.app.test_request_context("/api/devteam/boards"):
            res = devteam_routes.api_devteam_boards()
            data = res.get_json() if hasattr(res, "get_json") else res
            self.assertEqual(len(data), 3)

            boards_by_key = {b["key"]: b for b in data}
            self.assertIn("dev-team", boards_by_key)
            self.assertIn("dev-team-free", boards_by_key)
            self.assertIn("solarexplorer", boards_by_key)

            # dev-team checks
            self.assertEqual(boards_by_key["dev-team"]["name"], "Dev Team")
            self.assertFalse(boards_by_key["dev-team"]["is_free"])
            self.assertEqual(boards_by_key["dev-team"]["task_count"], 2)
            self.assertEqual(boards_by_key["dev-team"]["path"], self.std_db)

            # dev-team-free checks
            self.assertEqual(boards_by_key["dev-team-free"]["name"], "Dev Team Free")
            self.assertTrue(boards_by_key["dev-team-free"]["is_free"])
            self.assertEqual(boards_by_key["dev-team-free"]["task_count"], 3)
            self.assertEqual(boards_by_key["dev-team-free"]["path"], self.free_db)

            # solarexplorer checks
            self.assertEqual(boards_by_key["solarexplorer"]["name"], "Solar Explorer")
            self.assertTrue(boards_by_key["solarexplorer"]["is_free"])
            self.assertEqual(boards_by_key["solarexplorer"]["task_count"], 2)
            self.assertEqual(boards_by_key["solarexplorer"]["path"], self.solar_db)

        # Dynamic runtime addition of a new board without restart
        custom_board_dir = os.path.join(self.boards_dir, "space-mission-free")
        os.makedirs(custom_board_dir, exist_ok=True)
        custom_db = os.path.join(custom_board_dir, "kanban.db")
        _create_mock_db(custom_db, [
            {"id": "space-1", "title": "Launch Rocket", "status": "running", "assignee": "free-coder", "created_at": 600.0}
        ])

        with self.app.test_request_context("/api/devteam/boards"):
            res = devteam_routes.api_devteam_boards()
            data = res.get_json() if hasattr(res, "get_json") else res
            self.assertEqual(len(data), 4)
            keys = [b["key"] for b in data]
            self.assertIn("space-mission-free", keys)
            custom_entry = next(b for b in data if b["key"] == "space-mission-free")
            self.assertTrue(custom_entry["is_free"])
            self.assertEqual(custom_entry["task_count"], 1)

    def test_api_devteam_tasks_all_and_board_fields(self):
        """Tasks should include 'board' and aggregate all boards by default."""
        with self.app.test_request_context("/api/devteam/tasks"):
            res = devteam_routes.api_devteam_tasks()
            data = res.get_json() if hasattr(res, "get_json") else res
            # 2 std + 3 free + 2 solar = 7 tasks total
            self.assertEqual(len(data), 7)
            ids = [t["id"] for t in data]
            self.assertIn("std-1", ids)
            self.assertIn("free-1", ids)
            self.assertIn("solar-1", ids)
            self.assertIn("solar-2", ids)

            for t in data:
                self.assertIn("board", t)
                if t["id"].startswith("std-"):
                    self.assertEqual(t["board"], "dev-team")
                elif t["id"].startswith("free-"):
                    self.assertEqual(t["board"], "dev-team-free")
                elif t["id"].startswith("solar-"):
                    self.assertEqual(t["board"], "solarexplorer")

            # Check sort created_at DESC
            created_ats = [t["created_at"] for t in data]
            self.assertEqual(created_ats, sorted(created_ats, reverse=True))

    def test_api_devteam_tasks_filtered(self):
        """Test ?board= query params: dev-team, dev-team-free, solarexplorer, and free."""
        # Standard filter
        with self.app.test_request_context("/api/devteam/tasks?board=dev-team"):
            res = devteam_routes.api_devteam_tasks()
            data = res.get_json() if hasattr(res, "get_json") else res
            self.assertEqual(len(data), 2)
            self.assertTrue(all(t["board"] == "dev-team" for t in data))

        # dev-team-free filter
        with self.app.test_request_context("/api/devteam/tasks?board=dev-team-free"):
            res = devteam_routes.api_devteam_tasks()
            data = res.get_json() if hasattr(res, "get_json") else res
            self.assertEqual(len(data), 3)
            self.assertTrue(all(t["board"] == "dev-team-free" for t in data))

        # solarexplorer filter
        with self.app.test_request_context("/api/devteam/tasks?board=solarexplorer"):
            res = devteam_routes.api_devteam_tasks()
            data = res.get_json() if hasattr(res, "get_json") else res
            self.assertEqual(len(data), 2)
            self.assertTrue(all(t["board"] == "solarexplorer" for t in data))
            self.assertIn("solar-1", [t["id"] for t in data])
            self.assertIn("solar-2", [t["id"] for t in data])

        # free filter (aggregates dev-team-free + solarexplorer = 5)
        with self.app.test_request_context("/api/devteam/tasks?board=free"):
            res = devteam_routes.api_devteam_tasks()
            data = res.get_json() if hasattr(res, "get_json") else res
            self.assertEqual(len(data), 5)
            boards_in_free = {t["board"] for t in data}
            self.assertEqual(boards_in_free, {"dev-team-free", "solarexplorer"})

    def test_api_devteam_stats_aggregated_and_filtered(self):
        """Test stats aggregation and filtering by board including solarexplorer and free."""
        # Aggregated (all)
        with self.app.test_request_context("/api/devteam/stats?board=all"):
            res = devteam_routes.api_devteam_stats()
            stats = res.get_json() if hasattr(res, "get_json") else res
            # Total 7 (2 std + 3 free + 2 solar)
            self.assertEqual(stats["total"], 7)
            self.assertEqual(stats["running"], 3)  # std-1 + free-2 + solar-1
            self.assertEqual(stats["done"], 2)     # std-2 + solar-2
            self.assertEqual(stats["blocked"], 1)  # free-3
            self.assertEqual(stats["ready"], 1)    # free-1
            self.assertIn("coder", stats["by_assignee"])
            self.assertIn("free-coder", stats["by_assignee"])

        # Dev-team filter
        with self.app.test_request_context("/api/devteam/stats?board=dev-team"):
            res = devteam_routes.api_devteam_stats()
            stats = res.get_json() if hasattr(res, "get_json") else res
            self.assertEqual(stats["total"], 2)
            self.assertEqual(stats["running"], 1)
            self.assertEqual(stats["done"], 1)
            self.assertEqual(stats["blocked"], 0)

        # Free-dev-team filter
        with self.app.test_request_context("/api/devteam/stats?board=dev-team-free"):
            res = devteam_routes.api_devteam_stats()
            stats = res.get_json() if hasattr(res, "get_json") else res
            self.assertEqual(stats["total"], 3)
            self.assertEqual(stats["running"], 1)
            self.assertEqual(stats["blocked"], 1)
            self.assertEqual(stats["ready"], 1)

        # Solar Explorer filter
        with self.app.test_request_context("/api/devteam/stats?board=solarexplorer"):
            res = devteam_routes.api_devteam_stats()
            stats = res.get_json() if hasattr(res, "get_json") else res
            self.assertEqual(stats["total"], 2)
            self.assertEqual(stats["running"], 1)
            self.assertEqual(stats["done"], 1)

        # Free filter (dev-team-free + solarexplorer = 5)
        with self.app.test_request_context("/api/devteam/stats?board=free"):
            res = devteam_routes.api_devteam_stats()
            stats = res.get_json() if hasattr(res, "get_json") else res
            self.assertEqual(stats["total"], 5)
            self.assertEqual(stats["running"], 2)
            self.assertEqual(stats["done"], 1)
            self.assertEqual(stats["blocked"], 1)

    def test_api_devteam_task_detail(self):
        """Task detail finds tasks on all boards (std, free, solarexplorer) and returns 'board'."""
        # Find std
        with self.app.test_request_context("/api/devteam/task/std-1"):
            res_std = devteam_routes.api_devteam_task_detail("std-1")
            d_std = res_std.get_json() if hasattr(res_std, "get_json") else res_std
            self.assertEqual(d_std["id"], "std-1")
            self.assertEqual(d_std["board"], "dev-team")

        # Find free without query param (fallback)
        with self.app.test_request_context("/api/devteam/task/free-2"):
            res_free = devteam_routes.api_devteam_task_detail("free-2")
            d_free = res_free.get_json() if hasattr(res_free, "get_json") else res_free
            self.assertEqual(d_free["id"], "free-2")
            self.assertEqual(d_free["board"], "dev-team-free")

        # Find solarexplorer task without query param
        with self.app.test_request_context("/api/devteam/task/solar-1"):
            res_solar = devteam_routes.api_devteam_task_detail("solar-1")
            d_solar = res_solar.get_json() if hasattr(res_solar, "get_json") else res_solar
            self.assertEqual(d_solar["id"], "solar-1")
            self.assertEqual(d_solar["board"], "solarexplorer")

        # Find solarexplorer task with explicit query param
        with self.app.test_request_context("/api/devteam/task/solar-2?board=solarexplorer"):
            res_solar_param = devteam_routes.api_devteam_task_detail("solar-2")
            d_solar_param = res_solar_param.get_json() if hasattr(res_solar_param, "get_json") else res_solar_param
            self.assertEqual(d_solar_param["id"], "solar-2")
            self.assertEqual(d_solar_param["board"], "solarexplorer")

    def test_api_devteam_create_task_and_dispatch_board_support(self):
        """Test create_task and dispatch pass correct board dynamically to hermes."""
        mock_subp = MagicMock()
        mock_res = MagicMock()
        mock_res.returncode = 0
        mock_res.stdout = "OK"
        mock_res.stderr = ""
        mock_subp.run.return_value = mock_res

        # Test create task with board=solarexplorer
        payload_create = {
            "title": "New Solar Task",
            "body": "Detail Solar",
            "assignee": "free-coder",
            "board": "solarexplorer"
        }
        with self.app.test_request_context("/api/devteam/task", method="POST",
                                           data=json.dumps(payload_create),
                                           content_type="application/json"), \
             patch("devteam_routes._get_subprocess", return_value=mock_subp):
            res = devteam_routes.api_devteam_create_task()
            data = res.get_json() if hasattr(res, "get_json") else res
            self.assertTrue(data.get("success"))
            self.assertEqual(data.get("board"), "solarexplorer")

            call_args = mock_subp.run.call_args
            cmd = call_args[0][0]
            env = call_args[1]["env"]
            self.assertIn("solarexplorer", cmd)
            self.assertEqual(env.get("HERMES_KANBAN_BOARD"), "solarexplorer")

        # Test dispatch with board=solarexplorer
        payload_dispatch = {"board": "solarexplorer"}
        with self.app.test_request_context("/api/devteam/dispatch", method="POST",
                                           data=json.dumps(payload_dispatch),
                                           content_type="application/json"), \
             patch("devteam_routes._get_subprocess", return_value=mock_subp):
            res = devteam_routes.api_devteam_dispatch()
            data = res.get_json() if hasattr(res, "get_json") else res
            self.assertTrue(data.get("success"))
            self.assertEqual(data.get("board"), "solarexplorer")

            call_args = mock_subp.run.call_args
            cmd = call_args[0][0]
            env = call_args[1]["env"]
            self.assertIn("solarexplorer", cmd)
            self.assertEqual(env.get("HERMES_KANBAN_BOARD"), "solarexplorer")


if __name__ == "__main__":
    unittest.main()
