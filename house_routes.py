#!/usr/bin/env python3
"""
LCARS Haus-Routen (2D-Grundrisskarte, Geräte-Gruppierung aus Home Assistant,
Raum-Zuordnung und Marker-Positionierung).
"""

import datetime
import json
import math
import os
import re
import tempfile
import threading
from flask import jsonify, request

_BASE_DIR = os.path.dirname(os.path.abspath(__file__))
FLOORPLAN_PATH = os.path.join(_BASE_DIR, "data", "floorplan.json")
STATE_PATH = os.path.join(_BASE_DIR, "data", "house_map_state.json")

_STATE_LOCK = threading.RLock()

EXCLUDED_DOMAINS = {
    "automation",
    "button",
    "event",
    "number",
    "select",
    "update",
    "time",
    "image",
    "remote",
    "tts",
    "conversation",
    "zone",
    "person",
    "sun",
    "weather",
    "todo",
    "device_tracker",
    "script",
    "scene",
    "context",
}

# Konfigurations-Schalter (keine eigenständigen Geräte/Marker im Grundriss)
NON_DEVICE_ENTITY_PREFIXES = (
    "switch.christophs_energiespeicher_",
    "switch.christoph_baake_de_",
    "switch.roborock_s5_max_",
)

PRIMARY_DOMAINS = {
    "light",
    "switch",
    "climate",
    "media_player",
    "vacuum",
    "cover",
    "fan",
    "lock",
}

PRIMARY_BINARY_CLASSES = {
    "occupancy",
    "door",
    "window",
    "motion",
    "moisture",
    "opening",
    "smoke",
    "gas",
    "carbon_monoxide",
    "presence",
}

PRIMARY_SENSOR_CLASSES = {
    "temperature",
    "humidity",
}

KIND_PRIORITY = {
    "climate": 0,
    "light": 1,
    "switch": 2,
    "vacuum": 3,
    "media_player": 4,
    "binary_sensor": 5,
    "sensor": 6,
    "cover": 7,
    "fan": 8,
    "lock": 9,
}

KIND_ICONS = {
    "climate": "🌡️",
    "light": "💡",
    "switch": "🔌",
    "vacuum": "🤖",
    "media_player": "📺",
    "binary_sensor": "👁️",
    "sensor": "🌡️",
    "cover": "🪟",
    "fan": "💨",
    "lock": "🔒",
    "solar": "☀️",
}

_SUFFIX_PATTERNS = [
    re.compile(r"_identifizieren(?:_\d+)?$"),
    re.compile(r"_ein_level(?:_\d+)?$"),
    re.compile(r"_wiedereinschaltverhalten(?:_\d+)?$"),
    re.compile(r"_taste(?:_\d+)?$"),
    re.compile(r"_belegung(?:_\d+)?$"),
    re.compile(r"_batteriespannung$"),
    re.compile(r"_batterietyp$"),
    re.compile(r"_batterie$"),
    re.compile(r"_temperatur(?:e)?(?:_\d+)?$"),
    re.compile(r"_luftfeuchtigkeit(?:_\d+)?$"),
    re.compile(r"_luftfeuchte(?:_\d+)?$"),
    re.compile(r"_humidity(?:_\d+)?$"),
    re.compile(r"_ein_aus_ubergangszeit$"),
    re.compile(r"_einschalthelligkeit$"),
    re.compile(r"_einschaltstromstarke$"),
    re.compile(r"_start_farbtemperatur$"),
    re.compile(r"_startverhalten$"),
]

_LICHT_DUP_RE = re.compile(r"^(licht_\d+)(?:_\d+)+$")
_TRAILING_NUM_RE = re.compile(r"_\d+$")

SOLAR_ENTITY_SPECS = [
    ("pv_power", "PV"),
    ("battery_soc", "AKKU"),
    ("battery_power", "AKKU-LEISTUNG"),
    ("house_load", "HAUSLAST"),
    ("grid_import", "NETZ"),
    ("yield_total", "ERTRAG GESAMT"),
]


def _to_float(value):
    if value is None or isinstance(value, bool):
        return None
    try:
        num = float(value)
        if math.isnan(num) or math.isinf(num):
            return None
        return num
    except (ValueError, TypeError):
        return None


def _round_grid_005(value):
    return round(round(float(value) * 20.0) / 20.0, 2)


def _normalize_stem(entity_id):
    if not entity_id or "." not in entity_id:
        return ""
    local = entity_id.split(".", 1)[1].strip().lower()
    if not local:
        return ""

    # Mehrere baugleiche TIMMERFLOTTE-Sensoren erzeugt HA mit Entity-Suffixen
    # (_2, _3, ...). Diese Nummer gehört zur Geräteidentität und darf nicht
    # als Duplikat-Suffix entfernt werden, sonst fallen alle Sensoren auf ein
    # einziges Gerät zusammen.
    _timmer_num = ""
    if local.startswith("timmerflotte_temp_hmd_sensor"):
        m = _TRAILING_NUM_RE.search(local)
        if m:
            _timmer_num = m.group(0)

    changed = True
    while changed:
        changed = False
        for pat in _SUFFIX_PATTERNS:
            new_local = pat.sub("", local)
            if new_local and new_local != local:
                local = new_local
                changed = True

    if local.startswith("timmerflotte_temp_hmd_sensor"):
        return "timmerflotte_temp_hmd_sensor" + _timmer_num

    if local.startswith("sensor_"):
        return local

    if local.startswith("licht_"):
        return _LICHT_DUP_RE.sub(r"\1", local)

    while True:
        new_local = _TRAILING_NUM_RE.sub("", local)
        if new_local and new_local != local:
            local = new_local
        else:
            break

    return local


