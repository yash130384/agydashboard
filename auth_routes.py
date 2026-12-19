#!/usr/bin/env python3
"""
LCARS Authentication & User Management Routes
Modularized from app.py
"""

import os
import sys
import json
import secrets
import urllib.parse
from flask import jsonify, request, make_response, redirect, Response

try:
    from user_service import user_service
except Exception:
    user_service = None

try:
    from permissions_service import permissions_service
except Exception:
    permissions_service = None

try:
    from login_page import LOGIN_HTML
except Exception:
    LOGIN_HTML = None

try:
    from auth_proxy import auth_proxy
except Exception:
    auth_proxy = None

_auth_check_fn = None
_get_user_fn = None

def _get_app_mod():
    return sys.modules.get("app")

def _get_current_user():
    if _get_user_fn is not None:
        return _get_user_fn()
    app_mod = _get_app_mod()
    if app_mod and hasattr(app_mod, "_get_current_user"):
        return app_mod._get_current_user()
    return None

def _is_dashboard_authenticated():
    return _get_current_user() is not None

def _is_section_authorized(section):
    app_mod = _get_app_mod()
    if app_mod and hasattr(app_mod, "_is_section_authorized"):
        auth_func = getattr(app_mod, "_is_section_authorized")
        if hasattr(auth_func, "assert_called") or _auth_check_fn is None or _auth_check_fn == auth_func:
            return auth_func(section)
    if _auth_check_fn is not None:
        return _auth_check_fn(section)
    return True

# ---------------------------------------------------------------------------
# LCARS Authentication & User Management Routes
# ---------------------------------------------------------------------------
# Hinweis: auth_proxy wird zentral in app.py:start_background_workers() gestartet (kein Start bei Import).

def _get_lcars_cookie_domain():
    host = request.host.split(":")[0].lower()
    if host.endswith("dragonhouse.space"):
        return ".dragonhouse.space"
    if host.endswith("dragonhouse.site"):
        return ".dragonhouse.site"
    if host.endswith("pimmel.site"):
        return ".pimmel.site"
    return None

def _is_lcars_user_management_authorized():
    # Check active session user or super admin: only cb / super admin can manage users
    user = _get_current_user()
    if user:
        if user.get("is_super_admin") or user.get("username", "").lower() in ("cb", "admin"):
            return True
        if permissions_service and permissions_service.is_super_admin(user):
            return True
    return False


