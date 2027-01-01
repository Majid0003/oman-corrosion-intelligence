// Pure calculations: no DOM, no network. Thickness in mm, lengths in m, stress in MPa, time in years.

const YEAR_MS = 365.2425 * 24 * 60 * 60 * 1000;
/** US dollars for one Omani rial: the fixed peg, defined once. */
export const OMR_PER_USD = 2.6008;
export const OMR_TO_USD = OMR_PER_USD;
export const COLORS = { healthy: "#10b981", watch: "#f59e0b", critical: "#ef4444" };

const SEVERITY = { healthy: 0, watch: 1, critical: 2 };
const TANK_FLOOR_MM = 2.54;
const TANK_MAX_INTERVAL = 15;
const PIPE_MAX_INTERVAL = { 1: 5, 2: 10, 3: 10 };
const ALERT_MARGIN_MM = { tank: 1, pipe: 0.8 };

// Assumptions of the first financial screening model. It has no screen any more: decisions come from scenario.js and
// decision.js, and only earlier callers and tests use it.
export const RISK_ASSUMPTIONS = { rateSpread: 0.4, cuiRateFactor: 2 };

function yearsBetween(start, end) {
  return (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / YEAR_MS;
}

export function addYears(date, years) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + years * YEAR_MS).toISOString().slice(0, 10);
}

export function corrosionRate(initial, current, years) {
  return years > 0 ? Math.max(0, (initial - current) / years) : 0;
}

export function remainingLife(current, minimum, rate) {
  if (current <= minimum) return 0;
  return rate > 0 ? (current - minimum) / rate : Infinity;
}

export function classify({ rul, thickness, alert, cui }) {
  if (cui || rul < 2) return "critical";
  return rul <= 5 || thickness <= alert ? "watch" : "healthy";
}

/** API 653 allowable stress: lower values apply to the two bottom courses. */
function tankAllowableStress({ yield: y, tensile: t }, courseIndex) {
  return courseIndex < 2 ? Math.min(0.8 * y, 0.429 * t) : Math.min(0.88 * y, 0.472 * t);
}

/** API 653 one-foot method for a whole course; `head` runs from the course bottom to the maximum liquid level. */
export function tankMinimumThickness({ diameter, head, gravity, stress, efficiency }) {
  return Math.max(TANK_FLOOR_MM, (4.9 * Math.max(0, head - 0.3) * diameter * gravity) / (stress * efficiency));
}

/** ASME B31.3 pressure thickness (Y = 0.4), but never below the structural minimum. */
function pipeMinimumThickness({ outsideDiameter, pressure, stress, efficiency, structural }) {
  return Math.max(structural, (pressure * outsideDiameter) / (2 * (stress * efficiency + 0.4 * pressure)));
}

export function pointMinimum(asset, index) {
  if (asset.kind === "pipe") return pipeMinimumThickness(asset);
  return tankMinimumThickness({
    diameter: asset.diameter,
    head: asset.liquidLevel - index * asset.courseHeight,
    gravity: asset.gravity,
    stress: tankAllowableStress(asset.material, index),
    efficiency: asset.efficiency,
  });
}

/** API 653 / API 570: the next thickness survey falls at half the remaining life, up to a fixed maximum. */
function inspectionInterval(asset, rul) {
  const maximum = asset.kind === "tank" ? TANK_MAX_INTERVAL : PIPE_MAX_INTERVAL[asset.pipeClass];
  return Math.min(rul / 2, maximum);
}

function assessPoint(asset, index, quarter) {
  const point = asset.points[index];
  const reading = point.readings[quarter];
  const minimum = pointMinimum(asset, index);
  const alert = minimum + ALERT_MARGIN_MM[asset.kind];
  const years = yearsBetween(asset.installed, reading.date);
  const rate = corrosionRate(point.nominal, reading.thickness, years);
  const rul = remainingLife(reading.thickness, minimum, rate);

  const previous = quarter > 0 ? point.readings[0] : null;
  const span = previous ? yearsBetween(previous.date, reading.date) : 0;
  const shortTermRate = span > 0 ? corrosionRate(previous.thickness, reading.thickness, span) : null;

  return {
    index, reading, nominal: point.nominal, minimum, alert, years, rate, shortTermRate, rul,
    status: classify({ rul, thickness: reading.thickness, alert, cui: reading.cui }),
    nextInspection: addYears(reading.date, inspectionInterval(asset, rul)),
  };
}

