// Maintenance plan for one inspection point: when to do the work, which coating, and roughly what it costs. Pure calculations.
import { addYears } from "./engineering.js";

const DAY_MS = 86_400_000;
const HORIZON_MONTHS = 12;
const WINDOW_MONTHS = 2;
/** Time to arrange isolation, access and materials. */
const LEAD_DAYS = 14;
const IMMEDIATE_DAYS = 30;

/** Average share of the bare corrosion rate that remains under a barrier coating over its design life (ISO 12944-5). */
export const COATING_FACTOR = 0.22;
export const COATING_LIFE_YEARS = 12;
/**
 * A wall with less life than this at the bare rate would reach T-min before its coating is renewed, so its thinnest part
 * is patched and the plate needs a physical assessment: coating cannot restore steel.
 */
export const PATCH_BELOW_YEARS = COATING_LIFE_YEARS * COATING_FACTOR;

const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const addMonths = (month, count) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + count, 1)).toISOString().slice(0, 7);
const lastDay = (month) => addDays(`${addMonths(month, 1)}-01`, -1);

/**
 * Twelve calendar months of a region, January first, each with a 0..1 `load` that weighs humidity and salt equally.
 * Null when the archive does not cover the whole year.
 */
export function seasonalProfile(archive, regionId) {
  const months = new Array(12).fill(null);
  for (const month of archive.months) months[Number(month.slice(5)) - 1] = archive.mean(regionId, month) ?? months[Number(month.slice(5)) - 1];
  if (months.includes(null)) return null;
  const scale = (metric) => {
    const values = months.map((item) => item[metric]), low = Math.min(...values), range = Math.max(...values) - low;
    return (value) => (range ? (value - low) / range : 0);
  };
  const humidity = scale("humidity"), chloride = scale("chloride");
  return months.map((item) => ({ ...item, load: (humidity(item.humidity) + chloride(item.chloride)) / 2 }));
}

/** Date by which the work must be done. Half the remaining life follows the API inspection-interval rule. */
function deadlineOf({ reading, minimum, rul, status }, today) {
  const soonest = addDays(today, IMMEDIATE_DAYS), horizon = addDays(today, 365);
  if (reading.cui || reading.thickness <= minimum) return { deadline: soonest, urgency: "immediate" };
  const half = Number.isFinite(rul) ? addYears(reading.date, Math.min(rul, 100) / 2) : horizon;
  if (status === "healthy" || half >= horizon) return { deadline: horizon, urgency: status === "healthy" ? "routine" : "season" };
  return half <= soonest ? { deadline: soonest, urgency: "immediate" } : { deadline: half, urgency: "deadline" };
}

function bestWindow(profile, months) {
  const load = (month) => profile[Number(month.slice(5)) - 1].load;
  const windows = months.slice(0, 1 - WINDOW_MONTHS).map((from, index) => {
    const span = months.slice(index, index + WINDOW_MONTHS);
    return { from, to: span.at(-1), load: span.reduce((sum, month) => sum + load(month), 0) / WINDOW_MONTHS };
  });
  return windows.sort((a, b) => a.load - b.load || a.from.localeCompare(b.from))[0] ?? null;
}

/** Best two-month window up to `deadline`, before the humidity peak unless the months before it are the worse half of the year. */
export function chooseWindow(profile, today, deadline) {
  const ready = addDays(today, LEAD_DAYS);
  const first = ready.endsWith("-01") ? ready.slice(0, 7) : addMonths(ready.slice(0, 7), 1);
  const year = Array.from({ length: HORIZON_MONTHS }, (_, index) => addMonths(first, index));
  const humidity = (month) => profile[Number(month.slice(5)) - 1].humidity;
  const peakAmong = (months) => months.reduce((peak, month) => (humidity(month) > humidity(peak) ? month : peak));
  const pick = (months) => {
    const before = bestWindow(profile, months.filter((month) => month < peakAmong(year)));
    return before && before.load <= 0.5 ? before : bestWindow(profile, months);
  };
  const ideal = pick(year);
  const window = pick(year.filter((month) => lastDay(month) <= deadline));
  const from = (window ?? ideal).to;
  const peak = peakAmong(Array.from({ length: HORIZON_MONTHS - WINDOW_MONTHS }, (_, index) => addMonths(from, index + 1)));
  return { ideal, window, peak };
}

/** Coating systems. Layers in µm of dry film; `sa` is the ISO 8501-1 blast grade and `rate` the applied cost in OMR/m². */
export const COATINGS = {
  c5High: { layers: [["zinc", 60], ["epoxy", 140], ["polyurethane", 60]], sa: "Sa 2½", rate: 15, standard: "ISO 12944-5 C5 (C5-M)" },
  c5VeryHigh: { layers: [["zinc", 60], ["epoxy", 200], ["polyurethane", 60]], sa: "Sa 2½", rate: 18, standard: "ISO 12944-5 C5 (C5-M)" },
  cx: { layers: [["zinc", 60], ["glassflake", 240], ["polyurethane", 60]], sa: "Sa 2½", rate: 24, standard: "ISO 12944-9 CX" },
  cuiPhenolic: { layers: [["phenolic", 125], ["phenolic", 125]], sa: "Sa 2½", rate: 20, standard: "NACE SP0198" },
  cuiAluminium: { layers: [["aluminium", 250], ["sealer", 0]], sa: "Sa 3", rate: 38, standard: "NACE SP0198 / ISO 2063" },
};
/** Above this steel temperature, sprayed aluminium outlasts organic coatings under insulation. */
const PHENOLIC_LIMIT_C = 120;

