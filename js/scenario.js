// Life-cycle engine of Decision & Risk: wall loss, remaining life and ISO 15663 cost of each option. Pure calculations.
// Time zero is today. The atmosphere is assumed to cause the loss: neither coating nor washing slows internal corrosion.
//
// Rules that hold for every option alike, so that totals stay comparable:
//  - A course that reaches T-min gets new plate at its nominal thickness, at the steel rate times the emergency factor.
//    Nothing else restores the nominal thickness: a local patch and a coating do not.
//  - New plate arrives with shop primer only. Its field topcoat and weld-seam coating are bought with it, and protect it
//    for one coating life even when nothing else is planned.
//  - One visit to an asset mobilises the crew once, however many courses it covers.
import { bySeverity, classify, remainingLife } from "./engineering.js";
import { COATING_FACTOR, COATING_LIFE_YEARS, COST_RATES, PATCH_BELOW_YEARS, chooseCoating, coatingCost, surfaceArea } from "./planner.js";

export { COATING_FACTOR, COATING_LIFE_YEARS, PATCH_BELOW_YEARS };

const YEAR_MS = 365.2425 * 86_400_000;
/** Window of the API 653 gate: no course may reach T-min within this many years. */
export const GATE_YEARS = 1;
/** Stops a wall with an extreme rate from being replaced for ever. */
const MAX_EVENTS = 400;

export const SCENARIOS = ["defer", "coat", "wash"];
/** Share of the salt multiplier removed by fresh water, and the washes a year needed to hold it. */
export const WASH_PROGRAMMES = { 35: 4, 40: 6, 45: 12 };
/** OMR per m² and wash. Placeholder, like the coating rates. */
export const WASH_RATE = 0.45;

/** `multiplier` priced a replacement from the recoat before steel had its own rate. Nothing reads it any more. */
export const SCENARIO_LIMITS = {
  severity: [0.5, 3], multiplier: [6, 10], horizon: [6, 36], discount: [0, 12], deferral: [0, 60],
  coatingFactor: [0.05, 0.9], coatingRate: [1, 500], coatingScale: [0.1, 5], washRate: [0, 20], mobilisation: [0, 100_000],
  steelReplaceRate: [10, 5000], emergencySurchargeFactor: [1, 5],
  downtimeDays: [0, 365], downtimeCost: [0, 10_000_000], rework: [0, 100], utTolerance: [0, 2], planningSpread: [0, 100],
};
/** A null `coatingRate` keeps the catalogue rate of each coating system; `coatingScale` moves either of them. Downtime is zero until the user enters it. */
export const SCENARIO_DEFAULTS = {
  scenario: "defer", basis: "long", severity: 1, deferral: 12, wash: 40, multiplier: 8, horizon: 24, discount: 6,
  coatingFactor: COATING_FACTOR, coatingRate: null, coatingScale: 1, washRate: WASH_RATE, mobilisation: COST_RATES.mobilisation,
  steelReplaceRate: COST_RATES.steel, emergencySurchargeFactor: 1.5, downtimeDays: 0, downtimeCost: 0, rework: 10,
  utTolerance: 0.2, planningSpread: 30,
};

const positive = (value) => (Number.isFinite(value) && value > 0 ? value : 0);

/** Options with every number inside its limits. Anything that is not a number falls back to its default. */
export function cleanOptions(options = {}) {
  const clean = { ...SCENARIO_DEFAULTS, ...options };
  for (const [name, [low, high]] of Object.entries(SCENARIO_LIMITS)) {
    if (name === "coatingRate" && clean[name] === null) continue;
    clean[name] = typeof clean[name] === "number" && !Number.isNaN(clean[name]) ? Math.min(high, Math.max(low, clean[name])) : SCENARIO_DEFAULTS[name];
  }
  if (!(clean.wash in WASH_PROGRAMMES)) clean.wash = SCENARIO_DEFAULTS.wash;
  if (clean.basis !== "fast") clean.basis = "long";
  return clean;
}

