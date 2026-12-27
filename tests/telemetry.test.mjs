// Run with: node --test tests/*.test.mjs (Node 22.18 or later, which reads the TypeScript of the Edge Function directly)
import assert from "node:assert/strict";
import { test } from "node:test";
import { createDeviceKey, followTelemetry } from "../js/cloud.js";
import { dispatchMessage, whatsAppLink } from "../js/dispatch.js";
import { assessAsset } from "../js/engineering.js";
import { oldestFirst } from "../js/field.js";
import { setLanguage } from "../js/i18n.js";
import { applyInspections, createAssets } from "../js/plant.js";
import { keepPackets, packetFromRow, packetUpdate, readPacket, receiveSimulated, simulatePacket } from "../js/telemetry.js";
import { handle } from "../supabase/functions/ingest-telemetry/handler.ts";

const NOW = Date.parse("2026-12-27T10:00:00Z");
const READING_ID = "7d0f6a0e-3a52-4c55-9d0c-0f5f3f1b9a11";
const packet = (change) => ({
  asset_id: "TK-610", course_number: 1, thickness_mm: 17.9, cui_detected: false, device_id: "crawler-07", device_type: "magnetic_crawler", ...change,
});

test("a packet outside the engineering limits is refused, and the answer names the field", () => {
  const assets = createAssets();
  const field = (change) => {
    try { readPacket(packet(change), assets, NOW); } catch (error) { return error.field; }
    return "accepted";
  };
  assert.equal(field({}), "accepted");
  assert.equal(field({ asset_id: "tk-101", course_number: 8, thickness_mm: 7.5 }), "accepted");
  const refused = {
    asset_id: ["TK-999", 610, undefined], course_number: [0, 8, 1.5, "1", undefined], thickness_mm: [0, -3, 40, "17.9", null, NaN],
    cui_detected: ["false", 0, undefined, true], device_id: ["", "a b", "x".repeat(41), undefined], device_type: ["drone", "toString", undefined],
    measured_at: ["2026-12-27", "2026-12-27T10:00:00", "2026-02-30T10:00:00Z", "2026-12-27T10:06:00Z", "2025-12-31T10:00:00Z", 5, null], reading_id: ["1", null],
  };
  for (const [name, values] of Object.entries(refused)) {
    for (const value of values) assert.equal(field({ [name]: value }), name, `${name}: ${value}`);
  }
  for (const body of [null, [], "text", 5]) assert.throws(() => readPacket(body, assets, NOW), { field: null });
});

test("the inspection day is the day in Oman, and a clock slightly ahead does not record tomorrow", () => {
  const day = (measured, now) => readPacket(packet({ measured_at: measured }), createAssets(), Date.parse(now)).reading.date;
  assert.equal(day("2026-12-26T21:30:00Z", "2026-12-27T10:00:00Z"), "2026-12-27");
  assert.equal(day("2026-12-27T20:02:00Z", "2026-12-27T19:59:00Z"), "2026-12-27");
});

/** In-memory tables with the constraints that matter here. */
function fakeDatabase() {
  const tables = { device_keys: [], facilities: [], assets: [], inspections: [] };
  const state = { tables, broken: null };
  state.client = { from(name) {
    const filters = [];
    let rows = null;
    const table = () => (name === "latest_readings" ? tables.inspections : tables[name]);
    const answer = () => (state.broken === name
      ? { data: null, error: { message: "secret host 10.0.0.1", code: "08006" }, status: 503 }
      : { data: (rows ?? table()).filter((row) => filters.every((filter) => filter(row))), error: null, status: 200 });
    const one = () => { const { data, ...rest } = answer(); return Promise.resolve({ ...rest, data: data?.[0] ?? null }); };
    const query = {
      select: () => query, limit: () => query,
      eq: (key, value) => { filters.push((row) => row[key] === value); return query; },
      in: (key, values) => { filters.push((row) => values.includes(row[key])); return query; },
      insert: (row) => { tables[name].push(row); rows = []; return query; },
      upsert(input, { onConflict }) {
        rows = [];
        for (const row of [input].flat()) {
          const taken = table().some((item) => onConflict.split(",").every((key) => item[key] === row[key]));
          if (!taken) { const saved = { id: `${name}-${table().length}`, ...row }; table().push(saved); rows.push(saved); }
        }
        return query;
      },
      single: one, maybeSingle: one, then: (resolve) => resolve(answer()),
    };
    return query;
  } };
  return state;
}

const request = (body, key, init) => new Request("https://example.test/", {
  method: "POST", headers: key ? { "x-api-key": key } : {}, body: typeof body === "string" ? body : JSON.stringify(body), ...init,
});

