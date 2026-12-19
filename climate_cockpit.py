#!/usr/bin/env python3
"""
LCARS Wohnraum- & Klima-Cockpit Backend
Bündelt Raumklima (IST/SOLL-Temperatur, Luftfeuchtigkeit), bauphysikalische
Lüftungsempfehlung (Taupunkt, absolute Feuchte, Stoßlüft-Dauer), Lichtsteuerung
pro Raum/Etage sowie Temperatur-/Feuchteverlauf über alle Ebenen (EG/OG/DG).
"""

import datetime
import math
import threading
import time
from flask import jsonify, request

from house_routes import (
    EXCLUDED_DOMAINS,
    NON_DEVICE_ENTITY_PREFIXES,
    PRIMARY_BINARY_CLASSES,
    PRIMARY_DOMAINS,
    PRIMARY_SENSOR_CLASSES,
    _extract_rooms_index,
    _group_ha_states,
    _is_domain_excluded,
    _load_floorplan,
    _load_state,
    _normalize_stem,
    _to_float,
)

FALLBACK_MIN_TEMP = 14.0
FALLBACK_MAX_TEMP = 26.0

_DEMO_LOCK = threading.RLock()
_DEMO_STATE = {
    "thermostats": {
        "climate.wohnzimmer": {"current": 21.4, "target": 21.5, "state": "heat", "hvac_action": "heating"},
        "climate.kuche": {"current": 20.6, "target": 20.0, "state": "idle", "hvac_action": "idle"},
        "climate.cleo": {"current": 19.4, "target": 19.5, "state": "idle", "hvac_action": "idle"},
        "climate.schlafzimmer": {"current": 19.8, "target": 19.5, "state": "idle", "hvac_action": "idle"},
        "climate.buro": {"current": 21.9, "target": 22.0, "state": "heat", "hvac_action": "heating"},
        "climate.leto": {"current": 20.2, "target": 20.5, "state": "heat", "hvac_action": "heating"},
    },
    "sensors": {
        "sensor.wohnzimmer_luftfeuchtigkeit": 51.0,
        "sensor.kuche_luftfeuchtigkeit": 56.0,
        "sensor.sensor_5_temperatur": 17.8,
        "sensor.sensor_5_luftfeuchtigkeit": 54.0,
        "sensor.sensor_6_temperatur": 22.4,
        "sensor.sensor_6_luftfeuchtigkeit": 68.5,
        "sensor.t315_tempsensor_temperatur": 20.9,
        "sensor.t315_humisensor_luftfeuchtigkeit": 62.5,
        "sensor.cleo_luftfeuchtigkeit": 53.0,
    },
    "lights": {
        "light.esstisch": {
            "on": True,
            "brightness_pct": 80,
            "has_brightness": True,
            "supported_color_modes": ["color_temp"],
            "color_temp_kelvin": 2900,
            "min_color_temp_kelvin": 2200,
            "max_color_temp_kelvin": 6500,
        },
        "light.bodenlampe": {
            "on": True,
            "brightness_pct": 60,
            "has_brightness": True,
            "supported_color_modes": ["rgb"],
            "rgb_color": [255, 196, 120],
        },
        "light.decke1": {"on": False, "brightness_pct": 100, "has_brightness": True},
        "light.decke2": {"on": False, "brightness_pct": 100, "has_brightness": True},
        "light.decke3": {"on": False, "brightness_pct": 100, "has_brightness": True},
        "light.licht_15": {"on": True, "brightness_pct": 45, "has_brightness": True},
        "light.flur_oben": {"on": False, "brightness_pct": 100, "has_brightness": False},
        "light.licht_18": {"on": False, "brightness_pct": 100, "has_brightness": False},
    },
    "windows": {
        "binary_sensor.dachterassen_tur": False,
    },
}


