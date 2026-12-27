// Supabase link: the account and delivery of field readings to the tenant's own rows. No DOM.
import { pointMinimum } from "./engineering.js";
import { createId, findAsset } from "./field.js";
import { HOME_REGION, REGIONS } from "./plant.js";

// Both values are public. Access is decided by row-level security in supabase/schema.sql; never put a secret key here.
const SUPABASE_URL = "https://esgyuwrtnwlqaciaxqis.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_HeDbHqhqxADHmyQpRCdEgQ_4xmlIX0j";
const AUTH_KEY = "rasd-auth";
const REQUEST_TIMEOUT_MS = 15 * 1000;
/** Address that robots and sensors send their readings to. */
export const WEBHOOK_URL = `${SUPABASE_URL}/functions/v1/ingest-telemetry`;

/** The Supabase client, or null when its library could not be loaded. */
export const connectCloud = (library) => library?.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  // PKCE: a link carrying someone else's session cannot sign this device in to their account.
  auth: { storageKey: AUTH_KEY, flowType: "pkce" },
  global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }) },
}) ?? null;

/**
 * The signed-in account, read from the saved session. Without a connection the library reports an expired session
 * as signed out although it keeps it, and an inspector in the field must not lose the account.
 */
export function savedAccount(getStorage) {
  try {
    const user = JSON.parse(getStorage().getItem(AUTH_KEY))?.user;
    return user ? { id: user.id, email: user.email } : null;
  } catch {
    return null;
  }
}

export const forgetAccount = (getStorage) => getStorage().removeItem(AUTH_KEY);

const AUTH_PROBLEMS = {
  invalid_credentials: "credentials", email_not_confirmed: "unconfirmed", user_already_exists: "exists", email_exists: "exists",
  weak_password: "weak", email_address_invalid: "email", validation_failed: "email", signup_disabled: "closed",
  over_email_send_rate_limit: "rate", over_request_rate_limit: "rate",
};

/** Interface text key for an authentication error. */
export const authProblem = (error) =>
  `auth.error.${error.name === "AuthRetryableFetchError" ? "network" : AUTH_PROBLEMS[error.code] ?? "other"}`;

export function take({ data, error, status }) {
  if (error) throw Object.assign(new Error(error.message), { code: error.code, status });
  return data;
}

/** Creates the row unless the account already has it. */
const ensure = async (client, table, rows, onConflict) =>
  take(await client.from(table).upsert(rows, { onConflict, ignoreDuplicates: true }));

export async function registerSite(client, ownerId) {
  const { name, coordinates: [lng, lat] } = REGIONS.find(({ id }) => id === HOME_REGION);
  await ensure(client, "facilities", { owner_id: ownerId, name: name.ar, region: HOME_REGION, lat, lng }, "owner_id,name");
  // The telemetry gateway calls this with a key that bypasses row-level security, so the owner is always named.
  return take(await client.from("facilities").select("id").eq("owner_id", ownerId).eq("name", name.ar).single()).id;
}

/** Registers the assets that have readings, and returns their cloud ids by tag. */
export async function registerAssets(client, ownerId, facilityId, assets) {
  await ensure(client, "assets", assets.map((asset) => ({
    owner_id: ownerId, facility_id: facilityId, code: asset.tag, name: asset.name.ar, asset_type: asset.kind,
    nominal_thickness: asset.points[0].nominal, t_min: Number(pointMinimum(asset, 0).toFixed(2)), courses_count: asset.points.length,
  })), "facility_id,code");
  const rows = take(await client.from("assets").select("id, code").eq("facility_id", facilityId).in("code", assets.map(({ tag }) => tag)));
  return new Map(rows.map(({ code, id }) => [code, id]));
}

/** Sends the waiting readings one by one, and returns how many the cloud refused. */
async function deliver(client, queue, ownerId, waiting, assets) {
  const assetOf = new Map(waiting.map((record) => [record.id, findAsset(assets, record)]));
  const facilityId = await registerSite(client, ownerId);
  const assetIds = await registerAssets(client, ownerId, facilityId, [...new Set(assetOf.values())]);
  let refused = 0;
  for (const record of waiting) {
    // The inspector may have deleted or corrected it since the sync began.
    if (!queue.has(record)) continue;
    const { thickness, method, cui, date } = record.reading;
    try {
      const saved = take(await client.from("inspections").upsert({
        id: record.id, owner_id: ownerId, facility_id: facilityId, asset_id: assetIds.get(assetOf.get(record.id).tag),
        course_number: record.point + 1, measured_thickness: thickness, inspection_type: method, has_cui: cui,
        inspected_at: date, synced_from_offline: record.offline ?? true,
      }).select("id").single());
      if (saved.id !== record.id) throw new Error(`The cloud did not confirm reading ${record.id}.`);
      queue.markSynced(record);
    } catch (error) {
      // One refused reading must not hold back the rest. Without a connection or a valid session none can pass.
      if (!(error.status >= 400 && error.status < 500) || error.status === 401) throw error;
      console.error(`The cloud refused reading ${record.id}.`, error);
      refused += 1;
    }
  }
  return refused;
}

