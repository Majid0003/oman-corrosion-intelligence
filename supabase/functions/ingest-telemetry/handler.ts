// Request handling for the telemetry gateway, kept apart from index.ts so it can be tested with a fake database.
// The engineering rules come from the interface's own modules: a formula is never written twice.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.121.0";
import { hashKey, isDeviceKey, registerAssets, registerSite, take } from "../../../js/cloud.js";
import { createId } from "../../../js/field.js";
import { createAssets } from "../../../js/plant.js";
import { PacketError, assessUpdate, packetUpdate, readPacket, rowUpdate } from "../../../js/telemetry.js";

const MAX_BODY_BYTES = 4096;

class Refusal extends Error {
  status: number;
  code: string;
  field: string | null;

  constructor(status: number, code: string, message: string, field: string | null = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.field = field;
  }
}

const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });

/** The account that issued the key. The same answer covers a missing, malformed, unknown or revoked key. */
async function authorize(request: Request, database: SupabaseClient): Promise<string> {
  const key = request.headers.get("x-api-key");
  const device = isDeviceKey(key)
    ? take(await database.from("device_keys").select("owner_id").eq("key_hash", await hashKey(key)).maybeSingle())
    : null;
  if (!device) throw new Refusal(401, "unauthorized", "Send a valid device key in the x-api-key header.");
  return device.owner_id;
}

async function readBody(request: Request): Promise<unknown> {
  const tooLarge = new Refusal(413, "too_large", `The body is limited to ${MAX_BODY_BYTES} bytes.`);
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) throw tooLarge;
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length > MAX_BODY_BYTES) throw tooLarge;
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Refusal(400, "invalid_json", "The body is not valid JSON.");
  }
}

async function ingest(request: Request, database: SupabaseClient, now: number) {
  const ownerId = await authorize(request, database);
  const { asset, reading, deviceId, id } = readPacket(await readBody(request), createAssets(), now);

  const facilityId = await registerSite(database, ownerId);
  const assetId = (await registerAssets(database, ownerId, facilityId, [asset])).get(asset.tag);
  const course = reading.point + 1;
  // Read before the insert: once a reading is saved, nothing is left that could fail and make the device send it again.
  const history = take(await database.from("latest_readings").select("*").eq("asset_id", assetId).eq("course_number", course));

  const row = {
    id: id ?? createId(), owner_id: ownerId, facility_id: facilityId, asset_id: assetId, course_number: course,
    measured_thickness: reading.thickness, inspection_type: reading.method, has_cui: reading.cui, inspected_at: reading.date,
    synced_from_offline: false, device_id: deviceId, received_at: new Date(now).toISOString(),
  };
  const inserted = take(await database.from("inspections").upsert(row, { onConflict: "id", ignoreDuplicates: true }).select("id"));
  const duplicate = inserted.length === 0;
  let saved = row;
  if (duplicate) {
    saved = take(await database.from("inspections").select("*").eq("id", row.id).eq("owner_id", ownerId).maybeSingle());
    const same = saved && saved.asset_id === assetId && saved.course_number === course && saved.has_cui === reading.cui
      && Number(saved.measured_thickness) === reading.thickness && saved.device_id === deviceId;
    if (!same) throw new Refusal(409, "id_in_use", "This reading_id belongs to a different reading.", "reading_id");
  }

  const update = duplicate ? rowUpdate(saved, asset) : packetUpdate(reading, now);
  const { point, governs } = assessUpdate(asset, history.map((item: unknown) => rowUpdate(item, asset)), update);
  const round = (value: number, digits: number) => Number(value.toFixed(digits));
  return reply(duplicate ? 200 : 201, {
    ok: true,
    duplicate,
    reading: {
      id: saved.id, asset_id: asset.tag, course_number: course, thickness_mm: reading.thickness, cui_detected: reading.cui,
      inspection_type: reading.method, inspected_on: saved.inspected_at, device_id: deviceId, received_at: new Date(saved.received_at).toISOString(),
    },
    assessment: {
      standard: asset.kind === "tank" ? "API 653" : "API 570",
      // False when a newer inspection of this spot is already on record; the figures then describe that one.
      based_on_this_reading: governs,
      thickness_mm: point.reading.thickness,
      nominal_thickness_mm: point.nominal,
      t_min_mm: round(point.minimum, 2),
      corrosion_rate_mm_per_year: round(point.rate, 4),
      // Null when no metal loss has been measured, so no end of life can be projected.
      rul_years: Number.isFinite(point.rul) ? round(point.rul, 2) : null,
      status: point.status,
      cui_warning: point.reading.cui,
      next_inspection: point.nextInspection,
    },
  });
}

export async function handle(request: Request, database: SupabaseClient, now = Date.now()): Promise<Response> {
  if (request.method !== "POST") {
    return reply(405, { ok: false, error: { code: "method_not_allowed", message: "Use POST.", field: null } }, { Allow: "POST" });
  }
  try {
    return await ingest(request, database, now);
  } catch (error) {
    const refusal = error instanceof PacketError ? new Refusal(422, "invalid_reading", error.message, error.field) : error;
    if (refusal instanceof Refusal) {
      const { status, code, message, field } = refusal;
      return reply(status, { ok: false, error: { code, message, field } });
    }
    // Database details stay in the function log.
    console.error("The reading could not be saved.", error);
    return reply(503, { ok: false, error: { code: "unavailable", message: "The reading was not saved. Send it again shortly.", field: null } }, { "Retry-After": "30" });
  }
}
