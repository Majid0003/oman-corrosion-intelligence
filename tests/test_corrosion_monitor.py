import contextlib
import http.client
import io
import json
import sys
import tempfile
import unittest
import urllib.error
import urllib.parse
from datetime import datetime, timedelta
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

import corrosion_monitor as monitor

NOW = datetime(2026, 12, 27, 13, 20, tzinfo=monitor.MUSCAT)
SITES = {site["id"]: site for site in monitor.LOCATIONS}
CALM_HOUR = {
    "temperature_2m": 28.0, "relative_humidity_2m": 60, "dew_point_2m": 19.5, "wind_speed_10m": 18.0,
    "wind_direction_10m": 90, "precipitation": 0.0, "sulphur_dioxide": 5.0, "sea_salt_aerosol": 10.0,
}


class FakeOpenMeteo:
    """Answers like Open-Meteo; `change(site_id, moment)` returns values that replace the calm defaults."""

    def __init__(self, now, change=lambda site_id, moment: {}):
        self.now = now
        self.change = change
        self.queries = []

    def __call__(self, url):
        query = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(url).query))
        self.queries.append(query)
        if "current" in query:
            current = {name: CALM_HOUR[name] for name in query["current"].split(",")}
            return [{"current": {"time": f"{self.now:%Y-%m-%dT%H:%M}", **current}} for _ in monitor.LOCATIONS]
        first = self.now.replace(hour=0, minute=0) - timedelta(days=int(query["past_days"]))
        moments = [first + timedelta(hours=hour) for hour in range((int(query["past_days"]) + 1) * 24)]
        names = query["hourly"].split(",")
        payload = []
        for site in monitor.LOCATIONS:
            hours = [{**CALM_HOUR, **self.change(site["id"], moment)} for moment in moments]
            payload.append({"hourly": {
                "time": [f"{moment:%Y-%m-%dT%H:%M}" for moment in moments],
                **{name: [hour[name] for hour in hours] for name in names},
            }})
        return payload


