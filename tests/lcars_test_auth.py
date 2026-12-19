#!/usr/bin/env python3
"""Gemeinsame Test-Auth-Fixture fuer Dashboard-HTML-Tests.

Mehrere Module setzten den Session-Cookie auf "0901". Das ist KEINE
Session: user_service.validate_session verwirft IDs mit len < 16
(user_service.py:409). Dadurch lieferte GET / die LOGIN_HTML statt
index.html und jede Assertion auf ein echtes Dashboard-Element schlug
fehl, ohne dass der Fixture-Bug auffiel.

Dieser Helfer legt einen echten Super-Admin-Testuser an und liefert eine
gueltige Session-Id. Der Aufrufer raeumt per revoke_test_user() auf.
"""

import secrets

# user_service ist Modul UND Instanz heissen gleich; hier die Instanz.
from user_service import user_service as _svc

PASSWORD = "LcarsHtmlTest123!"


def create_admin_session() -> tuple[str, int, str]:
    """-> (session_id, user_id, username). Aufraeumen mit revoke_test_user(user_id)."""
    username = f"qa_html_{secrets.token_hex(4)}"
    res = _svc.create_user(
        username=username,
        password=PASSWORD,
        display_name="QA HTML Test",
        allowed_services=["*"],
        notes="lcars_test_auth fixture",
    )
    if not res.get("success"):
        raise RuntimeError(f"Testuser konnte nicht angelegt werden: {res}")
    user_id = res["user_id"]
    auth = _svc.authenticate(username, PASSWORD)
    if not auth or not auth.get("success"):
        _svc.delete_user(user_id)
        raise RuntimeError(f"Test-Login fehlgeschlagen: {auth}")
    return _svc.create_session(user_id), user_id, username


def revoke_test_user(user_id: int) -> None:
    try:
        _svc.delete_user(user_id)
    except Exception:
        pass


def authed_client(app):
    """Flask test_client mit gueltiger Session. Gibt (client, user_id) zurueck."""
    session_id, user_id, _ = create_admin_session()
    client = app.test_client()
    client.set_cookie("lcars_session", session_id)
    return client, user_id