def _load_floorplan():
    with open(FLOORPLAN_PATH, "r", encoding="utf-8") as f:
        data = json.load(f)
    if not isinstance(data, dict):
        raise ValueError("floorplan.json ist kein JSON-Objekt")
    return data


def _poly_bbox(polygon):
    xs = [float(p[0]) for p in polygon]
    ys = [float(p[1]) for p in polygon]
    x0, x1 = min(xs), max(xs)
    y0, y1 = min(ys), max(ys)
    return [round(x0, 3), round(y0, 3), round(x1 - x0, 3), round(y1 - y0, 3)]


def _dist_point_to_segment(px, py, ax, ay, bx, by):
    dx = bx - ax
    dy = by - ay
    l2 = dx * dx + dy * dy
    if l2 <= 1e-12:
        return math.hypot(px - ax, py - ay)
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / l2))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def _dist_point_to_poly_edges(px, py, polygon):
    best = float("inf")
    n = len(polygon)
    for i in range(n):
        ax, ay = float(polygon[i][0]), float(polygon[i][1])
        bx, by = float(polygon[(i + 1) % n][0]), float(polygon[(i + 1) % n][1])
        d = _dist_point_to_segment(px, py, ax, ay, bx, by)
        if d < best:
            best = d
    return best


def _point_in_polygon(px, py, polygon, eps=1e-6):
    if not polygon or len(polygon) < 3:
        return False
    if _dist_point_to_poly_edges(px, py, polygon) <= eps:
        return True
    inside = False
    n = len(polygon)
    for i in range(n):
        x1, y1 = float(polygon[i][0]), float(polygon[i][1])
        x2, y2 = float(polygon[(i + 1) % n][0]), float(polygon[(i + 1) % n][1])
        if (y1 > py) != (y2 > py):
            x_int = x1 + (py - y1) * (x2 - x1) / (y2 - y1)
            if px < x_int:
                inside = not inside
    return inside


def _poly_centroid(polygon, bbox=None):
    n = len(polygon)
    if n < 3:
        if bbox:
            return float(bbox[0]) + float(bbox[2]) * 0.5, float(bbox[1]) + float(bbox[3]) * 0.5
        return 0.0, 0.0
    a2 = 0.0
    cx = 0.0
    cy = 0.0
    for i in range(n):
        x1, y1 = float(polygon[i][0]), float(polygon[i][1])
        x2, y2 = float(polygon[(i + 1) % n][0]), float(polygon[(i + 1) % n][1])
        cr = x1 * y2 - x2 * y1
        a2 += cr
        cx += (x1 + x2) * cr
        cy += (y1 + y2) * cr
    if abs(a2) > 1e-9:
        cx /= 3.0 * a2
        cy /= 3.0 * a2
    else:
        cx = sum(float(p[0]) for p in polygon) / n
        cy = sum(float(p[1]) for p in polygon) / n
    if _point_in_polygon(cx, cy, polygon):
        return cx, cy
    # Fallback für stark konkave Polygone: bestes inneres Raster-Sample
    bb = bbox or _poly_bbox(polygon)
    bx, by, bw, bh = [float(v) for v in bb]
    best_pt = (bx + bw * 0.5, by + bh * 0.5)
    best_d = -1.0
    for ix in range(1, 10):
        for iy in range(1, 10):
            sx = bx + bw * (ix / 10.0)
            sy = by + bh * (iy / 10.0)
            if _point_in_polygon(sx, sy, polygon):
                d = _dist_point_to_poly_edges(sx, sy, polygon)
                if d > best_d:
                    best_d = d
                    best_pt = (sx, sy)
    return best_pt


def _pull_point_into_polygon(px, py, polygon, bbox, margin=0.10):
    """Sucht per binärer Suche entlang der Strecke Schwerpunkt -> Punkt den letzten Punkt innerhalb des Polygons (mit Randabstand)."""
    cx, cy = _poly_centroid(polygon, bbox)
    c_dist = _dist_point_to_poly_edges(cx, cy, polygon)
    eff_margin = min(margin, max(0.01, c_dist * 0.5))

    def _ok(tx, ty):
        return _point_in_polygon(tx, ty, polygon) and _dist_point_to_poly_edges(tx, ty, polygon) >= eff_margin

    if _ok(px, py):
        return px, py

    lo, hi = 0.0, 1.0
    for _ in range(28):
        mid = (lo + hi) * 0.5
        tx = cx + (px - cx) * mid
        ty = cy + (py - cy) * mid
        if _ok(tx, ty):
            lo = mid
        else:
            hi = mid
    return cx + (px - cx) * lo, cy + (py - cy) * lo


