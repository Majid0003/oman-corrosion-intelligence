// Run with: node --test tests/engineering.test.mjs (Node 22 or later)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  CsvError, assessAsset, classify, corrosionRate, countByStatus, financialRisk, readInspections, remainingLife,
  steelDoseResponse, summarizeArchive, tankMinimumThickness,
} from "../js/engineering.js";
import { INSPECTION_DATES, SAMPLE_CSV, applyInspections, createAssets } from "../js/plant.js";

const near = (actual, expected, tolerance) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);

test("CR, RUL and the API 653 T-min match a hand calculation", () => {
  assert.equal(corrosionRate(12, 9, 10), 0.3);
  near(remainingLife(9, 6, 0.3), 10, 1e-9);
  assert.equal(remainingLife(5.9, 6, 0.3), 0);
  assert.equal(remainingLife(9, 6, 0), Infinity);
  // 4.9 × (12 − 0.3) × 40 × 0.85 / 160
  near(tankMinimumThickness({ diameter: 40, head: 12, gravity: 0.85, stress: 160, efficiency: 1 }), 12.183, 0.001);
  assert.equal(tankMinimumThickness({ diameter: 40, head: 0.5, gravity: 0.85, stress: 160, efficiency: 1 }), 2.54);
});

test("status follows the RUL limits, the alert thickness and CUI", () => {
  const status = (change) => classify({ rul: 9, thickness: 9, alert: 7, cui: false, ...change });
  assert.equal(status({}), "healthy");
  assert.equal(status({ rul: 5 }), "watch");
  assert.equal(status({ thickness: 7 }), "watch");
  assert.equal(status({ rul: 2 }), "watch");
  assert.equal(status({ rul: 1.99 }), "critical");
  assert.equal(status({ cui: true }), "critical");
});

test("a rejected CSV reports the row and changes no asset", () => {
  const assets = createAssets();
  const before = JSON.stringify(assets);
  const header = "asset_id,course,quarter,thickness_mm,date";
  const cases = {
    csvColumns: "asset_id,thickness_mm\nTK-101,9",
    csvAsset: `${header}\nTK-999,1,Q4,9,`,
    csvPoint: `${header}\nTK-101,99,Q4,9,`,
    csvQuarter: `${header}\nTK-101,1,Q5,9,`,
    csvThickness: `${header}\nTK-101,1,Q4,-3,`,
    csvDate: `${header}\nTK-101,1,Q4,9,2026-02-30`,
    csvDuplicate: `${header}\nTK-101,1,Q4,9,\ntank-101,1,Q4,8,`,
  };
  for (const [code, text] of Object.entries(cases)) {
    assert.throws(() => readInspections(text, assets, INSPECTION_DATES), (error) => error instanceof CsvError && error.code === code, code);
  }
  assert.equal(JSON.stringify(assets), before);
});

test("the sample CSV updates the readings and the status it targets", () => {
  const assets = createAssets();
  const status = (tag) => assessAsset(assets.find((asset) => asset.tag === tag), 3).status;
  assert.equal(status("P-05"), "healthy");
  applyInspections(assets, readInspections(SAMPLE_CSV, assets, INSPECTION_DATES));
  assert.equal(assets.find((asset) => asset.tag === "TK-1001").points[0].readings[3].thickness, 20.3);
  assert.equal(status("P-05"), "critical");
});

test("the plant has 12 tanks and degrades from Q1 to Q4", () => {
  const assets = createAssets();
  assert.equal(assets.filter((asset) => asset.kind === "tank").length, 12);
  const critical = [0, 1, 2, 3].map((quarter) => countByStatus(assets.map((asset) => assessAsset(asset, quarter))).critical);
  assert.equal(critical[0], 0);
  assert.ok(critical[3] > 0);
  assert.deepEqual(critical, [...critical].sort((a, b) => a - b));
});

test("a preventive programme lowers the expected loss and its cost is deducted", () => {
  const assessments = createAssets().map((asset) => assessAsset(asset, 3));
  const options = { horizon: 10, repairShare: 0.35, downtimeDays: 14, downtimeCost: 25000, programCost: 900000, effectiveness: 0.7 };
  const model = financialRisk(assessments, options);
  assert.ok(model.treated < model.untreated);
  near(model.net, model.untreated - model.treated - 900000, 1e-6);
  assert.ok(financialRisk(assessments, { ...options, rateShift: 0.1 }).untreated > model.untreated);
});

test("the ISO 9223 equation agrees with the Python monitor", () => {
  const { locations } = JSON.parse(readFileSync(new URL("../data/latest_status.json", import.meta.url), "utf8"));
  assert.equal(locations.length, 8);
  for (const location of locations) {
    const { total } = steelDoseResponse({
      temperature: location.annual_temperature_c, humidity: location.annual_humidity_percent,
      so2: location.annual_so2_mg_m2_day, chloride: location.annual_chloride_mg_m2_day,
    });
    // The JSON inputs are rounded, so allow 1%.
    near(total, location.carbon_steel_um_per_year, location.carbon_steel_um_per_year * 0.01);
  }
});

test("archive means cover full months and skip those with under 10 days", () => {
  const rows = (month, count, chloride) => Array.from({ length: count }, (_, i) =>
    `${month}-${String((i >> 2) + 1).padStart(2, "0")}T00:00,sur,${chloride},50,6`);
  const text = ["timestamp,location_id,chloride_24h_mg_m2_day,humidity_percent,tow_24h_hours",
    ...rows("2026-10", 60, 100), ...rows("2026-11", 60, 300), ...rows("2026-12", 8, 900)].join("\n");
  const archive = summarizeArchive(text);
  assert.deepEqual(archive.months, ["2026-10", "2026-11"]);
  assert.equal(archive.mean("sur", "2026-11").chloride, 300);
  assert.equal(archive.mean("sur", "2026-12"), null);
  assert.equal(archive.mean("sur", "2026-Q4").chloride, (60 * 100 + 60 * 300 + 8 * 900) / 128);
});
