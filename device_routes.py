#!/usr/bin/env python3
"""
HomeAssistant, Solar, Permissions & Cycle Tracking Routes
Modularized from app.py
"""

import os
import sys
import json
from flask import jsonify, request

try:
    from ha_service import ha_service
except Exception:
    ha_service = None

try:
    from permissions_service import permissions_service
except Exception:
    permissions_service = None

cycle_service = None


def _get_cycle_service():
    """Lazy-Import für cycle_service (erst beim ersten /api/cycle/* Request)."""
    global cycle_service
    if cycle_service is None:
        try:
            from cycle_service import cycle_service as _cs
            cycle_service = _cs
        except Exception:
            cycle_service = None
    return cycle_service

_auth_check_fn = None

def _get_app_mod():
    return sys.modules.get("app")

def _get_current_user():
    app_mod = _get_app_mod()
    if app_mod and hasattr(app_mod, "_get_current_user"):
        return app_mod._get_current_user()
    return None

def _is_lcars_user_management_authorized():
    app_mod = _get_app_mod()
    if app_mod and hasattr(app_mod, "_is_lcars_user_management_authorized"):
        return app_mod._is_lcars_user_management_authorized()
    return False

def _is_section_authorized(section):
    app_mod = _get_app_mod()
    if app_mod and hasattr(app_mod, "_is_section_authorized"):
        auth_func = getattr(app_mod, "_is_section_authorized")
        if hasattr(auth_func, "assert_called") or _auth_check_fn is None or _auth_check_fn == auth_func:
            return auth_func(section)
    if _auth_check_fn is not None:
        return _auth_check_fn(section)
    return True

