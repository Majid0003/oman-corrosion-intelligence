// Digital integrity passport: the readings of one asset, or of the plant, sealed with SHA-256.
// The fingerprint is not a digital signature: edited values can be sealed again, so it only reveals a change when it is
// compared with the issuer's own copy.
import { corrosionRate, readInspections, remainingLife } from "./engineering.js";
import { INSPECTION_DATES, SAMPLE_CSV, createAssets } from "./plant.js";

const FORMAT = "RASD1";
export const FACILITY = "SOHAR-PORT";
const YEAR_MS = 365.2425 * 86_400_000;
const STATUS_LETTERS = { healthy: "H", watch: "W", critical: "C" };
const SOURCE_LETTERS = { demo: "D", simulated: "S", entered: "M" };
const nameOf = (letters, letter) => Object.keys(letters).find((name) => letters[name] === letter);

const compactDate = (date) => date.replaceAll("-", "");
const isoDate = (text) => `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`;
const compactTime = (time) => time.replace(/[-:]/g, "");
const isoTime = (text) => text.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)\+(\d\d)(\d\d)$/, "$1-$2-$3T$4:$5:$6+$7:$8");
const decimals = (value, digits) => String(Number(value.toFixed(digits)));

const keyOf = (assetId, point, { date, thickness }) => `${assetId}:${point}:${date}:${thickness}`;
let demoKeys = null;
/** The demonstration plant and the sample CSV carry no mark of their own, so their readings are recognised by value. */
function sourceOf(asset, { index, reading }) {
  if (reading.simulated) return "simulated";
  demoKeys ??= new Set([
    ...createAssets().flatMap((item) => item.points.flatMap((point, i) => point.readings.map((entry) => keyOf(item.id, i, entry)))),
    ...readInspections(SAMPLE_CSV, createAssets(), INSPECTION_DATES).map((item) => keyOf(item.assetId, item.point, item.reading)),
  ]);
  return demoKeys.has(keyOf(asset.id, index, reading)) ? "demo" : "entered";
}

/** `/` separates rows and `:` fields: both fit the compact QR alphabet and survive in a link. */
function rowOf(asset, point) {
  return [
    asset.tag, point.index + 1, compactDate(asset.installed), decimals(point.nominal, 3), decimals(point.reading.thickness, 3),
    decimals(point.minimum, 3), decimals(point.rate, 4), Number.isFinite(point.rul) ? decimals(point.rul, 2) : "INF",
    compactDate(point.reading.date), point.reading.cui ? 1 : 0, SOURCE_LETTERS[sourceOf(asset, point)], STATUS_LETTERS[point.status],
  ].join(":");
}

export async function sha256(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
}

/**
 * One assessment gives the passport of that asset with every point; the whole list gives the plant passport with the
 * governing point of each asset. `issuedAt` is a Muscat time such as `2026-12-27T21:00:00+04:00`.
 */
export async function issuePassport(assessments, issuedAt, { facility = false } = {}) {
  const rows = facility
    ? assessments.map(({ asset, governing }) => rowOf(asset, governing))
    : assessments[0].points.map((point) => rowOf(assessments[0].asset, point));
  const subject = facility ? FACILITY : assessments[0].asset.tag;
  const text = [FORMAT, facility ? "F" : "A", subject, compactTime(issuedAt), ...rows].join("/");
  return readPassport(`${text}/${await sha256(text)}`);
}

const HEADER = /^RASD1\/([AF])\/([A-Z0-9-]+)\/(\d{8}T\d{6}\+\d{4})\/(.+)\/([0-9A-F]{64})$/;
const ROW = /^([A-Z0-9-]+):(\d{1,2}):(\d{8}):(\d+(?:\.\d+)?):(\d+(?:\.\d+)?):(\d+(?:\.\d+)?):(\d+(?:\.\d+)?):(INF|\d+(?:\.\d+)?):(\d{8}):([01]):([DSM]):([HWC])$/;

