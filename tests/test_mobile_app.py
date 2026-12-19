import json
import os
import tempfile
from unittest.mock import patch

import app as dashboard_app
import climate_cockpit
import house_routes
import lcars_test_auth
import mobile_routes


def _make_admin_client():
    client = dashboard_app.app.test_client()
    sid, uid, _ = lcars_test_auth.create_admin_session()
    client.set_cookie("lcars_session", sid, domain="localhost")
    return client, uid


def _fake_ha_service(states, min_temp=14.0, max_temp=26.0):
    calls = []

    class FakeHA:
        def get_config(self, safe=True):
            return {"configured": True, "url": "http://ha.local:8123"}

        def _make_request(self, endpoint, method="GET", data=None):
            if endpoint == "/api/states":
                return states, 200
            if endpoint.startswith("/api/states/"):
                eid = endpoint.split("/api/states/", 1)[1]
                for s in states:
                    if s.get("entity_id") == eid:
                        return s, 200
                return {"error": "not found"}, 404
            if endpoint.startswith("/api/history/period/"):
                return [], 200
            return {}, 200

        def call_service(self, domain, service, service_data):
            calls.append((domain, service, service_data))
            return {"success": True}

    return FakeHA(), calls


def test_mobile_unauthenticated_redirects_to_login():
    client = dashboard_app.app.test_client()
    resp = client.get("/mobile", follow_redirects=False)
    assert resp.status_code == 302
    assert "/login?return_to=%2Fmobile" in resp.headers.get("Location", "")

    api_resp = client.get("/api/mobile/state")
    assert api_resp.status_code == 401

    ctrl_resp = client.post("/api/mobile/control", json={"domain": "light", "action": "toggle", "entity_id": "light.esstisch"})
    assert ctrl_resp.status_code == 401


def test_mobile_manifest_sw_and_icons_public():
    client = dashboard_app.app.test_client()
    m_resp = client.get("/mobile/manifest.webmanifest")
    assert m_resp.status_code == 200
    assert "application/manifest+json" in m_resp.content_type
    manifest = json.loads(m_resp.get_data(as_text=True))
    assert manifest["start_url"] == "/mobile"
    assert manifest["scope"] == "/mobile"
    assert manifest["display"] == "standalone"
    assert len(manifest["icons"]) >= 3

    sw_resp = client.get("/mobile/sw.js")
    assert sw_resp.status_code == 200
    assert sw_resp.headers.get("Service-Worker-Allowed") == "/mobile"
    assert "no-cache" in sw_resp.headers.get("Cache-Control", "")

    for icon in (
        "/static/icons/mobile-icon-192.png",
        "/static/icons/mobile-icon-512.png",
        "/static/icons/mobile-icon-maskable-512.png",
        "/static/icons/apple-touch-icon-180.png",
    ):
        ir = client.get(icon)
        assert ir.status_code == 200, f"Missing icon {icon}"
        assert ir.data[:8] == b"\x89PNG\r\n\x1a\n"


def test_mobile_html_has_pwa_shell_and_no_edit_ui():
    client, uid = _make_admin_client()
    try:
        for path in ("/mobile", "/mobile/"):
            resp = client.get(path)
            assert resp.status_code == 200
            html = resp.get_data(as_text=True)
            assert 'rel="manifest" href="/mobile/manifest.webmanifest"' in html
            assert 'id="mFloorSvg"' in html
            assert 'id="mFloorTabs"' in html
            assert 'id="mInspector"' in html
            assert f"mobile_app.js?v={dashboard_app.ASSET_VERSION}" in html
            # Edit/assignment UI MUST stay desktop-only
            assert "houseEditToggle" not in html
            assert "house-assign-select" not in html
            assert "assign-select" not in html
    finally:
        lcars_test_auth.revoke_test_user(uid)


def test_mobile_state_only_assigned_and_rich_controls():
    client, uid = _make_admin_client()
    try:
        resp = client.get("/api/mobile/state")
        assert resp.status_code == 200
        data = resp.get_json()
        assert data["ok"] is True
        assert "plan" in data and len(data["plan"]["levels"]) == 3
        assert len(data["floors_meta"]) == 3
        assert len(data["devices"]) > 0
        # Every returned device must have a valid room & level
        room_ids = set(data["rooms"].keys())
        for dev in data["devices"]:
            assert dev["room"] in room_ids
            assert dev["level"] in ("eg", "og", "dg")
            assert isinstance(dev["entities"], list)
        # Ensure unassigned devices from demo mode do NOT leak
        dev_ids = {d["id"] for d in data["devices"]}
        assert "unassigned_demo_lamp" not in dev_ids
        # Verify demo light capabilities exposed
        esstisch = next((d for d in data["devices"] if d["id"] == "esstisch"), None)
        if esstisch:
            ent = next(e for e in esstisch["entities"] if e["domain"] == "light")
            assert ent["controls"]["has_color_temp"] is True
        boden = next((d for d in data["devices"] if d["id"] == "bodenlampe"), None)
        if boden:
            ent = next(e for e in boden["entities"] if e["domain"] == "light")
            assert ent["controls"]["has_color"] is True
    finally:
        lcars_test_auth.revoke_test_user(uid)