test("the gateway saves a reading for the owner of the key and returns the updated remaining life", async () => {
  const { client, tables } = fakeDatabase();
  const key = await createDeviceKey(client, "owner-a", "crawler-07");
  assert.ok(!JSON.stringify(tables).includes(key), "the key itself is not stored");

  const response = await handle(request(packet({ reading_id: READING_ID }), key), client, NOW);
  assert.equal(response.status, 201);
  const { assessment, reading } = await response.json();
  assert.equal(reading.id, READING_ID);
  assert.deepEqual(tables.inspections.map(({ asset_id, facility_id, ...row }) => row), [{
    id: READING_ID, owner_id: "owner-a", course_number: 1, measured_thickness: 17.9, inspection_type: "UT scan", has_cui: false,
    inspected_at: "2026-12-27", synced_from_offline: false, device_id: "crawler-07", received_at: "2026-12-27T10:00:00.000Z",
  }]);
  const asset = createAssets().find(({ tag }) => tag === "TK-610");
  applyInspections([asset], [packetUpdate(readPacket(packet(), createAssets(), NOW).reading, NOW)]);
  assert.equal(assessment.rul_years, Number(assessAsset(asset, 3).points[0].rul.toFixed(2)));

  // A device that got no answer sends the same reading again.
  assert.equal((await handle(request(packet({ reading_id: READING_ID }), key), client, NOW + 60000)).status, 200);
  assert.equal(tables.inspections.length, 1);
  assert.equal((await handle(request(packet({ reading_id: READING_ID, thickness_mm: 17 }), key), client, NOW)).status, 409);
  const other = await createDeviceKey(client, "owner-b", "crawler-08");
  assert.equal((await handle(request(packet({ reading_id: READING_ID }), other), client, NOW)).status, 409);
});

test("the gateway keeps a moisture warning after a later dry reading", async () => {
  const { client } = fakeDatabase();
  const key = await createDeviceKey(client, "owner-a", "crawler-07");
  const send = async (change) => (await (await handle(request(packet({ asset_id: "TK-310", thickness_mm: 16, ...change }), key), client, NOW)).json()).assessment;
  assert.equal((await send({ course_number: 4, thickness_mm: 9 })).cui_warning, false);
  assert.equal((await send({ course_number: 4, thickness_mm: 9, cui_detected: true })).cui_warning, true);
  const dry = await send({ course_number: 4, thickness_mm: 8.9 });
  assert.deepEqual([dry.cui_warning, dry.status, dry.thickness_mm], [true, "critical", 8.9]);
});

test("the gateway refuses strangers and bad bodies, and never shows database details", async (context) => {
  context.mock.method(console, "error", () => {});
  const database = fakeDatabase();
  const key = await createDeviceKey(database.client, "owner-a", "crawler-07");
  const answer = async (...args) => {
    const response = await handle(request(...args), database.client, NOW);
    return [response.status, (await response.json()).error.code];
  };
  for (const wrong of [null, "rasd_", `rasd_${"0".repeat(64)}`]) assert.deepEqual(await answer("{", wrong), [401, "unauthorized"]);
  assert.deepEqual(await answer("{", key), [400, "invalid_json"]);
  assert.deepEqual(await answer("x".repeat(5000), key), [413, "too_large"]);
  assert.deepEqual(await answer(packet({ course_number: 8 }), key), [422, "invalid_reading"]);
  assert.deepEqual(await answer(null, key, { method: "GET", body: undefined }), [405, "method_not_allowed"]);
  assert.equal(database.tables.inspections.length, 0);
  database.broken = "inspections";
  const response = await handle(request(packet(), key), database.client, NOW);
  assert.equal(response.status, 503);
  assert.ok(!(await response.text()).includes("10.0.0.1"));
});

const row = (change) => ({
  id: "1", asset_code: "TK-310", course_number: 4, measured_thickness: "9.1", inspection_type: "UT", has_cui: false,
  inspected_at: "2026-12-20", device_id: "s-1", received_at: "2026-12-20T08:00:00Z", ...change,
});

test("a long stream is trimmed without changing any result", () => {
  const assets = createAssets();
  const packets = [
    row({ id: "wet", has_cui: true, inspected_at: "2026-11-01", received_at: "2026-11-01T08:00:00Z" }),
    ...Array.from({ length: 80 }, (_, i) => row({ id: `n${i}`, measured_thickness: 9 - i / 100, received_at: new Date(NOW + i * 1000).toISOString() })),
    // Sent late by a device that was out of range.
    ...Array.from({ length: 40 }, (_, i) => row({ id: `late${i}`, measured_thickness: 9.2, inspected_at: "2026-12-10", received_at: new Date(NOW + 1e6 + i).toISOString() })),
  ].map((item) => packetFromRow(item, assets));
  const kept = keepPackets(packets);
  assert.ok(kept.length < 40);
  const result = (list) => {
    const plant = createAssets();
    applyInspections(plant, oldestFirst(list.map(({ update }) => update)));
    return assessAsset(plant.find(({ tag }) => tag === "TK-310"), 3).points[3];
  };
  assert.deepEqual(result(kept), result(packets));
  assert.deepEqual([result(kept).reading.thickness, result(kept).reading.cui], [8.21, true]);
  assert.equal(packetFromRow(row({ asset_code: "TK-1" }), assets), null);
});

