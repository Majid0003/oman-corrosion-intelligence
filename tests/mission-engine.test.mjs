// Invariants of the robot mission engine. Run: node --test tests/*.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { executionPlan } from "../js/decision.js";
import { assessAsset } from "../js/engineering.js";
import { createRecord, toUpdates } from "../js/field.js";
import { blockerOf, inspectionBlocker, readForecast } from "../js/forecast.js";
import { getLanguage, setLanguage, t } from "../js/i18n.js";
import {
  LIMITS, cleanLimits, crewBrief, decompose, missionExtras, missionPreset, missionProfile, missionWeather, optimizeRoute, powerPlan, readinessOf,
} from "../js/mission-engine.js";
import * as mission from "../js/mission.js";
import { planMaintenance } from "../js/planner.js";
import { applyInspections, createAssets } from "../js/plant.js";
import { simulate } from "../js/scenario.js";

const { MAX_WAYPOINTS, ROBOT, cleanRobot, createWaypoint, missionFile, planMission } = mission;
const assets = createAssets();
const assetOf = (tag) => assets.find((asset) => asset.tag === tag);
const at = (tag, index = 0, spot = {}) => createWaypoint(assetOf(tag), index, spot);
const near = (actual, expected, slack = 1e-6) => assert.ok(Math.abs(actual - expected) <= slack, `${actual} is not ${expected}`);
const NOW = "2026-12-27T05:00";
/** A forecast of `days` dry days, changed hour by hour with `change(index)`. */
const forecast = (change = () => ({}), { days = 3, wind = false } = {}) => {
  const time = Array.from({ length: days * 24 }, (_, i) => `2026-12-${27 + Math.floor(i / 24)}T${String(i % 24).padStart(2, "0")}:00`);
  const of = (name, usual) => time.map((_, i) => change(i)[name] ?? usual);
  return readForecast({ hourly: {
    time, temperature_2m: of("temperature", 25), relative_humidity_2m: of("humidity", 60), dew_point_2m: of("dewPoint", 15), precipitation: [0, ...of("rain", 0)].slice(0, time.length),
    ...(wind && { wind_speed_10m: of("wind", 10) }),
  } });
};
const judge = (waypoints, { hours = forecast(), limits, robot } = {}) => {
  const plan = powerPlan(waypoints, assets, robot), weather = missionWeather({ plan, hours, now: NOW, limits });
  return { plan, weather, readiness: readinessOf({ plan, weather }) };
};
const codes = ({ readiness }) => readiness.issues.map(({ code }) => code);
/** Fails on NaN and Infinity anywhere in the value. */
const assertFinite = (value, path = "plan") => {
  if (typeof value === "number") assert.ok(Number.isFinite(value), `${path} is ${value}`);
  else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) if (key !== "asset") assertFinite(item, `${path}.${key}`);
};
const random = (seed) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const scattered = (count, next, pool = assets) => Array.from({ length: count }, () => {
  const asset = pool[Math.floor(next() * pool.length)], index = Math.floor(next() * (asset.kind === "tank" ? asset.points.length : asset.path.length - 1));
  return createWaypoint(asset, index, { azimuth: next() * 360, share: next() });
});

const source = readFileSync(new URL("../js/i18n.js", import.meta.url), "utf8");
const entries = [...source.matchAll(/^ {2}"([^"]+)": (\["(?:[^"\\]|\\.)*", "(?:[^"\\]|\\.)*"\]),$/gm)].map(([, key, pair]) => [key, JSON.parse(pair)]);

test("mission energy and pack capacity, and the whole path and the last stop, are named in both languages", () => {
  const plan = planMission([at("TK-705", 1)], assets);
  near(plan.crawl, 2 * plan.stops[0].driven);
  const text = Object.fromEntries(entries);
  const [arBattery, enBattery] = text["mission.batteriesNote"], [arLength, enLength] = text["mission.lengthNote"];
  // Each number sits with its unit in its own left-to-right run, right after its label.
  assert.match(arBattery, /طاقة المهمة: \u2066\{energy\} Wh\u2069.*سعة البطارية الواحدة: \u2066\{pack\} Wh\u2069/);
  assert.match(enBattery, /Mission energy: \u2066\{energy\} Wh\u2069.*one pack: \u2066\{pack\} Wh\u2069/);
  assert.match(arLength, /الصعود.*العودة إلى الأرض.*آخر نقطة عند \{last\} م/);
  assert.match(enLength, /climb.*return to the ground.*Last stop at \{last\} m/);
});

