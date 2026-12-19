import datetime
import os
import shutil
import sqlite3
import subprocess
import sys
try:
    from flask import jsonify, request
except ImportError:
    jsonify = None
    request = None

DEVTEAM_BOARDS_DIR = "/home/cb/.hermes/kanban/boards"
DEVTEAM_DB_PATH = "/home/cb/.hermes/kanban/boards/dev-team/kanban.db"
DEVTEAM_FREE_DB_PATH = "/home/cb/.hermes/kanban/boards/dev-team-free/kanban.db"

_auth_check_fn = None


def _get_app_mod():
    return sys.modules.get("app")


def _is_authorized(section):
    app_mod = _get_app_mod()
    if app_mod and hasattr(app_mod, "_is_section_authorized"):
        auth_func = getattr(app_mod, "_is_section_authorized")
        if hasattr(auth_func, "assert_called") or _auth_check_fn is None or _auth_check_fn == auth_func:
            return auth_func(section)
    if _auth_check_fn is not None:
        return _auth_check_fn(section)
    return True


def _get_subprocess():
    app_mod = _get_app_mod()
    if app_mod and hasattr(app_mod, "subprocess"):
        return app_mod.subprocess
    return subprocess


def _get_os():
    app_mod = _get_app_mod()
    if app_mod and hasattr(app_mod, "os"):
        return app_mod.os
    return os


def _get_request():
    app_mod = _get_app_mod()
    if app_mod and hasattr(app_mod, "request"):
        return app_mod.request
    return request


def _get_jsonify():
    app_mod = _get_app_mod()
    if app_mod and hasattr(app_mod, "jsonify"):
        return app_mod.jsonify
    return jsonify


def _get_boards_dir():
    return DEVTEAM_BOARDS_DIR


def _get_devteam_db_path():
    return DEVTEAM_DB_PATH


def _get_devteam_free_db_path():
    return DEVTEAM_FREE_DB_PATH


def _is_board_free(slug, name="", assignees=None):
    slug_l = (slug or "").lower()
    name_l = (name or "").lower()
    if "free" in slug_l or "free" in name_l or slug_l == "solarexplorer":
        return True
    if assignees:
        for a in assignees:
            if a and "free-" in str(a).lower():
                return True
    return False


def _get_available_boards():
    """Dynamisch alle Boards unter DEVTEAM_BOARDS_DIR ermitteln.
    Return dict: {board_name: db_path}
    """
    _os = _get_os()
    boards_dir = _get_boards_dir()
    boards = {}

    if _os.path.exists(boards_dir) and _os.path.isdir(boards_dir):
        try:
            for entry in sorted(_os.listdir(boards_dir)):
                full_dir = _os.path.join(boards_dir, entry)
                if not _os.path.isdir(full_dir):
                    continue
                db_file = _os.path.join(full_dir, "kanban.db")
                if _os.path.exists(db_file):
                    boards[entry] = db_file
        except Exception as e:
            print(f"[WARN] _get_available_boards listdir Fehler: {e}", file=sys.stderr)

    # Standard-Pfade falls vorhanden (z.B. in Tests gemockt oder fallback)
    std_db = _get_devteam_db_path()
    free_db = _get_devteam_free_db_path()
    if std_db and _os.path.exists(std_db):
        boards["dev-team"] = std_db
    if free_db and _os.path.exists(free_db):
        boards["dev-team-free"] = free_db

    return boards


def _get_db_path(board="dev-team"):
    boards = _get_available_boards()
    if board in boards:
        return boards[board]
    matched = next((k for k in boards if k.lower() == str(board).lower()), None)
    if matched:
        return boards[matched]
    if board == "dev-team-free":
        return _get_devteam_free_db_path()
    return _get_devteam_db_path()


