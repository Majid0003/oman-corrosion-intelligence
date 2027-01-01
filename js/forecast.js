// Seven-day weather window for coating and inspection. Reads the Open-Meteo hourly forecast; no network or DOM here.

/** ISO 8502-4: the steel at least 3 °C above the dew point. Relative humidity below 85%, and no rain. */
export const WEATHER_LIMITS = { humidity: 85, spread: 3 };
/** Reference limits for a crawler with a UT probe: dry steel to grip and couple on. Typical values, editable by the crew. */
export const INSPECTION_LIMITS = { margin: 1, wind: 40 };
export const WORK_HOURS = [6, 18];
const HOUR_MS = 3_600_000;

export const forecastUrl = ([longitude, latitude]) =>
  `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}`
  + "&hourly=temperature_2m,relative_humidity_2m,dew_point_2m,precipitation,wind_speed_10m&forecast_days=7&timezone=Asia%2FMuscat";

const FIELDS = { temperature: "temperature_2m", humidity: "relative_humidity_2m", dewPoint: "dew_point_2m", rain: "precipitation" };
/** Optional: a forecast saved before wind was requested has none, and then wind is never judged. */
const WIND = "wind_speed_10m";

/** What stops the work in one hour, or null when it is safe. A missing value is never treated as safe. */
export function blockerOf({ temperature, humidity, dewPoint, rain }) {
  if (![temperature, humidity, dewPoint, rain].every(Number.isFinite)) return "missing";
  if (rain > 0) return "rain";
  if (humidity >= WEATHER_LIMITS.humidity) return "humidity";
  return temperature - dewPoint < WEATHER_LIMITS.spread ? "dew" : null;
}

/**
 * What stops a crawler and its UT probe in one hour, or null. Humidity alone does not: that limit belongs to coating.
 * `wind` is judged only when the forecast has it; an hour where it should be there and is not counts as missing.
 */
export function inspectionBlocker(hour, limits = INSPECTION_LIMITS) {
  const { temperature, dewPoint, rain } = hour;
  if (![temperature, dewPoint, rain].every(Number.isFinite) || ("wind" in hour && !Number.isFinite(hour.wind))) return "missing";
  if (rain > 0) return "rain";
  if (temperature - dewPoint < limits.margin) return "wet";
  return "wind" in hour && hour.wind >= limits.wind ? "wind" : null;
}

const coatingBlocker = ({ blocker }) => blocker;

/**
 * Hours of the forecast in Muscat time. Open-Meteo stamps rain with the end of the hour it fell in, so the rain of an
 * hour is read from the next entry; the very last hour has none and counts as missing. Throws when the response does not have the expected shape.
 */
export function readForecast(response) {
  const { time, ...hourly } = response.hourly;
  if (!Array.isArray(time) || !time.length || Object.values(FIELDS).some((name) => hourly[name]?.length !== time.length)) {
    throw new Error("Unexpected forecast format");
  }
  const windy = hourly[WIND]?.length === time.length;
  return time.map((moment, index) => {
    const hour = { time: moment, ...Object.fromEntries(Object.entries(FIELDS).map(([key, name]) => [key, hourly[name][key === "rain" ? index + 1 : index]])) };
    if (windy) hour.wind = hourly[WIND][index];
    return { ...hour, spread: hour.temperature - hour.dewPoint, blocker: blockerOf(hour) };
  });
}

/** Local time `hours` later, for example `2026-12-27T23:00` + 1 → `2026-12-28T00:00`. */
export const addHours = (time, hours) => new Date(Date.parse(`${time.slice(0, 13)}:00:00Z`) + hours * HOUR_MS).toISOString().slice(0, 16);

/** Runs of safe hours, as `{ from, to, hours }` with `to` at the end of the last hour. `blockerIn` picks the track; coating by default. */
export function safeWindows(hours, blockerIn = coatingBlocker) {
  const windows = [];
  for (const hour of hours) {
    if (blockerIn(hour)) continue;
    const { time } = hour;
    const last = windows.at(-1);
    if (last?.to === time) Object.assign(last, { to: addHours(time, 1), hours: last.hours + 1 });
    else windows.push({ from: time, to: addHours(time, 1), hours: 1 });
  }
  return windows;
}

const inDaylight = ({ time }) => { const hour = Number(time.slice(11, 13)); return hour >= WORK_HOURS[0] && hour < WORK_HOURS[1]; };
const longest = (windows) => windows.reduce((best, window) => (window.hours > (best?.hours ?? 0) ? window : best), null);

/** One entry per calendar day with whole hours still ahead of `now`, with its longest safe run in working hours. */
export function dailyWindows(hours, now, blockerIn = coatingBlocker) {
  const from = now.slice(0, 16);
  const dates = [...new Set(hours.map(({ time }) => time.slice(0, 10)))];
  return dates.map((date) => {
    const all = hours.filter(({ time }) => time.startsWith(date));
    const ahead = all.filter(({ time }) => time.slice(0, 16) >= from);
    return { date, hours: all.map((hour) => ({ ...hour, past: !ahead.includes(hour) })), ahead: ahead.length, best: longest(safeWindows(ahead.filter(inDaylight), blockerIn)) };
  }).filter(({ ahead }) => ahead);
}

/** First run of safe working hours long enough for the job. */
export const firstWindow = (days, hoursNeeded, blockerIn = coatingBlocker) =>
  days.flatMap(({ hours }) => safeWindows(hours.filter((hour) => !hour.past && inDaylight(hour)), blockerIn)).find((window) => window.hours >= hoursNeeded) ?? null;
