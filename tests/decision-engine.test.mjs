// Decision & Risk: the ten invariants of the engine and its plan. Run with: node --test tests/*.test.mjs
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { applyBasis, envelope, executionPlan, executiveBrief, favourableMonths, fieldRate, seasonalStress, sensitivity, trustOf, verdict } from "../js/decision.js";
import * as engineering from "../js/engineering.js";
import { setLanguage } from "../js/i18n.js";
import * as planner from "../js/planner.js";
import { createAssets } from "../js/plant.js";
import * as scenario from "../js/scenario.js";

const { assessAsset } = engineering, { COST_RATES, coatingCost, planMaintenance, surfaceArea } = planner;
const { SCENARIO_DEFAULTS, contractRates, followWall, simulate, singleCoatLife } = scenario;
const TODAY = "2026-10-12", SITE = { today: TODAY, category: "C4", saltMultiplier: 11.6 };
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const near = (actual, expected, tolerance = 1e-6) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not ${expected}`);
const sum = (items, pick) => items.reduce((total, item) => total + pick(item), 0);
const fleet = createAssets().map((asset) => assessAsset(asset, 3));
const only = (tag) => fleet.find(({ asset }) => asset.tag === tag);
/** One asset reduced to a single wall with the given state. */
const wall = (tag, { rate, thickness, minimum, nominal }, index = 0) => {
  const item = only(tag), old = item.points[index];
  const margin = thickness - (minimum ?? old.minimum);
  const point = { ...old, rate, minimum: minimum ?? old.minimum, nominal: nominal ?? old.nominal, rul: margin <= 0 ? 0 : rate > 0 ? margin / rate : Infinity, reading: { ...old.reading, thickness, cui: false } };
  return { ...item, points: [point], governing: point, cui: false };
};
const run = (items, options = {}, site = {}) => simulate([items].flat(), { ...SCENARIO_DEFAULTS, ...options }, { ...SITE, ...site });
const planFor = (items, options = {}, simulation = run(items, options), profile = null) => executionPlan({
  simulation,
  assessments: [items].flat().map((item) => applyBasis(item, { ...SCENARIO_DEFAULTS, ...options })),
  planOf: (asset, point) => planMaintenance({ asset, point, today: TODAY, profile, category: "C4", rates: contractRates({ ...SCENARIO_DEFAULTS, ...options }) }),
});
const numbersIn = (value, seen = new Set()) => {
  if (typeof value === "number") return [value];
  if (!value || typeof value !== "object" || seen.has(value)) return [];
  seen.add(value);
  return Object.values(value).flatMap((item) => numbersIn(item, seen));
};

test("1. the risk calculator is gone, every route resolves, and the modules import one way", () => {
  const page = read("index.html"), app = read("js/app.js"), texts = read("js/i18n.js");
  for (const source of [page, app, texts, read("css/style.css"), read("js/search.js")]) assert.doesNotMatch(source, /finance/i);
  assert.doesNotMatch(page, /900000|data-tab="risk"/);
  const ids = new Set([...page.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => id));
  for (const id of ["scenario-form", "decision-verdict", "decision-actions", "engineer"]) assert.ok(ids.has(id), id);
  for (const [, id] of app.matchAll(/\b(?:\$|on|onData)\("([a-z][\w-]*)"/g)) {
    assert.ok(ids.has(id) || app.includes(`id="${id}"`), `no element with id ${id}`);
  }
  for (const [, tab] of app.matchAll(/openTab\("([a-z]+)"\)/g)) assert.ok(page.includes(`data-tab="${tab}"`), `no tab ${tab}`);

  const imports = new Map(readdirSync(new URL("../js/", import.meta.url)).filter((name) => name.endsWith(".js"))
    .map((name) => [name, [...read(`js/${name}`).matchAll(/from "\.\/([\w-]+\.js)"/g)].map(([, from]) => from)]));
  const visit = (name, trail = []) => {
    assert.ok(!trail.includes(name), `import cycle: ${[...trail, name].join(" → ")}`);
    for (const next of imports.get(name)) visit(next, [...trail, name]);
  };
  for (const name of imports.keys()) visit(name);
  assert.ok(!imports.get("planner.js").includes("scenario.js") && !imports.get("engineering.js").includes("planner.js"));

  assert.ok(scenario.SCENARIO_LIMITS.multiplier);
  assert.equal(engineering.OMR_PER_USD, 2.6008);
  assert.equal([...imports.keys()].filter((name) => read(`js/${name}`).includes("2.6008")).length, 1);
  for (const name of ["COATING_FACTOR", "COATING_LIFE_YEARS", "PATCH_BELOW_YEARS"]) assert.equal(scenario[name], planner[name]);
  near(planner.PATCH_BELOW_YEARS, planner.COATING_LIFE_YEARS * planner.COATING_FACTOR);
});

test("2. an 8% patch never restores the nominal thickness; only a replacement does", () => {
  const thin = wall("TK-705", { rate: 0.4, thickness: 9.6, minimum: 9, nominal: 16 });
  const { coat } = run(thin), [state] = coat.walls;
  assert.equal(state.events[0].type, "coat");
  assert.equal(state.events[0].patch, true);
  near(state.point.reading.thickness, 9.6);
  // The same wall is followed from 9.6 mm, so it reaches T-min when the coated 0.6 mm is used up.
  const replaced = state.events.find(({ type }) => type === "replace");
  near(replaced.time, singleCoatLife(0.6, 0.4));
  assert.ok(state.path.filter(([time]) => time < replaced.time).every(([, thickness]) => thickness <= 9.6 + 1e-9));
  near(Math.max(...state.path.filter(([time]) => time >= replaced.time).map(([, thickness]) => thickness)), 16);
  // A coated wall keeps 22% of its rate.
  near(state.point.rate, 0.4 * planner.COATING_FACTOR);
  near(state.point.rul, 0.6 / 0.4 / planner.COATING_FACTOR);
});

test("3. a healthy wall is coated when its life nears the limit, so deferral earns nothing on it", () => {
  const sound = wall("TK-502", { rate: 0.1, thickness: 11, minimum: 10 });
  const { coat, defer, due } = run(sound);
  assert.equal(due.length, 0);
  const [first] = coat.walls[0].events;
  assert.equal(first.type, "coat");
  assert.equal(first.time, Math.floor(10 - planner.PATCH_BELOW_YEARS));
  near(defer.total, coat.total);
  // In a mixed fleet only the walls that are due move.
  const mixed = run([sound, wall("TK-705", { rate: 0.2, thickness: 9.9, minimum: 9 })]);
  const timeOf = (result, tag) => result.walls.find(({ asset }) => asset.tag === tag).events[0].time;
  assert.equal(timeOf(mixed.defer, "TK-502"), timeOf(mixed.coat, "TK-502"));
  assert.deepEqual([timeOf(mixed.coat, "TK-705"), timeOf(mixed.defer, "TK-705")], [0, 1]);
});

test("4. replacement is priced from steel, never from a multiple of the coating scope", () => {
  const bare = wall("TK-310", { rate: 0.5, thickness: 8.9, minimum: 8.5 }), { asset } = bare;
  const area = surfaceArea(asset, 0), onCosts = 1 + COST_RATES.engineering + COST_RATES.contingency, at = { discount: 0, horizon: 6 };
  const costOf = (options) => run(bare, { ...at, ...options }).baseline.replacement;
  // Steel moves it one for one; the legacy multiplier no longer touches it, so insulation is charged once.
  near(costOf({ steelReplaceRate: 340 }) - costOf({ steelReplaceRate: 240 }), area * 100 * 1.5 * onCosts);
  assert.equal(costOf({ multiplier: 10 }), costOf({ multiplier: 6 }));
  const field = costOf({}) - area * 240 * 1.5 * onCosts, { items } = coatingCost(asset, run(bare).coatings?.[0] ?? "cui", area);
  near(Object.fromEntries(items).insulation, area * COST_RATES.insulation);
  assert.ok(field < area * COST_RATES.insulation * 8);

  // Two walls of one tank in one campaign share one mobilisation.
  const one = wall("TK-705", { rate: 0.2, thickness: 9.9, minimum: 9 }), two = wall("TK-705", { rate: 0.2, thickness: 9.9, minimum: 9 }, 1);
  const both = { ...one, points: [one.points[0], two.points[0]] }, horizon = { horizon: 6, discount: 0 };
  const apart = run(one, horizon).coat.programme + run(two, horizon).coat.programme;
  near(apart - run(both, horizon).coat.programme, 900 * onCosts);
  assert.equal(run(both, horizon).coat.bills[0].visits.length, 1);

  // New plate is charged the same way whichever option ends up replacing it.
  const gone = wall("TK-705", { rate: 0.5, thickness: 9, minimum: 9 }), results = run(gone, { horizon: 6, discount: 0 });
  for (const id of ["baseline", "defer", "coat"]) near(results[id].replacement, results.baseline.replacement);
});

test("5. ROI counts every cost, and no option that reaches T-min within 12 months can win", () => {
  // From 1 January the loss since the last reading counts too, and washing no longer saves TK-610.
  const all = run(fleet, {}, { today: "2027-01-01" });
  for (const id of scenario.SCENARIOS) {
    near(all[id].total, all[id].programme + all[id].replacement + all[id].downtime + all[id].rework - all[id].credit);
    if (all[id].gate.compliant) near(all[id].roi, all[id].net / all[id].total);
    else assert.equal(all[id].roi, null);
  }
  for (const id of ["defer", "wash"]) {
    assert.equal(all[id].gate.compliant, false, id);
    assert.deepEqual([...new Set(all[id].gate.breaches.map(({ asset }) => asset.tag))], ["TK-610"]);
    assert.ok(all[id].gate.exposure > 0);
  }
  assert.equal(all.recommended, "coat");
  // Deferring TK-610 alone looks cheaper, and is still refused. Its exposure does not depend on the discount rate.
  const winter = { today: "2027-01-01" }, tank = run(only("TK-610"), {}, winter);
  assert.ok(tank.defer.total < tank.coat.total);
  assert.equal(tank.recommended, "coat");
  near(run(only("TK-610"), { discount: 12 }, winter).defer.gate.exposure, tank.defer.gate.exposure);

  // TK-903 passes at the long-term rate and fails under the Q1 stress test.
  const [stress] = seasonalStress([only("TK-903")], TODAY);
  assert.ok(stress.fast < 1 && stress.long > 3);
  // The notice names exactly the walls that the stress test then rejects, as readings age.
  const spots = (items) => items.map(({ asset, index, point }) => `${asset.tag}:${index ?? point.index}`).sort();
  const stressed = run(fleet, { basis: "fast" }, winter).baseline.gate.breaches, known = spots(run(fleet, {}, winter).baseline.gate.breaches);
  assert.deepEqual(spots(seasonalStress(fleet, winter.today)), spots(stressed).filter((spot) => !known.includes(spot)));
  // With nothing due, running to T-min is still only a yardstick.
  assert.equal(run(only("TK-1001")).due.length, 0);
  assert.ok(scenario.SCENARIOS.includes(run(only("TK-1001")).recommended));
  assert.equal(run(only("TK-903")).defer.gate.compliant, true);
  assert.equal(run(only("TK-903"), { basis: "fast" }).defer.gate.compliant, false);
  assert.equal(run(fleet, { basis: "fast" }).recommended, null);
});

test("6. assets add up to the fleet, each belongs to one wave, and insulated steel is never washed", () => {
  const simulation = run(fleet), plan = planFor(fleet, {}, simulation);
  for (const id of ["baseline", ...scenario.SCENARIOS]) {
    near(sum(simulation[id].bills, ({ total }) => total), simulation[id].total);
    near(sum(fleet, (item) => run(item)[id].total), simulation[id].total, 1e-3);
  }
  assert.equal(sum(plan.waves, ({ entries }) => entries.length), fleet.length);
  assert.equal(new Set(plan.waves.flatMap(({ entries }) => entries.map(({ asset }) => asset.id))).size, fleet.length);
  near(sum(plan.waves, ({ cost }) => cost.total), plan.cost.total);
  near(sum(plan.entries, ({ exposure }) => exposure), plan.exposure);
  near(plan.exposure, simulation.baseline.gate.exposure);
  for (const tag of ["TK-310", "TK-1102", "P-03", "P-05"]) assert.ok(simulation.washSkipped.includes(tag), tag);
  assert.ok(plan.waves.find(({ id }) => id === "wash").entries.every(({ asset }) => !asset.insulated));

  // One moisture finding keeps the whole asset out of the washing round, and off its bill.
  const damp = structuredClone(only("TK-101"));
  damp.points[0].reading.cui = true;
  const dampRun = run(damp);
  assert.deepEqual([dampRun.washSkipped, dampRun.wash.programme], [["TK-101"], 0]);
  assert.equal(dampRun.wash.total, dampRun.baseline.total);

  // The load ranks months inside one region: a harsher coast with the same order of months costs the same.
  const profile = (scale) => Array.from({ length: 12 }, (_, month) => ({ month: month + 1, load: scale * (month + 1) / 12 }));
  assert.deepEqual(favourableMonths(profile(1)), favourableMonths(profile(0.3)));
  assert.equal(favourableMonths(null), null);
});

test("7. cost items add up, the range holds the total, and overrides change only what they name", () => {
  for (const { asset } of fleet) {
    const cost = coatingCost(asset, "c5High", 50, 4);
    near(sum(cost.items, ([, value]) => value), cost.total);
    assert.ok(cost.low <= cost.total && cost.total <= cost.high);
  }
  const { cost } = planFor(fleet);
  near(sum(cost.items, ([, value]) => value), cost.total);
  assert.ok(cost.low < cost.total && cost.total < cost.high);

  const item = only("TK-705"), plain = run(item);
  assert.equal(plain.baseline.downtime, 0);
  assert.deepEqual(run(item), plain);
  const stopped = run(item, { downtimeDays: 3, downtimeCost: 1000, discount: 0 }).baseline;
  near(stopped.downtime, 3000 * sum(stopped.walls, ({ replacements }) => replacements));
  near(stopped.replacement, run(item, { discount: 0 }).baseline.replacement);
  const area = surfaceArea(item.asset, 0), coatingOf = (rate) => Object.fromEntries(coatingCost(item.asset, "c5High", area, 0, { ...COST_RATES, coating: rate }).items).coating;
  near(coatingOf(40), area * 40);
});

test("8. moving the horizon across a renewal never adds a full coating at once", () => {
  // Coated today: each further year uses up a twelfth of the coating.
  const due = wall("TK-705", { rate: 0.1, thickness: 9.5, minimum: 9 }), costAt = (item, horizon) => run(item, { horizon, discount: 0, rework: 0 }).coat;
  const full = costAt(due, 12).programme;
  assert.equal(costAt(due, 12).credit, 0);
  for (let horizon = 6; horizon < 12; horizon++) {
    const step = costAt(due, horizon + 1).total - costAt(due, horizon).total;
    assert.ok(step > 0 && step <= full / 12 + 1e-6, `${horizon}: ${step}`);
  }
  // 2.6 mm at 0.1 mm/yr: the first coating falls in year 23, just before or after the end of the study.
  const later = wall("TK-705", { rate: 0.1, thickness: 11.6, minimum: 9 }), [before, after] = [23, 24].map((horizon) => costAt(later, horizon));
  assert.deepEqual(after.walls[0].events.map(({ type, time }) => [type, time]), [["coat", 23]]);
  assert.ok(after.total >= before.total && after.total - before.total <= after.programme / 12 + 1e-6, `${before.total} to ${after.total}`);
  for (const { credit, programme } of [before, after]) assert.ok(credit >= 0 && credit <= programme);
});

test("9. ranges are ordered around the median, and two close readings never set a rate", () => {
  for (const { asset, points } of fleet) {
    for (const point of points) {
      const { cr, rul, sigma } = envelope(point, { climate: null, insulated: asset.insulated, readings: [], utTolerance: 0.2, planningSpread: 30 });
      assert.ok(cr.p10 <= cr.p50 && cr.p50 <= cr.p90, asset.tag);
      assert.ok(rul.p90 <= rul.p50 && rul.p50 <= rul.p10, asset.tag);
      near(cr.p50, point.rate);
      near(cr.p50 ** 2, cr.p10 * cr.p90);
      assert.ok(Number.isFinite(sigma));
    }
  }
  const field = (...pairs) => pairs.map(([date, thickness]) => ({ date, thickness }));
  assert.equal(fieldRate(field(["2026-01-01", 10]), 0.2), null);
  const close = fieldRate(field(["2026-10-01", 10], ["2026-10-04", 9]), 0.2);
  assert.deepEqual([close.unreliable, close.rate], ["interval", null]);
  assert.equal(fieldRate(field(["2025-01-01", 10], ["2026-01-01", 9.95]), 0.2).unreliable, "tolerance");
  const sound = fieldRate(field(["2024-01-01", 10], ["2026-01-01", 8]), 0.2);
  assert.equal(sound.unreliable, null);
  near(sound.rate, 1, 0.01);
});

test("10. extreme inputs stay finite, and the T-min mark on the map follows the simulation only", () => {
  assert.equal(singleCoatLife(2, 0), Infinity);
  assert.equal(singleCoatLife(0, 0), 0);
  assert.equal(singleCoatLife(-1, 0.2), 0);
  const cases = [
    wall("TK-705", { rate: 0, thickness: 10, minimum: 9 }), wall("TK-705", { rate: 0.3, thickness: 8, minimum: 9 }),
    wall("TK-705", { rate: 50, thickness: 10, minimum: 9 }), wall("TK-705", { rate: 0.3, thickness: 9, minimum: 9, nominal: 8 }),
  ];
  const wild = Object.fromEntries(Object.keys(scenario.SCENARIO_LIMITS).map((key) => [key, Infinity]));
  const negative = Object.fromEntries(Object.keys(scenario.SCENARIO_LIMITS).map((key) => [key, -1e9]));
  const garbage = Object.fromEntries(Object.keys(scenario.SCENARIO_LIMITS).map((key) => [key, NaN]));
  for (const language of ["ar", "en"]) {
    setLanguage(language);
    for (const item of [...cases, fleet]) {
      for (const options of [{}, wild, negative, garbage]) {
        const simulation = run(item, options, { saltMultiplier: null }), clean = simulation.options, plan = planFor(item, clean, simulation);
        for (const id of ["baseline", ...scenario.SCENARIOS]) {
          const { total, low, high, undiscounted, gate, net = 0 } = simulation[id];
          assert.ok([total, low, high, undiscounted, gate.exposure, net].every(Number.isFinite), id);
        }
        assert.ok(numbersIn(plan.cost).every(Number.isFinite));
        const trust = trustOf({ plan, options: clean, archive: false }), brief = executiveBrief({ simulation, plan, stress: [], trust, date: TODAY, site: "x" }, () => "x");
        assert.doesNotMatch(`${brief}${verdict({ simulation, plan }, () => "x").why}`, /NaN|Infinity|undefined|null|\{/);
        assert.ok(numbersIn(sensitivity([item].flat(), clean, { ...SITE, saltMultiplier: null })).every(Number.isFinite));
      }
    }
  }
  const broken = run(cases[3]);
  assert.deepEqual([broken.invalid.length, broken.recommended], [1, null]);
  assert.ok(followWall({ wall: 10, nominal: 10, minimum: 9.999, rate: 50, horizon: 36 }).events.length <= 400);

  // twin3d.js draws the mark for a finite `reaches`, and closing the panel redraws from the inspected readings.
  const reached = (items) => items.flatMap(({ points }) => points).filter(({ reaches }) => Number.isFinite(reaches));
  assert.ok(reached(run(fleet).defer.assessments).length > 0);
  assert.equal(reached(fleet).length, 0);
  assert.match(read("js/twin3d.js"), /Number\.isFinite\(point\.reaches\)/);
  assert.match(read("js/app.js"), /if \(tab !== drawnTab && tab !== "scenario"\) drawTwin\(\);/);
});