test("the mission module keeps its interface, and the file its required fields, with blockers added", () => {
  for (const name of ["ROBOT", "MAX_WAYPOINTS", "turn", "createWaypoint", "crawlDistance", "pipeLine", "planMission", "compass", "missionFile"]) assert.ok(name in mission, name);
  assert.deepEqual(ROBOT, { speed: 0.15, dwell: 60, power: 110, pack: 259, usable: 0.8, mounting: 600, carrying: 1 });
  const { plan, weather, readiness } = judge([at("TK-1102", 3), at("TK-610")]);
  const file = JSON.parse(missionFile({ plan, site: "x", createdAt: NOW, notice: "x", weather: null, extras: { ...missionExtras({ plan, weather, readiness }), format: "other" } }));
  assert.equal(file.format, "rasd-robot-mission/1");
  for (const key of ["created_at", "notice", "site", "frame", "robot", "summary", "waypoints", "weather"]) assert.ok(key in file, key);
  for (const key of ["waypoints", "path_length_m", "carried_m", "mountings", "scan_time_s", "total_time_s", "energy_wh", "batteries"]) assert.ok(Number.isFinite(file.summary[key]), key);
  for (const key of ["sequence", "asset_id", "course_number", "bearing_deg", "latitude", "longitude", "height_m", "path_from_start_m", "arrival_s", "last_thickness_mm", "minimum_mm", "insulated"]) assert.ok(key in file.waypoints[0], key);
  assert.deepEqual(file.waypoints.map(({ crawler_ready, blocker }) => [crawler_ready, blocker]), [[false, "insulated"], [true, null]]);
  assert.deepEqual(file.blockers.map(({ sequence, asset_id, standard }) => [sequence, asset_id, standard]), [[1, "TK-1102", "API 583"]]);
  assert.equal(file.readiness.verdict, "nogo");
  near(file.summary.last_waypoint_path_m + file.summary.ground_return_m, file.summary.path_length_m, 0.11);
});

test("the optimizer removes a second visit to an asset and says exactly what that saves", () => {
  const route = [at("TK-610"), at("TK-705", 1), at("TK-610", 3)], result = optimizeRoute(route, assets);
  assert.ok(result.improved && result.exact);
  assert.deepEqual([result.before.mountings, result.after.mountings, result.saved.mountings], [3, 2, 1]);
  near(result.saved.seconds, planMission(route, assets).total - planMission(result.waypoints, assets).total);
  assert.ok(result.saved.seconds >= ROBOT.mounting);
  assert.equal(optimizeRoute(result.waypoints, assets).improved, false);
});

test("on small routes the optimizer matches a search of every grouped order", () => {
  const next = random(11), permute = (items) => (items.length < 2 ? [items] : items.flatMap((item, i) => permute(items.toSpliced(i, 1)).map((rest) => [item, ...rest])));
  // Tanks, open lines and the closed ring main together.
  const pool = ["TK-705", "TK-610", "P-02", "P-04"].map(assetOf);
  for (let round = 0; round < 25; round += 1) {
    const route = scattered(6, next, pool), count = new Set(route.map(({ assetId }) => assetId)).size;
    const grouped = permute(route).map((order) => planMission(order, assets)).filter(({ mountings }) => mountings === count);
    const shortest = Math.min(...grouped.map(({ total }) => total)), { before, after, exact, faster } = optimizeRoute(route, assets);
    if (exact) near(Math.min(after.total, shortest), Math.min(before.total, shortest), 1.01);
    if (exact && after !== before) near(after.total, shortest, 1e-3);
    if (faster) near(before.total - faster.saved.seconds, shortest, 1e-3);
  }
});

