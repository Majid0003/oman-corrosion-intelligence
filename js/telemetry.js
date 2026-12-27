// Telemetry packets from crawlers, UT gauges and sensors. The Edge Function `ingest-telemetry` runs this same file,
// so a packet is judged identically in the cloud and in the interface. No DOM, no network.
import { assessAsset } from "./engineering.js";
import { UUID, createId, dayInOman, findProblem, oldestFirst, quarterOf } from "./field.js";
import { applyInspections } from "./plant.js";

/** Accepted device types and the inspection type that each one records. */
export const DEVICE_TYPES = { magnetic_crawler: "UT scan", ut_gauge: "UT", corrosion_sensor: "UT" };
const DEVICE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,39}$/;
const MOMENT = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const CLOCK_SKEW_MS = 5 * 60 * 1000;
const LOG_SIZE = 30;

/** A packet that cannot be recorded. `field` names the offending property for the device's operator. */
export class PacketError extends Error {
  constructor(field, message) {
    super(message);
    this.field = field;
  }
}

/** Validates the JSON body of a webhook request, and returns the asset and the reading it describes. */
export function readPacket(body, assets, now = Date.now()) {
  const need = (valid, field, message) => { if (!valid) throw new PacketError(field, message); };
  need(body !== null && typeof body === "object" && !Array.isArray(body), null, "The body must be a JSON object.");

  const code = typeof body.asset_id === "string" ? body.asset_id.trim().toUpperCase() : "";
  const asset = assets.find((item) => item.tag === code);
  need(asset, "asset_id", "Unknown asset code. Example: \"TK-610\".");
  const count = asset.points.length;
  need(Number.isInteger(body.course_number) && body.course_number >= 1 && body.course_number <= count, "course_number",
    `${asset.tag} has ${asset.kind === "tank" ? "shell courses" : "CMLs"} 1 to ${count}.`);
  need(typeof body.cui_detected === "boolean", "cui_detected", "Must be true or false.");
  need(asset.insulated || !body.cui_detected, "cui_detected", `${asset.tag} is not insulated, so it cannot have moisture under insulation.`);
  need(typeof body.device_id === "string" && DEVICE_ID.test(body.device_id), "device_id",
    "Use 1 to 40 letters, digits, dots, colons, dashes or underscores.");
  need(typeof body.device_type === "string" && Object.hasOwn(DEVICE_TYPES, body.device_type), "device_type", `Must be one of: ${Object.keys(DEVICE_TYPES).join(", ")}.`);
  need(body.reading_id === undefined || UUID.test(body.reading_id), "reading_id", "Must be a lowercase UUID.");

  let measuredAt = now;
  if (body.measured_at !== undefined) {
    const [, day] = (typeof body.measured_at === "string" && MOMENT.exec(body.measured_at)) || [];
    measuredAt = Date.parse(day ? body.measured_at : NaN);
    // Date.parse rolls 30 February over to March.
    need(!Number.isNaN(measuredAt) && new Date(`${day}T00:00:00Z`).toISOString().startsWith(day), "measured_at",
      "Must be an ISO 8601 time with an offset, such as 2026-12-27T14:05:00+04:00.");
    need(measuredAt <= now + CLOCK_SKEW_MS, "measured_at", "The time is in the future. Check the device clock.");
  }
  const reading = {
    assetId: asset.id, point: body.course_number - 1, thickness: body.thickness_mm, method: DEVICE_TYPES[body.device_type],
    date: dayInOman(Math.min(measuredAt, now)), cui: body.cui_detected,
  };
  const problem = findProblem({ ...reading, thickness: typeof reading.thickness === "number" ? reading.thickness : NaN }, asset, dayInOman(now));
  need(problem?.key !== "field.badThickness", "thickness_mm", `Must be a number above 0 and at most ${problem?.params.max} mm at this location.`);
  need(!problem, "measured_at", `Readings are accepted from the start of ${problem?.params.year}.`);
  return { asset, reading, deviceId: body.device_id, id: body.reading_id ?? null };
}