def _extract_rooms_index(plan):
    rooms_list = []
    rooms_by_id = {}
    level_order = {}
    levels = plan.get("levels") or []
    for lvl_idx, lvl in enumerate(levels):
        if not isinstance(lvl, dict):
            continue
        lvl_id = str(lvl.get("id") or "").strip()
        if not lvl_id:
            continue
        level_order[lvl_id] = lvl_idx
        for room in lvl.get("rooms") or []:
            if not isinstance(room, dict):
                continue
            rid = str(room.get("id") or "").strip()
            if not rid:
                continue
            polygon = room.get("polygon")
            bbox = room.get("bbox")
            if not isinstance(polygon, list) or len(polygon) < 3:
                rect = room.get("rect") or [0, 0, 1, 1]
                rx, ry, rw, rh = [float(v) for v in rect]
                polygon = [[rx, ry], [rx + rw, ry], [rx + rw, ry + rh], [rx, ry + rh]]
                bbox = [rx, ry, rw, rh]
            elif not isinstance(bbox, list) or len(bbox) != 4:
                bbox = _poly_bbox(polygon)

            entry = {
                "id": rid,
                "name": room.get("name") or rid,
                "plan_label": room.get("plan_label") or room.get("name") or rid,
                "level": lvl_id,
                "polygon": polygon,
                "bbox": bbox,
                "area": room.get("area"),
                "kind": room.get("kind") or "room",
                "assignable": bool(room.get("assignable", False)),
                "color": room.get("color") or "#6B7A90",
            }
            if room.get("area_note"):
                entry["area_note"] = room.get("area_note")
            rooms_list.append(entry)
            rooms_by_id[rid] = entry
    return rooms_list, rooms_by_id, level_order


def _load_state():
    with _STATE_LOCK:
        if not os.path.exists(STATE_PATH):
            return {"version": 1, "devices": {}}
        try:
            with open(STATE_PATH, "r", encoding="utf-8") as f:
                data = json.load(f)
            if not isinstance(data, dict):
                return {"version": 1, "devices": {}}
            if not isinstance(data.get("devices"), dict):
                data["devices"] = {}
            data.setdefault("version", 1)
            return data
        except Exception:
            return {"version": 1, "devices": {}}


def _save_state_atomic(state):
    with _STATE_LOCK:
        parent = os.path.dirname(STATE_PATH)
        os.makedirs(parent, exist_ok=True)
        payload = json.dumps(state, indent=2, ensure_ascii=False) + "\n"
        fd, tmp_path = tempfile.mkstemp(prefix=".house_map_state_", suffix=".tmp", dir=parent)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                f.write(payload)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp_path, STATE_PATH)
        except Exception:
            try:
                if os.path.exists(tmp_path):
                    os.unlink(tmp_path)
            except Exception:
                pass
            raise


def _is_domain_excluded(domain):
    return domain in EXCLUDED_DOMAINS or domain.startswith("input_")


def _format_num(val, decimals=1):
    if decimals == 0:
        return str(int(round(val)))
    return f"{val:.{decimals}f}"