/** The planner's unit rates with the user's contract rates in place. */
export function contractRates(options) {
  const { mobilisation, steelReplaceRate, coatingRate, coatingScale } = cleanOptions(options);
  return { ...COST_RATES, mobilisation, steel: steelReplaceRate, coatingScale, ...(coatingRate !== null && { coating: coatingRate }) };
}

/** Site rate = clean-air rate × salt multiplier, so washing cannot bring the multiplier below 1. */
export function washFactor(saltMultiplier, reductionPercent) {
  const washed = Math.max(1, saltMultiplier * (1 - reductionPercent / 100));
  return washed / Math.max(1, saltMultiplier);
}

/** Remaining life when the coating is never renewed: protected for its design life, then the full rate again. */
export function singleCoatLife(margin, rate, factor = COATING_FACTOR) {
  if (!(margin > 0)) return 0;
  if (!(rate > 0)) return Infinity;
  const coated = margin / (rate * factor);
  return coated <= COATING_LIFE_YEARS ? coated : COATING_LIFE_YEARS + (margin - rate * factor * COATING_LIFE_YEARS) / rate;
}

/**
 * Follows one wall to the horizon. With `coatAt` set, the wall is coated then and every coating life after. A wall too
 * thin to last until the next coating has its thinnest part patched as well, which leaves the course as thin as it was.
 * `residual` is the unused share of the last coating at the horizon. `invalid` marks a nominal thickness at or below
 * T-min, which no replacement can cure, and `capped` a wall replaced so often that the count stopped.
 */
export function followWall({ wall, nominal, minimum, rate, coatAt = Infinity, horizon, factor = COATING_FACTOR }) {
  const programme = Number.isFinite(coatAt), invalid = !(nominal > minimum), speedBare = positive(rate);
  const events = [], path = [[0, wall]];
  let time = 0, protectedUntil = 0, nextCoat = coatAt, coatedFor = null;
  const finish = (capped) => {
    const speed = time < protectedUntil ? speedBare * factor : speedBare;
    path.push([horizon, Math.max(0, wall - speed * Math.max(0, horizon - time))]);
    const residual = coatedFor ? Math.max(0, 1 - (horizon - coatedFor.time) / coatedFor.life) : 0;
    return { events, path, residual, invalid, capped };
  };
  const protect = () => {
    const life = Math.min(COATING_LIFE_YEARS, remainingLife(wall, minimum, speedBare * factor));
    coatedFor = life > 0 ? { time, life } : null;
    protectedUntil = time + COATING_LIFE_YEARS;
    nextCoat = programme ? protectedUntil : Infinity;
  };
  for (;;) {
    const covered = time < protectedUntil, speed = covered ? speedBare * factor : speedBare;
    const failure = time + remainingLife(wall, minimum, speed);
    const next = Math.min(failure, nextCoat, covered ? protectedUntil : Infinity);
    if (next >= horizon) return finish(false);
    if (events.length >= MAX_EVENTS) return finish(true);
    wall = failure <= next && next > time ? minimum : wall - speed * (next - time);
    time = next;
    path.push([time, wall]);
    if (failure <= next) {
      events.push({ type: "replace", time });
      if (invalid) return { events, path, residual: 0, invalid, capped: false };
      wall = nominal;
      path.push([time, wall]);
      protect();
    } else if (nextCoat <= next) {
      events.push({ type: "coat", time, patch: remainingLife(wall, minimum, speedBare) < COATING_LIFE_YEARS * factor });
      protect();
    }
  }
}

const worstOf = (points) => [...points].sort((a, b) => bySeverity({ status: a.status, governing: a }, { status: b.status, governing: b }))[0];

/** The rate that governs: the long-term one, or the faster of the long and short term in the Q1 stress test. */
export const governingRate = ({ rate, shortTermRate }, basis) => (basis === "fast" ? Math.max(positive(rate), positive(shortTermRate)) : positive(rate));

/** The thickness today: the last reading less the loss since then. */
export function wallToday(point, rate, today) {
  const elapsed = positive((Date.parse(today) - Date.parse(point.reading.date)) / YEAR_MS);
  return Math.max(0, positive(point.reading.thickness) - rate * elapsed);
}

