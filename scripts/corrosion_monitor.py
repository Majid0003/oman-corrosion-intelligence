#!/usr/bin/env python3
"""Maintain a longitudinal atmospheric-corrosion database for Omani industrial sites.

`collect` archives Open-Meteo data with ISO 9223 estimates; `alert` opens maintenance issues.
"""

from __future__ import annotations

import argparse
import csv
import html
import http.client
import json
import math
import os
import statistics
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from bisect import bisect_left
from datetime import datetime, timedelta, timezone
from itertools import accumulate, count
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo


DATA_DIR = Path(__file__).resolve().parents[1] / "data"
ARCHIVE_NAME = "oman_corrosion_archive.csv"
STATUS_NAME = "latest_status.json"
INSIGHTS_NAME = "regional_insights.json"

MUSCAT = ZoneInfo("Asia/Muscat")
WEATHER_ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive"
AIR_QUALITY_URL = "https://air-quality-api.open-meteo.com/v1/air-quality"
LIVE_WEATHER_URL = "https://api.open-meteo.com/v1/forecast"
GITHUB_API = "https://api.github.com"
TELEGRAM_API = "https://api.telegram.org"
TELEGRAM_RETRY_DELAYS = (3, 10)
USER_AGENT = "oman-corrosion-intelligence/2.0"
RETRY_DELAYS = (5, 20, 60, 120)

# Bump when the method changes: archived rows are never recalculated.
METHOD_VERSION = "2.0"
SLOT = timedelta(hours=6)
DAY = 24
YEAR = 365 * DAY
MIN_COVERAGE = 0.9

DUQM_NOTE = "رطوبة النموذج في الدقم أقل من رصد مطار الدقم بنحو 9 نقاط مئوية؛ عامل المعدلات كحد أدنى."

# coast_km: distance to the OpenStreetMap coastline (0 = inside the harbour basin).
# marine_sector: clockwise range of wind-from bearings that reach the site over open sea.
# salt_rescale: offset and factor for sea salt from before CAMS_UPGRADE.
LOCATIONS = (
    {"id": "sohar-port", "name": "ميناء صحار الصناعي والمنطقة الحرة", "latitude": 24.4961, "longitude": 56.6186,
     "sea": "بحر عُمان", "coast_km": 0.51, "marine_sector": (328, 140), "salt_rescale": (9.79, 3.18)},
    {"id": "sohar-madayn", "name": "منطقة صحار الصناعية - مدائن", "latitude": 24.3642, "longitude": 56.6311,
     "sea": "بحر عُمان", "coast_km": 9.04, "marine_sector": (340, 125), "salt_rescale": (9.79, 3.18)},
    {"id": "duqm", "name": "المنطقة الاقتصادية الخاصة بالدقم", "latitude": 19.6643, "longitude": 57.7047,
     "sea": "بحر العرب", "coast_km": 0.21, "marine_sector": (15, 169), "salt_rescale": (19.69, 2.29), "note": DUQM_NOTE},
    {"id": "sur", "name": "المنطقة الصناعية بصور", "latitude": 22.5667, "longitude": 59.5289,
     "sea": "بحر عُمان", "coast_km": 0.50, "marine_sector": (314, 105), "salt_rescale": (4.42, 2.70)},
    {"id": "rusayl", "name": "منطقة الرسيل الصناعية - مدائن", "latitude": 23.5686, "longitude": 58.1917,
     "sea": "بحر عُمان", "coast_km": 9.82, "marine_sector": (301, 74), "salt_rescale": (7.42, 3.43)},
    {"id": "seeb", "name": "السيب / مسقط الساحلية", "latitude": 23.6703, "longitude": 58.1891,
     "sea": "بحر عُمان", "coast_km": 1.31, "marine_sector": (283, 108), "salt_rescale": (7.42, 3.43)},
    {"id": "raysut", "name": "منطقة ريسوت الصناعية وميناء صلالة", "latitude": 16.9519, "longitude": 53.9989,
     "sea": "بحر العرب", "coast_km": 0.0, "marine_sector": (72, 245), "salt_rescale": (25.60, 2.94)},
    {"id": "duqm-port", "name": "ميناء الدقم والحوض الجاف", "latitude": 19.6714, "longitude": 57.7128,
     "sea": "بحر العرب", "coast_km": 0.0, "marine_sector": (14, 173), "salt_rescale": (19.69, 2.29), "note": DUQM_NOTE},
)

LIVE_FIELDS = {
    "temperature_c": "temperature_2m",
    "humidity_percent": "relative_humidity_2m",
    "dew_point_c": "dew_point_2m",
    "wind_speed_kmh": "wind_speed_10m",
    "wind_direction_deg": "wind_direction_10m",
}
WEATHER_FIELDS = {**LIVE_FIELDS, "precipitation_mm": "precipitation"}
AIR_FIELDS = {"so2": "sulphur_dioxide", "sea_salt": "sea_salt_aerosol"}