test("an optimized route keeps every stop, never costs more, and is always the same", () => {
  const next = random(5);
  for (const count of [2, 3, 5, 8, 13, 21, 34, MAX_WAYPOINTS]) {
    for (const robot of [ROBOT, { ...ROBOT, pack: 30 }]) {
      const route = scattered(count, next), copy = structuredClone(route), { waypoints, before, after } = optimizeRoute(route, assets, robot);
      assert.deepEqual(route, copy);
      assert.equal(waypoints.length, count);
      assert.deepEqual(new Set(waypoints), new Set(route));
      for (const field of ["total", "crawl", "carried", "mountings", "batteries"]) assert.ok(after[field] <= before[field] + 1e-6, `${count} stops: ${field} ${before[field]} → ${after[field]}`);
      assert.ok(planMission(waypoints, assets, robot).total <= planMission(route, assets, robot).total + 1e-6);
      assert.deepEqual(optimizeRoute(route, assets, robot).waypoints, waypoints);
    }
  }
});

test("an order that saves time but crawls farther is offered apart and never applied as an improvement", () => {
  const route = [at("TK-610", 0, { azimuth: 0 }), at("TK-705", 1), at("TK-610", 3, { azimuth: 180 })], { improved, exact, waypoints, faster } = optimizeRoute(route, assets);
  assert.deepEqual([improved, exact, waypoints], [false, false, route]);
  assert.ok(faster.saved.seconds > 0 && faster.saved.crawl < 0);
});

test("nothing is called optimal while a swap on a long line could still beat it", () => {
  const permute = (items) => (items.length < 2 ? [items] : items.flatMap((item, i) => permute(items.toSpliced(i, 1)).map((rest) => [item, ...rest])));
  const next = random(21), pool = ["P-04", "P-04", "P-02", "TK-705"].map(assetOf);
  const ring = [at("P-04", 1), at("P-04", 2), at("P-04", 3)];
  assert.equal(optimizeRoute(ring, assets).exact, false);
  let claimed = 0;
  for (let round = 0; round < 60; round += 1) {
    const robot = { ...ROBOT, pack: [60, 120, 259, 600][round % 4] }, route = scattered(5, next, pool), { after, exact, faster } = optimizeRoute(route, assets, robot);
    if (faster) assert.ok(faster.saved.crawl < 0 || faster.saved.carried < 0 || faster.saved.batteries < 0);
    if (!exact) continue;
    claimed += 1;
    const count = new Set(route.map(({ assetId }) => assetId)).size;
    for (const order of permute(route)) if (planMission(order, assets).mountings === count) assert.ok(powerPlan(order, assets, robot).total >= after.total - 1.01);
  }
  assert.ok(claimed > 10);
});

test("no pack carries more than its usable energy unless the plan says so", () => {
  const next = random(3);
  for (const pack of [6, 12, 30, 259]) {
    for (let round = 0; round < 12; round += 1) {
      const robot = { ...ROBOT, pack }, route = scattered(9, next), plan = powerPlan(route, assets, robot);
      near(plan.packs.reduce((sum, { energy }) => sum + energy, 0), plan.energy);
      near(plan.budget, pack * ROBOT.usable);
      for (const { energy, overrun, first, last } of plan.packs) {
        assert.equal(energy > plan.budget + 1e-9, overrun);
        if (overrun) assert.ok(first === last && plan.overruns.includes(first));
      }
      assert.deepEqual([plan.batteries, plan.swaps.length], [plan.packs.length, plan.packs.length - 1]);
      assert.deepEqual(plan.packs.flatMap(({ first, last }) => Array.from({ length: last - first + 1 }, (_, i) => first + i)), route.map((_, i) => i));
      const low = missionProfile(plan, robot).flatMap(({ points }) => points.map(({ left }) => left));
      assert.ok(plan.overruns.length || Math.min(...low) >= 0);
    }
  }
});