def _get_demo_ha_states():
    """Erzeugt konsistente Demo-States, wenn HA nicht konfiguriert ist."""
    now_iso = datetime.datetime.now().isoformat(timespec="seconds")
    states = [
        {
            "entity_id": "weather.forecast_home",
            "state": "cloudy",
            "attributes": {
                "friendly_name": "Wetter Norderstedt",
                "temperature": 4.8,
                "humidity": 81,
            },
            "last_changed": now_iso,
        }
    ]
    with _DEMO_LOCK:
        for eid, t in _DEMO_STATE["thermostats"].items():
            name = eid.split(".", 1)[1].replace("_", " ").title()
            if eid == "climate.kuche":
                name = "Küche"
            elif eid == "climate.buro":
                name = "Büro"
            states.append({
                "entity_id": eid,
                "state": t["state"],
                "attributes": {
                    "friendly_name": name,
                    "current_temperature": t["current"],
                    "temperature": t["target"],
                    "min_temp": 14.0,
                    "max_temp": 26.0,
                    "hvac_modes": ["heat", "off"],
                    "hvac_action": t["hvac_action"],
                },
                "last_changed": now_iso,
            })

        sensor_meta = {
            "sensor.wohnzimmer_luftfeuchtigkeit": ("Wohnzimmer Luftfeuchtigkeit", "humidity", "%"),
            "sensor.kuche_luftfeuchtigkeit": ("Küche Luftfeuchtigkeit", "humidity", "%"),
            "sensor.sensor_5_temperatur": ("Abstellraum Temperatur", "temperature", "°C"),
            "sensor.sensor_5_luftfeuchtigkeit": ("Abstellraum Luftfeuchtigkeit", "humidity", "%"),
            "sensor.sensor_6_temperatur": ("Bad Temperatur", "temperature", "°C"),
            "sensor.sensor_6_luftfeuchtigkeit": ("Bad Luftfeuchtigkeit", "humidity", "%"),
            "sensor.t315_tempsensor_temperatur": ("Studio Temperatur", "temperature", "°C"),
            "sensor.t315_humisensor_luftfeuchtigkeit": ("Studio Luftfeuchtigkeit", "humidity", "%"),
            "sensor.cleo_luftfeuchtigkeit": ("Eltern Luftfeuchtigkeit", "humidity", "%"),
        }
        for eid, val in _DEMO_STATE["sensors"].items():
            fname, dc, unit = sensor_meta[eid]
            states.append({
                "entity_id": eid,
                "state": str(val),
                "attributes": {
                    "friendly_name": fname,
                    "device_class": dc,
                    "unit_of_measurement": unit,
                },
                "last_changed": now_iso,
            })

        solar_demo = [
            ("sensor.christophs_energiespeicher_solarleistung", "640", "Solarleistung", "power", "W"),
            ("sensor.christophs_energiespeicher_ladestand", "78", "Akkustand", "battery", "%"),
            ("sensor.christophs_energiespeicher_akkuleistung", "210", "Akkuleistung", "power", "W"),
            ("sensor.system_casa_de_christoph_hausbedarf", "430", "Hausbedarf", "power", "W"),
            ("sensor.ecotracker_netznutzung", "0", "Netznutzung", "power", "W"),
            ("sensor.system_casa_de_christoph_ertrag_gesamt", "412.6", "Ertrag Gesamt", "energy", "kWh"),
        ]
        for eid, val, fname, dc, unit in solar_demo:
            states.append({
                "entity_id": eid,
                "state": val,
                "attributes": {
                    "friendly_name": fname,
                    "device_class": dc,
                    "unit_of_measurement": unit,
                },
                "last_changed": now_iso,
            })

        light_names = {
            "light.esstisch": "Esstisch",
            "light.bodenlampe": "Bodenlampe",
            "light.decke1": "Decke 1",
            "light.decke2": "Decke 2",
            "light.decke3": "Decke 3",
            "light.licht_15": "Sofa Ambient",
            "light.flur_oben": "Flur OG",
            "light.licht_18": "Kellerersatz",
        }
        for eid, lcfg in _DEMO_STATE["lights"].items():
            attrs = {"friendly_name": light_names.get(eid, eid)}
            if lcfg.get("supported_color_modes"):
                attrs["supported_color_modes"] = list(lcfg["supported_color_modes"])
            elif lcfg.get("has_brightness"):
                attrs["supported_color_modes"] = ["brightness"]
            if lcfg.get("has_brightness") and lcfg["on"]:
                attrs["brightness"] = max(1, min(255, round(lcfg["brightness_pct"] * 255 / 100)))
            if "color_temp_kelvin" in lcfg:
                attrs["color_temp_kelvin"] = lcfg["color_temp_kelvin"]
                attrs["min_color_temp_kelvin"] = lcfg.get("min_color_temp_kelvin", 2200)
                attrs["max_color_temp_kelvin"] = lcfg.get("max_color_temp_kelvin", 6500)
            if "rgb_color" in lcfg:
                attrs["rgb_color"] = list(lcfg["rgb_color"])
            states.append({
                "entity_id": eid,
                "state": "on" if lcfg["on"] else "off",
                "attributes": attrs,
                "last_changed": now_iso,
            })

        for eid, is_open in _DEMO_STATE["windows"].items():
            states.append({
                "entity_id": eid,
                "state": "on" if is_open else "off",
                "attributes": {
                    "friendly_name": "Dachterrassentür",
                    "device_class": "door",
                },
                "last_changed": now_iso,
            })

    return states


def calc_dew_point(temp_c, rh_pct):
    """Berechnet den Taupunkt in °C nach Magnus-Formel."""
    if temp_c is None or rh_pct is None or rh_pct <= 0:
        return None
    rh = max(1.0, min(100.0, float(rh_pct)))
    t = float(temp_c)
    a, b = 17.62, 243.12
    gamma = math.log(rh / 100.0) + (a * t) / (b + t)
    if (a - gamma) == 0:
        return None
    return round((b * gamma) / (a - gamma), 1)


def calc_abs_humidity(temp_c, rh_pct):
    """Berechnet die absolute Luftfeuchtigkeit in g/m³."""
    if temp_c is None or rh_pct is None or rh_pct <= 0:
        return None
    t = float(temp_c)
    rh = max(0.0, min(100.0, float(rh_pct)))
    es = 6.112 * math.exp((17.62 * t) / (243.12 + t))
    e = (rh / 100.0) * es
    return round((216.7 * e) / (t + 273.15), 2)


def _seasonal_outdoor_fallback():
    month = datetime.datetime.now().month
    # Typische norddeutsche Monatsmittelwerte als Fallback falls kein Außensensor in HA
    table = {
        1: (2.5, 85.0), 2: (3.2, 82.0), 3: (5.8, 77.0), 4: (9.5, 72.0),
        5: (14.0, 70.0), 6: (17.2, 72.0), 7: (19.0, 74.0), 8: (18.6, 75.0),
        9: (15.2, 78.0), 10: (10.8, 82.0), 11: (6.2, 85.0), 12: (3.5, 86.0),
    }
    t, h = table.get(month, (8.0, 78.0))
    return {"temperature": t, "humidity": h, "condition": "estimated", "source": "estimated", "label": "Schätzwert"}


def _extract_outdoor_climate(states):
    """Liest Außentemperatur & -feuchtigkeit aus HA weather.* oder Außensensoren."""
    temp_out = None
    hum_out = None
    condition = None
    source = None
    label = None

    for item in states:
        if not isinstance(item, dict):
            continue
        eid = str(item.get("entity_id") or "")
        if eid.startswith("weather."):
            attrs = item.get("attributes") or {}
            t = _to_float(attrs.get("temperature"))
            h = _to_float(attrs.get("humidity"))
            if t is not None:
                temp_out = t
                hum_out = h
                condition = str(item.get("state") or "")
                source = "weather"
                label = str(attrs.get("friendly_name") or eid)
                break

    if temp_out is None or hum_out is None:
        outdoor_keywords = ("outdoor", "aussen", "außen", "terrasse", "garten", "balkon", "wetter")
        for item in states:
            if not isinstance(item, dict):
                continue
            eid = str(item.get("entity_id") or "").lower()
            if not eid.startswith("sensor."):
                continue
            attrs = item.get("attributes") or {}
            fname = str(attrs.get("friendly_name") or "").lower()
            if not any(k in eid or k in fname for k in outdoor_keywords):
                continue
            dc = str(attrs.get("device_class") or "").lower()
            val = _to_float(item.get("state"))
            if val is None:
                continue
            if dc == "temperature" and temp_out is None:
                temp_out = val
                source = source or "sensor"
                label = label or str(attrs.get("friendly_name") or eid)
            elif dc == "humidity" and hum_out is None:
                hum_out = val
                source = source or "sensor"

    if temp_out is None:
        return _seasonal_outdoor_fallback()
    if hum_out is None:
        hum_out = 75.0
    return {
        "temperature": round(temp_out, 1),
        "humidity": round(hum_out, 0),
        "condition": condition or "",
        "source": source or "sensor",
        "label": label or "Außen",
    }