# CAMS cycle 50r1 weakened aerosol removal, so its sea salt rose several-fold within one hour.
# Each site's earlier values are rescaled to the mean and spread of the new cycle, comparing
# 13 May to 27 December in 2025 and 2026; otherwise the archive would show a false trend.
CAMS_UPGRADE = datetime(2026, 5, 13, 4, tzinfo=MUSCAT)

# Chloride deposition (mg/m²·day) 1 km inland per µg/m³ of cycle 50r1 sea salt, fitted to seven
# Saudi coastal stations with a geometric scatter of ×/÷1.9, and its decay with distance.
CHLORIDE_PER_SALT = 8.4
CHLORIDE_SCATTER = 1.9
COAST_DECAY = -0.6
MIN_COAST_KM = 0.2
BACKGROUND_KM = 50

# ISO 9223:2012 dose-response coefficients, and upper rate limits (µm/year) of C1 to C5.
# The standard gives the aluminium limits in g/m²·year, hence the density of 2.70.
METALS = {
    "carbon_steel": {
        "so2": (1.77, 0.52, 0.020, 0.150, -0.054),
        "chloride": (0.102, 0.62, 0.033, 0.040),
        "limits": (1.3, 25, 50, 80, 200),
    },
    "galvanized_steel": {
        "so2": (0.0129, 0.44, 0.046, 0.038, -0.071),
        "chloride": (0.0175, 0.57, 0.008, 0.085),
        "limits": (0.1, 0.7, 2.1, 4.2, 8.4),
    },
    "aluminum": {
        "so2": (0.0042, 0.73, 0.025, 0.009, -0.043),
        "chloride": (0.0018, 0.60, 0.020, 0.094),
        "limits": tuple(limit / 2.70 for limit in (0, 0.6, 2, 5, 10)),
    },
}
CATEGORIES = ("C1", "C2", "C3", "C4", "C5", "CX")
# Arguments of corrosion_rate, in order, with the interval over which the equations are valid.
ISO_INPUTS = {
    "annual_temperature_c": ("متوسط الحرارة السنوي", -17.1, 28.7),
    "annual_humidity_percent": ("متوسط الرطوبة السنوي", 34, 93),
    "annual_so2_mg_m2_day": ("ترسب ثاني أكسيد الكبريت", 0.7, 150.4),
    "annual_chloride_mg_m2_day": ("ترسب الكلوريد", 0.4, 760.5),
}

CSV_FIELDS = (
    "timestamp", "record_type", "location_id", "location_name", "latitude", "longitude",
    "temperature_c", "humidity_percent", "dew_point_c", "wind_speed_kmh", "wind_direction_deg", "wind_origin",
    "precipitation_24h_mm", "tow_24h_hours", "chloride_24h_mg_m2_day", "marine_salinity_index",
    "annual_temperature_c", "annual_humidity_percent", "annual_tow_hours",
    "annual_so2_mg_m2_day", "annual_chloride_mg_m2_day",
    "carbon_steel_um_per_year", "galvanized_steel_um_per_year", "aluminum_um_per_year",
    "estimated_iso_9223_category", "galvanized_steel_category", "aluminum_category", "method_version",
)
COMPARED_FIELDS = (
    "temperature_c", "humidity_percent", "tow_24h_hours", "chloride_24h_mg_m2_day",
    "annual_tow_hours", "annual_chloride_mg_m2_day",
    "carbon_steel_um_per_year", "galvanized_steel_um_per_year", "aluminum_um_per_year",
)

# An alert needs an absolute limit and the site's own 95th percentile over the past year;
# absolute limits alone would hold on most days in Duqm (humidity) and Raysut (salt).
CRITICAL_HUMIDITY = 90
CRITICAL_WET_HOURS = 12
CRITICAL_CHLORIDE = 300
ALERT_LABEL = "corrosion-alert"
ALERT_COOLDOWN = timedelta(days=7)
ALERT_TEXT = {
    "humidity_peak": {
        "title": "ذروة رطوبة",
        "measure": "ساعات البلل في آخر 24 ساعة",
        "unit": "ساعة",
        "actions": (
            "افحص العزل الحراري وأغطيته بحثاً عن بلل أو تسرب (خطر التآكل تحت العزل CUI).",
            "افتح نقاط التصريف وأزل المياه المتجمعة حول القواعد والخزانات والأنابيب.",
            "أجّل أعمال الطلاء حتى تزيد حرارة السطح 3 درجات مئوية على الأقل عن نقطة الندى.",
        ),
    },
    "salt_spray": {
        "title": "رذاذ ملحي حرج",
        "measure": "ترسب الكلوريد المقدّر في آخر 24 ساعة",
        "unit": "ملغ/م²·يوم",
        "actions": (
            "اغسل الأسطح المكشوفة بماء عذب، وابدأ بالأسطح التي لا يصلها المطر.",
            "افحص الطلاء واللحامات والبراغي بصرياً، ووثّق أي صدأ أو تقشّر بالصور.",
            "افحص العوازل واللوحات الكهربائية المكشوفة بحثاً عن تراكم الأملاح.",
        ),
    },
}