def _build_entity_values(item):
    eid = str(item.get("entity_id") or "")
    dom = eid.split(".", 1)[0]
    state_raw = str(item.get("state") or "")
    state_low = state_raw.strip().lower()
    attrs = item.get("attributes") if isinstance(item.get("attributes"), dict) else {}
    dc = str(attrs.get("device_class") or "").strip().lower()
    unit = str(attrs.get("unit_of_measurement") or "").strip()

    is_unavail = state_low in ("unavailable", "unknown", "")

    if dom == "light":
        if is_unavail:
            return [{"entity_id": eid, "label": "LICHT", "value": "N/A", "unit": "", "active": False}], "N/A"
        is_on = state_low == "on"
        val_txt = "AN" if is_on else "AUS"
        return [{"entity_id": eid, "label": "LICHT", "value": val_txt, "unit": "", "active": is_on}], val_txt

    if dom == "switch":
        if is_unavail:
            return [{"entity_id": eid, "label": "SCHALTER", "value": "N/A", "unit": "", "active": False}], "N/A"
        is_on = state_low == "on"
        val_txt = "AN" if is_on else "AUS"
        return [{"entity_id": eid, "label": "SCHALTER", "value": val_txt, "unit": "", "active": is_on}], val_txt

    if dom == "climate":
        cur = _to_float(attrs.get("current_temperature"))
        tgt = _to_float(attrs.get("temperature"))
        hvac_action = str(attrs.get("hvac_action") or "").strip().lower()
        is_heating = (
            hvac_action == "heating"
            or (state_low == "heat" and cur is not None and tgt is not None and tgt > cur)
        )
        vals = []
        if cur is not None:
            vals.append({
                "entity_id": eid,
                "label": "IST",
                "value": _format_num(cur, 1),
                "unit": "°C",
                "active": is_heating,
            })
        if tgt is not None:
            vals.append({
                "entity_id": eid,
                "label": "SOLL",
                "value": _format_num(tgt, 1),
                "unit": "°C",
                "active": False,
            })
        if not vals:
            st_disp = "N/A" if is_unavail else state_raw.upper()
            vals.append({"entity_id": eid, "label": "HEIZUNG", "value": st_disp, "unit": "", "active": False})
            return vals, st_disp
        state_txt = f"{_format_num(cur, 1)} °C" if cur is not None else f"SOLL {_format_num(tgt, 1)} °C"
        return vals, state_txt

    if dom == "sensor":
        lbl = "TEMP" if dc == "temperature" else ("FEUCHTE" if dc == "humidity" else "WERT")
        num = _to_float(state_raw)
        if num is not None:
            val_txt = _format_num(num, 1)
            st_txt = f"{val_txt} {unit}".strip()
        else:
            val_txt = "N/A" if is_unavail else state_raw
            st_txt = val_txt
            unit = "" if is_unavail else unit
        return [{"entity_id": eid, "label": lbl, "value": val_txt, "unit": unit, "active": False}], st_txt

    if dom == "binary_sensor":
        lbl_map = {
            "occupancy": "BELEGUNG",
            "door": "TÜR",
            "window": "FENSTER",
            "motion": "BEWEGUNG",
            "moisture": "FEUCHTE",
            "opening": "ÖFFNUNG",
            "smoke": "RAUCH",
            "gas": "GAS",
            "carbon_monoxide": "CO",
            "presence": "PRÄSENZ",
        }
        lbl = lbl_map.get(dc, "STATUS")
        if is_unavail:
            return [{"entity_id": eid, "label": lbl, "value": "N/A", "unit": "", "active": False}], "N/A"
        is_on = state_low == "on"
        val_txt = "AN" if is_on else "AUS"
        return [{"entity_id": eid, "label": lbl, "value": val_txt, "unit": "", "active": is_on}], val_txt

    if dom == "media_player":
        mp_map = {
            "playing": ("SPIELT", True),
            "on": ("AN", True),
            "off": ("AUS", False),
            "idle": ("BEREIT", False),
            "paused": ("PAUSE", False),
            "standby": ("STANDBY", False),
            "buffering": ("LÄDT", True),
        }
        if is_unavail:
            val_txt, active = "N/A", False
        elif state_low in mp_map:
            val_txt, active = mp_map[state_low]
        else:
            val_txt, active = state_raw.upper(), False
        return [{"entity_id": eid, "label": "MEDIA", "value": val_txt, "unit": "", "active": active}], val_txt

    if dom == "vacuum":
        vac_map = {
            "docked": ("GELADEN", False),
            "cleaning": ("REINIGT", True),
            "returning": ("KEHRT ZURÜCK", True),
            "paused": ("PAUSE", False),
            "idle": ("BEREIT", False),
            "error": ("FEHLER", False),
        }
        if is_unavail:
            val_txt, active = "N/A", False
        elif state_low in vac_map:
            val_txt, active = vac_map[state_low]
        else:
            val_txt, active = state_raw.upper(), False
        return [{"entity_id": eid, "label": "SAUGER", "value": val_txt, "unit": "", "active": active}], val_txt

    if dom == "cover":
        if is_unavail:
            val_txt, active = "N/A", False
        elif state_low in ("open", "opening"):
            val_txt, active = "OFFEN", True
        elif state_low in ("closed", "closing"):
            val_txt, active = "ZU", False
        else:
            val_txt, active = state_raw.upper(), False
        return [{"entity_id": eid, "label": "ROLLO", "value": val_txt, "unit": "", "active": active}], val_txt

    if dom == "fan":
        if is_unavail:
            val_txt, active = "N/A", False
        else:
            active = state_low == "on"
            val_txt = "AN" if active else "AUS"
        return [{"entity_id": eid, "label": "LÜFTER", "value": val_txt, "unit": "", "active": active}], val_txt

    if dom == "lock":
        if is_unavail:
            val_txt, active = "N/A", False
        elif state_low == "unlocked":
            val_txt, active = "OFFEN", True
        elif state_low == "locked":
            val_txt, active = "ZU", False
        else:
            val_txt, active = state_raw.upper(), False
        return [{"entity_id": eid, "label": "SCHLOSS", "value": val_txt, "unit": "", "active": active}], val_txt

    return [], state_raw