class CollectTestCase(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.data_dir = Path(directory.name)
        self.archive = self.data_dir / monitor.ARCHIVE_NAME

    def collect(self, now=NOW, change=lambda site_id, moment: {}):
        self.api = FakeOpenMeteo(now, change)
        with mock.patch.object(monitor, "_read_json", self.api):
            return monitor.collect(now, self.data_dir)

    def alerts(self, change):
        status, _ = self.collect(change=change)
        return {(site["location_id"], alert["type"]) for site in status["locations"] for alert in site["alerts"]}


class MethodTests(unittest.TestCase):
    def test_rates_match_hand_calculated_iso_9223_values(self):
        for metal, temperature, expected in (
            ("carbon_steel", 20, 45.806), ("carbon_steel", 5, 29.146),
            ("galvanized_steel", 20, 2.173), ("aluminum", 20, 0.648),
        ):
            with self.subTest(metal=metal, temperature=temperature):
                self.assertAlmostEqual(monitor.corrosion_rate(metal, temperature, 75, 10, 50), expected, places=3)

    def test_inputs_outside_the_iso_range_are_held_at_its_bounds(self):
        self.assertEqual(
            monitor.corrosion_rate("carbon_steel", 35, 60, 0.1, 5000),
            monitor.corrosion_rate("carbon_steel", 28.7, 60, 0.7, 760.5),
        )

    def test_boundary_rates_belong_to_the_lower_category(self):
        for metal, rate, expected in (
            ("carbon_steel", 25, "C2"), ("carbon_steel", 25.01, "C3"), ("carbon_steel", 200.01, "CX"),
            ("galvanized_steel", 4.2, "C4"), ("galvanized_steel", 8.41, "CX"),
            ("aluminum", 2 / 2.70, "C3"), ("aluminum", 0.75, "C4"),
        ):
            with self.subTest(metal=metal, rate=rate):
                self.assertEqual(monitor.classify(metal, rate), expected)

    def test_marine_sector_wraps_through_north(self):
        site = SITES["sohar-port"]
        origins = [monitor.wind_origin(site, bearing) for bearing in (328, 0, 140, 141, 327)]
        self.assertEqual(origins, ["بحر عُمان"] * 3 + ["البر"] * 2)

    def test_only_salt_from_before_the_cams_upgrade_is_rescaled(self):
        start = monitor.CAMS_UPGRADE - timedelta(hours=2)
        salt = monitor.rescale_salt(SITES["sohar-port"], start, [None, 1.0, 1.0])
        self.assertEqual(salt, [None, 9.79 + 3.18, 1.0])


class ArchiveTests(CollectTestCase):
    def test_archive_is_seeded_then_only_ever_extended(self):
        _, seeded = self.collect()
        self.assertEqual(seeded, 365 * 4 * len(monitor.LOCATIONS))
        history = self.archive.read_bytes()

        self.assertEqual(self.collect(NOW + timedelta(minutes=10))[1], 0)
        self.assertEqual(self.archive.read_bytes(), history)

        _, backfilled = self.collect(NOW + timedelta(hours=12))
        self.assertEqual(backfilled, 2 * len(monitor.LOCATIONS))
        self.assertTrue(self.archive.read_bytes().startswith(history))
        newest = self.archive.read_text(encoding="utf-8").splitlines()[-2 * len(monitor.LOCATIONS):]
        self.assertEqual(
            [line.split(",")[:2] for line in newest],
            [["2026-12-27T18:00+04:00", "historical"]] * 8 + [["2026-12-28T00:00+04:00", "live"]] * 8,
        )

    def test_archive_with_other_columns_is_left_alone(self):
        self.archive.write_text("a,b\n1,2\n", encoding="utf-8")
        with self.assertRaises(monitor.MonitorError):
            self.collect()
        self.assertEqual(self.archive.read_text(encoding="utf-8"), "a,b\n1,2\n")

    def test_forecast_hours_are_not_assessed(self):
        status, _ = self.collect(change=lambda _, moment: {"relative_humidity_2m": 100} if moment > NOW else {})
        self.assertEqual(status["locations"][0]["assessed_through"], "2026-12-27T13:00+04:00")
        self.assertEqual(status["locations"][0]["tow_24h_hours"], 0)

    def test_run_just_after_midnight_in_muscat_requests_no_utc_end_date(self):
        midnight = datetime(2026, 12, 28, 0, 7, tzinfo=monitor.MUSCAT)
        status, _ = self.collect(midnight)
        self.assertEqual(status["locations"][0]["assessed_through"], "2026-12-28T00:00+04:00")
        for query in self.api.queries[:2]:
            self.assertEqual((query["timezone"], query["forecast_days"]), ("Asia/Muscat", "1"))
            self.assertNotIn("end_date", query)

    def test_missing_current_reading_writes_nothing(self):
        current = NOW.replace(minute=0)
        gap = lambda site_id, moment: {"sea_salt_aerosol": None} if (site_id, moment) == ("sur", current) else {}
        with self.assertRaisesRegex(monitor.MonitorError, "sur"):
            self.collect(change=gap)
        self.assertEqual(list(self.data_dir.iterdir()), [])


class AlertTests(CollectTestCase):
    def test_ordinary_day_raises_no_alert(self):
        self.assertEqual(self.alerts(lambda site_id, moment: {}), set())

    def test_sustained_humidity_peak_raises_an_alert(self):
        wet = lambda site_id, moment: (
            {"relative_humidity_2m": 95} if site_id == "raysut" and moment > NOW - timedelta(hours=14) else {}
        )
        self.assertEqual(self.alerts(wet), {("raysut", "humidity_peak")})

    def test_only_salt_carried_by_sea_wind_raises_an_alert(self):
        def storm(site_id, moment):
            if moment <= NOW - timedelta(hours=24) or site_id not in ("sur", "seeb"):
                return {}
            return {"sea_salt_aerosol": 100.0, "wind_direction_10m": 90 if site_id == "sur" else 200}

        self.assertEqual(self.alerts(storm), {("sur", "salt_spray")})

    def open_issues(self, known, telegram=None):
        """Run the alert step against a fake GitHub API and return the issues it creates."""
        status, _ = self.collect(change=lambda site_id, moment: (
            {"relative_humidity_2m": 95} if site_id == "raysut" and moment > NOW - timedelta(hours=14) else {}
        ))
        created = []

        def github(url, token, body=None):
            if body is not None:
                created.append(body)
                return {"html_url": "https://github.com/owner/repo/issues/7"}
            state = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)["state"][0]
            return [issue for issue in known if issue["state"] == state]

        environment = {"GITHUB_TOKEN": "token", "GITHUB_REPOSITORY": "owner/repo", "TELEGRAM_BOT_TOKEN": "", "TELEGRAM_CHAT_ID": ""}
        environment.update(telegram or {})
        with mock.patch.dict("os.environ", environment), mock.patch.object(monitor, "_github_request", github):
            monitor.open_maintenance_issues(status, NOW)
        return created

    def test_one_issue_per_cause_until_a_week_after_it_is_closed(self):
        marker = "<!-- corrosion-monitor:raysut:humidity_peak -->"
        issue = lambda state, closed_at: [{"state": state, "body": marker, "closed_at": closed_at}]
        self.assertEqual(self.open_issues(issue("open", None)), [])
        self.assertEqual(self.open_issues(issue("closed", "2026-12-24T00:00:00Z")), [])

        for known in ([], issue("closed", "2026-12-19T00:00:00Z")):
            created = self.open_issues(known)
            self.assertEqual(len(created), 1)
            self.assertIn(marker, created[0]["body"])
            self.assertEqual(created[0]["labels"], ["corrosion-alert"])