def test_mobile_control_validation_and_demo_domains():
    client, uid = _make_admin_client()
    try:
        # Invalid domain / action / prefix / type
        assert client.post("/api/mobile/control", json={"domain": "automation", "action": "trigger", "entity_id": "automation.x"}).status_code == 400
        assert client.post("/api/mobile/control", json={"domain": "light", "action": "explode", "entity_id": "light.esstisch"}).status_code == 400
        assert client.post("/api/mobile/control", json={"domain": "light", "action": "toggle", "entity_id": "switch.esstisch"}).status_code == 400
        assert client.post("/api/mobile/control", json={"domain": "climate", "action": "set_temperature", "entity_id": "climate.wohnzimmer", "temperature": 40}).status_code == 400
        assert client.post("/api/mobile/control", json={"domain": "media_player", "action": "volume_mute", "entity_id": "media_player.tv", "is_volume_muted": "yes"}).status_code == 400

        # Valid demo calls across domains
        assert client.post("/api/mobile/control", json={"domain": "light", "action": "turn_on", "entity_id": "light.esstisch", "brightness_pct": 60, "color_temp_kelvin": 3200}).status_code == 200
        assert client.post("/api/mobile/control", json={"domain": "light", "action": "turn_on", "entity_id": "light.bodenlampe", "rgb_color": [100, 180, 255]}).status_code == 200
        assert client.post("/api/mobile/control", json={"domain": "light", "action": "turn_off", "entity_ids": ["light.esstisch", "light.bodenlampe"]}).status_code == 200
        assert client.post("/api/mobile/control", json={"domain": "climate", "action": "set_temperature", "entity_id": "climate.wohnzimmer", "temperature": 21.5}).status_code == 200
        assert client.post("/api/mobile/control", json={"domain": "climate", "action": "set_hvac_mode", "entity_id": "climate.wohnzimmer", "hvac_mode": "heat"}).status_code == 200
        assert client.post("/api/mobile/control", json={"domain": "switch", "action": "toggle", "entity_id": "switch.kaffee"}).status_code == 200
        assert client.post("/api/mobile/control", json={"domain": "cover", "action": "set_cover_position", "entity_id": "cover.rollo", "position": 45}).status_code == 200
        assert client.post("/api/mobile/control", json={"domain": "fan", "action": "set_percentage", "entity_id": "fan.luefter", "percentage": 75}).status_code == 200
        assert client.post("/api/mobile/control", json={"domain": "lock", "action": "lock", "entity_id": "lock.haustuer"}).status_code == 200
        assert client.post("/api/mobile/control", json={"domain": "media_player", "action": "volume_set", "entity_id": "media_player.tv", "volume_level": 0.4}).status_code == 200
        assert client.post("/api/mobile/control", json={"domain": "vacuum", "action": "start", "entity_id": "vacuum.roborock"}).status_code == 200
    finally:
        lcars_test_auth.revoke_test_user(uid)


def test_mobile_live_ha_control_and_dynamic_assignment():
    states = [
        {"entity_id": "climate.wohnzimmer", "state": "heat", "attributes": {"friendly_name": "Wohnzimmer", "current_temperature": 20.5, "temperature": 21.0, "min_temp": 15.0, "max_temp": 25.0, "hvac_modes": ["heat", "off"]}},
        {"entity_id": "light.kueche_neu", "state": "on", "attributes": {"friendly_name": "Küche Neu", "brightness": 180, "supported_color_modes": ["color_temp"], "color_temp_kelvin": 3000}},
        {"entity_id": "switch.espresso", "state": "off", "attributes": {"friendly_name": "Espresso"}},
        {"entity_id": "cover.terrasse_rollo", "state": "open", "attributes": {"friendly_name": "Rollo Terrasse", "current_position": 80, "supported_features": 7}},
        {"entity_id": "media_player.sonos_wz", "state": "playing", "attributes": {"friendly_name": "Sonos WZ", "volume_level": 0.35, "media_title": "Test Track"}},
        {"entity_id": "light.nicht_zugewiesen", "state": "on", "attributes": {"friendly_name": "Unassigned"}},
    ]
    fake_ha, calls = _fake_ha_service(states)

    fake_state_cfg = {
        "version": 1,
        "devices": {
            "wohnzimmer": {"room": "eg_wohnen"},
            "kueche_neu": {"room": "eg_kuche"},
            "espresso": {"room": "eg_kuche"},
            "terrasse_rollo": {"room": "eg_wohnen"},
            "sonos_wz": {"room": "eg_wohnen"},
        },
    }

    with patch.object(mobile_routes, "_load_state", return_value=fake_state_cfg):
        payload, err = mobile_routes.build_mobile_state(fake_ha)
        assert err is None
        assert payload["demo_mode"] is False
        ids = {d["id"] for d in payload["devices"]}
        assert {"kueche_neu", "espresso", "terrasse_rollo", "sonos_wz"}.issubset(ids)
        assert "nicht_zugewiesen" not in ids

        res, code = mobile_routes._execute_mobile_control(
            fake_ha,
            {"domain": "climate", "action": "set_temperature", "entity_id": "climate.wohnzimmer", "temperature": 22.0},
        )
        assert code == 200 and res["demo_mode"] is False

        # Out-of-range vs live thermostat min/max (15..25)
        res_bad, code_bad = mobile_routes._execute_mobile_control(
            fake_ha,
            {"domain": "climate", "action": "set_temperature", "entity_id": "climate.wohnzimmer", "temperature": 26.5},
        )
        assert code_bad == 400

        res_sw, code_sw = mobile_routes._execute_mobile_control(
            fake_ha,
            {"domain": "switch", "action": "toggle", "entity_id": "switch.espresso"},
        )
        assert code_sw == 200

        res_cov, code_cov = mobile_routes._execute_mobile_control(
            fake_ha,
            {"domain": "cover", "action": "set_cover_position", "entity_id": "cover.terrasse_rollo", "position": 25},
        )
        assert code_cov == 200

    assert ("climate", "set_temperature", {"entity_id": "climate.wohnzimmer", "temperature": 22.0}) in calls
    assert ("switch", "toggle", {"entity_id": "switch.espresso"}) in calls
    assert ("cover", "set_cover_position", {"entity_id": "cover.terrasse_rollo", "position": 25}) in calls