def _group_ha_states(states, plan):
    """Gruppiert HA-Entities deterministisch in Geräte inkl. Solar-Sondermarker."""
    states_by_id = {}
    groups = {}

    for item in states:
        if not isinstance(item, dict):
            continue
        eid = str(item.get("entity_id") or "").strip()
        if "." not in eid:
            continue
        states_by_id[eid] = item
        dom = eid.split(".", 1)[0].lower()
        if _is_domain_excluded(dom):
            continue
        if eid.startswith(NON_DEVICE_ENTITY_PREFIXES):
            continue

        attrs = item.get("attributes") if isinstance(item.get("attributes"), dict) else {}
        dc = str(attrs.get("device_class") or "").strip().lower()

        is_primary = False
        is_companion_battery = False

        if dom in PRIMARY_DOMAINS:
            is_primary = True
        elif dom == "binary_sensor":
            if dc in PRIMARY_BINARY_CLASSES:
                is_primary = True
            else:
                continue
        elif dom == "sensor":
            if dc in PRIMARY_SENSOR_CLASSES:
                is_primary = True
            elif dc == "battery":
                is_companion_battery = True
            else:
                continue
        else:
            continue

        stem = _normalize_stem(eid)
        if not stem:
            continue

        grp = groups.setdefault(stem, {"primaries": [], "batteries": []})
        if is_primary:
            grp["primaries"].append(item)
        elif is_companion_battery:
            grp["batteries"].append(item)

    devices = []

    for stem, grp in groups.items():
        primaries = grp["primaries"]
        if not primaries:
            continue

        available_primaries = [
            p for p in primaries
            if str(p.get("state") or "").strip().lower() not in ("unavailable", "unknown")
        ]
        if available_primaries:
            primaries = available_primaries
        elif len(primaries) > 1:
            # Alle Primaries unavailable/unknown: den aussagekräftigsten behalten
            primaries.sort(key=lambda p: (
                KIND_PRIORITY.get(str(p.get("entity_id", "")).split(".", 1)[0], 99),
                0 if (isinstance(p.get("attributes"), dict) and str(p["attributes"].get("friendly_name") or "").strip()) else 1,
                str(p.get("entity_id") or ""),
            ))
            primaries = [primaries[0]]

        primaries.sort(key=lambda p: (
            KIND_PRIORITY.get(str(p.get("entity_id", "")).split(".", 1)[0], 99),
            0 if (isinstance(p.get("attributes"), dict) and str(p["attributes"].get("friendly_name") or "").strip()) else 1,
            str(p.get("entity_id") or ""),
        ))

        top = primaries[0]
        top_eid = str(top.get("entity_id") or "")
        kind = top_eid.split(".", 1)[0].lower()
        top_attrs = top.get("attributes") if isinstance(top.get("attributes"), dict) else {}
        top_dc = str(top_attrs.get("device_class") or "").strip().lower()

        raw_name = str(top_attrs.get("friendly_name") or "").strip()
        if kind == "binary_sensor" and raw_name.endswith(" Belegung"):
            raw_name = raw_name[:-len(" Belegung")].strip()
        name = raw_name if raw_name else stem.replace("_", " ").strip().title()

        if kind == "sensor":
            icon = "💧" if top_dc == "humidity" else "🌡️"
        else:
            icon = KIND_ICONS.get(kind, "⚙️")

        values = []
        state_text = ""
        has_climate = any(str(p.get("entity_id") or "").startswith("climate.") for p in primaries)

        for idx, p in enumerate(primaries):
            p_eid = str(p.get("entity_id") or "")
            p_dom = p_eid.split(".", 1)[0].lower()
            p_attrs = p.get("attributes") if isinstance(p.get("attributes"), dict) else {}
            p_dc = str(p_attrs.get("device_class") or "").strip().lower()
            # Wenn ein Thermostat schon IST-Temperatur liefert, redundanten Temperatursensor desselben Stems trotzdem anzeigen?
            # Nur wenn kein identischer Temperaturwert direkt doppelt entsteht — wir zeigen alle Primaries an,
            # damit auch Zusatzsensoren (z.B. Schlafzimmer 2. Temp-Sensor / Luftfeuchtigkeit) sichtbar bleiben.
            p_vals, p_state_txt = _build_entity_values(p)
            if idx == 0:
                state_text = p_state_txt
            # Vermeide exakt doppelte Chips bei mehreren gleichen Lights (z.B. licht_19, licht_19_2, licht_19_3)
            if idx > 0 and has_climate and p_dom == "sensor" and p_dc == "temperature":
                # Nur hinzufügen, wenn Wert sich deutlich vom Climate-IST unterscheidet oder 2. Sensor
                pass
            values.extend(p_vals)

        # Companion-Batterie
        battery_pct = None
        for bat in sorted(grp["batteries"], key=lambda b: str(b.get("entity_id") or "")):
            num = _to_float(bat.get("state"))
            if num is not None:
                battery_pct = int(round(num))
                values.append({
                    "entity_id": str(bat.get("entity_id") or ""),
                    "label": "BATTERIE",
                    "value": str(battery_pct),
                    "unit": "%",
                    "active": False,
                })
                break

        is_active = any(bool(v.get("active")) for v in values)

        devices.append({
            "id": stem,
            "name": name,
            "kind": kind,
            "icon": icon,
            "state_text": state_text or "—",
            "active": is_active,
            "values": values,
            "battery": battery_pct,
        })

    # Sonder-Marker Solar aus floorplan.json
    solar_cfg = plan.get("solar")
    if isinstance(solar_cfg, dict):
        solar_id = str(solar_cfg.get("device_id") or "solar").strip() or "solar"
        solar_name = str(solar_cfg.get("name") or "Solaranlage").strip() or "Solaranlage"
        entities_map = solar_cfg.get("entities") if isinstance(solar_cfg.get("entities"), dict) else {}
        solar_values = []
        pv_text = None
        soc_text = None

        for key, label in SOLAR_ENTITY_SPECS:
            eid = entities_map.get(key)
            if not eid or eid not in states_by_id:
                continue
            item = states_by_id[eid]
            raw_state = str(item.get("state") or "").strip()
            if raw_state.lower() in ("unavailable", "unknown", ""):
                continue
            attrs = item.get("attributes") if isinstance(item.get("attributes"), dict) else {}
            unit = str(attrs.get("unit_of_measurement") or "").strip()
            num = _to_float(raw_state)
            if num is not None:
                if key in ("battery_soc", "pv_power", "battery_power", "house_load", "grid_import"):
                    val_str = str(int(round(num))) if abs(num - round(num)) < 0.05 else f"{num:.1f}"
                else:
                    val_str = f"{num:.1f}"
            else:
                val_str = raw_state

            active_flag = bool(key == "pv_power" and num is not None and num > 0)
            solar_values.append({
                "entity_id": eid,
                "label": label,
                "value": val_str,
                "unit": unit,
                "active": active_flag,
            })
            if key == "pv_power":
                pv_text = f"{val_str} {unit}".strip()
            elif key == "battery_soc":
                soc_text = f"{val_str} {unit}".strip()

        if pv_text and soc_text:
            solar_state_text = f"{pv_text} · {soc_text}"
        elif pv_text:
            solar_state_text = pv_text
        elif soc_text:
            solar_state_text = soc_text
        else:
            solar_state_text = "BEREIT"

        devices.append({
            "id": solar_id,
            "name": solar_name,
            "kind": "solar",
            "icon": KIND_ICONS["solar"],
            "state_text": solar_state_text,
            "active": any(bool(v.get("active")) for v in solar_values),
            "values": solar_values,
            "battery": None,
        })

    return devices