/** The wall today and the rate from today on, before any scenario. */
function currentState(asset, point, { basis, severity }, today) {
  const measured = governingRate(point, basis), wall = wallToday(point, measured, today);
  const surface = positive(surfaceArea(asset, point.index));
  const rate = measured * severity, life = (thickness) => remainingLife(thickness, point.minimum, rate);
  /** Status of the inspected wall at this rate, as the asset list shows it. */
  const status = classify({ rul: life(point.reading.thickness), thickness: point.reading.thickness, alert: point.alert, cui: point.reading.cui });
  return { asset, point, wall, surface, rate, rul: life(wall), status };
}

/** Assessment of a point in the shape the twin draws, plus what the scenario did to it. */
function simulatedPoint({ point }, { wall, rate, cui = point.reading.cui, repair = null, reaches = null, coatAt = null }) {
  const thickness = Math.max(0, wall), rul = remainingLife(thickness, point.minimum, rate);
  return {
    ...point, reading: { ...point.reading, thickness, cui }, rate, rul, repair, reaches, coatAt,
    status: classify({ rul, thickness, alert: point.alert, cui }),
  };
}

const repairFor = (wall, minimum, rate, patchBelow) => {
  const life = remainingLife(wall, minimum, rate);
  return life <= 0 ? "replace" : life < patchBelow ? "patch" : "recoat";
};

const OUTCOMES = {
  none: (state) => simulatedPoint(state, state),
  defer(state, { deferral, patchBelow }) {
    const { rate, rul, point } = state, years = deferral / 12, wall = state.wall - rate * years;
    return simulatedPoint(state, { wall, rate, repair: repairFor(wall, point.minimum, rate, patchBelow), reaches: rul <= years ? rul : null });
  },
  coat(state, { coatingFactor, patchBelow }) {
    const { coatAt } = state;
    // A healthy wall is coated later, so today it is unchanged.
    if (coatAt !== 0) return simulatedPoint(state, { ...state, coatAt: Number.isFinite(coatAt) ? coatAt : null });
    const repair = repairFor(state.wall, state.point.minimum, state.rate, patchBelow);
    // The insulation comes off for the job, so the moisture under it is gone. Only new plate restores the nominal wall.
    return simulatedPoint(state, { wall: repair === "replace" ? state.point.nominal : state.wall, rate: state.rate * coatingFactor, cui: false, repair, coatAt });
  },
  wash: (state, { factor }, washed) => simulatedPoint(state, { wall: state.wall, rate: state.rate * (washed ? factor : 1) }),
};

const BILL = ["programme", "replacement", "downtime", "rework", "credit", "total", "low", "high", "undiscounted", "exposure"];
const sumOf = (list, value) => list.reduce((sum, item) => sum + value(item), 0);