def _fetch_tasks_for_board(board_name, db_path):
    _os = _get_os()
    if not _os.path.exists(db_path):
        return []
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2)
    conn.row_factory = sqlite3.Row
    
    # Safe inspect columns & tables for backwards compatibility with test DBs
    task_cols = {c[1] for c in conn.execute("PRAGMA table_info(tasks)").fetchall()}
    has_events = bool(conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_events'").fetchone())
    has_runs = bool(conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_runs'").fetchone())

    col_goal_mode = "t.goal_mode" if "goal_mode" in task_cols else "0 AS goal_mode"
    col_goal_max_turns = "t.goal_max_turns" if "goal_max_turns" in task_cols else "NULL AS goal_max_turns"
    col_result = "t.result" if "result" in task_cols else "'' AS result"
    col_hb = "(SELECT count(*) FROM task_events e WHERE e.task_id = t.id AND e.kind = 'heartbeat') AS heartbeat_count" if has_events else "0 AS heartbeat_count"
    col_rc = "(SELECT count(*) FROM task_runs r WHERE r.task_id = t.id) AS run_count" if has_runs else "0 AS run_count"

    query = f"""
        SELECT t.id, t.title, t.status, t.assignee,
               COALESCE(t.workspace_path, t.workspace_kind, '') AS workspace,
               t.created_at, t.started_at, t.completed_at, t.body,
               {col_goal_mode}, {col_goal_max_turns}, {col_result},
               {col_hb}, {col_rc}
        FROM tasks t WHERE t.status != 'archived'
        ORDER BY t.created_at DESC
    """
    rows = conn.execute(query).fetchall()
    tasks = []
    for r in rows:
        b = r["body"] or ""
        res = r["result"] or ""
        hb = r["heartbeat_count"] or 0
        rc = r["run_count"] or 0
        turns = hb if hb > 0 else (rc if rc > 0 else (1 if r["status"] in ("running", "done") else 0))
        max_turns = r["goal_max_turns"] or (40 if r["goal_mode"] else 20)
        tasks.append({
            "id": r["id"],
            "title": r["title"],
            "status": r["status"],
            "assignee": r["assignee"] or "",
            "workspace": r["workspace"] or "",
            "created_at": r["created_at"],
            "started_at": r["started_at"],
            "completed_at": r["completed_at"],
            "body": b[:300],
            "board": board_name,
            "goal_mode": bool(r["goal_mode"]),
            "goal_max_turns": max_turns,
            "turns": turns,
            "heartbeat_count": hb,
            "run_count": rc,
            "result": res[:300] if res else ""
        })
    conn.close()
    return tasks


def _fetch_stats_for_board(db_path):
    _os = _get_os()
    empty = {
        "by_status": {},
        "by_assignee": {},
        "total": 0,
        "running": 0,
        "blocked": 0,
        "done": 0,
        "ready": 0,
        "triage": 0
    }
    if not _os.path.exists(db_path):
        return empty
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2)
    conn.row_factory = sqlite3.Row

    by_status = {}
    for r in conn.execute("SELECT status, COUNT(*) AS n FROM tasks WHERE status != 'archived' GROUP BY status"):
        by_status[r["status"]] = int(r["n"])

    by_assignee = {}
    for r in conn.execute("SELECT assignee, status, COUNT(*) AS n FROM tasks WHERE status != 'archived' AND assignee IS NOT NULL GROUP BY assignee, status"):
        by_assignee.setdefault(r["assignee"], {})[r["status"]] = int(r["n"])

    conn.close()
    total = sum(by_status.values())
    return {
        "by_status": by_status,
        "by_assignee": by_assignee,
        "total": total,
        "running": by_status.get("running", 0),
        "blocked": by_status.get("blocked", 0),
        "done": by_status.get("done", 0),
        "ready": by_status.get("ready", 0),
        "triage": by_status.get("triage", 0)
    }


def api_devteam_report_issue():
    _json = _get_jsonify()
    if not _is_authorized("devteam"):
        return _json({"success": False, "error": "LCARS Zugriff verweigert: Sektion Dev-Team nicht berechtigt"}), 403
    req = _get_request()
    data = req.get_json(silent=True) or {}
    title = (data.get("title") or "").strip()
    if not title:
        return _json({"success": False, "error": "Issue-Titel ist erforderlich"}), 400
    body = data.get("body") or ""
    component = (data.get("component") or "general").strip().lower()
    urgency = (data.get("urgency") or "medium").strip().lower()

    prefixed_title = f"[BUG] {title}"

    detailed_body = f"""{body}

---
**Komponente:** {component}
**Dringlichkeit:** {urgency}
**Gemeldet von:** {req.headers.get('User-Agent', 'Unknown')}
**Zeitstempel:** {datetime.datetime.now().isoformat()}
"""

    assignee = "coder"

    hermes_bin = shutil.which("hermes") or "/home/cb/.local/share/mise/installs/pipx-hermes-agent/0.19.0/hermes-agent/bin/hermes"
    cmd = [hermes_bin, "kanban", "--board", "dev-team", "create", prefixed_title,
           "--body", detailed_body, "--assignee", assignee, "--priority", "1" if urgency == "high" else "0"]

    try:
        _os = _get_os()
        env = _os.environ.copy()
        env["HERMES_KANBAN_BOARD"] = "dev-team"
        subp = _get_subprocess()
        res = subp.run(cmd, capture_output=True, text=True, timeout=30, env=env)
        if res.returncode == 0:
            return _json({"success": True, "output": res.stdout.strip()})
        else:
            return _json({"success": False, "error": res.stderr.strip() or res.stdout.strip() or "Fehler beim Erstellen des Issues"}), 500
    except Exception as e:
        print(f"[WARN] api_devteam_report_issue Fehler: {e}", file=sys.stderr)
        return _json({"success": False, "error": str(e)}), 500


def api_devteam_boards():
    _json = _get_jsonify()
    if not _is_authorized("devteam"):
        return _json({"success": False, "error": "LCARS Zugriff verweigert: Sektion Dev-Team nicht berechtigt"}), 403

    boards_map = _get_available_boards()
    _os = _get_os()
    result = []

    for slug, db_path in sorted(boards_map.items()):
        name = slug.replace("-", " ").title()
        board_json_path = _os.path.join(_os.path.dirname(db_path), "board.json")
        if _os.path.exists(board_json_path):
            try:
                import json
                with open(board_json_path, "r", encoding="utf-8") as f:
                    b_meta = json.load(f)
                    if b_meta.get("name"):
                        name = b_meta["name"]
            except Exception:
                pass

        task_count = 0
        assignees = set()
        if _os.path.exists(db_path):
            try:
                conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2)
                cur = conn.cursor()
                task_count = cur.execute("SELECT COUNT(*) FROM tasks WHERE status != 'archived'").fetchone()[0]
                assignee_rows = cur.execute("SELECT DISTINCT assignee FROM tasks WHERE status != 'archived' AND assignee IS NOT NULL").fetchall()
                assignees = {r[0] for r in assignee_rows if r[0]}
                conn.close()
            except Exception as e:
                print(f"[WARN] api_devteam_boards Fehler beim Lesen von {db_path}: {e}", file=sys.stderr)

        is_free = _is_board_free(slug, name, assignees)

        result.append({
            "key": slug,
            "name": name,
            "is_free": is_free,
            "path": db_path,
            "task_count": task_count
        })

    return _json(result)


