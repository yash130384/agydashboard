#!/usr/bin/env python3
"""
ESPN Fantasy KI-Manager Routes
Modularized from app.py
"""

import os
import sys
import json
from flask import jsonify, request

try:
    from espn_service import espn_client
except Exception:
    espn_client = None

_auth_check_fn = None

def _get_app_mod():
    return sys.modules.get("app")

def _is_section_authorized(section):
    app_mod = _get_app_mod()
    if app_mod and hasattr(app_mod, "_is_section_authorized"):
        auth_func = getattr(app_mod, "_is_section_authorized")
        if hasattr(auth_func, "assert_called") or _auth_check_fn is None or _auth_check_fn == auth_func:
            return auth_func(section)
    if _auth_check_fn is not None:
        return _auth_check_fn(section)
    return True

def register_espn_routes(app, auth_check_fn=None):
    global _auth_check_fn
    if auth_check_fn is not None:
        _auth_check_fn = auth_check_fn

    # =========================================================================
    # ESPN FANTASY KI-MANAGER ENDPUNKTE
    # =========================================================================
    @app.route("/api/espn/mode", methods=["GET", "POST"])
    def api_espn_mode():
        if not _is_section_authorized("fantasy"):
            return jsonify({"status": "error", "message": "LCARS Zugriff verweigert: Sektion Fantasy nicht berechtigt"}), 403
        if not espn_client:
            return jsonify({"status": "error", "message": "ESPN Service nicht verfügbar"}), 503
        if request.method == "POST":
            data = request.get_json(silent=True) or {}
            mode = data.get("mode")
            if not mode:
                return jsonify({"status": "error", "message": "Feld 'mode' erforderlich ('manual', 'semi', 'full')"}), 400
            try:
                res = espn_client.set_mode(mode)
                return jsonify({"status": "ok", **res})
            except ValueError as ve:
                return jsonify({"status": "error", "message": str(ve)}), 400
            except Exception as e:
                return jsonify({"status": "error", "message": str(e)}), 500
        mode = espn_client.get_mode()
        return jsonify({"status": "ok", "mode": mode})

    @app.route("/api/espn/settings", methods=["GET", "POST"])
    def api_espn_settings():
        if not _is_section_authorized("fantasy"):
            return jsonify({"status": "error", "message": "LCARS Zugriff verweigert: Sektion Fantasy nicht berechtigt"}), 403
        if not espn_client:
            return jsonify({"status": "error", "message": "ESPN Service nicht verfügbar"}), 503
        if request.method == "POST":
            data = request.get_json(silent=True) or {}
            mode = data.get("mode")
            risk_level = data.get("risk_level")
            flash_enabled = data.get("flash_enabled")
            interval_hours = data.get("interval_hours") or data.get("ai_check_interval_hours") or data.get("interval")
            try:
                res = espn_client.update_settings(mode=mode, risk_level=risk_level, flash_enabled=flash_enabled, interval_hours=interval_hours)
                return jsonify(res)
            except ValueError as ve:
                return jsonify({"status": "error", "message": str(ve)}), 400
            except Exception as e:
                return jsonify({"status": "error", "message": str(e)}), 500
        settings = espn_client.get_settings()
        return jsonify(settings)

    @app.route("/api/espn/ai-stats", methods=["GET"])
    def api_espn_ai_stats():
        if not _is_section_authorized("fantasy"):
            return jsonify({"status": "error", "message": "LCARS Zugriff verweigert: Sektion Fantasy nicht berechtigt"}), 403
        if not espn_client:
            return jsonify({"status": "error", "message": "ESPN Service nicht verfügbar"}), 503
        stats = espn_client.get_ai_stats()
        return jsonify(stats)

    @app.route("/api/espn/proposals", methods=["GET"])
    def api_espn_proposals():
        if not _is_section_authorized("fantasy"):
            return jsonify({"status": "error", "message": "LCARS Zugriff verweigert: Sektion Fantasy nicht berechtigt"}), 403
        if not espn_client:
            return jsonify({"status": "error", "message": "ESPN Service nicht verfügbar"}), 503
        only_pending = request.args.get("pending", "false").lower() in ("true", "1")
        proposals = espn_client.get_proposals(only_pending=only_pending)
        return jsonify({"status": "ok", "proposals": proposals})

    @app.route("/api/espn/proposals/<proposal_id>/apply", methods=["POST"])
    def api_espn_proposal_apply(proposal_id):
        if not _is_section_authorized("fantasy"):
            return jsonify({"status": "error", "message": "LCARS Zugriff verweigert: Sektion Fantasy nicht berechtigt"}), 403
        if not espn_client:
            return jsonify({"status": "error", "message": "ESPN Service nicht verfügbar"}), 503
        res = espn_client.apply_proposal(proposal_id)
        status_code = 200 if res.get("success") else 400
        return jsonify(res), status_code

    @app.route("/api/espn/proposals/<proposal_id>/dismiss", methods=["POST"])
    def api_espn_proposal_dismiss(proposal_id):
        if not _is_section_authorized("fantasy"):
            return jsonify({"status": "error", "message": "LCARS Zugriff verweigert: Sektion Fantasy nicht berechtigt"}), 403
        if not espn_client:
            return jsonify({"status": "error", "message": "ESPN Service nicht verfügbar"}), 503
        found = espn_client.dismiss_proposal(proposal_id)
        if found:
            return jsonify({"status": "ok", "success": True, "dismissed": proposal_id})
        return jsonify({"status": "error", "success": False, "message": f"Vorschlag '{proposal_id}' nicht gefunden oder bereits bearbeitet."}), 404

    @app.route("/api/espn/analyze", methods=["POST"])
    def api_espn_analyze():
        if not _is_section_authorized("fantasy"):
            return jsonify({"status": "error", "message": "LCARS Zugriff verweigert: Sektion Fantasy nicht berechtigt"}), 403
        if not espn_client:
            return jsonify({"status": "error", "message": "ESPN Service nicht verfügbar"}), 503
        res = espn_client.analyze_roster_with_ai(force=True)
        return jsonify(res)

    @app.route("/api/espn/scan-freeagents", methods=["POST"])
    def api_espn_scan_freeagents():
        if not _is_section_authorized("fantasy"):
            return jsonify({"status": "error", "message": "LCARS Zugriff verweigert: Sektion Fantasy nicht berechtigt"}), 403
        if not espn_client:
            return jsonify({"status": "error", "message": "ESPN Service nicht verfügbar"}), 503
        data = request.get_json(silent=True) or {}
        try:
            limit = int(data.get("limit", 50))
        except (ValueError, TypeError):
            return jsonify({"status": "error", "message": f"Ungültiger limit-Wert: {data.get('limit')}"}), 400
        if not 1 <= limit <= 500:
            return jsonify({"status": "error", "message": "limit muss zwischen 1 und 500 liegen"}), 400
        res = espn_client.scan_waiver_proposals(limit=limit)
        return jsonify(res), (200 if res.get("status") == "ok" else 502)

    @app.route("/api/espn/freeagents", methods=["GET"])
    def api_espn_freeagents():
        if not _is_section_authorized("fantasy"):
            return jsonify({"status": "error", "message": "LCARS Zugriff verweigert: Sektion Fantasy nicht berechtigt"}), 403
        if not espn_client:
            return jsonify({"status": "error", "message": "ESPN Service nicht verfügbar"}), 503
        try:
            limit = int(request.args.get("limit", 50))
        except (ValueError, TypeError):
            limit = 50
        res = espn_client.fetch_free_agents(limit=limit)
        return jsonify(res), (200 if res.get("status") == "ok" else 502)

    @app.route("/api/espn/status", methods=["GET"])
    def api_espn_status():
        if not _is_section_authorized("fantasy"):
            return jsonify({"status": "error", "message": "LCARS Zugriff verweigert: Sektion Fantasy nicht berechtigt"}), 403
        if not espn_client:
            return jsonify({"status": "error", "message": "ESPN Service nicht verfügbar"}), 503
        data = espn_client.fetch(force=False)
        return jsonify(data)

    @app.route("/api/espn/history", methods=["GET"])
    def api_espn_history():
        if not _is_section_authorized("fantasy"):
            return jsonify({"status": "error", "message": "LCARS Zugriff verweigert: Sektion Fantasy nicht berechtigt"}), 403
        if not espn_client:
            return jsonify({"status": "error", "message": "ESPN Service nicht verfügbar"}), 503
        try:
            limit = int(request.args.get("limit", 50))
        except (ValueError, TypeError):
            limit = 50
        history = espn_client.get_decision_log(limit=limit)
        bot_status = espn_client.get_bot_status() if hasattr(espn_client, "get_bot_status") else {}
        matchup_history = []
        try:
            matchup_history = espn_client.get_matchup_history() if hasattr(espn_client, "get_matchup_history") else []
        except Exception:
            pass
        return jsonify({
            "status": "ok",
            "bot_status": bot_status,
            "history": history,
            "matchup_history": matchup_history
        })

    @app.route("/api/espn/lineup/move", methods=["POST"])
    def api_espn_lineup_move():
        if not _is_section_authorized("fantasy"):
            return jsonify({"status": "error", "message": "LCARS Zugriff verweigert: Sektion Fantasy nicht berechtigt"}), 403
        if not espn_client:
            return jsonify({"status": "error", "message": "ESPN Service nicht verfügbar"}), 503
        data = request.get_json(silent=True) or {}
        items = data.get("items", [])
        dry_run = bool(data.get("dry_run", False))
        scoring_period_id = data.get("scoringPeriodId") or data.get("scoring_period_id")
        exec_type = "VALIDATE" if dry_run else "EXECUTE"
        val = espn_client.validate_roster_move(items, scoring_period_id=scoring_period_id)
        if not val.get("valid"):
            return jsonify({"success": False, "error": val.get("error")}), 400
        res = espn_client.execute_roster_transaction(items, scoring_period_id=scoring_period_id, execution_type=exec_type)
        status_code = 200 if res.get("success") else 400
        return jsonify(res), status_code

