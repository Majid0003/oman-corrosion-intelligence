// Telemetry gateway: receives thickness readings from magnetic crawlers, UT gauges and corrosion sensors, saves them
// in `inspections`, and answers with the updated remaining life.
//
// POST /functions/v1/ingest-telemetry
//   x-api-key: rasd_…            a device key issued in the interface (Data > device keys)
//   {
//     "asset_id": "TK-610",      asset code
//     "course_number": 1,        shell course from the bottom, or CML of a pipe
//     "thickness_mm": 17.9,
//     "cui_detected": false,     moisture under insulation
//     "device_id": "crawler-07",
//     "device_type": "magnetic_crawler" | "ut_gauge" | "corrosion_sensor",
//     "measured_at": "2026-12-27T14:05:00+04:00",              optional, now by default
//     "reading_id": "7d0f6a0e-3a52-4c55-9d0c-0f5f3f1b9a11"     optional; send the same one when retrying
//   }
// Answers: 201 saved, 200 already saved, 400, 401, 405, 409, 413, 422 with the offending field, 503 try again.
//
// Deploy from the repository root: npx supabase functions deploy ingest-telemetry
import { createClient } from "npm:@supabase/supabase-js@2.121.0";
import { handle } from "./handler.ts";

/** Projects with the new API keys receive a dictionary; older ones receive the service role key. */
function secretKey(): string {
  const keys = Deno.env.get("SUPABASE_SECRET_KEYS");
  return (keys && JSON.parse(keys).default) || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
}

// This key bypasses row-level security and never leaves the function; handler.ts names the owner in every query.
const database = createClient(Deno.env.get("SUPABASE_URL")!, secretKey(), {
  auth: { persistSession: false, autoRefreshToken: false },
});

Deno.serve((request) => handle(request, database));
