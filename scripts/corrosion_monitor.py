#!/usr/bin/env python3
"""Collect current weather and maintain an estimated corrosion-risk history."""

from __future__ import annotations

import csv
import json
import math
import os
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo


ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "data"
CSV_PATH = DATA_DIR / "corrosion_database.csv"
STATUS_PATH = DATA_DIR / "latest_status.json"
MUSCAT = ZoneInfo("Asia/Muscat")
WEATHER_URL = "https://api.open-meteo.com/v1/forecast"
GITHUB_API = "https://api.github.com"
USER_AGENT = "oman-corrosion-intelligence/1.0"
ALERT_SCORE_THRESHOLD = 50

LOCATIONS = (
    {"id": "sohar-port", "name": "ميناء صحار الصناعي والمنطقة الحرة", "latitude": 24.4961, "longitude": 56.6186},
    {"id": "sohar-madayn", "name": "منطقة صحار الصناعية - مدائن", "latitude": 24.3642, "longitude": 56.6311},
    {"id": "duqm", "name": "المنطقة الاقتصادية الخاصة بالدقم", "latitude": 19.6643, "longitude": 57.7047},
    {"id": "sur", "name": "المنطقة الصناعية بصور", "latitude": 22.5667, "longitude": 59.5289},
    {"id": "rusayl", "name": "منطقة الرسيل الصناعية - مدائن", "latitude": 23.5686, "longitude": 58.1917},
    {"id": "seeb", "name": "السيب / مسقط الساحلية", "latitude": 23.6703, "longitude": 58.1891},
)

CSV_FIELDS = (
    "timestamp", "location_id", "location_name", "latitude", "longitude",
    "humidity_percent", "temperature_c", "dew_point_c", "wind_speed_kmh",
    "risk_score", "estimated_iso_9223_category",
)

CATEGORY_THRESHOLDS = ((15, "C1"), (30, "C2"), (50, "C3"), (70, "C4"), (101, "C5"))


class MonitorError(RuntimeError):
    """A required external response or persisted record was invalid."""


def classify_risk(score: float) -> str:
    """Map a weather-derived proxy score to an explicitly estimated C1-C5 band."""
    for ceiling, category in CATEGORY_THRESHOLDS:
        if score < ceiling:
            return category
    return "C5"


def calculate_risk(humidity: float, temperature: float, dew_point: float, wind_speed: float) -> float:
    """Return a 0-100 environmental proxy, not a measured ISO corrosion rate."""
    values = (humidity, temperature, dew_point, wind_speed)
    if not all(math.isfinite(value) for value in values):
        raise ValueError("Weather measurements must be finite numbers.")
    if not 0 <= humidity <= 100 or wind_speed < 0 or dew_point > temperature + 1:
        raise ValueError("Weather measurements are outside their valid ranges.")

    humidity_load = max(0.0, min(55.0, (humidity - 40.0) * 0.92))
    dew_gap = max(0.0, temperature - dew_point)
    condensation_load = max(0.0, 25.0 * (1.0 - dew_gap / 12.0))
    wind_load = min(15.0, wind_speed / 40.0 * 15.0)
    temperature_load = 5.0 if 10.0 <= temperature <= 40.0 else 0.0
    return round(min(100.0, humidity_load + condensation_load + wind_load + temperature_load), 1)


def _read_json(url: str, headers: dict[str, str] | None = None) -> dict[str, Any]:
    request = urllib.request.Request(url, headers=headers or {}, method="GET")
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as error:
        raise MonitorError(f"Unable to retrieve valid JSON from {url}: {error}") from error
    if not isinstance(payload, dict):
        raise MonitorError(f"Expected a JSON object from {url}.")
    return payload


def fetch_weather(location: dict[str, Any]) -> dict[str, float]:
    params = urllib.parse.urlencode({
        "latitude": location["latitude"],
        "longitude": location["longitude"],
        "current": "relative_humidity_2m,temperature_2m,dew_point_2m,wind_speed_10m",
        "timezone": "UTC",
    })
    payload = _read_json(f"{WEATHER_URL}?{params}", {"User-Agent": USER_AGENT})
    current = payload.get("current")
    if not isinstance(current, dict):
        raise MonitorError(f"Open-Meteo response has no current measurements for {location['id']}.")
    keys = {
        "humidity": "relative_humidity_2m",
        "temperature": "temperature_2m",
        "dew_point": "dew_point_2m",
        "wind_speed": "wind_speed_10m",
    }
    try:
        measurements = {name: float(current[key]) for name, key in keys.items()}
    except (KeyError, TypeError, ValueError) as error:
        raise MonitorError(f"Open-Meteo returned incomplete measurements for {location['id']}.") from error
    if not all(math.isfinite(value) for value in measurements.values()):
        raise MonitorError(f"Open-Meteo returned non-finite measurements for {location['id']}.")
    return measurements


def collect_readings(now: datetime | None = None) -> list[dict[str, Any]]:
    timestamp = (now or datetime.now(MUSCAT)).astimezone(MUSCAT).isoformat(timespec="seconds")
    readings = []
    for location in LOCATIONS:
        weather = fetch_weather(location)
        risk_score = calculate_risk(
            weather["humidity"], weather["temperature"], weather["dew_point"], weather["wind_speed"]
        )
        readings.append({
            "timestamp": timestamp,
            "location_id": location["id"],
            "location_name": location["name"],
            "latitude": location["latitude"],
            "longitude": location["longitude"],
            "humidity_percent": weather["humidity"],
            "temperature_c": weather["temperature"],
            "dew_point_c": weather["dew_point"],
            "wind_speed_kmh": weather["wind_speed"],
            "risk_score": risk_score,
            "estimated_iso_9223_category": classify_risk(risk_score),
        })
    return readings


