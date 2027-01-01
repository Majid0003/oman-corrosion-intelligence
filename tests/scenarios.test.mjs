// What-if simulator, integrity passport, robot missions, and the weather window. Run with: node --test tests/*.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { assessAsset } from "../js/engineering.js";
import { blockerOf, dailyWindows, firstWindow, readForecast, safeWindows } from "../js/forecast.js";
import { createBrand, readBrand } from "../js/branding.js";
import { rankEntries } from "../js/search.js";
import { ROBOT, crawlDistance, createWaypoint, missionFile, pipeLine, planMission } from "../js/mission.js";
import { issuePassport, passportInLink, qrSegments, sha256, verifyLink, verifyPassport } from "../js/passport.js";
import { COST_RATES, coatingCost, surfaceArea } from "../js/planner.js";
import { createAssets } from "../js/plant.js";
import { SCENARIO_DEFAULTS, followWall, simulate, singleCoatLife, washFactor } from "../js/scenario.js";

const TODAY = "2026-10-12";
const near = (actual, expected, tolerance = 1e-9) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not ${expected}`);
const assets = createAssets();
const assetOf = (tag) => assets.find((item) => item.tag === tag);
const assessed = (tag, change = {}) => {
  const assessment = assessAsset(assetOf(tag), 3);
  const points = assessment.points.map((point) => (point.index === assessment.governing.index
    ? { ...point, ...change, reading: { ...point.reading, ...change.reading } } : point));
  return { ...assessment, points, governing: points[assessment.governing.index] };
};
/** Every demonstration reading of the last quarter dates from TODAY, so no loss has to be added since the inspection. */
const run = (assessments, options = {}, site = {}) =>
  simulate([assessments].flat(), { ...SCENARIO_DEFAULTS, ...options }, { today: TODAY, category: "C4", saltMultiplier: 11.6, ...site });
const wallOf = (result, { asset, index }) => result.walls.find((wall) => wall.asset === asset && wall.point.index === index).point;

test("deferral removes CR × years, and reaching T-min turns a recoat into a plate replacement", () => {
  const tank = assessed("TK-705", { rate: 0.2, minimum: 9, reading: { thickness: 10 } });
  const governing = { asset: tank.asset, index: tank.governing.index };
  const half = wallOf(run(tank, { deferral: 6 }).defer, governing);
  near(half.reading.thickness, 9.9);
  near(half.rul, 4.5);
  assert.deepEqual([half.repair, half.reaches], ["recoat", null]);

  // 0.8 mm/yr: the 1 mm margin lasts 1.25 years, so one year is survived and one and a half times that rate is not.
  const fast = { ...tank, points: tank.points.map((point) => (point.index === governing.index ? { ...point, rate: 0.8 } : point)) };
  assert.equal(wallOf(run(fast).defer, governing).repair, "patch");
  const crossed = wallOf(run(fast, { severity: 1.5 }).defer, governing);
  assert.deepEqual([crossed.repair, crossed.rul, crossed.status], ["replace", 0, "critical"]);
  near(crossed.reaches, 1 / 1.2);
  // Exactly at T-min counts as reached.
  assert.equal(wallOf(run(fast, { severity: 1.25 }).defer, governing).repair, "replace");
});

test("a replacement costs new plate at the emergency rate plus its own coating", () => {
  const tank = assessed("TK-705", { rate: 0.8, minimum: 9, reading: { thickness: 9.4 } });
  tank.points = [tank.governing];
  const surface = surfaceArea(tank.asset, 0), topcoat = coatingCost(tank.asset, "c5High", surface).total;
  const onCosts = 1 + COST_RATES.engineering + COST_RATES.contingency;
  for (const [steelReplaceRate, emergencySurchargeFactor] of [[240, 1.5], [300, 1]]) {
    const result = run(tank, { steelReplaceRate, emergencySurchargeFactor, discount: 0, horizon: 6 });
    near(result.defer.replacement, surface * steelReplaceRate * emergencySurchargeFactor * onCosts + topcoat, 1e-6);
    near(result.defer.programme, 0);
  }
  // Discounting to the day the wall reaches T-min, half a year from now.
  near(run(tank, { discount: 6, horizon: 6 }).defer.replacement, (surface * 360 * onCosts + topcoat) / 1.06 ** 0.5, 1e-6);
});

test("a barrier coating leaves 22% of the rate, and is renewed every 12 years", () => {
  const tank = assessed("TK-1203");
  const result = run(tank);
  for (const point of result.coat.assessments[0].points.filter(({ repair }) => repair)) {
    const before = wallOf(result.baseline, { asset: tank.asset, index: point.index });
    near(point.rate, before.rate * 0.22);
    near(point.rul, before.rul / 0.22, 1e-6);
  }
  const { events } = followWall({ wall: 12, nominal: 13, minimum: 8, rate: 0.1, coatAt: 0, horizon: 25 });
  assert.deepEqual(events.map(({ type, time }) => [type, time]), [["coat", 0], ["coat", 12], ["coat", 24]]);
  // 2 mm at 0.2 mm/yr: 12 years use 0.528 mm under the coating, the other 1.472 mm go at the bare rate.
  near(singleCoatLife(2, 0.2), 12 + 1.472 / 0.2);
  near(singleCoatLife(0.4, 0.2), 0.4 / 0.044);
});

test("savings compare whole life-cycle costs, and ROI is measured against all of them", () => {
  const { baseline, coat, wash } = run(assessAsset(assetOf("TK-705"), 3));
  for (const scenario of [coat, wash]) {
    near(scenario.net, baseline.total - scenario.total, 1e-6);
    near(scenario.roi, scenario.net / scenario.total);
  }
  assert.equal(baseline.programme, 0);
  // Every wall outlives a six-year study: nothing is due, so nothing is painted early and nothing is gained.
  const healthy = run(assessAsset(assetOf("TK-502"), 3), { horizon: 6 });
  assert.deepEqual([healthy.baseline.total, healthy.coat.net, healthy.coat.roi], [0, 0, null]);
});

test("washing lowers only the salt multiplier, and never below clean air", () => {
  near(washFactor(11.6, 40), 0.6);
  near(washFactor(1.2, 40), 1 / 1.2);
  assert.equal(washFactor(1, 45), 1);
  const tank = assessed("TK-705");
  const { baseline, wash } = run(tank, { wash: 45 });
  near(wash.assessments[0].governing.rul, baseline.assessments[0].governing.rul / 0.55, 1e-6);
});

test("without climate data washing is neither credited nor billed", () => {
  const { baseline, wash } = run(assessAsset(assetOf("TK-610"), 3), {}, { saltMultiplier: null });
  assert.deepEqual([wash.programme, wash.net, wash.roi], [0, 0, null]);
  assert.equal(wash.assessments[0].governing.rul, baseline.assessments[0].governing.rul);
});

test("washing does nothing for insulated steel, and coating clears its moisture finding", () => {
  const tank = assessAsset(assetOf("TK-310"), 3);
  const { baseline, wash, coat, washSkipped } = run(tank);
  assert.deepEqual(washSkipped, ["TK-310"]);
  assert.equal(wash.total, baseline.total);
  assert.equal(wash.roi, null);
  assert.equal(wash.assessments[0].status, "critical");
  assert.equal(coat.assessments[0].cui, false);
});

test("the simulator never changes the readings it was given, and factor 1 keeps the inspected life", () => {
  const all = assets.map((asset) => assessAsset(asset, 3)), before = structuredClone(all);
  const { baseline } = run(all);
  assert.deepEqual(all, before);
  baseline.assessments.forEach((item, i) => item.points.forEach((point, j) => {
    near(point.rul, all[i].points[j].rul);
    assert.equal(point.status, all[i].points[j].status);
  }));
  assert.ok(run(all, { basis: "fast", severity: 3, horizon: 36 }).baseline.total > baseline.total);
});

test("a wall whose nominal thickness is below T-min does not loop forever", () => {
  assert.equal(followWall({ wall: 7, nominal: 7.5, minimum: 8, rate: 0.2, horizon: 30 }).events.length, 1);
  assert.deepEqual(followWall({ wall: 9, nominal: 9, minimum: 8, rate: 0, horizon: 30 }).events, []);
});

const ISSUED = "2026-12-27T21:05:09+04:00";

test("the fingerprint is SHA-256, and one changed digit breaks it", async () => {
  assert.equal(await sha256("abc"), "BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD");
  const passport = await issuePassport([assessAsset(assetOf("TK-610"), 3)], ISSUED);
  assert.deepEqual(await verifyPassport(passport.code), { passport, intact: true, consistent: true });
  assert.equal(passport.issuedAt, ISSUED);
  assert.equal(passport.rows.length, assetOf("TK-610").points.length);

  const forged = passport.code.replace(":15.2:", ":17.2:");
  assert.notEqual(forged, passport.code);
  assert.equal((await verifyPassport(forged)).intact, false);
  // Someone who also recomputes the fingerprint is caught by the arithmetic unless every value is changed together.
  const text = forged.slice(0, -65), resealed = await verifyPassport(`${text}/${await sha256(text)}`);
  assert.deepEqual([resealed.intact, resealed.consistent], [true, false]);
  for (const junk of ["", "RASD1", passport.code.slice(0, -1), `${passport.code}<b>`]) assert.equal(await verifyPassport(junk), null);
});

test("the passport says where each reading came from", async () => {
  const tank = createAssets().find(({ tag }) => tag === "TK-610");
  tank.points[0].readings[3] = { thickness: 15.1, date: "2026-11-02", method: "UT", cui: false };
  tank.points[1].readings[3] = { ...tank.points[1].readings[3], simulated: true };
  const { rows } = await issuePassport([assessAsset(tank, 3)], ISSUED);
  assert.deepEqual(rows.slice(0, 3).map(({ source }) => source), ["entered", "simulated", "demo"]);
});

test("the plant passport survives its link and fits one QR code", async () => {
  const all = assets.map((asset) => assessAsset(asset, 3));
  const passport = await issuePassport(all, ISSUED, { facility: true });
  assert.equal(passport.rows.length, 18);
  const link = verifyLink("https://majid0003.github.io/oman-corrosion-intelligence/index.html#old", passport);
  assert.ok(link.startsWith("https://majid0003.github.io/oman-corrosion-intelligence/#verify=RASD1/F/"));
  assert.equal(passportInLink(new URL(link).hash), passport.code);
  assert.equal(passportInLink(`#verify=${encodeURIComponent(passport.code)}`), passport.code);
  assert.equal(passportInLink("#other"), null);
  assert.equal((await verifyPassport(passportInLink("#verify=%"))), null);
  const [[address], [code]] = qrSegments(link);
  assert.equal(address + code, link);
  assert.match(code, /^[0-9A-Z $%*+\-./:]+$/);
  // Version 40 at level L holds 4296 characters of this alphabet; half of that still scans from paper.
  assert.ok(code.length < 2148, `${code.length}`);
});

