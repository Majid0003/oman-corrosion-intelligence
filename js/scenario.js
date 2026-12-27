// What-if simulator: wall loss, remaining life and life-cycle cost under a changed corrosion rate. Pure calculations.
// Time zero is today. The atmosphere is assumed to cause the loss: neither coating nor washing slows internal corrosion.
import { bySeverity, classify, remainingLife } from "./engineering.js";
import { COST_RATES, chooseCoating, coatingCost, surfaceArea } from "./planner.js";

const YEAR_MS = 365.2425 * 86_400_000;

export const SCENARIOS = ["defer", "coat", "wash"];
/** A barrier coating leaves 22% of the corrosion rate for its 12-year design life. */
export const COATING_FACTOR = 0.22;
export const COATING_LIFE_YEARS = 12;
/** A wall with less life than this at the bare rate would not last until the coating is renewed, so it is patched first. */
export const PATCH_BELOW_YEARS = COATING_LIFE_YEARS * COATING_FACTOR;
/** Share of the salt multiplier removed by fresh water, and the washes a year needed to hold it. */
export const WASH_PROGRAMMES = { 35: 4, 40: 6, 45: 12 };
/** OMR per m² and wash. Placeholder, like the coating rates. */
export const WASH_RATE = 0.45;

export const SCENARIO_LIMITS = {
  severity: [0.5, 3], multiplier: [6, 10], horizon: [6, 36], discount: [0, 12],
};
export const SCENARIO_DEFAULTS = {
  scenario: "defer", basis: "long", severity: 1, deferral: 12, wash: 40, multiplier: 8, horizon: 24, discount: 6,
};

/** Site rate = clean-air rate × salt multiplier, so washing cannot bring the multiplier below 1. */
export function washFactor(saltMultiplier, reductionPercent) {
  const washed = Math.max(1, saltMultiplier * (1 - reductionPercent / 100));
  return washed / Math.max(1, saltMultiplier);
}

/** Remaining life when the coating is never renewed: protected for its design life, then the full rate again. */
export function singleCoatLife(margin, rate) {
  const coated = remainingLife(margin, 0, rate * COATING_FACTOR);
  return coated <= COATING_LIFE_YEARS ? coated : COATING_LIFE_YEARS + (margin - rate * COATING_FACTOR * COATING_LIFE_YEARS) / rate;
}

/**
 * Follows one wall to the horizon. A wall that reaches T-min is replaced and starts again at its nominal thickness.
 * With `coatAt` set, the wall is coated then and every design life after; new plate arrives coated. A wall too thin to
 * last until the next coating has its thinnest part patched first, which also restores the nominal thickness.
 */
export function followWall({ wall, nominal, minimum, rate, coatAt = Infinity, horizon }) {
  const programme = Number.isFinite(coatAt), events = [], path = [[0, wall]];
  let time = 0, protectedWall = false, nextCoat = coatAt;
  for (;;) {
    const speed = protectedWall ? rate * COATING_FACTOR : rate;
    const failure = time + remainingLife(wall, minimum, speed);
    const next = Math.min(failure, nextCoat);
    if (next >= horizon) {
      path.push([horizon, wall - speed * (horizon - time)]);
      return { events, path };
    }
    wall -= speed * (next - time);
    time = next;
    path.push([time, wall]);
    if (failure <= nextCoat) {
      events.push({ type: "replace", time });
      if (nominal <= minimum) return { events, path };
      wall = nominal;
      path.push([time, wall]);
    } else {
      const patch = remainingLife(wall, minimum, rate) < PATCH_BELOW_YEARS && nominal > wall;
      events.push({ type: "coat", time, patch });
      if (patch) {
        wall = nominal;
        path.push([time, wall]);
      }
    }
    protectedWall = programme;
    nextCoat = programme ? time + COATING_LIFE_YEARS : Infinity;
  }
}

const worstOf = (points) => [...points].sort((a, b) => bySeverity({ status: a.status, governing: a }, { status: b.status, governing: b }))[0];

/** The wall today and the rate from today on, before any scenario. */
function currentState(asset, point, { basis, severity }, today) {
  const measured = basis === "fast" ? Math.max(point.rate, point.shortTermRate ?? 0) : point.rate;
  const elapsed = Math.max(0, (Date.parse(today) - Date.parse(point.reading.date)) / YEAR_MS);
  const wall = Math.max(0, point.reading.thickness - measured * elapsed);
  return { asset, point, wall, rate: measured * severity, rul: remainingLife(wall, point.minimum, measured * severity) };
}

/** Assessment of a point in the shape the twin draws, plus what the scenario did to it. */
function simulatedPoint({ point }, { wall, rate, cui = point.reading.cui, repair = null, reaches = null }) {
  const thickness = Math.max(0, wall), rul = remainingLife(thickness, point.minimum, rate);
  return {
    ...point, reading: { ...point.reading, thickness, cui }, rate, rul, repair, reaches,
    status: classify({ rul, thickness, alert: point.alert, cui }),
  };
}

const repairFor = (wall, minimum, rate) => {
  const life = remainingLife(wall, minimum, rate);
  return life <= 0 ? "replace" : life < PATCH_BELOW_YEARS ? "patch" : "recoat";
};