def save_readings(readings: list[dict[str, Any]]) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    needs_header = not CSV_PATH.exists() or CSV_PATH.stat().st_size == 0
    with CSV_PATH.open("a", newline="", encoding="utf-8") as history:
        writer = csv.DictWriter(history, fieldnames=CSV_FIELDS)
        if needs_header:
            writer.writeheader()
        writer.writerows({key: reading[key] for key in CSV_FIELDS} for reading in readings)

    status = {
        "generated_at": readings[0]["timestamp"] if readings else datetime.now(MUSCAT).isoformat(timespec="seconds"),
        "risk_method": "Weather-derived screening estimate; not an ISO 9223 field classification.",
        "locations": readings,
    }
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=DATA_DIR, delete=False) as temporary:
        json.dump(status, temporary, ensure_ascii=False, indent=2)
        temporary.write("\n")
        temporary_path = Path(temporary.name)
    temporary_path.replace(STATUS_PATH)


def _github_request(url: str, token: str, method: str = "GET", body: dict[str, Any] | None = None) -> Any:
    headers = {
        "Accept": "application/vnd.github+json",
        "Authorization": f"Bearer {token}",
        "User-Agent": USER_AGENT,
        "X-GitHub-Api-Version": "2022-11-28",
    }
    data = json.dumps(body).encode("utf-8") if body is not None else None
    if data is not None:
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            result = response.read()
    except urllib.error.HTTPError as error:
        detail = error.read().decode("utf-8", errors="replace")
        raise MonitorError(f"GitHub API returned HTTP {error.code}: {detail}") from error
    except (urllib.error.URLError, TimeoutError) as error:
        raise MonitorError(f"Unable to reach GitHub API: {error}") from error
    if not result:
        return None
    try:
        return json.loads(result.decode("utf-8"))
    except json.JSONDecodeError as error:
        raise MonitorError("GitHub API returned invalid JSON.") from error


def list_open_issues(repository: str, token: str) -> list[dict[str, Any]]:
    issues: list[dict[str, Any]] = []
    page = 1
    while True:
        query = urllib.parse.urlencode({"state": "open", "per_page": 100, "page": page})
        payload = _github_request(f"{GITHUB_API}/repos/{repository}/issues?{query}", token)
        if not isinstance(payload, list):
            raise MonitorError("GitHub API returned an invalid open-issues list.")
        issues.extend(issue for issue in payload if "pull_request" not in issue)
        if len(payload) < 100:
            return issues
        page += 1


def open_maintenance_issues(readings: list[dict[str, Any]]) -> int:
    token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    repository = os.environ.get("GITHUB_REPOSITORY")
    elevated = [
        reading for reading in readings
        if reading["risk_score"] >= ALERT_SCORE_THRESHOLD
    ]
    if not elevated:
        print("No locations meet the preventive-maintenance alert threshold.")
        return 0
    if not token or not repository:
        print("Warning: GitHub issue creation skipped; set GITHUB_TOKEN and GITHUB_REPOSITORY.", file=sys.stderr)
        return 0

    open_issues = list_open_issues(repository, token)
    created = 0
    for reading in elevated:
        marker = f"<!-- corrosion-monitor:{reading['location_id']} -->"
        if any(marker in (issue.get("body") or "") for issue in open_issues):
            print(f"An open maintenance issue already exists for {reading['location_id']}.")
            continue
        title = f"مراجعة تآكل وقائية: {reading['location_name']} ({reading['estimated_iso_9223_category']})"
        body = "\n".join((
            marker,
            "رصد محرك متابعة التآكل خطراً بيئياً مرتفعاً؛ يلزم تقييم مهندس وفحص ميداني قبل اتخاذ قرار صيانة.",
            "",
            f"- وقت القراءة (Asia/Muscat): {reading['timestamp']}",
            f"- مؤشر الفرز البيئي: {reading['risk_score']}/100",
            f"- الفئة التقديرية: {reading['estimated_iso_9223_category']}",
            f"- الرطوبة: {reading['humidity_percent']}%",
            f"- الحرارة / نقطة الندى: {reading['temperature_c']}°C / {reading['dew_point_c']}°C",
            f"- سرعة الرياح: {reading['wind_speed_kmh']} كم/س",
            "",
            "هذه قراءة فرز من بيانات الطقس وليست تصنيف ISO 9223 معتمداً أو بديلاً عن قياسات التآكل الميدانية.",
        ))
        _github_request(
            f"{GITHUB_API}/repos/{repository}/issues",
            token,
            method="POST",
            body={"title": title, "body": body},
        )
        open_issues.append({"body": body})
        created += 1
        print(f"Created a preventive-maintenance issue for {reading['location_id']}.")
    return created


def main() -> int:
    readings = collect_readings()
    save_readings(readings)
    for reading in readings:
        print(
            f"{reading['location_id']}: score={reading['risk_score']}, "
            f"estimated category={reading['estimated_iso_9223_category']}"
        )
    open_maintenance_issues(readings)
    print(f"Saved {len(readings)} location readings to {CSV_PATH.relative_to(ROOT)}.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except MonitorError as error:
        print(f"Error: {error}", file=sys.stderr)
        raise SystemExit(1) from error
