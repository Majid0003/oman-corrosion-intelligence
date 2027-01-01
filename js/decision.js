// Decision & Risk: turns the readings and the life-cycle engine into waves of work, a trust level and a brief.
// No DOM and no network. The spreads here are planning sensitivity, not calibrated failure probability.
import { classify, readInspections, remainingLife } from "./engineering.js";
import { COATING_LIFE_YEARS, campaignCost } from "./planner.js";
import { INSPECTION_DATES, SAMPLE_CSV, createAssets } from "./plant.js";
import { GATE_YEARS, WASH_PROGRAMMES, cleanOptions, governingRate, simulate, wallToday } from "./scenario.js";
import { formatDate, formatNumber, getLanguage, lifeText, pointName, t } from "./i18n.js";

/** Standard normal quantile of 90%: P10 and P90 lie this many standard deviations from the median. */
const Z90 = 1.2816;
const YEAR_MS = 365.2425 * 86_400_000;
/** Two readings closer than this cannot give a rate: the loss between them is within the gauge's own error. */
const MIN_INTERVAL_YEARS = 0.5;

/** In order of urgency. Every asset is in exactly one wave. */
export const WAVES = ["urgent", "window", "wash", "monitor"];

const SEVERITY = { healthy: 0, watch: 1, critical: 2 };
const worse = (a, b) => (SEVERITY[b.status] - SEVERITY[a.status] || a.rul - b.rul) > 0 ? b : a;
const sumOf = (list, value) => list.reduce((sum, item) => sum + value(item), 0);

/** The assessment at the governing rate of the decision, so that the waves and the API 653 gate judge the same wall. */
export function applyBasis(assessment, options) {
  const { basis, severity } = cleanOptions(options);
  if (basis === "long" && severity === 1) return assessment;
  const points = assessment.points.map((point) => {
    const { thickness, cui } = point.reading, rate = governingRate(point, basis) * severity;
    const rul = remainingLife(thickness, point.minimum, rate);
    return { ...point, rate, rul, status: classify({ rul, thickness, alert: point.alert, cui }) };
  });
  const governing = points.reduce(worse);
  return { ...assessment, points, governing, status: governing.status };
}

/**
 * Walls that outlast the next twelve months at the long-term rate but not at the rate measured since Q1. The test runs
 * from today, as the gate does; `long` and `fast` are the lives from the last reading, as the asset panel shows them.
 */
export const seasonalStress = (assessments, today) => assessments.flatMap(({ asset, points }) => points
  .map((point) => ({ asset, point, long: point.rul, fast: remainingLife(point.reading.thickness, point.minimum, governingRate(point, "fast")) }))
  .filter(({ point }) => {
    const [long, fast] = ["long", "fast"].map((basis) => governingRate(point, basis)).map((rate) => remainingLife(wallToday(point, rate, today), point.minimum, rate));
    return fast <= GATE_YEARS && long > GATE_YEARS;
  })).sort((a, b) => a.fast - b.fast);

/** The six calmer calendar months of one region, January first. Ranks months inside that region only. */
export function favourableMonths(profile) {
  if (!profile) return null;
  const calm = new Set(profile.map(({ load }, month) => ({ load, month })).sort((a, b) => a.load - b.load || a.month - b.month).slice(0, 6).map(({ month }) => month));
  return profile.map((_, month) => calm.has(month));
}

const addBills = (bills) => {
  const items = new Map();
  for (const [key, omr] of bills.flatMap((bill) => bill.items)) items.set(key, (items.get(key) ?? 0) + omr);
  return { items: [...items], ...Object.fromEntries(["total", "low", "high"].map((key) => [key, sumOf(bills, (bill) => bill[key])])) };
};

/**
 * The work of the next twelve months, one wave for each asset. `assessments` are at the governing basis, `simulation`
 * covers the same assets, and `planOf` returns the maintenance plan of one point.
 */
