#!/usr/bin/env python3
"""
DragonHouse Mobile & Tablet Floorplan PWA Routes (/mobile).
Stellt eine installierbare, schlanke Web-App mit den architektonischen Etagenplänen
(EG/OG/DG) und allen zugeordneten Home-Assistant-Entitäten inkl. vollständiger
Auslese- und Steuerfunktionalität bereit. Anordnen/Zuweisen bleibt im Desktop-Frontend.
"""

import datetime
import json
import os
import threading
from flask import Response, jsonify, redirect, render_template, request, send_from_directory

from climate_cockpit import (
    _DEMO_LOCK,
    _DEMO_STATE,
    _extract_outdoor_climate,
    _fetch_ha_or_demo_states,
    _index_raw_entities_by_stem,
    compute_ventilation_advice,
)
from house_routes import (
    _apply_layout_and_state,
    _extract_rooms_index,
    _group_ha_states,
    _load_floorplan,
    _load_state,
    _to_float,
)

_BASE_DIR = os.path.dirname(os.path.abspath(__file__))
_STATIC_JS_DIR = os.path.join(_BASE_DIR, "static", "js")

FALLBACK_MIN_TEMP = 14.0
FALLBACK_MAX_TEMP = 26.0

_ALLOWED_HVAC_MODES = {"heat", "off", "auto", "cool", "heat_cool", "dry", "fan_only"}

_CONTROL_ALLOWLIST = {
    "light": {"toggle", "turn_on", "turn_off"},
    "switch": {"toggle", "turn_on", "turn_off"},
    "climate": {"set_temperature", "set_hvac_mode"},
    "cover": {"open_cover", "close_cover", "stop_cover", "set_cover_position"},
    "fan": {"toggle", "turn_on", "turn_off", "set_percentage"},
    "lock": {"lock", "unlock"},
    "media_player": {
        "media_play_pause",
        "media_next_track",
        "media_previous_track",
        "volume_set",
        "volume_mute",
        "turn_on",
        "turn_off",
        "toggle",
    },
    "vacuum": {"start", "pause", "return_to_base", "stop", "locate"},
}

# Thread-safe Demo-Speicher für zusätzliche Domänen außerhalb Licht/Klima
_DEMO_EXTRA_LOCK = threading.RLock()
_DEMO_EXTRA_STATE = {
    "switch": {},
    "cover": {},
    "fan": {},
    "lock": {},
    "media_player": {},
    "vacuum": {},
}

_BINARY_LABELS = {
    "door": ("OFFEN", "ZU"),
    "window": ("OFFEN", "ZU"),
    "opening": ("OFFEN", "ZU"),
    "garage_door": ("OFFEN", "ZU"),
    "motion": ("ERKANNT", "RUHIG"),
    "occupancy": ("BELEGT", "FREI"),
    "presence": ("PRÄSENT", "ABWESEND"),
    "smoke": ("ALARM", "OK"),
    "gas": ("ALARM", "OK"),
    "moisture": ("NASS", "TROCKEN"),
    "carbon_monoxide": ("ALARM", "OK"),
}


def _safe_int(value, min_v=None, max_v=None):
    num = _to_float(value)
    if num is None:
        return None
    val = int(round(num))
    if min_v is not None:
        val = max(min_v, val)
    if max_v is not None:
        val = min(max_v, val)
    return val


