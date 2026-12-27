// Field readings: validation, the queue kept on the device, CSV export, and delivery to a sync server. No DOM.
import { assessAsset, isCalendarDate, maximumThickness } from "./engineering.js";
import { INSPECTION_DATES } from "./plant.js";

const STORAGE_KEY = "rasd-field-readings";
const SYNC_TIMEOUT_MS = 15 * 1000;
const CAMPAIGN_YEAR = INSPECTION_DATES[0].slice(0, 4);
export const METHODS = ["UT", "UT scan", "PAUT", "IR + UT"];

/** Today in Oman as YYYY-MM-DD. */
export const today = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Muscat" });

/** Timeline position of a reading. After the campaign year it updates the last quarter, which holds the current state. */
export const quarterOf = (date) =>
  (date.slice(0, 4) > CAMPAIGN_YEAR ? 3 : Math.ceil(Number(date.slice(5, 7)) / 3) - 1);

/** Reads "9.4", "9,4" and "٩٫٤"; anything else is NaN. */
export function parseThickness(text) {
  const latin = text.trim().replace(/[٠-٩]/g, (digit) => digit.charCodeAt(0) - 0x660).replace(/[٫,]/, ".");
  return /^\d+(\.\d+)?$/.test(latin) ? Number(latin) : NaN;
}

/** Returns null for a valid reading, or the interface text key and parameters of the first problem. */
export function findProblem({ point, thickness, date }, asset, now = today()) {
  const maximum = maximumThickness(asset.points[point].nominal);
  if (!(thickness > 0 && thickness <= maximum)) return { key: "field.badThickness", params: { max: maximum.toFixed(1) } };
  if (!isCalendarDate(date) || date < `${CAMPAIGN_YEAR}-01-01` || date > now) return { key: "field.badDate", params: { year: CAMPAIGN_YEAR } };
  return null;
}

export function createRecord({ assetId, point, thickness, method, date, cui }) {
  // crypto.randomUUID is missing on plain HTTP, where the form still has to work.
  const random = [...crypto.getRandomValues(new Uint8Array(8))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const createdAt = Date.now();
  return { id: `${createdAt.toString(36)}-${random}`, assetId, point, reading: { thickness, date, method, cui }, createdAt, syncedAt: null };
}

/** The assessment after saving this reading; the asset itself is not changed. A newer reading on record still governs. */
export function assessWith(asset, { point, thickness, date, method, cui }) {
  const quarter = quarterOf(date);
  const points = asset.points.map((item, index) => (index === point && date >= item.readings[quarter].date
    ? { ...item, readings: item.readings.with(quarter, { thickness, date, method, cui }) }
    : item));
  return assessAsset({ ...asset, points }, quarter).points[point];
}

const sameMeasurement = (a, b) => a.assetId === b.assetId && a.point === b.point && a.reading.date === b.reading.date;

/** Queue in `localStorage`. Every call reads storage again, so two open tabs do not overwrite each other. */
export function createQueue(getStorage) {
  const all = () => {
    let text = null;
    try {
      text = getStorage().getItem(STORAGE_KEY);
      return text ? JSON.parse(text) : [];
    } catch (error) {
      console.error("The field readings could not be read.", error);
      if (text) getStorage().setItem(`${STORAGE_KEY}-damaged`, text);
      return [];
    }
  };
  const write = (records) => getStorage().setItem(STORAGE_KEY, JSON.stringify(records));
  return {
    key: STORAGE_KEY,
    all,
    /** Throws when the device refuses to store it. A second reading of the same spot and day corrects the first. */
    add(record) {
      const others = all().filter((item) => !sameMeasurement(item, record));
      write([...others, record]);
    },
    remove: (id) => write(all().filter((item) => item.id !== id)),
    markSynced: (id) => write(all().map((item) => (item.id === id ? { ...item, syncedAt: Date.now() } : item))),
  };
}

const findAsset = (assets, record) => assets.find((asset) => asset.id === record.assetId && asset.points[record.point]);

/** Queue records as updates for `applyInspections`. Records of assets that no longer exist stay stored but are skipped. */
export const toUpdates = (records, assets) => records.filter((record) => findAsset(assets, record)).map((record) => (
  { assetId: record.assetId, point: record.point, quarter: quarterOf(record.reading.date), reading: record.reading, at: record.createdAt }));

/** Sorted so that the newest inspection is applied last and governs. */
export const oldestFirst = (updates) =>
  [...updates].sort((a, b) => a.reading.date.localeCompare(b.reading.date) || a.at - b.at);

const toRow = (record, asset) => ({
  asset_id: asset.tag, course: record.point + 1, quarter: `Q${quarterOf(record.reading.date) + 1}`, thickness_mm: record.reading.thickness,
  inspection_type: record.reading.method, date: record.reading.date, cui_detected: record.reading.cui,
});

/** The same columns that the CSV importer reads. */
export function toCsv(records, assets) {
  const rows = records.flatMap((record) => {
    const asset = findAsset(assets, record);
    return asset ? [toRow(record, asset)] : [];
  });
  return `${[Object.keys(rows[0] ?? {}), ...rows.map(Object.values)].map((cells) => cells.join(",")).join("\n")}\n`;
}

/**
 * Sends each waiting record in its own POST. A record counts as delivered only when the server repeats its `id`,
 * so a Wi-Fi login page that answers 200 cannot make a reading look delivered.
 */
export async function syncQueue({ queue, assets, endpoint }) {
  for (const record of queue.all().filter((item) => !item.syncedAt)) {
    const asset = findAsset(assets, record);
    if (!asset) continue;
    let response;
    try {
      response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
        body: JSON.stringify({ id: record.id, recorded_at: new Date(record.createdAt).toISOString(), ...toRow(record, asset) }),
      });
    } catch (error) {
      console.error("The sync server could not be reached.", error);
      return;
    }
    const receipt = response.ok ? await response.json().catch(() => null) : null;
    if (receipt?.id === record.id) queue.markSynced(record.id);
    else console.error(`The sync server did not accept reading ${record.id} (HTTP ${response.status}).`);
  }
}