/**
 * A reading as an update for `applyInspections`. A device that finds no moisture leaves `cui` open (null), so a CUI finding
 * on record stands until a person clears it.
 */
const toUpdate = ({ assetId, point, thickness, method, date, cui }, byDevice, at) => (
  { assetId, point, quarter: quarterOf(date), reading: { thickness, date, method, cui: byDevice && !cui ? null : cui }, at });

export const packetUpdate = (reading, receivedAt) => toUpdate(reading, true, receivedAt);

/** An `inspections` row as an update. */
export const rowUpdate = (row, asset) => toUpdate({
  assetId: asset.id, point: row.course_number - 1, thickness: Number(row.measured_thickness), method: row.inspection_type,
  date: row.inspected_at, cui: row.has_cui,
}, Boolean(row.received_at), row.received_at ? Date.parse(row.received_at) : 0);

/** The spot's assessment once `update` has joined its history, and whether the reading is the one now in force. */
export function assessUpdate(asset, history, update) {
  const copy = structuredClone(asset);
  applyInspections([copy], oldestFirst([...history, update]));
  const point = assessAsset(copy, update.quarter).points[update.point];
  return { point, governs: point.reading.date === update.reading.date && point.reading.thickness === update.reading.thickness };
}

/** Remaining life by one packet alone, whatever else is on record. */
export function packetLife(asset, { point, quarter, reading }) {
  const points = asset.points.map((item, index) => (index === point ? { ...item, readings: item.readings.with(quarter, reading) } : item));
  return assessAsset({ ...asset, points }, quarter).points[point].rul;
}

/** The packet kept by the interface, from a cloud row. Null when the plant no longer has that asset or course. */
export function packetFromRow(row, assets) {
  const asset = assets.find((item) => item.tag === row.asset_code && item.points[row.course_number - 1]);
  return asset ? { id: row.id, update: rowUpdate(row, asset), deviceId: row.device_id, receivedAt: Date.parse(row.received_at), simulated: false } : null;
}

/**
 * Oldest first: the newest packets for the log, and those that still decide a spot's state. A simulated packet never
 * pushes out a real one, which decides again once the simulation is removed.
 */
export function keepPackets(packets) {
  const sorted = [...packets].sort((a, b) => a.receivedAt - b.receivedAt);
  const deciding = new Map();
  for (const packet of sorted) {
    const { assetId, point, quarter, reading } = packet.update;
    const spot = [assetId, point, quarter, reading.cui, packet.simulated].join();
    if (!(deciding.get(spot)?.update.reading.date > reading.date)) deciding.set(spot, packet);
  }
  const kept = new Set([...deciding.values(), ...sorted.slice(-LOG_SIZE)]);
  return sorted.filter((packet) => kept.has(packet));
}

export const recentPackets = (packets) => packets.slice(-LOG_SIZE).reverse();

/** A made-up packet from a crawler on another tank, in the webhook's own format. `random` returns 0 to 1. */
export function simulatePacket(assessments, exceptId, random = Math.random) {
  const pick = (items) => items[Math.floor(random() * items.length)];
  const { asset, points } = pick(assessments.filter((item) => item.asset.kind === "tank" && item.asset.id !== exceptId));
  const point = pick(points);
  const thickness = Math.max(point.minimum * 0.97, point.reading.thickness - 0.2 - random() * 1.2);
  return {
    asset_id: asset.tag, course_number: point.index + 1, thickness_mm: Number(thickness.toFixed(2)),
    // Never a moisture finding: it would tick the CUI box of the field form, and could then be saved as a real one.
    cui_detected: false, device_id: "SIM-CRAWLER-01", device_type: "magnetic_crawler",
    measured_at: new Date().toISOString(), reading_id: createId(),
  };
}

/** Passes a made-up packet through the webhook's checks, and marks its reading so that no screen presents it as real. */
export function receiveSimulated(body, assets, receivedAt = Date.now()) {
  const { id, reading, deviceId } = readPacket(body, assets, receivedAt);
  const update = packetUpdate(reading, receivedAt);
  update.reading.simulated = true;
  return { id, update, deviceId, receivedAt, simulated: true };
}
