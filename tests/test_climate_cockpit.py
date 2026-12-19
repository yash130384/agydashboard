#!/usr/bin/env python3
"""
Test Suite für das vereinheitlichte Wohnraum- & Klima-Cockpit:
- Bauphysikalische Lüftungsberechnung (Taupunkt, abs. Feuchte, Dauer, Außen-Check)
- Dynamische Raum- & Licht-Zuordnung (EG / OG / DG) inkl. neuer künftiger Lichter
- /api/house/climate-overview, /api/house/climate-history, /api/house/light, /api/house/climate-setpoint
- Hauptseite GET / enthält #livingCockpit ganz oben in #section-system
"""

import unittest
from unittest.mock import patch

from app import app
import climate_cockpit
from lcars_test_auth import create_admin_session, revoke_test_user


class TestClimateCockpit(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        sid, cls._user_id, _ = create_admin_session()
        cls.client = app.test_client()
        cls.client.set_cookie("lcars_session", sid)

    @classmethod
    def tearDownClass(cls):
        revoke_test_user(cls._user_id)

    def test_ventilation_physics_scenarios(self):
        # 1. Hohe Feuchte im Winter -> dringend kurz stoßlüften
        v_urgent = climate_cockpit.compute_ventilation_advice(
            temp_in=21.0, humidity_in=70.0, temp_out=2.0, humidity_out=85.0,
            room_id="dg_studio", room_name="Dachstudio", room_area=20.7, window_open=False
        )
        self.assertTrue(v_urgent["should_ventilate"])
        self.assertEqual(v_urgent["status"], "urgent")
        self.assertGreaterEqual(v_urgent["duration_min"], 5)
        self.assertLessEqual(v_urgent["duration_min"], 18)
        self.assertIsNotNone(v_urgent["dew_point_c"])

        # 2. Optimales Raumklima -> kein Lüften nötig
        v_ok = climate_cockpit.compute_ventilation_advice(
            temp_in=21.5, humidity_in=48.0, temp_out=4.0, humidity_out=80.0,
            room_id="eg_wohnen", room_name="Wohnzimmer", room_area=28.7, window_open=False
        )
        self.assertFalse(v_ok["should_ventilate"])
        self.assertEqual(v_ok["status"], "ok")
        self.assertEqual(v_ok["duration_min"], 0)

        # 3. Zu trockene Luft -> Hinweis
        v_dry = climate_cockpit.compute_ventilation_advice(
            temp_in=22.0, humidity_in=30.0, temp_out=0.0, humidity_out=80.0,
            room_id="eg_wohnen", room_name="Wohnzimmer"
        )
        self.assertFalse(v_dry["should_ventilate"])
        self.assertEqual(v_dry["status"], "dry")

        # 4. Sommer-Gewitter: Außenluft absoluter feuchter als innen -> nicht lüften
        v_humid_out = climate_cockpit.compute_ventilation_advice(
            temp_in=22.0, humidity_in=68.0, temp_out=27.0, humidity_out=85.0,
            room_id="eg_wohnen", room_name="Wohnzimmer"
        )
        self.assertFalse(v_humid_out["should_ventilate"])
        self.assertEqual(v_humid_out["status"], "warning_humid_out")

        # 5. Fenster bereits offen -> airing
        v_air = climate_cockpit.compute_ventilation_advice(
            temp_in=20.5, humidity_in=62.0, temp_out=5.0, humidity_out=80.0,
            room_id="dg_studio", room_name="Dachstudio", window_open=True
        )
        self.assertTrue(v_air["should_ventilate"])
        self.assertEqual(v_air["status"], "airing")

    def test_main_page_renders_cockpit_at_top_of_system(self):
        resp = self.client.get("/")
        self.assertEqual(resp.status_code, 200)
        html = resp.get_data(as_text=True)

        self.assertIn('id="livingCockpit"', html)
        self.assertIn('climate_cockpit.css', html)
        self.assertIn('climate_cockpit.js', html)
        self.assertIn('id="hcFloorTabs"', html)
        self.assertIn('id="hcFloorViewport"', html)

        # Cockpit muss VOR dem System-Status-Header innerhalb von section-system stehen
        pos_sec = html.index('id="section-system"')
        pos_cockpit = html.index('id="livingCockpit"')
        pos_sys_hdr = html.index('SYSTEM STATUS & 24H VERLAUF')
        self.assertLess(pos_sec, pos_cockpit)
        self.assertLess(pos_cockpit, pos_sys_hdr)

    def test_api_climate_overview_and_history_and_controls(self):
        ov_resp = self.client.get("/api/house/climate-overview")
        self.assertEqual(ov_resp.status_code, 200)
        ov = ov_resp.get_json()
        self.assertTrue(ov["ok"])
        self.assertEqual([f["id"] for f in ov["floors"]], ["eg", "og", "dg"])

        eg = ov["floors"][0]
        wohnen = next(r for r in eg["rooms"] if r["id"] == "eg_wohnen")
        self.assertGreaterEqual(len(wohnen["lights"]), 5)
        self.assertEqual(len(wohnen["thermostats"]), 1)

        # Licht umschalten
        light_eid = wohnen["lights"][0]["entity_id"]
        was_on = wohnen["lights"][0]["on"]
        t_resp = self.client.post("/api/house/light", json={"entity_id": light_eid, "action": "toggle"})
        self.assertEqual(t_resp.status_code, 200)
        self.assertTrue(t_resp.get_json()["success"])

        ov2 = self.client.get("/api/house/climate-overview").get_json()
        wohnen2 = next(r for r in ov2["floors"][0]["rooms"] if r["id"] == "eg_wohnen")
        now_on = next(l for l in wohnen2["lights"] if l["entity_id"] == light_eid)["on"]
        self.assertNotEqual(was_on, now_on)

        # Soll-Temperatur setzen
        clim_eid = wohnen["thermostats"][0]["entity_id"]
        sp_resp = self.client.post("/api/house/climate-setpoint", json={"entity_id": clim_eid, "temperature": 22.5})
        self.assertEqual(sp_resp.status_code, 200)
        self.assertEqual(sp_resp.get_json()["target_temperature"], 22.5)

        # Verlauf 12h abrufen
        h_resp = self.client.get("/api/house/climate-history?hours=12")
        self.assertEqual(h_resp.status_code, 200)
        hist = h_resp.get_json()
        self.assertEqual(hist["hours"], 12)
        self.assertEqual(len(hist["labels"]), 13)
        self.assertIn("eg_wohnen", hist["rooms"])
        self.assertIn("og_bad", hist["rooms"])

        # Ungültige Stunden -> 400
        bad_resp = self.client.get("/api/house/climate-history?hours=abc")
        self.assertEqual(bad_resp.status_code, 400)

    def test_dynamic_future_light_assignment_appears_in_room(self):
        # Simuliert ein neues künftiges Licht, das einem Raum (z.B. og_bad) zugeordnet wird
        fake_states = [
            {
                "entity_id": "light.spiegellicht_neu",
                "state": "on",
                "attributes": {"friendly_name": "Spiegellicht Bad", "brightness": 180, "supported_color_modes": ["brightness"]},
            },
            {
                "entity_id": "sensor.sensor_6_temperature",
                "state": "22.1",
                "attributes": {"friendly_name": "Bad Temp", "device_class": "temperature", "unit_of_measurement": "°C"},
            },
            {
                "entity_id": "sensor.sensor_6_humidity",
                "state": "67.0",
                "attributes": {"friendly_name": "Bad Feuchte", "device_class": "humidity", "unit_of_measurement": "%"},
            },
        ]
        fake_map = {
            "version": 1,
            "devices": {
                "spiegellicht_neu": {"room": "og_bad"},
                "sensor_6": {"room": "og_bad"},
            },
        }
        with patch.object(climate_cockpit, "_fetch_ha_or_demo_states", return_value=(fake_states, False, None)), \
             patch.object(climate_cockpit, "_load_state", return_value=fake_map):
            ov, err = climate_cockpit.build_climate_overview(None)
            self.assertIsNone(err)
            og = next(f for f in ov["floors"] if f["id"] == "og")
            bad = next(r for r in og["rooms"] if r["id"] == "og_bad")
            self.assertEqual([l["entity_id"] for l in bad["lights"]], ["light.spiegellicht_neu"])
            self.assertEqual(bad["lights"][0]["brightness_pct"], 71)
            self.assertTrue(bad["ventilation"]["should_ventilate"])
            self.assertEqual(bad["ventilation"]["status"], "recommended")


if __name__ == "__main__":
    unittest.main()