def _room_thresholds(room_id, room_name):
    txt = f"{room_id or ''} {room_name or ''}".lower()
    if "bad" in txt or "wc" in txt:
        return {"warn_rh": 65.0, "crit_rh": 72.0, "target_rh": 55.0}
    if any(k in txt for k in ("schlaf", "eltern", "kind", "studio")):
        return {"warn_rh": 58.0, "crit_rh": 65.0, "target_rh": 48.0}
    return {"warn_rh": 60.0, "crit_rh": 66.0, "target_rh": 50.0}


def compute_ventilation_advice(
    temp_in,
    humidity_in,
    temp_out,
    humidity_out,
    room_id="",
    room_name="",
    room_area=None,
    window_open=False,
):
    """
    Bewertet Raumklima + Schimmelrisiko und liefert konkrete Stoßlüft-Dauer in Minuten.
    """
    if humidity_in is None:
        return {
            "status": "no_sensor",
            "should_ventilate": False,
            "duration_min": 0,
            "label": "KEIN FEUCHTESENSOR",
            "short_label": "KEIN SENSOR",
            "reason": "Diesem Raum ist noch kein Luftfeuchte-Sensor zugeordnet.",
            "dew_point_c": None,
            "abs_humidity_g_m3": None,
            "abs_humidity_out_g_m3": None,
            "mold_risk": "unknown",
        }

    rh = float(humidity_in)
    t_in = float(temp_in) if temp_in is not None else 20.0
    t_out = float(temp_out) if temp_out is not None else 8.0
    rh_out = float(humidity_out) if humidity_out is not None else 75.0

    dew_pt = calc_dew_point(t_in, rh)
    ah_in = calc_abs_humidity(t_in, rh)
    ah_out = calc_abs_humidity(t_out, rh_out)

    th = _room_thresholds(room_id, room_name)
    warn_rh = th["warn_rh"]
    crit_rh = th["crit_rh"]

    # Stoßlüftdauer aus Außentemperatur, Überschuss-Feuchte und Raumgröße bestimmen
    if t_out <= 0.0:
        base_min = 5
    elif t_out <= 8.0:
        base_min = 7
    elif t_out <= 15.0:
        base_min = 10
    elif t_out <= 22.0:
        base_min = 15
    else:
        base_min = 20

    excess_extra = min(8, max(0, round((rh - warn_rh) * 0.4)))
    area_adj = 0
    if room_area is not None:
        try:
            a = float(room_area)
            if a >= 20.0:
                area_adj = 2
            elif a <= 8.0:
                area_adj = -1
        except (ValueError, TypeError):
            pass

    duration_min = max(4, min(25, int(base_min + excess_extra + area_adj)))
    dew_spread = (t_in - dew_pt) if dew_pt is not None else 99.0
    can_dry_by_airing = (ah_out is None or ah_in is None) or (ah_out < ah_in - 0.4)

    if rh >= crit_rh or dew_spread < 4.5:
        mold_risk = "high"
    elif rh >= warn_rh or dew_spread < 6.5:
        mold_risk = "medium"
    else:
        mold_risk = "low"

    if window_open:
        return {
            "status": "airing",
            "should_ventilate": True,
            "duration_min": duration_min,
            "label": f"LÜFTUNG LÄUFT · {duration_min} MIN",
            "short_label": "FENSTER OFFEN",
            "reason": f"Fenster/Tür geöffnet · empfohlene Stoßlüftung {duration_min} Min (Feuchte {rh:.0f}%).",
            "dew_point_c": dew_pt,
            "abs_humidity_g_m3": ah_in,
            "abs_humidity_out_g_m3": ah_out,
            "mold_risk": mold_risk,
        }

    if rh >= crit_rh or dew_spread < 4.5:
        if not can_dry_by_airing:
            return {
                "status": "warning_humid_out",
                "should_ventilate": False,
                "duration_min": 0,
                "label": "AUSSEN FEUCHTER",
                "short_label": "NICHT LÜFTEN",
                "reason": (
                    f"Innen {rh:.0f}% ({ah_in:.1f} g/m³), aber Außenluft ist feuchter "
                    f"({ah_out:.1f} g/m³). Entfeuchter oder kühleren Zeitpunkt abwarten."
                ),
                "dew_point_c": dew_pt,
                "abs_humidity_g_m3": ah_in,
                "abs_humidity_out_g_m3": ah_out,
                "mold_risk": mold_risk,
            }
        return {
            "status": "urgent",
            "should_ventilate": True,
            "duration_min": duration_min,
            "label": f"DRINGEND LÜFTEN · {duration_min} MIN",
            "short_label": f"{duration_min} MIN",
            "reason": (
                f"Hohe Luftfeuchte ({rh:.0f}% · Taupunkt {dew_pt:.1f} °C). "
                f"Jetzt {duration_min} Min Stoßlüften (Außen {t_out:.1f} °C)."
            ),
            "dew_point_c": dew_pt,
            "abs_humidity_g_m3": ah_in,
            "abs_humidity_out_g_m3": ah_out,
            "mold_risk": mold_risk,
        }

    if rh >= warn_rh:
        if not can_dry_by_airing:
            return {
                "status": "ok",
                "should_ventilate": False,
                "duration_min": 0,
                "label": "AUSSEN FEUCHTER",
                "short_label": "ABWARTEN",
                "reason": f"Feuchte leicht erhöht ({rh:.0f}%), Außenluft aktuell feuchter ({ah_out:.1f} g/m³).",
                "dew_point_c": dew_pt,
                "abs_humidity_g_m3": ah_in,
                "abs_humidity_out_g_m3": ah_out,
                "mold_risk": mold_risk,
            }
        return {
            "status": "recommended",
            "should_ventilate": True,
            "duration_min": duration_min,
            "label": f"LÜFTEN · {duration_min} MIN",
            "short_label": f"{duration_min} MIN",
            "reason": (
                f"Feuchte über Idealwert ({rh:.0f}% > {warn_rh:.0f}%). "
                f"{duration_min} Min Stoßlüften empfohlen."
            ),
            "dew_point_c": dew_pt,
            "abs_humidity_g_m3": ah_in,
            "abs_humidity_out_g_m3": ah_out,
            "mold_risk": mold_risk,
        }

    if rh < 35.0:
        return {
            "status": "dry",
            "should_ventilate": False,
            "duration_min": 0,
            "label": "LUFT TROCKEN",
            "short_label": "TROCKEN",
            "reason": f"Nur {rh:.0f}% Luftfeuchtigkeit (Ideal 40–60%). Kurz oder nicht lüften.",
            "dew_point_c": dew_pt,
            "abs_humidity_g_m3": ah_in,
            "abs_humidity_out_g_m3": ah_out,
            "mold_risk": "low",
        }

    return {
        "status": "ok",
        "should_ventilate": False,
        "duration_min": 0,
        "label": "OPTIMAL",
        "short_label": "OPTIMAL",
        "reason": f"Raumklima im grünen Bereich ({rh:.0f}% · Taupunkt {dew_pt:.1f} °C).",
        "dew_point_c": dew_pt,
        "abs_humidity_g_m3": ah_in,
        "abs_humidity_out_g_m3": ah_out,
        "mold_risk": "low",
    }