def _format_mobile_entity(raw_item):
    """Erzeugt ein vollständiges Lese- & Steuerobjekt für eine HA-Entität."""
    eid = str(raw_item.get("entity_id") or "").strip()
    domain = eid.split(".", 1)[0].lower() if "." in eid else "unknown"
    state_raw = str(raw_item.get("state") or "unknown").strip()
    state_low = state_raw.lower()
    attrs = raw_item.get("attributes") if isinstance(raw_item.get("attributes"), dict) else {}
    dc = str(attrs.get("device_class") or "").strip().lower()
    unit = str(attrs.get("unit_of_measurement") or "").strip()
    name = str(attrs.get("friendly_name") or eid).strip()
    last_changed = str(raw_item.get("last_changed") or raw_item.get("last_updated") or "")
    available = state_low not in ("unavailable", "unknown", "")

    controllable = domain in _CONTROL_ALLOWLIST
    active = False
    controls = {}

    if domain == "light":
        is_on = state_low == "on"
        active = is_on
        modes = [str(m).lower() for m in (attrs.get("supported_color_modes") or []) if m]
        has_color_temp = (
            "color_temp" in modes
            or "color_temp_kelvin" in attrs
            or "color_temp" in attrs
        )
        has_color = (
            any(m in ("rgb", "rgbw", "rgbww", "hs", "xy") for m in modes)
            or "rgb_color" in attrs
        )
        has_brightness = (
            "brightness" in attrs
            or has_color_temp
            or has_color
            or any(m not in ("onoff", "unknown", "") for m in modes)
        )
        brightness_pct = None
        if has_brightness:
            raw_bri = _to_float(attrs.get("brightness"))
            if raw_bri is not None:
                brightness_pct = max(0, min(100, int(round(raw_bri * 100.0 / 255.0))))
            else:
                brightness_pct = 100 if is_on else 0

        ct_kelvin = _safe_int(attrs.get("color_temp_kelvin"))
        if ct_kelvin is None:
            raw_mired = _to_float(attrs.get("color_temp"))
            if raw_mired and raw_mired > 0:
                ct_kelvin = _safe_int(1000000.0 / raw_mired, 1500, 9000)

        min_k = _safe_int(attrs.get("min_color_temp_kelvin"), 1500, 9000) or 2200
        max_k = _safe_int(attrs.get("max_color_temp_kelvin"), 1500, 9000) or 6500
        if min_k >= max_k:
            min_k, max_k = 2200, 6500

        rgb_raw = attrs.get("rgb_color")
        rgb_color = None
        if isinstance(rgb_raw, (list, tuple)) and len(rgb_raw) == 3:
            parsed = [_safe_int(c, 0, 255) for c in rgb_raw]
            if all(p is not None for p in parsed):
                rgb_color = parsed

        controls = {
            "on": is_on,
            "has_brightness": bool(has_brightness),
            "brightness_pct": brightness_pct,
            "has_color_temp": bool(has_color_temp),
            "color_temp_kelvin": ct_kelvin,
            "min_color_temp_kelvin": min_k,
            "max_color_temp_kelvin": max_k,
            "has_color": bool(has_color),
            "rgb_color": rgb_color,
        }

    elif domain == "climate":
        cur_t = _to_float(attrs.get("current_temperature"))
        tgt_t = _to_float(attrs.get("temperature"))
        min_t = _to_float(attrs.get("min_temp"))
        max_t = _to_float(attrs.get("max_temp"))
        cur_h = _to_float(attrs.get("current_humidity"))
        hvac_action = str(attrs.get("hvac_action") or "").strip().lower()
        raw_modes = attrs.get("hvac_modes") or []
        hvac_modes = [str(m).lower() for m in raw_modes if isinstance(m, str) and m.strip()]
        if not hvac_modes:
            hvac_modes = ["heat", "off"]
        is_heating = (
            hvac_action == "heating"
            or (state_low == "heat" and cur_t is not None and tgt_t is not None and tgt_t > cur_t + 0.05)
        )
        active = is_heating
        controls = {
            "current_temperature": round(cur_t, 1) if cur_t is not None else None,
            "target_temperature": round(tgt_t, 1) if tgt_t is not None else None,
            "min_temp": min_t if min_t is not None else FALLBACK_MIN_TEMP,
            "max_temp": max_t if max_t is not None else FALLBACK_MAX_TEMP,
            "hvac_mode": state_low,
            "hvac_modes": hvac_modes,
            "hvac_action": hvac_action or ("heating" if is_heating else state_low),
            "is_heating": is_heating,
            "current_humidity": round(cur_h, 0) if cur_h is not None else None,
        }

    elif domain == "switch":
        is_on = state_low == "on"
        active = is_on
        controls = {"on": is_on}

    elif domain == "fan":
        is_on = state_low == "on"
        active = is_on
        pct = _safe_int(attrs.get("percentage"), 0, 100)
        has_pct = "percentage" in attrs or "percentage_step" in attrs
        controls = {
            "on": is_on,
            "has_percentage": bool(has_pct),
            "percentage": pct if pct is not None else (100 if is_on else 0),
        }

    elif domain == "cover":
        pos = _safe_int(attrs.get("current_position"), 0, 100)
        is_open = state_low in ("open", "opening") or (pos is not None and pos > 0 and state_low != "closed")
        active = is_open
        supported_features = _safe_int(attrs.get("supported_features")) or 0
        can_set_pos = ("current_position" in attrs) or bool(supported_features & 4)
        controls = {
            "state": state_low,
            "is_open": is_open,
            "current_position": pos,
            "can_set_position": can_set_pos,
        }

    elif domain == "lock":
        locked = state_low == "locked"
        active = not locked and available
        controls = {
            "locked": locked,
            "state": state_low,
        }

    elif domain == "media_player":
        active = state_low in ("playing", "on", "buffering")
        vol = _to_float(attrs.get("volume_level"))
        vol_pct = max(0, min(100, int(round(vol * 100.0)))) if vol is not None else None
        source_list = attrs.get("source_list") if isinstance(attrs.get("source_list"), list) else []
        controls = {
            "state": state_low,
            "media_title": str(attrs.get("media_title") or ""),
            "media_artist": str(attrs.get("media_artist") or ""),
            "volume_pct": vol_pct,
            "is_volume_muted": bool(attrs.get("is_volume_muted", False)),
            "source": str(attrs.get("source") or ""),
            "source_list": [str(s) for s in source_list if s],
        }

    elif domain == "vacuum":
        active = state_low in ("cleaning", "returning")
        bat = _safe_int(attrs.get("battery_level") or attrs.get("battery"), 0, 100)
        controls = {
            "state": state_low,
            "battery_level": bat,
            "fan_speed": str(attrs.get("fan_speed") or ""),
        }

    elif domain == "sensor":
        num = _to_float(state_raw)
        controls = {
            "numeric_value": round(num, 2) if num is not None else None,
            "unit": unit,
            "device_class": dc,
        }

    elif domain == "binary_sensor":
        is_on = state_low == "on"
        active = is_on
        on_lbl, off_lbl = _BINARY_LABELS.get(dc, ("AN", "AUS"))
        state_label = "N/A" if not available else (on_lbl if is_on else off_lbl)
        controls = {
            "is_on": is_on,
            "device_class": dc,
            "state_label": state_label,
        }

    return {
        "entity_id": eid,
        "domain": domain,
        "name": name,
        "state": state_raw,
        "available": available,
        "active": active,
        "device_class": dc,
        "unit": unit,
        "last_changed": last_changed,
        "controllable": controllable,
        "controls": controls,
    }