export function assessAsset(asset, quarter) {
  const points = asset.points.map((_, index) => assessPoint(asset, index, quarter));
  const governing = points.reduce((worst, point) => {
    const difference = SEVERITY[point.status] - SEVERITY[worst.status];
    return difference > 0 || (difference === 0 && point.rul < worst.rul) ? point : worst;
  });
  return { asset, points, governing, status: governing.status, cui: points.some((point) => point.reading.cui) };
}

export const bySeverity = (a, b) =>
  SEVERITY[b.status] - SEVERITY[a.status] || a.governing.rul - b.governing.rul;

export function countByStatus(items) {
  const counts = { healthy: 0, watch: 0, critical: 0 };
  for (const item of items) counts[item.status] += 1;
  return counts;
}

const clamp = (value, low, high) => Math.min(Math.max(value, low), high);

/** ISO 9223:2012 carbon-steel dose-response equation, split into its SO2 and chloride terms (µm/year). */
export function steelDoseResponse({ temperature, humidity, so2, chloride }) {
  const t = clamp(temperature, -17.1, 28.7);
  const rh = clamp(humidity, 34, 93);
  const sulphur = 1.77 * clamp(so2, 0.7, 150.4) ** 0.52
    * Math.exp(0.02 * rh + (t <= 10 ? 0.15 : -0.054) * (t - 10));
  const salt = 0.102 * clamp(chloride, 0.4, 760.5) ** 0.62 * Math.exp(0.033 * rh + 0.04 * t);
  return { sulphur, salt, total: sulphur + salt };
}

/** How many times faster bare steel corrodes at the site because of airborne salt. */
export function saltAcceleration(location) {
  const { sulphur, total } = steelDoseResponse({
    temperature: location.annual_temperature_c,
    humidity: location.annual_humidity_percent,
    so2: location.annual_so2_mg_m2_day,
    chloride: location.annual_chloride_mg_m2_day,
  });
  return total / sulphur;
}

function normalCdf(z) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const tail = Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI)
    * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z >= 0 ? 1 - tail : tail;
}

/** Chance that the wall reaches T-min within `years`, treating the corrosion rate as lognormal. */
function failureProbability(remaining, rate, years, spread = RISK_ASSUMPTIONS.rateSpread) {
  if (remaining <= 0) return 1;
  if (rate <= 0 || years <= 0) return 0;
  return normalCdf(Math.log((rate * years) / remaining) / spread);
}

/**
 * Undiscounted expected loss with and without a preventive programme.
 * `rateShift` (mm/yr) moves the plant to another site's atmosphere.
 */
export function financialRisk(assessments, options) {
  const { horizon, repairShare, downtimeDays, downtimeCost, programCost, effectiveness, rateShift = 0 } = options;

  const probability = (assessment, years, treated) => Math.max(...assessment.points.map((point) => {
    const site = point.rate > 0 ? Math.max(0.1 * point.rate, point.rate + rateShift) : 0;
    const rate = treated ? site * (1 - effectiveness) : site * (point.reading.cui ? RISK_ASSUMPTIONS.cuiRateFactor : 1);
    return failureProbability(point.reading.thickness - point.minimum, rate, years);
  }));

  const consequence = ({ asset }) => asset.replacement * repairShare + downtimeDays * downtimeCost;
  const expected = (years, treated) =>
    assessments.reduce((sum, item) => sum + probability(item, years, treated) * consequence(item), 0);

  const curve = Array.from({ length: horizon + 1 }, (_, year) => ({
    year, untreated: expected(year, false), treated: expected(year, true),
  }));
  const { untreated, treated } = curve[horizon];
  const avoided = untreated - treated;
  const payback = curve.find((step) => step.year > 0 && step.untreated - step.treated >= programCost);

  return {
    curve, untreated, treated, avoided,
    net: avoided - programCost,
    roi: programCost > 0 ? (avoided - programCost) / programCost : null,
    paybackYear: payback ? payback.year : null,
    drivers: assessments
      .map((item) => {
        const chance = probability(item, horizon, false);
        return { asset: item.asset, status: item.status, probability: chance, loss: chance * consequence(item) };
      })
      .sort((a, b) => b.loss - a.loss),
  };
}