def api_devteam_tasks():
    _json = _get_jsonify()
    if not _is_authorized("devteam"):
        return _json({"success": False, "error": "LCARS Zugriff verweigert: Sektion Dev-Team nicht berechtigt"}), 403
    req = _get_request()
    board_filter = (req.args.get("board") or "all").strip().lower() if req and hasattr(req, "args") else "all"

    try:
        available = _get_available_boards()
        tasks = []

        if board_filter == "all":
            for b_name, b_path in available.items():
                tasks.extend(_fetch_tasks_for_board(b_name, b_path))
        elif board_filter == "free":
            for b_name, b_path in available.items():
                b_tasks = _fetch_tasks_for_board(b_name, b_path)
                assignees = {t.get("assignee") for t in b_tasks}
                if _is_board_free(b_name, assignees=assignees):
                    tasks.extend(b_tasks)
        elif board_filter in available:
            tasks.extend(_fetch_tasks_for_board(board_filter, available[board_filter]))
        else:
            matched = next((k for k in available if k.lower() == board_filter), None)
            if matched:
                tasks.extend(_fetch_tasks_for_board(matched, available[matched]))

        # ponytail: sort combined list by created_at DESC; upgrade to DB union when perf demands.
        tasks.sort(key=lambda t: t.get("created_at") or 0, reverse=True)
        return _json(tasks)
    except Exception as e:
        print(f"[WARN] api_devteam_tasks Fehler: {e}", file=sys.stderr)
        return _json({"error": str(e)}), 500