/**
 * Delivers the account's waiting readings. Returns "synced" only after the cloud has answered for this account,
 * "setup" when the tables are missing, and "failed" otherwise. A reading counts as delivered only when its `id` comes back.
 */
export async function syncReadings({ client, queue, assets, ownerId }) {
  try {
    take(await client.from("facilities").select("id").limit(1));
    const waiting = queue.of(ownerId).filter((record) => !record.syncedAt && findAsset(assets, record));
    return waiting.length && await deliver(client, queue, ownerId, waiting, assets) ? "failed" : "synced";
  } catch (error) {
    console.error("The readings could not be synced.", error);
    return isMissing(error) ? "setup" : "failed";
  }
}

// ---------------------------------------------------------------- Telemetry gateway

const hex = (bytes) => [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

export const isDeviceKey = (key) => /^rasd_[0-9a-f]{64}$/.test(key ?? "");
export const hashKey = async (key) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)));

export const listDeviceKeys = async (client, ownerId) =>
  take(await client.from("device_keys").select("id, name, created_at").eq("owner_id", ownerId).order("created_at"));

/** Issues a key and returns it. The cloud receives only its hash, so this is the one time it can be read. */
export async function createDeviceKey(client, ownerId, name) {
  const key = `rasd_${hex(crypto.getRandomValues(new Uint8Array(32)))}`;
  take(await client.from("device_keys").insert({ owner_id: ownerId, name, key_hash: await hashKey(key) }));
  return key;
}

export const revokeDeviceKey = async (client, id) => take(await client.from("device_keys").delete().eq("id", id));

const ROW = "id, course_number, measured_thickness, inspection_type, has_cui, inspected_at, device_id, received_at";
const LOG_ROWS = 30;
const RECHECK_MS = 5 * 1000;
const isMissing = ({ code }) => ["PGRST205", "42P01", "42703"].includes(code);

/** The readings that decide the plant's state, and the newest ones for the log. They can overlap. */
async function loadTelemetry(client, ownerId) {
  const [deciding, log] = await Promise.all([
    client.from("latest_readings").select(`${ROW}, asset_code`).eq("owner_id", ownerId).not("received_at", "is", null)
      .order("inspected_at", { ascending: false }),
    client.from("inspections").select(`${ROW}, assets(code)`).eq("owner_id", ownerId).not("received_at", "is", null)
      .order("received_at", { ascending: false }).limit(LOG_ROWS),
  ]);
  return [...take(deciding), ...take(log).map(withCode)];
}

const withCode = ({ assets, ...row }) => ({ ...row, asset_code: assets.code });

/**
 * Follows the account's telemetry until the returned function is called. `onRows(rows, live)` gets the saved readings first
 * and again after every reconnection, so nothing sent during an outage is missed. `onState` gets "live", "failed" or
 * "setup" when supabase/telemetry.sql has not been run.
 */
export function followTelemetry(client, ownerId, { onRows, onState }) {
  let active = true, channel = null, recheck = null;
  const deliver = (rows, live) => { if (active) onRows(rows, live); };
  const setState = (state) => { if (active) onState(state); };
  const report = (error) => {
    console.error("The telemetry could not be read.", error);
    setState(isMissing(error) ? "setup" : "failed");
  };
  const load = async (state, live = false) => {
    if (!active) return;
    try {
      deliver(await loadTelemetry(client, ownerId), live);
      if (state) setState(state);
    } catch (error) {
      report(error);
    }
  };
  // A new topic each time: the client hands back the old channel while it is still closing.
  // The channel must join with the account's token, or row-level security hides every reading from it.
  client.realtime.setAuth().catch(report).then(() => {
    if (!active) return;
    channel = client.channel(`telemetry-${createId()}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "inspections", filter: `owner_id=eq.${ownerId}` }, async ({ new: row }) => {
        if (!row.received_at) return;
        try {
          deliver([withCode(take(await client.from("inspections").select(`${ROW}, assets(code)`).eq("id", row.id).single()))], true);
        } catch (error) {
          report(error);
        }
      })
      // SUBSCRIBED only means the channel was joined. The database stream starts later and is announced here, and readings
      // saved before that are not sent, so they are read again now and once more shortly after.
      // Anything new in that last read has just arrived.
      .on("system", {}, ({ extension, status, message }) => {
        if (extension !== "postgres_changes") return;
        clearTimeout(recheck);
        if (status !== "ok") return report(new Error(message));
        recheck = setTimeout(load, RECHECK_MS, null, true);
        return load("live");
      })
      .subscribe((status) => {
        if (status === "CLOSED") return;
        if (status !== "SUBSCRIBED") setState("failed");
        return load();
      });
  });
  return () => {
    active = false;
    clearTimeout(recheck);
    if (channel) client.removeChannel(channel);
  };
}