test("a swap inside a tank is paid for: down, round the base, mounting and up again", () => {
  const low = at("TK-705", 2, { azimuth: 270 }), high = at("TK-705", 3, { azimuth: 300 }), robot = { ...ROBOT, pack: 8 };
  const plan = powerPlan([low, high], assets, robot), [swap] = plan.swaps, direct = Math.hypot((11 * 30 * Math.PI) / 180, 2.44);
  assert.deepEqual([plan.batteries, swap.before, swap.split], [2, 1, true]);
  near(plan.crawl, 2 * low.z + 2 * high.z);
  near(plan.extra.crawl, low.z + high.z - direct);
  near(plan.extra.seconds, plan.extra.crawl / 0.15 + plan.carried + ROBOT.mounting);
  near(plan.extra.energy, (plan.extra.crawl / 0.15 / 3600) * ROBOT.power);
  assert.equal(plan.extra.mountings, 1);
  // The walk round the base follows the shell and reaches the 3D route as ordinary carried pieces.
  assert.ok(plan.carried > (11 * 30 * Math.PI) / 180 && plan.segments.every(({ type }) => type === "crawl" || type === "carry"));

  // Between two assets the crew is on the ground already, so the same swap is free.
  const apart = powerPlan([low, at("TK-610", 1)], assets, { ...ROBOT, pack: 8 });
  assert.deepEqual([apart.swaps[0].split, apart.extra.seconds, apart.extra.crawl], [false, 0, 0]);
  // A climb beyond one pack cannot be cut: it is flagged and blocks the mission.
  const over = judge([at("TK-101", 7)], { robot: { ...ROBOT, pack: 8 } });
  assert.deepEqual([over.plan.overruns, over.readiness.level, codes(over)], [[0], "nogo", ["overrun"]]);
  assert.equal(powerPlan([low, high], assets).batteries, 1);
});

test("the crawler's own values change the plan, and the energy split adds up", () => {
  const route = [at("TK-705", 3), at("P-02", 1)], usual = powerPlan(route, assets), slow = powerPlan(route, assets, { ...ROBOT, speed: 0.075, dwell: 0 });
  near(slow.scan, (2 * usual.crawl) / 0.15);
  near(powerPlan(route, assets, { ...ROBOT, power: 220 }).energy, 2 * usual.energy);
  const parts = decompose(usual);
  near(parts.crawl.energy + parts.dwell.energy, usual.energy);
  near(Object.values(parts).reduce((sum, { seconds }) => sum + seconds, 0), usual.total);
});

test("insulated steel, hot service and a missing forecast each stop a blind go", () => {
  const good = judge([at("TK-610")]);
  assert.deepEqual([good.readiness.level, good.readiness.steelTemperature], ["go", "check-on-site"]);
  for (const tag of ["TK-1102", "TK-310", "P-03", "P-05"]) {
    const result = judge([at("TK-610"), at(tag)]), issue = result.readiness.issues.find(({ code }) => code === "insulated");
    assert.equal(result.readiness.level, "nogo", tag);
    assert.deepEqual([issue.stops, issue.tags], [[2], [tag]]);
  }
  // The heat warning reads the service temperature of the asset and the limit entered for the crawler.
  const heat = (tag, limits) => judge([at(tag)], { limits }).readiness.issues.find(({ code }) => code === "hot");
  assert.equal(heat("TK-1102").temperature, assetOf("TK-1102").temperature);
  assert.equal(heat("TK-705"), undefined);
  assert.equal(heat("TK-705", { hot: 35 }).temperature, 40);
  assert.ok(codes(judge([at("TK-610")], { hours: forecast(() => ({ temperature: 46 })) })).includes("ambient"));

  for (const hours of [null, [], forecast().slice(0, 4)]) {
    const blind = judge([at("TK-610")], { hours });
    assert.deepEqual([blind.readiness.level, codes(blind), blind.weather.inspection], ["conditional", ["noForecast"], null]);
  }
  // Moisture reported under insulation blocks a spot too.
  const wet = { ...assetOf("TK-610"), insulated: false, points: [{ readings: [{ cui: true }] }] };
  assert.equal(mission.crawlerBlocker(wet, 0), "cui");
});