export function executionPlan({ assessments, simulation, planOf }) {
  const { options, rates, due, baseline } = simulation;
  const entries = assessments.map((assessment) => {
    const { asset, points, governing } = assessment;
    const jobs = due.filter((item) => item.asset === asset).map(({ index }) => ({ point: points[index], plan: planOf(asset, points[index]) }));
    const bill = baseline.bills.find((item) => item.asset === asset);
    const breaching = baseline.gate.breaches.filter((item) => item.asset === asset);
    const thin = points.filter(({ rul }) => rul < COATING_LIFE_YEARS);
    const washable = simulation.factor !== null && !asset.insulated && !points.some(({ reading }) => reading.cui);
    const urgent = breaching.length > 0 || jobs.some(({ point, plan }) => point.status === "critical" || plan.urgency === "immediate");
    const wave = urgent ? "urgent" : jobs.length ? "window" : washable && thin.length ? "wash" : "monitor";
    const lead = jobs.length ? jobs.reduce((first, job) => (worse(first.point, job.point) === job.point ? job : first)) : null;
    let cost = campaignCost(asset, jobs.map(({ plan }) => plan), rates);
    if (wave === "wash") {
      const walls = simulation.baseline.walls.filter((wall) => wall.asset === asset && thin.some(({ index }) => index === wall.point.index));
      const total = sumOf(walls, ({ surface }) => surface) * options.washRate * WASH_PROGRAMMES[options.wash];
      cost = { items: [["washing", total]], total, low: total * (1 - rates.spread), high: total * (1 + rates.spread) };
    }
    return {
      asset, wave, jobs, cost, exposure: bill.exposure, breaching, points, governing: lead?.point ?? governing,
      window: urgent ? null : lead?.plan.window ?? null, deadline: lead?.plan.deadline ?? null, plan: lead?.plan ?? null,
    };
  });
  const rank = (a, b) => SEVERITY[b.governing.status] - SEVERITY[a.governing.status] || a.governing.rul - b.governing.rul;
  const waves = WAVES.map((id) => {
    const own = entries.filter(({ wave }) => wave === id).sort(rank);
    return { id, entries: own, cost: addBills(own.map(({ cost }) => cost)), exposure: sumOf(own, ({ exposure }) => exposure) };
  });
  return { entries, waves, cost: addBills(waves.map(({ cost }) => cost)), exposure: sumOf(waves, ({ exposure }) => exposure) };
}

// ---------------------------------------------------------------- Uncertainty and trust

const keyOf = (assetId, point, { date, thickness }) => `${assetId}:${point}:${date}:${thickness}`;
let demoKeys = null;
/** True for a reading somebody entered or imported: not simulated, and not one of the demonstration plant's values. */
export function isMeasured(asset, { index, reading }) {
  if (reading.simulated) return false;
  demoKeys ??= new Set([
    ...createAssets().flatMap((item) => item.points.flatMap((point, i) => point.readings.map((entry) => keyOf(item.id, i, entry)))),
    ...readInspections(SAMPLE_CSV, createAssets(), INSPECTION_DATES).map((item) => keyOf(item.assetId, item.point, item.reading)),
  ]);
  return !demoKeys.has(keyOf(asset.id, index, reading));
}

/** Corrosion rate between the first and last field reading of a spot, or null with fewer than two. */
export function fieldRate(readings, tolerance) {
  const dated = readings.filter(({ date, thickness, simulated }) => !simulated && Number.isFinite(Date.parse(date)) && Number.isFinite(thickness))
    .sort((a, b) => a.date.localeCompare(b.date));
  if (dated.length < 2) return null;
  const first = dated[0], last = dated.at(-1), years = (Date.parse(last.date) - Date.parse(first.date)) / YEAR_MS, loss = first.thickness - last.thickness;
  const unreliable = years < MIN_INTERVAL_YEARS ? "interval" : loss <= tolerance ? "tolerance" : null;
  return { count: dated.length, years, rate: unreliable ? null : loss / years, unreliable };
}

/**
 * Median-anchored lognormal range of the corrosion rate and remaining life of one point. P50 is the rate in use.
 * `sources` names where each part of the spread comes from, as a standard deviation of the log rate.
 */
