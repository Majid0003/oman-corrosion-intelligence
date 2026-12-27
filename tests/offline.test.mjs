// Run with: node --test tests/*.test.mjs (Node 22 or later)
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { assessAsset, readInspections } from "../js/engineering.js";
import {
  assessWith, createQueue, createRecord, findProblem, oldestFirst, parseThickness, quarterOf, syncQueue, toCsv, toUpdates,
} from "../js/field.js";
import { INSPECTION_DATES, applyInspections, createAssets } from "../js/plant.js";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root));

function memoryQueue() {
  const items = new Map();
  return createQueue(() => ({ getItem: (key) => items.get(key) ?? null, setItem: (key, value) => items.set(key, value) }));
}
const reading = (change) => ({ assetId: "tank-101", point: 0, thickness: 20, method: "UT", date: "2026-11-20", cui: false, ...change });
const rebuilt = (queue) => {
  const assets = createAssets();
  applyInspections(assets, oldestFirst(toUpdates(queue.all(), assets)));
  return assets;
};

test("the service worker lists every interface file and its VERSION matches their content", () => {
  const source = read("sw.js").toString();
  const worker = runInNewContext(`${source}; ({ VERSION, SHELL, DATA, CDN })`, { self: { addEventListener() {} } });
  for (const path of [...worker.SHELL, ...worker.DATA]) assert.ok(existsSync(new URL(path, root)), `${path} does not exist`);
  for (const folder of ["js", "css", "icons"]) {
    for (const name of readdirSync(new URL(folder, root))) assert.ok(worker.SHELL.includes(`${folder}/${name}`), `${folder}/${name} is missing from SHELL`);
  }
  const page = read("index.html").toString();
  for (const [url] of page.matchAll(/https:\/\/unpkg\.com\/[^"]+/g)) assert.ok(worker.CDN.includes(url), `${url} is missing from CDN`);

  const hash = createHash("sha256");
  for (const path of worker.SHELL) {
    const content = read(path);
    // Text is hashed with LF endings, so a Windows checkout gives the same value.
    hash.update(path).update(path.endsWith(".png") ? content : content.toString().replaceAll("\r\n", "\n"));
  }
  const expected = hash.digest("hex").slice(0, 12);
  assert.equal(worker.VERSION, expected, `interface files changed: set VERSION in sw.js to "${expected}"`);
});

test("a typed thickness accepts Arabic digits and rejects anything unclear", () => {
  assert.equal(parseThickness(" ٩٫٤ "), 9.4);
  assert.equal(parseThickness("12,5"), 12.5);
  for (const text of ["", "9.4mm", "1.2.3", "-4", "1e2"]) assert.ok(Number.isNaN(parseThickness(text)), text);
});

test("a reading outside the plate or calendar limits is refused", () => {
  const asset = createAssets().find((item) => item.id === "tank-101");
  const problem = (change) => findProblem(reading(change), asset, "2026-12-27")?.key ?? null;
  assert.equal(problem({}), null);
  assert.equal(problem({ thickness: 0 }), "field.badThickness");
  assert.equal(problem({ thickness: NaN }), "field.badThickness");
  assert.equal(problem({ thickness: asset.points[0].nominal * 1.21 }), "field.badThickness");
  assert.equal(problem({ date: "2026-12-28" }), "field.badDate");
  assert.equal(problem({ date: "2025-12-31" }), "field.badDate");
  assert.equal(problem({ date: "" }), "field.badDate");
});

test("a date falls in its quarter, and later years update the current state", () => {
  assert.deepEqual(["2026-03-31", "2026-04-01", "2026-09-30", "2026-12-27", "2027-02-01"].map(quarterOf), [0, 1, 2, 3, 3]);
});

test("a saved reading changes the assessment exactly as the preview showed", () => {
  const queue = memoryQueue();
  const input = reading({ assetId: "tank-502", thickness: 6.1 });
  const before = createAssets().find((asset) => asset.id === "tank-502");
  const preview = assessWith(before, input);
  assert.equal(assessAsset(before, 3).points[0].status, "healthy");
  assert.equal(preview.status, "critical");
  queue.add(createRecord(input));
  assert.deepEqual(assessAsset(rebuilt(queue).find((asset) => asset.id === "tank-502"), 3).points[0], preview);
});

test("the newest inspection governs, and a second reading on the same day is a correction", () => {
  const queue = memoryQueue();
  const current = () => rebuilt(queue)[0].points[0].readings[3].thickness;
  queue.add(createRecord(reading({ thickness: 19 })));
  queue.add(createRecord(reading({ thickness: 21, date: "2026-11-02" })));
  assert.equal(current(), 19);
  queue.add(createRecord(reading({ thickness: 18.5 })));
  assert.equal(queue.all().length, 2);
  assert.equal(current(), 18.5);
});

test("a reading older than the inspection on record changes nothing, in the preview or after saving", () => {
  const queue = memoryQueue();
  const before = createAssets().find((asset) => asset.tag === "P-02");
  const input = reading({ assetId: before.id, point: 2, thickness: 7.4, date: "2026-10-02" });
  const expected = assessAsset(before, 3).points[2];
  assert.deepEqual(assessWith(before, input), expected);
  queue.add(createRecord(input));
  assert.deepEqual(assessAsset(rebuilt(queue).find((asset) => asset.id === before.id), 3).points[2], expected);
});

test("an imported file clears a CUI finding only when it says so", () => {
  const moisture = (cell) => {
    const assets = createAssets();
    const csv = `asset_id,course,quarter,thickness_mm,date,cui_detected\nTK-310,3,Q4,9.5,2026-12-22,${cell}\n`;
    applyInspections(assets, readInspections(csv, assets, INSPECTION_DATES));
    return assets.find((asset) => asset.tag === "TK-310").points[2].readings[3].cui;
  };
  assert.deepEqual(["", "unknown", "true", "false"].map(moisture), [true, true, true, false]);
});

test("the exported CSV can be imported on another device", () => {
  const queue = memoryQueue();
  queue.add(createRecord(reading({ thickness: 19 })));
  queue.add(createRecord(reading({ thickness: 21, date: "2026-11-02" })));
  queue.add(createRecord(reading({ assetId: "tank-310", point: 2, thickness: 9.25, method: "IR + UT", cui: true })));
  const assets = createAssets();
  const updates = readInspections(toCsv(queue.all(), assets), assets, INSPECTION_DATES);
  assert.deepEqual(updates, toUpdates(queue.all(), assets).map(({ at, ...update }) => update));
});

test("only readings acknowledged by the server count as synced", async (context) => {
  const queue = memoryQueue();
  for (const point of [0, 1, 2]) queue.add(createRecord(reading({ point })));
  const [accepted, loginPage, refused] = queue.all();
  const sent = [];
  context.mock.method(console, "error", () => {});
  context.mock.method(globalThis, "fetch", async (_, { body }) => {
    const record = JSON.parse(body);
    sent.push(record);
    if (record.id === accepted.id) return Response.json({ id: record.id });
    return record.id === loginPage.id ? new Response("<html>Sign in</html>") : new Response("", { status: 500 });
  });
  const options = { queue, assets: createAssets(), endpoint: "https://example.test/inspections" };
  await syncQueue(options);
  assert.deepEqual(queue.all().filter((record) => !record.syncedAt).map((record) => record.id), [loginPage.id, refused.id]);
  assert.equal(sent[0].asset_id, "TK-101");
  assert.equal(sent[0].course, 1);
  await syncQueue(options);
  assert.equal(sent.length, 5);
});