def _index_raw_entities_by_stem(states):
    """Ordnet alle rohen HA-Entities ihrem normalisierten Geräte-Stem zu."""
    by_stem = {}
    by_eid = {}
    for item in states:
        if not isinstance(item, dict):
            continue
        eid = str(item.get("entity_id") or "").strip()
        if "." not in eid:
            continue
        by_eid[eid] = item
        dom = eid.split(".", 1)[0].lower()
        if _is_domain_excluded(dom) or eid.startswith(NON_DEVICE_ENTITY_PREFIXES):
            continue
        attrs = item.get("attributes") if isinstance(item.get("attributes"), dict) else {}
        dc = str(attrs.get("device_class") or "").strip().lower()
        if dom not in PRIMARY_DOMAINS:
            if dom == "binary_sensor" and dc not in PRIMARY_BINARY_CLASSES:
                continue
            elif dom == "sensor" and dc not in PRIMARY_SENSOR_CLASSES:
                continue
            elif dom not in ("binary_sensor", "sensor"):
                continue
        stem = _normalize_stem(eid)
        if stem:
            by_stem.setdefault(stem, []).append(item)
    return by_stem, by_eid


def _fetch_ha_or_demo_states(ha_service):
    """Holt echte HA-Zustände falls konfiguriert, sonst Demo-Daten."""
    if ha_service is None:
        return _get_demo_ha_states(), True, None
    cfg = ha_service.get_config(safe=True)
    if not cfg.get("configured"):
        return _get_demo_ha_states(), True, None

    resp, code = ha_service._make_request("/api/states", method="GET")
    if code != 200 or not isinstance(resp, list):
        err_msg = resp.get("error", f"HTTP {code}") if isinstance(resp, dict) else f"HTTP {code}"
        return None, False, err_msg
    return resp, False, None


def _build_light_entry(raw_item, device_id=None, fallback_name=None):
    eid = str(raw_item.get("entity_id") or "")
    state_low = str(raw_item.get("state") or "unknown").strip().lower()
    attrs = raw_item.get("attributes") if isinstance(raw_item.get("attributes"), dict) else {}
    name = str(attrs.get("friendly_name") or fallback_name or eid).strip()
    is_on = state_low == "on"
    avail = state_low not in ("unavailable", "unknown", "")
    modes = attrs.get("supported_color_modes") or []
    brightness = attrs.get("brightness")
    has_brightness = (
        "brightness" in attrs
        or any(str(m).lower() not in ("onoff", "unknown", "") for m in modes)
    )
    brightness_pct = None
    if has_brightness:
        if brightness is not None:
            try:
                brightness_pct = max(0, min(100, int(round(float(brightness) * 100.0 / 255.0))))
            except (ValueError, TypeError):
                brightness_pct = 100 if is_on else 0
        else:
            brightness_pct = 100 if is_on else 0
    return {
        "entity_id": eid,
        "device_id": device_id or _normalize_stem(eid),
        "name": name,
        "on": is_on,
        "state": state_low,
        "available": avail,
        "has_brightness": bool(has_brightness),
        "brightness_pct": brightness_pct,
    }


def _build_climate_entry(raw_item):
    eid = str(raw_item.get("entity_id") or "")
    state_raw = str(raw_item.get("state") or "unknown")
    state_low = state_raw.strip().lower()
    attrs = raw_item.get("attributes") if isinstance(raw_item.get("attributes"), dict) else {}
    name = str(attrs.get("friendly_name") or eid).strip()
    cur = _to_float(attrs.get("current_temperature"))
    tgt = _to_float(attrs.get("temperature"))
    min_t = _to_float(attrs.get("min_temp"))
    max_t = _to_float(attrs.get("max_temp"))
    hum = _to_float(attrs.get("current_humidity"))
    hvac_action = str(attrs.get("hvac_action") or "").strip().lower()
    is_heating = (
        hvac_action == "heating"
        or (state_low == "heat" and cur is not None and tgt is not None and tgt > cur + 0.05)
    )
    return {
        "entity_id": eid,
        "name": name,
        "state": state_raw,
        "hvac_action": hvac_action or ("heating" if is_heating else state_low),
        "is_heating": is_heating,
        "current_temperature": round(cur, 1) if cur is not None else None,
        "target_temperature": round(tgt, 1) if tgt is not None else None,
        "min_temp": min_t if min_t is not None else FALLBACK_MIN_TEMP,
        "max_temp": max_t if max_t is not None else FALLBACK_MAX_TEMP,
        "current_humidity": round(hum, 0) if hum is not None else None,
        "available": state_low not in ("unavailable", "unknown"),
    }