def api_devteam_stats():
    _json = _get_jsonify()
    if not _is_authorized("devteam"):
        return _json({"success": False, "error": "LCARS Zugriff verweigert: Sektion Dev-Team nicht berechtigt"}), 403
    req = _get_request()
    board_filter = (req.args.get("board") or "all").strip().lower() if req and hasattr(req, "args") else "all"

    try:
        available = _get_available_boards()

        target_boards = {}
        if board_filter == "all":
            target_boards = available
        elif board_filter == "free":
            for b_name, b_path in available.items():
                st = _fetch_stats_for_board(b_path)
                assignees = st.get("by_assignee", {}).keys()
                if _is_board_free(b_name, assignees=assignees):
                    target_boards[b_name] = b_path
        elif board_filter in available:
            target_boards = {board_filter: available[board_filter]}
        else:
            matched = next((k for k in available if k.lower() == board_filter), None)
            if matched:
                target_boards = {matched: available[matched]}
            else:
                target_boards = {}

        # Aggregated stats over selected target boards
        merged_by_status = {}
        merged_by_assignee = {}

        for b_name, b_path in target_boards.items():
            st = _fetch_stats_for_board(b_path)
            for k, count in st.get("by_status", {}).items():
                merged_by_status[k] = merged_by_status.get(k, 0) + count
            for a, statuses in st.get("by_assignee", {}).items():
                if a not in merged_by_assignee:
                    merged_by_assignee[a] = dict(statuses)
                else:
                    for sk, sc in statuses.items():
                        merged_by_assignee[a][sk] = merged_by_assignee[a].get(sk, 0) + sc

        total = sum(merged_by_status.values())
        return _json({
            "by_status": merged_by_status,
            "by_assignee": merged_by_assignee,
            "total": total,
            "running": merged_by_status.get("running", 0),
            "blocked": merged_by_status.get("blocked", 0),
            "done": merged_by_status.get("done", 0),
            "ready": merged_by_status.get("ready", 0),
            "triage": merged_by_status.get("triage", 0)
        })
    except Exception as e:
        print(f"[WARN] api_devteam_stats Fehler: {e}", file=sys.stderr)
        return _json({"error": str(e)}), 500


def api_devteam_task_detail(task_id):
    _json = _get_jsonify()
    if not _is_authorized("devteam"):
        return _json({"success": False, "error": "LCARS Zugriff verweigert: Sektion Dev-Team nicht berechtigt"}), 403
    req = _get_request()
    board_query = (req.args.get("board") or "").strip().lower() if req and hasattr(req, "args") else ""

    available = _get_available_boards()
    matched_query = next((k for k in available if k.lower() == board_query), None) if board_query else None

    if matched_query and matched_query in available:
        boards_to_try = [matched_query]
    elif board_query and board_query in available:
        boards_to_try = [board_query]
    elif board_query:
        boards_to_try = [board_query] + [b for b in available.keys() if b != board_query]
    else:
        boards_to_try = list(available.keys())

    _os = _get_os()
    for b_name in boards_to_try:
        db_path = available.get(b_name) or _get_db_path(b_name)
        if not _os.path.exists(db_path):
            continue
        try:
            conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2)
            conn.row_factory = sqlite3.Row

            t_row = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
            if not t_row:
                conn.close()
                continue

            comments = [dict(c) for c in conn.execute(
                "SELECT id, author, body, created_at FROM task_comments WHERE task_id = ? ORDER BY created_at ASC",
                (task_id,)
            ).fetchall()]

            events = [dict(e) for e in conn.execute(
                "SELECT id, run_id, kind, payload, created_at FROM task_events WHERE task_id = ? ORDER BY created_at DESC LIMIT 10",
                (task_id,)
            ).fetchall()]

            conn.close()
            task_data = dict(t_row)
            task_data["workspace"] = task_data.get("workspace_path") or task_data.get("workspace_kind") or ""
            task_data["comments"] = comments
            task_data["events"] = events
            task_data["board"] = b_name
            return _json(task_data)
        except Exception as e:
            print(f"[WARN] api_devteam_task_detail Fehler in {b_name}: {e}", file=sys.stderr)
            return _json({"error": str(e)}), 500

    return _json({"error": "Task nicht gefunden"}), 404