/** Reads `<sealed text>/<fingerprint>`, or returns null when it is not a passport. The fingerprint is not checked here. */
export function readPassport(code) {
  const header = HEADER.exec(code.trim());
  if (!header) return null;
  const [, scope, subject, issued, body, hash] = header;
  const rows = body.split("/").map((text) => ROW.exec(text));
  if (rows.includes(null)) return null;
  return {
    code: code.trim(), text: code.trim().slice(0, -65), hash, facility: scope === "F", subject, issuedAt: isoTime(issued),
    rows: rows.map(([, tag, point, installed, nominal, thickness, minimum, rate, rul, date, cui, source, status]) => ({
      tag, point: Number(point), installed: isoDate(installed), nominal: Number(nominal), thickness: Number(thickness),
      minimum: Number(minimum), rate: Number(rate), rul: rul === "INF" ? Infinity : Number(rul), date: isoDate(date),
      cui: cui === "1", source: nameOf(SOURCE_LETTERS, source), status: nameOf(STATUS_LETTERS, status),
    })),
  };
}

/** True when the sealed rate, life and critical status follow from the sealed thicknesses and dates. */
function consistent({ installed, nominal, thickness, minimum, rate, rul, date, cui, status }) {
  const expected = corrosionRate(nominal, thickness, (Date.parse(date) - Date.parse(installed)) / YEAR_MS);
  if (Math.abs(expected - rate) > 0.0002) return false;
  const life = remainingLife(thickness, minimum, expected);
  const sameLife = Number.isFinite(life) && Number.isFinite(rul) ? Math.abs(life - rul) <= 0.02 + life * 0.005 : life === rul;
  // The sealed minimum is rounded, so a life right at the two-year limit can fall on either side of it.
  return sameLife && (Math.abs(life - 2) < 0.02 || (status === "critical") === (cui || life < 2));
}

/** `intact`: the text still gives the fingerprint. `consistent`: its engineering values agree with each other. */
export async function verifyPassport(code) {
  const passport = readPassport(code);
  if (!passport) return null;
  return { passport, intact: await sha256(passport.text) === passport.hash, consistent: passport.rows.every(consistent) };
}

const HASH_KEY = "#verify=";
/** The passport travels after `#`, which browsers never send to a server. */
export const verifyLink = (page, { code }) => `${page.split("#")[0].replace(/index\.html$/, "")}${HASH_KEY}${code}`;

/** The passport in a page address, or null. Chat applications may percent-encode it on the way. */
export function passportInLink(fragment) {
  if (!fragment.startsWith(HASH_KEY)) return null;
  try { return decodeURIComponent(fragment.slice(HASH_KEY.length)); } catch { return ""; }
}

/** Splits a link for the QR code: the address keeps its letter case, the rest fits the compact alphabet. */
export function qrSegments(link) {
  const at = link.indexOf(HASH_KEY) + HASH_KEY.length;
  return [[link.slice(0, at), "Byte"], [link.slice(at), "Alphanumeric"]];
}

export const passportFile = (passport, { link, notice, statement }) => JSON.stringify({
  format: "rasd-integrity-passport/1", notice, statement, scope: passport.facility ? "facility" : "asset", subject: passport.subject,
  issued_at: passport.issuedAt, algorithm: "SHA-256", sha256: passport.hash.toLowerCase(), sealed_text: passport.text, verify_url: link,
  readings: passport.rows.map(({ rul, ...row }) => ({
    asset_id: row.tag, course_number: row.point, installed: row.installed, nominal_mm: row.nominal, thickness_mm: row.thickness,
    minimum_mm: row.minimum, corrosion_rate_mm_per_year: row.rate, remaining_life_years: Number.isFinite(rul) ? rul : null,
    inspection_date: row.date, cui_detected: row.cui, data_source: row.source, status: row.status,
  })),
}, null, 2);