def build_climate_overview(ha_service):
    """Erstellt die komplette Etagen-/Raum-Übersicht inkl. Klima, Lüftung und Licht."""
    plan = _load_floorplan()
    state_cfg = _load_state()
    states, demo_mode, err = _fetch_ha_or_demo_states(ha_service)
    if err is not None:
        return None, err

    by_stem, by_eid = _index_raw_entities_by_stem(states)
    grouped_devices = _group_ha_states(states, plan)
    outdoor = _extract_outdoor_climate(states)

    state_devices = state_cfg.get("devices") if isinstance(state_cfg.get("devices"), dict) else {}
    solar_cfg = plan.get("solar") if isinstance(plan.get("solar"), dict) else {}
    solar_id = str(solar_cfg.get("device_id") or "solar").strip() or "solar"

    # Alle zugewiesenen Geräte nach room_id bündeln
    room_device_map = {}
    assigned_stems = set()
    for dev in grouped_devices:
        dev_id = dev["id"]
        st_entry = state_devices.get(dev_id)
        room_id = None
        if isinstance(st_entry, dict) and isinstance(st_entry.get("room"), str) and st_entry["room"].strip():
            room_id = st_entry["room"].strip()
        elif dev_id == solar_id and isinstance(solar_cfg.get("room"), str) and solar_cfg["room"].strip():
            room_id = solar_cfg["room"].strip()
        if room_id:
            room_device_map.setdefault(room_id, []).append(dev)
            assigned_stems.add(dev_id)

    floors = []
    all_alerts = []
    total_lights_on = 0
    total_lights_count = 0
    total_heating_active = 0
    all_temps = []
    all_hums = []

    for lvl in plan.get("levels") or []:
        if not isinstance(lvl, dict):
            continue
        lvl_id = str(lvl.get("id") or "").strip()
        lvl_name = str(lvl.get("name") or lvl_id).strip()
        lvl_short = str(lvl.get("short") or lvl_id.upper()).strip()

        rooms_out = []
        lvl_temps = []
        lvl_hums = []
        lvl_lights_on = 0
        lvl_lights_total = 0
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
            rcolor = room.get("color") or "#6B7A90"

            devs = room_device_map.get(rid, [])
            thermostats = []
            temp_sensors = []
            humidity_sensors = []
            lights = []
            windows = []
            seen_eids = set()

            for dev in devs:
                raw_list = by_stem.get(dev["id"], [])
                # Fallback: über values[*].entity_id aus dem gruppierten Gerät
                if not raw_list:
                    for val_entry in dev.get("values") or []:
                        veid = val_entry.get("entity_id")
                        if veid and veid in by_eid:
                            raw_list.append(by_eid[veid])

                for raw in raw_list:
                    eid = str(raw.get("entity_id") or "")
                    if not eid or eid in seen_eids:
                        continue
                    seen_eids.add(eid)
                    dom = eid.split(".", 1)[0].lower()
                    attrs = raw.get("attributes") if isinstance(raw.get("attributes"), dict) else {}
                    dc = str(attrs.get("device_class") or "").strip().lower()

                    if dom == "climate":
                        thermostats.append(_build_climate_entry(raw))
                    elif dom == "light":
                        lights.append(_build_light_entry(raw, device_id=dev["id"], fallback_name=dev.get("name")))
                    elif dom == "sensor":
                        num = _to_float(raw.get("state"))
                        if num is not None:
                            sname = str(attrs.get("friendly_name") or dev.get("name") or eid).strip()
                            if dc == "temperature":
                                temp_sensors.append({"entity_id": eid, "name": sname, "value": round(num, 1)})
                            elif dc == "humidity":
                                humidity_sensors.append({"entity_id": eid, "name": sname, "value": round(num, 1)})
                    elif dom == "binary_sensor" and dc in ("window", "door", "opening"):
                        st_low = str(raw.get("state") or "").strip().lower()
                        windows.append({
                            "entity_id": eid,
                            "name": str(attrs.get("friendly_name") or dev.get("name") or eid).strip(),
                            "is_open": st_low == "on",
                            "device_class": dc,
                            "last_changed": raw.get("last_changed") or "",
                        })

            thermostats.sort(key=lambda t: t["name"].casefold())
            lights.sort(key=lambda l: l["name"].casefold())

            # Raum-Temperatur bestimmen (Thermostat-Ist bevorzugen, sonst Temp-Sensoren)
            clim_temps = [t["current_temperature"] for t in thermostats if t["current_temperature"] is not None]
            sens_temps = [s["value"] for s in temp_sensors]
            if clim_temps:
                room_temp = round(sum(clim_temps) / len(clim_temps), 1)
            elif sens_temps:
                room_temp = round(sum(sens_temps) / len(sens_temps), 1)
            else:
                room_temp = None

            # Raum-Feuchte bestimmen (Humidity-Sensoren bevorzugen, sonst climate.current_humidity)
            hum_vals = [h["value"] for h in humidity_sensors]
            if not hum_vals:
                hum_vals = [t["current_humidity"] for t in thermostats if t["current_humidity"] is not None]
            room_humidity = round(sum(hum_vals) / len(hum_vals), 0) if hum_vals else None

            # Sollwert (Durchschnitt bzw. Primär-Thermostat)
            target_vals = [t["target_temperature"] for t in thermostats if t["target_temperature"] is not None]
            room_target = round(sum(target_vals) / len(target_vals), 1) if target_vals else None
            is_heating = any(t["is_heating"] for t in thermostats)
            window_open = any(w["is_open"] for w in windows)

            ventilation = compute_ventilation_advice(
                temp_in=room_temp,
                humidity_in=room_humidity,
                temp_out=outdoor.get("temperature"),
                humidity_out=outdoor.get("humidity"),
                room_id=rid,
                room_name=rname,
                room_area=rarea,
                window_open=window_open,
            )

            room_lights_on = sum(1 for l in lights if l["on"])
            has_climate_or_light = bool(thermostats or temp_sensors or humidity_sensors or lights or windows)

            if room_temp is not None and rkind != "outdoor":
                lvl_temps.append(room_temp)
                all_temps.append(room_temp)
            if room_humidity is not None and rkind != "outdoor":
                lvl_hums.append(room_humidity)
                all_hums.append(room_humidity)

            lvl_lights_on += room_lights_on
            lvl_lights_total += len(lights)
            total_lights_on += room_lights_on
            total_lights_count += len(lights)
            total_heating_active += sum(1 for t in thermostats if t["is_heating"])

            if ventilation["should_ventilate"]:
                lvl_vent_needed += 1
                if ventilation["status"] == "urgent":
                    lvl_urgent += 1
                all_alerts.append({
                    "room_id": rid,
                    "room_name": rname,
                    "level_id": lvl_id,
                    "level_short": lvl_short,
                    "status": ventilation["status"],
                    "duration_min": ventilation["duration_min"],
                    "humidity": room_humidity,
                    "temperature": room_temp,
                    "window_open": window_open,
                    "label": ventilation["label"],
                })

            rooms_out.append({
                "id": rid,
                "name": rname,
                "plan_label": room.get("plan_label") or rname,
                "level": lvl_id,
                "level_short": lvl_short,
                "kind": rkind,
                "area": rarea,
                "color": rcolor,
                "assignable": bool(room.get("assignable", False)),
                "has_devices": has_climate_or_light,
                "device_count": len(devs),
                "current_temperature": room_temp,
                "target_temperature": room_target,
                "humidity": room_humidity,
                "is_heating": is_heating,
                "window_open": window_open,
                "ventilation": ventilation,
                "thermostats": thermostats,
                "temp_sensors": temp_sensors,
                "humidity_sensors": humidity_sensors,
                "lights": lights,
                "lights_on": room_lights_on,
                "windows": windows,
                "history_entities": (
                    [t["entity_id"] for t in thermostats]
                    + [s["entity_id"] for s in temp_sensors]
                    + [h["entity_id"] for h in humidity_sensors]
                ),
            })

        floors.append({
            "id": lvl_id,
            "name": lvl_name,
            "short": lvl_short,
            "avg_temp": round(sum(lvl_temps) / len(lvl_temps), 1) if lvl_temps else None,
            "avg_humidity": round(sum(lvl_hums) / len(lvl_hums), 0) if lvl_hums else None,
            "lights_on": lvl_lights_on,
            "lights_total": lvl_lights_total,
            "ventilation_needed": lvl_vent_needed,
            "urgent_count": lvl_urgent,
            "rooms": rooms_out,
        })

    # Nicht zugewiesene Lichter & Thermostate ebenfalls sammeln (für schnelle Übersicht)
    unassigned_lights = []
    unassigned_climates = []
    for dev in grouped_devices:
        if dev["id"] in assigned_stems:
            continue
        for raw in by_stem.get(dev["id"], []):
            eid = str(raw.get("entity_id") or "")
            if eid.startswith("light."):
                unassigned_lights.append(_build_light_entry(raw, device_id=dev["id"], fallback_name=dev.get("name")))
            elif eid.startswith("climate."):
                unassigned_climates.append(_build_climate_entry(raw))

    # Alerts sortieren: urgent zuerst, dann recommended, dann airing
    prio = {"urgent": 0, "recommended": 1, "airing": 2}
    all_alerts.sort(key=lambda a: (prio.get(a["status"], 9), -(a["humidity"] or 0), a["room_name"]))

    return {
        "ok": True,
        "demo_mode": demo_mode,
        "updated_at": datetime.datetime.now().strftime("%H:%M:%S"),
        "outdoor": outdoor,
        "summary": {
            "avg_temp": round(sum(all_temps) / len(all_temps), 1) if all_temps else None,
            "avg_humidity": round(sum(all_hums) / len(all_hums), 0) if all_hums else None,
            "lights_on": total_lights_on,
            "lights_total": total_lights_count,
            "heating_active": total_heating_active,
            "ventilation_needed": len(all_alerts),
            "urgent_count": sum(1 for a in all_alerts if a["status"] == "urgent"),
        },
        "ventilation_alerts": all_alerts,
        "floors": floors,
        "unassigned_lights": unassigned_lights,
        "unassigned_climates": unassigned_climates,
    }, None