export function envelope(point, { climate = null, insulated = false, readings = [], utTolerance, planningSpread }) {
  const rate = Number.isFinite(point.rate) && point.rate > 0 ? point.rate : 0;
  const margin = Math.max(0, point.reading.thickness - point.minimum) || 0;
  const field = fieldRate(readings, utTolerance), sources = [];
  const range = climate?.uncertainty_range?.carbon_steel?.um_per_year;
  // The archive's range is the rate at one geometric standard deviation of chloride either way.
  if (!insulated && range?.[0] > 0 && range[1] > range[0]) sources.push({ id: "climate", sigma: Math.log(range[1] / range[0]) / 2 });
  const loss = rate * (point.years ?? 0);
  if (utTolerance > 0 && loss > 0) sources.push({ id: "ut", sigma: Math.min(1, utTolerance / loss / Z90) });
  if (field?.rate && rate > 0) sources.push({ id: "field", sigma: Math.min(1, Math.abs(Math.log(field.rate / rate)) / Z90) });
  else sources.push({ id: "planning", sigma: Math.log(1 + Math.max(0, planningSpread) / 100) / Z90 });
  const sigma = Math.min(1.5, Math.hypot(...sources.map((source) => source.sigma)));
  const at = (z) => rate * Math.exp(z * sigma), life = (cr) => remainingLife(margin, 0, cr);
  const cr = { p10: at(-Z90), p50: rate, p90: at(Z90) };
  return { cr, rul: { p10: life(cr.p10), p50: life(cr.p50), p90: life(cr.p90) }, sigma, sources, field };
}

/** How far the figures rest on this plant's own data, and the measurement that would help most. */
export function trustOf({ plan, options, archive }) {
  const jobs = plan.entries.flatMap(({ asset, jobs: own }) => own.map(({ point }) => ({ asset, point })));
  const spots = jobs.length ? jobs : plan.entries.map(({ asset, governing }) => ({ asset, point: governing }));
  const unverified = spots.filter(({ asset, point }) => !isMeasured(asset, point)).sort((a, b) => a.point.rul - b.point.rul);
  const measured = spots.length - unverified.length, quoted = cleanOptions(options).coatingRate !== null;
  const level = !measured ? "low" : !unverified.length && quoted && archive ? "high" : "medium";
  return { level, measured, spots: spots.length, quoted, archive, next: unverified[0] ?? null };
}

// ---------------------------------------------------------------- Sensitivity

const DRIVERS = [
  ["severity", ({ severity }) => [severity * 0.7, severity * 1.3]],
  ["coatingFactor", () => [0.15, 0.35]],
  ["steelReplaceRate", ({ steelReplaceRate }) => [steelReplaceRate * 0.7, steelReplaceRate * 1.3]],
  ["emergencySurchargeFactor", () => [1, 2.5]],
  ["coatingScale", ({ coatingScale }) => [coatingScale * 0.7, coatingScale * 1.3]],
  ["discount", ({ discount }) => [Math.max(0, discount - 3), discount + 3]],
  ["downtimeDays", ({ downtimeDays, downtimeCost }) => (downtimeDays * downtimeCost > 0 ? [downtimeDays * 0.5, downtimeDays * 1.5] : null)],
  ["basis", () => ["long", "fast"]],
];

/** One assumption at a time: how the cost of the recommended option moves, and whether the recommendation itself changes. */
export function sensitivity(assessments, options, site) {
  const base = simulate(assessments, options, site), id = base.recommended ?? "coat";
  return DRIVERS.flatMap(([key, range]) => {
    const values = range(base.options);
    if (!values) return [];
    const ends = values.map((value) => {
      const clean = cleanOptions({ ...base.options, [key]: value }), result = simulate(assessments, clean, site);
      return { value: clean[key], change: result[id].total - base[id].total, recommended: result.recommended };
    });
    return [{ key, ends, swing: Math.max(...ends.map(({ change }) => Math.abs(change))), flips: ends.some(({ recommended }) => recommended !== base.recommended) }];
  }).sort((a, b) => Number(b.flips) - Number(a.flips) || b.swing - a.swing);
}

// ---------------------------------------------------------------- Words

const ltr = (text) => `\u2066${text}\u2069`;
const tagList = (tags, limit = 3) => `${ltr(tags.slice(0, limit).join(", "))}${tags.length > limit ? ` ${t("decision.more", { count: tags.length - limit })}` : ""}`;
export const moneyText = (omr) => (getLanguage() === "ar" ? `${ltr(formatNumber(omr))} ر.ع.` : `OMR ${formatNumber(omr)}`);
export const rangeText = ({ low, high }) => (getLanguage() === "ar" ? `${ltr(`${formatNumber(low)} – ${formatNumber(high)}`)} ر.ع.` : `OMR ${formatNumber(low)} – ${formatNumber(high)}`);