/** Everything one asset costs under one option. `walls` carry their events, and `visits` keep every itemised bill. */
function billAsset({ asset, coating }, walls, { rates, options, washing, favourable, startMonth }) {
  const { horizon, discount, emergencySurchargeFactor, downtimeDays, downtimeCost, rework, washRate, wash } = options;
  const present = (omr, time) => omr / (1 + discount / 100) ** time;
  const bill = Object.fromEntries(BILL.map((key) => [key, 0])), visits = [];
  const add = (key, { total, low, high }, time, sign = 1) => {
    const value = present(total, time);
    bill[key] += value;
    bill.total += sign * value;
    bill.low += sign * present(low, time);
    bill.high += sign * present(high, time);
    bill.undiscounted += sign * total;
  };
  const banded = (total) => ({ total, low: total * (1 - rates.spread), high: total * (1 + rates.spread) });

  const byTime = new Map();
  for (const wall of walls) {
    for (const event of wall.events) {
      const key = event.time.toFixed(6);
      byTime.set(key, [...(byTime.get(key) ?? []), { ...event, wall }]);
    }
  }
  for (const jobs of [...byTime.values()].sort((a, b) => a[0].time - b[0].time)) {
    const { time } = jobs[0];
    for (const type of ["replace", "coat"]) {
      const share = jobs.filter((job) => job.type === type);
      if (!share.length) continue;
      const replacing = type === "replace", shared = !replacing && jobs.length > share.length;
      const unit = { ...rates, steel: rates.steel * (replacing ? emergencySurchargeFactor : 1), mobilisation: shared ? 0 : rates.mobilisation };
      const area = sumOf(share, ({ wall }) => wall.surface);
      const steelArea = replacing ? area : sumOf(share.filter(({ patch }) => patch), ({ wall }) => wall.surface) * rates.steelShare;
      const cost = coatingCost(asset, coating, area, steelArea, unit);
      visits.push({ asset, time, type, walls: share.length, patches: share.filter(({ patch }) => patch).length, area, cost });
      add(replacing ? "replacement" : "programme", cost, time);
      if (replacing) {
        const stop = downtimeDays * downtimeCost;
        add("downtime", { total: stop, low: stop, high: stop }, time);
        if (time <= GATE_YEARS) bill.exposure += cost.total + stop;
      } else if (favourable && share.some(({ wall }) => wall.dueNow && wall.events[0].time === time) && !favourable[(startMonth + Math.round(time * 12)) % 12]) {
        add("rework", banded((cost.items[0][1] * rework) / 100), time);
      }
      // The unused life of a coating applied on this visit, never more than that coating cost.
      const last = share.filter(({ wall }) => wall.residual > 0 && wall.events.at(-1).time === time);
      if (last.length && area > 0) {
        const coat = coatingCost(asset, coating, area, 0, unit), unused = sumOf(last, ({ wall }) => wall.residual * wall.surface) / area;
        add("credit", banded(coat.total * unused), horizon, -1);
      }
    }
  }
  if (washing) {
    const area = sumOf(walls.filter(({ inScope }) => inScope), ({ surface }) => surface);
    for (let year = 0; year < horizon; year += 1) add("programme", banded(area * washRate * WASH_PROGRAMMES[wash]), year);
  }
  return { asset, ...bill, visits };
}

/**
 * Compares running to T-min with the three options over the same walls.
 * `saltMultiplier` is null when the climate file is missing; washing then has no effect, no cost and a null `factor`.
 * `favourable` marks the better half of the region's calendar months, January first, or is null when unknown.
 * `alsoDue` tells whether something other than the wall, such as a photo of rusted paint, already calls for coating.
 */