def _parse_ha_ts(ts_str):
    if not ts_str or not isinstance(ts_str, str):
        return None
    try:
        cleaned = ts_str.strip()
        if cleaned.endswith("Z"):
            cleaned = cleaned[:-1] + "+00:00"
        dt = datetime.datetime.fromisoformat(cleaned)
        if dt.tzinfo is not None:
            dt = dt.astimezone().replace(tzinfo=None)
        return dt
    except Exception:
        return None


def _build_demo_history(overview, hours):
    now_dt = datetime.datetime.now()
    end_hour = now_dt.replace(minute=0, second=0, microsecond=0)
    start_hour = end_hour - datetime.timedelta(hours=hours)
    num_points = hours + 1
    labels = [(start_hour + datetime.timedelta(hours=i)).strftime("%H:%M") for i in range(num_points)]

    rooms_hist = {}
    for fl in overview.get("floors") or []:
        for room in fl.get("rooms") or []:
            if not room.get("has_devices"):
                continue
            cur_t = room.get("current_temperature")
            tgt_t = room.get("target_temperature")
            cur_h = room.get("humidity")
            if cur_t is None and cur_h is None:
                continue

            seed = sum(ord(c) for c in room["id"]) % 17
            ist_arr = []
            soll_arr = []
            hum_arr = []

            for i in range(num_points):
                frac = (num_points - 1 - i)
                if cur_t is not None:
                    wave = math.sin((i + seed) * 0.45) * 0.55 - (0.35 if frac > 6 else 0.0)
                    val_t = round(cur_t + wave * (0.0 if i == num_points - 1 else 1.0), 1)
                    ist_arr.append(val_t)
                else:
                    ist_arr.append(None)

                if tgt_t is not None:
                    night_drop = -1.5 if (0 <= (start_hour + datetime.timedelta(hours=i)).hour < 6 and i < num_points - 1) else 0.0
                    soll_arr.append(round(tgt_t + night_drop, 1))
                else:
                    soll_arr.append(None)

                if cur_h is not None:
                    h_wave = math.cos((i + seed) * 0.35) * 4.5 - (3.0 if frac > 3 else 0.0)
                    val_h = round(max(25.0, min(90.0, cur_h + h_wave * (0.0 if i == num_points - 1 else 1.0))), 0)
                    hum_arr.append(val_h)
                else:
                    hum_arr.append(None)

            rooms_hist[room["id"]] = {
                "temp_ist": ist_arr,
                "temp_soll": soll_arr,
                "humidity": hum_arr,
            }

    return {"hours": hours, "labels": labels, "rooms": rooms_hist, "demo_mode": True}