test("a helix on the shell and a run along a pipe have their true length", () => {
  const tank = assetOf("TK-705");
  const from = createWaypoint(tank, 0, { azimuth: 350, height: 1 }), to = createWaypoint(tank, 2, { azimuth: 20, height: 6 });
  near(crawlDistance(tank, from, to), Math.hypot((11 * 30 * Math.PI) / 180, 5));
  near(Math.hypot(from.x - tank.at[0], from.y - tank.at[1]), 11);
  assert.equal(createWaypoint(tank, 1, { height: 99 }).z, 4.88);

  const pipe = assetOf("P-02");
  const [a, b] = [createWaypoint(pipe, 0, { share: 0.5 }), createWaypoint(pipe, 1, { share: 0.5 })];
  near(crawlDistance(pipe, a, b), 20 + 55);
  near(a.z, 6.4064);
  assert.deepEqual(pipeLine(pipe, a, b), [[-50, -42], [-50, -62], [5, -62]]);
  // The ring main is a closed loop, so the robot takes the short way round.
  const ring = assetOf("P-04"), start = createWaypoint(ring, 0, { share: 0.1 }), end = createWaypoint(ring, 3, { share: 0.9 });
  near(crawlDistance(ring, start, end), 44 + 38.4, 1e-6);
  assert.deepEqual(pipeLine(ring, start, end)[1], [-220, 192]);
});