def register_auth_routes(app, auth_check_fn=None, get_user_fn=None):
    global _auth_check_fn, _get_user_fn
    if auth_check_fn is not None:
        _auth_check_fn = auth_check_fn
    if get_user_fn is not None:
        _get_user_fn = get_user_fn

    @app.route("/login", methods=["GET"])
    def lcars_login():
        return_to = request.args.get("return_to", "/")
        if _is_dashboard_authenticated():
            return redirect(return_to)
        if LOGIN_HTML:
            return Response(LOGIN_HTML, mimetype="text/html")
        return "LCARS Login nicht verfügbar", 500

    @app.route("/api/auth/login", methods=["POST"])
    def api_auth_login():
        if not user_service and not permissions_service:
            return jsonify({"success": False, "error": "User Service nicht verfügbar"}), 503

        data = request.get_json(silent=True) or {}
        username = (data.get("username") or "").strip()
        password = data.get("password") or ""
        api_key = (data.get("api_key") or data.get("key") or request.headers.get("X-API-Key") or "").strip()
        remember = bool(data.get("remember", False))
        return_to = data.get("return_to") or "/"

        ip = request.headers.get("CF-Connecting-IP") or request.headers.get("X-Forwarded-For") or request.remote_addr or ""
        ua = request.headers.get("User-Agent", "")

        user_info = None

        if api_key:
            if permissions_service and hasattr(permissions_service, "verify_api_key"):
                user_info = permissions_service.verify_api_key(api_key)
            elif user_service and hasattr(user_service, "verify_api_key"):
                user_info = user_service.verify_api_key(api_key)

            if not user_info:
                return jsonify({"success": False, "error": "Ungültiger API-Key"}), 401
        else:
            auth_res = None
            if permissions_service and hasattr(permissions_service, "authenticate"):
                auth_res = permissions_service.authenticate(username, password, ip=ip, user_agent=ua)
            elif user_service:
                auth_res = user_service.authenticate(username, password, ip=ip, user_agent=ua)

            if not auth_res or not auth_res.get("success"):
                err_msg = auth_res.get("error", "Zugriff verweigert") if auth_res else "Zugriff verweigert"
                return jsonify({"success": False, "error": err_msg}), 401

            user_info = auth_res["user"]

        duration = getattr(user_service, "REMEMBER_SESSION_DURATION", 2592000) if remember else getattr(user_service, "DEFAULT_SESSION_DURATION", 86400)
        session_id = None
        if user_service and user_info.get("username"):
            db_u = user_service.get_user_by_username(user_info["username"])
            uid = int(db_u["id"]) if db_u else int(user_info.get("id") or 1)
            session_id = user_service.create_session(uid, duration_seconds=duration, ip=ip, user_agent=ua)
        elif user_service and user_info.get("id"):
            session_id = user_service.create_session(int(user_info["id"]), duration_seconds=duration, ip=ip, user_agent=ua)
        else:
            session_id = secrets.token_urlsafe(32)

        resp = jsonify({
            "success": True,
            "session_id": session_id,
            "token": session_id,
            "redirect_url": return_to,
            "user": user_info
        })
        resp.headers["X-Session-ID"] = session_id
        resp.headers["Authorization"] = f"Bearer {session_id}"

        cookie_domain = _get_lcars_cookie_domain()
        is_secure = cookie_domain is not None
        resp.set_cookie(
            "lcars_session",
            session_id,
            max_age=duration,
            domain=cookie_domain,
            secure=is_secure,
            httponly=True,
            samesite="Lax",
            path="/"
        )
        return resp

    @app.route("/api/auth/logout", methods=["POST"])
    def api_auth_logout():
        session_id = request.cookies.get("lcars_session")
        if not session_id:
            auth_hdr = request.headers.get("Authorization", "")
            if auth_hdr.startswith("Bearer "):
                session_id = auth_hdr.split(" ", 1)[1].strip()
            if not session_id:
                session_id = request.headers.get("X-Session-ID")
            if not session_id and request.is_json:
                session_id = (request.get_json(silent=True) or {}).get("session_id")

        if session_id and user_service:
            user_service.delete_session(session_id)

        resp = jsonify({"success": True, "message": "Erfolgreich abgemeldet"})
        resp.delete_cookie("lcars_session", path="/")
        cookie_domain = _get_lcars_cookie_domain()
        if cookie_domain:
            resp.delete_cookie("lcars_session", domain=cookie_domain, path="/")
        return resp

    @app.route("/api/auth/me", methods=["GET"])
    def api_auth_me():
        user = _get_current_user()
        if user:
            is_sa = permissions_service.is_super_admin(user) if permissions_service else False
            allowed_secs = permissions_service.get_allowed_sections(user) if permissions_service else ["*"]
            user_data = dict(user)
            user_data["is_super_admin"] = is_sa
            user_data["allowed_sections"] = allowed_secs
            return jsonify({"authenticated": True, "user": user_data})
        return jsonify({"authenticated": False, "user": None})

    @app.route("/api/user-services", methods=["GET"])
    def api_user_services():
        if not user_service:
            return jsonify({"success": False, "error": "User Service nicht verfügbar"}), 503
        services = user_service.list_services() if hasattr(user_service, "list_services") else []
        categories = permissions_service.list_categories() if permissions_service else []
        return jsonify({"success": True, "services": services, "categories": categories})

    @app.route("/api/users", methods=["GET", "POST"])
    def api_users():
        if not user_service:
            return jsonify({"success": False, "error": "User Service nicht verfügbar"}), 503
        if not _is_lcars_user_management_authorized():
            return jsonify({"success": False, "error": "Zugriff verweigert (Keine Berechtigung für diesen Bereich)"}), 403

        if request.method == "GET":
            users = user_service.list_users()
            services = user_service.list_services() if hasattr(user_service, "list_services") else []
            categories = permissions_service.list_categories() if permissions_service else []
            return jsonify({"success": True, "users": users, "services": services, "categories": categories})

        # POST: Neuer Benutzer anlegen
        data = request.get_json(silent=True) or {}
        username = (data.get("username") or "").strip()
        password = data.get("password") or ""
        display_name = (data.get("display_name") or "").strip()
        allowed_services = data.get("allowed_services", [])
        api_key = (data.get("api_key") or "").strip() or None
        notes = (data.get("notes") or "").strip()

        res = user_service.create_user(
            username=username,
            password=password,
            display_name=display_name,
            allowed_services=allowed_services,
            notes=notes,
            api_key=api_key,
        )
        if res.get("success"):
            return jsonify(res), 201
        return jsonify(res), 400

    @app.route("/api/users/<int:user_id>", methods=["PUT", "DELETE"])
    def api_user_detail(user_id):
        if not user_service:
            return jsonify({"success": False, "error": "User Service nicht verfügbar"}), 503
        if not _is_lcars_user_management_authorized():
            return jsonify({"success": False, "error": "Zugriff verweigert (Keine Berechtigung für diesen Bereich)"}), 403

        if request.method == "DELETE":
            res = user_service.delete_user(user_id)
            if res.get("success"):
                return jsonify(res)
            return jsonify(res), 400

        # PUT: Benutzer aktualisieren
        data = request.get_json(silent=True) or {}
        display_name = data.get("display_name")
        is_active = data.get("is_active")
        allowed_services = data.get("allowed_services")
        notes = data.get("notes")

        update_kwargs = dict(
            display_name=display_name,
            is_active=is_active,
            allowed_services=allowed_services,
            notes=notes,
        )
        if "api_key" in data:
            update_kwargs["api_key"] = data.get("api_key")

        res = user_service.update_user(
            user_id=user_id,
            **update_kwargs
        )
        if res.get("success"):
            return jsonify(res)
        return jsonify(res), 400

    @app.route("/api/users/<int:user_id>/key", methods=["POST", "DELETE"])
    def api_user_key(user_id):
        if not user_service:
            return jsonify({"success": False, "error": "User Service nicht verfügbar"}), 503
        if not _is_lcars_user_management_authorized():
            return jsonify({"success": False, "error": "Zugriff verweigert (Keine Berechtigung für diesen Bereich)"}), 403

        if request.method == "DELETE":
            res = user_service.update_user(user_id=user_id, api_key="")
            return jsonify(res)

        data = request.get_json(silent=True) or {}
        new_key = (data.get("api_key") or "").strip()
        if not new_key:
            new_key = f"lcars_{secrets.token_hex(16)}"

        res = user_service.update_user(user_id=user_id, api_key=new_key)
        if res.get("success"):
            res["api_key"] = new_key
            return jsonify(res)
        return jsonify(res), 400

    @app.route("/api/users/<int:user_id>/password", methods=["POST"])
    def api_user_password(user_id):
        if not user_service:
            return jsonify({"success": False, "error": "User Service nicht verfügbar"}), 503
        if not _is_lcars_user_management_authorized():
            return jsonify({"success": False, "error": "Zugriff verweigert (Keine Berechtigung für diesen Bereich)"}), 403

        data = request.get_json(silent=True) or {}
        new_password = data.get("new_password") or ""
        if not new_password or len(new_password) < 6:
            return jsonify({"success": False, "error": "Passwort muss mindestens 6 Zeichen lang sein"}), 400

        res = user_service.update_password(user_id, new_password)
        if res.get("success"):
            return jsonify(res)
        return jsonify(res), 400

    @app.route("/api/users/audit-log", methods=["GET"])
    def api_users_audit_log():
        if not user_service:
            return jsonify({"success": False, "error": "User Service nicht verfügbar"}), 503
        if not _is_lcars_user_management_authorized():
            return jsonify({"success": False, "error": "Zugriff verweigert (Keine Berechtigung für diesen Bereich)"}), 403

        limit = request.args.get("limit", 50)
        try:
            limit = int(limit)
        except (ValueError, TypeError):
            limit = 50

        logs = user_service.get_audit_log(limit=limit)
        return jsonify({"success": True, "audit_log": logs})


