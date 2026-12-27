// Demonstration plant and region catalogue. Every asset value here is illustrative, not operating data.
import { addYears, pointMinimum } from "./engineering.js";

export const HOME_REGION = "sohar-port";
export const INSPECTION_DATES = ["2026-01-18", "2026-04-16", "2026-07-14", "2026-10-12"];
const INSTALLED = "2018-01-01";
const COURSE_HEIGHT = 2.44;
const DESIGN_ALLOWANCE_MM = 3;
const MIN_PLATE_MM = 8;
// Share of an asset's extra 2026 metal loss that has occurred by each inspection.
const SURGE_BY_QUARTER = [0, 0.3, 0.65, 1];

export const REGIONS = [
  { id: "sohar-port", coordinates: [56.6186, 24.4961], anchor: "bottom", name: { ar: "ميناء صحار الصناعي والمنطقة الحرة", en: "Sohar Industrial Port & Freezone" }, short: { ar: "ميناء صحار", en: "Sohar Port" } },
  { id: "sohar-madayn", coordinates: [56.6311, 24.3642], anchor: "top", name: { ar: "منطقة صحار الصناعية - مدائن", en: "Sohar Industrial City – Madayn" }, short: { ar: "صحار - مدائن", en: "Sohar Madayn" } },
  { id: "duqm", coordinates: [57.7047, 19.6643], anchor: "right", name: { ar: "المنطقة الاقتصادية الخاصة بالدقم", en: "Special Economic Zone at Duqm" }, short: { ar: "اقتصادية الدقم", en: "Duqm SEZ" } },
  { id: "sur", coordinates: [59.5289, 22.5667], anchor: "bottom", name: { ar: "المنطقة الصناعية بصور", en: "Sur Industrial City" }, short: { ar: "صور", en: "Sur" } },
  { id: "rusayl", coordinates: [58.1917, 23.5686], anchor: "top", name: { ar: "منطقة الرسيل الصناعية - مدائن", en: "Al Rusayl Industrial City – Madayn" }, short: { ar: "الرسيل", en: "Al Rusayl" } },
  { id: "seeb", coordinates: [58.1891, 23.6703], anchor: "bottom", name: { ar: "السيب / مسقط الساحلية", en: "Seeb / Coastal Muscat" }, short: { ar: "السيب", en: "Seeb" } },
  { id: "raysut", coordinates: [53.9989, 16.9519], anchor: "bottom", name: { ar: "منطقة ريسوت الصناعية وميناء صلالة", en: "Raysut Industrial City & Port of Salalah" }, short: { ar: "ريسوت / صلالة", en: "Raysut / Salalah" } },
  { id: "duqm-port", coordinates: [57.7128, 19.6714], anchor: "left", name: { ar: "ميناء الدقم والحوض الجاف", en: "Port of Duqm & Drydock" }, short: { ar: "ميناء الدقم", en: "Duqm Port" } },
];

export const AREAS = [
  { id: "A", name: { ar: "حوض الاحتواء A • الخام والوقود", en: "Bund A • Crude & fuel" } },
  { id: "B", name: { ar: "حوض الاحتواء B • المنتجات", en: "Bund B • Products" } },
  { id: "C", name: { ar: "حوض الاحتواء C • التصدير", en: "Bund C • Export" } },
  { id: "P", name: { ar: "شبكة خطوط الأنابيب", en: "Piping network" } },
];

const ORIGIN = REGIONS[0].coordinates;
const METRES_PER_DEGREE = 111320;
const LONGITUDE_SCALE = METRES_PER_DEGREE * Math.cos((ORIGIN[1] * Math.PI) / 180);

/** Plant grid (metres east and north of the site datum) to longitude and latitude. */
export const toLngLat = ([x, y]) => [ORIGIN[0] + x / LONGITUDE_SCALE, ORIGIN[1] + y / METRES_PER_DEGREE];