def _collect_solar_entities(dev):
    """Formatiert den Solar-Sondermarker als schreibgeschützte Telemetrie-Entitäten."""
    entities = []
    for val in dev.get("values") or []:
        eid = str(val.get("entity_id") or "")
        lbl = str(val.get("label") or eid)
        raw_val = str(val.get("value") or "—")
        unit = str(val.get("unit") or "")
        entities.append({
            "entity_id": eid,
            "domain": "sensor",
            "name": lbl,
            "state": raw_val,
            "available": raw_val != "N/A",
            "active": bool(val.get("active")),
            "device_class": "solar",
            "unit": unit,
            "last_changed": "",
            "controllable": False,
            "controls": {
                "numeric_value": _to_float(raw_val),
                "unit": unit,
                "device_class": "solar",
            },
        })
    return entities


def _compute_quick_action(entities):
    """Liefert eine sinnvolle Direkt-Aktion für ein Gerät (z. B. Licht/Schalter-Toggle)."""
    for ent in entities:
        dom = ent["domain"]
        if dom in ("light", "switch", "fan"):
            return {"domain": dom, "entity_id": ent["entity_id"], "action": "toggle"}
        if dom == "lock":
            locked = bool(ent["controls"].get("locked"))
            return {"domain": "lock", "entity_id": ent["entity_id"], "action": "unlock" if locked else "lock"}
        if dom == "cover":
            is_open = bool(ent["controls"].get("is_open"))
            return {"domain": "cover", "entity_id": ent["entity_id"], "action": "close_cover" if is_open else "open_cover"}
    return None


