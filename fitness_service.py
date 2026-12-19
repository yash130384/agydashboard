#!/usr/bin/env python3
"""
Fitness Service for LCARS System Dashboard.
Verwaltet:
- Google Fit REST API Abfragen & Token Refresh
- Persistierung in PostgreSQL 'fitnessvault' (Tabellen fitness_snapshots, fitness_daily_summary)
- Synchronisierung von Home Assistant Sensoren (sensor.fitness_*)
- Aggregation von Vitaldaten und Historie für das Dashboard
"""

import datetime
import json
import logging
import math
import os
import sqlite3
import subprocess
import threading
import time
import requests

logger = logging.getLogger("fitness_service")

_local_cfg = {}
try:
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "config.local.json")) as _f:
        _local_cfg = json.load(_f).get("google_fit", {})
except Exception:
    pass

CLIENT_ID = os.environ.get("GOOGLE_FIT_CLIENT_ID") or _local_cfg.get("client_id", "")
CLIENT_SECRET = os.environ.get("GOOGLE_FIT_CLIENT_SECRET") or _local_cfg.get("client_secret", "")
TOKEN_FILE = os.path.expanduser("~/.hermes/google_fit_token.json")
PG_DB = "fitnessvault"
PG_USER = "teleuser"

class FitnessService:
    def __init__(self, token_file=TOKEN_FILE):
        self.token_file = token_file
        self.lock = threading.Lock()
        self._last_sync_time = 0
        self._cached_summary = None

    def _execute_psql(self, sql, raw_output=False):
        """Führt SQL-Befehle sicher über das System psql-Tool aus."""
        cmd = ["psql", "-U", PG_USER, "-d", PG_DB, "-v", "ON_ERROR_STOP=1"]
        if raw_output:
            cmd.extend(["-t", "-A"])
        cmd.extend(["-c", sql])
        try:
            res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, check=True)
            return res.stdout
        except subprocess.CalledProcessError as e:
            logger.error(f"psql error: {e.stderr}")
            return None

    def _get_access_token(self):
        if not os.path.exists(self.token_file):
            return None
        try:
            with open(self.token_file, "r") as f:
                tokens = json.load(f)
            
            refresh_token = tokens.get("refresh_token")
            if not refresh_token:
                return tokens.get("access_token")

            # Refresh token proactively
            url = "https://oauth2.googleapis.com/token"
            data = {
                "client_id": CLIENT_ID,
                "client_secret": CLIENT_SECRET,
                "refresh_token": refresh_token,
                "grant_type": "refresh_token"
            }
            r = requests.post(url, data=data, timeout=10)
            res = r.json()
            if "access_token" in res:
                tokens["access_token"] = res["access_token"]
                with open(self.token_file, "w") as f:
                    json.dump(tokens, f, indent=2)
                return res["access_token"]
            return tokens.get("access_token")
        except Exception as e:
            logger.error(f"Token refresh failed: {e}")
            return None

    def fetch_google_fit_daily(self, days=90):
        """Holt aggregierte Tagesdaten der letzten N Tage aus Google Fit."""
        token = self._get_access_token()
        if not token:
            return None

        headers = {
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json"
        }

        now = datetime.datetime.now()
        start = now - datetime.timedelta(days=days)
        start_midnight = datetime.datetime(start.year, start.month, start.day)
        start_ms = int(start_midnight.timestamp() * 1000)
        end_ms = int(now.timestamp() * 1000)

        # 1. Schritte
        # 2. Puls
        # 3. Kalorien
        # 4. Schlaf
        metrics = [
            {"dataTypeName": "com.google.step_count.delta"},
            {"dataTypeName": "com.google.heart_rate.bpm"},
            {"dataTypeName": "com.google.calories.expended"},
            {"dataTypeName": "com.google.sleep.segment"}
        ]

        body = {
            "aggregateBy": metrics,
            "bucketByTime": {"durationMillis": 86400000},
            "startTimeMillis": start_ms,
            "endTimeMillis": end_ms
        }

        url = "https://fitness.googleapis.com/fitness/v1/users/me/dataset:aggregate"
        try:
            r = requests.post(url, headers=headers, json=body, timeout=15)
            if r.status_code != 200:
                logger.error(f"Google Fit aggregate error: {r.status_code} {r.text}")
                return None
            data = r.json()
        except Exception as e:
            logger.error(f"Google Fit request failed: {e}")
            return None

        daily_records = []
        for bucket in data.get("bucket", []):
            b_start = int(bucket.get("startTimeMillis", 0)) / 1000.0
            day_str = datetime.datetime.fromtimestamp(b_start).strftime("%Y-%m-%d")

            steps = 0
            cals = 0.0
            bpm_vals = []
            sleep_minutes = 0

            for ds in bucket.get("dataset", []):
                dt_id = ds.get("dataSourceId", "")
                for pt in ds.get("point", []):
                    # Schritte
                    if "step_count" in dt_id or "step" in str(pt):
                        for val in pt.get("value", []):
                            steps += val.get("intVal", 0)
                    # Herzfrequenz
                    elif "heart_rate" in dt_id:
                        for val in pt.get("value", []):
                            v = val.get("fpVal")
                            if v:
                                bpm_vals.append(v)
                    # Kalorien
                    elif "calories" in dt_id:
                        for val in pt.get("value", []):
                            cals += val.get("fpVal", 0.0)

            daily_records.append({
                "day": day_str,
                "steps": steps,
                "calories_burned": round(cals, 1),
                "avg_heart_rate": round(sum(bpm_vals) / len(bpm_vals), 1) if bpm_vals else None,
                "min_heart_rate": round(min(bpm_vals), 1) if bpm_vals else None,
                "max_heart_rate": round(max(bpm_vals), 1) if bpm_vals else None,
                "sleep_minutes": 0
            })

        # Schlafdaten aus Xiaomi Rohdatenstrom (raw:com.google.sleep.segment:com.xiaomi.wearable:health_platform) einlesen
        try:
            sleep_url = f"https://fitness.googleapis.com/fitness/v1/users/me/dataSources/raw:com.google.sleep.segment:com.xiaomi.wearable:health_platform/datasets/{start_ms * 1_000_000}-{end_ms * 1_000_000}"
            sr = requests.get(sleep_url, headers=headers, timeout=10)
            if sr.status_code == 200:
                s_pts = sr.json().get("point", [])
                sleep_by_day = {}
                for pt in s_pts:
                    st_sec = int(pt.get("startTimeNanos", 0)) / 1e9
                    et_sec = int(pt.get("endTimeNanos", 0)) / 1e9
                    d_str = datetime.datetime.fromtimestamp(st_sec).strftime("%Y-%m-%d")
                    dur_m = max(0, int((et_sec - st_sec) / 60))
                    sleep_by_day[d_str] = sleep_by_day.get(d_str, 0) + dur_m

                for rec in daily_records:
                    if rec["day"] in sleep_by_day:
                        rec["sleep_minutes"] = sleep_by_day[rec["day"]]
        except Exception as e:
            logger.error(f"Error fetching raw sleep segments: {e}")

        return daily_records

    def save_to_postgres(self, records):
        """Speichert Tageszusammenfassungen in 'fitness_daily_summary'."""
        if not records:
            return False

        for rec in records:
            day = rec["day"]
            steps = rec["steps"]
            cals = rec["calories_burned"]
            avg_bpm = f"{rec['avg_heart_rate']}" if rec["avg_heart_rate"] is not None else "NULL"
            min_bpm = f"{rec['min_heart_rate']}" if rec["min_heart_rate"] is not None else "NULL"
            max_bpm = f"{rec['max_heart_rate']}" if rec["max_heart_rate"] is not None else "NULL"
            sleep_m = rec["sleep_minutes"]

            sql = f"""
            INSERT INTO fitness_daily_summary (day, steps, calories_burned, avg_heart_rate, min_heart_rate, max_heart_rate, sleep_minutes, updated_at)
            VALUES ('{day}', {steps}, {cals}, {avg_bpm}, {min_bpm}, {max_bpm}, {sleep_m}, NOW())
            ON CONFLICT (day) DO UPDATE SET
                steps = EXCLUDED.steps,
                calories_burned = EXCLUDED.calories_burned,
                avg_heart_rate = EXCLUDED.avg_heart_rate,
                min_heart_rate = EXCLUDED.min_min_heart_rate,
                max_heart_rate = EXCLUDED.max_heart_rate,
                sleep_minutes = EXCLUDED.sleep_minutes,
                updated_at = NOW();
            """.replace("min_min_heart_rate", "min_heart_rate")
            self._execute_psql(sql)
        return True

    def sync_to_home_assistant(self, today_rec):
        """Aktualisiert Home Assistant Sensoren."""
        if not today_rec:
            return False
        try:
            from ha_service import ha_service
            if not ha_service:
                return False

            steps = today_rec.get("steps", 0)
            ha_service.set_entity_state("sensor.fitness_steps", steps, {
                "unit_of_measurement": "steps",
                "friendly_name": "Fitness Schritte (Heute)",
                "icon": "mdi:walk",
                "device_class": "distance"
            })

            bpm = today_rec.get("avg_heart_rate")
            if bpm:
                ha_service.set_entity_state("sensor.fitness_heart_rate", int(bpm), {
                    "unit_of_measurement": "bpm",
                    "friendly_name": "Fitness Herzfrequenz",
                    "icon": "mdi:heart-pulse"
                })

            cals = today_rec.get("calories_burned")
            if cals:
                ha_service.set_entity_state("sensor.fitness_calories", int(cals), {
                    "unit_of_measurement": "kcal",
                    "friendly_name": "Fitness Kalorien",
                    "icon": "mdi:fire"
                })

            sleep_m = today_rec.get("sleep_minutes", 0)
            ha_service.set_entity_state("sensor.fitness_sleep", sleep_m, {
                "unit_of_measurement": "min",
                "friendly_name": "Fitness Schlafdauer",
                "icon": "mdi:bed"
            })
            return True
        except Exception as e:
            logger.error(f"HA sync error: {e}")
            return False

    def sync_all(self, days=90):
        """Führt den vollen Synchronisationszyklus aus."""
        with self.lock:
            records = self.fetch_google_fit_daily(days=days)
            if not records:
                return {"success": False, "error": "Konnte keine Daten von Google Fit abrufen"}
            
            self.save_to_postgres(records)

            today_str = datetime.datetime.now().strftime("%Y-%m-%d")
            today_rec = next((r for r in records if r["day"] == today_str), records[-1] if records else None)
            
            if today_rec:
                self.sync_to_home_assistant(today_rec)

            self._last_sync_time = time.time()
            return {"success": True, "records_synced": len(records), "today": today_rec}

    @staticmethod
    def calculate_traffic_light(bpm):
        if bpm is None:
            return {"status": "unknown", "color": "#888888", "label": "KEIN SIGNAL", "level": 0}
        try:
            bpm = float(bpm)
        except (ValueError, TypeError):
            return {"status": "unknown", "color": "#888888", "label": "KEIN SIGNAL", "level": 0}

        if 50 <= bpm <= 80:
            return {"status": "green", "color": "#44dd88", "label": "OPTIMAL (50-80 BPM)", "level": 1}
        elif 81 <= bpm <= 100:
            return {"status": "yellow", "color": "#ffcc00", "label": "ERHÖHT (81-100 BPM)", "level": 2}
        elif bpm > 100:
            return {"status": "red", "color": "#ff4444", "label": "HOCH (>100 BPM)", "level": 3}
        else:
            return {"status": "blue", "color": "#44aaff", "label": "NIEDRIG (<50 BPM)", "level": 1}

    def get_heart_rate_history(self, hours=24):
        """Holt Herzfrequenzverlauf der letzten 24h aus HA-Recorder SQLite DB."""
        db_path = "/home/cb/.homeassistant/home-assistant_v2.db"
        history = []
        if os.path.exists(db_path):
            try:
                now_ts = time.time()
                since_ts = now_ts - (hours * 3600)
                conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
                cur = conn.cursor()
                cur.execute("""
                    SELECT s.state, s.last_updated_ts
                    FROM states s
                    JOIN states_meta m ON s.metadata_id = m.metadata_id
                    WHERE m.entity_id = 'sensor.handy_heart_rate'
                      AND s.last_updated_ts >= ?
                      AND s.state NOT IN ('unavailable', 'unknown')
                    ORDER BY s.last_updated_ts ASC
                """, (since_ts,))
                for state_val, ts in cur.fetchall():
                    try:
                        history.append({
                            "timestamp": ts,
                            "time_str": datetime.datetime.fromtimestamp(ts).strftime("%H:%M"),
                            "bpm": round(float(state_val), 1)
                        })
                    except (ValueError, TypeError):
                        continue
                conn.close()
            except Exception as e:
                logger.error(f"Error querying heart rate history from HA sqlite: {e}")
        return history

    def get_location_history(self, hours=24, limit=30):
        """Holt Standortverlauf der letzten 24h aus HA-Recorder SQLite DB."""
        db_path = "/home/cb/.homeassistant/home-assistant_v2.db"
        locations = []
        if os.path.exists(db_path):
            try:
                now_ts = time.time()
                since_ts = now_ts - (hours * 3600)
                conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
                cur = conn.cursor()
                cur.execute("""
                    SELECT s.state, s.last_updated_ts, a.shared_attrs
                    FROM states s
                    JOIN states_meta m ON s.metadata_id = m.metadata_id
                    LEFT JOIN state_attributes a ON s.attributes_id = a.attributes_id
                    WHERE m.entity_id = 'device_tracker.handy'
                      AND s.last_updated_ts >= ?
                      AND s.state NOT IN ('unavailable', 'unknown')
                    ORDER BY s.last_updated_ts DESC
                    LIMIT ?
                """, (since_ts, limit))
                for state_val, ts, attrs_str in cur.fetchall():
                    lat = None
                    lon = None
                    acc = None
                    if attrs_str:
                        try:
                            attrs = json.loads(attrs_str)
                            lat = attrs.get("latitude")
                            lon = attrs.get("longitude")
                            acc = attrs.get("gps_accuracy")
                        except Exception:
                            pass
                    loc_label = state_val
                    if lat is not None and lon is not None:
                        if 51.85 <= lat <= 51.95 and 8.35 <= lon <= 8.45:
                            loc_label = "Gütersloh"
                        else:
                            loc_label = f"{lat:.4f}°, {lon:.4f}°"
                    locations.append({
                        "timestamp": ts,
                        "time_str": datetime.datetime.fromtimestamp(ts).strftime("%H:%M:%S"),
                        "state": state_val,
                        "label": loc_label,
                        "latitude": lat,
                        "longitude": lon,
                        "accuracy": acc
                    })
                conn.close()
            except Exception as e:
                logger.error(f"Error querying location history from HA sqlite: {e}")
        return locations

    @staticmethod
    def haversine_distance(lat1, lon1, lat2, lon2):
        """Berechnet Distanz in Kilometern zwischen zwei GPS-Punkten via Haversine."""
        R = 6371.0
        dlat = math.radians(lat2 - lat1)
        dlon = math.radians(lon2 - lon1)
        a = (math.sin(dlat / 2.0) ** 2 +
             math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) *
             math.sin(dlon / 2.0) ** 2)
        c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))
        return R * c

    def get_location_track(self, range_str="day"):
        """Holt GPS-Pfadverlauf (Polyline) und Metriken für device_tracker.handy (Tag/Woche)."""
        is_week = str(range_str).lower().strip() in ("week", "7d", "7days", "woche")
        hours = 168 if is_week else 24
        normalized_range = "week" if is_week else "day"

        db_path = "/home/cb/.homeassistant/home-assistant_v2.db"
        raw_points = []
        if os.path.exists(db_path):
            try:
                now_ts = time.time()
                since_ts = now_ts - (hours * 3600)
                conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
                cur = conn.cursor()
                cur.execute("""
                    SELECT s.state, s.last_updated_ts, a.shared_attrs
                    FROM states s
                    JOIN states_meta m ON s.metadata_id = m.metadata_id
                    LEFT JOIN state_attributes a ON s.attributes_id = a.attributes_id
                    WHERE m.entity_id = 'device_tracker.handy'
                      AND s.last_updated_ts >= ?
                      AND s.state NOT IN ('unavailable', 'unknown')
                    ORDER BY s.last_updated_ts ASC
                """, (since_ts,))
                for state_val, ts, attrs_str in cur.fetchall():
                    lat = None
                    lon = None
                    acc = None
                    speed = None
                    alt = None
                    if attrs_str:
                        try:
                            attrs = json.loads(attrs_str)
                            lat = attrs.get("latitude")
                            lon = attrs.get("longitude")
                            acc = attrs.get("gps_accuracy")
                            speed = attrs.get("speed")
                            alt = attrs.get("altitude")
                        except Exception:
                            pass
                    if lat is not None and lon is not None:
                        try:
                            lat = float(lat)
                            lon = float(lon)
                            if -90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0 and not (lat == 0.0 and lon == 0.0):
                                loc_label = state_val
                                if 51.85 <= lat <= 51.95 and 8.35 <= lon <= 8.45:
                                    loc_label = "Gütersloh"
                                elif 53.68 <= lat <= 53.76 and 9.94 <= lon <= 10.04:
                                    loc_label = "Norderstedt"
                                else:
                                    loc_label = f"{lat:.4f}°, {lon:.4f}°"
                                raw_points.append({
                                    "timestamp": ts,
                                    "time_str": datetime.datetime.fromtimestamp(ts).strftime("%H:%M:%S"),
                                    "datetime_str": datetime.datetime.fromtimestamp(ts).strftime("%d.%m. %H:%M"),
                                    "state": state_val,
                                    "label": loc_label,
                                    "lat": round(lat, 6),
                                    "lon": round(lon, 6),
                                    "accuracy": round(float(acc), 1) if acc is not None else None,
                                    "speed": round(float(speed), 1) if speed is not None else None,
                                    "altitude": round(float(alt), 1) if alt is not None else None
                                })
                        except (ValueError, TypeError):
                            continue
                conn.close()
            except Exception as e:
                logger.error(f"Error querying location track from HA sqlite: {e}")

        # Bereinigung von GPS-Jumps und Akkumulierung der Gesamtdistanz
        cleaned_points = []
        total_km = 0.0
        prev_point = None

        for p in raw_points:
            # Filter unrealistische Genauigkeiten (Cell-Tower Fallbacks > 1000m)
            if p.get("accuracy") is not None and p["accuracy"] > 1000:
                continue

            if prev_point is not None:
                dist = self.haversine_distance(prev_point["lat"], prev_point["lon"], p["lat"], p["lon"])
                dt = p["timestamp"] - prev_point["timestamp"]
                # Glitch-Filter: Geschwindigkeit > 300 km/h bei mehr als 500m Sprung in kurzer Zeit
                if dt > 0 and dist > 0.5:
                    speed_kmh = (dist / dt) * 3600.0
                    if speed_kmh > 300.0:
                        continue
                # Nur Distanzen über 10m (0.01 km) aufaddieren, um Drift-Jitter zu vermeiden
                if dist >= 0.01:
                    total_km += dist

            cleaned_points.append(p)
            prev_point = p

        # Fallback: Falls keine Punkte in SQLite, prüfe Live-Tracker
        if not cleaned_points:
            try:
                live = self.get_live_telemetry()
                loc = live.get("location", {})
                if loc.get("latitude") is not None and loc.get("longitude") is not None:
                    p = {
                        "timestamp": time.time(),
                        "time_str": datetime.datetime.now().strftime("%H:%M:%S"),
                        "datetime_str": datetime.datetime.now().strftime("%d.%m. %H:%M"),
                        "state": loc.get("state") or "unknown",
                        "label": loc.get("label") or "Live Standort",
                        "lat": round(float(loc["latitude"]), 6),
                        "lon": round(float(loc["longitude"]), 6),
                        "accuracy": round(float(loc.get("accuracy", 10)), 1),
                        "speed": 0.0,
                        "altitude": None
                    }
                    cleaned_points.append(p)
            except Exception as e:
                logger.error(f"Error getting live location fallback for track: {e}")

        last_loc = cleaned_points[-1] if cleaned_points else None
        start_loc = cleaned_points[0] if cleaned_points else None

        return {
            "success": True,
            "range": normalized_range,
            "hours": hours,
            "total_distance_km": round(total_km, 2),
            "point_count": len(cleaned_points),
            "start_location": start_loc,
            "last_location": last_loc,
            "points": cleaned_points,
            "sync_time": datetime.datetime.now().strftime("%H:%M:%S")
        }

    def get_live_telemetry(self):
        """Holt Live-Telemetriedaten (Puls, Ampel, Akku, Mi-Band, Standort) aus Home Assistant & Recorder."""
        try:
            from ha_service import ha_service
            raw_states = ha_service.get_all_states()
            states = {s.get("entity_id"): s for s in raw_states if isinstance(s, dict) and "entity_id" in s}
        except Exception as e:
            logger.error(f"Error fetching states from ha_service: {e}")
            states = {}

        # Live Heart Rate
        hr_sensor = states.get("sensor.handy_heart_rate", {})
        live_bpm = None
        try:
            val = hr_sensor.get("state")
            if val not in (None, "unknown", "unavailable"):
                live_bpm = round(float(val), 1)
        except (ValueError, TypeError):
            pass

        # Traffic Light
        traffic = self.calculate_traffic_light(live_bpm)

        # Battery
        bat_sensor = states.get("sensor.handy_battery_level", {})
        battery_level = None
        try:
            val = bat_sensor.get("state")
            if val not in (None, "unknown", "unavailable"):
                battery_level = int(float(val))
        except (ValueError, TypeError):
            pass

        # Bluetooth & Mi Band
        bt_sensor = states.get("sensor.handy_bluetooth_connection", {})
        bt_attrs = bt_sensor.get("attributes", {})
        connected_devs = bt_attrs.get("connected_paired_devices", [])
        band_connected = False
        band_name = "Nicht verbunden"
        for dev in connected_devs:
            if any(k in dev for k in ["Band", "Smart Band", "Xiaomi"]):
                band_connected = True
                band_name = dev
                break

        # Location / Tracker
        tracker = states.get("device_tracker.handy", {})
        tracker_state = tracker.get("state", "unknown")
        tracker_attrs = tracker.get("attributes", {})
        latitude = tracker_attrs.get("latitude")
        longitude = tracker_attrs.get("longitude")
        accuracy = tracker_attrs.get("gps_accuracy")

        # Location label
        location_label = tracker_state
        if latitude is not None and longitude is not None:
            if 51.85 <= latitude <= 51.95 and 8.35 <= longitude <= 8.45:
                location_label = "Gütersloh"
            else:
                location_label = f"{latitude:.4f}°, {longitude:.4f}°"

        # Steps & Sleep from companion sensors if available
        steps_sensor = states.get("sensor.handy_daily_steps", {})
        steps = None
        try:
            val = steps_sensor.get("state")
            if val not in (None, "unknown", "unavailable"):
                steps = int(float(val))
        except (ValueError, TypeError):
            pass

        sleep_sensor = states.get("sensor.handy_sleep_duration", {})
        sleep_minutes = None
        try:
            val = sleep_sensor.get("state")
            if val not in (None, "unknown", "unavailable"):
                sleep_minutes = int(float(val))
        except (ValueError, TypeError):
            pass

        # 24h Histories
        hr_history = self.get_heart_rate_history(hours=24)
        if not hr_history and live_bpm is not None:
            hr_history = [{
                "timestamp": time.time(),
                "time_str": datetime.datetime.now().strftime("%H:%M"),
                "bpm": live_bpm
            }]

        resting_hr = None
        if hr_history:
            bpms = [h["bpm"] for h in hr_history if h.get("bpm") is not None and h["bpm"] >= 40]
            if bpms:
                resting_hr = round(min(bpms), 1)
        if resting_hr is None and live_bpm is not None:
            resting_hr = round(live_bpm, 1)

        location_history = self.get_location_history(hours=24)
        if not location_history and latitude is not None and longitude is not None:
            location_history = [{
                "timestamp": time.time(),
                "time_str": datetime.datetime.now().strftime("%H:%M:%S"),
                "state": tracker_state,
                "label": location_label,
                "latitude": latitude,
                "longitude": longitude,
                "accuracy": accuracy
            }]

        return {
            "heart_rate": live_bpm,
            "resting_heart_rate": resting_hr,
            "traffic_light": traffic,
            "battery_level": battery_level,
            "band_connected": band_connected,
            "band_name": band_name,
            "location": {
                "state": tracker_state,
                "label": location_label,
                "latitude": latitude,
                "longitude": longitude,
                "accuracy": accuracy
            },
            "steps": steps,
            "sleep_minutes": sleep_minutes,
            "heart_rate_history": hr_history,
            "location_history": location_history,
            "updated_at": datetime.datetime.now().isoformat()
        }

    def get_sleep_details(self):
        """Ermittelt Schlaf-Telemetrie (letzte Nacht) aus HA/Health Connect Sensoren."""
        from ha_service import ha_service
        sleep_info = {
            "duration_minutes": 0,
            "duration_str": "--",
            "bedtime": None,
            "wakeuptime": None,
            "deep_sleep_minutes": None,
            "light_sleep_minutes": None,
            "rem_sleep_minutes": None,
            "sleep_quality": "Unbekannt",
            "sleep_score": None
        }

        try:
            raw_states = ha_service.get_all_states() if ha_service else []
            states = {s.get("entity_id"): s for s in raw_states if isinstance(s, dict) and "entity_id" in s}
        except Exception as e:
            logger.error(f"Error fetching states in get_sleep_details: {e}")
            states = {}
        sleep_sensor = states.get("sensor.handy_sleep_duration", {})
        val = sleep_sensor.get("state")
        attrs = sleep_sensor.get("attributes", {})

        if val not in (None, "unknown", "unavailable"):
            try:
                sleep_info["duration_minutes"] = int(float(val))
            except (ValueError, TypeError):
                pass

        # Falls keine Dauer aus Sensor, aus Postgres (letzter erfasster Eintrag)
        if not sleep_info["duration_minutes"]:
            sql = "SELECT sleep_minutes FROM fitness_daily_summary WHERE sleep_minutes > 0 ORDER BY day DESC LIMIT 1;"
            raw = self._execute_psql(sql, raw_output=True)
            if raw and raw.strip():
                try:
                    sleep_info["duration_minutes"] = int(float(raw.strip()))
                except (ValueError, TypeError):
                    pass

        m = sleep_info["duration_minutes"]
        if m > 0:
            sleep_info["duration_str"] = f"{m // 60}h {m % 60}m"
            if m >= 450: # >= 7.5h
                sleep_info["sleep_quality"] = "Sehr gut (Erholt)"
                sleep_info["sleep_score"] = 92
            elif m >= 390: # >= 6.5h
                sleep_info["sleep_quality"] = "Gut (Ausreichend)"
                sleep_info["sleep_score"] = 80
            elif m >= 300: # >= 5h
                sleep_info["sleep_quality"] = "Mäßig (Schlafdefizit)"
                sleep_info["sleep_score"] = 62
            else:
                sleep_info["sleep_quality"] = "Kritisch (Zu wenig)"
                sleep_info["sleep_score"] = 40

        # Optional: Einschlaf- / Aufwachzeiten aus Attributen oder Sensoren
        for k in ("bedtime", "bed_time", "sleep_start", "start_time"):
            if k in attrs:
                sleep_info["bedtime"] = str(attrs[k])
                break
        for k in ("wakeuptime", "wake_time", "sleep_end", "end_time"):
            if k in attrs:
                sleep_info["wakeuptime"] = str(attrs[k])
                break

        return sleep_info

    def get_trends(self, period="7d"):
        """
        Holt historische Daten und Trends für:
        - 7d (7 Tage, täglich)
        - 4w / 30d (4 Wochen / 28-30 Tage)
        - 3m / 90d (3 Monate / 90 Tage)
        """
        days_map = {
            "7d": 7,
            "7": 7,
            "4w": 30,
            "28d": 28,
            "30d": 30,
            "30": 30,
            "3m": 90,
            "90d": 90,
            "90": 90
        }
        limit_days = days_map.get(str(period).lower(), 7)

        sql = f"""
        SELECT json_agg(t) FROM (
            SELECT day, steps, calories_burned, avg_heart_rate, min_heart_rate, max_heart_rate, sleep_minutes
            FROM fitness_daily_summary
            ORDER BY day DESC
            LIMIT {limit_days}
        ) t;
        """
        raw = self._execute_psql(sql, raw_output=True)
        records = []
        if raw and raw.strip():
            try:
                records = json.loads(raw.strip())
            except Exception as e:
                logger.error(f"JSON parse error for trends: {e}")

        # Chronologisch aufsteigend für Graphen/Charts
        chronological = list(reversed(records))

        # Berechne Trend-Durchschnitte
        avg_steps = round(sum(r.get("steps") or 0 for r in records) / len(records), 0) if records else 0
        hr_list = [r["avg_heart_rate"] for r in records if r.get("avg_heart_rate") is not None]
        avg_hr = round(sum(hr_list) / len(hr_list), 1) if hr_list else None
        sleep_list = [r["sleep_minutes"] for r in records if r.get("sleep_minutes") is not None and r["sleep_minutes"] > 0]
        avg_sleep = round(sum(sleep_list) / len(sleep_list), 0) if sleep_list else 0

        return {
            "success": True,
            "period": period,
            "days_requested": limit_days,
            "count": len(records),
            "records": chronological,
            "summary": {
                "avg_steps": int(avg_steps),
                "avg_heart_rate": avg_hr,
                "avg_sleep_minutes": int(avg_sleep),
                "avg_sleep_str": f"{int(avg_sleep // 60)}h {int(avg_sleep % 60)}m" if avg_sleep > 0 else "--"
            },
            "last_night_sleep": self.get_sleep_details()
        }

    def get_summary_and_history(self, limit=90):
        """Holt aktuelle Werte und Historie aus Postgres und verknüpft Live-Telemetrie."""
        safe_limit = max(1, min(int(limit), 180))
        sql = f"SELECT json_agg(t) FROM (SELECT day, steps, calories_burned, avg_heart_rate, min_heart_rate, max_heart_rate, sleep_minutes FROM fitness_daily_summary ORDER BY day DESC LIMIT {safe_limit}) t;"
        raw = self._execute_psql(sql, raw_output=True)
        history = []
        if raw and raw.strip():
            try:
                history = json.loads(raw.strip())
            except Exception as e:
                logger.error(f"JSON parse error for history: {e}")

        today_str = datetime.datetime.now().strftime("%Y-%m-%d")
        today_match = next((h for h in history if str(h.get("day")) == today_str), None)
        if not today_match and history:
            today_match = history[0]

        live_data = self.get_live_telemetry()
        sleep_details = self.get_sleep_details()

        return {
            "success": True,
            "today": today_match or {
                "day": today_str,
                "steps": 0,
                "calories_burned": 0,
                "avg_heart_rate": None,
                "min_heart_rate": None,
                "max_heart_rate": None,
                "sleep_minutes": 0
            },
            "history": history,
            "live": live_data,
            "sleep_details": sleep_details,
            "last_sync": self._last_sync_time
        }

fitness_service = FitnessService()
