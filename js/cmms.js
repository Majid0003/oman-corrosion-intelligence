// Work-order packages for SAP PM and IBM Maximo. Pure text: nothing is sent to either system.
// Codes are placeholders until the company maps them to its own catalogue (see README).
import { pointCoordinates } from "./dispatch.js";
import { formatNumber, getLanguage, lifeText, localized, pointName, recommendation, standard, t } from "./i18n.js";
import { COATINGS, filmThickness } from "./planner.js";

export const SYSTEMS = { sap: ["json", "xml", "csv"], maximo: ["json", "xml", "csv"] };
export const MIME = { json: "application/json", xml: "application/xml", csv: "text/csv" };

/** Company codes, editable in the interface. `limit` is the field length in the target system. */
export const CODE_FIELDS = {
  plant: { limit: 4, value: "1000" }, workCenter: { limit: 8, value: "MECH" }, site: { limit: 8, value: "SOHAR" }, org: { limit: 8, value: "RASD" },
};
/** Maximo sites differ on which end of the WOPRIORITY scale is urgent. */
export const PRIORITY_ORDERS = ["oneHighest", "oneLowest"];

export function readCodes(saved) {
  const codes = Object.fromEntries(Object.entries(CODE_FIELDS).map(([name, { limit, value }]) => (
    [name, String(saved?.[name] ?? "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, limit) || value])));
  return { ...codes, priorityOrder: PRIORITY_ORDERS.includes(saved?.priorityOrder) ? saved.priorityOrder : PRIORITY_ORDERS[0] };
}

const FAILURES = {
  cui: { damage: "CUI", problem: "CUI" }, delamination: { damage: "COAT", problem: "COATFAIL" },
  pitting: { damage: "PIT", problem: "PITTING" }, thinning: { damage: "THIN", problem: "WALLLOSS" },
};

function failureOf({ reading }, photo) {
  if (reading.cui) return "cui";
  return photo?.type === "delamination" || photo?.type === "pitting" ? photo.type : "thinning";
}

/** Ten characters, the default WONUM length. The same finding always gets the same number, so a repeated import updates it. */
function orderNumber(text) {
  let hash = 0x811c9dc5;
  for (const character of text) hash = Math.imul(hash ^ character.codePointAt(0), 0x01000193) >>> 0;
  return `RSD${hash.toString(36).toUpperCase().padStart(7, "0")}`;
}

const clip = (text, limit) => [...text].slice(0, limit).join("");

/** Everything the two systems need about one job. `photo` is the latest graded photo of the point, or null. */
export function createWorkOrder({ asset, point, plan, photo = null, siteName, climateName, createdAt }) {
  const { reading } = point;
  const failure = failureOf(point, photo);
  const priority = point.status === "critical" ? 1 : point.status === "watch" ? 2 : plan.coatingDue ? 3 : 4;
  const coating = `${t(`coating.${plan.coating}`)} — ${COATINGS[plan.coating].standard}`;
  const mm = (value) => `${formatNumber(value, 1)} mm`;
  const line = (key, value) => `${t(key)}: ${value}`;
  const crew = (hours) => Math.max(2, Math.ceil(hours));
  const steps = [
    ["isolate", 8], ...(asset.insulated ? [["strip", crew(plan.area / 6)]] : []), ["blast", crew(plan.area / 8)],
    ...(plan.steelRepair ? [["steel", 24]] : []), ["coat", crew((plan.area / 15) * COATINGS[plan.coating].layers.length)],
    ...(asset.insulated ? [["reinsulate", crew(plan.area / 5)]] : []), ["verify", 4],
  ];
  return {
    number: orderNumber(`${asset.tag}|${point.index}|${reading.date}|${failure}`),
    tag: asset.tag, priority, failure, ...FAILURES[failure], objectPart: asset.kind === "tank" ? "SHEL" : "PIPE",
    maintenance: point.status === "critical" ? "corrective" : "preventive",
    title: `${asset.tag} ${pointName(asset, point.index)}: ${t(`failure.${failure}`)}`,
    start: plan.start, finish: plan.finish, createdAt, language: getLanguage().toUpperCase(),
    operations: steps.map(([key, hours], index) => ({ activity: String((index + 1) * 10).padStart(4, "0"), text: t(`step.${key}`), hours })),
    // Work orders built on trial data must say so inside the target system too.
    trial: Boolean(reading.simulated || photo?.sample),
    details: [
      ...(reading.simulated || photo?.sample ? [t("cmms.trial")] : []),
      line("dispatch.asset", `${asset.tag} — ${localized(asset.name)}, ${pointName(asset, point.index)}`),
      line("dispatch.site", `${siteName} (${pointCoordinates(asset, point.index)})`),
      line("dispatch.status", t(`status.${point.status}`)),
      line("dispatch.thickness", t("dispatch.thicknessValue", { current: mm(reading.thickness), nominal: mm(point.nominal), minimum: mm(point.minimum) })),
      line("dispatch.rate", `${formatNumber(point.rate, 3)} mm/yr`),
      line("dispatch.rul", `${lifeText(point.rul)} (${standard(asset)})`),
      line("cmms.failure", `${t(`failure.${failure}`)} (ISO 14224: 2.2)`),
      ...(photo ? [line("vision.title", `ISO 4628-3 Ri ${photo.grade}, ${formatNumber(photo.area, 2)}%, ${t(`vision.type.${photo.type}`)} (${photo.date})`)] : []),
      line("inspector.action", recommendation(asset, point)),
      line("plan.region", climateName),
      line("plan.coating", `${coating}, ${filmThickness(plan.coating)} µm, ${COATINGS[plan.coating].sa}`),
      line("plan.area", `${formatNumber(plan.area, 1)} m²`),
      line("plan.cost", `${formatNumber(plan.cost.total)} OMR (±30%)`),
      t("cmms.review"),
    ],
  };
}

// ---------------------------------------------------------------- Serialisers

const escapeXml = (value) => String(value)
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
  .replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[character]);

function toXml(name, value, indent = "") {
  if (Array.isArray(value)) return `${indent}<${name}>\n${value.map((row) => toXml("item", row, `${indent}  `)).join("")}${indent}</${name}>\n`;
  if (typeof value === "object") return `${indent}<${name}>\n${Object.entries(value).map(([key, item]) => toXml(key, item, `${indent}  `)).join("")}${indent}</${name}>\n`;
  return `${indent}<${name}>${escapeXml(value)}</${name}>\n`;
}

function csvCell(value) {
  let text = String(value);
  // Keeps a spreadsheet from running a cell as a formula if someone opens the file before importing it.
  if (/^[=+@\t\r-]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}
const csvRow = (values) => values.map(csvCell).join(",");
const csvTable = (rows) => [csvRow(Object.keys(rows[0])), ...rows.map((row) => csvRow(Object.values(row)))];

/** Splits text into SAP long-text lines of at most 132 characters. */
function textLines(details) {
  return details.flatMap((detail) => {
    const lines = [""];
    for (const word of detail.split(" ")) {
      const longer = lines.at(-1) ? `${lines.at(-1)} ${word}` : word;
      if (longer.length <= 132) lines[lines.length - 1] = longer;
      else lines.push(word);
    }
    return lines.map((line, index) => ({ TDFORMAT: index ? "" : "*", TDLINE: line }));
  });
}

const SAP_ORDER_TYPE = { corrective: "PM01", preventive: "PM02" };
/** Temporary key SAP replaces with the real order number. */
const SAP_NEW_ORDER = "%00000000001";

/** Parameters of BAPI_ALM_NOTIF_CREATE and BAPI_ALM_ORDER_MAINTAIN for one order. `date` formats dates for the target file. */
function sapCalls(order, codes, date) {
  const short = clip(order.title, 40), priority = String(order.priority), lines = textLines(order.details);
  const step = (type, method, key, reference) => ({ REFNUMBER: String(reference).padStart(6, "0"), OBJECTTYPE: type, METHOD: method, OBJECTKEY: key });
  return {
    EXTERNAL_REFERENCE: order.number,
    BAPI_ALM_NOTIF_CREATE: {
      NOTIF_TYPE: "M2",
      NOTIFHEADER: { EQUIPMENT: order.tag, SHORT_TEXT: short, PRIORITY: priority, DESSTDATE: date(order.start), DESENDDATE: date(order.finish) },
      NOTITEM: [{
        ITEM_KEY: "0001", ITEM_SORT_NO: "0001", DESCRIPT: clip(t(`failure.${order.failure}`), 40),
        D_CODEGRP: "CORROSN", D_CODE: order.damage, DL_CODEGRP: "STATIC", DL_CODE: order.objectPart,
      }],
      LONGTEXTS: lines.map(({ TDFORMAT, TDLINE }) => ({ OBJTYPE: "QMEL", OBJKEY: "", FORMAT_COL: TDFORMAT, TEXT_LINE: TDLINE })),
    },
    BAPI_ALM_ORDER_MAINTAIN: {
      IT_METHODS: [
        step("HEADER", "CREATE", SAP_NEW_ORDER, 1),
        ...order.operations.map(({ activity }, index) => step("OPERATION", "CREATE", `${SAP_NEW_ORDER}${activity}`, index + 1)),
        step("TEXT", "CREATE", SAP_NEW_ORDER, 1), step("", "SAVE", SAP_NEW_ORDER, 1),
      ],
      IT_HEADER: [{
        ORDERID: SAP_NEW_ORDER, ORDER_TYPE: SAP_ORDER_TYPE[order.maintenance], PLANPLANT: codes.plant, PLANT: codes.plant, MN_WK_CTR: codes.workCenter,
        EQUIPMENT: order.tag, PRIORITY: priority, START_DATE: date(order.start), FINISH_DATE: date(order.finish), SHORT_TEXT: short,
      }],
      IT_OPERATION: order.operations.map(({ activity, text, hours }) => ({
        ACTIVITY: activity, CONTROL_KEY: "PM01", WORK_CNTR: codes.workCenter, PLANT: codes.plant, DESCRIPTION: clip(text, 40),
        WORK_ACTIVITY: String(hours), UN_WORK: "H",
      })),
      IT_TEXT: [{ ORDERID: SAP_NEW_ORDER, LANGU_ISO: order.language, TEXTSTART: "1", TEXTEND: String(lines.length) }],
      IT_TEXT_LINES: lines,
    },
  };
}

const compactDate = (date) => date.replaceAll("-", "");
const sap = {
  json: (orders, codes) => JSON.stringify({ ORDERS: orders.map((order) => sapCalls(order, codes, compactDate)) }, null, 2),
  // asXML, which ABAP reads with CALL TRANSFORMATION id.
  xml: (orders, codes) => `<?xml version="1.0" encoding="utf-8"?>\n<asx:abap xmlns:asx="http://www.sap.com/abapxml" version="1.0">\n  <asx:values>\n${
    toXml("ORDERS", orders.map((order) => sapCalls(order, codes, String)), "    ")}  </asx:values>\n</asx:abap>\n`,
  csv: (orders, codes) => `${csvTable(orders.map((order) => {
    const { IT_HEADER: [header] } = sapCalls(order, codes, compactDate).BAPI_ALM_ORDER_MAINTAIN;
    const { ORDERID, ...fields } = header;
    return {
      EXTERNAL_REFERENCE: order.number, ...fields, NOTIF_TYPE: "M2", D_CODEGRP: "CORROSN", D_CODE: order.damage, DL_CODEGRP: "STATIC",
      DL_CODE: order.objectPart, LONG_TEXT: order.details.join(" | "),
    };
  })).join("\r\n")}\r\n`,
};

function maximoRecord(order, codes) {
  return {
    WONUM: order.number, SITEID: codes.site, ORGID: codes.org, ASSETNUM: order.tag, DESCRIPTION: clip(order.title, 100),
    WORKTYPE: order.maintenance === "corrective" ? "CM" : "PM", WOPRIORITY: codes.priorityOrder === "oneHighest" ? order.priority : 5 - order.priority,
    STATUS: "WAPPR", REPORTDATE: order.createdAt, TARGSTARTDATE: `${order.start}T07:00:00+04:00`, TARGCOMPDATE: `${order.finish}T15:00:00+04:00`,
    FAILURECODE: "CORROSN", PROBLEMCODE: order.problem,
  };
}

const LONG_DESCRIPTION = "DESCRIPTION_LONGDESCRIPTION";
const maximo = {
  // Body of a REST bulk request: POST to os/mxapiwodetail?lean=1 with the header x-method-override: BULK.
  json: (orders, codes) => JSON.stringify(orders.map((order) => ({
    _action: "AddChange",
    _data: Object.fromEntries(Object.entries({ ...maximoRecord(order, codes), [LONG_DESCRIPTION]: order.details.join("\n") })
      .map(([name, value]) => [name.toLowerCase(), value])),
  })), null, 2),
  xml: (orders, codes) => `<?xml version="1.0" encoding="UTF-8"?>\n<SyncMXWO xmlns="http://www.ibm.com/maximo" creationDateTime="${orders[0].createdAt}" transLanguage="${orders[0].language}">\n  <MXWOSet>\n${
    orders.map((order) => toXml("WORKORDER", { ...maximoRecord(order, codes), [LONG_DESCRIPTION]: order.details.join("\n") }, "    ")
      .replace("<WORKORDER>", '<WORKORDER action="AddChange">')).join("")}  </MXWOSet>\n</SyncMXWO>\n`,
  // Flat file for the standard MXWOInterface service: routing line, attribute names, then one line per order.
  csv: (orders, codes) => `${[
    csvRow(["EXTSYS1", "MXWOInterface", "AddChange", orders[0].language]),
    ...csvTable(orders.map((order) => ({ ...maximoRecord(order, codes), [LONG_DESCRIPTION]: order.details.join(" | ") }))),
  ].join("\r\n")}\r\n`,
};

/** The text of a package for a non-empty list of orders. */
export const serializeOrders = (system, format, orders, codes) => ({ sap, maximo })[system][format](orders, codes);
