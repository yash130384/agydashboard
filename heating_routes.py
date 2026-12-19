#!/usr/bin/env python3
"""
LCARS Heizungs-Routen (Kasa/Matter-Thermostate über Home Assistant).
Stellt ausschließlich Lese-Endpunkte (Status & Verlauf) sowie das Setzen von
Soll-Temperaturen bereit. Keine Automatikregeln, Zeitpläne oder HVAC-Umschaltungen.
"""

import datetime
import math
from flask import jsonify, request


FALLBACK_MIN_TEMP = 5.0
FALLBACK_MAX_TEMP = 30.0


def _to_float(value):
    """Konvertiert einen Wert sicher in float oder liefert None."""
    if value is None or isinstance(value, bool):
        return None
    try:
        num = float(value)
        if math.isnan(num) or math.isinf(num):
            return None
        return num
    except (ValueError, TypeError):
        return None


def _parse_ha_local_time(ts_str):
    """Parst einen Home-Assistant-Zeitstempel in naive lokale Zeit."""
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


def _fetch_thermostats(ha_service):
    """Liest alle climate-Thermostate mit current_temperature-Attribut aus HA."""
    resp, code = ha_service._make_request("/api/states", method="GET")
    if code != 200 or not isinstance(resp, list):
        err_msg = resp.get("error", f"HTTP {code}") if isinstance(resp, dict) else f"HTTP {code}"
        return None, err_msg

    thermostats = []
    for item in resp:
        if not isinstance(item, dict):
            continue
        entity_id = str(item.get("entity_id") or "")
        if not entity_id.startswith("climate."):
            continue
        attrs = item.get("attributes")
        if not isinstance(attrs, dict) or "current_temperature" not in attrs:
            continue

        state = str(item.get("state") or "unknown")
        friendly_name = attrs.get("friendly_name")
        name = str(friendly_name).strip() if friendly_name else entity_id

        thermostats.append({
            "entity_id": entity_id,
            "name": name,
            "state": state,
            "current_temperature": _to_float(attrs.get("current_temperature")),
            "target_temperature": _to_float(attrs.get("temperature")),
            "min_temp": _to_float(attrs.get("min_temp")),
            "max_temp": _to_float(attrs.get("max_temp")),
            "available": state not in ("unavailable", "unknown"),
        })

    thermostats.sort(key=lambda t: t["name"].casefold())
    return thermostats, None