def api_devteam_create_task():
    _json = _get_jsonify()
    if not _is_authorized("devteam"):
        return _json({"success": False, "error": "LCARS Zugriff verweigert: Sektion Dev-Team nicht berechtigt"}), 403
    req = _get_request()
    data = req.get_json(silent=True) or {}
    title = (data.get("title") or "").strip()
    if not title:
        return _json({"success": False, "error": "Task-Titel ist erforderlich"}), 400
    body = data.get("body") or ""
    assignee = (data.get("assignee") or "").strip()
    board = (data.get("board") or "dev-team").strip()

    available = _get_available_boards()
    if available:
        matched = next((k for k in available if k.lower() == board.lower()), None)
        if matched:
            board = matched
        elif board not in ("dev-team", "dev-team-free"):
            board = "dev-team"
    elif not board:
        board = "dev-team"

    hermes_bin = shutil.which("hermes") or "/home/cb/.local/share/mise/installs/pipx-hermes-agent/0.19.0/hermes-agent/bin/hermes"
    cmd = [hermes_bin, "kanban", "--board", board, "create", title]
    if body:
        cmd.extend(["--body", body])
    if assignee:
        cmd.extend(["--assignee", assignee])

    try:
        _os = _get_os()
        env = _os.environ.copy()
        env["HERMES_KANBAN_BOARD"] = board
        subp = _get_subprocess()
        res = subp.run(cmd, capture_output=True, text=True, timeout=30, env=env)
        if res.returncode == 0:
            return _json({"success": True, "output": res.stdout.strip(), "board": board})
        else:
            return _json({"success": False, "error": res.stderr.strip() or res.stdout.strip() or "Fehler beim Erstellen des Tasks"}), 500
    except Exception as e:
        print(f"[WARN] api_devteam_create_task Fehler: {e}", file=sys.stderr)
        return _json({"success": False, "error": str(e)}), 500


def api_devteam_dispatch():
    _json = _get_jsonify()
    if not _is_authorized("devteam"):
        return _json({"success": False, "error": "LCARS Zugriff verweigert: Sektion Dev-Team nicht berechtigt"}), 403
    req = _get_request()
    board = "dev-team"
    if req:
        data = req.get_json(silent=True) or {}
        board = data.get("board") or req.args.get("board") or "dev-team"
    board = board.strip()

    available = _get_available_boards()
    if available:
        matched = next((k for k in available if k.lower() == board.lower()), None)
        if matched:
            board = matched
        elif board not in ("dev-team", "dev-team-free"):
            board = "dev-team"
    elif not board:
        board = "dev-team"

    hermes_bin = shutil.which("hermes") or "/home/cb/.local/share/mise/installs/pipx-hermes-agent/0.19.0/hermes-agent/bin/hermes"
    cmd = [hermes_bin, "kanban", "--board", board, "dispatch"]
    try:
        _os = _get_os()
        env = _os.environ.copy()
        env["HERMES_KANBAN_BOARD"] = board
        subp = _get_subprocess()
        res = subp.run(cmd, capture_output=True, text=True, timeout=45, env=env)
        if res.returncode == 0:
            return _json({"success": True, "output": res.stdout.strip(), "board": board})
        else:
            return _json({"success": False, "error": res.stderr.strip() or res.stdout.strip() or "Fehler beim Ausführen von Dispatch"}), 500
    except Exception as e:
        print(f"[WARN] api_devteam_dispatch Fehler: {e}", file=sys.stderr)
        return _json({"success": False, "error": str(e)}), 500


def register_devteam_routes(app, auth_check_fn=None):
    global _auth_check_fn
    if auth_check_fn is not None:
        _auth_check_fn = auth_check_fn

    app.add_url_rule(
        "/api/devteam/boards",
        endpoint="api_devteam_boards",
        view_func=api_devteam_boards,
        methods=["GET"]
    )

    app.add_url_rule(
        "/api/devteam/report",
        endpoint="api_devteam_report_issue",
        view_func=api_devteam_report_issue,
        methods=["POST"]
    )
    app.add_url_rule(
        "/api/devteam/tasks",
        endpoint="api_devteam_tasks",
        view_func=api_devteam_tasks,
        methods=["GET"]
    )
    app.add_url_rule(
        "/api/devteam/stats",
        endpoint="api_devteam_stats",
        view_func=api_devteam_stats,
        methods=["GET"]
    )
    app.add_url_rule(
        "/api/devteam/task/<task_id>",
        endpoint="api_devteam_task_detail",
        view_func=api_devteam_task_detail,
        methods=["GET"]
    )
    app.add_url_rule(
        "/api/devteam/task",
        endpoint="api_devteam_create_task",
        view_func=api_devteam_create_task,
        methods=["POST"]
    )
    app.add_url_rule(
        "/api/devteam/dispatch",
        endpoint="api_devteam_dispatch",
        view_func=api_devteam_dispatch,
        methods=["POST"]
    )