def build_mobile_state(ha_service):
    """Erstellt die vollständige Mobile/Tablet-Payload inkl. Plan, zugewiesenen Geräten & Raumklima."""
    plan = _load_floorplan()
    state_cfg = _load_state()
    states, demo_mode, err = _fetch_ha_or_demo_states(ha_service)
    if err is not None:
        return None, err

    rooms_list, rooms_by_id, _ = _extract_rooms_index(plan)
    by_stem, by_eid = _index_raw_entities_by_stem(states)
    outdoor = _extract_outdoor_climate(states)

    raw_devices = _group_ha_states(states, plan)
    enriched, _ = _apply_layout_and_state(raw_devices, plan, state_cfg)

    level_short_map = {}
    for lvl in plan.get("levels") or []:
        if isinstance(lvl, dict) and lvl.get("id"):
            level_short_map[lvl["id"]] = str(lvl.get("short") or lvl["id"].upper())

    assigned_devices = []
    devices_by_room = {}

    for dev in enriched:
        if not dev.get("has_room"):
            continue
        room_id = dev.get("room")
        room_obj = rooms_by_id.get(room_id)
        if room_obj is None:
            continue

        if dev.get("kind") == "solar":
            entities = _collect_solar_entities(dev)
        else:
            raw_list = list(by_stem.get(dev["id"], []))
            seen_eids = {str(r.get("entity_id") or "") for r in raw_list}
            for val_entry in dev.get("values") or []:
                veid = str(val_entry.get("entity_id") or "")
                if veid and veid not in seen_eids and veid in by_eid:
                    raw_list.append(by_eid[veid])
                    seen_eids.add(veid)
            entities = [_format_mobile_entity(r) for r in raw_list]
            # Sortierung: steuerbare Primär-Domänen zuerst, dann nach Domain und Name
            dom_order = {
                "climate": 0,
                "light": 1,
                "switch": 2,
                "cover": 3,
                "fan": 4,
                "lock": 5,
                "media_player": 6,
                "vacuum": 7,
                "binary_sensor": 8,
                "sensor": 9,
            }
            entities.sort(key=lambda e: (dom_order.get(e["domain"], 99), e["name"].casefold(), e["entity_id"]))

        controllable = any(e["controllable"] for e in entities)
        available = any(e["available"] for e in entities) if entities else False
        primary_ent = next((e for e in entities if e["controllable"]), entities[0] if entities else None)
        is_active = any(e["active"] for e in entities)

        m_dev = {
            "id": dev["id"],
            "name": dev["name"],
            "kind": dev["kind"],
            "icon": dev["icon"],
            "room": room_id,
            "room_name": room_obj["name"],
            "level": dev["level"],
            "level_short": level_short_map.get(dev["level"], str(dev["level"]).upper()),
            "x": dev["x"],
            "y": dev["y"],
            "state_text": dev.get("state_text") or "—",
            "active": is_active,
            "available": available,
            "controllable": controllable,
            "primary_entity_id": primary_ent["entity_id"] if primary_ent else None,
            "battery": dev.get("battery"),
            "quick_action": _compute_quick_action(entities),
            "values": dev.get("values") or [],
            "entities": entities,
        }
        assigned_devices.append(m_dev)
        devices_by_room.setdefault(room_id, []).append(m_dev)

    # Raum-Aggregate & Lüftungsanalyse berechnen
    rooms_meta = {}
    ventilation_alerts = []
    floors_meta = []

    all_temps = []
    all_hums = []
    total_lights_on = 0
    total_lights_total = 0
    total_active_devs = 0
    total_heating_active = 0
    total_open_windows = 0
    solar_power_str = None
    battery_soc_str = None

    for dev in assigned_devices:
        if dev["active"]:
            total_active_devs += 1
        if dev["kind"] == "solar":
            for ent in dev["entities"]:
                if ent["name"] == "PV" and ent["available"]:
                    solar_power_str = f"{ent['state']} {ent['unit']}".strip()
                elif ent["name"] == "AKKU" and ent["available"]:
                    battery_soc_str = f"{ent['state']} {ent['unit']}".strip()

    for lvl in plan.get("levels") or []:
        if not isinstance(lvl, dict):
            continue
        lvl_id = str(lvl.get("id") or "").strip()
        lvl_name = str(lvl.get("name") or lvl_id).strip()
        lvl_short = str(lvl.get("short") or lvl_id.upper()).strip()

        lvl_temps = []
        lvl_hums = []
        lvl_lights_on = 0
        lvl_lights_total = 0
        lvl_active_devs = 0
        lvl_dev_count = 0
        lvl_vent_needed = 0
        lvl_urgent = 0

        for room in lvl.get("rooms") or []:
            if not isinstance(room, dict):
                continue
            rid = str(room.get("id") or "").strip()
            if not rid:
                continue
            rname = str(room.get("name") or rid).strip()
            rkind = str(room.get("kind") or "room").strip()
            rarea = room.get("area")
            rdevs = devices_by_room.get(rid, [])
            lvl_dev_count += len(rdevs)

            clim_temps = []
            sens_temps = []
            target_temps = []
            hum_vals = []
            lights_on = 0
            lights_total = 0
            is_heating = False
            window_open = False
            active_count = 0

            for d in rdevs:
                if d["active"]:
                    active_count += 1
                    lvl_active_devs += 1
                for ent in d["entities"]:
                    dom = ent["domain"]
                    ctrls = ent["controls"]
                    if dom == "climate":
                        if ctrls.get("current_temperature") is not None:
                            clim_temps.append(ctrls["current_temperature"])
                        if ctrls.get("target_temperature") is not None:
                            target_temps.append(ctrls["target_temperature"])
                        if ctrls.get("current_humidity") is not None:
                            hum_vals.append(ctrls["current_humidity"])
                        if ctrls.get("is_heating"):
                            is_heating = True
                            total_heating_active += 1
                    elif dom == "light":
                        lights_total += 1
                        if ctrls.get("on"):
                            lights_on += 1
                    elif dom == "sensor":
                        num = ctrls.get("numeric_value")
                        if num is not None:
                            if ent["device_class"] == "temperature":
                                sens_temps.append(num)
                            elif ent["device_class"] == "humidity":
                                hum_vals.append(num)
                    elif dom == "binary_sensor" and ent["device_class"] in ("window", "door", "opening"):
                        if ctrls.get("is_on"):
                            window_open = True
                            total_open_windows += 1

            if clim_temps:
                room_temp = round(sum(clim_temps) / len(clim_temps), 1)
            elif sens_temps:
                room_temp = round(sum(sens_temps) / len(sens_temps), 1)
            else:
                room_temp = None

            room_target = round(sum(target_temps) / len(target_temps), 1) if target_temps else None
            room_hum = round(sum(hum_vals) / len(hum_vals), 0) if hum_vals else None

            ventilation = compute_ventilation_advice(
                temp_in=room_temp,
                humidity_in=room_hum,
                temp_out=outdoor.get("temperature"),
                humidity_out=outdoor.get("humidity"),
                room_id=rid,
                room_name=rname,
                room_area=rarea,
                window_open=window_open,
            )

            if room_temp is not None and rkind != "outdoor":
                lvl_temps.append(room_temp)
                all_temps.append(room_temp)
            if room_hum is not None and rkind != "outdoor":
                lvl_hums.append(room_hum)
                all_hums.append(room_hum)

            lvl_lights_on += lights_on
            lvl_lights_total += lights_total
            total_lights_on += lights_on
            total_lights_total += lights_total

            if ventilation["should_ventilate"]:
                lvl_vent_needed += 1
                if ventilation["status"] == "urgent":
                    lvl_urgent += 1
                ventilation_alerts.append({
                    "room_id": rid,
                    "room_name": rname,
                    "level_id": lvl_id,
                    "level_short": lvl_short,
                    "status": ventilation["status"],
                    "duration_min": ventilation["duration_min"],
                    "humidity": room_hum,
                    "temperature": room_temp,
                    "window_open": window_open,
                    "label": ventilation["label"],
                })

            rooms_meta[rid] = {
                "id": rid,
                "name": rname,
                "plan_label": room.get("plan_label") or rname,
                "level": lvl_id,
                "level_short": lvl_short,
                "area": rarea,
                "area_note": room.get("area_note"),
                "kind": rkind,
                "color": room.get("color") or "#6B7A90",
                "current_temperature": room_temp,
                "target_temperature": room_target,
                "humidity": room_hum,
                "is_heating": is_heating,
                "window_open": window_open,
                "ventilation": ventilation,
                "lights_on": lights_on,
                "lights_total": lights_total,
                "active_count": active_count,
                "device_ids": [d["id"] for d in rdevs],
            }

        floors_meta.append({
            "id": lvl_id,
            "name": lvl_name,
            "short": lvl_short,
            "avg_temp": round(sum(lvl_temps) / len(lvl_temps), 1) if lvl_temps else None,
            "avg_humidity": round(sum(lvl_hums) / len(lvl_hums), 0) if lvl_hums else None,
            "lights_on": lvl_lights_on,
            "lights_total": lvl_lights_total,
            "active_devices": lvl_active_devs,
            "device_count": lvl_dev_count,
            "ventilation_needed": lvl_vent_needed,
            "urgent_count": lvl_urgent,
        })

    prio = {"urgent": 0, "recommended": 1, "airing": 2}
    ventilation_alerts.sort(key=lambda a: (prio.get(a["status"], 9), -(a["humidity"] or 0), a["room_name"]))

    return {
        "ok": True,
        "demo_mode": demo_mode,
        "updated_at": datetime.datetime.now().strftime("%H:%M:%S"),
        "outdoor": outdoor,
        "plan": plan,
        "floors_meta": floors_meta,
        "rooms": rooms_meta,
        "devices": assigned_devices,
        "ventilation_alerts": ventilation_alerts,
        "summary": {
            "avg_temp": round(sum(all_temps) / len(all_temps), 1) if all_temps else None,
            "avg_humidity": round(sum(all_hums) / len(all_hums), 0) if all_hums else None,
            "lights_on": total_lights_on,
            "lights_total": total_lights_total,
            "active_devices": total_active_devs,
            "assigned_total": len(assigned_devices),
            "heating_active": total_heating_active,
            "open_windows": total_open_windows,
            "ventilation_needed": len(ventilation_alerts),
            "urgent_count": sum(1 for a in ventilation_alerts if a["status"] == "urgent"),
            "solar_power_str": solar_power_str,
            "battery_soc_str": battery_soc_str,
        },
    }, None