def _compute_room_auto_positions(device_ids_in_room, polygon, bbox):
    """Berechnet deterministische Raster-Positionen (Innenabstand 0.35 m) innerhalb bbox und zieht äußere Punkte ins Raum-Polygon."""
    rx, ry, rw, rh = [float(v) for v in bbox]
    n = len(device_ids_in_room)
    if n <= 0:
        return {}
    sorted_ids = sorted(device_ids_in_room)
    pad_x = min(0.35, rw / 4.0)
    pad_y = min(0.35, rh / 4.0)
    x0 = rx + pad_x
    x1 = rx + rw - pad_x
    y0 = ry + pad_y
    y1 = ry + rh - pad_y

    cols = math.ceil(math.sqrt(n))
    rows = math.ceil(n / cols)
    cx, cy = _poly_centroid(polygon, bbox)
    positions = {}
    for idx, dev_id in enumerate(sorted_ids):
        col = idx % cols
        row = idx // cols
        px = x0 + (x1 - x0) * ((col + 0.5) / cols)
        py = y0 + (y1 - y0) * ((row + 0.5) / rows)
        if not _point_in_polygon(px, py, polygon):
            px, py = _pull_point_into_polygon(px, py, polygon, bbox, margin=0.10)
        rx_pt, ry_pt = round(px, 2), round(py, 2)
        if not _point_in_polygon(rx_pt, ry_pt, polygon):
            # Falls 2-Dezimal-Rundung knapp außerhalb landet, Richtung Schwerpunkt korrigieren
            for step in range(1, 21):
                t = 1.0 - step / 20.0
                cand_x = round(cx + (px - cx) * t, 2)
                cand_y = round(cy + (py - cy) * t, 2)
                if _point_in_polygon(cand_x, cand_y, polygon):
                    rx_pt, ry_pt = cand_x, cand_y
                    break
        positions[dev_id] = (rx_pt, ry_pt)
    return positions