test("mission time and batteries follow from speed, stops and energy", () => {
  const tank = assetOf("TK-705"), pipe = assetOf("P-02");
  const one = planMission([createWaypoint(tank, 0, { height: 1.5 })], assets);
  near(one.crawl, 3); // up and back down
  near(one.scan, 3 / 0.15 + 60);
  assert.equal(one.batteries, 1);
  const two = planMission([createWaypoint(tank, 0, { height: 1.5 }), createWaypoint(pipe, 0)], assets);
  near(two.crawl, 3);
  assert.equal(two.mountings, 2);
  near(two.total, two.scan + 2 * ROBOT.mounting + two.carried);
  assert.deepEqual([planMission([], assets).batteries, planMission([], assets).total], [0, 0]);

  // One pack gives 207.2 Wh, which is 6781 s at 110 W: 1000 m at 0.15 m/s needs 6667 s plus the stops.
  const robot = { ...ROBOT, dwell: 0 };
  const loop = (metres) => planMission([createWaypoint(pipe, 2, { share: 0 }), createWaypoint(pipe, 2, { share: metres / 178 })], assets, robot);
  near(loop(178).crawl, 178);
  const long = Array.from({ length: 7 }, (_, i) => createWaypoint(pipe, 2, { share: i % 2 }));
  near(planMission(long, assets, robot).crawl, 1068);
  assert.equal(planMission(long, assets, robot).batteries, 2);
  assert.equal(planMission(long.slice(0, 6), assets, robot).batteries, 1);
});