// Rectangles as [west, south, east, north] on the plant grid.
export const PLANT_PAD = [-235, -205, 290, 205];
export const BUNDS = [[-205, 82, 205, 178], [-205, -48, 205, 48], [-205, -178, 205, -82]];
export const BUILDINGS = [
  { box: [236, 50, 272, 80], height: 8 },
  { box: [240, -20, 268, 18], height: 6 },
  { box: [246, -12, 262, 10], height: 9.5 },
  { box: [238, -86, 270, -56], height: 7 },
];

const STEEL = {
  a36: { name: "ASTM A36", yield: 250, tensile: 400 },
  a283: { name: "ASTM A283 Gr. C", yield: 205, tensile: 380 },
  a516: { name: "ASTM A516 Gr. 70", yield: 260, tensile: 485 },
  a573: { name: "ASTM A573 Gr. 70", yield: 290, tensile: 485 },
};
const PIPE_STEEL = {
  a106: { name: "ASTM A106 Gr. B", stress: 138 },
  x52: { name: "API 5L X52", stress: 152 },
};

// `rates` is the long-term loss per shell course from the bottom up (mm/yr); `surge` is extra loss during 2026 (mm).
// `cui` lists the inspections at which wet insulation was found on a course.
const TANKS = [
  { number: 101, area: "A", at: [-150, 130], diameter: 48, steel: "a573", gravity: 0.87, temperature: 38, replacement: 2_900_000,
    name: { ar: "خزان النفط الخام", en: "Crude oil tank" }, rates: [0.22, 0.14, 0.11, 0.1, 0.1, 0.09, 0.1, 0.13], surge: { 0: 0.45 } },
  { number: 204, area: "A", at: [-50, 130], diameter: 42, steel: "a573", gravity: 0.87, temperature: 38, replacement: 2_350_000,
    name: { ar: "خزان النفط الخام الاحتياطي", en: "Crude reserve tank" }, rates: [0.17, 0.12, 0.1, 0.09, 0.08, 0.08, 0.11] },
  { number: 310, area: "A", at: [50, 130], diameter: 32, steel: "a516", gravity: 0.96, temperature: 78, insulated: true, replacement: 1_750_000,
    name: { ar: "خزان زيت الوقود الثقيل", en: "Heavy fuel oil tank" }, rates: [0.15, 0.15, 0.16, 0.13, 0.1, 0.1, 0.11], surge: { 1: 0.5, 2: 1.1 }, cui: { 2: [2, 3] }, azimuth: 262 },
  { number: 401, area: "A", at: [150, 130], diameter: 26, steel: "a283", gravity: 1, temperature: 30, replacement: 720_000,
    name: { ar: "خزان مياه الحريق", en: "Fire-water tank" }, rates: [0.26, 0.19, 0.15, 0.13, 0.14] },
  { number: 502, area: "B", at: [-150, 0], diameter: 28, steel: "a36", gravity: 0.79, temperature: 32, replacement: 980_000,
    name: { ar: "خزان المذيبات", en: "Solvent tank" }, rates: [0.13, 0.1, 0.09, 0.08, 0.08, 0.1] },
  { number: 610, area: "B", at: [-50, 0], diameter: 40, steel: "a573", gravity: 0.85, temperature: 35, replacement: 2_100_000,
    name: { ar: "خزان الديزل", en: "Gasoil tank" }, rates: [0.22, 0.17, 0.12, 0.1, 0.09, 0.09, 0.12], surge: { 0: 0.9, 1: 0.4 } },
  { number: 705, area: "B", at: [50, 0], diameter: 22, steel: "a283", gravity: 1.02, temperature: 40, replacement: 610_000,
    name: { ar: "خزان مياه المعالجة", en: "Process-water tank" }, rates: [0.24, 0.23, 0.17, 0.14, 0.16], surge: { 0: 0.35, 1: 0.2 } },
  { number: 808, area: "B", at: [150, 0], diameter: 38, steel: "a573", gravity: 0.75, temperature: 33, replacement: 1_900_000,
    name: { ar: "خزان البنزين", en: "Gasoline tank" }, rates: [0.14, 0.11, 0.1, 0.09, 0.09, 0.13, 0.19] },
  { number: 903, area: "C", at: [-150, -130], diameter: 34, steel: "a516", gravity: 0.72, temperature: 34, replacement: 1_450_000,
    name: { ar: "خزان النافثا", en: "Naphtha feed tank" }, rates: [0.2, 0.14, 0.11, 0.1, 0.1, 0.12], surge: { 0: 0.6 } },
  { number: 1001, area: "C", at: [-50, -130], diameter: 46, steel: "a573", gravity: 0.8, temperature: 33, replacement: 2_650_000,
    name: { ar: "خزان وقود الطائرات", en: "Jet fuel export tank" }, rates: [0.12, 0.1, 0.09, 0.08, 0.08, 0.08, 0.09, 0.12] },
  { number: 1102, area: "C", at: [50, -130], diameter: 24, steel: "a516", gravity: 1.03, temperature: 152, insulated: true, replacement: 1_250_000,
    name: { ar: "خزان البيتومين", en: "Bitumen tank" }, rates: [0.12, 0.13, 0.12, 0.17, 0.12, 0.11], surge: { 3: 0.9 }, cui: { 3: [1, 2, 3] }, azimuth: 280 },
  { number: 1203, area: "C", at: [150, -130], diameter: 30, steel: "a36", gravity: 0.79, temperature: 31, replacement: 1_120_000,
    name: { ar: "خزان الميثانول", en: "Methanol tank" }, rates: [0.12, 0.1, 0.08, 0.08, 0.08, 0.1] },
];

