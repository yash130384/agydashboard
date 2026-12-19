import unittest
from unittest.mock import patch, MagicMock
from ha_service import HomeAssistantService

class TestSolarHistory(unittest.TestCase):
    def setUp(self):
        self.ha = HomeAssistantService()

    def test_get_solar_history_day_fallback(self):
        with patch.object(self.ha, "_make_request", return_value=(None, 500)):
            res = self.ha.get_solar_history("day")
            self.assertTrue(res["success"])
            self.assertEqual(res["period"], "day")
            self.assertEqual(len(res["labels"]), 25)
            self.assertIn("series", res)
            for k in ["solar_power", "house_power", "battery_charge", "battery_discharge", "battery_soc", "pv1", "pv2", "pv3", "pv4"]:
                self.assertIn(k, res["series"])
                self.assertEqual(len(res["series"][k]), 25)
            self.assertIn("totals", res)
            self.assertIn("solar_yield_kwh", res["totals"])
            self.assertIn("battery_throughput_kwh", res["totals"])
            self.assertIn("autarky_pct", res["totals"])

    def test_get_solar_history_week(self):
        with patch.object(self.ha, "_make_request", return_value=(None, 500)):
            res = self.ha.get_solar_history("week")
            self.assertTrue(res["success"])
            self.assertEqual(res["period"], "week")
            self.assertEqual(len(res["labels"]), 8)
            self.assertEqual(len(res["series"]["solar_power"]), 8)
            self.assertGreater(sum(res["series"]["solar_power"]), 0)
            self.assertGreater(sum(res["series"]["house_power"]), 0)
            self.assertIn("battery_throughput_kwh", res["totals"])
            self.assertIn("autarky_pct", res["totals"])

    def test_get_solar_history_with_ha_data(self):
        mock_data = [
            [
                {
                    "entity_id": "sensor.christophs_energiespeicher_solarleistung",
                    "state": "450.5",
                    "last_updated": "2026-10-15T12:30:00+00:00"
                }
            ],
            [
                {
                    "entity_id": "sensor.christophs_energiespeicher_hausbedarf",
                    "state": "280.0",
                    "last_updated": "2026-10-15T12:30:00+00:00"
                }
            ]
        ]
        with patch.object(self.ha, "_make_request", return_value=(mock_data, 200)):
            res = self.ha.get_solar_history("day")
            self.assertTrue(res["success"])
            self.assertIn("solar_power", res["series"])

    def test_solar_history_flask_endpoint(self):
        from app import app
        app.config["TESTING"] = True
        client = app.test_client()
        with patch("device_routes._is_section_authorized", return_value=True):
            resp = client.get("/api/solar/history?period=day")
            self.assertEqual(resp.status_code, 200)
            data = resp.get_json()
            self.assertTrue(data["success"])
            self.assertEqual(data["period"], "day")

    def test_solar_history_flask_endpoint_unauthorized(self):
        from app import app
        app.config["TESTING"] = True
        client = app.test_client()
        with patch("device_routes._is_section_authorized", return_value=False):
            resp = client.get("/api/solar/history?period=day")
            self.assertEqual(resp.status_code, 403)

if __name__ == "__main__":
    unittest.main()