export class CsvError extends Error {
  constructor(code, params = {}) {
    super(code);
    this.code = code;
    this.params = params;
  }
}

function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  const endRow = () => {
    row.push(cell.trim());
    cell = "";
    if (row.some((value) => value !== "")) rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i += 1) {
    const character = text[i];
    if (quoted) {
      if (character !== '"') cell += character;
      else if (text[i + 1] === '"') { cell += '"'; i += 1; }
      else quoted = false;
    } else if (character === '"') quoted = true;
    else if (character === ",") { row.push(cell.trim()); cell = ""; }
    else if (character === "\n") endRow();
    else if (character !== "\r") cell += character;
  }
  if (quoted) throw new CsvError("csvQuote");
  endRow();
  return rows;
}

const COLUMNS = {
  asset: ["asset_id", "id", "tag"],
  point: ["course", "cml", "point", "الحلقة"],
  quarter: ["quarter", "الفصل", "الربع"],
  thickness: ["thickness_mm", "thickness", "السماكة"],
  method: ["inspection_type", "type", "نوع_الفحص"],
  date: ["date", "inspection_date", "التاريخ"],
  cui: ["cui_detected", "cui", "رطوبة_cui"],
};
export const MAX_CSV_CHARS = 1_000_000;

/** Mill tolerance and gauge error can exceed the nominal value, but not by more than this. */
export const maximumThickness = (nominal) => nominal * 1.2;

export const isCalendarDate = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

/** Null when the cell is empty or unclear, so that only an explicit "no" can clear a finding. */
const readFlag = (text) => (/^(1|true|yes|نعم)$/i.test(text) ? true : /^(0|false|no|لا)$/i.test(text) ? false : null);

/** Validates a whole field-inspection file before anything is applied. A missing course means course/CML 1. */
export function readInspections(text, assets, defaultDates) {
  if (text.length > MAX_CSV_CHARS) throw new CsvError("csvTooLarge");
  const rows = parseCsv(text.replace(/^\uFEFF/, ""));
  if (rows.length < 2) throw new CsvError("csvEmpty");
  const headers = rows.shift().map((value) => value.toLowerCase());
  const columns = Object.fromEntries(
    Object.entries(COLUMNS).map(([key, names]) => [key, headers.findIndex((header) => names.includes(header))]),
  );
  if (columns.asset < 0 || columns.quarter < 0 || columns.thickness < 0) throw new CsvError("csvColumns");

  const seen = new Set();
  return rows.map((cells, position) => {
    const row = position + 2;
    const read = (key) => (columns[key] >= 0 ? cells[columns[key]] ?? "" : "");
    const id = read("asset").toLowerCase();
    const asset = assets.find((item) => item.id === id || item.tag.toLowerCase() === id);
    if (!asset) throw new CsvError("csvAsset", { row });

    const pointNumber = read("point") === "" ? 1 : Number(read("point"));
    if (!Number.isInteger(pointNumber) || pointNumber < 1 || pointNumber > asset.points.length) {
      throw new CsvError("csvPoint", { row, max: asset.points.length });
    }
    const quarterMatch = /^Q([1-4])$/i.exec(read("quarter"));
    if (!quarterMatch) throw new CsvError("csvQuarter", { row });
    const quarter = Number(quarterMatch[1]) - 1;

    const maximum = maximumThickness(asset.points[pointNumber - 1].nominal);
    const thickness = read("thickness") === "" ? NaN : Number(read("thickness"));
    if (!(thickness > 0 && thickness <= maximum)) {
      throw new CsvError("csvThickness", { row, max: maximum.toFixed(1) });
    }
    const date = read("date") || defaultDates[quarter];
    if (!isCalendarDate(date) || date <= asset.installed) throw new CsvError("csvDate", { row });

    const key = `${asset.id}:${pointNumber}:${quarter}:${date}`;
    if (seen.has(key)) throw new CsvError("csvDuplicate", { row });
    seen.add(key);
    return {
      assetId: asset.id, point: pointNumber - 1, quarter,
      reading: { thickness, date, method: read("method") || "UT", cui: readFlag(read("cui")) },
    };
  });
}