export function simulate(assessments, options, { today, category, saltMultiplier, favourable = null, alsoDue = () => false }) {
  const clean = cleanOptions(options), rates = contractRates(clean);
  const { deferral, horizon, wash, coatingFactor } = clean;
  const salted = Number.isFinite(saltMultiplier) && saltMultiplier > 0;
  const factor = salted ? washFactor(saltMultiplier, wash) : 1;
  const patchBelow = COATING_LIFE_YEARS * coatingFactor;
  const startMonth = Number(today.slice(5, 7)) - 1;

  const assets = assessments.map(({ asset, points }) => {
    const states = points.map((point) => {
      const state = currentState(asset, point, clean, today);
      // A wall that is not healthy is due in this year's programme. A healthy one is coated when its life approaches the
      // patching limit, in yearly campaigns, so no money is spent or saved on it before then.
      const due = state.status !== "healthy" || alsoDue(asset.id, point.index);
      const coatAt = due ? 0 : Math.max(0, Math.floor(state.rul - patchBelow));
      return { ...state, coatAt, dueNow: coatAt === 0, inScope: coatAt < horizon };
    });
    return { asset, states, coating: chooseCoating(asset, category) };
  });
  const states = assets.flatMap((item) => item.states), due = states.filter(({ dueNow }) => dueNow);
  const invalid = states.filter(({ point }) => !(point.nominal > point.minimum) || !Number.isFinite(point.reading.thickness));
  // One moisture finding takes the whole asset out of the washing round.
  const dry = new Set(assets.filter((item) => !item.asset.insulated && !item.states.some(({ point }) => point.reading.cui)).map(({ asset }) => asset));
  const washable = ({ asset, inScope }) => salted && inScope && dry.has(asset);

  const run = (id) => {
    const walls = [], bills = [];
    const results = assets.map((item) => {
      const { asset } = item, own = item.states.map((state) => {
        const { point, wall, rate, rul, surface, inScope, dueNow } = state, washed = id === "wash" && washable(state);
        const start = dueNow && id === "defer" ? deferral / 12 : state.coatAt;
        const followed = followWall({
          wall, nominal: point.nominal, minimum: point.minimum, horizon, factor: coatingFactor,
          coatAt: inScope && (id === "coat" || id === "defer") ? start : Infinity, rate: washed ? rate * factor : rate,
        });
        return {
          asset, point: OUTCOMES[id](state, { deferral, factor, coatingFactor, patchBelow }, washed), inScope, dueNow, surface, rul, ...followed,
          replacements: followed.events.filter(({ type }) => type === "replace").length,
        };
      });
      walls.push(...own);
      bills.push(billAsset(item, own, { rates, options: clean, washing: id === "wash" && item.states.some(washable), favourable, startMonth }));
      const outcomes = own.map(({ point }) => point), governing = worstOf(outcomes);
      return { asset, points: outcomes, governing, status: governing.status, cui: outcomes.some(({ reading }) => reading.cui) };
    });
    const breaches = walls.flatMap(({ asset, point, events }) => events.filter(({ type, time }) => type === "replace" && time <= GATE_YEARS).slice(0, 1)
      .map(({ time }) => ({ asset, index: point.index, time }))).sort((a, b) => a.time - b.time);
    const totals = Object.fromEntries(BILL.map((key) => [key, sumOf(bills, (bill) => bill[key])]));
    return { id, assessments: results, walls, bills, ...totals, gate: { compliant: !breaches.length, breaches, exposure: totals.exposure } };
  };

  const baseline = run("none");
  const runs = Object.fromEntries(SCENARIOS.map((id) => {
    const result = run(id), net = baseline.total - result.total;
    // Every cost is in the denominator, and an option that breaks the API 653 gate has no return to boast of.
    return [id, { ...result, net, roi: result.gate.compliant && result.programme > 0 && result.total > 0 ? net / result.total : null }];
  }));

  /** Options that leave no wall due: cost is compared only among these. */
  const settles = {
    defer: due.every(({ point, rul }) => !point.reading.cui && rul - deferral / 12 >= patchBelow),
    coat: true,
    wash: due.every((state) => washable(state) && !alsoDue(state.asset.id, state.point.index) && OUTCOMES.wash(state, { factor }, true).status === "healthy"),
  };
  const recommend = () => {
    if (invalid.length) return null;
    // On a tie, coating when due comes before waiting. Running to T-min is a yardstick and is never recommended.
    const fit = ["coat", "wash", "defer"].filter((id) => settles[id] && runs[id].gate.compliant);
    return fit.sort((a, b) => runs[a].total - runs[b].total)[0] ?? null;
  };
  const focus = states.reduce((worst, state) => (state.rul < worst.rul ? state : worst));
  const scoped = states.filter(({ inScope }) => inScope);
  return {
    baseline, ...runs, focus, factor: salted ? factor : null, patchBelow, options: clean, rates, settles,
    recommended: recommend(), due: due.map(({ asset, point }) => ({ asset, index: point.index })),
    invalid: invalid.map(({ asset, point }) => ({ asset, index: point.index })),
    /** What waiting adds to the life-cycle cost of the same coating programme. Negative when waiting is cheaper. */
    deferralPenalty: runs.defer.total - runs.coat.total,
    treated: scoped.length, points: states.length, area: sumOf(scoped, ({ surface }) => surface),
    coatings: [...new Set(assets.filter((item) => item.states.some(({ inScope }) => inScope)).map(({ coating }) => coating))],
    washSkipped: assets.filter(({ asset, states: own }) => asset.insulated || own.some(({ point }) => point.reading.cui)).map(({ asset }) => asset.tag),
  };
}