// Each path leg is one condition monitoring location (CML).
const PIPES = [
  { letter: "a", number: 1, path: [[-150, 104], [-150, 68], [-50, 68], [70, 68], [236, 68]], elevation: 6, outsideDiameter: 610, nominal: 9.53, pressure: 1.9, steel: "x52", structural: 3.1, pipeClass: 1, temperature: 38, replacement: 640_000,
    name: { ar: "خط النفط الخام الرئيسي", en: "Crude main header" }, rates: [0.24, 0.27, 0.3, 0.4], surge: { 3: 0.4 } },
  { letter: "b", number: 2, path: [[-50, -22], [-50, -62], [60, -62], [238, -62]], elevation: 6, outsideDiameter: 406.4, nominal: 9.53, pressure: 2.4, steel: "a106", structural: 2.8, pipeClass: 2, temperature: 35, replacement: 390_000,
    name: { ar: "خط نقل الديزل", en: "Gasoil transfer line" }, rates: [0.22, 0.26, 0.34], surge: { 2: 1.1 } },
  { letter: "c", number: 3, path: [[50, 112], [50, 61], [150, 61], [236, 61]], elevation: 8.5, outsideDiameter: 323.9, nominal: 10.31, pressure: 1.6, steel: "a106", structural: 2.8, pipeClass: 2, temperature: 82, insulated: true, replacement: 420_000,
    name: { ar: "خط زيت الوقود المعزول", en: "Insulated fuel-oil line" }, rates: [0.2, 0.31, 0.24], surge: { 1: 1.3 }, cui: { 1: [2, 3] } },
  { letter: "d", number: 4, path: [[-220, 192], [220, 192], [220, -192], [-220, -192], [-220, 192]], elevation: 1.2, outsideDiameter: 219.1, nominal: 8.18, pressure: 1.2, steel: "a106", structural: 2.8, pipeClass: 3, temperature: 30, replacement: 310_000,
    name: { ar: "حلقة مياه الحريق", en: "Fire-water ring main" }, rates: [0.24, 0.27, 0.36, 0.22], surge: { 2: 0.35 } },
  { letter: "e", number: 5, path: [[50, -116], [50, -69], [150, -69], [238, -69]], elevation: 8.5, outsideDiameter: 219.1, nominal: 8.18, pressure: 1.4, steel: "a106", structural: 2.8, pipeClass: 2, temperature: 158, insulated: true, replacement: 360_000,
    name: { ar: "خط تحميل البيتومين", en: "Bitumen loading line" }, rates: [0.17, 0.2, 0.22] },
  { letter: "f", number: 6, path: [[268, 62], [284, 62], [284, -72], [264, -72]], elevation: 5, outsideDiameter: 508, nominal: 9.53, pressure: 2.1, steel: "x52", structural: 3.1, pipeClass: 1, temperature: 36, replacement: 520_000,
    name: { ar: "خط التصدير إلى الرصيف", en: "Jetty export line" }, rates: [0.2, 0.23, 0.21] },
];