class MonitorError(RuntimeError):
    """A required external response or persisted record was invalid."""


def corrosion_rate(metal: str, temperature: float, humidity: float, so2: float, chloride: float) -> float:
    """First-year loss in µm/year (ISO 9223:2012), with inputs held inside the equations' valid range."""
    temperature, humidity, so2, chloride = (
        min(max(value, low), high)
        for value, (_, low, high) in zip((temperature, humidity, so2, chloride), ISO_INPUTS.values())
    )
    a, b, c, cold, warm = METALS[metal]["so2"]
    d, e, f, g = METALS[metal]["chloride"]
    offset = temperature - 10
    return (
        a * so2**b * math.exp(c * humidity + (cold if offset <= 0 else warm) * offset)
        + d * chloride**e * math.exp(f * humidity + g * temperature)
    )


def classify(metal: str, rate: float) -> str:
    """ISO 9223 category; a rate equal to a limit belongs to the lower category."""
    return CATEGORIES[bisect_left(METALS[metal]["limits"], rate)]


def salinity_index(chloride: float) -> float:
    """0-100 logarithmic index; 100 is the ISO 9223 ceiling of 1,500 mg/m²·day."""
    return round(min(100.0, 100 * math.log1p(chloride) / math.log1p(1500)), 1)


def is_marine(site: dict[str, Any], wind_direction: float) -> bool:
    start, end = site["marine_sector"]
    return (wind_direction - start) % 360 <= (end - start) % 360


def wind_origin(site: dict[str, Any], wind_direction: float) -> str:
    return site["sea"] if is_marine(site, wind_direction) else "البر"


def rescale_salt(site: dict[str, Any], start: datetime, salt: list[float | None]) -> list[float | None]:
    """Bring hourly sea salt from before the CAMS upgrade to the level of the current model cycle."""
    offset, factor = site["salt_rescale"]
    return [
        value if value is None or start + timedelta(hours=hour) >= CAMS_UPGRADE else offset + factor * value
        for hour, value in enumerate(salt)
    ]


def percentile_95(values: list[float]) -> float:
    return sorted(values)[int(0.95 * len(values))]


class SiteSeries:
    """Contiguous hourly data for one site, with running sums for trailing windows."""

    DRIVERS = ("count", "temperature", "humidity", "precipitation", "wet", "so2", "chloride")

    def __init__(self, site: dict[str, Any], start: datetime, hours: list[dict[str, float | None]]) -> None:
        self.site = site
        self.start = start
        self.hours = hours
        drivers = [self._drivers(hour) for hour in hours]
        self.sums = {
            name: list(accumulate((driver[name] for driver in drivers), initial=0)) for name in self.DRIVERS
        }

    def _drivers(self, hour: dict[str, Any]) -> dict[str, float]:
        if None in hour.values():
            return dict.fromkeys(self.DRIVERS, 0)
        marine = is_marine(self.site, hour["wind_direction_deg"])
        distance = max(self.site["coast_km"], MIN_COAST_KM) if marine else BACKGROUND_KM
        return {
            "count": 1,
            "temperature": hour["temperature_c"],
            "humidity": hour["humidity_percent"],
            "precipitation": hour["precipitation_mm"],
            "wet": hour["humidity_percent"] > 80 and hour["temperature_c"] > 0,
            "so2": 0.8 * hour["so2"],
            "chloride": CHLORIDE_PER_SALT * hour["sea_salt"] * distance**COAST_DECAY,
        }

    def index(self, moment: datetime) -> int:
        return int((moment - self.start) / timedelta(hours=1))

    def means(self, end: int, window: int) -> dict[str, float] | None:
        """Trailing means, or None when less than 90 % of the window has data."""
        start = end + 1 - window
        if start < 0:
            return None
        totals = {name: sums[end + 1] - sums[start] for name, sums in self.sums.items()}
        if totals["count"] < MIN_COVERAGE * window:
            return None
        return {name: total / totals["count"] for name, total in totals.items()}

    def assess(self, end: int) -> dict[str, Any] | None:
        """Readings and estimates for the hour at `end`, or None when source data is incomplete."""
        hour, day, year = self.hours[end], self.means(end, DAY), self.means(end, YEAR)
        if None in hour.values() or day is None or year is None:
            return None
        rates = {
            metal: round(
                corrosion_rate(metal, year["temperature"], year["humidity"], year["so2"], year["chloride"]), 2
            )
            for metal in METALS
        }
        return {
            "timestamp": (self.start + timedelta(hours=end)).isoformat(timespec="minutes"),
            "location_id": self.site["id"],
            "location_name": self.site["name"],
            "latitude": self.site["latitude"],
            "longitude": self.site["longitude"],
            **{name: hour[name] for name in LIVE_FIELDS},
            "wind_origin": wind_origin(self.site, hour["wind_direction_deg"]),
            "precipitation_24h_mm": round(day["precipitation"] * DAY, 1),
            "tow_24h_hours": round(day["wet"] * DAY),
            "chloride_24h_mg_m2_day": round(day["chloride"], 1),
            "marine_salinity_index": salinity_index(day["chloride"]),
            "annual_temperature_c": round(year["temperature"], 2),
            "annual_humidity_percent": round(year["humidity"], 2),
            "annual_tow_hours": round(year["wet"] * YEAR),
            "annual_so2_mg_m2_day": round(year["so2"], 2),
            "annual_chloride_mg_m2_day": round(year["chloride"], 1),
            **{f"{metal}_um_per_year": rate for metal, rate in rates.items()},
            "estimated_iso_9223_category": classify("carbon_steel", rates["carbon_steel"]),
            "galvanized_steel_category": classify("galvanized_steel", rates["galvanized_steel"]),
            "aluminum_category": classify("aluminum", rates["aluminum"]),
        }

    def alerts(self, end: int) -> list[dict[str, Any]]:
        """Critical conditions over the 24 hours up to `end`."""
        days = [day for hour in range(end - YEAR + DAY, end + 1) if (day := self.means(hour, DAY))]
        found = []

        wet_hours = [round(day["wet"] * DAY) for day in days]
        wet_limit = max(CRITICAL_WET_HOURS, percentile_95(wet_hours))
        peak = max(hour["humidity_percent"] or 0 for hour in self.hours[end + 1 - DAY : end + 1])
        if peak >= CRITICAL_HUMIDITY and wet_hours[-1] >= wet_limit:
            found.append({"type": "humidity_peak", "value": wet_hours[-1], "threshold": wet_limit})

        chloride = [round(day["chloride"], 1) for day in days]
        salt_limit = max(CRITICAL_CHLORIDE, percentile_95(chloride))
        if chloride[-1] >= salt_limit:
            found.append({"type": "salt_spray", "value": chloride[-1], "threshold": salt_limit})
        return found


