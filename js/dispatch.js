// Intervention order for WhatsApp, in the interface language. Pure text: the user reviews and sends it from WhatsApp.
import { remainingLife } from "./engineering.js";
import { formatDate, formatNumber, lifeText, localized, pointName, recommendation, standard, t } from "./i18n.js";
import { HOME_REGION, REGIONS, toLngLat } from "./plant.js";

/** Latitude and longitude of a tank, or of the middle of a pipe section. */
export function pointCoordinates(asset, index) {
  const [start, end] = asset.kind === "tank" ? [asset.at, asset.at] : [asset.path[index], asset.path[index + 1]];
  const [lng, lat] = toLngLat([(start[0] + end[0]) / 2, (start[1] + end[1]) / 2]);
  return `${lat.toFixed(6)},${lng.toFixed(6)}`;
}

// Isolates keep "17.9 mm" and asset codes in order inside Arabic text.
const ltr = (text) => `\u2066${text}\u2069`;

/** Formal message about the governing point of an assessment. */
export function dispatchMessage({ asset, governing: point }) {
  const { reading } = point;
  const mm = (value) => ltr(`${formatNumber(value, 1)} mm`);
  const line = (key, value) => `*${t(key)}:* ${value}`;
  const fast = point.shortTermRate > point.rate && remainingLife(reading.thickness, point.minimum, point.shortTermRate);
  const at = pointCoordinates(asset, point.index);
  return [
    `*${t("dispatch.title")}*`,
    t("dispatch.from"),
    "",
    line("dispatch.asset", `${ltr(asset.tag)} — ${localized(asset.name)}`),
    line("dispatch.site", localized(REGIONS.find(({ id }) => id === HOME_REGION).name)),
    line("dispatch.point", pointName(asset, point.index)),
    line("dispatch.status", t(`status.${point.status}`)),
    line("dispatch.thickness", t("dispatch.thicknessValue", { current: mm(reading.thickness), nominal: mm(point.nominal), minimum: mm(point.minimum) })),
    line("dispatch.rate", ltr(`${formatNumber(point.rate, 3)} mm/yr`)),
    line("dispatch.rul", `${lifeText(point.rul)} (${ltr(standard(asset))})${fast === false ? "" : ` • ${t("inspector.rulFast", { value: lifeText(fast) })}`}`),
    line("dispatch.cui", t(!asset.insulated ? "dispatch.cuiBare" : reading.cui ? "dispatch.cuiYes" : "dispatch.cuiNo")),
    line("dispatch.inspected", `${formatDate(reading.date)} (${ltr(reading.method)})`),
    "",
    line("inspector.action", recommendation(asset, point)),
    "",
    line("dispatch.location", ltr(at)),
    `https://www.google.com/maps/search/?api=1&query=${at}`,
    "",
    `_${t(reading.simulated ? "dispatch.simulated" : "dispatch.notice")}_`,
  ].join("\n");
}

/** Opens WhatsApp with the message ready; the user picks the recipient. */
export const whatsAppLink = (assessment) => `https://wa.me/?text=${encodeURIComponent(dispatchMessage(assessment))}`;