class TelegramTests(CollectTestCase):
    open_issues = AlertTests.open_issues

    SECRETS = {"TELEGRAM_BOT_TOKEN": "123:SECRET\n", "TELEGRAM_CHAT_ID": "-100200"}

    def alert(self, secrets, *responses, known=()):
        """Run the alert step against a fake Telegram; returns the issues, the requests and the printed text."""
        output = io.StringIO()
        with mock.patch("urllib.request.urlopen", side_effect=responses) as urlopen, mock.patch("time.sleep"), \
                contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
            created = self.open_issues(list(known), secrets)
        return created, [call.args[0] for call in urlopen.call_args_list], output.getvalue()

    def test_a_new_issue_is_announced_once(self):
        created, requests, _ = self.alert(self.SECRETS, io.BytesIO(b"{}"))
        self.assertEqual((len(created), len(requests)), (1, 1))
        self.assertEqual(requests[0].full_url, "https://api.telegram.org/bot123:SECRET/sendMessage")
        body = json.loads(requests[0].data)
        self.assertEqual(body["chat_id"], "-100200")
        self.assertIn("ذروة رطوبة", body["text"])
        self.assertIn("https://github.com/owner/repo/issues/7", body["text"])

        still_open = {"state": "open", "body": "<!-- corrosion-monitor:raysut:humidity_peak -->", "closed_at": None}
        self.assertEqual(self.alert(self.SECRETS, known=[still_open])[:2], ([], []))

    def test_without_secrets_the_issue_is_opened_and_nothing_is_sent(self):
        for secrets, warning in (({}, False), ({"TELEGRAM_CHAT_ID": "-100200"}, True)):
            created, requests, output = self.alert(secrets)
            self.assertEqual((len(created), requests), (1, []))
            self.assertEqual("::warning::" in output, warning)

    def test_a_failure_is_a_warning_that_never_shows_the_token(self):
        refused = lambda code: urllib.error.HTTPError("https://api.telegram.org/bot123:SECRET", code, "error", {}, io.BytesIO(b"{}"))
        for responses, attempts in (
            ([refused(401)], 1),
            ([refused(500), refused(429), io.BytesIO(b"{}")], 3),
            ([OSError("bot123:SECRET unreachable")] * 3, 3),
            ([http.client.InvalidURL("/bot123:SECRET")], 1),
        ):
            created, requests, output = self.alert(self.SECRETS, *responses)
            self.assertEqual((len(created), len(requests)), (1, attempts))
            self.assertNotIn("SECRET", output)
            self.assertEqual("::warning::" in output, not isinstance(responses[-1], io.BytesIO))


class RetryTests(unittest.TestCase):
    def read(self, *responses):
        with mock.patch("urllib.request.urlopen", side_effect=responses) as urlopen, mock.patch("time.sleep"):
            try:
                return monitor._read_json("https://example.test"), urlopen.call_count
            except monitor.MonitorError:
                return None, urlopen.call_count

    @staticmethod
    def http_error(code):
        return urllib.error.HTTPError("https://example.test", code, "error", {}, io.BytesIO(b"{}"))

    def test_temporary_failures_are_retried_but_bad_requests_are_not(self):
        good = io.BytesIO(json.dumps({"ok": True}).encode())
        self.assertEqual(self.read(self.http_error(429), self.http_error(503), good), ({"ok": True}, 3))
        self.assertEqual(self.read(self.http_error(400)), (None, 1))


if __name__ == "__main__":
    unittest.main()
