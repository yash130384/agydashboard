#!/usr/bin/env python3
import unittest
from app import app, _process_cactus_prompt
from permissions_service import VALID_SECTIONS, PermissionsService
from lcars_test_auth import create_admin_session, revoke_test_user
from fitness_service import fitness_service

class TestFitnessIntegration(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        sid, cls._user_id, _ = create_admin_session()
        cls.client = app.test_client()
        cls.client.set_cookie("lcars_session", sid)

    @classmethod
    def tearDownClass(cls):
        revoke_test_user(cls._user_id)

    def test_permissions(self):
        self.assertIn("fitness", VALID_SECTIONS)
        perm = PermissionsService()
        self.assertTrue(perm.check_permission({"username": "cb"}, "fitness"))
        self.assertTrue(perm.check_permission({"allowed_services": ["personal"]}, "fitness"))
        self.assertTrue(perm.check_permission({"allowed_services": ["fitness"]}, "fitness"))

    def test_cactus_voice_navigation(self):
        res = _process_cactus_prompt("Zeige Fitness", mode="test")
        self.assertTrue(res.get("success"))
        self.assertEqual(res.get("tool_call", {}).get("arguments", {}).get("target"), "fitness")

    def test_ui_elements_in_index_html(self):
        resp = self.client.get("/")
        self.assertEqual(resp.status_code, 200)
        html = resp.get_data(as_text=True)
        self.assertIn('id="btn-cat-fitness"', html)
        self.assertIn('id="section-fitness"', html)
        self.assertIn('id="fitnessCardSteps"', html)
        self.assertIn('id="fitnessHistoryTableBody"', html)
        self.assertIn('id="personalFitnessSteps"', html)
        # Live Pulse, Traffic Light & Chart DOM elements
        self.assertIn('id="fitnessLivePulseValue"', html)
        self.assertIn('id="fitnessTrafficStatusText"', html)
        self.assertIn('id="trafficLightGreen"', html)
        self.assertIn('id="trafficLightYellow"', html)
        self.assertIn('id="trafficLightRed"', html)
        self.assertIn('id="fitnessHeartRateChart"', html)
        self.assertIn('id="fitnessLocationTableBody"', html)
        # Personal telemetry overview elements
        self.assertIn('id="personalLiveBpm"', html)
        self.assertIn('id="personalHeartRateTrafficBadge"', html)
        self.assertIn('id="personalLiveLocation"', html)
        self.assertIn('id="personalLiveBattery"', html)
        self.assertIn('id="personalLiveBandStatus"', html)
        # Sleep detail & long-term trends DOM elements
        self.assertIn('id="fitnessSleepDetailPanel"', html)
        self.assertIn('id="fitnessSleepDurationDetail"', html)
        self.assertIn('id="fitnessSleepBedtime"', html)
        self.assertIn('id="fitnessSleepWakeuptime"', html)
        self.assertIn('id="fitnessSleepQualityText"', html)
        self.assertIn('id="fitnessSleepQualityBadge"', html)
        self.assertIn('id="fitnessPeriodSwitcher"', html)
        self.assertIn('id="btnFitnessPeriod7d"', html)
        self.assertIn('id="btnFitnessPeriod4w"', html)
        self.assertIn('id="btnFitnessPeriod3m"', html)
        self.assertIn('id="fitnessSleepTrendChart"', html)
        self.assertIn('id="fitnessPulseTrendChart"', html)
        self.assertIn('id="fitnessStepsTrendChart"', html)
        # GPS Map & Location Track DOM elements
        self.assertIn('id="fitnessGpsMap"', html)
        self.assertIn('id="fitnessMapContainerPanel"', html)
        self.assertIn('id="btnFitnessMapDay"', html)
        self.assertIn('id="btnFitnessMapWeek"', html)
        self.assertIn('id="fitnessMapStatsBadge"', html)
        self.assertIn('id="fitnessMapDistanceText"', html)
        self.assertIn('id="fitnessMapPointsCountText"', html)
        self.assertIn('id="fitnessMapLastSyncText"', html)

    def test_traffic_light_calculation(self):
        calc = fitness_service.calculate_traffic_light
        self.assertEqual(calc(None)["status"], "unknown")
        self.assertEqual(calc("invalid")["status"], "unknown")
        self.assertEqual(calc(45)["status"], "blue")
        self.assertEqual(calc(72)["status"], "green")
        self.assertEqual(calc(85)["status"], "yellow")
        self.assertEqual(calc(120)["status"], "red")

    def test_api_summary_and_history(self):
        resp = self.client.get("/api/fitness/summary")
        self.assertEqual(resp.status_code, 200)
        data = resp.get_json()
        self.assertTrue(data.get("success"))
        self.assertIn("today", data)
        self.assertIn("history", data)
        self.assertIn("live", data)
        self.assertGreater(len(data["history"]), 0)

    def test_api_live(self):
        resp = self.client.get("/api/fitness/live")
        self.assertEqual(resp.status_code, 200)
        data = resp.get_json()
        self.assertTrue(data.get("success"))
        self.assertIn("live", data)
        live = data["live"]
        self.assertIn("traffic_light", live)
        self.assertIn("location", live)
        self.assertIn("heart_rate_history", live)
        self.assertIn("location_history", live)

    def test_api_trends_and_sleep(self):
        # 7 Tage
        resp = self.client.get("/api/fitness/trends?period=7d")
        self.assertEqual(resp.status_code, 200)
        d7 = resp.get_json()
        self.assertTrue(d7.get("success"))
        self.assertEqual(d7.get("period"), "7d")
        self.assertEqual(d7.get("days_requested"), 7)
        self.assertIn("records", d7)
        self.assertIn("summary", d7)
        self.assertIn("last_night_sleep", d7)

        # 4 Wochen
        resp = self.client.get("/api/fitness/trends?period=4w")
        self.assertEqual(resp.status_code, 200)
        d4w = resp.get_json()
        self.assertTrue(d4w.get("success"))
        self.assertEqual(d4w.get("days_requested"), 30)

        # 3 Monate
        resp = self.client.get("/api/fitness/trends?period=3m")
        self.assertEqual(resp.status_code, 200)
        d3m = resp.get_json()
        self.assertTrue(d3m.get("success"))
        self.assertEqual(d3m.get("days_requested"), 90)

        # Sleep Endpoint
        resp_sleep = self.client.get("/api/fitness/sleep")
        self.assertEqual(resp_sleep.status_code, 200)
        ds = resp_sleep.get_json()
        self.assertTrue(ds.get("success"))
        self.assertIn("sleep", ds)
        self.assertIn("duration_minutes", ds["sleep"])
        self.assertIn("sleep_quality", ds["sleep"])

    def test_api_history_expanded_limit(self):
        resp = self.client.get("/api/fitness/history?limit=90")
        self.assertEqual(resp.status_code, 200)
        data = resp.get_json()
        self.assertTrue(data.get("success"))
        self.assertIn("history", data)

    def test_location_track_endpoint(self):
        # Range = day
        resp_day = self.client.get("/api/fitness/location-track?range=day")
        self.assertEqual(resp_day.status_code, 200)
        d_day = resp_day.get_json()
        self.assertTrue(d_day.get("success"))
        self.assertEqual(d_day.get("range"), "day")
        self.assertEqual(d_day.get("hours"), 24)
        self.assertIn("total_distance_km", d_day)
        self.assertIn("point_count", d_day)
        self.assertIn("points", d_day)
        self.assertIsInstance(d_day["points"], list)

        # Range = week
        resp_week = self.client.get("/api/fitness/location-track?range=week")
        self.assertEqual(resp_week.status_code, 200)
        d_week = resp_week.get_json()
        self.assertTrue(d_week.get("success"))
        self.assertEqual(d_week.get("range"), "week")
        self.assertEqual(d_week.get("hours"), 168)
        self.assertIn("total_distance_km", d_week)
        self.assertIn("point_count", d_week)

    def test_haversine_and_track_logic(self):
        # Distance between Guetersloh (51.903, 8.385) and Bielefeld (52.021, 8.534) ~ 16.5 km
        d = fitness_service.haversine_distance(51.903, 8.385, 52.021, 8.534)
        self.assertGreater(d, 15.0)
        self.assertLess(d, 18.0)
        # Identical point distance is 0
        self.assertAlmostEqual(fitness_service.haversine_distance(51.9, 8.4, 51.9, 8.4), 0.0)

if __name__ == "__main__":
    unittest.main()