def _apply_layout_and_state(devices, plan, state):
    _, rooms_by_id, level_order = _extract_rooms_index(plan)
    state_devices = state.get("devices") if isinstance(state.get("devices"), dict) else {}
    solar_cfg = plan.get("solar") if isinstance(plan.get("solar"), dict) else {}
    solar_id = str(solar_cfg.get("device_id") or "solar").strip() or "solar"

    room_members = {}
    resolved_meta = {}

    for dev in devices:
        dev_id = dev["id"]
        st_entry = state_devices.get(dev_id)

        room_id = None
        pos_x = None
        pos_y = None

        if isinstance(st_entry, dict):
            raw_room = st_entry.get("room")
            if isinstance(raw_room, str) and raw_room.strip():
                cand = raw_room.strip()
                if cand in rooms_by_id:
                    room_id = cand
            pos_x = _to_float(st_entry.get("x"))
            pos_y = _to_float(st_entry.get("y"))
        elif dev_id == solar_id:
            # Default aus floorplan.json nur wenn solar noch gar nicht in State-Datei steht
            cand = str(solar_cfg.get("room") or "").strip()
            if cand in rooms_by_id:
                room_id = cand
            pos_x = _to_float(solar_cfg.get("x"))
            pos_y = _to_float(solar_cfg.get("y"))

        resolved_meta[dev_id] = (room_id, pos_x, pos_y)
        if room_id is not None:
            room_members.setdefault(room_id, []).append(dev_id)

    auto_positions_by_room = {}
    for rid, members in room_members.items():
        room = rooms_by_id[rid]
        auto_positions_by_room[rid] = _compute_room_auto_positions(members, room["polygon"], room["bbox"])

    enriched = []
    assigned_count = 0
    for dev in devices:
        dev_id = dev["id"]
        room_id, pos_x, pos_y = resolved_meta[dev_id]
        if room_id is not None:
            room = rooms_by_id[room_id]
            level_id = room["level"]
            if pos_x is None or pos_y is None:
                auto_x, auto_y = auto_positions_by_room[room_id][dev_id]
                pos_x, pos_y = auto_x, auto_y
            has_room = True
            assigned_count += 1
        else:
            level_id = None
            pos_x = None
            pos_y = None
            has_room = False

        out = dict(dev)
        out["room"] = room_id
        out["level"] = level_id
        out["x"] = pos_x
        out["y"] = pos_y
        out["has_room"] = has_room
        enriched.append(out)

    # Sortierung: assigned zuerst nach level, dann y, x; unassigned danach alphabetisch nach name
    enriched.sort(key=lambda d: (
        0 if d["has_room"] else 1,
        level_order.get(d["level"], 99) if d["has_room"] else 99,
        d["y"] if d["y"] is not None else 9999.0,
        d["x"] if d["x"] is not None else 9999.0,
        str(d.get("name") or "").casefold(),
        d["id"],
    ))

    counts = {
        "total": len(enriched),
        "assigned": assigned_count,
        "unassigned": len(enriched) - assigned_count,
    }
    return enriched, counts


def _fetch_all_devices(ha_service, plan):
    resp, code = ha_service._make_request("/api/states", method="GET")
    if code != 200 or not isinstance(resp, list):
        err_msg = resp.get("error", f"HTTP {code}") if isinstance(resp, dict) else f"HTTP {code}"
        return None, None, err_msg

    state = _load_state()
    raw_devices = _group_ha_states(resp, plan)
    enriched, counts = _apply_layout_and_state(raw_devices, plan, state)
    return enriched, counts, None