test("inspection and coating are judged apart, and only a window as long as the mission fits", () => {
  const hour = { temperature: 25, humidity: 90, dewPoint: 23.5, rain: 0 };
  assert.deepEqual([blockerOf(hour), inspectionBlocker(hour)], ["humidity", null]);
  assert.equal(inspectionBlocker({ ...hour, dewPoint: 24.5 }), "wet");
  assert.equal(inspectionBlocker({ ...hour, rain: 0.1 }), "rain");
  // Wind is judged only when the forecast has it, and a gap in it is not calm air.
  assert.equal(inspectionBlocker({ ...hour, wind: 45 }), "wind");
  assert.equal(inspectionBlocker({ ...hour, wind: null }), "missing");
  assert.equal(inspectionBlocker({ ...hour, temperature: null }), "missing");
  assert.deepEqual([forecast()[0].wind, forecast(undefined, { wind: true })[0].wind], [undefined, 10]);

  // Day one is humid until 15:00 with rain at 09:00; day two is humid until noon.
  const hours = forecast((i) => ({ humidity: i < 15 || (i >= 24 && i < 36) ? 90 : 60, rain: i === 9 ? 1 : 0 }));
  const windows = (total) => { const { needed, inspection, coating } = missionWeather({ plan: { total }, hours, now: NOW }); return [needed, inspection?.from.slice(8) ?? null, coating?.from.slice(8) ?? null]; };
  assert.deepEqual(windows(2.5 * 3600), [3, "27T06:00", "27T15:00"]);
  // 3 h with 10% spare needs 4: the three dry hours before the rain no longer fit.
  assert.deepEqual(windows(3 * 3600), [4, "27T10:00", "28T12:00"]);
  assert.deepEqual(windows(8 * 3600), [9, "28T06:00", "29T06:00"]);
  assert.deepEqual(windows(0), [0, null, null]);
  const wet = judge([at("TK-610")], { hours: forecast(() => ({ rain: 1 })) });
  assert.deepEqual([wet.readiness.level, codes(wet)], ["nogo", ["noWindow"]]);
  assert.deepEqual(codes(judge([at("TK-610")], { robot: { ...ROBOT, mounting: 14_400, speed: 0.005 }, limits: { buffer: 200 } })), ["tooLong"]);
});

test("presets read the urgent wave and the unmeasured critical spots, keep blocked ones visible, and change nothing", () => {
  const measured = assets.map((asset) => assessAsset(asset, 3)), simulation = simulate(measured, { horizon: 20 }, { today: "2026-12-27", category: "C4", favourable: null, alsoDue: () => false });
  const plan = executionPlan({ assessments: measured, simulation, planOf: (asset, point) => planMaintenance({ asset, point, category: "C4", profile: null, today: "2026-12-27" }) });
  const frozen = JSON.stringify([plan, measured]), tags = (spots) => [...new Set(spots.map(({ asset }) => asset.tag))].sort();
  const urgent = missionPreset("urgent", { entries: plan.waves[0].entries });
  assert.deepEqual(tags([...urgent.ready, ...urgent.blocked]), plan.waves[0].entries.map(({ asset }) => asset.tag).sort());
  assert.ok(tags(urgent.ready).includes("TK-610") && urgent.ready.every(({ asset }) => !asset.insulated));
  assert.ok(tags(urgent.blocked).includes("TK-1102") && urgent.blocked.every(({ blocker }) => blocker));

  const critical = measured.flatMap(({ points, asset }) => points.filter(({ status }) => status === "critical").map(({ index }) => `${asset.tag}:${index}`)).sort();
  const names = ({ ready, blocked }) => [...ready, ...blocked].map(({ asset, index }) => `${asset.tag}:${index}`).sort();
  const before = missionPreset("unmeasured", { assessments: measured });
  assert.deepEqual(names(before), critical);
  assert.equal(JSON.stringify([plan, measured]), frozen);

  // A reading taken in the field removes its spot from the list.
  const { asset, index } = before.ready[0], point = measured.find((item) => item.asset.id === asset.id).points[index];
  const record = createRecord({ assetId: asset.id, point: index, date: "2026-12-20", thickness: point.reading.thickness - 0.1, method: "UT", cui: false });
  const own = createAssets(), kept = JSON.stringify(record);
  applyInspections(own, toUpdates([record], own));
  const after = missionPreset("unmeasured", { assessments: own.map((item) => assessAsset(item, 3)) });
  assert.ok(!names(after).includes(`${asset.tag}:${index}`));
  assert.equal(JSON.stringify(record), kept);
});