def _read_json(url: str) -> Any:
    """GET JSON, retrying rate limits, server errors and network failures."""
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    for delay in (*RETRY_DELAYS, None):
        try:
            with urllib.request.urlopen(request, timeout=120) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            problem = f"HTTP {error.code}: {error.read().decode('utf-8', errors='replace')[:300]}"
            retryable = error.code == 429 or error.code >= 500
        except (OSError, http.client.HTTPException, ValueError) as error:
            problem, retryable = repr(error), True
        if delay is None or not retryable:
            raise MonitorError(f"Unable to retrieve valid JSON from {url}: {problem}")
        print(f"Retrying in {delay} s after {problem}", file=sys.stderr)
        time.sleep(delay)


def fetch_sites(url: str, **params: Any) -> list[dict[str, Any]]:
    """Query Open-Meteo for all sites at once; results keep the order of LOCATIONS."""
    query = urllib.parse.urlencode({
        "latitude": ",".join(str(site["latitude"]) for site in LOCATIONS),
        "longitude": ",".join(str(site["longitude"]) for site in LOCATIONS),
        "timezone": MUSCAT.key,
        "cell_selection": "land",
        **params,
    }, safe=",/")
    payload = _read_json(f"{url}?{query}")
    if not isinstance(payload, list) or len(payload) != len(LOCATIONS):
        raise MonitorError(f"Expected {len(LOCATIONS)} locations from {url}.")
    return payload


def fetch_history(first_hour: datetime, now: datetime) -> list[SiteSeries]:
    """Hourly weather and air quality for every site, up to and including the current hour."""
    today = now.replace(hour=0, minute=0, second=0, microsecond=0)
    past_days = (today.date() - first_hour.date()).days
    # An end_date of today is rejected between midnight and 04:00 in Muscat, when UTC is still a day behind.
    window = {"past_days": past_days, "forecast_days": 1}
    weather = fetch_sites(WEATHER_ARCHIVE_URL, hourly=",".join(WEATHER_FIELDS.values()), **window)
    air = fetch_sites(AIR_QUALITY_URL, hourly=",".join(AIR_FIELDS.values()), **window)

    # The API fills the rest of today with forecasts, so keep elapsed hours only.
    start = today - timedelta(days=past_days)
    elapsed = past_days * DAY + now.hour + 1
    expected = [f"{start + timedelta(hours=hour):%Y-%m-%dT%H:%M}" for hour in range(elapsed)]
    result = []
    for site, site_weather, site_air in zip(LOCATIONS, weather, air):
        try:
            if any(source["hourly"]["time"][:elapsed] != expected for source in (site_weather, site_air)):
                raise ValueError("unexpected time axis")
            columns = {name: site_weather["hourly"][key][:elapsed] for name, key in WEATHER_FIELDS.items()}
            columns |= {name: site_air["hourly"][key][:elapsed] for name, key in AIR_FIELDS.items()}
            columns["sea_salt"] = rescale_salt(site, start, columns["sea_salt"])
            hours = [dict(zip(columns, values)) for values in zip(*columns.values(), strict=True)]
        except (KeyError, TypeError, ValueError) as error:
            raise MonitorError(f"Open-Meteo returned unusable history for {site['id']}: {error!r}") from error
        result.append(SiteSeries(site, start, hours))
    return result


