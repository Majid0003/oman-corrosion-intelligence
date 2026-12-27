// Photo grading, maintenance plan and work-order packages. Run with: node --test tests/*.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { createWorkOrder, readCodes, serializeOrders } from "../js/cmms.js";
import { assessAsset } from "../js/engineering.js";
import { setLanguage } from "../js/i18n.js";
import { chooseCoating, chooseWindow, planMaintenance, seasonalProfile } from "../js/planner.js";
import { createAssets } from "../js/plant.js";
import { gradeSurface, riGrade, sampleSurface } from "../js/vision.js";

const TODAY = "2026-12-27";
/** Photo filled by `color(x, y)`, with a little grain as a camera would add. */
function surface(color, width = 320, height = 240) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const grain = ((i * 7919) % 13) - 6;
    data.set([...color(i % width, Math.floor(i / width)).map((channel) => channel + grain), 255], i * 4);
  }
  return { data, width, height };
}
const RUST = [150, 78, 36], PAINT = [190, 198, 200];

/** Climate archive whose humidity and chloride both follow `values`, January first. */
const archiveOf = (values) => ({
  months: values.map((_, index) => `2026-${String(index + 1).padStart(2, "0")}`),
  mean: (_, month) => { const value = values[Number(month.slice(5)) - 1]; return value === null ? null : { humidity: value, chloride: value, wetness: 0 }; },
});
/** Driest in April and May, most humid in September. */
const SEASONS = [70, 68, 60, 40, 38, 55, 65, 80, 90, 75, 60, 62];
const profile = seasonalProfile(archiveOf(SEASONS), "any");

const spot = (tag, change = {}) => {
  const asset = createAssets().find((item) => item.tag === tag);
  const { governing } = assessAsset(asset, 3);
  return { asset, point: { ...governing, ...change, reading: { ...governing.reading, ...change.reading } } };
};
const plan = (where, change = {}) => planMaintenance({ ...where, profile, category: "C5", today: TODAY, ...change });

test("a rusted area between two ISO 4628-3 pictures takes the worse grade", () => {
  assert.deepEqual([0, 0.05, 0.051, 0.5, 1, 1.01, 8, 8.1, 100].map(riGrade), [0, 1, 2, 2, 3, 4, 4, 5, 5]);
});

test("the measured area matches the rust that was drawn", () => {
  const { area, grade, mask } = gradeSurface(surface((x, y) => (x < 64 && y < 60 ? RUST : PAINT)));
  assert.ok(Math.abs(area - 5) < 0.1, `${area}`);
  assert.equal(grade, 4);
  assert.deepEqual([mask[0], mask[320 * 239]], [1, 0]);
});

test("the sample photos show the three corrosion types", () => {
  for (const [kind, grade] of [["pitting", 3], ["uniform", 5], ["delamination", 3]]) {
    const result = gradeSurface(sampleSurface(kind));
    assert.deepEqual([result.type, result.grade, result.warnings], [kind, grade, []]);
  }
});

test("sound paint, red paint, sand and a shadow are not rust", () => {
  for (const color of [PAINT, [190, 25, 30], [214, 192, 150], [40, 90, 160]]) {
    const { grade, type } = gradeSurface(surface(() => color));
    assert.deepEqual([grade, type], [0, "none"], String(color));
  }
  const shaded = gradeSurface(surface((x) => PAINT.map((channel) => channel * (x > 160 ? 0.5 : 1))));
  assert.deepEqual([shaded.grade, shaded.type], [0, "none"]);
});

test("photos that cannot be trusted carry a warning", () => {
  assert.ok(gradeSurface(surface(() => [12, 12, 14])).warnings.includes("dark"));
  assert.ok(gradeSurface(surface(() => RUST)).warnings.includes("covered"));
  const flat = { data: new Uint8ClampedArray(64 * 64 * 4).fill(180), width: 64, height: 64 };
  assert.ok(gradeSurface(flat).warnings.includes("blurred"));
});

test("the window is the calmest pair of months before the humidity peak", () => {
  const { window, peak } = chooseWindow(profile, TODAY, "2027-12-27");
  assert.deepEqual([window.from, window.to, peak], ["2027-04", "2027-05", "2027-09"]);
});

test("a deadline moves the window forward, and a gap in the archive proposes none", () => {
  const { window, ideal } = chooseWindow(profile, TODAY, "2027-03-31");
  assert.ok(window.to <= "2027-03" && ideal.from === "2027-04");
  assert.equal(seasonalProfile(archiveOf([...SEASONS.slice(0, 11), null]), "any"), null);
  const result = plan(spot("TK-204"), { profile: null });
  assert.deepEqual([result.window, result.start], [null, TODAY]);
});

test("CUI and a wall at T-min never wait for the season", () => {
  for (const reading of [{ cui: true }, { thickness: 0.1 }]) {
    const result = plan(spot("TK-204", { reading }));
    assert.deepEqual([result.urgency, result.window, result.finish], ["immediate", null, "2027-01-26"]);
  }
});

test("a rusted photo widens the work and a clean one does not narrow it", () => {
  const healthy = spot("TK-204"), watch = spot("TK-101");
  assert.deepEqual([0, 3, 4].map((grade) => plan(healthy, { grade }).scope), ["touchUp", "partial", "full"]);
  assert.equal(plan(watch, { grade: 0 }).scope, "partial");
  const { cost } = plan(watch);
  assert.ok(Math.abs(cost.items.reduce((sum, [, omr]) => sum + omr, 0) - cost.total) < 1e-9);
});