const ARCHIVE_METRICS = {
  chloride: "chloride_24h_mg_m2_day",
  humidity: "humidity_percent",
  wetness: "tow_24h_hours",
};
const SLOTS_PER_DAY = 4;
const MIN_MONTH_SLOTS = 10 * SLOTS_PER_DAY;

/** Monthly and quarterly means per region from the cumulative archive; months with under 10 days are dropped. */
export function summarizeArchive(text, monthLimit = 12) {
  const [headers, ...rows] = parseCsv(text);
  const column = (name) => {
    const index = headers.indexOf(name);
    if (index < 0) throw new CsvError("csvColumns");
    return index;
  };
  const timestamp = column("timestamp"), region = column("location_id");
  const metrics = Object.entries(ARCHIVE_METRICS).map(([key, name]) => [key, column(name)]);
  const groups = new Map();
  const add = (key, row) => {
    let group = groups.get(key);
    if (!group) groups.set(key, group = { count: 0, chloride: 0, humidity: 0, wetness: 0 });
    group.count += 1;
    for (const [metric, index] of metrics) group[metric] += Number(row[index]);
  };
  const months = new Set();
  for (const row of rows) {
    const month = row[timestamp].slice(0, 7);
    months.add(month);
    add(`${row[region]}|${month}`, row);
    add(`${row[region]}|${month.slice(0, 4)}-Q${Math.ceil(Number(month.slice(5)) / 3)}`, row);
  }
  const mean = (regionId, period) => {
    const group = groups.get(`${regionId}|${period}`);
    if (!group || group.count < MIN_MONTH_SLOTS) return null;
    return Object.fromEntries(metrics.map(([metric]) => [metric, group[metric] / group.count]));
  };
  const regions = [...new Set(rows.map((row) => row[region]))];
  return {
    rows: rows.length,
    months: [...months].sort().filter((month) => regions.some((id) => mean(id, month))).slice(-monthLimit),
    mean,
  };
}

// Share of the process-to-ambient difference that reaches the outer surface.
const SURFACE_COUPLING = { dry: 0.07, wet: 0.34, bare: 0.8 };

/** Illustrative surface temperatures: wet insulation conducts heat, so it shows warm above a hot process. */
export function thermalField({ asset, index, reading, ambient, columns = 96, rows = 40 }) {
  let seed = [...`${asset.id}:${index}`].reduce((hash, c) => (Math.imul(hash, 31) + c.charCodeAt(0)) | 0, 7);
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    return (seed >>> 0) / 2 ** 32;
  };
  const difference = asset.temperature - ambient;
  const dry = ambient + difference * (asset.insulated ? SURFACE_COUPLING.dry : SURFACE_COUPLING.bare);
  const wet = ambient + difference * SURFACE_COUPLING.wet;
  const waves = Array.from({ length: 5 }, () => [random() * 0.22, random() * 0.3, random() * 6.28]);
  const spots = reading.cui
    ? Array.from({ length: 4 }, (_, i) => ({
        x: columns * (0.42 + (random() - 0.5) * (i ? 0.5 : 0.1)), y: rows * (0.5 + (random() - 0.5) * (i ? 0.6 : 0.1)),
        rx: columns * (i ? 0.06 + random() * 0.06 : 0.15), ry: rows * (i ? 0.12 + random() * 0.1 : 0.27),
        strength: i ? 0.35 + random() * 0.3 : 1,
      }))
    : [];
  const values = new Float32Array(columns * rows);
  let low = Infinity, high = -Infinity;
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < columns; x += 1) {
      const ripple = waves.reduce((sum, [fx, fy, phase]) => sum + Math.sin(x * fx + y * fy + phase), 0) / waves.length;
      const damp = Math.min(1, spots.reduce(
        (sum, s) => sum + s.strength * Math.exp(-(((x - s.x) / s.rx) ** 2) - ((y - s.y) / s.ry) ** 2), 0));
      const seam = x % 32 === 0 ? -0.35 : 0;
      const value = dry + (wet - dry) * damp + ripple * 0.5 + seam;
      values[y * columns + x] = value;
      low = Math.min(low, value);
      high = Math.max(high, value);
    }
  }
  return { columns, rows, values, low, high, dry };
}