test("the mission file carries gateway names, real heights and compass bearings", () => {
  const tank = assetOf("TK-610");
  const plan = planMission([createWaypoint(tank, 3, { azimuth: 180, height: 8 })], assets);
  const file = JSON.parse(missionFile({ plan, readingOf: (id, index) => assessAsset(assets.find((item) => item.id === id), 3).points[index], site: {}, createdAt: ISSUED, notice: "x", weather: null }));
  const [stop] = file.waypoints;
  assert.deepEqual([stop.asset_id, stop.course_number, stop.bearing_deg, stop.height_m], ["TK-610", 4, 270, 8]);
  assert.ok(stop.longitude < 56.6186 && Math.abs(stop.latitude - 24.4961) < 1e-6);
  assert.equal(file.summary.path_length_m, 16);
});

const hourOf = (change) => ({ temperature: 25, humidity: 60, dewPoint: 16, rain: 0, ...change });

test("an hour is safe below 85% humidity and at least 3 °C above the dew point", () => {
  assert.equal(blockerOf(hourOf()), null);
  assert.equal(blockerOf(hourOf({ humidity: 85 })), "humidity");
  assert.equal(blockerOf(hourOf({ humidity: 84.9, dewPoint: 22 })), null);
  assert.equal(blockerOf(hourOf({ humidity: 84.9, dewPoint: 22.1 })), "dew");
  assert.equal(blockerOf(hourOf({ rain: 0.1 })), "rain");
  assert.equal(blockerOf(hourOf({ dewPoint: null })), "missing");
});

test("windows follow the calendar, skip the past and stay inside working hours", () => {
  const time = Array.from({ length: 48 }, (_, i) => `2026-12-${27 + Math.floor(i / 24)}T${String(i % 24).padStart(2, "0")}:00`);
  const humid = (i) => (i < 9 || (i >= 21 && i < 34) ? 90 : 60);
  const hours = readForecast({ hourly: {
    time, temperature_2m: time.map(() => 25), relative_humidity_2m: time.map((_, i) => humid(i)), dew_point_2m: time.map(() => 16), precipitation: time.map((_, i) => (i === 37 ? 2 : 0)),
  } });
  assert.deepEqual(safeWindows(hours).map(({ from, to, hours: count }) => [from.slice(8), to.slice(8), count]), [["27T09:00", "27T21:00", 12], ["28T10:00", "28T12:00", 2], ["28T13:00", "28T23:00", 10]]);
  const days = dailyWindows(hours, "2026-12-27T14:20");
  assert.deepEqual(days.map(({ best }) => [best.from.slice(8), best.hours]), [["27T15:00", 3], ["28T13:00", 5]]);
  assert.equal(firstWindow(days, 3).from, "2026-12-27T15:00");
  assert.equal(firstWindow(days, 4).from, "2026-12-28T13:00");
  assert.equal(firstWindow(days, 6), null);
  assert.equal(dailyWindows(hours, "2026-12-27T14:00")[0].best.from, "2026-12-27T14:00");
  assert.equal(dailyWindows(hours, "2026-12-28T00:00").length, 1);
  assert.throws(() => readForecast({ hourly: { time, temperature_2m: [] } }));
});

test("search puts urgent risks before tools and regions, whatever order they are given in", () => {
  const entries = [
    { priority: 3, title: "ميناء صحار", words: "Sohar" },
    { priority: 4, title: "TK-101", extra: true },
    { priority: 2, title: "أوامر العمل", words: "sap pm" },
    { priority: 1, title: "TK-610", detail: "الحلقة ١" },
    { priority: 1, title: "TK-310" },
  ];
  const find = (query) => rankEntries(entries, query).map(({ title }) => title);
  assert.deepEqual(find(" "), ["TK-610", "TK-310", "أوامر العمل", "ميناء صحار"]);
  assert.deepEqual(find("tk"), ["TK-610", "TK-310", "TK-101"]);
  assert.deepEqual(find("tk610"), ["TK-610"]);
  assert.deepEqual(find("الحلقه 1"), ["TK-610"]);
  assert.deepEqual(find("اوامر SAP"), ["أوامر العمل"]);
  assert.deepEqual(find("sap sohar"), []);
});

test("a damaged or unsafe saved identity falls back to the platform's own", () => {
  const none = { name: "", logo: null };
  for (const text of [null, "{", "7", '{"name":5}']) assert.deepEqual(readBrand(text), none);
  const logo = "data:image/png;base64,iVBORw0KGgo=";
  assert.deepEqual(createBrand({ name: "  مصنع   صحار ", logo }), { name: "مصنع صحار", logo });
  for (const bad of ["https://example.com/a.png", "data:image/svg+xml;base64,PHN2Zz4=", `${logo}" onerror="x`]) {
    assert.equal(createBrand({ logo: bad }).logo, null);
  }
});