def register_heating_routes(app, ha_service, is_section_authorized):
    """Registriert die Flask-Endpunkte für die LCARS-Sektion HEIZUNG."""

    def _check_access():
        if callable(is_section_authorized) and not is_section_authorized("heating"):
            return jsonify({"error": "LCARS Zugriff verweigert: Sektion Heizung nicht berechtigt"}), 403
        if ha_service is None:
            return jsonify({"error": "Home Assistant Service nicht verfügbar"}), 503
        return None

    @app.route("/api/heating/thermostats", methods=["GET"])
    def api_heating_thermostats():
        denied = _check_access()
        if denied is not None:
            return denied

        thermostats, err = _fetch_thermostats(ha_service)
        if err is not None:
            return jsonify({"error": f"Home Assistant Fehler: {err}"}), 502

        return jsonify({
            "thermostats": thermostats,
            "count": len(thermostats),
        })

    @app.route("/api/heating/history", methods=["GET"])
    def api_heating_history():
        denied = _check_access()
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

        thermostats, err = _fetch_thermostats(ha_service)
        if err is not None:
            return jsonify({"error": f"Home Assistant Fehler: {err}"}), 502

        # Stündliche Zeitachse (lokale Zeit), lückenlos bis zur aktuellen Stunde
        now_dt = datetime.datetime.now()
        end_hour = now_dt.replace(minute=0, second=0, microsecond=0)
        start_hour = end_hour - datetime.timedelta(hours=hours)
        num_points = hours + 1
        bucket_starts = [start_hour + datetime.timedelta(hours=i) for i in range(num_points)]
        labels = [dt.strftime("%H:%M") for dt in bucket_starts]

        # Home Assistant History abfragen (ISO-Zeitstempel ohne Zeitzone)
        entity_histories = {}
        if thermostats:
            filter_ids = ",".join(t["entity_id"] for t in thermostats)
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
                # Bei fehlender HA-Historie greift der Fallback auf den aktuellen Messwert
                entity_histories = {}

        series = []
        one_hour = datetime.timedelta(hours=1)

        for t in thermostats:
            eid = t["entity_id"]
            h_items = entity_histories.get(eid, [])

            # Historische Einträge einmalig mit lokalem Zeitstempel vorverarbeiten
            parsed_items = []
            for item in h_items:
                if not isinstance(item, dict):
                    continue
                ts = _parse_ha_local_time(item.get("last_updated") or item.get("last_changed") or "")
                if ts is None:
                    continue
                attrs = item.get("attributes") or {}
                cur_val = _to_float(attrs.get("current_temperature"))
                tgt_val = _to_float(attrs.get("temperature"))
                parsed_items.append((ts, cur_val, tgt_val))

            current_arr = [None] * num_points
            target_arr = [None] * num_points

            for idx, b_start in enumerate(bucket_starts):
                b_end = b_start + one_hour
                cur_vals = []
                tgt_vals = []
                for ts, cur_val, tgt_val in parsed_items:
                    if b_start <= ts < b_end:
                        if cur_val is not None:
                            cur_vals.append(cur_val)
                        if tgt_val is not None:
                            tgt_vals.append(tgt_val)
                if cur_vals:
                    current_arr[idx] = round(sum(cur_vals) / len(cur_vals), 1)
                if tgt_vals:
                    target_arr[idx] = round(sum(tgt_vals) / len(tgt_vals), 1)

            # Mindestens der aktuelle Messwert in der aktuellen Stunde, falls HA noch keine Historie liefert
            if current_arr[-1] is None and t["current_temperature"] is not None:
                current_arr[-1] = round(t["current_temperature"], 1)
            if target_arr[-1] is None and t["target_temperature"] is not None:
                target_arr[-1] = round(t["target_temperature"], 1)

            series.append({
                "entity_id": eid,
                "name": t["name"],
                "current": current_arr,
                "target": target_arr,
            })

        return jsonify({
            "hours": hours,
            "labels": labels,
            "series": series,
        })

    @app.route("/api/heating/setpoint", methods=["POST"])
    def api_heating_setpoint():
        denied = _check_access()
        if denied is not None:
            return denied

        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            return jsonify({"success": False, "error": "Ungültiger JSON-Body"}), 400

        entity_id = data.get("entity_id")
        if not isinstance(entity_id, str) or not entity_id.strip():
            return jsonify({"success": False, "error": "entity_id fehlt oder ist ungültig"}), 400
        entity_id = entity_id.strip()

        temp = _to_float(data.get("temperature"))
        if temp is None:
            return jsonify({"success": False, "error": "temperature fehlt oder ist nicht numerisch"}), 400

        thermostats, err = _fetch_thermostats(ha_service)
        if err is not None:
            return jsonify({"success": False, "error": f"Home Assistant Fehler: {err}"}), 502

        target_entity = next((t for t in thermostats if t["entity_id"] == entity_id), None)
        if target_entity is None:
            return jsonify({"success": False, "error": f"Unbekanntes Thermostat: {entity_id}"}), 404

        min_temp = target_entity["min_temp"] if target_entity["min_temp"] is not None else FALLBACK_MIN_TEMP
        max_temp = target_entity["max_temp"] if target_entity["max_temp"] is not None else FALLBACK_MAX_TEMP

        if temp < min_temp or temp > max_temp:
            return jsonify({
                "success": False,
                "error": f"Temperatur {temp} °C außerhalb des zulässigen Bereichs ({min_temp}..{max_temp} °C)",
            }), 400

        res = ha_service.call_service("climate", "set_temperature", {
            "entity_id": entity_id,
            "temperature": float(temp),
        })
        if not isinstance(res, dict) or not res.get("success"):
            err_detail = res.get("error", "Home Assistant Service-Fehler") if isinstance(res, dict) else "Service-Fehler"
            return jsonify({"success": False, "error": err_detail}), 502

        return jsonify({
            "success": True,
            "entity_id": entity_id,
            "target_temperature": float(temp),
        })