/** What to do and why, in plain words. `tone` is the status colour. `windowText` formats a planner window. */
export function verdict({ simulation, plan }, windowText) {
  const single = plan.entries.length === 1 ? plan.entries[0] : null;
  const say = (kind, tone, params = {}) => ({ kind, tone, title: t(`decision.${kind}`, params), why: t(`decision.${kind}.why`, params) });
  if (simulation.invalid.length) return say("invalid", "critical", { tags: tagList([...new Set(simulation.invalid.map(({ asset }) => asset.tag))]) });
  const blocked = simulation.coat.gate.breaches;
  if (blocked.length) return say("blocked", "critical", { tags: tagList([...new Set(blocked.map(({ asset }) => asset.tag))]) });
  const [urgent, window, wash] = plan.waves.map(({ entries }) => entries);
  if (single) {
    const { asset, governing, wave, window: season, breaching } = single, params = { tag: ltr(asset.tag), point: pointName(asset, governing.index), life: lifeText(governing.rul) };
    if (wave === "urgent") return say(governing.reading.cui ? "assetCui" : breaching.length ? "assetBreach" : "assetUrgent", "critical", params);
    if (wave === "window") return say(season ? "assetWindow" : "assetSeason", "watch", { ...params, window: season && windowText(season) });
    return say(wave === "wash" ? "assetWash" : "assetMonitor", "healthy", params);
  }
  const counts = { tags: tagList(urgent.map(({ asset }) => asset.tag), 4), urgent: urgent.length, window: window.length, wash: wash.length, total: plan.entries.length };
  if (urgent.length) return say("fleetUrgent", "critical", counts);
  return window.length ? say("fleetWindow", "watch", counts) : say("fleetCalm", "healthy", counts);
}

/** Plain-text brief for copying. Anything that is a placeholder or an estimate is tagged as such. */
export function executiveBrief({ simulation, plan, stress, trust, date, site }, windowText) {
  const { title, why } = verdict({ simulation, plan }, windowText);
  const line = (key, value) => `${t(key)}: ${value}`;
  const spot = ({ asset, governing, wave, window }) => {
    const reason = governing.reading.cui ? ltr("CUI") : lifeText(governing.rul);
    return `  • ${ltr(asset.tag)} – ${pointName(asset, governing.index)} – ${reason}${wave === "window" && window ? ` – ${windowText(window)}` : ""}`;
  };
  return [
    `${t("brand.name")} • ${t("scenario.title")}`,
    `${site} • ${formatDate(date)}`,
    "",
    title,
    why,
    "",
    ...plan.waves.filter(({ entries }) => entries.length).flatMap(({ id, entries, cost }) => [
      `${t(`wave.${id}`)} (${entries.length})${cost.total ? `: ${rangeText(cost)} ${t("brief.estimate")}` : ""}`,
      ...(id === "monitor" && entries.length > 1 ? [`  • ${ltr(entries.map(({ asset }) => asset.tag).join(", "))}`] : entries.map(spot)),
    ]),
    "",
    line("decision.cost", `${rangeText(plan.cost)} ${t("brief.estimate")}`),
    line("decision.exposure", plan.exposure > 0 ? `${moneyText(plan.exposure)} ${t("brief.estimate")}` : t("decision.exposureNone")),
    ...(simulation.options.downtimeDays * simulation.options.downtimeCost > 0 ? [] : [t("brief.downtime")]),
    ...(simulation.options.basis === "fast" ? [t("brief.stressOn")] : stress.length ? [t("decision.stress", { tags: tagList([...new Set(stress.map(({ asset }) => asset.tag))]) })] : []),
    line("decision.trust", `${t(`trust.${trust.level}`)} – ${t("trust.measured", trust)}`),
    ...(trust.next ? [line("decision.next", t("decision.nextUt", { tag: ltr(trust.next.asset.tag), point: pointName(trust.next.asset, trust.next.point.index) }))] : []),
    "",
    t(trust.quoted ? "brief.noticeQuoted" : "brief.notice"),
  ].join("\n");
}