def register_house_routes(app, ha_service, is_section_authorized):
    """Registriert die Flask-Endpunkte für die LCARS-Sektion HAUS."""

    def _check_access(require_ha=True):
        if callable(is_section_authorized) and not is_section_authorized("house"):
            return jsonify({"error": "LCARS Zugriff verweigert: Sektion Haus nicht berechtigt"}), 403
        if require_ha and ha_service is None:
            return jsonify({"error": "Home Assistant Service nicht verfügbar"}), 503
        return None

    @app.route("/api/house/plan", methods=["GET"])
    def api_house_plan():
        denied = _check_access(require_ha=False)
        if denied is not None:
            return denied
        try:
            plan = _load_floorplan()
            return jsonify(plan)
        except Exception as exc:
            return jsonify({"error": f"Fehler beim Lesen von floorplan.json: {exc}"}), 500

    @app.route("/api/house/rooms", methods=["GET"])
    def api_house_rooms():
        denied = _check_access(require_ha=False)
        if denied is not None:
            return denied
        try:
            plan = _load_floorplan()
            rooms_list, _, _ = _extract_rooms_index(plan)
            return jsonify({"rooms": rooms_list})
        except Exception as exc:
            return jsonify({"error": f"Fehler beim Lesen von floorplan.json: {exc}"}), 500

    @app.route("/api/house/devices", methods=["GET"])
    def api_house_devices():
        denied = _check_access(require_ha=True)
        if denied is not None:
            return denied
        try:
            plan = _load_floorplan()
        except Exception as exc:
            return jsonify({"error": f"Fehler beim Lesen von floorplan.json: {exc}"}), 500

        devices, counts, err = _fetch_all_devices(ha_service, plan)
        if err is not None:
            return jsonify({"error": f"Home Assistant Fehler: {err}"}), 502

        return jsonify({
            "ok": True,
            "updated_at": datetime.datetime.now().isoformat(timespec="seconds"),
            "devices": devices,
            "counts": counts,
        })

    @app.route("/api/house/assign", methods=["POST"])
    def api_house_assign():
        denied = _check_access(require_ha=True)
        if denied is not None:
            return denied

        body = request.get_json(silent=True)
        if not isinstance(body, dict):
            return jsonify({"error": "Ungültiger JSON-Body"}), 400

        device_id = body.get("device_id")
        if not isinstance(device_id, str) or not device_id.strip():
            return jsonify({"error": "device_id fehlt oder ist ungültig"}), 400
        device_id = device_id.strip()

        raw_room = body.get("room")
        if raw_room is None or (isinstance(raw_room, str) and not raw_room.strip()):
            target_room = None
        elif isinstance(raw_room, str):
            target_room = raw_room.strip()
        else:
            return jsonify({"error": "Ungültiger Raum"}), 400

        try:
            plan = _load_floorplan()
        except Exception as exc:
            return jsonify({"error": f"Fehler beim Lesen von floorplan.json: {exc}"}), 500

        _, rooms_by_id, _ = _extract_rooms_index(plan)

        devices, _, err = _fetch_all_devices(ha_service, plan)
        if err is not None:
            return jsonify({"error": f"Home Assistant Fehler: {err}"}), 502

        known_ids = {d["id"] for d in devices}
        if device_id not in known_ids:
            return jsonify({"error": "Unbekanntes Gerät"}), 404

        if target_room is not None:
            room_obj = rooms_by_id.get(target_room)
            if room_obj is None or not room_obj.get("assignable", False):
                return jsonify({"error": "Unbekannter Raum"}), 400

        with _STATE_LOCK:
            state = _load_state()
            state_devs = state.setdefault("devices", {})
            if target_room is None:
                # Zuordnung entfernen und x/y löschen (für solar explizit room: null speichern, damit floorplan-Default nicht greift)
                solar_id = str((plan.get("solar") or {}).get("device_id") or "solar").strip() or "solar"
                if device_id == solar_id:
                    state_devs[device_id] = {"room": None}
                else:
                    state_devs.pop(device_id, None)
            else:
                state_devs[device_id] = {"room": target_room}
            _save_state_atomic(state)

            # Neues Auto-Layout berechnen
            raw_list = [{"id": d["id"], "name": d["name"], "kind": d["kind"], "icon": d["icon"],
                         "state_text": d["state_text"], "active": d["active"],
                         "values": d["values"], "battery": d["battery"]} for d in devices]
            enriched, _ = _apply_layout_and_state(raw_list, plan, state)
            updated_dev = next((d for d in enriched if d["id"] == device_id), None)

        return jsonify({
            "ok": True,
            "device_id": device_id,
            "room": target_room,
            "x": updated_dev["x"] if updated_dev else None,
            "y": updated_dev["y"] if updated_dev else None,
        })

    @app.route("/api/house/position", methods=["POST"])
    def api_house_position():
        denied = _check_access(require_ha=True)
        if denied is not None:
            return denied

        body = request.get_json(silent=True)
        if not isinstance(body, dict):
            return jsonify({"error": "Ungültiger JSON-Body"}), 400

        device_id = body.get("device_id")
        if not isinstance(device_id, str) or not device_id.strip():
            return jsonify({"error": "device_id fehlt oder ist ungültig"}), 400
        device_id = device_id.strip()

        raw_x = _to_float(body.get("x"))
        raw_y = _to_float(body.get("y"))
        if raw_x is None or raw_y is None:
            return jsonify({"error": "x und y müssen gültige Zahlen sein"}), 400

        try:
            plan = _load_floorplan()
        except Exception as exc:
            return jsonify({"error": f"Fehler beim Lesen von floorplan.json: {exc}"}), 500

        _, rooms_by_id, _ = _extract_rooms_index(plan)

        devices, _, err = _fetch_all_devices(ha_service, plan)
        if err is not None:
            return jsonify({"error": f"Home Assistant Fehler: {err}"}), 502

        dev_obj = next((d for d in devices if d["id"] == device_id), None)
        if dev_obj is None:
            return jsonify({"error": "Unbekanntes Gerät"}), 404

        room_id = dev_obj.get("room")
        if not room_id or room_id not in rooms_by_id:
            return jsonify({"error": "Gerät ist keinem Raum zugewiesen"}), 400

        room_obj = rooms_by_id[room_id]
        polygon = room_obj["polygon"]
        bbox = room_obj["bbox"]
        bx, by, bw, bh = [float(v) for v in bbox]
        # Außerhalb des bbox zuerst auf bbox clampen
        clamped_x = max(bx, min(bx + bw, raw_x))
        clamped_y = max(by, min(by + bh, raw_y))
        # (1) auf 0.05 runden
        final_x = _round_grid_005(clamped_x)
        final_y = _round_grid_005(clamped_y)
        # (2) wenn im Raum-Polygon -> speichern; (3) sonst binäre Suche Schwerpunkt -> Punkt mit 0.10 m Randabstand
        if not _point_in_polygon(final_x, final_y, polygon):
            px, py = _pull_point_into_polygon(final_x, final_y, polygon, bbox, margin=0.10)
            final_x = _round_grid_005(px)
            final_y = _round_grid_005(py)
            if not _point_in_polygon(final_x, final_y, polygon):
                cx, cy = _poly_centroid(polygon, bbox)
                for step in range(1, 21):
                    t = 1.0 - step / 20.0
                    cand_x = _round_grid_005(cx + (px - cx) * t)
                    cand_y = _round_grid_005(cy + (py - cy) * t)
                    if _point_in_polygon(cand_x, cand_y, polygon):
                        final_x, final_y = cand_x, cand_y
                        break

        with _STATE_LOCK:
            state = _load_state()
            state_devs = state.setdefault("devices", {})
            state_devs[device_id] = {
                "room": room_id,
                "x": final_x,
                "y": final_y,
            }
            _save_state_atomic(state)

        return jsonify({
            "ok": True,
            "device_id": device_id,
            "room": room_id,
            "x": final_x,
            "y": final_y,
        })

    from climate_cockpit import register_climate_cockpit_routes
    register_climate_cockpit_routes(app, ha_service, is_section_authorized)