def fetch_live() -> list[dict[str, Any]]:
    """Latest 15-minute conditions for every site."""
    readings = []
    for site, payload in zip(LOCATIONS, fetch_sites(LIVE_WEATHER_URL, current=",".join(LIVE_FIELDS.values()))):
        try:
            current = payload["current"]
            reading = {name: current[key] for name, key in LIVE_FIELDS.items()}
            if None in reading.values():
                raise ValueError("missing measurement")
            timestamp = datetime.fromisoformat(current["time"]).replace(tzinfo=MUSCAT)
        except (KeyError, TypeError, ValueError) as error:
            raise MonitorError(f"Open-Meteo returned unusable live data for {site['id']}: {error!r}") from error
        readings.append({
            "timestamp": timestamp.isoformat(timespec="minutes"),
            **reading,
            "wind_origin": wind_origin(site, reading["wind_direction_deg"]),
        })
    return readings


def read_last_slots(archive: Path) -> dict[str, datetime]:
    """Newest archived slot of each site."""
    if not archive.exists():
        return {}
    newest: dict[str, str] = {}
    with archive.open(newline="", encoding="utf-8") as history:
        reader = csv.DictReader(history)
        if tuple(reader.fieldnames or ()) != CSV_FIELDS:
            raise MonitorError(f"{archive} has unexpected columns; refusing to append to it.")
        for row in reader:
            newest[row["location_id"]] = max(newest.get(row["location_id"], ""), row["timestamp"])
    return {site_id: datetime.fromisoformat(timestamp) for site_id, timestamp in newest.items()}


def new_rows(
    all_series: list[SiteSeries], first_slots: dict[str, datetime], newest_slot: datetime
) -> list[dict[str, Any]]:
    """One row per site for every slot that is missing from the archive."""
    rows = []
    for series in all_series:
        slot = first_slots[series.site["id"]]
        while slot <= newest_slot:
            record = series.assess(series.index(slot))
            if record is None:
                print(f"Skipped {series.site['id']} at {slot}: incomplete source data.", file=sys.stderr)
            else:
                record_type = "live" if slot == newest_slot else "historical"
                rows.append({**record, "record_type": record_type, "method_version": METHOD_VERSION})
            slot += SLOT
    return sorted(rows, key=lambda row: row["timestamp"])


def uncertainty_range(record: dict[str, Any]) -> dict[str, Any]:
    """Rates and categories if the chloride estimate is off by its calibration scatter."""
    temperature, humidity, so2, chloride = (record[name] for name in ISO_INPUTS)
    result = {}
    for metal in METALS:
        rates = [
            round(corrosion_rate(metal, temperature, humidity, so2, value), 2)
            for value in (chloride / CHLORIDE_SCATTER, chloride * CHLORIDE_SCATTER)
        ]
        result[metal] = {"um_per_year": rates, "categories": [classify(metal, rate) for rate in rates]}
    return result


def describe_limits(site: dict[str, Any], record: dict[str, Any]) -> list[str]:
    """Known reasons to read this site's estimate with care."""
    notes = [
        f"{label} ({record[name]:g}) خارج نطاق معادلات ISO 9223 ({low:g} إلى {high:g})؛ حُسبت المعدلات عند حد النطاق."
        for name, (label, low, high) in ISO_INPUTS.items()
        if not low <= record[name] <= high
    ]
    return notes + ([site["note"]] if "note" in site else [])


def compare(locations: list[dict[str, Any]]) -> dict[str, Any]:
    """Statistics across the monitored Omani sites."""
    ranking = sorted(locations, key=lambda item: item["carbon_steel_um_per_year"], reverse=True)
    metrics = {}
    for name in COMPARED_FIELDS:
        ordered = sorted(locations, key=lambda item: item[name])
        metrics[name] = {
            "mean": round(statistics.fmean(item[name] for item in locations), 2),
            "highest": {"location_id": ordered[-1]["location_id"], "value": ordered[-1][name]},
            "lowest": {"location_id": ordered[0]["location_id"], "value": ordered[0][name]},
        }
    by_sea = {}
    for sea in dict.fromkeys(item["sea"] for item in locations):
        group = [item for item in locations if item["sea"] == sea]
        by_sea[sea] = {
            "locations": len(group),
            **{f"mean_{name}": round(statistics.fmean(item[name] for item in group), 2) for name in COMPARED_FIELDS},
        }
    return {
        "ranking_by_carbon_steel_rate": [
            {
                "location_id": item["location_id"],
                "carbon_steel_um_per_year": item["carbon_steel_um_per_year"],
                "estimated_iso_9223_category": item["estimated_iso_9223_category"],
            }
            for item in ranking
        ],
        "metrics": metrics,
        "by_sea": by_sea,
    }