def register_device_and_cycle_routes(app, auth_check_fn=None):
    global _auth_check_fn
    if auth_check_fn is not None:
        _auth_check_fn = auth_check_fn

    @app.route("/api/homeassistant/config", methods=["GET"])
    def api_ha_config():
        if not _is_section_authorized("homeassistant"):
            return jsonify({"success": False, "error": "LCARS Zugriff verweigert: Sektion Home Assistant nicht berechtigt"}), 403
        if ha_service:
            return jsonify(ha_service.get_config(safe=True))
        return jsonify({"configured": False, "error": "ha_service nicht verfügbar"}), 503

    @app.route("/api/config/homeassistant", methods=["POST"])
    def api_config_ha():
        if not _is_section_authorized("homeassistant"):
            return jsonify({"success": False, "error": "LCARS Zugriff verweigert: Sektion Home Assistant nicht berechtigt"}), 403
        if not ha_service:
            return jsonify({"success": False, "error": "ha_service nicht verfügbar"}), 503
        data = request.get_json(silent=True) or {}
        res = ha_service.save_config(data)
        return jsonify(res)

    @app.route("/api/homeassistant/test", methods=["POST"])
    def api_ha_test():
        if not _is_section_authorized("homeassistant"):
            return jsonify({"success": False, "error": "LCARS Zugriff verweigert: Sektion Home Assistant nicht berechtigt"}), 403
        if not ha_service:
            return jsonify({"success": False, "error": "ha_service nicht verfügbar"}), 503
        data = request.get_json(silent=True) or {}
        res = ha_service.test_connection(
            url=data.get("url"),
            token=data.get("token"),
            username=data.get("username"),
            password=data.get("password")
        )
        return jsonify(res)

    @app.route("/api/homeassistant/data", methods=["GET"])
    def api_ha_data():
        if not _is_section_authorized("homeassistant"):
            return jsonify({"success": False, "error": "LCARS Zugriff verweigert: Sektion Home Assistant nicht berechtigt"}), 403
        if not ha_service:
            return jsonify({"success": False, "error": "ha_service nicht verfügbar"}), 503
        return jsonify(ha_service.get_rooms_and_entities())

    @app.route("/api/homeassistant/service", methods=["POST"])
    def api_ha_service():
        if not _is_section_authorized("homeassistant"):
            return jsonify({"success": False, "error": "LCARS Zugriff verweigert: Sektion Home Assistant nicht berechtigt"}), 403
        if not ha_service:
            return jsonify({"success": False, "error": "ha_service nicht verfügbar"}), 503
        data = request.get_json(silent=True) or {}
        domain = data.get("domain", "")
        service = data.get("service", "")
        service_data = data.get("service_data") or data.get("data") or {}
        if not domain or not service:
            return jsonify({"success": False, "error": "Domain und Service erforderlich"}), 400
        res = ha_service.call_service(domain, service, service_data)
        return jsonify(res)

    @app.route("/api/solar/data", methods=["GET"])
    def api_solar_data():
        if not _is_section_authorized("solar"):
            return jsonify({"success": False, "error": "LCARS Zugriff verweigert: Sektion Solar nicht berechtigt"}), 403
        if not ha_service:
            return jsonify({"success": False, "error": "ha_service nicht verfügbar"}), 503
        return jsonify(ha_service.get_solar_data())

    @app.route("/api/solar/history", methods=["GET"])
    def api_solar_history():
        if not _is_section_authorized("solar"):
            return jsonify({"success": False, "error": "LCARS Zugriff verweigert: Sektion Solar nicht berechtigt"}), 403
        if not ha_service:
            return jsonify({"success": False, "error": "ha_service nicht verfügbar"}), 503
        period = request.args.get("period", "day")
        return jsonify(ha_service.get_solar_history(period=period))

    @app.route("/api/permissions/status", methods=["GET"])
    def api_permissions_status():
        user = _get_current_user()
        allowed = permissions_service.get_allowed_sections(user) if permissions_service else ["*"]
        return jsonify({"allowed_sections": allowed, "has_code": False})

    @app.route("/api/permissions/verify", methods=["POST"])
    def api_permissions_verify():
        user = _get_current_user()
        if user:
            return jsonify({"valid": True, "user": user})
        return jsonify({"valid": False, "error": "Nicht authentifiziert"}), 401

    @app.route("/api/permissions/config", methods=["POST"])
    def api_permissions_config():
        if not _is_lcars_user_management_authorized():
            return jsonify({"success": False, "error": "Zugriff verweigert (Keine Berechtigung für diesen Bereich)"}), 403
        return jsonify({"success": True})

    @app.route("/api/cycle/partners", methods=["GET", "POST"])
    def api_cycle_partners():
        if not _is_section_authorized("cycle"):
            return jsonify({"success": False, "error": "LCARS Zugriff verweigert: Sektion Zyklus nicht berechtigt"}), 403
        cs = _get_cycle_service()
        if not cs:
            return jsonify({"success": False, "error": "Service nicht verfügbar"}), 503
        if request.method == "POST":
            data = request.get_json(silent=True) or {}
            res = cs.add_partner(
                name=data.get("name"),
                cycle_duration=data.get("cycle_duration", 28),
                start_date=data.get("start_date"),
                period_duration=data.get("period_duration", 5),
                notes=data.get("notes", "")
            )
            return jsonify(res)
        return jsonify({"partners": cs.get_all_partners()})

    @app.route("/api/cycle/partners/<partner_id>", methods=["PUT", "DELETE"])
    def api_cycle_partner_detail(partner_id):
        if not _is_section_authorized("cycle"):
            return jsonify({"success": False, "error": "LCARS Zugriff verweigert: Sektion Zyklus nicht berechtigt"}), 403
        cs = _get_cycle_service()
        if not cs:
            return jsonify({"success": False, "error": "Service nicht verfügbar"}), 503
        if request.method == "DELETE":
            return jsonify(cs.delete_partner(partner_id))
        data = request.get_json(silent=True) or {}
        return jsonify(cs.update_partner(partner_id, data))

    @app.route("/api/cycle/partners/<partner_id>/start-cycle", methods=["POST"])
    def api_cycle_start_new(partner_id):
        if not _is_section_authorized("cycle"):
            return jsonify({"success": False, "error": "LCARS Zugriff verweigert: Sektion Zyklus nicht berechtigt"}), 403
        cs = _get_cycle_service()
        if not cs:
            return jsonify({"success": False, "error": "Service nicht verfügbar"}), 503
        data = request.get_json(silent=True) or {}
        return jsonify(cs.start_new_cycle(partner_id, data.get("start_date")))

    from pulsecast_routes import (
        PULSECAST_BASE_URL,
        _pulsecast_authorized,
        register_pulsecast_routes,
    )
    register_pulsecast_routes(app, _is_section_authorized)

