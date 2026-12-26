import csv
import json
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

from scripts import corrosion_monitor


class CorrosionRiskTests(unittest.TestCase):
    def test_category_bands_cover_c1_through_c5(self):
        self.assertEqual(
            [corrosion_monitor.classify_risk(score) for score in (0, 15, 30, 50, 70)],
            ["C1", "C2", "C3", "C4", "C5"],
        )

    def test_humid_near_saturated_weather_has_higher_risk(self):
        dry = corrosion_monitor.calculate_risk(35, 25, 12, 8)
        humid = corrosion_monitor.calculate_risk(95, 28, 27, 24)
        self.assertLess(dry, humid)
        self.assertGreaterEqual(humid, corrosion_monitor.ALERT_SCORE_THRESHOLD)

    def test_invalid_measurements_are_rejected(self):
        with self.assertRaises(ValueError):
            corrosion_monitor.calculate_risk(101, 25, 20, 5)
        with self.assertRaises(ValueError):
            corrosion_monitor.calculate_risk(80, 25, 20, float("nan"))

    def test_collection_uses_muscat_timestamp_and_all_six_sites(self):
        weather = {"humidity": 70, "temperature": 30, "dew_point": 22, "wind_speed": 8}
        instant = datetime(2026, 12, 26, 9, 0, tzinfo=timezone.utc)
        with patch.object(corrosion_monitor, "fetch_weather", return_value=weather) as fetch:
            readings = corrosion_monitor.collect_readings(instant)
        self.assertEqual(fetch.call_count, 6)
        self.assertEqual(len(readings), 6)
        self.assertEqual(readings[0]["timestamp"], "2026-12-26T13:00:00+04:00")
        self.assertEqual(readings[0]["location_id"], "sohar-port")
        self.assertEqual(readings[-1]["location_id"], "seeb")

    def test_saved_history_and_latest_status_share_the_expected_schema(self):
        weather = {"humidity": 70, "temperature": 30, "dew_point": 22, "wind_speed": 8}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with (
                patch.object(corrosion_monitor, "DATA_DIR", root),
                patch.object(corrosion_monitor, "CSV_PATH", root / "corrosion_database.csv"),
                patch.object(corrosion_monitor, "STATUS_PATH", root / "latest_status.json"),
                patch.object(corrosion_monitor, "fetch_weather", return_value=weather),
            ):
                readings = corrosion_monitor.collect_readings()
                corrosion_monitor.save_readings(readings)
                with (root / "corrosion_database.csv").open(encoding="utf-8", newline="") as history:
                    saved_rows = list(csv.DictReader(history))
                latest = json.loads((root / "latest_status.json").read_text(encoding="utf-8"))

        self.assertEqual(len(saved_rows), 6)
        self.assertEqual(saved_rows[0]["location_id"], "sohar-port")
        self.assertEqual(saved_rows[0]["location_name"], "ميناء صحار الصناعي والمنطقة الحرة")
        self.assertEqual(len(latest["locations"]), 6)
        self.assertEqual(latest["locations"][-1]["location_id"], "seeb")


if __name__ == "__main__":
    unittest.main()