test("the crew brief lists stops, swaps, blockers and reminders in either language and restores the interface's", () => {
  const robot = { ...ROBOT, pack: 8 }, now = judge([at("TK-705", 2), at("TK-705", 3, { azimuth: 300 }), at("TK-1102", 3)], { robot });
  const aside = [{ asset: assetOf("P-03"), index: 1, blocker: "insulated" }], shown = getLanguage();
  const brief = (language) => crewBrief({ ...now, aside, site: { ar: "ميناء صحار", en: "Sohar Port" }, date: "2026-12-27", robot, language });
  for (const [language, words] of [["en", ["No-Go", "TK-1102", "P-03", "on the ground", "API 583", "Air temperature is not steel temperature"]], ["ar", ["غير جاهزة", "TK-1102", "P-03", "على الأرض", "API 583", "حرارة الهواء ليست حرارة الفولاذ"]]]) {
    const text = brief(language), lines = text.split("\n");
    for (const word of words) assert.ok(text.includes(word), `${language}: ${word}`);
    assert.doesNotMatch(text, /undefined|NaN|Infinity|\{\w+\}|null/);
    assert.ok(lines.findIndex((line) => line.startsWith("⇄")) < lines.findIndex((line) => line.startsWith("2. ")));
  }
  assert.equal(getLanguage(), shown);
  assert.match(crewBrief({ ...judge([at("TK-705")], { hours: null }), site: { en: "x" }, date: "2026-12-27", language: "en" }), /check the weather on site/i);
});

test("odd input gives finite figures and never throws", () => {
  const stop = at("TK-705", 1), ghost = { ...stop, assetId: "gone" };
  const routes = [[], [stop], [stop, stop, { ...stop }], [ghost], [ghost, stop, null, undefined, { assetId: stop.assetId }], scattered(MAX_WAYPOINTS + 15, random(9))];
  const robots = [ROBOT, null, {}, { speed: 0, carrying: -1, pack: 0, usable: -2, power: -5, dwell: NaN, mounting: Infinity }, { ...ROBOT, power: 0, dwell: 0, mounting: 0 }, { ...ROBOT, speed: 1e-12, pack: 1e-9, usable: 1e-9 }];
  for (const route of routes) {
    for (const robot of robots) {
      const { before, after, waypoints } = optimizeRoute(route, assets, robot), weather = missionWeather({ plan: after, hours: forecast(), now: NOW, limits: { buffer: NaN, hot: -1 } });
      assertFinite(planMission(route, assets, robot));
      assertFinite(before);
      assertFinite(after);
      assertFinite(missionProfile(after, robot));
      assert.equal(waypoints.length, route.length);
      const readiness = readinessOf({ plan: after, weather });
      const file = missionFile({ plan: after, createdAt: NOW, weather: null, robot, extras: missionExtras({ plan: after, weather, readiness, robot }) });
      assert.equal(JSON.parse(file).waypoints.length, after.stops.length);
    }
  }
  assert.deepEqual(cleanRobot(robots[3]), ROBOT);
  assert.deepEqual(cleanLimits({ hot: "x" }), LIMITS);
  assert.deepEqual([createWaypoint(undefined, 0), createWaypoint(assetOf("TK-705"), 99), createWaypoint(assetOf("P-02"), 3)], [null, null, null]);
  assert.equal(judge([]).readiness.level, "empty");
  assert.deepEqual(codes(judge([ghost, stop])), ["unknown"]);
  assert.ok(codes(judge(routes.at(-1))).includes("tooMany"));
});

test("every text exists in both languages with the same placeholders, and the mission code uses only real ones", () => {
  const names = (text) => [...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => name).sort().join();
  assert.equal(entries.length, [...source.matchAll(/^ {2}"[^"]+": \[/gm)].length);
  for (const [key, [ar, en]] of entries) {
    assert.ok(ar && en, key);
    assert.equal(names(ar), names(en), key);
  }
  const known = new Set(entries.map(([key]) => key)), files = ["js/app.js", "js/mission-engine.js", "index.html"].map((file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8")).join("\n");
  const used = [...files.matchAll(/["'`]((?:mission|forecast|ready|better|profile|swap|aside|crew|crawler|blocker)\.[\w.]+)["'`]/g)].map(([, key]) => key);
  for (const key of used) assert.ok(known.has(key), key);
  for (const code of ["insulated", "cui", "overrun", "tooMany", "tooLong", "noForecast", "noWindow", "hot", "ambient", "split", "unknown"]) assert.ok(known.has(`ready.${code}`), code);
  setLanguage("en");
  assert.match(t("ready.level.go"), /^Go/);
  setLanguage("ar");
});