def build_climate_history(ha_service, hours=24):
    """Liefert stündlichen Verlauf (IST-Temp, SOLL-Temp, Luftfeuchtigkeit) pro Raum."""
    overview, err = build_climate_overview(ha_service)
    if err is not None:
        return None, err

    hours = max(1, min(72, int(hours)))
    if overview.get("demo_mode"):
        return _build_demo_history(overview, hours), None

    now_dt = datetime.datetime.now()
    end_hour = now_dt.replace(minute=0, second=0, microsecond=0)
    start_hour = end_hour - datetime.timedelta(hours=hours)
    num_points = hours + 1
    bucket_starts = [start_hour + datetime.timedelta(hours=i) for i in range(num_points)]
    labels = [dt.strftime("%H:%M") for dt in bucket_starts]
    one_hour = datetime.timedelta(hours=1)

    all_eids = []
    for fl in overview.get("floors") or []:
        for room in fl.get("rooms") or []:
            for eid in room.get("history_entities") or []:
                if eid not in all_eids:
                    all_eids.append(eid)

    entity_histories = {}
    if all_eids and ha_service is not None:
        filter_ids = ",".join(all_eids)
        start_iso = start_hour.strftime("%Y-%m-%dT%H:%M:%S")
        end_iso = now_dt.strftime("%Y-%m-%dT%H:%M:%S")
        endpoint = f"/api/history/period/{start_iso}?filter_entity_id={filter_ids}&end_time={end_iso}"
        try:
            hist_resp, hist_code = ha_service._make_request(endpoint, method="GET")
            if hist_code == 200 and isinstance(hist_resp, list):
                for sublist in hist_resp:
                    if isinstance(sublist, list) and sublist:
                        eid = sublist[0].get("entity_id")
                        if eid:
                            entity_histories[eid] = sublist
        except Exception:
            entity_histories = {}

    rooms_hist = {}
    for fl in overview.get("floors") or []:
        for room in fl.get("rooms") or []:
            if not room.get("has_devices"):
                continue

            thermostat_ids = [t["entity_id"] for t in room.get("thermostats") or []]
            temp_ids = [s["entity_id"] for s in room.get("temp_sensors") or []]
            hum_ids = [h["entity_id"] for h in room.get("humidity_sensors") or []]

            ist_arr = [None] * num_points
            soll_arr = [None] * num_points
            hum_arr = [None] * num_points

            def _collect_series(eids, mode):
                pts = []
                for eid in eids:
                    for item in entity_histories.get(eid, []):
                        if not isinstance(item, dict):
                            continue
                        ts = _parse_ha_ts(item.get("last_updated") or item.get("last_changed") or "")
                        if ts is None:
                            continue
                        attrs = item.get("attributes") or {}
                        if mode == "climate_ist":
                            v = _to_float(attrs.get("current_temperature"))
                        elif mode == "climate_soll":
                            v = _to_float(attrs.get("temperature"))
                        elif mode == "climate_hum":
                            v = _to_float(attrs.get("current_humidity"))
                        else:
                            v = _to_float(item.get("state"))
                        if v is not None:
                            pts.append((ts, v))
                return pts

            ist_pts = _collect_series(thermostat_ids, "climate_ist") or _collect_series(temp_ids, "sensor")
            soll_pts = _collect_series(thermostat_ids, "climate_soll")
            hum_pts = _collect_series(hum_ids, "sensor") or _collect_series(thermostat_ids, "climate_hum")

            for idx, b_start in enumerate(bucket_starts):
                b_end = b_start + one_hour
                iv = [v for ts, v in ist_pts if b_start <= ts < b_end]
                sv = [v for ts, v in soll_pts if b_start <= ts < b_end]
                hv = [v for ts, v in hum_pts if b_start <= ts < b_end]
                if iv:
                    ist_arr[idx] = round(sum(iv) / len(iv), 1)
                if sv:
                    soll_arr[idx] = round(sum(sv) / len(sv), 1)
                if hv:
                    hum_arr[idx] = round(sum(hv) / len(hv), 0)

            if ist_arr[-1] is None and room.get("current_temperature") is not None:
                ist_arr[-1] = round(room["current_temperature"], 1)
            if soll_arr[-1] is None and room.get("target_temperature") is not None:
                soll_arr[-1] = round(room["target_temperature"], 1)
            if hum_arr[-1] is None and room.get("humidity") is not None:
                hum_arr[-1] = round(room["humidity"], 0)

            if room.get("current_temperature") is not None or room.get("humidity") is not None:
                rooms_hist[room["id"]] = {
                    "temp_ist": ist_arr,
                    "temp_soll": soll_arr,
                    "humidity": hum_arr,
                }

    return {"hours": hours, "labels": labels, "rooms": rooms_hist, "demo_mode": False}, None