const OUTCOMES = {
  none: (state) => simulatedPoint(state, state),
  defer(state, { deferral }) {
    const { rate, rul, point } = state, years = deferral / 12, wall = state.wall - rate * years;
    return simulatedPoint(state, { wall, rate, repair: repairFor(wall, point.minimum, rate), reaches: rul <= years ? rul : null });
  },
  coat(state, options, treated) {
    if (!treated) return simulatedPoint(state, state);
    const repair = repairFor(state.wall, state.point.minimum, state.rate);
    // The insulation comes off for the job, so the moisture under it is gone. A patch covers only part of the course,
    // so the reported life is that of the coating alone; the patch counts in the cost.
    return simulatedPoint(state, { wall: repair === "replace" ? state.point.nominal : state.wall, rate: state.rate * COATING_FACTOR, cui: false, repair });
  },
  wash: (state, { factor }, treated) => simulatedPoint(state, { wall: state.wall, rate: state.rate * (treated ? factor : 1) }),
};

/**
 * Compares doing nothing with the three scenarios over the same walls.
 * `saltMultiplier` is null when the climate file is missing; washing then has no effect, no cost and a null `factor`.
 */
export function simulate(assessments, options, { today, category, saltMultiplier }) {
  const { deferral, multiplier, horizon, discount, wash } = options;
  const present = (omr, time) => omr / (1 + discount / 100) ** time;
  const factor = saltMultiplier === null ? 1 : washFactor(saltMultiplier, wash);
  const visits = WASH_PROGRAMMES[wash];
  const single = assessments.length === 1;

  const assets = assessments.map(({ asset, points }) => {
    const states = points.map((point) => currentState(asset, point, options, today));
    // Walls that outlast the horizon are left out of the programme; a single healthy asset still shows its weakest wall.
    let treated = states.filter(({ rul }) => rul < horizon);
    if (single && !treated.length) treated = [states.reduce((worst, state) => (state.rul < worst.rul ? state : worst))];
    const coating = chooseCoating(asset, category);
    const area = treated.reduce((sum, { point }) => sum + surfaceArea(asset, point.index), 0);
    const campaign = area ? coatingCost(asset, coating, area).total : 0;
    return { asset, states, treated: new Set(treated), coating, area, campaign };
  });

  const run = (id) => {
    const bill = { programme: 0, replacement: 0 }, walls = [];
    const results = assets.map(({ asset, states, treated, area, campaign }) => {
      const washable = id === "wash" && saltMultiplier !== null && !asset.insulated;
      const outcomes = states.map((state) => {
        const { point, wall, rate } = state, inScope = treated.has(state);
        const outcome = OUTCOMES[id](state, { deferral, factor }, id === "wash" ? inScope && washable : inScope);
        const surface = surfaceArea(asset, point.index);
        const share = inScope ? campaign * (surface / area) : 0;
        const coatAt = !inScope ? Infinity : id === "coat" ? 0 : id === "defer" ? deferral / 12 : Infinity;
        const { events, path } = followWall({
          wall, nominal: point.nominal, minimum: point.minimum, horizon, coatAt, rate: inScope && washable ? rate * factor : rate,
        });
        for (const { type, time, patch } of events) {
          if (type === "replace") bill.replacement += present(share * multiplier, time);
          else {
            const plate = patch ? surface * COST_RATES.steelShare * COST_RATES.steel * (1 + COST_RATES.engineering + COST_RATES.contingency) : 0;
            bill.programme += present(share + plate, time);
          }
        }
        if (inScope && washable) {
          for (let year = 0; year < horizon; year += 1) bill.programme += present(surface * WASH_RATE * visits, year);
        }
        walls.push({ asset, point: outcome, path, inScope, replacements: events.filter(({ type }) => type === "replace").length });
        return outcome;
      });
      const governing = worstOf(outcomes);
      return { asset, points: outcomes, governing, status: governing.status, cui: outcomes.some(({ reading }) => reading.cui) };
    });
    return { id, assessments: results, walls, ...bill, total: bill.programme + bill.replacement };
  };

  const baseline = run("none");
  const runs = Object.fromEntries(SCENARIOS.map((id) => {
    const result = run(id), net = baseline.total - result.total;
    return [id, { ...result, net, roi: result.programme > 0 ? net / result.programme : null }];
  }));
  const states = assets.flatMap((item) => item.states);
  const focus = states.reduce((worst, state) => (state.rul < worst.rul ? state : worst));
  return {
    baseline, ...runs, focus, factor: saltMultiplier === null ? null : factor,
    /** What waiting adds to the life-cycle cost of the same coating programme. Negative when waiting is cheaper. */
    deferralPenalty: runs.defer.total - runs.coat.total,
    treated: assets.reduce((sum, { treated }) => sum + treated.size, 0), points: states.length,
    area: assets.reduce((sum, { area }) => sum + area, 0),
    coatings: [...new Set(assets.filter(({ area }) => area).map(({ coating }) => coating))],
    washSkipped: assets.filter(({ asset }) => asset.insulated).map(({ asset }) => asset.tag),
  };
}