def build_status(all_series: list[SiteSeries], live: list[dict[str, Any]], now: datetime) -> dict[str, Any]:
    locations = []
    for series, reading in zip(all_series, live):
        end = len(series.hours) - 1
        record = series.assess(end)
        if record is None:
            raise MonitorError(f"Open-Meteo data for {series.site['id']} is incomplete at the current hour.")
        locations.append({
            **record,
            **reading,
            "sea": series.site["sea"],
            "assessed_through": record["timestamp"],
            "uncertainty_range": uncertainty_range(record),
            "notes": describe_limits(series.site, record),
            "alerts": series.alerts(end),
        })
    return {
        "generated_at": now.isoformat(timespec="seconds"),
        "method_version": METHOD_VERSION,
        "risk_method": (
            "ISO 9223:2012 dose-response estimate from trailing 365-day Open-Meteo data; "
            "not a certified ISO 9223 determination."
        ),
        "locations": locations,
        "comparison": compare(locations),
    }


def build_insights(status: dict[str, Any]) -> dict[str, Any]:
    """Executive summary of the day in Arabic."""
    locations = status["locations"]
    by_id = {item["location_id"]: item for item in locations}
    metrics = status["comparison"]["metrics"]
    by_sea = status["comparison"]["by_sea"]
    worst = by_id[metrics["carbon_steel_um_per_year"]["highest"]["location_id"]]
    saltiest = by_id[metrics["chloride_24h_mg_m2_day"]["highest"]["location_id"]]
    wettest = by_id[metrics["annual_tow_hours"]["highest"]["location_id"]]
    alerts = [
        {
            "location_id": item["location_id"],
            "location_name": item["location_name"],
            "title": ALERT_TEXT[alert["type"]]["title"],
            **alert,
        }
        for item in locations
        for alert in item["alerts"]
    ]

    salt_ratio = saltiest["chloride_24h_mg_m2_day"] / saltiest["annual_chloride_mg_m2_day"]
    findings = [
        f"أعلى حمل ملحي في آخر 24 ساعة: {saltiest['location_name']}، بترسب مقدّر "
        f"{saltiest['chloride_24h_mg_m2_day']:,.0f} ملغ/م²·يوم ({salt_ratio:.0%} من متوسطه السنوي).",
        f"أطول زمن بلل سنوي: {wettest['location_name']}، بإجمالي {wettest['annual_tow_hours']:,} ساعة.",
        "متوسط معدل تآكل الفولاذ الكربوني: " + "، ".join(
            f"{sea} {group['mean_carbon_steel_um_per_year']:.0f} µm/سنة" for sea, group in by_sea.items()
        ) + ".",
    ]
    harder_on_zinc = [
        item["location_name"] for item in locations
        if item["galvanized_steel_category"] > item["estimated_iso_9223_category"]
    ]
    if harder_on_zinc:
        findings.append(f"فئة التآكل أشد على الجلفنة منها على الفولاذ الكربوني في: {'، '.join(harder_on_zinc)}.")

    actions = [f"{alert['location_name']}: {ALERT_TEXT[alert['type']]['actions'][0]}" for alert in alerts]
    severe = [
        item["location_name"] for item in locations
        if max(item[name] for name in (
            "estimated_iso_9223_category", "galvanized_steel_category", "aluminum_category"
        )) >= "C5"
    ]
    if severe:
        actions.append(f"راجع ملاءمة أنظمة الطلاء والجلفنة لبيئة C5 أو أشد في: {'، '.join(severe)}.")
    actions.append(f"أكّد التقدير بعينات ISO 9226 وقياس الكلوريد وفق ISO 9225، بدءاً من {worst['location_name']}.")

    return {
        "date": status["generated_at"][:10],
        "generated_at": status["generated_at"],
        "method_version": status["method_version"],
        "headline": (
            f"الأشد تآكلاً: {worst['location_name']}، بفئة {worst['estimated_iso_9223_category']} "
            f"ومعدل {worst['carbon_steel_um_per_year']:.0f} µm/سنة للفولاذ الكربوني. "
            + (f"عدد التنبيهات الحرجة: {len(alerts)}." if alerts else "لا توجد تنبيهات حرجة.")
        ),
        "key_findings": findings,
        "priority_actions": actions,
        "alerts": alerts,
    }


def append_rows(archive: Path, rows: list[dict[str, Any]]) -> None:
    needs_header = not archive.exists()
    with archive.open("a", newline="", encoding="utf-8") as history:
        writer = csv.DictWriter(history, CSV_FIELDS, lineterminator="\n")
        if needs_header:
            writer.writeheader()
        writer.writerows(rows)


def write_json(path: Path, payload: dict[str, Any]) -> None:
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=path.parent, delete=False) as temporary:
        json.dump(payload, temporary, ensure_ascii=False, indent=2)
        temporary.write("\n")
    Path(temporary.name).replace(path)