def register_climate_cockpit_routes(app, ha_service, is_section_authorized):
    """Registriert die API-Endpunkte für das Wohnraum- & Klima-Cockpit."""

    def _check_read_auth():
        if callable(is_section_authorized):
            if not (
                is_section_authorized("system")
                or is_section_authorized("house")
                or is_section_authorized("heating")
            ):
                return jsonify({"error": "LCARS Zugriff verweigert"}), 403
        return None

    def _check_control_auth():
        if callable(is_section_authorized):
            if not (
                is_section_authorized("system")
                or is_section_authorized("house")
                or is_section_authorized("heating")
                or is_section_authorized("homeassistant")
            ):
                return jsonify({"success": False, "error": "LCARS Zugriff verweigert"}), 403
        return None

    @app.route("/api/house/climate-overview", methods=["GET"])
    def api_house_climate_overview():
        denied = _check_read_auth()
        if denied is not None:
            return denied
        try:
            overview, err = build_climate_overview(ha_service)
            if err is not None:
                return jsonify({"ok": False, "error": f"Home Assistant Fehler: {err}"}), 502
            return jsonify(overview)
        except Exception as exc:
            return jsonify({"ok": False, "error": str(exc)}), 500

    @app.route("/api/house/climate-history", methods=["GET"])
    def api_house_climate_history():
        denied = _check_read_auth()
        if denied is not None:
            return denied
        raw_hours = request.args.get("hours")
        if raw_hours is None:
            hours = 24
        else:
            try:
                hours = int(raw_hours)
            except (ValueError, TypeError):
                return jsonify({"error": "invalid hours"}), 400
            hours = max(1, min(72, hours))
        try:
            hist, err = build_climate_history(ha_service, hours=hours)
            if err is not None:
                return jsonify({"error": f"Home Assistant Fehler: {err}"}), 502
            return jsonify(hist)
        except Exception as exc:
            return jsonify({"error": str(exc)}), 500

    @app.route("/api/house/light", methods=["POST"])
    def api_house_light_control():
        denied = _check_control_auth()
        if denied is not None:
            return denied
        body = request.get_json(silent=True) or {}
        action = str(body.get("action") or "toggle").strip().lower()
        entity_ids = body.get("entity_ids")
        single_eid = body.get("entity_id")
        if isinstance(single_eid, str) and single_eid.strip():
            entity_ids = [single_eid.strip()]
        if not isinstance(entity_ids, list) or not entity_ids:
            return jsonify({"success": False, "error": "entity_id oder entity_ids erforderlich"}), 400

        clean_eids = [str(e).strip() for e in entity_ids if isinstance(e, str) and e.strip().startswith("light.")]
        if not clean_eids:
            return jsonify({"success": False, "error": "Keine gültige light.* entity_id"}), 400

        brightness_pct = _to_float(body.get("brightness_pct"))
        if brightness_pct is not None:
            brightness_pct = max(0, min(100, int(round(brightness_pct))))

        # Demo-Modus falls HA nicht konfiguriert
        ha_configured = bool(ha_service and ha_service.get_config(safe=True).get("configured"))
        if not ha_configured:
            with _DEMO_LOCK:
                results = []
                for eid in clean_eids:
                    entry = _DEMO_STATE["lights"].setdefault(eid, {"on": False, "brightness_pct": 100, "has_brightness": True})
                    if brightness_pct is not None:
                        entry["on"] = brightness_pct > 0
                        entry["brightness_pct"] = brightness_pct if brightness_pct > 0 else entry.get("brightness_pct", 100)
                    elif action == "on":
                        entry["on"] = True
                    elif action == "off":
                        entry["on"] = False
                    else:
                        entry["on"] = not entry["on"]
                    results.append({"entity_id": eid, "on": entry["on"], "brightness_pct": entry.get("brightness_pct")})
            return jsonify({"success": True, "demo_mode": True, "results": results})

        # Echter HA-Aufruf
        svc = "toggle"
        svc_data = {"entity_id": clean_eids if len(clean_eids) > 1 else clean_eids[0]}
        if brightness_pct is not None:
            if brightness_pct <= 0:
                svc = "turn_off"
            else:
                svc = "turn_on"
                svc_data["brightness_pct"] = brightness_pct
        elif action == "on":
            svc = "turn_on"
        elif action == "off":
            svc = "turn_off"

        res = ha_service.call_service("light", svc, svc_data)
        if not isinstance(res, dict) or not res.get("success"):
            err_msg = res.get("error", "Home Assistant Service-Fehler") if isinstance(res, dict) else "Service-Fehler"
            return jsonify({"success": False, "error": err_msg}), 502
        return jsonify({"success": True, "demo_mode": False, "entity_ids": clean_eids, "action": svc})

    @app.route("/api/house/climate-setpoint", methods=["POST"])
    def api_house_climate_setpoint():
        denied = _check_control_auth()
        if denied is not None:
            return denied
        body = request.get_json(silent=True) or {}
        eid = str(body.get("entity_id") or "").strip()
        if not eid.startswith("climate."):
            return jsonify({"success": False, "error": "Gültige climate.* entity_id erforderlich"}), 400
        temp = _to_float(body.get("temperature"))
        if temp is None:
            return jsonify({"success": False, "error": "temperature muss numerisch sein"}), 400
        temp = round(temp * 2.0) / 2.0

        ha_configured = bool(ha_service and ha_service.get_config(safe=True).get("configured"))
        if not ha_configured:
            temp = max(5.0, min(30.0, temp))
            with _DEMO_LOCK:
                st = _DEMO_STATE["thermostats"].setdefault(eid, {"current": 20.0, "target": 20.0, "state": "idle", "hvac_action": "idle"})
                st["target"] = temp
                is_heat = temp > st["current"] + 0.05
                st["state"] = "heat" if is_heat else "idle"
                st["hvac_action"] = "heating" if is_heat else "idle"
            return jsonify({"success": True, "demo_mode": True, "entity_id": eid, "target_temperature": temp})

        # Gegen HA min/max prüfen und setzen
        resp, code = ha_service._make_request(f"/api/states/{eid}", method="GET")
        if code != 200 or not isinstance(resp, dict):
            return jsonify({"success": False, "error": f"Thermostat {eid} nicht gefunden"}), 404
        attrs = resp.get("attributes") or {}
        min_t = _to_float(attrs.get("min_temp")) or 5.0
        max_t = _to_float(attrs.get("max_temp")) or 30.0
        if temp < min_t or temp > max_t:
            return jsonify({"success": False, "error": f"Temperatur außerhalb {min_t}..{max_t} °C"}), 400

        res = ha_service.call_service("climate", "set_temperature", {"entity_id": eid, "temperature": float(temp)})
        if not isinstance(res, dict) or not res.get("success"):
            err_msg = res.get("error", "Home Assistant Service-Fehler") if isinstance(res, dict) else "Service-Fehler"
            return jsonify({"success": False, "error": err_msg}), 502
        return jsonify({"success": True, "demo_mode": False, "entity_id": eid, "target_temperature": float(temp)})