test("removing a simulated packet brings back the real reading behind it, however old", () => {
  const assets = createAssets();
  const real = { ...receiveSimulated(packet({ thickness_mm: 16 }), assets, NOW), simulated: false };
  const later = Array.from({ length: 40 }, (_, i) => (
    { ...receiveSimulated(packet({ asset_id: "TK-204", thickness_mm: 17 }), assets, NOW + i + 1), simulated: false }));
  const kept = keepPackets([real, ...later, receiveSimulated(packet({ thickness_mm: 15 }), assets, NOW + 100)]);
  assert.ok(kept.filter(({ simulated }) => !simulated).includes(real));
});

test("a simulated packet always passes the webhook's checks and visits another tank", () => {
  const assets = createAssets();
  const assessments = assets.map((asset) => assessAsset(asset, 3));
  for (let i = 0; i < 300; i += 1) {
    const { update } = receiveSimulated(simulatePacket(assessments, "tank-101"), assets);
    const asset = assets.find(({ id }) => id === update.assetId);
    assert.ok(asset.kind === "tank" && asset.id !== "tank-101");
    assert.ok(update.reading.thickness < asset.points[update.point].readings[3].thickness);
  }
});

test("the live stream is live only once the database stream starts, and catches up after a disconnection", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { client } = fakeDatabase();
  const from = client.from;
  const saved = { ...row({ id: "a" }), assets: { code: "TK-310" } };
  const listeners = {};
  Object.assign(client, {
    from(name) {
      const query = Object.assign(from(name), { not: () => query, order: () => query, limit: () => query, single: async () => ({ data: saved, error: null }) });
      query.then = (resolve) => resolve({ data: name === "inspections" ? [saved] : [row({ id: "a" })], error: null });
      return query;
    },
    realtime: { setAuth: async () => {} },
    removeChannel: () => { listeners.removed = true; },
    channel: () => ({
      on(type, _, listener) { listeners[type] = listener; return this; },
      subscribe(listener) { listeners.status = listener; return this; },
    }),
  });
  const seen = [], states = [];
  const stop = followTelemetry(client, "owner-a", { onRows: (rows, live) => seen.push([rows.map(({ asset_code: code }) => code), live]), onState: (state) => states.push(state) });
  await new Promise(setImmediate);
  const catchUp = [["TK-310", "TK-310"], false];
  const system = (status) => listeners.system({ extension: "postgres_changes", status, message: status });
  await listeners.status("SUBSCRIBED");
  assert.deepEqual([seen, states], [[catchUp], []]);
  await system("ok");
  assert.deepEqual([seen, states], [[catchUp, catchUp], ["live"]]);
  await listeners.postgres_changes({ new: { id: "typed", received_at: null } });
  await listeners.postgres_changes({ new: { id: "a", received_at: "2026-12-20T08:00:00Z" } });
  context.mock.timers.tick(5000);
  await new Promise(setImmediate);
  assert.deepEqual(seen.slice(2), [[["TK-310"], true], [catchUp[0], true]]);
  await listeners.status("CHANNEL_ERROR");
  await system("ok");
  await system("error");
  assert.deepEqual(states, ["live", "failed", "live", "failed"]);
  stop();
  const count = seen.length;
  await listeners.postgres_changes({ new: { id: "a", received_at: "2026-12-20T08:00:00Z" } });
  context.mock.timers.tick(5000);
  assert.equal(seen.length, count);
  assert.ok(listeners.removed);
});

test("the WhatsApp order states the governing course and its figures in both languages", () => {
  const assessment = assessAsset(createAssets().find(({ tag }) => tag === "TK-310"), 3);
  const { governing } = assessment;
  for (const language of ["ar", "en"]) {
    setLanguage(language);
    const text = dispatchMessage(assessment);
    for (const part of ["TK-310", `${governing.index + 1}`, governing.reading.thickness.toFixed(1), governing.rate.toFixed(3), governing.rul.toFixed(1), "API 653"]) {
      assert.ok(text.includes(part), `${language}: ${part}`);
    }
    assert.match(text, /24\.\d{6},56\.\d{6}/);
    const link = new URL(whatsAppLink(assessment));
    assert.equal(link.origin, "https://wa.me");
    assert.equal(link.searchParams.get("text"), text);
  }
  const assets = createAssets();
  applyInspections(assets, [receiveSimulated(packet({ thickness_mm: 14.5 }), assets).update]);
  assert.match(dispatchMessage(assessAsset(assets.find(({ tag }) => tag === "TK-610"), 3)), /simulated, not a real measurement/);
  setLanguage("ar");
});
