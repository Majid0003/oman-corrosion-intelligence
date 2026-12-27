// Field readings: validation, the queue kept on the device, and CSV export. No DOM.
import { assessAsset, isCalendarDate, maximumThickness } from "./engineering.js";
import { INSPECTION_DATES } from "./plant.js";

const STORAGE_KEY = "rasd-field-readings";
const CAMPAIGN_YEAR = INSPECTION_DATES[0].slice(0, 4);
export const METHODS = ["UT", "UT scan", "PAUT", "IR + UT"];

/** Calendar day in Oman as YYYY-MM-DD. */
export const dayInOman = (moment) => new Date(moment).toLocaleDateString("sv-SE", { timeZone: "Asia/Muscat" });
export const today = () => dayInOman(Date.now());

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

export const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** A version 4 UUID. crypto.randomUUID is missing on plain HTTP, where the form still has to work. */
export function createId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
}

/** `ownerId` is the account the reading belongs to, or null for a guest. */
export const createRecord = ({ assetId, point, thickness, method, date, cui }, { ownerId = null, offline = false } = {}) => (
  { id: createId(), ownerId, offline, assetId, point, reading: { thickness, date, method, cui }, createdAt: Date.now(), syncedAt: null });

/** The assessment after saving this reading; the asset itself is not changed. A newer reading on record still governs. */
export function assessWith(asset, { point, thickness, date, method, cui }) {
  const quarter = quarterOf(date);
  const points = asset.points.map((item, index) => (index === point && date >= item.readings[quarter].date
    ? { ...item, readings: item.readings.with(quarter, { thickness, date, method, cui }) }
    : item));
  return assessAsset({ ...asset, points }, quarter).points[point];
}

const ownerOf = (record) => record.ownerId ?? null;
const sameMeasurement = (a, b) =>
  ownerOf(a) === ownerOf(b) && a.assetId === b.assetId && a.point === b.point && a.reading.date === b.reading.date;

/** A second reading of the same spot and day corrects the first and keeps its id, so the cloud row is corrected too. */
function put(records, record) {
  const corrected = records.find((item) => sameMeasurement(item, record));
  return [...records.filter((item) => item !== corrected), corrected ? { ...record, id: corrected.id } : record];
}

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
  // A correction keeps the id, so the time tells the two versions apart.
  const isVersion = (record) => (item) => item.id === record.id && item.createdAt === record.createdAt;
  return {
    key: STORAGE_KEY,
    all,
    /** The readings of one account, or of the guest when `ownerId` is null. */
    of: (ownerId) => all().filter((item) => ownerOf(item) === ownerId),
    has: (record) => all().some(isVersion(record)),
    /** Throws when the device refuses to store it. */
    add: (record) => write(put(all(), record)),
    /** Gives the guest's readings to an account. Ids from before the cloud link are replaced, because the cloud needs UUIDs. */
    claim(ownerId) {
      const records = all();
      const guest = records.filter((item) => ownerOf(item) === null);
      if (!guest.length) return;
      write(guest.reduce((kept, item) => put(kept, { ...item, ownerId, id: UUID.test(item.id) ? item.id : createId() }),
        records.filter((item) => ownerOf(item) !== null)));
    },
    remove: (id) => write(all().filter((item) => item.id !== id)),
    markSynced: (record) => write(all().map((item) => (isVersion(record)(item) ? { ...item, syncedAt: Date.now() } : item))),
  };
}

export const findAsset = (assets, record) => assets.find((asset) => asset.id === record.assetId && asset.points[record.point]);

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