def collect(now: datetime, data_dir: Path = DATA_DIR) -> tuple[dict[str, Any], int]:
    """Fill the archive up to the newest six-hour slot and refresh both JSON reports."""
    now = now.astimezone(MUSCAT)
    newest_slot = now.replace(hour=now.hour // 6 * 6, minute=0, second=0, microsecond=0)
    archive = data_dir / ARCHIVE_NAME
    last_slots = read_last_slots(archive)
    first_slots = {
        site["id"]: last_slots.get(site["id"], newest_slot - timedelta(hours=YEAR)) + SLOT for site in LOCATIONS
    }
    first_hour = min(newest_slot, *first_slots.values()) - timedelta(hours=YEAR)

    # Every site is assessed before anything is written, so a failed run leaves no partial data.
    all_series = fetch_history(first_hour, now)
    status = build_status(all_series, fetch_live(), now)
    insights = build_insights(status)
    rows = new_rows(all_series, first_slots, newest_slot)

    data_dir.mkdir(parents=True, exist_ok=True)
    append_rows(archive, rows)
    write_json(data_dir / STATUS_NAME, status)
    write_json(data_dir / INSIGHTS_NAME, insights)
    return status, len(rows)


def _github_request(url: str, token: str, body: dict[str, Any] | None = None) -> Any:
    request = urllib.request.Request(
        url,
        data=None if body is None else json.dumps(body).encode("utf-8"),
        headers={
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "User-Agent": USER_AGENT,
            "X-GitHub-Api-Version": "2022-11-28",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        detail = error.read().decode("utf-8", errors="replace")
        raise MonitorError(f"GitHub API returned HTTP {error.code}: {detail}") from error
    except (OSError, http.client.HTTPException, ValueError) as error:
        raise MonitorError(f"GitHub API request failed: {error!r}") from error


def list_alert_issues(repository: str, token: str, **filters: str) -> list[dict[str, Any]]:
    issues: list[dict[str, Any]] = []
    for page in count(1):
        query = urllib.parse.urlencode({"labels": ALERT_LABEL, **filters, "per_page": 100, "page": page})
        batch = _github_request(f"{GITHUB_API}/repos/{repository}/issues?{query}", token)
        issues.extend(batch)
        if len(batch) < 100:
            break
    return issues


def render_issue(location: dict[str, Any], alert: dict[str, Any], marker: str) -> dict[str, Any]:
    text = ALERT_TEXT[alert["type"]]
    through = datetime.fromisoformat(location["assessed_through"])
    body = "\n".join((
        marker,
        f"رُصد **{text['title']}** في {location['location_name']} خلال 24 ساعة حتى "
        f"{through:%Y-%m-%d %H:%M} بتوقيت مسقط.",
        "",
        "| المؤشر | القيمة |",
        "|---|---|",
        f"| {text['measure']} | **{alert['value']:g} {text['unit']}** (حد التنبيه {alert['threshold']:g}) |",
        f"| الأمطار في آخر 24 ساعة | {location['precipitation_24h_mm']:g} مم |",
        f"| الرطوبة / الحرارة / نقطة الندى الآن | {location['humidity_percent']:g}% / "
        f"{location['temperature_c']:g}°م / {location['dew_point_c']:g}°م |",
        f"| الرياح الآن | {location['wind_speed_kmh']:g} كم/س من {location['wind_origin']} |",
        f"| الفئة السنوية المقدّرة (فولاذ كربوني / مجلفن / ألمنيوم) | {location['estimated_iso_9223_category']} / "
        f"{location['galvanized_steel_category']} / {location['aluminum_category']} |",
        "",
        "**الإجراءات المقترحة**",
        *(f"- [ ] {action}" for action in text["actions"]),
        "",
        "هذه تقديرات من نماذج الطقس وجودة الهواء، وليست قياساً ميدانياً. أغلق التذكرة بعد التنفيذ؛ "
        f"لن تُفتح تذكرة جديدة للسبب نفسه في هذا الموقع قبل {ALERT_COOLDOWN.days} أيام من إغلاقها.",
    ))
    return {
        "title": f"صيانة وقائية: {text['title']} في {location['location_name']}",
        "body": body,
        "labels": [ALERT_LABEL],
    }


def render_telegram(location: dict[str, Any], alert: dict[str, Any], issue_url: str | None) -> str:
    """The alert as Telegram HTML, in which only &, < and > are special."""
    text = ALERT_TEXT[alert["type"]]
    name, category = html.escape(location["location_name"]), html.escape(location["estimated_iso_9223_category"])
    through = datetime.fromisoformat(location["assessed_through"])
    lines = [
        f"🚨 <b>{text['title']}</b> — {name}",
        f"{text['measure']}: <b>{alert['value']:g} {text['unit']}</b> (حد التنبيه {alert['threshold']:g})",
        f"الرطوبة {location['humidity_percent']:g}% • الحرارة {location['temperature_c']:g}°م • "
        f"الرياح {location['wind_speed_kmh']:g} كم/س",
        f"فئة التآكل المقدّرة ISO 9223: <b>{category}</b>",
        f"حتى {through:%Y-%m-%d %H:%M} بتوقيت مسقط",
        "",
        "<b>الإجراءات المقترحة</b>",
        *(f"• {action}" for action in text["actions"]),
        "",
    ]
    if issue_url:
        lines.append(f'<a href="{html.escape(issue_url)}">تذكرة الصيانة</a>')
    lines.append("تقدير من نماذج الطقس، وليس قياساً ميدانياً.")
    return "\n".join(lines)


def telegram_settings() -> tuple[str, str] | None:
    """Bot token and chat id, or None when Telegram is not set up; it is optional."""
    token, chat_id = (os.environ.get(name, "").strip() for name in ("TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"))
    if token and chat_id:
        return token, chat_id
    if token or chat_id:
        print("::warning::Telegram needs both TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID; only one is set, so nothing was sent.")
    return None


def send_telegram(settings: tuple[str, str], text: str) -> bool:
    """Send one message. A failure is a warning, never an error: the maintenance issue already exists."""
    token, chat_id = settings
    body = {"chat_id": chat_id, "text": text, "parse_mode": "HTML", "link_preview_options": {"is_disabled": True}}
    for delay in (*TELEGRAM_RETRY_DELAYS, None):
        try:
            # Building the request can fail as well, when the token is malformed.
            request = urllib.request.Request(
                f"{TELEGRAM_API}/bot{token}/sendMessage", data=json.dumps(body).encode("utf-8"),
                headers={"Content-Type": "application/json", "User-Agent": USER_AGENT},
            )
            with urllib.request.urlopen(request, timeout=30):
                return True
        except urllib.error.HTTPError as error:
            problem, retryable = f"HTTP {error.code}", error.code == 429 or error.code >= 500
        except (OSError, http.client.HTTPException, ValueError) as error:
            # The address contains the token and can appear in the error text, so only the type is reported.
            problem, retryable = type(error).__name__, isinstance(error, OSError)
        if delay is None or not retryable:
            print(f"::warning::The Telegram alert was not sent ({problem}).")
            return False
        time.sleep(delay)


def open_maintenance_issues(status: dict[str, Any], now: datetime) -> int:
    """Open one issue per site and trigger, unless one is open or was closed recently."""
    pending = [(location, alert) for location in status["locations"] for alert in location["alerts"]]
    if not pending:
        return 0
    token, repository = os.environ.get("GITHUB_TOKEN"), os.environ.get("GITHUB_REPOSITORY")
    if not token or not repository:
        raise MonitorError("Set GITHUB_TOKEN and GITHUB_REPOSITORY to open maintenance issues.")

    cutoff = f"{(now - ALERT_COOLDOWN).astimezone(timezone.utc):%Y-%m-%dT%H:%M:%SZ}"
    known = list_alert_issues(repository, token, state="open") + [
        issue for issue in list_alert_issues(repository, token, state="closed", since=cutoff)
        if issue["closed_at"] >= cutoff
    ]
    created = 0
    telegram = telegram_settings()
    for location, alert in pending:
        marker = f"<!-- corrosion-monitor:{location['location_id']}:{alert['type']} -->"
        if any(marker in (issue["body"] or "") for issue in known):
            continue
        issue = _github_request(f"{GITHUB_API}/repos/{repository}/issues", token, render_issue(location, alert, marker))
        created += 1
        # Sent with the new issue, so the run every six hours does not repeat the same alert.
        if telegram:
            send_telegram(telegram, render_telegram(location, alert, issue.get("html_url")))
    return created


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", nargs="?", choices=("collect", "alert"), default="collect")
    command = parser.parse_args().command
    now = datetime.now(MUSCAT)

    if command == "alert":
        status = json.loads((DATA_DIR / STATUS_NAME).read_text(encoding="utf-8"))
        print(f"Opened {open_maintenance_issues(status, now)} maintenance issues.")
        return 0

    status, added = collect(now)
    for item in status["locations"]:
        print(
            f"{item['location_id']:13} RH {item['humidity_percent']:g} %, TOW {item['annual_tow_hours']} h/year, "
            f"chloride {item['annual_chloride_mg_m2_day']:g} mg/m²·day, "
            f"steel {item['carbon_steel_um_per_year']:g} µm/year {item['estimated_iso_9223_category']}, "
            f"zinc {item['galvanized_steel_um_per_year']:g} {item['galvanized_steel_category']}, "
            f"aluminium {item['aluminum_um_per_year']:g} {item['aluminum_category']}, "
            f"alerts: {', '.join(alert['type'] for alert in item['alerts']) or 'none'}"
        )
    print(f"Added {added} rows to {ARCHIVE_NAME}.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except MonitorError as error:
        print(f"Error: {error}", file=sys.stderr)
        raise SystemExit(1) from error