def _execute_mobile_control(ha_service, body):
    """Validiert und führt Steuerbefehle für alle erlaubten HA-Domänen aus."""
    if not isinstance(body, dict):
        return {"success": False, "error": "Ungültiger JSON-Body"}, 400

    domain = str(body.get("domain") or "").strip().lower()
    action = str(body.get("action") or "").strip().lower()
    if domain not in _CONTROL_ALLOWLIST:
        return {"success": False, "error": f"Nicht erlaubte Domäne: {domain}"}, 400
    if action not in _CONTROL_ALLOWLIST[domain]:
        return {"success": False, "error": f"Nicht erlaubte Aktion '{action}' für {domain}"}, 400

    raw_ids = body.get("entity_ids")
    single_id = body.get("entity_id")
    if isinstance(single_id, str) and single_id.strip():
        raw_ids = [single_id.strip()]
    if not isinstance(raw_ids, list) or not raw_ids:
        return {"success": False, "error": "entity_id oder entity_ids erforderlich"}, 400

    prefix = domain + "."
    entity_ids = [str(e).strip() for e in raw_ids if isinstance(e, str) and str(e).strip()]
    if not entity_ids or any(not e.startswith(prefix) for e in entity_ids):
        return {"success": False, "error": f"Alle entity_ids müssen mit '{prefix}' beginnen"}, 400

    # Batch-Steuerung nur für Licht/Schalter sinnvoll zulassen
    if len(entity_ids) > 1 and domain not in ("light", "switch"):
        return {"success": False, "error": f"Mehrfachsteuerung nicht unterstützt für {domain}"}, 400

    svc_data = {"entity_id": entity_ids if len(entity_ids) > 1 else entity_ids[0]}
    target_temp = None
    hvac_mode = None
    brightness_pct = None
    ct_kelvin = None
    rgb_color = None
    cover_pos = None
    fan_pct = None
    vol_level = None
    muted = None

    if domain == "light":
        if "brightness_pct" in body and body["brightness_pct"] is not None:
            brightness_pct = _safe_int(body["brightness_pct"], 0, 100)
            if brightness_pct is None:
                return {"success": False, "error": "brightness_pct muss numerisch sein"}, 400
        if "color_temp_kelvin" in body and body["color_temp_kelvin"] is not None:
            ct_kelvin = _safe_int(body["color_temp_kelvin"], 1500, 9000)
            if ct_kelvin is None:
                return {"success": False, "error": "color_temp_kelvin muss numerisch sein"}, 400
        if "rgb_color" in body and body["rgb_color"] is not None:
            raw_rgb = body["rgb_color"]
            if not isinstance(raw_rgb, (list, tuple)) or len(raw_rgb) != 3:
                return {"success": False, "error": "rgb_color muss [r, g, b] sein"}, 400
            rgb_color = [_safe_int(c, 0, 255) for c in raw_rgb]
            if any(c is None for c in rgb_color):
                return {"success": False, "error": "rgb_color Werte müssen 0..255 sein"}, 400

        if action == "turn_off" or (brightness_pct is not None and brightness_pct <= 0):
            action = "turn_off"
        elif brightness_pct is not None or ct_kelvin is not None or rgb_color is not None:
            action = "turn_on"
            if brightness_pct is not None:
                svc_data["brightness_pct"] = brightness_pct
            if ct_kelvin is not None:
                svc_data["color_temp_kelvin"] = ct_kelvin
            if rgb_color is not None:
                svc_data["rgb_color"] = rgb_color

    elif domain == "climate":
        if action == "set_temperature":
            raw_t = _to_float(body.get("temperature"))
            if raw_t is None:
                return {"success": False, "error": "temperature muss numerisch sein"}, 400
            target_temp = round(raw_t * 2.0) / 2.0
            if target_temp < 5.0 or target_temp > 30.0:
                return {"success": False, "error": "temperature außerhalb 5..30 °C"}, 400
            svc_data["temperature"] = float(target_temp)
        elif action == "set_hvac_mode":
            hvac_mode = str(body.get("hvac_mode") or "").strip().lower()
            if hvac_mode not in _ALLOWED_HVAC_MODES:
                return {"success": False, "error": f"Ungültiger hvac_mode: {hvac_mode}"}, 400
            svc_data["hvac_mode"] = hvac_mode

    elif domain == "cover" and action == "set_cover_position":
        cover_pos = _safe_int(body.get("position"), 0, 100)
        if cover_pos is None:
            return {"success": False, "error": "position muss 0..100 sein"}, 400
        svc_data["position"] = cover_pos

    elif domain == "fan" and action == "set_percentage":
        fan_pct = _safe_int(body.get("percentage"), 0, 100)
        if fan_pct is None:
            return {"success": False, "error": "percentage muss 0..100 sein"}, 400
        svc_data["percentage"] = fan_pct

    elif domain == "media_player":
        if action == "volume_set":
            v = _to_float(body.get("volume_level"))
            if v is None:
                return {"success": False, "error": "volume_level muss 0.0..1.0 sein"}, 400
            vol_level = max(0.0, min(1.0, v))
            svc_data["volume_level"] = vol_level
        elif action == "volume_mute":
            if not isinstance(body.get("is_volume_muted"), bool):
                return {"success": False, "error": "is_volume_muted muss bool sein"}, 400
            muted = body["is_volume_muted"]
            svc_data["is_volume_muted"] = muted

    ha_configured = bool(ha_service and ha_service.get_config(safe=True).get("configured"))
    if not ha_configured:
        # Demo-Modus aktualisieren
        if domain == "light":
            with _DEMO_LOCK:
                for eid in entity_ids:
                    entry = _DEMO_STATE["lights"].setdefault(eid, {"on": False, "brightness_pct": 100, "has_brightness": True})
                    if action == "turn_off":
                        entry["on"] = False
                    elif action == "turn_on":
                        entry["on"] = True
                        if brightness_pct is not None:
                            entry["brightness_pct"] = brightness_pct
                        if ct_kelvin is not None:
                            entry["color_temp_kelvin"] = ct_kelvin
                        if rgb_color is not None:
                            entry["rgb_color"] = rgb_color
                    else:
                        entry["on"] = not entry["on"]
        elif domain == "climate":
            with _DEMO_LOCK:
                eid = entity_ids[0]
                st = _DEMO_STATE["thermostats"].setdefault(eid, {"current": 20.0, "target": 20.0, "state": "idle", "hvac_action": "idle"})
                if action == "set_temperature":
                    st["target"] = target_temp
                    is_heat = target_temp > st["current"] + 0.05 and st["state"] != "off"
                    st["state"] = "heat" if is_heat else ("off" if st["state"] == "off" else "idle")
                    st["hvac_action"] = "heating" if is_heat else "idle"
                elif action == "set_hvac_mode":
                    st["state"] = hvac_mode
                    if hvac_mode == "off":
                        st["hvac_action"] = "off"
                    else:
                        st["hvac_action"] = "heating" if st["target"] > st["current"] + 0.05 else "idle"
        else:
            with _DEMO_EXTRA_LOCK:
                bucket = _DEMO_EXTRA_STATE.setdefault(domain, {})
                for eid in entity_ids:
                    cur = bucket.setdefault(eid, {})
                    if domain == "switch":
                        cur["on"] = (action == "turn_on") if action != "toggle" else not cur.get("on", False)
                    elif domain == "cover":
                        if action == "open_cover":
                            cur.update({"state": "open", "position": 100})
                        elif action == "close_cover":
                            cur.update({"state": "closed", "position": 0})
                        elif action == "set_cover_position":
                            cur.update({"state": "open" if cover_pos > 0 else "closed", "position": cover_pos})
                        else:
                            cur["state"] = "stopped"
                    elif domain == "fan":
                        if action == "set_percentage":
                            cur.update({"on": fan_pct > 0, "percentage": fan_pct})
                        else:
                            cur["on"] = (action == "turn_on") if action != "toggle" else not cur.get("on", False)
                    elif domain == "lock":
                        cur["locked"] = action == "lock"
                    elif domain == "media_player":
                        if action == "volume_set":
                            cur["volume_level"] = vol_level
                        elif action == "volume_mute":
                            cur["is_volume_muted"] = muted
                        elif action == "media_play_pause":
                            cur["state"] = "paused" if cur.get("state") == "playing" else "playing"
                        elif action in ("turn_on", "turn_off"):
                            cur["state"] = "on" if action == "turn_on" else "off"
                    elif domain == "vacuum":
                        if action == "start":
                            cur["state"] = "cleaning"
                        elif action == "pause":
                            cur["state"] = "paused"
                        elif action == "return_to_base":
                            cur["state"] = "returning"
                        elif action == "stop":
                            cur["state"] = "idle"
        return {"success": True, "demo_mode": True, "domain": domain, "action": action, "entity_ids": entity_ids}, 200

    # Live HA Min/Max Check für Thermostate
    if domain == "climate" and action == "set_temperature":
        st_resp, st_code = ha_service._make_request(f"/api/states/{entity_ids[0]}", method="GET")
        if st_code != 200 or not isinstance(st_resp, dict):
            return {"success": False, "error": f"Thermostat {entity_ids[0]} nicht gefunden"}, 404
        attrs = st_resp.get("attributes") or {}
        min_t = _to_float(attrs.get("min_temp")) or 5.0
        max_t = _to_float(attrs.get("max_temp")) or 30.0
        if target_temp < min_t or target_temp > max_t:
            return {"success": False, "error": f"Temperatur außerhalb {min_t}..{max_t} °C"}, 400

    res = ha_service.call_service(domain, action, svc_data)
    if not isinstance(res, dict) or not res.get("success"):
        err_msg = res.get("error", "Home Assistant Service-Fehler") if isinstance(res, dict) else "Service-Fehler"
        return {"success": False, "error": err_msg}, 502

    return {
        "success": True,
        "demo_mode": False,
        "domain": domain,
        "action": action,
        "entity_ids": entity_ids,
    }, 200