test("the coating follows the atmosphere, or the temperature under insulation", () => {
  const bare = { insulated: false };
  assert.deepEqual(["C3", "C5", "CX", null].map((category) => chooseCoating(bare, category)), ["c5High", "c5VeryHigh", "cx", "c5High"]);
  assert.equal(chooseCoating({ insulated: true, temperature: 90 }, "CX"), "cuiPhenolic");
  assert.equal(chooseCoating({ insulated: true, temperature: 160 }, "C3"), "cuiAluminium");
});

const order = (where, change = {}) => createWorkOrder({
  ...where, plan: plan(where), siteName: "Sohar", climateName: "Sohar", createdAt: `${TODAY}T10:00:00+04:00`, ...change,
});
const CODES = readCodes(null);
const parseRow = (line) => [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map(([, quoted, plain]) => quoted?.replaceAll('""', '"') ?? plain);

test("the same finding keeps its order number and a new reading gets another", () => {
  const where = spot("TK-101");
  assert.match(order(where).number, /^RSD[0-9A-Z]{7}$/);
  assert.equal(order(where).number, order(where, { createdAt: "2027-01-01T00:00:00+04:00" }).number);
  assert.notEqual(order(where).number, order(spot("TK-101", { reading: { date: "2026-12-01" } })).number);
});

test("SAP and Maximo packages carry tag, failure, priority and recommendation in every format", () => {
  for (const language of ["ar", "en"]) {
    setLanguage(language);
    const orders = [order(spot("TK-310")), order(spot("TK-101"))];
    const [first] = orders;
    const sap = JSON.parse(serializeOrders("sap", "json", orders, CODES)).ORDERS;
    assert.equal(sap.length, 2);
    const { NOTIFHEADER, NOTITEM } = sap[0].BAPI_ALM_NOTIF_CREATE;
    assert.deepEqual([NOTIFHEADER.EQUIPMENT, NOTIFHEADER.PRIORITY, NOTITEM[0].D_CODE], ["TK-310", "1", "CUI"]);
    const { IT_HEADER: [header], IT_TEXT_LINES, IT_OPERATION } = sap[0].BAPI_ALM_ORDER_MAINTAIN;
    assert.match(header.START_DATE, /^\d{8}$/);
    for (const text of [header.SHORT_TEXT, ...IT_OPERATION.map(({ DESCRIPTION }) => DESCRIPTION)]) assert.ok([...text].length <= 40);
    assert.ok(IT_TEXT_LINES.every(({ TDLINE }) => TDLINE.length <= 132));

    const [{ _action, _data }] = JSON.parse(serializeOrders("maximo", "json", orders, CODES));
    assert.deepEqual([_action, _data.assetnum, _data.wopriority, _data.problemcode], ["AddChange", "TK-310", 1, "CUI"]);
    for (const system of ["sap", "maximo"]) {
      for (const format of ["xml", "csv"]) {
        const text = serializeOrders(system, format, orders, CODES);
        for (const part of [first.number, "TK-310", "TK-101", "CORROSN", first.details.find((line) => line.includes("API 653"))]) assert.ok(text.includes(part), `${system} ${format}: ${part}`);
      }
      const rows = serializeOrders(system, "csv", orders, CODES).trimEnd().split("\r\n").slice(system === "maximo" ? 1 : 0).map(parseRow);
      assert.equal(new Set(rows.map(({ length }) => length)).size, 1);
      assert.equal(rows.length, 3);
    }
  }
  setLanguage("ar");
});

test("markup, quotes and formulas in the data cannot break a package", () => {
  const where = spot("TK-101");
  const orders = [order({ ...where, asset: { ...where.asset, tag: '=A<1>&"' } })];
  assert.ok(serializeOrders("maximo", "xml", orders, CODES).includes("<ASSETNUM>=A&lt;1&gt;&amp;&quot;</ASSETNUM>"));
  assert.ok(serializeOrders("maximo", "csv", orders, CODES).includes(`"'=A<1>&"""`));
});

test("orders built on simulated readings or sample photos say so in the file", () => {
  setLanguage("en");
  const photo = { grade: 3, area: 0.7, type: "pitting", date: TODAY, sample: true };
  const trial = order(spot("TK-101"), { photo });
  assert.deepEqual([trial.trial, trial.failure, order(spot("TK-101")).trial], [true, "pitting", false]);
  assert.equal(order(spot("TK-101", { reading: { simulated: true } })).trial, true);
  for (const system of ["sap", "maximo"]) for (const format of ["json", "xml", "csv"]) assert.match(serializeOrders(system, format, [trial], CODES), /Do not execute/);
  setLanguage("ar");
});

test("company codes are cleaned and the Maximo priority scale can be turned round", () => {
  assert.deepEqual(readCodes({ plant: " om0123 ", site: "<x>", priorityOrder: "other" }), { ...CODES, plant: "OM01", site: "X" });
  const orders = [order(spot("TK-310"))];
  const [{ _data }] = JSON.parse(serializeOrders("maximo", "json", orders, readCodes({ priorityOrder: "oneLowest" })));
  assert.equal(_data.wopriority, 4);
});