export function chooseCoating(asset, category) {
  if (asset.insulated) return asset.temperature > PHENOLIC_LIMIT_C ? "cuiAluminium" : "cuiPhenolic";
  if (category === "CX") return "cx";
  return category === "C5" ? "c5VeryHigh" : "c5High";
}
export const filmThickness = (coating) => COATINGS[coating].layers.reduce((sum, [, microns]) => sum + microns, 0);

/** Placeholder rates in OMR, shown to the user. Replace them with contract rates before budgeting. */
export const COST_RATES = {
  access: { tank: 6, pipe: 4 }, insulation: 32, steel: 240, steelShare: 0.08, mobilisation: 900, engineering: 0.12, contingency: 0.15, spread: 0.3,
};
const SCOPE_SHARE = { full: 1, partial: 0.3, touchUp: 0.1 };

/** Outer surface of one shell course or pipe leg, in m². */
export function surfaceArea(asset, index) {
  if (asset.kind === "tank") return Math.PI * asset.diameter * asset.courseHeight;
  const [start, end] = [asset.path[index], asset.path[index + 1]];
  return (Math.PI * asset.outsideDiameter / 1000) * Math.hypot(end[0] - start[0], end[1] - start[1]);
}

function scopeOf({ reading, status }, grade) {
  if (reading.cui || status === "critical" || grade >= 4) return "full";
  return status === "watch" || grade === 3 ? "partial" : "touchUp";
}

/**
 * Cost of coating `area` m² of an asset in one campaign, with `steelArea` m² of new plate where the wall needs it.
 * `rates` may replace any placeholder with a contract rate; `rates.coating` then applies to every coating system.
 */
export function coatingCost(asset, coating, area, steelArea = 0, rates = COST_RATES) {
  const items = [["coating", area * (rates.coating ?? COATINGS[coating].rate) * (rates.coatingScale ?? 1)], ["access", area * rates.access[asset.kind]]];
  if (asset.insulated) items.push(["insulation", area * rates.insulation]);
  if (steelArea) items.push(["steel", steelArea * rates.steel]);
  items.push(["mobilisation", rates.mobilisation]);
  const direct = items.reduce((sum, [, omr]) => sum + omr, 0);
  items.push(["engineering", direct * rates.engineering], ["contingency", direct * rates.contingency]);
  const total = items.reduce((sum, [, omr]) => sum + omr, 0);
  return { items, total, low: total * (1 - rates.spread), high: total * (1 + rates.spread) };
}

/** Cost of doing several plans of one asset in a single visit, so the crew is mobilised once. */
export function campaignCost(asset, plans, rates = COST_RATES) {
  if (!plans.length) return { items: [], total: 0, low: 0, high: 0 };
  const sum = (key) => plans.reduce((total, plan) => total + plan[key], 0);
  return coatingCost(asset, plans[0].coating, sum("area"), sum("steelArea"), rates);
}

/**
 * Plan for `point` of `asset` under the climate of one region. `profile` may be null (no window is proposed then), and
 * `grade` is the ISO 4628-3 degree of the latest photo, or null. The photo can widen the work but never postpone it.
 */
export function planMaintenance({ asset, point, profile, category, grade = null, today, rates = COST_RATES, patchBelow = PATCH_BELOW_YEARS }) {
  const { deadline, urgency } = deadlineOf(point, today);
  const season = profile && chooseWindow(profile, today, deadline);
  const window = urgency !== "immediate" && season?.window;
  const start = window ? `${window.from}-01` : today;
  const finish = window ? lastDay(window.to) : deadline;
  const coating = chooseCoating(asset, category);
  const scope = scopeOf(point, grade);
  const area = surfaceArea(asset, point.index) * SCOPE_SHARE[scope];
  const steelRepair = point.rul < patchBelow;
  const steelArea = steelRepair ? surfaceArea(asset, point.index) * rates.steelShare : 0;
  const elapsed = Math.max(0, (Date.parse(finish) - Date.parse(point.reading.date)) / (365.2425 * DAY_MS));
  return {
    urgency, deadline, start, finish, window: window || null, ideal: season?.ideal ?? null, peak: season?.peak ?? null,
    /** True when remaining life does not allow waiting for the best season. */
    early: Boolean(season) && season.ideal.from !== (window || null)?.from,
    coating, scope, area, steelArea, thicknessAtFinish: Math.max(0, point.reading.thickness - point.rate * elapsed),
    steelRepair, coatingDue: grade !== null && grade >= 3, cost: coatingCost(asset, coating, area, steelArea, rates),
  };
}