def register_mobile_routes(
    app,
    ha_service,
    is_section_authorized,
    is_dashboard_authenticated,
    get_current_user,
    asset_version="16",
):
    """Registriert die PWA-Routen und APIs für /mobile."""

    def _is_mobile_authorized():
        if not callable(is_section_authorized):
            return True
        return (
            is_section_authorized("house")
            or is_section_authorized("system")
            or is_section_authorized("heating")
            or is_section_authorized("homeassistant")
        )

    @app.route("/mobile", methods=["GET"])
    @app.route("/mobile/", methods=["GET"])
    def mobile_app_page():
        if callable(is_dashboard_authenticated) and not is_dashboard_authenticated():
            return redirect("/login?return_to=%2Fmobile")
        if not _is_mobile_authorized():
            return Response(
                "Zugriff verweigert: Keine Berechtigung für die Smart-Home-Ansicht.",
                status=403,
                mimetype="text/plain",
            )
        user = get_current_user() if callable(get_current_user) else None
        user_payload = {
            "username": user.get("username", "") if user else "",
            "display_name": user.get("display_name", "") if user else "",
        }
        return render_template(
            "mobile_app.html",
            asset_version=asset_version,
            user_json=json.dumps(user_payload),
        )

    @app.route("/mobile/manifest.webmanifest", methods=["GET"])
    def mobile_manifest():
        manifest = {
            "id": "/mobile",
            "name": "DragonHouse Smart Home",
            "short_name": "DragonHouse",
            "description": "Etagenpläne, Raumklima und direkte Steuerung aller Home-Assistant-Geräte.",
            "start_url": "/mobile",
            "scope": "/mobile",
            "display": "standalone",
            "display_override": ["standalone", "minimal-ui"],
            "orientation": "any",
            "background_color": "#080d16",
            "theme_color": "#0b1220",
            "lang": "de",
            "categories": ["utilities", "lifestyle"],
            "icons": [
                {
                    "src": "/static/icons/mobile-icon-192.png",
                    "sizes": "192x192",
                    "type": "image/png",
                    "purpose": "any",
                },
                {
                    "src": "/static/icons/mobile-icon-512.png",
                    "sizes": "512x512",
                    "type": "image/png",
                    "purpose": "any",
                },
                {
                    "src": "/static/icons/mobile-icon-maskable-512.png",
                    "sizes": "512x512",
                    "type": "image/png",
                    "purpose": "maskable",
                },
            ],
        }
        resp = Response(
            json.dumps(manifest, ensure_ascii=False, indent=2),
            status=200,
            mimetype="application/manifest+json",
        )
        resp.headers["Cache-Control"] = "public, max-age=3600"
        return resp

    @app.route("/mobile/sw.js", methods=["GET"])
    def mobile_service_worker():
        resp = send_from_directory(_STATIC_JS_DIR, "mobile_sw.js", mimetype="application/javascript")
        resp.headers["Service-Worker-Allowed"] = "/mobile"
        resp.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
        return resp

    @app.route("/api/mobile/state", methods=["GET"])
    def api_mobile_state():
        if callable(is_dashboard_authenticated) and not is_dashboard_authenticated():
            return jsonify({"ok": False, "error": "Unauthorized"}), 401
        if not _is_mobile_authorized():
            return jsonify({"ok": False, "error": "LCARS Zugriff verweigert"}), 403
        try:
            payload, err = build_mobile_state(ha_service)
            if err is not None:
                return jsonify({"ok": False, "error": f"Home Assistant Fehler: {err}"}), 502
            return jsonify(payload)
        except Exception as exc:
            return jsonify({"ok": False, "error": str(exc)}), 500

    @app.route("/api/mobile/control", methods=["POST"])
    def api_mobile_control():
        if callable(is_dashboard_authenticated) and not is_dashboard_authenticated():
            return jsonify({"success": False, "error": "Unauthorized"}), 401
        if not _is_mobile_authorized():
            return jsonify({"success": False, "error": "LCARS Zugriff verweigert"}), 403
        payload, code = _execute_mobile_control(ha_service, request.get_json(silent=True))
        return jsonify(payload), code