function demoReadings(nominal, rate, surge, cuiQuarters) {
  return INSPECTION_DATES.map((date, quarter) => {
    const years = (Date.parse(date) - Date.parse(INSTALLED)) / (Date.parse(addYears(INSTALLED, 1)) - Date.parse(INSTALLED));
    const loss = rate * years + surge * SURGE_BY_QUARTER[quarter];
    const cui = cuiQuarters.includes(quarter);
    return { thickness: Math.round((nominal - loss) * 10) / 10, date, method: cui ? "IR + UT" : "UT", cui };
  });
}

function withPoints(asset, { rates, surge = {}, cui = {} }, nominalAt) {
  asset.points = rates.map((rate, index) => {
    const nominal = nominalAt(index);
    return { nominal, readings: demoReadings(nominal, rate, surge[index] ?? 0, cui[index] ?? []) };
  });
  return asset;
}

function buildTank(spec) {
  const height = spec.rates.length * COURSE_HEIGHT;
  const asset = {
    id: `tank-${spec.number}`, tag: `TK-${spec.number}`, kind: "tank", area: spec.area, name: spec.name, at: spec.at,
    diameter: spec.diameter, height, courseHeight: COURSE_HEIGHT, liquidLevel: height - 0.9, gravity: spec.gravity,
    material: STEEL[spec.steel], efficiency: 0.85, temperature: spec.temperature, insulated: Boolean(spec.insulated),
    replacement: spec.replacement, azimuth: spec.azimuth ?? 270, installed: INSTALLED,
  };
  const plate = (index) => Math.max(MIN_PLATE_MM, Math.ceil(2 * (pointMinimum(asset, index) + DESIGN_ALLOWANCE_MM)) / 2);
  return withPoints(asset, spec, plate);
}

function buildPipe(spec) {
  const steel = PIPE_STEEL[spec.steel];
  const asset = {
    id: `pipe-${spec.letter}`, tag: `P-0${spec.number}`, kind: "pipe", area: "P", name: spec.name, path: spec.path,
    elevation: spec.elevation, outsideDiameter: spec.outsideDiameter, pressure: spec.pressure, structural: spec.structural,
    pipeClass: spec.pipeClass, material: steel, stress: steel.stress, efficiency: 1, temperature: spec.temperature,
    insulated: Boolean(spec.insulated), replacement: spec.replacement, installed: INSTALLED,
  };
  return withPoints(asset, spec, () => spec.nominal);
}

export const createAssets = () => [...TANKS.map(buildTank), ...PIPES.map(buildPipe)];

/** The newest inspection of a spot governs. An update that does not state CUI (null) keeps the finding on record. */
export function applyInspections(assets, updates) {
  const byId = new Map(assets.map((asset) => [asset.id, asset]));
  for (const { assetId, point, quarter, reading } of updates) {
    const { readings } = byId.get(assetId).points[point];
    const recorded = readings[quarter];
    if (reading.date >= recorded.date) readings[quarter] = { ...reading, cui: reading.cui ?? recorded.cui };
  }
}

export const SAMPLE_CSV = `asset_id,course,quarter,thickness_mm,inspection_type,date,cui_detected
TK-204,1,Q4,17.8,UT,2026-11-04,false
TK-204,2,Q4,15.8,UT,2026-11-04,false
TK-401,1,Q4,10.6,UT,2026-11-05,false
TK-502,1,Q4,11.7,UT,2026-11-05,false
TK-808,7,Q4,5.2,UT,2026-11-06,false
TK-903,1,Q4,9.9,PAUT,2026-11-08,false
TK-1001,1,Q4,20.3,UT,2026-11-09,false
P-01,4,Q4,5.4,UT,2026-11-10,false
P-04,3,Q4,4.1,UT,2026-11-11,false
P-05,2,Q4,5.6,IR + UT,2026-11-12,true
`;
