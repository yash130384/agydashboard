#!/usr/bin/env python3
"""
Fitness API Routes for agydashboard.
Provides:
- GET /api/fitness/summary
- GET /api/fitness/history
- POST /api/fitness/sync
"""

from flask import Blueprint, jsonify, request
from fitness_service import fitness_service

fitness_bp = Blueprint("fitness", __name__)
_is_authorized_func = lambda sec: False

def register_fitness_routes(app, is_authorized_fn=None):
    global _is_authorized_func
    if is_authorized_fn:
        _is_authorized_func = is_authorized_fn

    @app.route("/api/fitness/summary", methods=["GET"])
    def get_fitness_summary():
        if not _is_authorized_func("fitness") and not _is_authorized_func("personal"):
            return jsonify({"success": False, "error": "Nicht autorisiert für Fitness-Telemetrie"}), 403
        data = fitness_service.get_summary_and_history()
        return jsonify(data)

    @app.route("/api/fitness/live", methods=["GET"])
    def get_fitness_live():
        if not _is_authorized_func("fitness") and not _is_authorized_func("personal"):
            return jsonify({"success": False, "error": "Nicht autorisiert für Fitness-Telemetrie"}), 403
        data = fitness_service.get_live_telemetry()
        return jsonify({"success": True, "live": data})

    @app.route("/api/fitness/history", methods=["GET"])
    def get_fitness_history():
        if not _is_authorized_func("fitness") and not _is_authorized_func("personal"):
            return jsonify({"success": False, "error": "Nicht autorisiert für Fitness-Telemetrie"}), 403
        limit_param = request.args.get("limit", 90)
        try:
            limit = int(limit_param)
        except (ValueError, TypeError):
            limit = 90
        data = fitness_service.get_summary_and_history(limit=limit)
        return jsonify({"success": True, "history": data.get("history", [])})

    @app.route("/api/fitness/trends", methods=["GET"])
    def get_fitness_trends():
        if not _is_authorized_func("fitness") and not _is_authorized_func("personal"):
            return jsonify({"success": False, "error": "Nicht autorisiert für Fitness-Telemetrie"}), 403
        period = request.args.get("period", request.args.get("range", "7d"))
        data = fitness_service.get_trends(period=period)
        return jsonify(data)

    @app.route("/api/fitness/sleep", methods=["GET"])
    def get_fitness_sleep():
        if not _is_authorized_func("fitness") and not _is_authorized_func("personal"):
            return jsonify({"success": False, "error": "Nicht autorisiert für Fitness-Telemetrie"}), 403
        data = fitness_service.get_sleep_details()
        return jsonify({"success": True, "sleep": data})

    @app.route("/api/fitness/location-track", methods=["GET"])
    def get_fitness_location_track():
        if not _is_authorized_func("fitness") and not _is_authorized_func("personal"):
            return jsonify({"success": False, "error": "Nicht autorisiert für Fitness-Telemetrie"}), 403
        range_param = request.args.get("range", "day")
        data = fitness_service.get_location_track(range_str=range_param)
        return jsonify(data)

    @app.route("/api/fitness/sync", methods=["POST"])
    def trigger_fitness_sync():
        if not _is_authorized_func("fitness") and not _is_authorized_func("personal"):
            return jsonify({"success": False, "error": "Nicht autorisiert für Fitness-Telemetrie"}), 403
        res = fitness_service.sync_all()
        return jsonify(res)
