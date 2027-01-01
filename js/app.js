// Control-room interface: state, data loading, and panel rendering.
import { BRAND_KEY, MAX_LOGO_MB, MAX_NAME, createBrand, logoFromFile, readBrand } from "./branding.js";
import {
  WEBHOOK_URL, authProblem, connectCloud, createDeviceKey, followTelemetry, forgetAccount, listDeviceKeys, revokeDeviceKey, savedAccount, syncReadings,
} from "./cloud.js";
import { MIME, createWorkOrder, readCodes, serializeOrders } from "./cmms.js";
import {
  applyBasis, envelope, executionPlan, executiveBrief, favourableMonths, moneyText, rangeText, seasonalStress, sensitivity, trustOf, verdict,
} from "./decision.js";
import { whatsAppLink } from "./dispatch.js";
import {
  COLORS, CsvError, MAX_CSV_CHARS, OMR_PER_USD, assessAsset, bySeverity, countByStatus, readInspections, remainingLife, saltAcceleration, summarizeArchive, thermalField,
} from "./engineering.js";
import { createEvidenceStore, latestPhotos, photosAt } from "./evidence.js";
import {
  METHODS, assessWith, createId, createQueue, createRecord, findProblem, oldestFirst, parseThickness, quarterOf, toCsv, toUpdates, today,
} from "./field.js";
import { WEATHER_LIMITS, WORK_HOURS, blockerOf, forecastUrl, readForecast } from "./forecast.js";
import { AREAS, HOME_REGION, INSPECTION_DATES, REGIONS, SAMPLE_CSV, applyInspections, createAssets } from "./plant.js";
import {
  englishBriefing, englishNotes, formatDate, formatDateTime, formatDay, formatDuration, formatMonth, formatNumber, formatPacketTime, getLanguage, lifeText, localized,
  pointName, recommendation, seaName, setLanguage, standard, t,
} from "./i18n.js";
import { MAX_WAYPOINTS, ROBOT, ROBOT_RANGES, cleanRobot, compass, crawlerBlocker, createWaypoint, missionFile } from "./mission.js";
import {
  LIMITS, LIMIT_RANGES, cleanLimits, crewBrief, decompose, issueText, missionExtras, missionPreset, missionProfile, missionWeather, optimizeRoute, powerPlan, readinessOf,
  slotText, swapText,
} from "./mission-engine.js";
import { COATINGS, COATING_LIFE_YEARS, COST_RATES, filmThickness, planMaintenance, seasonalProfile } from "./planner.js";
import { startServiceWorker, watchConnection, watchInstall } from "./offline.js";
import { issuePassport, passportFile, passportInLink, qrSegments, verifyLink, verifyPassport } from "./passport.js";
import { SCENARIOS, SCENARIO_DEFAULTS, SCENARIO_LIMITS, WASH_PROGRAMMES, contractRates, simulate, singleCoatLife } from "./scenario.js";
import { PRIORITIES, TOOLS, rankEntries } from "./search.js";
import { keepPackets, packetFromRow, packetLife, receiveSimulated, recentPackets, simulatePacket } from "./telemetry.js";
import { HEAT_GRADIENT, createTwin, wallLossColor } from "./twin3d.js";
import { ANALYSIS_SIZE, SAMPLES, gradeSurface, sampleSurface } from "./vision.js";

const QUARTERS = ["Q1", "Q2", "Q3", "Q4"];
const STATUSES = ["critical", "watch", "healthy"];
const TABS = { assets: "assets.title", field: "field.title", climate: "climate.title", scenario: "scenario.title", mission: "mission.title", data: "data.title" };
const ARCHIVE_METRICS = { chloride: "mg/m²·day", humidity: "%", wetness: "h/day" };
const METALS = [
  ["carbon_steel", "estimated_iso_9223_category"],
  ["galvanized_steel", "galvanized_steel_category"],
  ["aluminum", "aluminum_category"],
];
const LANGUAGE_KEY = "rasd-language";
const GUEST_KEY = "rasd-guest";
const FOLLOW_KEY = "rasd-follow";
const MIN_PASSWORD = 8;
const SYNC_RETRY_MS = 60 * 1000;
const STALE_AFTER_MS = 13 * 60 * 60 * 1000;
const REFRESH_MS = 30 * 60 * 1000;
const PLAY_STEP_MS = 1400;
/** Shortest time between two camera moves caused by incoming readings. */
const FOLLOW_INTERVAL_MS = 8000;
const CARD_MS = 20 * 1000;
const DEFAULT_AMBIENT_C = 30;
const CODES_KEY = "rasd-cmms-codes";
const FORECAST_KEY = "rasd-forecast";
const CRAWLER_KEY = "rasd-crawler";
/** How the crawler form shows a value kept in SI units: a share as a percentage, and mounting in minutes. */
const CRAWLER_UNITS = { usable: 100, mounting: 1 / 60 };
const MAX_UNDO = 30;
const FORECAST_FRESH_MS = 60 * 60 * 1000;
const GRADE_COLORS = ["#10b981", "#84cc16", "#facc15", "#f59e0b", "#f97316", "#ef4444"];
/** The guided tour, in the order of value to the client. */
const TOUR = ["twin", "scenario", "mission", "passport", "cmms"];
const MAX_PHOTO_MB = 40;
/** Longest side of the photo kept as evidence. */
const PHOTO_SIZE = 1280;
const compactLayout = matchMedia("(max-width: 820px)");
const singlePanelLayout = matchMedia("(max-width: 1120px)");
const $ = (id) => document.getElementById(id);
const queue = createQueue(() => localStorage);
const evidence = createEvidenceStore(() => indexedDB);
const cloud = connectCloud(window.supabase);

const state = {
  assets: createAssets(), quarter: 3, selected: null, tab: compactLayout.matches ? null : "assets", region: HOME_REGION,
  query: "", filter: null, basemap: "dark", colorMode: "status", metric: "chloride", imports: [], notice: null,
  status: null, insights: null, dataFailed: false, archive: null, archiveFailed: false,
  // A null date means "today", so a form left open overnight does not record yesterday.
  records: [], field: { assetId: "tank-101", point: 0, date: null, notice: null },
  online: null, offlineReady: "preparing",
  // `sync` is "synced", "failed" or "setup" (see syncReadings), or null until the cloud has answered.
  // Telemetry packets, oldest first. `stream` is null for a guest, or "connecting", "live", "failed" or "setup".
  packets: [], stream: null, keys: [], newKey: null, gatewayNotice: null,
  // Graded photos of this account, oldest first. `at` is the spot that `notice` is about and `shown` a photo picked from the gallery.
  photos: [], vision: { busy: false, notice: null, at: null, shown: null, mask: true, sample: 0 },
  scenario: { ...SCENARIO_DEFAULTS, scope: "all" },
  // `mode` is the 12-month plan or the life cycle, and `course` the wall picked in a single-asset view, or null for the governing one.
  decision: { mode: "plan", course: null, notice: null },
  // `verdict` is null for a passport issued here and the result of the check for one opened from a link.
  passport: { passport: null, verdict: null, checking: false, notice: null },
  // `aside` holds the spots kept out of the route because a crawler cannot work on them, and `history` what undo goes back to.
  // `better` is the optimizer's answer for the route on screen, `applied` the one just used, and `language` of the crew brief null for the interface's.
  mission: { waypoints: [], aside: [], history: [], better: null, applied: null, notice: null, language: null, crewNotice: null },
  crawler: readCrawler(), forecast: { hours: null, at: null, failed: false, loading: false },
  planRegion: HOME_REGION, order: { spots: null, system: "sap", format: "json" },
  brand: createBrand(), brandDraft: { logo: null, notice: null }, actionHidden: false,
  // `tour` is the index of the open step, or null.
  tour: null, search: { results: [], active: 0 },
  account: null, sync: null, auth: { mode: "signIn", busy: false, notice: null },
};
let assessments = [];
/** The decision on screen (see `decide`), its life-cycle result, and the robot route, as last drawn. */
let decision = null, simulation = null, route = null;
/** The open panel the map was last drawn for. */
let drawnTab = null;
/** The passport printed in the executive report, valid while `assessments` is still the same list. */
let reportPassport = { assessments: null, passport: null };
let twin = null;
let playTimer = null;
let syncing = false, syncAgain = false, syncRetry = null;
let stopFollowing = null, lastFollow = -Infinity, cardTimer = null;
let applyUpdate = null;
let install = null;
/** Where the photo being picked belongs: the file window stays open while the interface can change behind it. */
let photoSpot = null;

// ---------------------------------------------------------------- Markup helpers

class Markup {
  constructor(text) { this.text = text; }
  toString() { return this.text; }
}
const escapeText = (value) => String(value).replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
function toMarkup(value) {
  if (value instanceof Markup) return value.text;
  if (Array.isArray(value)) return value.map(toMarkup).join("");
  return value === null || value === undefined || value === false ? "" : escapeText(value);
}
/** Template tag that escapes every interpolated value unless it is itself `html` output. */
const html = (strings, ...values) =>
  new Markup(strings.reduce((text, part, index) => text + toMarkup(values[index - 1]) + part));

/** Replaces an element's content while keeping keyboard focus and open/closed sections. */
function show(element, markup) {
  const focused = element.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  const opened = new Map([...element.querySelectorAll("details[data-key]")].map((node) => [node.dataset.key, node.open]));
  element.innerHTML = markup.text;
  for (const node of element.querySelectorAll("details[data-key]")) if (opened.has(node.dataset.key)) node.open = opened.get(node.dataset.key);
  if (focused) element.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

const icon = (name) => html`<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const measure = (value, unit, digits = 0) => html`<bdi class="measure" dir="ltr">${formatNumber(value, digits)} <small>${unit}</small></bdi>`;
const statusChip = (status) => html`<span class="chip-status" style="--status:${COLORS[status]}">${t(`status.${status}`)}</span>`;
const simulatedChip = () => html`<span class="chip-simulated">${t("gateway.simulated")}</span>`;
const categoryBadge = (category) => html`<span class="category" data-category="${category}">${category}</span>`;
const region = (id) => REGIONS.find((item) => item.id === id);
const regionName = (id) => localized(region(id).name);
const climateAt = (id) => state.status?.locations.find((item) => item.location_id === id) ?? null;
const assessmentOf = (id) => assessments.find((item) => item.asset.id === id);
const pointColor = (point) => (state.colorMode === "loss"
  ? wallLossColor((point.nominal - point.reading.thickness) / (point.nominal - point.minimum))
  : COLORS[point.status]);

// ---------------------------------------------------------------- Header, timeline, legend

function renderKpis() {
  const counts = countByStatus(assessments);
  const shortest = assessments.reduce((least, item) => Math.min(least, ...item.points.map((point) => point.rul)), Infinity);
  const alerts = state.status?.locations.reduce((sum, item) => sum + item.alerts.length, 0);
  const generated = state.status?.generated_at;
  const stale = generated && Date.now() - Date.parse(generated) > STALE_AFTER_MS;
  const item = (key, value, tone = "") => html`<div class="kpi ${tone}"><dt>${t(key)}</dt><dd>${value}</dd></div>`;
  show($("kpis"), html`
    ${STATUSES.map((status) => item(`kpi.${status}`, counts[status], `is-${status}`))}
    ${item("kpi.rul", lifeText(shortest))}
    ${item("kpi.alerts", alerts ?? "—", alerts ? "is-alert" : "")}
    ${state.brand.name && item("brand.facility", html`<bdi>${state.brand.name}</bdi>`, "kpi-facility")}
    ${item(stale ? "kpi.stale" : "kpi.updated", generated ? formatDateTime(generated) : t("kpi.noData"), !generated || stale ? "is-watch kpi-outdated" : "kpi-current")}`);
}

function renderBrand() {
  const { name, logo } = state.brand;
  show($("brand"), html`
    ${logo ? html`<img class="brand-logo" src="${logo}" alt="">`
      : html`<svg class="brand-mark" viewBox="0 0 32 32" aria-hidden="true"><path d="M7 9h18M7 16h18M7 23h18"/><path class="brand-rust" d="M18 16h7"/></svg>`}
    <div><h1 dir="auto" title="${name}">${name || t("brand.name")}</h1><p>${name && `${t("brand.name")} • `}${t("brand.tagline")}</p></div>`);
  document.title = name ? `${name} | ${t("brand.name")}` : t("doc.title");
}

function renderRegionMenu() {
  $("region-current").textContent = state.region ? localized(region(state.region).short) : t("region.oman");
  show($("region-menu"), html`
    <button type="button" data-region="" data-key="region-all" aria-current="${state.region === null}"><span>${t("region.oman")}</span></button>
    ${REGIONS.map(({ id, name }) => {
      const climate = climateAt(id);
      return html`<button type="button" data-region="${id}" data-key="region-${id}" aria-current="${state.region === id}">
        <span>${localized(name)}${id === HOME_REGION && html` <em>${t("region.twin")}</em>`}</span>${climate && categoryBadge(climate.estimated_iso_9223_category)}</button>`;
    })}`);
  if (twin) {
    for (const { id, short } of REGIONS) {
      const category = climateAt(id)?.estimated_iso_9223_category ?? "•";
      twin.setRegionLabel(id, { title: `${regionName(id)} ${category}`, name: localized(short), badge: category });
    }
  }
}

function toggleRegionMenu(open) {
  $("region-menu").hidden = !open;
  $("region-button").setAttribute("aria-expanded", String(open));
}

function renderTimeline() {
  show($("timeline-bars"), html`${QUARTERS.map((quarter, index) => {
    const counts = countByStatus(state.assets.map((asset) => assessAsset(asset, index)));
    return html`<span class="${index === state.quarter ? "is-active" : ""}"><b>${quarter}</b><i>${STATUSES.map((status) => html`<u style="flex:${counts[status]};background:${COLORS[status]}"></u>`)}</i></span>`;
  })}`);
  $("timeline").value = String(state.quarter);
  $("timeline").setAttribute("aria-valuetext", t("timeline.value", { quarter: QUARTERS[state.quarter], ...countByStatus(assessments) }));
  $("play-button").setAttribute("aria-label", t(playTimer ? "timeline.pause" : "timeline.play"));
  $("play-button").querySelector("use").setAttribute("href", playTimer ? "#i-pause" : "#i-play");
}

function renderLegend() {
  const loss = state.colorMode === "loss";
  show($("legend"), html`
    <div class="segmented" role="group" aria-label="${t("legend.mode")}">
      ${["status", "loss"].map((mode) => html`<button type="button" data-mode="${mode}" data-key="mode-${mode}" aria-pressed="${String(state.colorMode === mode)}">${t(`legend.${mode}`)}</button>`)}
    </div>
    ${loss
      ? html`<div class="legend-scale"><span>${t("legend.asBuilt")}</span><i style="background:${HEAT_GRADIENT}"></i><span>${t("legend.atMinimum")}</span></div>`
      : html`<ul>${["healthy", "watch", "critical"].map((status) => html`<li><i style="background:${COLORS[status]}"></i>${t(`legend.${status}`)}</li>`)}</ul>`}`);
}

// ---------------------------------------------------------------- Command search

/** Everything the search can open. `run` does it. Risks come from the latest readings, whatever quarter is on screen. */
function searchEntries() {
  const latest = state.assets.map((asset) => assessAsset(asset, 3)).sort(bySeverity);
  const spot = ({ asset, governing }, point, extra) => ({
    priority: point.status === "critical" ? 1 : 4, extra, icon: "assets", status: point.status, title: `${asset.tag} ${localized(asset.name)}`,
    detail: `${pointName(asset, point.index)} • ${point.reading.cui ? "CUI" : lifeText(point.rul)}${point.index === governing.index ? ` • ${t("inspector.governing")}` : ""}`,
    words: `${asset.name.ar} ${asset.name.en} ${asset.material.name} ${asset.kind === "tank" ? "خزان حلقة tank course ring" : "أنبوب خط pipe line"} ${point.status === "critical" ? "حرج حرجة عاجل خطر critical urgent risk" : ""}`,
    run: () => openSpot(asset.id, point.index),
  });
  return [
    ...latest.flatMap((item) => [
      spot(item, item.governing, item.status !== "critical"),
      ...item.points.filter((point) => point.status === "critical" && point.index !== item.governing.index).map((point) => spot(item, point, true)),
    ]),
    ...TOOLS.filter(({ id }) => id !== "orders" || latest.some(({ status }) => status !== "healthy")).map(({ id, icon: symbol, words }) => ({
      priority: 2, icon: symbol, title: t(`search.tool.${id}`), detail: t(`search.tool.${id}.about`), words, run: () => openTool(id),
    })),
    ...REGIONS.map(({ id, name, short }) => ({
      priority: 3, icon: "pin", title: localized(name), detail: "", category: climateAt(id)?.estimated_iso_9223_category,
      words: `${name.ar} ${name.en} ${short.ar} ${short.en} منطقة region`,
      run: () => { if (compactLayout.matches) openTab(null); goToRegion(id); },
    })),
  ];
}

function showLatestQuarter() {
  stopPlaying();
  if (state.quarter !== 3) { state.quarter = 3; assess(); } else renderTimeline();
}

function openSpot(id, point) {
  showLatestQuarter();
  if (shownTab() === "scenario") state.tab = "assets";
  const same = state.selected?.id === id;
  selectAsset(id, point);
  if (same) twin?.focusAsset(assessmentOf(id).asset);
  $("inspector").focus({ preventScroll: true });
}

function openTool(id) {
  if (id === "passport") openPassport();
  else if (id === "orders") openOrder(urgentSpots(), { batch: true });
  else {
    openTab(id === "vision" ? "field" : id);
    $("panel").focus({ preventScroll: true });
    if (id === "vision") $("field-vision").scrollIntoView({ block: "start" });
  }
}

function renderSearch() {
  const { results, active } = state.search;
  const option = (entry) => {
    const index = results.indexOf(entry);
    return html`<div class="command-option" role="option" id="command-option-${index}" data-result="${index}" aria-selected="${String(index === active)}">
      ${icon(entry.icon)}<span><b>${entry.title}</b>${entry.detail && html`<small>${entry.detail}</small>`}</span>${entry.status && statusChip(entry.status)}${entry.category && categoryBadge(entry.category)}</div>`;
  };
  show($("command-list"), results.length
    ? html`${PRIORITIES.filter((priority) => results.some((entry) => entry.priority === priority)).map((priority) => html`
      <div role="group" aria-label="${t(`search.group.${priority}`)}"><h3 aria-hidden="true">${t(`search.group.${priority}`)}</h3>${results.filter((entry) => entry.priority === priority).map(option)}</div>`)}`
    : html`<p class="empty" role="status">${t("search.none")}</p>`);
  $("command-list").hidden = false;
  $("command-input").setAttribute("aria-expanded", "true");
  if (results.length) $("command-input").setAttribute("aria-activedescendant", `command-option-${active}`);
  else $("command-input").removeAttribute("aria-activedescendant");
}

function runSearch() {
  state.search = { results: rankEntries(searchEntries(), $("command-input").value), active: 0 };
  renderSearch();
  $("command-list").scrollTop = 0;
}

function closeSearch() {
  $("command-list").hidden = true;
  $("command-input").setAttribute("aria-expanded", "false");
  $("command-input").removeAttribute("aria-activedescendant");
}

function chooseResult(index) {
  const entry = state.search.results[index];
  if (!entry) return;
  $("command-input").value = "";
  closeSearch();
  // A visible control, so closing a dialog the result opens has somewhere to return the focus to.
  $("region-button").focus({ preventScroll: true });
  entry.run();
}

function searchKey(event) {
  const { results, active } = state.search, open = !$("command-list").hidden;
  // Enter also confirms a word in an input method, which must not open a result.
  if (event.isComposing) return;
  if (event.key === "Escape") {
    event.stopPropagation();
    if (open) closeSearch();
    else event.target.blur();
  } else if (event.key === "Enter") {
    event.preventDefault();
    if (open) chooseResult(active);
    else runSearch();
  } else if (["ArrowDown", "ArrowUp"].includes(event.key)) {
    event.preventDefault();
    if (!open) runSearch();
    else if (results.length) {
      state.search.active = (active + (event.key === "ArrowDown" ? 1 : -1) + results.length) % results.length;
      renderSearch();
      $(`command-option-${state.search.active}`).scrollIntoView({ block: "nearest" });
    }
  }
}

// ---------------------------------------------------------------- Recommended action and guided tour

const criticalNow = () => urgentNow().filter(({ status }) => status === "critical");

function renderAction() {
  const critical = criticalNow();
  $("action-bar").hidden = state.actionHidden || !critical.length;
  if (critical.length) show($("action-text"), html`<b>${t("action.critical", { count: critical.length })}</b><span>${t("action.worst", { tag: critical[0].asset.tag })}</span>`);
}

function openDecision() {
  state.decision.mode = "plan";
  openTab("scenario");
  changeScenario({ scope: "all" });
  $("panel").focus({ preventScroll: true });
}

function orderCritical() {
  Object.assign(state.order, { system: "sap" });
  openOrder(criticalNow().map(({ asset, governing }) => ({ assetId: asset.id, point: governing.index })), { batch: true });
}

/** The asset the tour starts with: the most severe one. */
const tourAsset = () => state.assets.map((asset) => assessAsset(asset, 3)).sort(bySeverity)[0].asset;

function goToStep(step) {
  state.tour = step;
  $("app").dataset.tour = TOUR[step];
  $("tour").hidden = false;
  const name = TOUR[step];
  if (name === "twin") {
    showLatestQuarter();
    state.selected = null;
    openTab(null);
    // On a phone the inspector would cover the rings the step is about.
    if (compactLayout.matches) { goToRegion(HOME_REGION); twin?.focusAsset(tourAsset()); } else openSpot(tourAsset().id);
  } else {
    openTab(name === "passport" || name === "cmms" ? "data" : name);
    if (name === "passport") $("passport-button").scrollIntoView({ block: "center" });
    if (name === "cmms") $("orders-button").scrollIntoView({ block: "center" });
  }
  renderTour();
  $("tour").querySelector("h2").focus({ preventScroll: true });
}

function renderTour() {
  if (state.tour === null) return;
  const name = TOUR[state.tour], last = state.tour === TOUR.length - 1;
  show($("tour"), html`
    <div class="tour-head"><small>${t("tour.step", { step: state.tour + 1, total: TOUR.length })}</small>
      <span class="tour-dots" aria-hidden="true">${TOUR.map((_, index) => html`<i class="${index <= state.tour ? "is-done" : ""}"></i>`)}</span>
      <button class="icon-button" type="button" data-tour-go="end" data-key="tour-close" aria-label="${t("close")}">${icon("close")}</button></div>
    <h2 id="tour-title" tabindex="-1">${t(`tour.${name}`)}</h2>
    <p id="tour-text">${t(`tour.${name}.text`, { tag: tourAsset().tag })}</p>
    <div class="tour-actions">
      ${state.tour > 0 && html`<button class="button" type="button" data-tour-go="previous" data-key="tour-previous">${t("tour.previous")}</button>`}
      ${(name === "passport" || (name === "cmms" && urgentNow().length > 0)) && html`<button class="button" type="button" data-tour-go="try" data-key="tour-try">${t("tour.try")}</button>`}
      <button class="button button-primary" type="button" data-tour-go="${last ? "end" : "next"}" data-key="tour-next">${t(last ? "tour.finish" : "tour.next")}</button>
    </div>`);
}

function endTour() {
  state.tour = null;
  $("tour").hidden = true;
  delete $("app").dataset.tour;
  updateLayout();
  $("tour-button").focus();
}

function moveTour(action) {
  if (action === "end") endTour();
  else if (action === "try") openTool(TOUR[state.tour] === "cmms" ? "orders" : "passport");
  else goToStep(state.tour + (action === "next" ? 1 : -1));
}

// ---------------------------------------------------------------- Facility identity

function brandChanged() {
  renderBrand();
  renderKpis();
  if ($("passport-dialog").open) renderPassport();
}

function renderBrandForm() {
  const { logo, notice } = state.brandDraft;
  $("brand-preview").hidden = !logo;
  if (logo) $("brand-preview").src = logo;
  $("brand-remove").hidden = !logo;
  $("brand-reset").hidden = !state.brand.name && !state.brand.logo;
  $("brand-hint").textContent = t("brand.logoHint", { size: MAX_LOGO_MB });
  $("brand-notice").textContent = notice ? t(notice.key, { size: MAX_LOGO_MB }) : "";
  $("brand-notice").classList.toggle("is-error", Boolean(notice?.error));
}

function openBrand() {
  state.brandDraft = { logo: state.brand.logo, notice: null };
  $("brand-form").elements.name.value = state.brand.name;
  renderBrandForm();
  $("brand-dialog").showModal();
}

async function pickLogo(file) {
  const draft = state.brandDraft;
  try {
    if (file.size > MAX_LOGO_MB * 1024 * 1024) throw new Error("The image is too large");
    Object.assign(draft, { logo: await logoFromFile(file), notice: null });
  } catch (error) {
    console.error(error);
    draft.notice = { key: "brand.badLogo", error: true };
  }
  renderBrandForm();
}

function saveBrand(brand) {
  state.brand = createBrand(brand);
  const saved = savePreference(BRAND_KEY, JSON.stringify(state.brand));
  brandChanged();
  if (saved) $("brand-dialog").close();
  else {
    state.brandDraft = { logo: state.brand.logo, notice: { key: "brand.notSaved", error: true } };
    renderBrandForm();
  }
}

const hasBrand = () => Boolean(state.brand.name || state.brand.logo);
const documentBrand = () => hasBrand() && html`<div class="document-brand">${state.brand.logo && html`<img src="${state.brand.logo}" alt="">`}<b dir="auto">${state.brand.name}</b></div>`;
const visionFooter = () => html`<footer class="report-vision"><span class="vision-mark" aria-hidden="true">2040</span><div><b>${t("vision2040.badge")} • ${t("vision2040.reference")}</b><small>${t("vision2040.note")}</small></div></footer>`;

// ---------------------------------------------------------------- Asset tree

function renderAssetTree() {
  const counts = countByStatus(assessments);
  show($("asset-filters"), html`
    <button type="button" data-filter="" data-key="filter-all" aria-pressed="${String(state.filter === null)}">${t("assets.all")} <b>${assessments.length}</b></button>
    ${STATUSES.map((status) => html`<button type="button" data-filter="${status}" data-key="filter-${status}" aria-pressed="${String(state.filter === status)}" style="--status:${COLORS[status]}"><i></i>${t(`kpi.${status}`)} <b>${counts[status]}</b></button>`)}`);

  const query = state.query.trim().toLowerCase();
  const matches = ({ asset, status }) => (!state.filter || status === state.filter)
    && `${asset.tag} ${asset.id} ${asset.name.ar} ${asset.name.en} ${asset.material.name}`.toLowerCase().includes(query);
  const groups = AREAS
    .map((area) => ({ area, items: assessments.filter((item) => item.asset.area === area.id && matches(item)), total: assessments.filter((item) => item.asset.area === area.id).length }))
    .filter(({ items }) => items.length);
  show($("asset-tree"), groups.length
    ? html`${groups.map(({ area, items, total }) => html`
      <details data-key="area-${area.id}" open>
        <summary>${icon("chevron")}<span>${localized(area.name)}</span><small>${t("assets.count", { shown: items.length, total })}</small></summary>
        ${items.map(({ asset, points, governing, status }) => html`
          <button type="button" class="asset-row" data-asset="${asset.id}" data-key="asset-${asset.id}" aria-current="${state.selected?.id === asset.id}">
            <span class="mini-stack is-${asset.kind}" aria-hidden="true">${points.map((point) => html`<i style="background:${pointColor(point)}"></i>`)}</span>
            <span class="asset-name"><b dir="ltr">${asset.tag}</b><span>${localized(asset.name)}</span></span>
            <span class="asset-state">${statusChip(status)}<small>${points.some((point) => point.reading.cui) ? "CUI" : lifeText(governing.rul)}</small></span>
          </button>`)}
      </details>`)}`
    : html`<p class="empty">${t("assets.none")}</p>`);
}

// ---------------------------------------------------------------- Inspector

function thicknessChart(asset, index) {
  const readings = asset.points[index].readings;
  const { minimum, alert } = assessmentOf(asset.id).points[index];
  const values = readings.map((reading) => reading.thickness);
  const low = Math.min(minimum, ...values), high = Math.max(alert, ...values);
  const margin = (high - low) * 0.18 || 1;
  const x = (quarter) => 42 + quarter * 82;
  const y = (value) => 22 + ((high + margin - value) / (high - low + 2 * margin)) * 116;
  const line = values.map((value, quarter) => `${x(quarter)},${y(value).toFixed(1)}`).join(" ");
  const limit = (value, name, color) => html`
    <line x1="24" x2="306" y1="${y(value).toFixed(1)}" y2="${y(value).toFixed(1)}" stroke="${color}" stroke-dasharray="5 4"/>
    <text x="312" y="${(y(value) + 3.5).toFixed(1)}" fill="${color}">${name} ${formatNumber(value, 1)}</text>`;
  return html`<svg class="chart" viewBox="0 0 380 164" role="img" aria-label="${t("inspector.chartLabel", { values: values.join(", "), minimum: formatNumber(minimum, 1) })}">
    <defs><linearGradient id="fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#64dcc4" stop-opacity=".34"/><stop offset="1" stop-color="#64dcc4" stop-opacity="0"/></linearGradient></defs>
    <polygon points="${x(0)},140 ${line} ${x(3)},140" fill="url(#fade)"/>
    ${limit(alert, t("inspector.alertLine"), COLORS.watch)}${limit(minimum, "T-min", COLORS.critical)}
    <polyline points="${line}" fill="none" stroke="#64dcc4" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
    ${values.map((value, quarter) => html`
      <circle cx="${x(quarter)}" cy="${y(value).toFixed(1)}" r="${quarter === state.quarter ? 6 : 3.5}" fill="${readings[quarter].cui ? COLORS.critical : quarter === state.quarter ? "#eafffa" : "#64dcc4"}" stroke="#0a1822" stroke-width="2"/>
      <text class="chart-value" x="${x(quarter)}" y="${(y(value) - 11).toFixed(1)}" text-anchor="middle">${formatNumber(value, 1)}</text>
      <text x="${x(quarter)}" y="158" text-anchor="middle" class="${quarter === state.quarter ? "is-active" : ""}">${QUARTERS[quarter]}</text>`)}
  </svg>`;
}

function renderInspector() {
  const panel = $("inspector");
  panel.hidden = !state.selected;
  if (!state.selected) return;
  const { asset, points, governing } = assessmentOf(state.selected.id);
  const point = points[state.selected.point];
  const climate = climateAt(HOME_REGION);
  const fastRul = point.shortTermRate > point.rate ? remainingLife(point.reading.thickness, point.minimum, point.shortTermRate) : null;
  const quarterKey = `${point.reading.date.slice(0, 4)}-${QUARTERS[state.quarter]}`;
  const atmosphere = state.archive?.mean(HOME_REGION, quarterKey);
  const size = asset.kind === "tank"
    ? html`<bdi dir="ltr">Ø ${asset.diameter} × ${formatNumber(asset.height, 1)} m</bdi>`
    : html`<bdi dir="ltr">Ø ${formatNumber(asset.outsideDiameter, 0)} mm • ${asset.pressure} MPa</bdi>`;
  const fact = (key, value) => html`<div><dt>${t(key)}</dt><dd>${value}</dd></div>`;
  const metric = (key, value, note) => html`<div class="metric"><span>${t(key)}</span><strong>${value}</strong><small>${note}</small></div>`;
  const perYear = (rate) => `${formatNumber(rate, 3)} mm/yr`;
  const scroll = panel.querySelector(".inspector-body")?.scrollTop ?? 0;
  const sameAsset = panel.dataset.asset === asset.id;

  show(panel, html`
    <div class="panel-head">
      <div><h2 id="inspector-title"><bdi dir="ltr">${asset.tag}</bdi> ${localized(asset.name)}</h2>
        <p>${statusChip(point.status)} ${point.reading.simulated && simulatedChip()} ${pointName(asset, point.index)} • ${QUARTERS[state.quarter]} • ${standard(asset)}</p></div>
      <button class="icon-button" type="button" data-close data-key="close" aria-label="${t("close")}">${icon("close")}</button>
    </div>
    <div class="inspector-body">
      <div class="metrics">
        ${metric("inspector.rul", lifeText(point.rul), fastRul === null ? standard(asset) : t("inspector.rulFast", { value: lifeText(fastRul) }))}
        ${metric("inspector.rate", measure(point.rate, "mm/yr", 3), point.shortTermRate === null
          ? t("inspector.longTerm", { years: formatNumber(point.years, 1) })
          : t("inspector.shortTerm", { rate: perYear(point.shortTermRate) }))}
        ${metric("inspector.next", point.status === "critical" ? t("inspector.now") : formatDate(point.nextInspection), t("inspector.nextRule", { standard: standard(asset) }))}
        ${metric("inspector.salt", climate ? html`<bdi dir="ltr">×${formatNumber(saltAcceleration(climate), 1)}</bdi>` : "—", t("inspector.saltNote"))}
      </div>
      <p class="action" style="--status:${COLORS[point.status]}"><b>${t("inspector.action")}</b>${recommendation(asset, point)}</p>
      <button class="button" type="button" data-inspect data-key="inspect">${icon("field")}${t("field.new")}</button>
      <a class="button button-dispatch" href="${whatsAppLink(assessAsset(asset, 3))}" target="_blank" rel="noopener noreferrer" data-key="dispatch">${icon("chat")}${t("dispatch.button")}</a>
      <button class="button" type="button" data-order data-key="order">${icon("order")}${t("cmms.button")}</button>
      <button class="button" type="button" data-passport data-key="passport">${icon("passport")}${t("passport.button")}</button>
      <button class="button" type="button" data-what-if data-key="what-if">${icon("scenario")}${t("scenario.button")}</button>

      <h3>${t(asset.kind === "tank" ? "inspector.courses" : "inspector.cmls")}</h3>
      <div class="shell is-${asset.kind}">
        ${points.map((item) => html`<button type="button" data-point="${item.index}" data-key="point-${item.index}" aria-pressed="${String(item.index === point.index)}" style="--status:${pointColor(item)}">
          <span>${pointName(asset, item.index)}${item.index === governing.index && html` <em>${t("inspector.governing")}</em>`}</span>
          <span>${item.reading.cui && html`<b class="cui-flag">CUI</b>`}${measure(item.reading.thickness, "mm", 1)}</span>
          <i style="width:${Math.max(3, Math.min(100, (100 * (item.reading.thickness - item.minimum)) / (item.nominal - item.minimum))).toFixed(0)}%"></i>
        </button>`)}
      </div>

      <h3>${t("vision.title")} • ${pointName(asset, point.index)}</h3>
      <div class="vision">${visionMarkup(asset, point.index, "inspector")}</div>

      <h3>${t("plan.title")} • ${pointName(asset, point.index)}</h3>
      ${planMarkup(asset, point.index)}

      <h3>${t("inspector.curve")} • ${pointName(asset, point.index)}</h3>
      ${thicknessChart(asset, point.index)}
      ${atmosphere && html`<p class="hint">${t("inspector.atmosphere", { quarter: QUARTERS[state.quarter], humidity: formatNumber(atmosphere.humidity), chloride: formatNumber(atmosphere.chloride), wetness: formatNumber(atmosphere.wetness, 1) })}</p>`}

      <h3>${t("inspector.thermal")}</h3>
      <figure class="thermal">
        <canvas width="384" height="160"></canvas>
        <figcaption><b>${t(!asset.insulated ? "inspector.thermalBare" : point.reading.cui ? "inspector.thermalWet" : "inspector.thermalDry")}</b><span>${t("inspector.thermalNote")}</span></figcaption>
      </figure>

      <h3>${t("inspector.identity")}</h3>
      <dl class="facts">
        ${fact("inspector.alloy", html`<bdi dir="ltr">${asset.material.name}</bdi>`)}
        ${fact("inspector.size", size)}
        ${fact("inspector.nominal", measure(point.nominal, "mm", 1))}
        ${fact("inspector.current", measure(point.reading.thickness, "mm", 1))}
        ${fact("inspector.minimum", measure(point.minimum, "mm", 1))}
        ${fact("inspector.service", html`${measure(asset.temperature, "°C")} • ${t(asset.insulated ? "inspector.insulated" : "inspector.bare")}`)}
        ${fact("inspector.inspected", html`${formatDate(point.reading.date)} • <bdi>${point.reading.method}</bdi>`)}
      </dl>
    </div>`);
  panel.dataset.asset = asset.id;
  panel.querySelector(".inspector-body").scrollTop = sameAsset ? scroll : 0;
  drawThermal(panel.querySelector(".thermal canvas"), asset, point, climate?.temperature_c ?? DEFAULT_AMBIENT_C);
}

const IRON_PALETTE = [[4, 3, 26], [58, 8, 112], [150, 18, 120], [216, 62, 60], [247, 148, 30], [253, 222, 92], [255, 253, 232]];
function ironColor(share) {
  const position = Math.min(0.9999, Math.max(0, share)) * (IRON_PALETTE.length - 1);
  const [a, b] = [IRON_PALETTE[Math.floor(position)], IRON_PALETTE[Math.floor(position) + 1]];
  return a.map((channel, i) => channel + (b[i] - channel) * (position % 1));
}

function drawThermal(canvas, asset, point, ambient) {
  const field = thermalField({ asset, index: point.index, reading: point.reading, ambient });
  const { columns, rows, values } = field;
  // A minimum span keeps sensor-like noise from looking like a hot spot on dry insulation.
  const low = field.low - 1, high = Math.max(field.high, field.low + 14);
  const source = new OffscreenCanvas(columns, rows);
  const pixels = new ImageData(columns, rows);
  let hottest = 0;
  values.forEach((value, i) => {
    if (value > values[hottest]) hottest = i;
    pixels.data.set([...ironColor((value - low) / (high - low)), 255], i * 4);
  });
  source.getContext("2d").putImageData(pixels, 0, 0);

  const context = canvas.getContext("2d");
  const { width, height } = canvas;
  const barLeft = width - 48;
  context.imageSmoothingQuality = "high";
  context.drawImage(source, 0, 0, width, height);
  context.fillStyle = "rgba(4, 10, 16, .55)";
  context.fillRect(barLeft - 8, 0, 56, height);
  for (let y = 0; y < height - 44; y += 1) {
    context.fillStyle = `rgb(${ironColor(1 - y / (height - 44)).map(Math.round)})`;
    context.fillRect(barLeft + 8, 22 + y, 14, 1);
  }
  context.font = "600 12px 'IBM Plex Sans Arabic', sans-serif";
  context.fillStyle = "#fff";
  context.direction = "ltr";
  context.fillText(`${high.toFixed(0)}°C`, barLeft, 15);
  context.fillText(`${low.toFixed(0)}°C`, barLeft, height - 8);

  if (!point.reading.cui) return;
  const x = ((hottest % columns) + 0.5) * (width / columns), y = (Math.floor(hottest / columns) + 0.5) * (height / rows);
  context.strokeStyle = "#fff";
  context.lineWidth = 1.5;
  context.beginPath();
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    context.moveTo(x + dx * 5, y + dy * 5);
    context.lineTo(x + dx * 14, y + dy * 14);
  }
  context.stroke();
  const label = `${values[hottest].toFixed(1)}°C`;
  context.fillStyle = "rgba(4, 10, 16, .7)";
  context.fillRect(x + 12, y - 26, context.measureText(label).width + 10, 18);
  context.fillStyle = "#fff";
  context.fillText(label, x + 17, y - 13);
}

// ---------------------------------------------------------------- Connection strip

const unsynced = () => state.records.filter((record) => !record.syncedAt).length;

/** Claims to be synced only after the cloud has answered and nothing is waiting. */
function cloudStatus() {
  if (state.sync === "setup") return "net.failed.setup";
  if (state.sync === "failed" || !cloud) return "net.failed.sync";
  return state.sync === "synced" && !unsynced() ? "net.synced" : "net.syncing";
}

function connectionStatus() {
  if (state.online === null) return "net.checking";
  if (!state.online) return "net.offline";
  return state.account ? cloudStatus() : "net.guest";
}

function renderConnection() {
  const { online, offlineReady, status, account } = state;
  const connection = connectionStatus();
  $("netbar").classList.toggle("is-online", online === true);
  $("netbar").classList.toggle("is-offline", online === false);
  $("netbar").classList.toggle("is-failed", connection.startsWith("net.failed"));
  $("net-status").textContent = t(connection);
  const count = unsynced();
  $("net-detail").textContent = [
    count && t(account ? "net.waiting" : "net.localOnly", { count }),
    online === false ? status && t("net.dataFrom", { time: formatDateTime(status.generated_at) }) : t(`net.${offlineReady}`),
  ].filter(Boolean).join(" • ");
  $("update-button").hidden = !applyUpdate;
  $("install-button").hidden = !install;
  $("account-label").textContent = account?.email ?? t("auth.signIn");
  $("account-button").setAttribute("aria-label", account ? `${t("auth.account")}: ${account.email}` : t("auth.signIn"));
  $("account-button").classList.toggle("is-signed-in", Boolean(account));
  renderAuth();
}

// ---------------------------------------------------------------- Account

const authInput = (name) => $("auth-form").elements[name];

function renderAuth() {
  const { account, auth: { mode, busy, notice } } = state;
  const guestReadings = account ? 0 : unsynced();
  $("auth-title").textContent = t("auth.title");
  $("auth-intro").textContent = t("auth.intro");
  $("auth-form").hidden = Boolean(account);
  $("auth-account").hidden = !account;
  for (const button of $("auth-modes").children) button.setAttribute("aria-pressed", String(button.dataset.authMode === mode));
  authInput("password").autocomplete = mode === "signIn" ? "current-password" : "new-password";
  $("auth-claim").textContent = guestReadings ? t("auth.claim", { count: guestReadings }) : "";
  $("auth-notice").textContent = notice ? t(notice.key, notice.params) : "";
  $("auth-notice").classList.toggle("is-error", Boolean(notice?.error));
  $("auth-submit").textContent = t(busy ? "auth.busy" : `auth.${mode}`);
  $("auth-submit").disabled = busy;
  if (account) {
    show($("auth-facts"), html`
      <div><dt>${t("auth.email")}</dt><dd><bdi dir="ltr">${account.email}</bdi></dd></div>
      <div><dt>${t("auth.cloud")}</dt><dd>${t(connectionStatus())}</dd></div>
      <div><dt>${t("auth.waiting")}</dt><dd>${unsynced()}</dd></div>`);
  }
}

function openAuth(notice = null) {
  state.auth.notice = notice;
  renderAuth();
  if (!$("auth-dialog").open) $("auth-dialog").showModal();
}

function rememberGuest() {
  if (!state.account) savePreference(GUEST_KEY, "1");
}

/** The dialog's own "close" event comes later, and a page reloaded before it would ask again. */
function closeAuth() {
  rememberGuest();
  $("auth-dialog").close();
}

/** Follows the saved session. Each account sees only its own readings, and the guest's readings pass to it. */
function adoptAccount() {
  const next = savedAccount(() => localStorage);
  if (next?.id === state.account?.id) return;
  if (state.account) {
    // Nothing from the previous account stays on the screen.
    state.imports = [];
    state.notice = null;
    state.selected = null;
    state.packets = [];
    state.photos = [];
    state.order.spots = null;
    Object.assign(state.mission, { waypoints: [], aside: [], history: [], applied: null, notice: null, crewNotice: null });
    routeChanged();
    if (!state.passport.checking) $("passport-dialog").close();
    $("order-dialog").close();
    showCard(null);
    fieldInput("thickness").value = "";
  }
  state.field.notice = null;
  Object.assign(state.vision, { notice: null, shown: null });
  Object.assign(state, { account: next, sync: null, keys: [], newKey: null });
  if (next) {
    try { queue.claim(next.id); } catch (error) { console.error("The guest readings could not be moved to the account.", error); }
    $("auth-dialog").close();
  }
  for (const photo of state.photos) photo.ownerId = next?.id ?? null;
  (next ? evidence.claim(next.id) : Promise.resolve())
    .catch((error) => console.warn("The guest photos could not be moved to the account.", error)).then(loadPhotos);
  photosChanged();
  refreshRecords();
  renderSelection();
  updateLayout();
  runSync();
  followAccount();
}

async function submitAuth() {
  const { mode } = state.auth;
  const email = authInput("email").value.trim(), password = authInput("password").value;
  const fail = (key) => { state.auth.notice = { key, error: true }; };
  if (state.auth.busy) return;
  if (!email || !authInput("email").validity.valid || !password) fail("auth.error.empty");
  else if (mode === "signUp" && password.length < MIN_PASSWORD) fail("auth.error.short");
  else if (!cloud) fail("auth.error.network");
  else {
    state.auth.busy = true;
    state.auth.notice = null;
    renderAuth();
    const { data, error } = mode === "signIn"
      ? await cloud.auth.signInWithPassword({ email, password })
      : await cloud.auth.signUp({ email, password, options: { emailRedirectTo: new URL("./", location.href).href } });
    state.auth.busy = false;
    if (error) {
      console.error(error);
      fail(authProblem(error));
    } else {
      authInput("password").value = "";
      if (!data.session) state.auth = { mode: "signIn", busy: false, notice: { key: "auth.checkEmail", params: { email } } };
      adoptAccount();
    }
  }
  renderAuth();
}

async function signOut() {
  const count = unsynced();
  if (count && !window.confirm(t("auth.confirmSignOut", { count }))) return;
  $("auth-dialog").close();
  // "local" leaves the account's other devices signed in. Without a connection only this device can forget the session.
  if (cloud && state.online) await cloud.auth.signOut({ scope: "local" });
  forgetAccount(() => localStorage);
  adoptAccount();
}

async function startAccount() {
  if (!cloud) return;
  cloud.auth.onAuthStateChange(() => { setTimeout(adoptAccount); });
  const { error } = await cloud.auth.initialize();
  // The code stays in the address when an email link is opened in a different browser from the one that asked for it.
  const linkFailed = Boolean(error) || new URLSearchParams(location.search).has("code");
  if (linkFailed) history.replaceState(null, "", location.pathname);
  adoptAccount();
  if (!stopFollowing) followAccount();
  if (!state.account && !$("passport-dialog").open && (linkFailed || !readPreference(GUEST_KEY))) openAuth(linkFailed ? { key: "auth.linkFailed", error: true } : null);
}

// ---------------------------------------------------------------- Field inspection

const fieldInput = (name) => $("field-form").elements[name];
const fieldAsset = () => state.assets.find((asset) => asset.id === state.field.assetId);
const readField = () => ({
  assetId: state.field.assetId, point: state.field.point, thickness: parseThickness(fieldInput("thickness").value),
  method: fieldInput("method").value, date: state.field.date ?? today(), cui: fieldInput("cui").checked,
});
/** The reading that a new one dated `date` would replace. */
const recordedReading = ({ point, date }) => fieldAsset().points[point].readings[date ? quarterOf(date) : 3];

function renderFieldForm() {
  const asset = fieldInput("asset"), method = fieldInput("method");
  const chosen = method.value || METHODS[0];
  show(asset, html`${AREAS.map((area) => html`<optgroup label="${localized(area.name)}">
    ${state.assets.filter((item) => item.area === area.id).map((item) => html`<option value="${item.id}">${item.tag} • ${localized(item.name)}</option>`)}</optgroup>`)}`);
  show(method, html`${METHODS.map((name) => html`<option value="${name}">${t(`field.method.${name}`)}</option>`)}`);
  method.value = chosen;
}

/** Points the form at a spot. The CUI box starts from the last finding, so moisture is only cleared on purpose. */
function aimField(assetId, point) {
  state.field.assetId = assetId;
  state.field.point = point;
  fieldInput("cui").checked = recordedReading(readField()).cui;
  if (state.tab === "field") renderField();
}

/** After the date or the readings change: a finding on record ticks the CUI box again, and nothing unticks it. */
function keepMoisture() {
  if (recordedReading(readField()).cui) fieldInput("cui").checked = true;
}

function renderFieldPreview() {
  const input = readField();
  const asset = fieldAsset();
  const problem = findProblem(input, asset);
  const row = (key, value) => html`<div><dt>${key}</dt><dd>${value}</dd></div>`;
  const recorded = recordedReading(input);
  const empty = fieldInput("thickness").value.trim() === "";
  if (problem && !(empty && problem.key === "field.badThickness")) {
    show($("field-preview"), html`<p class="caution">${t(problem.key, problem.params)}</p>`);
    return;
  }
  if (empty) {
    show($("field-preview"), html`<dl class="facts">
      ${row(t("field.current"), measure(recorded.thickness, "mm", 1))}
      ${row("T-min", measure(assessmentOf(asset.id).points[input.point].minimum, "mm", 1))}</dl>`);
    return;
  }
  const result = assessWith(asset, input);
  show($("field-preview"), html`<dl class="facts">
      ${row(t("field.after"), statusChip(result.status))}
      ${row(t("inspector.rul"), lifeText(result.rul))}
      ${row(t("inspector.rate"), measure(result.rate, "mm/yr", 3))}
      ${row("T-min", measure(result.minimum, "mm", 1))}</dl>
    ${input.date < recorded.date ? html`<p class="caution">${t("field.older", { date: formatDate(recorded.date) })}</p>`
      : input.thickness > recorded.thickness && html`<p class="caution">${t("field.thicker", { value: formatNumber(recorded.thickness, 1) })}</p>`}`);
}

function renderFieldQueue() {
  const records = [...state.records].sort((a, b) => b.createdAt - a.createdAt);
  show($("field-queue"), html`
    <h3>${t("field.queue")}${records.length > 0 && ` (${records.length})`}</h3>
    ${records.length ? html`<ul class="queue">${records.map((record) => {
      const asset = state.assets.find((item) => item.id === record.assetId);
      const { thickness, method, date, cui } = record.reading;
      const label = { tag: asset?.tag ?? record.assetId, point: asset ? pointName(asset, record.point) : record.point + 1 };
      return html`<li><div><span><b dir="ltr">${label.tag}</b> • ${label.point} • ${measure(thickness, "mm", 1)}</span>
          <small>${formatDate(date)} • <bdi>${method}</bdi>${cui && " • CUI"}</small></div>
        <span class="queue-state ${record.syncedAt ? "is-synced" : ""}">${t(record.syncedAt ? "field.synced" : state.account ? "field.waiting" : "field.local")}</span>
        <button class="icon-button" type="button" data-delete="${record.id}" aria-label="${t("field.delete", label)}">${icon("trash")}</button></li>`;
    })}</ul>
    <div class="button-row">
      <button class="button" type="button" data-queue="export" data-key="export">${icon("download")}${t("field.export")}</button>
      ${state.account && html`<button class="button" type="button" data-queue="sync" data-key="sync">${icon("sync")}${t("field.sync")}</button>`}
    </div>` : html`<p class="hint">${t("field.empty")}</p>`}
    <p class="hint">${t(state.account ? "field.autoSync" : "field.guest")}</p>`);
}

function renderField() {
  const { assetId, point, date, notice } = state.field;
  const asset = fieldAsset();
  const now = today();
  fieldInput("asset").value = assetId;
  $("field-point-label").textContent = t(asset.kind === "tank" ? "field.course" : "field.cml");
  show($("field-points"), html`${assessmentOf(assetId).points.map((item) => html`<label style="--status:${COLORS[item.status]}">
    <input type="radio" name="point" value="${item.index}" data-key="field-point-${item.index}" aria-label="${pointName(asset, item.index)}" ${item.index === point && html`checked`}>${item.index + 1}</label>`)}`);
  fieldInput("date").max = now;
  fieldInput("date").value = date ?? now;
  fieldInput("cui").disabled = !asset.insulated;
  $("field-notice").textContent = notice ? t(notice.key, { ...notice.params, point: notice.at && pointName(...notice.at) }) : "";
  $("field-notice").classList.toggle("is-error", Boolean(notice?.error));
  renderFieldPreview();
  renderFieldVision();
  renderFieldQueue();
}

/** Demo data, then CSV imports, telemetry and field readings from the oldest inspection to the newest. */
function rebuildAssets() {
  state.assets = createAssets();
  applyInspections(state.assets, oldestFirst([
    ...state.imports, ...state.packets.map(({ update }) => update), ...toUpdates(state.records, state.assets),
  ]));
  keepMoisture();
}

const accountRecords = () => queue.of(state.account?.id ?? null);

function refreshRecords() {
  state.records = accountRecords();
  rebuildAssets();
  assess();
  renderConnection();
}

function saveReading() {
  const input = readField();
  const asset = fieldAsset();
  const problem = findProblem(input, asset);
  if (problem) {
    state.field.notice = { ...problem, error: true };
    renderField();
    fieldInput(problem.key === "field.badDate" ? "date" : "thickness").focus();
    return;
  }
  const record = createRecord(input, { ownerId: state.account?.id, offline: state.online === false });
  try {
    queue.add(record);
  } catch (error) {
    console.error(error);
    state.field.notice = { key: "field.notSaved", error: true };
    renderField();
    return;
  }
  // Asks the browser not to clear this site's storage when the device runs low on space.
  navigator.storage?.persist?.().catch(() => { /* best effort */ });
  fieldInput("thickness").value = "";
  stopPlaying();
  state.quarter = quarterOf(input.date);
  state.records = accountRecords();
  rebuildAssets();
  const governs = recordedReading(input).date === input.date;
  state.field.notice = { key: governs ? "field.saved" : "field.savedOlder", params: { tag: asset.tag, value: input.thickness }, at: [asset, input.point] };
  assess();
  if (!singlePanelLayout.matches) selectAsset(input.assetId, input.point);
  $("field-notice").scrollIntoView({ block: "nearest" });
  renderConnection();
  runSync();
}

function deleteReading(id) {
  const record = state.records.find((item) => item.id === id);
  const asset = state.assets.find((item) => item.id === record.assetId);
  if (!window.confirm(t(record.syncedAt ? "field.confirmDeleteSynced" : "field.confirmDelete", { tag: asset?.tag ?? record.assetId, point: asset ? pointName(asset, record.point) : record.point + 1 }))) return;
  queue.remove(id);
  state.field.notice = null;
  refreshRecords();
  $("panel").focus({ preventScroll: true });
}

const exportReadings = () => saveFile(toCsv(state.records, state.assets), MIME.csv, `rasd-field-readings-${today()}.csv`);

async function runSync() {
  clearTimeout(syncRetry);
  if (!cloud || !state.account || !state.online) return;
  if (syncing) { syncAgain = true; return; }
  const { id } = state.account;
  syncing = true;
  syncAgain = false;
  const result = await syncReadings({ client: cloud, queue, assets: state.assets, ownerId: id });
  syncing = false;
  if (state.account?.id === id) state.sync = result;
  state.records = accountRecords();
  renderConnection();
  if (shownTab() === "field") renderFieldQueue();
  if (syncAgain) runSync();
  else if (result !== "synced") syncRetry = setTimeout(runSync, SYNC_RETRY_MS);
}

// ---------------------------------------------------------------- Climate

const isBriefingCurrent = () => state.insights && state.status && state.insights.generated_at === state.status.generated_at;

function historyChart(regionId) {
  if (state.archiveFailed) return html`<p class="hint">${t("climate.archiveFailed")}</p>`;
  if (!state.archive) return html`<p class="hint">${t("climate.loading")}</p>`;
  const bars = state.archive.months.map((month) => ({ month, value: state.archive.mean(regionId, month)?.[state.metric] ?? 0 }));
  const peak = Math.max(...bars.map(({ value }) => value), 0.1);
  const unit = ARCHIVE_METRICS[state.metric];
  const digits = state.metric === "wetness" ? 1 : 0;
  const quarterOf = (month) => Math.ceil(Number(month.slice(5)) / 3) - 1;
  return html`
    <div class="segmented" role="group" aria-label="${t("climate.history")}">
      ${Object.keys(ARCHIVE_METRICS).map((metric) => html`<button type="button" data-metric="${metric}" data-key="metric-${metric}" aria-pressed="${String(metric === state.metric)}">${t(`climate.metric.${metric}`)}</button>`)}
    </div>
    <ol class="history">${bars.map(({ month, value }) => html`
      <li class="${quarterOf(month) === state.quarter ? "is-active" : ""}" title="${formatMonth(month, "long")}: ${formatNumber(value, digits)} ${unit}">
        <b dir="ltr">${formatNumber(value, digits)}</b><i style="height:${Math.max(2, (100 * value) / peak).toFixed(0)}%"></i><span>${getLanguage() === "ar" ? month.slice(5) : formatMonth(month)}</span></li>`)}</ol>
    <p class="hint" dir="ltr">${unit}</p>`;
}

function regionDetail(location) {
  const fact = (key, value, note) => html`<div><dt>${t(key)}</dt><dd>${value}${note && html`<small>${note}</small>`}</dd></div>`;
  const notes = getLanguage() === "ar" ? location.notes : englishNotes(location);
  return html`
    <dl class="facts">
      ${fact("climate.temperature", measure(location.temperature_c, "°C", 1))}
      ${fact("climate.humidity", measure(location.humidity_percent, "%"))}
      ${fact("climate.wind", measure(location.wind_speed_kmh, "km/h"), t("climate.windFrom", { origin: seaName(location.wind_origin) }))}
      ${fact("climate.salinity", html`<bdi dir="ltr">${formatNumber(location.marine_salinity_index)} / 100</bdi>`)}
      ${fact("climate.chloride", measure(location.chloride_24h_mg_m2_day, "mg/m²·day"), t("climate.ofMean", { value: formatNumber((100 * location.chloride_24h_mg_m2_day) / location.annual_chloride_mg_m2_day) }))}
      ${fact("climate.wetness", measure(location.annual_tow_hours, "h"))}
      ${fact("inspector.salt", html`<bdi dir="ltr">×${formatNumber(saltAcceleration(location), 1)}</bdi>`)}
    </dl>
    <table class="metals">
      <thead><tr><th>${t("climate.metal")}</th><th>${t("climate.rate")} <bdi dir="ltr">µm/yr</bdi></th><th>${t("climate.range")}</th><th>${t("climate.category")}</th></tr></thead>
      <tbody>${METALS.map(([metal, category]) => html`<tr><td>${t(`climate.${metal}`)}</td><td><bdi dir="ltr">${formatNumber(location[`${metal}_um_per_year`], 1)}</bdi></td>
        <td><bdi dir="ltr">${location.uncertainty_range[metal].um_per_year.map((value) => formatNumber(value, 1)).join("–")}</bdi></td><td>${categoryBadge(location[category])}</td></tr>`)}</tbody>
    </table>
    <h4>${t("climate.history")}</h4>
    ${historyChart(location.location_id)}
    ${notes.map((note) => html`<p class="hint">${note}</p>`)}
    <button type="button" class="button" data-fly="${location.location_id}" data-key="fly">${icon("pin")}${t("climate.fly")}</button>`;
}

function renderClimate() {
  const target = $("climate");
  if (!state.status) {
    show(target, state.dataFailed
      ? html`<p class="notice is-error">${t("climate.failed")}</p><button type="button" class="button" data-retry>${t("climate.retry")}</button>`
      : html`<p class="hint">${t("climate.loading")}</p>`);
    return;
  }
  const { locations, comparison } = state.status;
  const briefing = getLanguage() === "ar" && isBriefingCurrent() ? state.insights : getLanguage() === "en" ? englishBriefing(state.status, regionName) : null;
  const ranked = comparison.ranking_by_carbon_steel_rate.map(({ location_id: id }) => climateAt(id));
  const top = ranked[0].carbon_steel_um_per_year;
  const alerts = locations.flatMap((item) => item.alerts.map((alert) => ({ ...alert, id: item.location_id })));
  show(target, html`
    ${alerts.map((alert) => html`<p class="alert">${icon("alert")}<span><b>${t(`alert.${alert.type}`)}</b> ${regionName(alert.id)} • <bdi dir="ltr">${formatNumber(alert.value)} &ge; ${formatNumber(alert.threshold)} ${alert.type === "salt_spray" ? "mg/m²·day" : "h"}</bdi></span></p>`)}
    ${briefing && html`<details class="briefing" data-key="briefing" open>
      <summary>${icon("chevron")}<span>${t("climate.briefing")}</span></summary>
      <p class="headline">${briefing.headline}</p>
      <h4>${t("climate.findings")}</h4><ul>${briefing.key_findings.map((text) => html`<li>${text}</li>`)}</ul>
      <h4>${t("climate.actions")}</h4><ul>${briefing.priority_actions.map((text) => html`<li>${text}</li>`)}</ul>
    </details>`}
    <h3>${t("climate.ranking")}</h3>
    <div class="regions">${ranked.map((location) => {
      const id = location.location_id;
      const open = state.region === id;
      return html`<article class="region-card ${open ? "is-open" : ""}">
        <button type="button" data-open-region="${id}" data-key="open-${id}" aria-expanded="${String(open)}">
          <span class="region-card-name">${localized(region(id).short)}${location.alerts.length > 0 && html`<i class="alert-dot" title="${t("kpi.alerts")}"></i>`}</span>
          <span class="region-card-now" dir="ltr">${formatNumber(location.temperature_c)}°C · ${location.humidity_percent}% · ${formatNumber(location.wind_speed_kmh)} km/h</span>
          ${categoryBadge(location.estimated_iso_9223_category)}
          <span class="region-card-bar"><i style="width:${((100 * location.carbon_steel_um_per_year) / top).toFixed(0)}%"></i></span>
          <span class="region-card-rate" dir="ltr">${formatNumber(location.carbon_steel_um_per_year)} µm/yr</span>
        </button>
        ${open && html`<div class="region-detail">${regionDetail(location)}</div>`}
      </article>`;
    })}</div>
    <p class="hint">${t("climate.disclaimer")}</p>`);
}

// ---------------------------------------------------------------- Money

const omr = (value) => (getLanguage() === "ar"
  ? html`<bdi>${html`<bdi dir="ltr">${formatNumber(value)}</bdi>`} <small>ر.ع.</small></bdi>`
  : html`<bdi dir="ltr"><small>OMR</small> ${formatNumber(value)}</bdi>`);
const usd = (value) => html`<bdi dir="ltr">${value < 0 ? "−" : ""}$${formatNumber(Math.abs(value) * OMR_PER_USD)}</bdi>`;

// ---------------------------------------------------------------- Data and report

function renderData() {
  const notice = $("import-notice");
  const file = state.notice?.params?.file ?? t("data.sampleName");
  notice.textContent = state.notice ? t(state.notice.key, { ...state.notice.params, file }) : "";
  notice.classList.toggle("is-error", Boolean(state.notice?.error));
  $("reset-button").hidden = !state.imports.length;
  renderGateway();
  $("archive-size").textContent = state.archive ? t("data.archive", { rows: formatNumber(state.archive.rows) }) : "";
}

// ---------------------------------------------------------------- Telemetry gateway

function streamState() {
  if (!state.account) return "guest";
  if (state.online === false) return "offline";
  return state.stream ?? "connecting";
}

const packetAsset = (packet) => state.assets.find((asset) => asset.id === packet.update.assetId);
/** Status of the measured spot in the packet's own quarter. */
function packetStatus(packet) {
  const { point, quarter } = packet.update;
  return assessAsset(packetAsset(packet), quarter).points[point].status;
}

function packetLine(packet) {
  const asset = packetAsset(packet), { point, reading } = packet.update;
  return html`<code dir="ltr">${asset.tag} · ${asset.kind === "tank" ? "C" : "CML"}${point + 1} · ${formatNumber(reading.thickness, 2)} mm${reading.cui && " · CUI"}</code>`;
}

function renderGateway() {
  const stream = streamState();
  $("gateway-state").textContent = t(`gateway.state.${stream}`);
  $("gateway-state").dataset.state = stream;
  $("webhook-url").textContent = WEBHOOK_URL;
  $("follow-packets").checked = readPreference(FOLLOW_KEY) !== "0";
  const packets = recentPackets(state.packets);
  show($("gateway-log"), html`
    <h4>${t("gateway.log")}</h4>
    ${packets.length ? html`<ol class="ticker">${packets.map((packet) => html`<li>
      <button type="button" data-packet="${packet.id}" data-key="packet-${packet.id}" style="--status:${COLORS[packetStatus(packet)]}">
        <span><time datetime="${new Date(packet.receivedAt).toISOString()}">${formatPacketTime(packet.receivedAt)}</time>${packet.simulated ? simulatedChip() : html`<bdi>${packet.deviceId}</bdi>`}</span>
        <span>${packetLine(packet)}<small>${t("gateway.rul", { value: lifeText(packetLife(packetAsset(packet), packet.update)) })}</small></span>
      </button></li>`)}</ol>` : html`<p class="hint">${t("gateway.empty")}</p>`}
    <p class="hint">${t("gateway.logNote")}</p>
    ${state.packets.some(({ simulated }) => simulated) && html`<button class="button" type="button" data-clear-simulated data-key="clear-simulated">${icon("trash")}${t("gateway.clear")}</button>`}`);

  $("gateway-keys").hidden = !state.account || state.stream === "setup";
  show($("key-list"), html`
    ${state.newKey && html`<p class="caution">${t("gateway.newKey")}</p><div class="copy-row"><code id="new-key" dir="ltr" tabindex="0">${state.newKey}</code>
      <button class="icon-button" type="button" data-copy="new-key" data-key="copy-key" aria-label="${t("gateway.copy")}">${icon("copy")}</button></div>`}
    <ul class="queue">${state.keys.map(({ id, name, created_at: created }) => html`<li><div><bdi>${name}</bdi><small>${formatDate(created)}</small></div>
      <button class="icon-button" type="button" data-revoke="${id}" aria-label="${t("gateway.revoke", { name })}">${icon("trash")}</button></li>`)}</ul>`);
  const notice = state.gatewayNotice;
  $("gateway-notice").textContent = notice ? t(notice.key) : "";
  $("gateway-notice").classList.toggle("is-error", Boolean(notice?.error));
}

/** Latest packet, shown on the map for a while. */
function showCard(packet) {
  clearTimeout(cardTimer);
  const card = $("telemetry-card");
  if (!packet) return card.replaceChildren();
  cardTimer = setTimeout(() => showCard(null), CARD_MS);
  return show(card, html`<button type="button" class="glass" data-packet="${packet.id}" style="--status:${COLORS[packetStatus(packet)]}">
    <b>${icon("radar")}${t("gateway.received")}${packet.simulated && simulatedChip()}</b>${packetLine(packet)}
    <small>${formatPacketTime(packet.receivedAt)} • ${t("gateway.rul", { value: lifeText(packetLife(packetAsset(packet), packet.update)) })}</small></button>`);
}

/** Someone who is filling in a form keeps the screen; the radar and the log still show the reading. */
function mayFollow() {
  const typing = document.activeElement?.matches('select, textarea, input:not([type="checkbox"], [type="radio"], [type="range"], [type="file"])');
  return readPreference(FOLLOW_KEY) !== "0" && !typing && !fieldInput("thickness").value && !document.querySelector("dialog[open]")
    && performance.now() - lastFollow > FOLLOW_INTERVAL_MS;
}

function openPacket({ update: { assetId, point, quarter } }) {
  stopPlaying();
  const moved = state.selected?.id !== assetId;
  state.quarter = quarter;
  assess();
  selectAsset(assetId, point);
  if (!moved) twin?.focusAsset(assessmentOf(assetId).asset);
}

/** Adds packets that are not known yet. `present` shows the newest one: camera, radar and card. */
function receivePackets(packets, present, follow = mayFollow) {
  const known = new Set(state.packets.map(({ id }) => id));
  const fresh = [...new Map(packets.map((packet) => [packet.id, packet])).values()].filter(({ id }) => !known.has(id));
  if (!fresh.length) return;
  state.packets = keepPackets([...state.packets, ...fresh]);
  rebuildAssets();
  const packet = present && fresh.reduce((newest, item) => (item.receivedAt > newest.receivedAt ? item : newest));
  if (packet && follow()) {
    lastFollow = performance.now();
    openPacket(packet);
  } else assess();
  if (!packet) return;
  showCard(packet);
  twin?.pulse(packetAsset(packet), packet.update.point, COLORS[packetStatus(packet)]);
}

function pingRobot() {
  receivePackets([receiveSimulated(simulatePacket(assessments, state.selected?.id), state.assets)], true, () => true);
  // On a small screen the inspector has just replaced the button that had the focus.
  if (!document.activeElement?.getClientRects().length) $("inspector").focus({ preventScroll: true });
}

function clearSimulated() {
  state.packets = state.packets.filter(({ simulated }) => !simulated);
  showCard(null);
  rebuildAssets();
  assess();
  $("ping-button").focus();
}

/** Follows the live stream of the signed-in account, and drops the previous one. */
function followAccount() {
  stopFollowing?.();
  stopFollowing = null;
  Object.assign(state, { stream: null, gatewayNotice: null });
  if (state.account && cloud) {
    state.stream = "connecting";
    stopFollowing = followTelemetry(cloud, state.account.id, {
      onRows: (rows, live) => receivePackets(rows.map((row) => packetFromRow(row, state.assets)).filter(Boolean), live),
      onState(stream) { state.stream = stream; renderGateway(); },
    });
    changeKeys(async () => {}, true);
  }
  renderGateway();
}

/**
 * Runs `change`, then reads the keys again. `change` returns the new key, null to hide the last one, or nothing to leave it.
 * A failed first read stays quiet: the stream state already explains it.
 */
async function changeKeys(change, quiet = false) {
  const owner = state.account?.id;
  state.gatewayNotice = null;
  try {
    const key = await change(owner);
    if (state.account?.id !== owner) return false;
    // Shown before the list is read again: this is the only copy, and the next request can fail.
    if (key !== undefined) state.newKey = key;
    renderGateway();
    const keys = await listDeviceKeys(cloud, owner);
    if (state.account?.id !== owner) return false;
    state.keys = keys;
  } catch (error) {
    if (state.account?.id !== owner) return false;
    if (!quiet) {
      console.error("The device keys could not be changed.", error);
      state.gatewayNotice = { key: "gateway.keysFailed", error: true };
    }
  }
  renderGateway();
  return !state.gatewayNotice;
}

async function copyText(id) {
  try {
    await navigator.clipboard.writeText($(id).textContent);
    state.gatewayNotice = { key: "gateway.copied" };
  } catch {
    getSelection().selectAllChildren($(id));
    state.gatewayNotice = { key: "gateway.copyFailed", error: true };
  }
  $("gateway-notice").textContent = t(state.gatewayNotice.key);
  $("gateway-notice").classList.toggle("is-error", Boolean(state.gatewayNotice.error));
}

// ---------------------------------------------------------------- Visual inspection, maintenance plan and work orders

const accountPhotos = (photos) => photos.filter((photo) => photo.ownerId === (state.account?.id ?? null));
const latestPhoto = (assetId, point) => photosAt(state.photos, assetId, point).at(-1) ?? null;
/** State after the last survey. Plans and orders look ahead, so the timeline does not change them. */
const latestAssessment = (id) => assessAsset(state.assets.find((asset) => asset.id === id), 3);
const photoLabels = (photo) => {
  const asset = state.assets.find((item) => item.id === photo.assetId);
  return { tag: asset.tag, point: pointName(asset, photo.point), grade: photo.grade, date: formatDate(photo.date) };
};
const gradeBadge = (grade) => html`<b class="grade" style="--grade:${GRADE_COLORS[grade]}">Ri ${grade}</b>`;

function photosChanged() {
  twin?.setPhotos(latestPhotos(state.photos).map((photo) => (
    { ...photo, color: GRADE_COLORS[photo.grade], title: t("vision.open", photoLabels(photo)) })));
  renderInspector();
  if (shownTab() === "field") renderFieldVision();
  // A rust grade can make a wall due for coating.
  if (shownTab() === "scenario") { renderScenario(); drawTwin(); }
}

async function loadPhotos() {
  const owner = state.account?.id ?? null;
  let stored = [];
  try { stored = await evidence.all(); } catch (error) { console.warn("Stored photos are not available.", error); }
  if ((state.account?.id ?? null) !== owner) return;
  const known = new Set(stored.map(({ id }) => id));
  const valid = stored.filter(({ assetId, point }) => state.assets.find((asset) => asset.id === assetId)?.points[point]);
  state.photos = accountPhotos([...valid, ...state.photos.filter(({ id, unsaved }) => unsaved && !known.has(id))]);
  photosChanged();
}

function drawOn(width, height, paint) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.imageSmoothingQuality = "high";
  // Transparent areas would otherwise be read as black.
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  paint(context, canvas);
  return { canvas, context };
}
const scaled = (source, longest) => {
  const share = Math.min(1, longest / Math.max(source.width, source.height));
  return drawOn(source.width * share, source.height * share, (context, canvas) => context.drawImage(source, 0, 0, canvas.width, canvas.height));
};

/** Grades a decoded image and prepares the copies that are kept: the photo, the photo with its defects marked, and a thumbnail. */
function analysePhoto(source) {
  const { canvas, context } = scaled(source, ANALYSIS_SIZE);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
  const { mask, ...result } = gradeSurface(pixels);
  const thumb = drawOn(132, 108, (thumbContext, { width, height }) => {
    const share = Math.max(width / canvas.width, height / canvas.height);
    thumbContext.drawImage(canvas, (width - canvas.width * share) / 2, (height - canvas.height * share) / 2, canvas.width * share, canvas.height * share);
  }).canvas.toDataURL("image/jpeg", 0.75);
  const tints = [null, [255, 32, 32], [40, 120, 255]];
  mask.forEach((kind, index) => {
    if (kind) for (let i = 0; i < 3; i += 1) pixels.data[index * 4 + i] = pixels.data[index * 4 + i] * 0.35 + tints[kind][i] * 0.65;
  });
  context.putImageData(pixels, 0, 0);
  return { ...result, thumb, marked: canvas.toDataURL("image/jpeg", 0.8), image: scaled(source, PHOTO_SIZE).canvas.toDataURL("image/jpeg", 0.82) };
}

/** Grades a photo and pins it to the spot that was chosen when the photo was requested. `file` is null for a sample. */
async function inspectPhoto({ assetId, point }, file = null) {
  if (state.vision.busy) return;
  const ownerId = state.account?.id ?? null, at = `${assetId}:${point}`;
  const finish = (notice) => { Object.assign(state.vision, { busy: false, notice, at }); photosChanged(); };
  Object.assign(state.vision, { busy: true, notice: null, at, shown: null });
  photosChanged();
  let source, result;
  try {
    // Lets the browser show the busy state before the pixels are read.
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    if (file) {
      if (file.size > MAX_PHOTO_MB * 1024 * 1024) throw new Error("The photo is too large.");
      source = await createImageBitmap(file, { imageOrientation: "from-image" });
    } else {
      const { data, width, height } = sampleSurface(SAMPLES[state.vision.sample % SAMPLES.length]);
      source = drawOn(width, height, (context) => context.putImageData(new ImageData(data, width, height), 0, 0)).canvas;
      state.vision.sample += 1;
    }
    result = analysePhoto(source);
  } catch (error) {
    console.warn("The photo could not be graded.", error);
    return finish({ key: "vision.unreadable", params: { max: MAX_PHOTO_MB }, error: true });
  } finally {
    source?.close?.();
  }
  const photo = { id: createId(), ownerId, assetId, point, date: today(), createdAt: new Date().toISOString(), sample: !file, ...result };
  let saved = true;
  try {
    await evidence.add(photo);
    navigator.storage?.persist?.().catch(() => { /* best effort */ });
  } catch (error) {
    console.warn("The photo could not be stored.", error);
    saved = false;
    photo.unsaved = true;
  }
  // The account may have changed meanwhile; the photo stays with the one that took it.
  if ((state.account?.id ?? null) === ownerId) state.photos.push(photo);
  finish(saved ? { key: "vision.saved", params: { assetId, point } } : { key: "vision.notSaved", error: true });
}

async function deletePhoto(id) {
  const photo = state.photos.find((item) => item.id === id);
  if (!window.confirm(t("vision.confirmDelete", photoLabels(photo)))) return;
  try {
    if (!photo.unsaved) await evidence.remove(id);
    state.photos = state.photos.filter((item) => item.id !== id);
    Object.assign(state.vision, { notice: null, shown: null });
  } catch (error) {
    console.warn(error);
    Object.assign(state.vision, { notice: { key: "vision.deleteFailed", error: true }, at: `${photo.assetId}:${photo.point}` });
  }
  photosChanged();
}

/** The photo tools and evidence of one spot. `place` keeps focus keys apart between the form and the inspector. */
function visionMarkup(asset, point, place) {
  const { busy, notice, at, mask } = state.vision;
  const here = photosAt(state.photos, asset.id, point);
  const photo = here.find(({ id }) => id === state.vision.shown) ?? here.at(-1);
  const all = state.photos.filter(({ assetId }) => assetId === asset.id);
  const fact = (key, value) => html`<div><dt>${t(key)}</dt><dd>${value}</dd></div>`;
  const button = (action, symbol) => html`<button class="button" type="button" data-photo-action="${action}" data-key="${place}-${action}" ${busy && html`disabled`}>${icon(symbol)}${t(`vision.${action}`)}</button>`;
  const percent = (value) => html`<bdi dir="ltr">${formatNumber(value, 2)}%</bdi>`;
  return html`
    <p class="hint">${t("vision.hint")}</p>
    <div class="vision-buttons">${button("camera", "camera")}${button("upload", "upload")}${button("sample", "image")}</div>
    <p class="notice ${notice?.error && at === `${asset.id}:${point}` ? "is-error" : ""}" role="status">${busy ? t("vision.busy")
      : notice && at === `${asset.id}:${point}` && t(notice.key, { ...notice.params, tag: asset.tag, point: pointName(asset, point) })}</p>
    ${photo ? html`<figure class="evidence">
      <div class="evidence-image"><img src="${mask ? photo.marked : photo.image}" alt="${t("vision.alt", photoLabels(photo))}">${gradeBadge(photo.grade)}${photo.sample && html`<span class="chip-simulated">${t("vision.sampleTag")}</span>`}</div>
      <figcaption>
        <dl class="facts">
          ${fact("vision.grade", html`<bdi dir="ltr">Ri ${photo.grade}</bdi>`)}
          ${fact("vision.area", percent(photo.area))}
          ${fact("vision.kind", t(`vision.type.${photo.type}`))}
          ${photo.flaking > 0 && fact("vision.flaking", percent(photo.flaking))}
          ${fact("vision.spots", formatNumber(photo.spots))}
          ${fact("vision.date", formatDate(photo.date))}
        </dl>
        ${photo.warnings.map((warning) => html`<p class="caution">${t(`vision.warn.${warning}`)}</p>`)}
        <div class="button-row">
          <button class="button" type="button" data-photo-action="mask" data-key="${place}-mask" aria-pressed="${String(mask)}">${icon("layers")}${t("vision.mask")}</button>
          <button class="button" type="button" data-photo-delete="${photo.id}" data-key="${place}-delete">${icon("trash")}${t("vision.delete")}</button>
        </div>
        ${mask && html`<p class="hint">${t("vision.maskKey")}</p>`}
      </figcaption></figure>` : html`<p class="hint">${t("vision.none")}</p>`}
    ${all.length > 1 && html`<div class="gallery" role="group" aria-label="${t("vision.gallery")}">${[...all].reverse().map((item) => html`
      <button type="button" data-photo-open="${item.id}" data-key="${place}-photo-${item.id}" style="--grade:${GRADE_COLORS[item.grade]}" aria-pressed="${String(item === photo)}" aria-label="${t("vision.open", photoLabels(item))}">
        <img src="${item.thumb}" alt="">${pointName(asset, item.point)}</button>`)}</div>`}
    <p class="hint">${t("vision.note")}</p>`;
}

function renderFieldVision() {
  const { assetId, point } = state.field;
  const asset = fieldAsset();
  show($("field-vision"), html`<h3>${t("vision.title")}</h3><p class="hint">${t("vision.target", { tag: asset.tag, point: pointName(asset, point) })}</p>
    ${visionMarkup(asset, point, `field-${assetId}`)}`);
}

function planFor(asset, point, regionId) {
  return planMaintenance({
    asset, point, today: today(), profile: state.archive && seasonalProfile(state.archive, regionId),
    category: climateAt(regionId)?.estimated_iso_9223_category ?? null, grade: latestPhoto(asset.id, point.index)?.grade ?? null,
    rates: contractRates(state.scenario), patchBelow: COATING_LIFE_YEARS * state.scenario.coatingFactor,
  });
}

const monthYear = (month) => `${formatMonth(month, "long")} ${month.slice(0, 4)}`;
const windowText = ({ from, to }) => (from.slice(0, 4) === to.slice(0, 4)
  ? `${formatMonth(from, "long")} – ${monthYear(to)}` : `${monthYear(from)} – ${monthYear(to)}`);
const planWindow = (plan) => (plan.window ? windowText(plan.window) : t("plan.now", { date: formatDate(plan.finish) }));

function seasonChart(profile, plan) {
  const highest = (metric) => Math.max(...profile.map((item) => item[metric]), 0.1);
  const humidity = highest("humidity"), chloride = highest("chloride");
  const start = today().slice(0, 7);
  const months = Array.from({ length: 12 }, (_, index) => new Date(Date.UTC(Number(start.slice(0, 4)), Number(start.slice(5)) - 1 + index, 1)).toISOString().slice(0, 7));
  return html`<ol class="season" aria-label="${t("plan.season")}">${months.map((month) => {
    const item = profile[Number(month.slice(5)) - 1];
    const label = t("plan.month", { month: monthYear(month), humidity: formatNumber(item.humidity), chloride: formatNumber(item.chloride) });
    const mark = plan.window && month >= plan.window.from && month <= plan.window.to ? "is-window" : month === plan.peak ? "is-peak" : "";
    return html`<li class="${mark}" title="${label}" aria-label="${label}"><i style="height:${((100 * item.humidity) / humidity).toFixed(0)}%"></i><i style="height:${((100 * item.chloride) / chloride).toFixed(0)}%"></i><span>${month.slice(5)}</span></li>`;
  })}</ol><p class="season-key"><span>${t("plan.humidity")}</span><span>${t("plan.chloride")}</span></p>`;
}

function planMarkup(asset, index) {
  const point = latestAssessment(asset.id).points[index];
  const plan = planFor(asset, point, state.planRegion);
  const profile = state.archive && seasonalProfile(state.archive, state.planRegion);
  const category = climateAt(state.planRegion)?.estimated_iso_9223_category;
  const { sa, standard: coatingStandard } = COATINGS[plan.coating];
  const fact = (key, value, note) => html`<div><dt>${t(key)}</dt><dd>${value}${note && html`<small>${note}</small>`}</dd></div>`;
  return html`<div class="plan">
    <label class="field"><span>${t("plan.region")}</span><select data-plan-region data-key="plan-region">${REGIONS.map(({ id }) => html`<option value="${id}" ${id === state.planRegion && html`selected`}>${regionName(id)}</option>`)}</select></label>
    <p class="action" style="--status:${COLORS[point.status]}"><b>${t("plan.window")}: ${planWindow(plan)}</b>${t(`plan.urgency.${plan.urgency}`, { date: formatDate(plan.deadline) })}</p>
    ${plan.window ? html`<p class="hint">${t("plan.beforePeak", { month: monthYear(plan.peak) })}</p>` : null}
    ${plan.early && html`<p class="hint">${t("plan.ideal", { window: windowText(plan.ideal) })}</p>`}
    ${plan.coatingDue && html`<p class="caution">${t("plan.photoDue", { grade: latestPhoto(asset.id, index).grade })}</p>`}
    ${profile ? seasonChart(profile, plan) : html`<p class="hint">${t(state.archiveFailed ? "climate.archiveFailed" : state.archive ? "plan.noSeason" : "climate.loading")}</p>`}
    <dl class="facts">
      ${fact("plan.thickness", measure(plan.thicknessAtFinish, "mm", 1), t("plan.basis"))}
      ${fact("plan.coating", t(`coating.${plan.coating}`), html`<bdi dir="ltr">${coatingStandard}</bdi>`)}
      ${fact("plan.film", measure(filmThickness(plan.coating), "µm"), html`<bdi dir="ltr">${COATINGS[plan.coating].layers.filter(([, microns]) => microns).map(([, microns]) => microns).join(" + ")}</bdi>`)}
      ${fact("plan.prep", t("plan.prepText", { grade: `\u2066${sa}\u2069` }))}
      ${fact("plan.area", measure(plan.area, "m²"), t(`plan.scope.${plan.scope}`))}
    </dl>
    ${asset.insulated ? html`<p class="hint">${t("plan.insulated", { value: asset.temperature })}</p>`
      : category && category < "C5" && html`<p class="hint">${t("plan.category", { category })}</p>`}
    <h4>${t("plan.cost")}</h4>
    <p class="plan-cost"><strong>${omr(plan.cost.total)}</strong><span>${usd(plan.cost.total)}</span></p>
    <p class="hint">${t("plan.costRange", { low: formatNumber(plan.cost.low), high: formatNumber(plan.cost.high) })}</p>
    <details data-key="plan-cost"><summary><span>${t("plan.costDetail")}</span>${icon("chevron")}</summary>
      <dl class="facts">${plan.cost.items.map(([key, value]) => html`<div><dt>${t(`plan.cost.${key}`)}</dt><dd>${omr(value)}</dd></div>`)}</dl></details>
    <p class="hint">${t("plan.note")}</p>
  </div>`;
}

const urgentNow = () => state.assets.map((asset) => assessAsset(asset, 3)).filter(({ status }) => status !== "healthy").sort(bySeverity);

/** Orders for a list of `{ assetId, point }`, each with the plan it came from. */
function ordersFor(spots, regionId, createdAt) {
  return spots.map(({ assetId, point: index }) => {
    const { asset, points } = latestAssessment(assetId);
    const point = points[index], plan = planFor(asset, point, regionId);
    const order = createWorkOrder({
      asset, point, plan, photo: latestPhoto(assetId, index), siteName: regionName(HOME_REGION), climateName: regionName(regionId), createdAt,
    });
    return { order, plan, asset, point };
  });
}
const urgentSpots = () => urgentNow().map(({ asset, governing }) => ({ assetId: asset.id, point: governing.index }));
/** Muscat time with its offset, which both systems accept. */
const muscatNow = () => `${new Date(Date.now() + 4 * 3_600_000).toISOString().slice(0, 19)}+04:00`;

function readOrderCodes() {
  let saved = null;
  try { saved = JSON.parse(readPreference(CODES_KEY)); } catch { /* unreadable: the defaults apply */ }
  return readCodes(saved);
}

function openOrder(spots, { batch = false, regionId = HOME_REGION } = {}) {
  state.order = { ...state.order, spots, batch, regionId, createdAt: muscatNow(), notice: null };
  for (const [name, value] of Object.entries(readOrderCodes())) $("order-codes").elements[name].value = value;
  renderOrder();
  if (!$("order-dialog").open) $("order-dialog").showModal();
}

function renderOrder() {
  const { spots, batch, regionId, createdAt, system, format, notice } = state.order;
  if (!spots) return;
  const entries = ordersFor(spots, regionId, createdAt), orders = entries.map(({ order }) => order);
  state.order.text = serializeOrders(system, format, orders, readOrderCodes());
  const fact = (key, value) => html`<div><dt>${t(key)}</dt><dd>${value}</dd></div>`;
  const [{ order, plan, asset, point }] = entries;
  $("order-title").textContent = t(batch ? "cmms.batchTitle" : "cmms.title", { count: orders.length });
  show($("order-summary"), html`
    ${batch ? html`<div class="order-table" tabindex="0" role="region" aria-label="${t("report.orders")}"><table>
      <thead><tr><th>${t("cmms.number")}</th><th>${t("cmms.tag")}</th><th>${t("cmms.failure")}</th><th>${t("cmms.priority")}</th></tr></thead>
      <tbody>${orders.map((item) => html`<tr><td><bdi dir="ltr">${item.number}</bdi></td><td><b dir="ltr">${item.tag}</b></td><td>${t(`failure.${item.failure}`)}</td><td>${t(`cmms.priority.${item.priority}`)}</td></tr>`)}</tbody></table></div>`
    : html`<dl class="facts">
      ${fact("cmms.tag", html`<bdi dir="ltr">${order.tag}</bdi> • ${pointName(asset, point.index)}`)}
      ${fact("cmms.number", html`<bdi dir="ltr">${order.number}</bdi>`)}
      ${fact("cmms.failure", html`${t(`failure.${order.failure}`)} <bdi dir="ltr">(${system === "sap" ? order.damage : order.problem})</bdi>`)}
      ${fact("cmms.priority", t(`cmms.priority.${order.priority}`))}
      ${fact("plan.window", planWindow(plan))}
      ${fact("inspector.action", recommendation(asset, point))}
      ${fact("plan.cost", html`${omr(plan.cost.total)} • ${usd(plan.cost.total)}`)}</dl>`}
    ${orders.some(({ trial }) => trial) && html`<p class="caution">${t("cmms.trial")}</p>`}`);
  for (const button of $("order-systems").children) button.setAttribute("aria-pressed", String(button.dataset.system === system));
  for (const button of $("order-formats").children) button.setAttribute("aria-pressed", String(button.dataset.format === format));
  $("order-preview").textContent = state.order.text;
  $("order-download").querySelector("span").textContent = t("cmms.download", { format: format.toUpperCase() });
  $("order-notice").textContent = notice ? t(notice.key) : "";
  $("order-notice").classList.toggle("is-error", Boolean(notice?.error));
}

function saveFile(text, type, name) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

function downloadOrder() {
  const { spots, batch, system, format, text } = state.order;
  const tag = batch ? `${spots.length}-orders` : state.assets.find(({ id }) => id === spots[0].assetId).tag;
  saveFile(text, MIME[format], `rasd-${system}-${tag}-${today()}.${format}`);
}

async function copyOrder() {
  try {
    await navigator.clipboard.writeText(state.order.text);
    state.order.notice = { key: "cmms.copied" };
  } catch {
    state.order.notice = { key: "gateway.copyFailed", error: true };
  }
  renderOrder();
}

// ---------------------------------------------------------------- Decision & Risk

/** The report never carries the stress test or a severity tried on screen, only the contract rates. */
const REPORT_BASIS = { basis: "long", severity: 1 };
const WAVE_COLORS = { urgent: COLORS.critical, window: COLORS.watch, wash: "#4f9fc4", monitor: COLORS.healthy };
const ltrText = (text) => html`<bdi dir="ltr">${text}</bdi>`;
const percentText = (share) => ltrText(share === null ? "—" : `${formatNumber(share * 100)}%`);
const signed = (value, format) => html`<span class="${value < 0 ? "is-loss" : "is-gain"}">${format(value)}</span>`;
const factRow = (label, value, note) => html`<div><dt>${label}</dt><dd>${value}${note && html`<small>${note}</small>`}</dd></div>`;
const uniqueTags = (items) => [...new Set(items.map(({ asset }) => asset.tag))].join(", ");

function scenarioName(id) {
  const { deferral, wash } = state.scenario;
  if (id === "defer") return `${t("scenario.defer")} ${t(`scenario.months${deferral}`)}`;
  return id === "wash" ? `${t("scenario.wash")} ${wash}%` : t(`scenario.${id}`);
}

const homeProfile = () => state.archive && seasonalProfile(state.archive, HOME_REGION);

/** Everything the panel, the brief and the report say about one scope, from a single run of the engine. */
function decide(scope, override = {}) {
  const options = { ...state.scenario, ...override }, climate = climateAt(HOME_REGION);
  const measured = (scope === "all" ? state.assets.map(({ id }) => id) : [scope]).map(latestAssessment);
  const site = {
    today: today(), category: climate?.estimated_iso_9223_category ?? null, saltMultiplier: climate ? saltAcceleration(climate) : null,
    favourable: favourableMonths(homeProfile()), alsoDue: (id, index) => (latestPhoto(id, index)?.grade ?? 0) >= 3,
  };
  const result = simulate(measured, options, site);
  const plan = executionPlan({
    assessments: measured.map((assessment) => applyBasis(assessment, options)), simulation: result, planOf: (asset, point) => planFor(asset, point, HOME_REGION),
  });
  return {
    measured, options, site, simulation: result, plan, stress: seasonalStress(measured, site.today), date: today(), home: regionName(HOME_REGION),
    trust: trustOf({ plan, options, archive: Boolean(homeProfile()) }),
  };
}

const briefText = () => executiveBrief({ ...decision, site: decision.home }, windowText);

/** The wall the single-asset view is about, or the shortest-lived one of the plant. */
function decisionFocus() {
  const { scope } = state.scenario;
  if (scope === "all") return { entry: null, asset: simulation.focus.asset, index: simulation.focus.point.index };
  const [entry] = decision.plan.entries, index = state.decision.course ?? entry.governing.index;
  return { entry, asset: entry.asset, index: entry.points[index] ? index : entry.governing.index };
}

/** Keeps a tag such as P-02 on one line. */
const unbroken = (text) => text.replace(/([A-Z])-(\d)/g, "$1\u2060-\u2060$2");

function verdictMarkup() {
  const { plan, trust } = decision, { tone, title, why } = verdict(decision, windowText);
  return html`<div class="decision-card" style="--status:${COLORS[tone]}">
    <h3>${unbroken(title)}</h3><p>${why}</p>
    <dl>
      <div><dt>${t("decision.cost")}</dt><dd>${plan.cost.total ? rangeText(plan.cost) : moneyText(0)}</dd></div>
      <div class="${plan.exposure > 0 ? "is-critical" : ""}"><dt>${t("decision.exposure")}</dt><dd>${plan.exposure > 0 ? moneyText(plan.exposure) : t("decision.exposureNone")}</dd></div>
    </dl>
    <p class="trust is-${trust.level}"><i></i><i></i><i></i><span><b>${t("decision.trust")}: ${t(`trust.${trust.level}`)}</b> ${t("trust.measured", trust)}</span></p>
  </div>`;
}

/** Proportional strip of the waves. It shows at a glance that one critical tank is not the whole terminal. */
const waveRibbon = (waves) => html`<div class="ribbon" role="group" aria-label="${t("decision.waves")}">${waves.filter(({ entries }) => entries.length).map(({ id, entries }) => html`
  <button type="button" data-wave="${id}" data-key="ribbon-${id}" style="--status:${WAVE_COLORS[id]};flex-grow:${entries.length}"><b>${entries.length}</b><span>${t(`wave.${id}`)}</span></button>`)}</div>`;

function waveReason({ asset, governing, wave, window }) {
  const where = pointName(asset, governing.index);
  if (governing.reading.cui) return html`${where} • ${ltrText("CUI")}`;
  return html`${where} • ${lifeText(governing.rul)}${wave === "window" && window && html` • ${windowText(window)}`}`;
}

const waveCards = ({ waves }) => waves.filter(({ entries }) => entries.length).map(({ id, entries, cost }) => html`
  <details class="wave" id="wave-${id}" data-key="wave-${id}" style="--status:${WAVE_COLORS[id]}" ${id === "urgent" && "open"}>
    <summary><span><b>${t(`wave.${id}`)}</b><small>${t(`wave.${id}.about`)}</small></span><em>${cost.total ? moneyText(cost.total) : formatNumber(entries.length)}</em>${icon("chevron")}</summary>
    <ul>${entries.map((entry) => html`<li><button type="button" data-asset="${entry.asset.id}" data-key="wave-${entry.asset.id}">
      <b dir="ltr">${entry.asset.tag}</b><span>${waveReason(entry)}</span><strong>${entry.cost.total ? moneyText(entry.cost.total) : ""}</strong></button></li>`)}</ul>
  </details>`);

/** Courses of one asset from the top down for a tank, as they stand. */
function courseLadder({ asset, points, jobs }, chosen) {
  const list = asset.kind === "tank" ? [...points].reverse() : points;
  return html`<h3>${t(asset.kind === "tank" ? "inspector.courses" : "inspector.cmls")}</h3>
    <ul class="ladder">${list.map((point) => html`<li><button type="button" data-course="${point.index}" data-key="course-${point.index}" aria-pressed="${String(point.index === chosen)}" style="--status:${COLORS[point.status]}">
      <b>${pointName(asset, point.index)}</b>
      <i><i style="width:${Math.max(3, Math.min(100, (100 * (point.reading.thickness - point.minimum)) / (point.nominal - point.minimum) || 0)).toFixed(0)}%"></i></i>
      <span>${point.reading.cui && html`<em class="cui-flag">CUI</em> `}<bdi>${lifeText(point.rul)}</bdi></span>
      <small>${jobs.some((job) => job.point.index === point.index) ? t("decision.due") : ""}</small></button></li>`)}</ul>`;
}

function noticesMarkup({ entry }) {
  const { stress, plan } = decision, { basis } = state.scenario, notices = [], quiet = [];
  if (basis === "fast") notices.push(html`<p>${t("decision.stressOn")}</p><button type="button" data-decide="stress-off" data-key="stress-off">${t("decision.stressStop")}</button>`);
  else if (stress.length) {
    const [worst] = stress;
    notices.push(html`<p><b>${t("decision.stressTitle")}</b> ${entry
      ? t("decision.stressAsset", { point: pointName(worst.asset, worst.point.index), fast: lifeText(worst.fast), long: lifeText(worst.long) })
      : unbroken(t("decision.stress", { tags: `\u2066${uniqueTags(stress)}\u2069` }))}</p><button type="button" data-decide="stress" data-key="stress">${t("decision.stressTry")}</button>`);
  }
  if (entry?.jobs.some((job) => job.plan.steelRepair)) notices.push(html`<p>${t("decision.plate")}</p>`);
  if (entry?.asset.insulated) quiet.push(html`<p>${t("decision.insulated")}</p>`);
  if (!entry && plan.waves.find(({ id }) => id === "wash").entries.length && simulation.washSkipped.length) {
    quiet.push(html`<p>${unbroken(t("scenario.washSkipped", { tags: `\u2066${simulation.washSkipped.join(", ")}\u2069` }))}</p>`);
  }
  return [...notices.map((notice) => html`<div class="note">${notice}</div>`), ...quiet.map((notice) => html`<div class="note is-quiet">${notice}</div>`)];
}

/** Twelve months of the home port: lower bars are calmer. Marks show when each group of assets is due. */
function coastalStrip(profile, { entries }) {
  const start = today().slice(0, 7), first = Number(start.slice(5)) - 1, calm = favourableMonths(profile);
  const indexOf = (month) => (Number(month.slice(0, 4)) - Number(start.slice(0, 4))) * 12 + Number(month.slice(5)) - 1 - first;
  const x = (index) => 10 + index * 30, groups = new Map();
  for (const { wave, window } of entries) {
    if (wave !== "urgent" && !window) continue;
    const from = wave === "urgent" ? 0 : Math.max(0, indexOf(window.from)), to = wave === "urgent" ? 0 : Math.min(11, indexOf(window.to)), key = `${wave}:${from}:${to}`;
    groups.set(key, { wave, from, to, count: (groups.get(key)?.count ?? 0) + 1 });
  }
  const marks = [...groups.values()].sort((a, b) => a.from - b.from || a.to - b.to), rowsEnd = [];
  for (const mark of marks) {
    const row = rowsEnd.findIndex((end) => end < mark.from);
    mark.row = row < 0 ? rowsEnd.length : row;
    rowsEnd[mark.row] = mark.to;
  }
  const base = 62, height = base + 20 + Math.max(1, rowsEnd.length) * 21;
  const label = t("decision.stripLabel", { urgent: marks.filter(({ wave }) => wave === "urgent").reduce((sum, { count }) => sum + count, 0), window: marks.filter(({ wave }) => wave !== "urgent").reduce((sum, { count }) => sum + count, 0) });
  return html`<h3>${t("decision.strip")}</h3>
    <div class="curve-key"><span style="--curve:#64dcc4">${t("decision.calm")}</span><span style="--curve:#4b606b">${t("decision.harsh")}</span></div>
    <svg class="chart" viewBox="0 0 380 ${height}" role="img" aria-label="${label}">
      ${Array.from({ length: 12 }, (_, index) => {
        const month = (first + index) % 12, tall = 8 + profile[month].load * 42;
        return html`<rect x="${x(index) + 3}" y="${(base - tall).toFixed(1)}" width="24" height="${tall.toFixed(1)}" rx="4" fill="${calm[month] ? "#64dcc4" : "#4b606b"}" opacity="${calm[month] ? 0.75 : 0.6}"/><text x="${x(index) + 15}" y="${base + 14}" text-anchor="middle">${String(month + 1).padStart(2, "0")}</text>`;
      })}
      ${marks.map(({ wave, from, to, count, row }) => {
        const y = base + 21 + row * 21, width = (to - from + 1) * 30 - 6;
        return html`<rect x="${x(from) + 3}" y="${y}" width="${width}" height="17" rx="8.5" fill="${WAVE_COLORS[wave]}"/><text class="mark" x="${x(from) + 3 + width / 2}" y="${y + 12.5}" text-anchor="middle" fill="#071019">${count}</text>`;
      })}
    </svg>`;
}

/** Thickness of one wall from today to the horizon: left alone, and under an option. The scale always holds T-min. */
function lifeChart(before, after, { minimum }, horizon, name) {
  const walls = [...before.path, ...after.path].map(([, wall]) => wall);
  const low = Math.min(minimum, ...walls), high = Math.max(minimum, ...walls), margin = (high - low) * 0.14 || 1;
  const x = (time) => 40 + (Math.min(time, horizon) / horizon) * 322;
  const y = (wall) => 14 + ((high + margin - wall) / (high - low + 2 * margin)) * 128;
  const line = (path) => path.map(([time, wall]) => `${x(time).toFixed(1)},${y(wall).toFixed(1)}`).join(" ");
  const step = horizon <= 12 ? 2 : horizon <= 24 ? 4 : 6, breach = before.events.find(({ type }) => type === "replace");
  const showTop = y(minimum) - y(high) > 14;
  return html`<h3>${t("scenario.curve")}</h3>
    <div class="curve-key"><span style="--curve:#94a9b3">${t("scenario.none")}</span><span style="--curve:#64dcc4">${name}</span></div>
    <svg class="chart" viewBox="0 0 380 170" role="img" aria-label="${t("scenario.curveLabel", { years: horizon, wall: formatNumber(before.path[0][1], 1), minimum: formatNumber(minimum, 1) })}${breach ? ` ${t("decision.breachLabel", { value: formatNumber(breach.time, 1) })}` : ""}">
      <rect x="40" width="322" y="${y(minimum).toFixed(1)}" height="${(146 - y(minimum)).toFixed(1)}" fill="${COLORS.critical}" opacity=".12"/>
      ${showTop && html`<text x="34" y="${(y(high) + 4).toFixed(1)}" text-anchor="end">${formatNumber(high, 1)}</text>`}
      <line x1="40" x2="362" y1="${y(minimum).toFixed(1)}" y2="${y(minimum).toFixed(1)}" stroke="${COLORS.critical}" stroke-dasharray="5 4"/>
      <text x="34" y="${(y(minimum) + 4).toFixed(1)}" text-anchor="end" fill="#ff8a80">${formatNumber(minimum, 1)}</text>
      <text x="358" y="${Math.min(142, y(minimum) + 13).toFixed(1)}" text-anchor="end" fill="#ff8a80">T-min</text>
      <polyline points="${line(before.path)}" fill="none" stroke="#94a9b3" stroke-width="2" stroke-linejoin="round"/>
      <polyline points="${line(after.path)}" fill="none" stroke="#64dcc4" stroke-width="2.5" stroke-linejoin="round"/>
      ${after.events.filter(({ type }) => type === "coat").map(({ time }) => html`<circle cx="${x(time).toFixed(1)}" cy="${y(after.path.find(([at]) => at >= time)[1]).toFixed(1)}" r="3.5" fill="#071019" stroke="#64dcc4" stroke-width="2"/>`)}
      ${breach && html`<circle cx="${x(breach.time).toFixed(1)}" cy="${y(minimum).toFixed(1)}" r="4.5" fill="${COLORS.critical}" stroke="#fff" stroke-width="1.5"/>`}
      ${Array.from({ length: Math.floor(horizon / step) + 1 }, (_, i) => html`<text x="${x(i * step).toFixed(1)}" y="162" text-anchor="middle">${i * step}</text>`)}
    </svg>
    <p class="chart-key">${t("decision.chartKey")}${breach && html` <b>${breach.time > 0 ? t("decision.breachLabel", { value: formatNumber(breach.time, 1) }) : t("scenario.breachNow")}</b>`}</p>`;
}

/** The four options at the same walls and prices. Waiting for T-min is the yardstick, never a choice. */
function optionRows() {
  const runs = [simulation.baseline, ...SCENARIOS.map((id) => simulation[id])], { recommended, factor } = simulation;
  const most = Math.max(...runs.map(({ total }) => total), 1), { scenario } = state.scenario;
  return html`<p class="hint">${t("decision.lifeAbout", { years: simulation.options.horizon })}</p>
    <ul class="options">${runs.map((run) => {
      const { id, total, net, gate } = run, unknown = id === "wash" && factor === null;
      const chip = unknown ? null : !gate.compliant ? ["fails", COLORS.critical] : id === recommended ? ["best", COLORS.healthy]
        : net !== undefined && simulation.due.length && !simulation.settles[id] ? ["partial", COLORS.watch] : null;
      const saving = net === undefined ? t("decision.yardstick") : Math.abs(net) < 1 ? t("decision.netSame")
        : t(net > 0 ? "decision.netLess" : "decision.netMore", { value: moneyText(Math.abs(net)) });
      const body = html`<span class="option-head"><b>${scenarioName(id)}</b>${chip && html`<span class="chip-status" style="--status:${chip[1]}">${t(`decision.${chip[0]}`)}</span>`}</span>
        <strong>${unknown ? "—" : omr(total)}</strong><i><i style="width:${((100 * total) / most).toFixed(1)}%;background:${gate.compliant ? "#64dcc4" : COLORS.critical}"></i></i>
        <small>${unknown ? t("scenario.noClimate") : saving}</small>
        ${!gate.compliant && html`<small class="is-loss">${t("decision.failsWhy", { tags: `\u2066${uniqueTags(gate.breaches)}\u2069`, value: moneyText(gate.exposure) })}</small>`}`;
      return html`<li>${net === undefined ? html`<div class="option">${body}</div>` : html`<button class="option" type="button" data-scenario="${id}" data-key="option-${id}" aria-pressed="${String(id === scenario)}">${body}</button>`}</li>`;
    })}</ul>
    <p class="hint">${t(simulation.recommended === null ? "decision.noneFits" : "decision.rule")}</p>
    ${scenario === "wash" && simulation.washSkipped.length > 0 && html`<p class="hint">${t("scenario.washSkipped", { tags: `\u2066${simulation.washSkipped.join(", ")}\u2069` })}</p>`}`;
}

/** Work orders follow the readings at the long-term rate, whatever stress test the panel is showing. */
function urgentEntries() {
  const { basis, severity, scope } = state.scenario, [urgent] = (basis === "long" && severity === 1 ? decision : decide(scope, REPORT_BASIS)).plan.waves;
  return urgent.entries;
}

function urgentOrders() {
  return urgentEntries().map((item) => ({ assetId: item.asset.id, point: item.governing.index }));
}

function actionsMarkup({ entry, asset, index }) {
  const { next } = decision.trust, urgent = urgentOrders(), { basis, severity } = state.scenario, target = entry ? { asset, point: { index } } : next;
  return html`<div class="decision-actions">
      <button class="button button-primary" type="button" data-decide="copy" data-key="copy">${icon("copy")}${t("brief.copy")}</button>
      ${(entry || urgent.length > 0) && html`<button class="button" type="button" data-decide="order" data-key="order">${icon("order")}${entry ? t("decision.order", { point: pointName(asset, index) }) : t("decision.orders", { count: urgent.length })}</button>`}
      ${entry && html`<a class="button button-dispatch" href="${whatsAppLink(latestAssessment(asset.id))}" target="_blank" rel="noopener noreferrer" data-key="dispatch">${icon("chat")}${t("decision.whatsapp")}</a>`}
      ${target && html`<button class="button" type="button" data-decide="measure" data-key="measure">${icon("field")}${entry ? t("field.new") : unbroken(t("decision.measure", { tag: target.asset.tag }))}</button>`}
      ${(entry || urgent.length > 0) && html`<button class="button" type="button" data-decide="mission" data-key="mission">${icon("mission")}${t("mission.plan")}</button>`}
      <button class="button" type="button" data-decide="passport" data-key="passport">${icon("passport")}${t("decision.passport")}</button>
    </div>
    ${(basis !== "long" || severity !== 1) && html`<p class="hint">${t("decision.orderBasis")}</p>`}
    ${next && html`<p class="hint">${t("decision.next")}: ${t("decision.nextUt", { tag: `\u2066${next.asset.tag}\u2069`, point: pointName(next.asset, next.point.index) })}</p>`}
    <details data-key="brief"><summary><span>${t("brief.preview")}</span>${icon("chevron")}</summary><pre class="brief" id="brief-text" dir="auto">${briefText()}</pre></details>`;
}

function renderScenarioForm() {
  const { scope, scenario, deferral, wash } = state.scenario, { mode, notice } = state.decision;
  const form = $("scenario-form");
  show(form.elements.scope, html`<option value="all">${t("decision.scopeAll", { count: state.assets.length })}</option>${state.assets.map(({ id, tag, name }) => html`<option value="${id}">${tag} • ${localized(name)}</option>`)}`);
  form.elements.scope.value = scope;
  $("decision-back").hidden = scope === "all";
  for (const [name, chosen] of [["mode", mode], ["deferral", deferral], ["wash", wash]]) {
    for (const button of form.querySelectorAll(`button[data-${name}]`)) button.setAttribute("aria-pressed", String(button.dataset[name] === String(chosen)));
  }
  $("life-controls").hidden = mode !== "life";
  for (const option of form.querySelectorAll("[data-for]")) option.hidden = option.dataset.for !== scenario;
  for (const input of form.querySelectorAll("[data-unit]")) {
    const { unit } = input.dataset;
    input.previousElementSibling.textContent = unit === "times" ? `×${input.value}` : `${input.value} ${t(`unit.${unit}`)}`;
  }
  form.elements.basis.checked = state.scenario.basis === "fast";
  form.elements.coatingRate.placeholder = simulation.coatings.map((name) => formatNumber(COATINGS[name].rate)).join(" / ");
  $("decision-notice").textContent = notice ? t(notice.key) : "";
  $("decision-notice").classList.toggle("is-error", Boolean(notice?.error));
}

/** Puts the current assumptions in the fields, with the limits the engine enforces. */
function fillScenarioForm() {
  for (const input of $("scenario-form").querySelectorAll("input[type=number], input[type=range]")) {
    const [min, max] = SCENARIO_LIMITS[input.name];
    Object.assign(input, { min, max });
    input.value = state.scenario[input.name] ?? "";
  }
}

const envelopeOf = (asset, point) => envelope(point, {
  climate: climateAt(HOME_REGION), insulated: asset.insulated, utTolerance: simulation.options.utTolerance, planningSpread: simulation.options.planningSpread,
  readings: state.records.filter((record) => record.assetId === asset.id && record.point === point.index),
});

function driverBars() {
  const drivers = sensitivity(decision.measured, decision.options, decision.site), most = Math.max(...drivers.map(({ swing }) => swing), 1);
  const value = (key, number) => (key === "basis" ? t(number === "fast" ? "driver.fast" : "driver.long") : key === "coatingScale" ? ltrText(`×${formatNumber(number, 1)}`) : ltrText(formatNumber(number, Number.isInteger(number) ? 0 : 2)));
  return html`<h3>${t("engineer.drivers")}</h3><p class="hint">${t("engineer.driversHint")}</p>
    <ul class="driver-bars">${drivers.map(({ key, ends, flips }) => html`<li><span><b>${t(`driver.${key}`)}</b>${flips && html`<em>${t("engineer.flips")}</em>`}</span>
      ${ends.map(({ value: number, change }) => html`<div><small>${value(key, number)}</small><i class="${change < 0 ? "is-down" : ""}"><i style="width:${((50 * Math.abs(change)) / most).toFixed(1)}%"></i></i><small>${ltrText(`${change > 0 ? "+" : change < 0 ? "−" : ""}${formatNumber(Math.abs(change))}`)}</small></div>`)}</li>`)}</ul>`;
}

/** The audit trail. Built only while the drawer is open. */
function engineerMarkup({ asset, index }) {
  const { scenario, severity } = state.scenario, { options, rates } = simulation, run = simulation[scenario];
  const point = decision.plan.entries.find((entry) => entry.asset === asset).points[index];
  const range = envelopeOf(asset, point), loss = point.rate * (options.deferral / 12), lost = point.nominal - point.reading.thickness;
  const wall = simulation.baseline.walls.find((item) => item.asset === asset && item.point.index === index);
  const margin = wall.path[0][1] - point.minimum, life = (rul) => lifeText(rul);
  const spread = (values, format) => ["p10", "p50", "p90"].map((key) => html`<td>${format(values[key])}</td>`);
  const planItems = decision.plan.cost.items.filter(([, value]) => value > 0);
  const replacements = run.walls.reduce((sum, item) => sum + item.replacements, 0);
  const runs = [simulation.baseline, ...SCENARIOS.map((id) => simulation[id])];
  return html`
    <h3>${t("engineer.wall", { tag: asset.tag, point: pointName(asset, index) })}</h3>
    <p class="formulas" dir="ltr">${t("engineer.formulaRate")}<br>${t("engineer.formulaLoss")}<br>${t("engineer.formulaLife")}</p>
    <dl class="facts">
      ${factRow(t("engineer.rate"), ltrText(`${formatNumber(lost, 2)} ÷ ${formatNumber(point.years, 1)} → ${formatNumber(lost / point.years, 3)} mm/yr`), t("driver.long"))}
      ${options.basis === "fast" && factRow(t("driver.basis"), ltrText(`${formatNumber(point.rate / severity, 3)} mm/yr`), t("driver.fast"))}
      ${factRow(t("engineer.loss", { months: options.deferral }), ltrText(`${formatNumber(point.rate, 3)} × ${formatNumber(options.deferral / 12, 1)} = ${formatNumber(loss, 2)} mm`), severity !== 1 && ltrText(`×${formatNumber(severity, 1)}`))}
      ${factRow(t("scenario.singleCoat"), life(singleCoatLife(margin, point.rate, options.coatingFactor)), ltrText(`CR × ${formatNumber(options.coatingFactor, 2)}`))}
      ${factRow(t("engineer.patchBelow"), life(simulation.patchBelow), t("engineer.patchBelowNote", { years: COATING_LIFE_YEARS, factor: formatNumber(options.coatingFactor, 2) }))}
    </dl>
    <div class="order-table scenario-table"><table><thead><tr><th>${t("engineer.range")}</th><th>P10</th><th>P50</th><th>P90</th></tr></thead>
      <tbody><tr><td>${ltrText("CR mm/yr")}</td>${spread(range.cr, (value) => ltrText(formatNumber(value, 3)))}</tr><tr><td>${ltrText("RUL")}</td>${spread(range.rul, life)}</tr></tbody></table></div>
    <p class="sources">${range.sources.map(({ id, sigma }) => html`<span>${t(`source.${id}`)} ${ltrText(`±${formatNumber((Math.exp(sigma) - 1) * 100)}%`)}</span>`)}</p>
    ${range.field?.unreliable && html`<p class="caution">${t(`field.unreliable.${range.field.unreliable}`)}</p>`}
    <p class="hint">${t("engineer.rangeNote")}</p>

    <h3>${t("engineer.planItems")}</h3>
    <dl class="facts">${planItems.map(([key, value]) => factRow(t(`plan.cost.${key}`), omr(value)))}
      ${factRow(t("engineer.total"), omr(decision.plan.cost.total), rangeText(decision.plan.cost))}</dl>

    <h3>${t("engineer.lifeItems", { name: scenarioName(scenario), years: options.horizon })}</h3>
    <dl class="facts">
      ${factRow(t("engineer.programme"), omr(run.programme))}
      ${factRow(t("engineer.replacement"), omr(run.replacement), t("engineer.replacements", { count: replacements }))}
      ${factRow(t("engineer.downtime"), omr(run.downtime), options.downtimeDays * options.downtimeCost > 0 ? null : t("engineer.downtimeEmpty"))}
      ${factRow(t("engineer.reworkCost"), omr(run.rework))}
      ${factRow(t("engineer.credit"), html`<bdi dir="ltr">−${formatNumber(run.credit)}</bdi>`, t("engineer.creditNote"))}
      ${factRow(t("engineer.total"), html`${omr(run.total)} • ${usd(run.total)}`, rangeText(run))}
      ${factRow(t("engineer.undiscounted"), omr(run.undiscounted))}
      ${factRow(t("engineer.exposure"), run.exposure > 0 ? omr(run.exposure) : "—", t("engineer.exposureNote"))}
    </dl>
    <div class="order-table scenario-table"><table><thead><tr><th>${t("scenario.choice")}</th><th>${t("scenario.lcc", { years: options.horizon })}</th><th>${t("engineer.netRoi")}</th><th>${t("engineer.gate")}</th></tr></thead>
      <tbody>${runs.map((item) => html`<tr class="${item.id === scenario ? "is-active" : ""}"><td>${scenarioName(item.id)}</td><td>${omr(item.total)}</td>
        <td>${item.net === undefined ? "—" : html`${signed(item.net, omr)}<small>${percentText(item.roi)}</small>`}</td><td>${item.gate.compliant ? t("engineer.pass") : html`<span class="is-loss">${t("engineer.fail", { count: item.gate.breaches.length })}</span>`}</td></tr>`)}</tbody></table></div>
    ${driverBars()}
    <h3>${t("engineer.notes")}</h3>
    <dl class="facts">${factRow(t("scenario.treated"), html`<bdi>${t("scenario.treatedValue", simulation)}</bdi>`)}${factRow(t("scenario.area"), measure(simulation.area, "m²"))}${factRow(t("scenario.system"), simulation.coatings.map((name) => t(`coating.${name}`)).join(" • ") || "—")}</dl>
    <ul class="engineer-notes">${[["noteReplace"], ["noteScope"], ["noteSteel", { rate: formatNumber(rates.steel), share: formatNumber(rates.steelShare * 100) }], ["noteRoi"], ["noteTime"], ["noteMoney", { discount: options.discount, spread: COST_RATES.spread * 100, rate: OMR_PER_USD }], ["noteStandards"]]
      .map(([key, params]) => html`<li>${t(`engineer.${key}`, params)}</li>`)}</ul>`;
}

function renderScenario() {
  decision = decide(state.scenario.scope);
  ({ simulation } = decision);
  const { mode } = state.decision, { scenario, horizon } = simulation.options, focus = decisionFocus(), { entry, asset, index } = focus;
  const profile = homeProfile(), wallOf = ({ walls }) => walls.find((wall) => wall.asset === asset && wall.point.index === index);
  const chart = (id, name) => lifeChart(wallOf(simulation.baseline), wallOf(simulation[id]), wallOf(simulation.baseline).point, horizon, name);
  renderScenarioForm();
  show($("decision-verdict"), verdictMarkup());
  show($("scenario-results"), mode === "life" ? optionRows() : html`
    ${entry ? html`<p class="wave-chip" style="--status:${WAVE_COLORS[entry.wave]}"><b>${t(`wave.${entry.wave}`)}</b> ${t(`wave.${entry.wave}.about`)}</p>` : waveRibbon(decision.plan.waves)}
    ${noticesMarkup(focus)}
    ${entry ? courseLadder(entry, index) : waveCards(decision.plan)}`);
  show($("decision-chart"), html`
    ${mode === "plan" && (profile ? coastalStrip(profile, decision.plan) : html`<p class="hint">${t(state.archiveFailed ? "climate.archiveFailed" : state.archive ? "plan.noSeason" : "climate.loading")}</p>`)}
    ${mode === "life" ? html`<p class="hint">${t("decision.chartWall", { tag: `\u2066${asset.tag}\u2069`, point: pointName(asset, index) })}</p>${chart(scenario, scenarioName(scenario))}` : entry && chart("coat", t("decision.withPlan"))}`);
  show($("decision-actions"), actionsMarkup(focus));
  if ($("engineer").open) show($("scenario-detail"), engineerMarkup(focus));
}

function changeScenario(change) {
  const scoped = change.scope && change.scope !== state.scenario.scope;
  if (scoped) state.decision.course = null;
  state.decision.notice = null;
  Object.assign(state.scenario, change);
  renderScenario();
  drawTwin();
  if (!scoped) return;
  $("scenario-form").closest(".panel-body").scrollTop = 0;
  if (change.scope === "all") twin?.home();
  else twin?.focusAsset(state.assets.find(({ id }) => id === change.scope));
}

async function copyBrief() {
  try {
    await navigator.clipboard.writeText(briefText());
    state.decision.notice = { key: "brief.copied" };
  } catch {
    $("brief-text").closest("details").open = true;
    getSelection().selectAllChildren($("brief-text"));
    state.decision.notice = { key: "gateway.copyFailed", error: true };
  }
  $("decision-notice").textContent = t(state.decision.notice.key);
  $("decision-notice").classList.toggle("is-error", Boolean(state.decision.notice.error));
}

function measureAt(asset, index) {
  fieldInput("thickness").value = "";
  openTab("field");
  aimField(asset.id, index);
  fieldInput("thickness").focus();
}

function decideAction(action) {
  const { entry, asset, index } = decisionFocus();
  if (action === "copy") copyBrief();
  else if (action === "passport") openPassport(entry?.asset.id);
  else if (action === "mission") {
    const entries = entry ? [entry] : urgentEntries();
    openTab("mission");
    addPreset("urgent", entries);
  }
  else if (action === "measure") {
    const { next } = decision.trust;
    if (entry) measureAt(asset, index);
    else measureAt(next.asset, next.point.index);
  } else if (action === "order") {
    if (entry) openOrder([{ assetId: asset.id, point: index }]);
    else openOrder(urgentOrders(), { batch: true });
  } else if (action === "stress-off") changeScenario({ basis: "long" });
  else {
    $("engineer").open = true;
    $("scenario-form").elements.basis.focus();
  }
}

// ---------------------------------------------------------------- Robot mission and weather window

function readCrawler() {
  let saved = null;
  try { saved = JSON.parse(readPreference(CRAWLER_KEY)); } catch { /* unreadable: the reference values apply */ }
  return { robot: cleanRobot(saved?.robot), limits: cleanLimits(saved?.limits) };
}

function planRoute() {
  const { mission, crawler } = state;
  mission.better = mission.waypoints.length ? optimizeRoute(mission.waypoints, state.assets, crawler.robot) : null;
  route = mission.better?.before ?? null;
}

function routeChanged() {
  planRoute();
  if (shownTab() !== "mission") return;
  renderMission();
  twin?.setMission(route);
}

/** Every change of the mission goes through here, so one press of undo takes back exactly one of them. */
function changeMission(next, notice = null) {
  const { mission } = state, { waypoints, aside } = mission;
  mission.history = [...mission.history, { waypoints, aside }].slice(-MAX_UNDO);
  Object.assign(mission, { applied: null, crewNotice: null }, next, { notice });
  routeChanged();
}

function undoMission() {
  const { mission } = state;
  if (!mission.history.length) return;
  Object.assign(mission, mission.history.at(-1), { history: mission.history.slice(0, -1), applied: null, notice: null, crewNotice: null });
  routeChanged();
}

function addWaypoints(waypoints, next = {}, notice = null) {
  const current = state.mission.waypoints, room = MAX_WAYPOINTS - current.length;
  changeMission({ ...next, waypoints: [...current, ...waypoints.slice(0, room)] }, waypoints.length > room ? { key: "mission.full", params: { max: MAX_WAYPOINTS } } : notice);
}

function addWaypoint(assetId, index, spot) {
  const asset = state.assets.find(({ id }) => id === assetId), form = $("mission-form").elements;
  addWaypoints([createWaypoint(asset, index, spot)]);
  form.asset.value = assetId;
  renderMissionPoints();
  form.point.value = String(index);
}

const isSpot = (a) => (b) => a.assetId === b.assetId && a.index === b.index;
const presetOf = (source, entries) => missionPreset(source, { entries, assessments: state.assets.map(({ id }) => latestAssessment(id)) });
const urgentWave = () => decide("all", REPORT_BASIS).plan.waves[0].entries;

/** Adds what a crawler can reach and lists the rest beside the route, in plant order so the first walk is already short. */
function addPreset(source, entries = urgentWave()) {
  const { waypoints, aside } = state.mission, { ready, blocked } = presetOf(source, entries);
  const place = ({ assetId }) => state.assets.findIndex(({ id }) => id === assetId);
  const added = ready.filter((spot) => !waypoints.some(isSpot(spot))).sort((a, b) => place(a) - place(b));
  const kept = blocked.filter((spot) => !aside.some(isSpot(spot))).map(({ assetId, index }) => ({ assetId, index }));
  addWaypoints(added.map(({ asset, index }) => createWaypoint(asset, index)), { aside: [...aside, ...kept] }, { key: "mission.added", params: { added: added.length, blocked: blocked.length } });
}

/** Spots kept out of the route, as long as they are still blocked and not in it. */
function asideSpots() {
  return state.mission.aside.flatMap(({ assetId, index }) => {
    const asset = state.assets.find(({ id }) => id === assetId), blocker = crawlerBlocker(asset, index);
    return blocker && !state.mission.waypoints.some(isSpot({ assetId, index })) ? [{ asset, index, blocker }] : [];
  });
}

function setBlockedAside() {
  const { waypoints, aside } = state.mission;
  const isBlocked = ({ assetId, index }) => crawlerBlocker(state.assets.find(({ id }) => id === assetId), index);
  const moved = waypoints.filter(isBlocked).filter((spot, at, all) => all.findIndex(isSpot(spot)) === at && !aside.some(isSpot(spot)));
  changeMission({ waypoints: waypoints.filter((waypoint) => !isBlocked(waypoint)), aside: [...aside, ...moved.map(({ assetId, index }) => ({ assetId, index }))] });
}

function applyOrder(kind) {
  const { better } = state.mission;
  if (kind === "faster") changeMission({ waypoints: better.faster.waypoints, applied: { before: better.before, after: powerPlan(better.faster.waypoints, state.assets, state.crawler.robot) } });
  else changeMission({ waypoints: better.waypoints, applied: { before: better.before, after: better.after } });
}

function renderMissionPoints() {
  const { asset: select, point } = $("mission-form").elements, chosen = point.value;
  const asset = state.assets.find(({ id }) => id === select.value);
  show(point, html`${asset.points.map((_, index) => html`<option value="${index}">${pointName(asset, index)}</option>`)}`);
  point.value = Number(chosen) < asset.points.length ? chosen || "0" : "0";
}

const missionWeatherNow = (plan) => missionWeather({ plan, hours: state.forecast.hours, now: muscatNow(), limits: state.crawler.limits });

/** Everything said about the mission on screen: the plan, its weather, and whether it can run. */
function missionNow() {
  const plan = route ?? powerPlan([], state.assets, state.crawler.robot), weather = missionWeatherNow(plan);
  return { plan, weather, readiness: readinessOf({ plan, weather }), aside: asideSpots() };
}

const crewText = () => {
  const language = state.mission.language ?? getLanguage();
  return { language, text: crewBrief({ ...missionNow(), site: region(HOME_REGION).name, date: today(), robot: state.crawler.robot, language }) };
};

function renderMission() {
  const { asset: select } = $("mission-form").elements, chosen = select.value || state.selected?.id || state.assets[0].id;
  show(select, html`${state.assets.map(({ id, tag, name }) => html`<option value="${id}">${tag} • ${localized(name)}</option>`)}`);
  select.value = chosen;
  renderMissionPoints();

  const now = missionNow(), { plan, weather, aside } = now, empty = !plan.stops.length, { robot } = state.crawler;
  show($("mission-verdict"), readinessMarkup(now));
  const metric = (label, value, note) => html`<div class="metric"><span>${t(label)}</span><strong>${value}</strong><small>${note}</small></div>`;
  show($("mission-summary"), empty ? html`` : html`<div class="metrics">
    ${metric("mission.total", formatDuration(plan.total), t("mission.totalNote"))}
    ${metric("mission.batteries", plan.batteries, t("mission.batteriesNote", { energy: formatNumber(plan.energy, plan.energy < 10 ? 1 : 0), pack: formatNumber(robot.pack) }))}
    ${metric("mission.length", measure(plan.crawl, "m", 1), t("mission.lengthNote", { last: formatNumber(plan.stops.at(-1).driven, 1), carried: formatNumber(plan.carried) }))}
    ${metric("mission.scan", formatDuration(plan.scan), t("mission.scanNote", { speed: robot.speed, dwell: robot.dwell }))}</div>`);
  show($("mission-better"), betterMarkup());
  show($("mission-profile"), empty ? html`` : html`<h3>${t("profile.title")}</h3>${profileChart(plan)}`);

  const entries = urgentWave();
  for (const [id, key, source] of [["mission-critical", "mission.addCritical", "urgent"], ["mission-unmeasured", "mission.addUnmeasured", "unmeasured"]]) {
    const { ready, blocked } = presetOf(source, entries), count = ready.length + blocked.length;
    $(id).querySelector("span").textContent = t(key, { count });
    $(id).disabled = !count;
  }
  const { notice } = state.mission;
  $("mission-notice").textContent = notice ? t(notice.key, notice.params) : "";
  show($("mission-aside"), aside.length ? html`<h3>${t("aside.title")}</h3><ul class="queue aside-list">${aside.map(({ asset, index, blocker }) => html`<li>
      <div><span><b dir="ltr">${asset.tag}</b> ${pointName(asset, index)}</span><small>${t(`blocker.${blocker}`)}</small></div>
      <button type="button" data-aside="inspect" data-asset="${asset.id}" data-point="${index}" data-key="aside-inspect-${asset.id}-${index}">${t("aside.inspect")}</button>
      <button type="button" data-aside="add" data-asset="${asset.id}" data-point="${index}" data-key="aside-add-${asset.id}-${index}">${t("aside.add")}</button></li>`)}</ul>` : html``);
  show($("mission-route"), routeMarkup(plan));
  renderForecast(weather);
  renderCrew(empty);
  renderCrawlerDetail(plan);
}

function readinessMarkup({ plan, weather, readiness }) {
  const { level, issues } = readiness, tone = { go: COLORS.healthy, conditional: COLORS.watch, nogo: COLORS.critical, empty: "#9db3bd" }[level];
  if (level === "empty") return html`<div class="decision-card" style="--status:${tone}"><h3>${t("ready.level.empty")}</h3><p>${t("ready.start")}</p></div>`;
  const before = plan.swaps.map((swap) => swap.before + 1).join(", ");
  return html`<div class="decision-card readiness" style="--status:${tone}">
    <small>${t("ready.label")}</small><h3>${t(`ready.level.${level}`)}</h3>
    ${issues.length ? html`<ul>${issues.map((issue) => html`<li class="is-${issue.severity}">${unbroken(issueText(issue, weather.limits))}</li>`)}</ul>` : html`<p>${t("ready.clear")}</p>`}
    ${issues.some(({ code }) => code === "insulated" || code === "cui") && html`<button class="button" type="button" data-ready="aside" data-key="ready-aside">${t("ready.setAside")}</button>`}
    <dl>
      <div><dt>${t("ready.window")}</dt><dd>${!weather.loaded ? t("ready.unknownWindow") : weather.inspection ? slotText(weather.inspection) : t("ready.windowNone")}</dd></div>
      <div><dt>${t("ready.swaps")}</dt><dd>${plan.swaps.length ? t("ready.swapsAt", { count: plan.swaps.length, stops: `\u2066${before}\u2069` }) : plan.overruns.length ? "—" : t("ready.swapsNone")}</dd></div></dl>
    <p class="steel">${t("ready.steel")}</p></div>`;
}

/** Before and after of an order, or the plain statement that nothing better was found. */
function betterMarkup() {
  const { better, applied, waypoints } = state.mission;
  if (waypoints.length < 2 || !better) return html``;
  const metres = (value) => measure(value, "m", 1), count = (value) => ltrText(formatNumber(value)), watts = (value) => measure(value, "Wh", 1);
  const compare = ({ before, after }) => {
    // The saving is taken from the figures as shown, so the row always adds up.
    const row = (key, field, format, step = 0.1) => {
      const shown = (value) => Math.round(value / step) * step, saved = shown(before[field]) - shown(after[field]);
      return html`<tr><th scope="row">${t(key)}</th><td>${format(before[field])}</td><td>${format(after[field])}</td><td>${Math.abs(saved) < 0.05 ? "—" : html`<b class="${saved > 0 ? "is-gain" : "is-loss"}">${saved < 0 && "+"}${format(Math.abs(saved))}</b>`}</td></tr>`;
    };
    return html`<table class="compare"><thead><tr><td></td><th>${t("better.before")}</th><th>${t("better.after")}</th><th>${t("better.saved")}</th></tr></thead><tbody>
      ${row("better.time", "total", formatDuration, 60)}${row("better.mountings", "mountings", count)}${row("better.crawl", "crawl", metres)}${row("better.carried", "carried", metres)}${row("better.energy", "energy", watts)}</tbody></table>`;
  };
  const costs = better.faster && [["crawl", "better.moreCrawl", 1, 0.05], ["carried", "better.moreCarried", 1, 0.05], ["batteries", "better.morePacks", 0, 0.5]]
    .filter(([field, , , least]) => -better.faster.saved[field] >= least).map(([field, key, digits]) => t(key, { value: formatNumber(-better.faster.saved[field], digits) }));
  const faster = better.faster && html`<div class="note"><p>${t("better.faster", { time: formatDuration(better.faster.saved.seconds), costs: costs.join(" • ") })}</p>
    <button type="button" data-better="faster" data-key="better-faster">${t("better.fasterApply")}</button></div>`;
  if (applied) {
    return html`<div class="better is-applied"><h4>${t("better.applied")}</h4>${compare(applied)}
      <button class="button" type="button" data-better="undo" data-key="better">${t("better.undo")}</button></div>${faster}`;
  }
  if (better.improved) {
    return html`<div class="better"><h4>${t("better.title")}</h4>${compare(better)}<p class="hint">${t(better.exact ? "better.exact" : "better.found")}</p>
      <button class="button button-primary" type="button" data-better="apply" data-key="better">${icon("sync")}${t("better.apply")}</button></div>${faster}`;
  }
  return html`<div class="note is-quiet"><p><b>${t(better.exact ? "better.best" : "better.none")}</b>${better.exact && t("better.bestWhy")}</p></div>${faster}`;
}

/** Height along the driven metres, the swaps on the ground, and the battery left. Each asset keeps a readable width. */
function profileChart(plan) {
  const [left, right, top, ground, full, flat] = [32, 372, 30, 118, 148, 170];
  const visits = missionProfile(plan, state.crawler.robot), gap = visits.length > 8 ? 4 : 18, room = right - left - gap * (visits.length - 1);
  const least = Math.min(36, (room / visits.length) * 0.6), spare = room - least * visits.length;
  const tallest = Math.max(3, ...plan.stops.map(({ waypoint }) => waypoint.z)), y = (z) => ground - (z / tallest) * (ground - top);
  const charge = (share) => flat - share * (flat - full), fixed = (value) => value.toFixed(1);
  let edge = left;
  const placed = visits.map((visit) => {
    const length = visit.to - visit.from, start = edge, width = least + spare * (plan.crawl ? length / plan.crawl : 1 / visits.length);
    edge += width + gap;
    return { ...visit, start, width, x: (metres) => start + (length ? (metres - visit.from) / length : 0.5) * width };
  });
  const line = (points, x) => points.map(({ metres, z }, i) => `${i ? "L" : "M"}${fixed(x(metres))} ${fixed(y(z))}`).join("");
  const dots = placed.flatMap(({ points, x }) => points.filter(({ stop }) => stop !== null).map(({ metres, z, stop }) => ({ stop, x: x(metres), y: y(z) })));
  let labelled = -Infinity;
  const last = plan.stops.at(-1).driven, lastX = dots.at(-1).x, back = plan.crawl - last;
  const battery = placed.map(({ points, x, swap, start, width }, i) =>
    `${swap ? `V${charge(1)}` : ""}${i ? "L" : "M"}${fixed(start)} ${fixed(charge(points[0].left))}${points.map((point) => `L${fixed(x(point.metres))} ${fixed(charge(point.left))}`).join("")}L${fixed(start + width)} ${fixed(charge(points.at(-1).left))}`).join("");
  const unit = t("profile.height");
  return html`
    <svg class="chart profile" viewBox="0 0 380 180" role="img" aria-label="${t("profile.label", { crawl: formatNumber(plan.crawl, 1), height: formatNumber(tallest, 1), swaps: plan.swaps.length })}">
      <path class="grid" d="M${left} ${top}H${right}M${left} ${full}H${right}M${left} ${flat}H${right}"/><path class="ground" d="M${left} ${ground}H${right}"/>
      <text x="27" y="${top + 4}" text-anchor="end">${formatNumber(tallest, 1)}</text><text x="27" y="${ground + 4}" text-anchor="end">0</text>
      <text x="29" y="${full + 4}" text-anchor="end">100%</text><text x="29" y="${flat + 4}" text-anchor="end">0%</text>
      ${placed.map(({ asset, points, x, start, width }) => {
        const until = points.findLastIndex(({ stop }) => stop !== null) + 1, blocked = asset.insulated;
        return html`${width + gap >= 44 && html`<text x="${fixed(Math.min(right - 18, start + width / 2))}" y="133" text-anchor="middle">${asset.tag}</text>`}
          <path class="crawl ${blocked ? "is-blocked" : ""}" d="${points.at(-1).metres > points[0].metres ? line(points.slice(0, until), x) : `M${fixed(start)} ${fixed(y(points[0].z))}h${fixed(width)}`}"/>
          ${asset.kind === "tank" && html`<path class="return" d="${line(points.slice(until - 1), x)}"/>`}`;
      })}
      ${back > 0.05 && html`<path class="marker" d="M${fixed(lastX)} 17V${ground}"/><text class="is-active" x="${fixed(Math.min(lastX, right - 62))}" y="13" text-anchor="middle">${formatNumber(last, 1)} ${unit}</text>`}
      <text class="is-active" x="${right}" y="13" text-anchor="end">${formatNumber(plan.crawl, 1)} ${unit}</text>
      ${dots.map(({ stop, x, y: at }) => {
        const named = x - labelled >= 13;
        if (named) labelled = x;
        return html`<circle cx="${fixed(x)}" cy="${fixed(at)}" r="${dots.length > 24 ? 2 : 3.5}"/>${named && html`<text class="stop-label" x="${fixed(x - 4)}" y="${fixed(at - 5)}" text-anchor="end">${stop + 1}</text>`}`;
      })}
      <path class="battery" d="${battery}"/>
      ${placed.filter(({ swap }) => swap).map(({ start }) => html`<path class="swap" d="M${fixed(start - gap / 2)} ${ground - 6}l6 6l-6 6l-6 -6z"/>`)}
    </svg>
    <p class="chart-key">${back > 0.05 && t("profile.sum", { last: formatNumber(last, 1), back: formatNumber(back, 1), crawl: formatNumber(plan.crawl, 1) })}</p>
    <ul class="forecast-key profile-key">${back > 0.05 && html`<li><i class="is-return"></i>${t("profile.return")}</li>`}<li><i class="is-battery"></i>${t("profile.battery")}</li>${plan.swaps.length > 0 && html`<li><i class="is-swap"></i>${t("profile.swap")}</li>`}</ul>`;
}

/** On a long line the crew carries the crawler to the next stop instead of crawling, so a swap there can save time. */
function swapEffect({ seconds, crawl, carried, energy }) {
  const signed = (value, unit) => `\u2066${value < 0 ? "−" : "+"}${formatNumber(Math.abs(value), 1)}${unit}\u2069`;
  return t("swap.effect", {
    time: t(seconds < 0 ? "swap.saves" : "swap.adds", { time: formatDuration(Math.abs(seconds)) }), crawl: signed(crawl, ""), carried: signed(carried, ""), energy: signed(energy, " Wh"),
  });
}

function routeMarkup(plan) {
  const { waypoints, history } = state.mission, swaps = new Map(plan.swaps.map((swap) => [swap.before, swap]));
  const buttons = html`<div class="button-row">
    ${history.length > 0 && html`<button class="button" type="button" data-route="undo" data-key="route-undo">${t("mission.undo")}</button>`}
    ${waypoints.length > 0 && html`<button class="button" type="button" data-route="clear" data-key="route-clear">${t("mission.clear")}</button>`}</div>`;
  if (!plan.stops.length) return history.length ? buttons : html``;
  return html`<h3>${t("mission.route")}</h3>
    <ol class="queue waypoints" tabindex="0">${plan.stops.map(({ waypoint, asset, driven, arrival }, order) => {
      const swap = swaps.get(order), blocker = crawlerBlocker(asset, waypoint.index), isTank = asset.kind === "tank";
      return html`${swap && html`<li class="swap-row"><i></i><div><span>${swapText(plan, swap)}</span>
          ${swap.split && html`<small>${swapEffect(swap.extra)}</small>`}</div></li>`}
        <li class="${blocker ? "is-blocked" : ""}"><b class="stop-number">${order + 1}</b>
        <div><span><b dir="ltr">${asset.tag}</b> ${pointName(asset, waypoint.index)}</span>
          <small>${t(isTank ? "mission.stopTank" : "mission.stopPipe", {
            height: formatNumber(waypoint.z, 1), driven: formatNumber(driven, 1), time: formatDuration(arrival),
            bearing: isTank && formatNumber(compass(waypoint.azimuth)), chainage: !isTank && formatNumber(waypoint.chainage, 1),
          })}</small>${blocker && html`<small class="is-loss">${t(`blocker.${blocker}`)}</small>`}</div>
        <button class="icon-button" type="button" data-stop="${waypoints.indexOf(waypoint)}" data-key="stop-${order}" aria-label="${t("mission.remove", { n: order + 1 })}">${icon("trash")}</button></li>`;
    })}</ol>${buttons}`;
}

const HOUR_LIMITS = () => ({
  humidity: WEATHER_LIMITS.humidity, dew: WEATHER_LIMITS.spread, wet: state.crawler.limits.margin, wind: state.crawler.limits.wind,
});
const hourVerdict = (blocker) => (blocker ? t(`forecast.${blocker}`, { limit: HOUR_LIMITS()[blocker] }) : t("forecast.ok"));
const clock = (hour) => `${String(hour).padStart(2, "0")}:00`;

/** Seven days as two lanes each: inspection above, coating below. Nights and past hours are dimmed, and the first fit is outlined. */
function weatherChart({ days, inspecting, inspection, coating, needed }) {
  const [left, right, head, row, lane] = [80, 374, 20, 25, 8], x = (hour) => left + (hour * (right - left)) / 24;
  const rtl = getLanguage() === "ar";
  const runs = (hours, blockerIn) => hours.reduce((list, hour) => {
    const at = Number(hour.time.slice(11, 13)), kind = blockerIn(hour), tone = hour.past ? "is-past" : at < WORK_HOURS[0] || at >= WORK_HOURS[1] ? "is-night" : "", last = list.at(-1);
    if (last?.kind === kind && last.tone === tone && last.to === at) last.to += 1;
    else list.push({ kind, tone, from: at, to: at + 1 });
    return list;
  }, []);
  const laneMarkup = (hours, blockerIn, y, name) => runs(hours, blockerIn).map(({ kind, tone, from, to }) =>
    html`<rect class="is-${kind ?? name} ${tone}" x="${x(from).toFixed(1)}" y="${y}" width="${(x(to) - x(from)).toFixed(1)}" height="${lane}"><title>${t(`forecast.${name}`)} • ${t("forecast.hours", { from: clock(from), to: clock(to), verdict: hourVerdict(kind) })}</title></rect>`);
  const outline = (window, offset) => {
    const day = window ? days.findIndex(({ date }) => date === window.from.slice(0, 10)) : -1, from = Number(window?.from.slice(11, 13));
    return day >= 0 && html`<rect class="fit" x="${(x(from) - 1).toFixed(1)}" y="${head + day * row + offset - 1}" width="${(x(from + needed) - x(from) + 2).toFixed(1)}" height="${lane + 2}" rx="2"/>`;
  };
  return html`<svg class="chart strip" viewBox="0 0 380 ${head + days.length * row + 2}" role="img" aria-label="${t("forecast.label", { inspection: slotText(inspection), coating: slotText(coating) })}">
    ${[6, 12, 18].map((hour) => html`<text x="${x(hour)}" y="13" text-anchor="middle">${clock(hour)}</text>`)}
    ${days.map(({ date, hours }, day) => html`<text direction="${rtl ? "rtl" : "ltr"}" x="72" y="${head + day * row + 13}" text-anchor="${rtl ? "start" : "end"}">${formatDay(date, "numeric")}</text>
      ${laneMarkup(hours, inspecting, head + day * row, "inspection")}${laneMarkup(hours, blockerOf, head + day * row + lane + 2, "coating")}`)}
    <path class="grid" d="M${x(WORK_HOURS[0])} ${head - 2}V${head + days.length * row}M${x(WORK_HOURS[1])} ${head - 2}V${head + days.length * row}"/>
    ${outline(inspection, 0)}${outline(coating, lane + 2)}</svg>`;
}

function renderForecast(weather) {
  const { at, failed, loading } = state.forecast, { days, needed, seconds, loaded } = weather;
  if (!loaded) {
    show($("forecast"), failed && !loading
      ? html`<p class="notice is-error">${t("forecast.failed")} ${t("ready.unknownWindow")}.</p><button class="button" type="button" data-forecast="retry" data-key="forecast-retry">${icon("sync")}${t("forecast.retry")}</button>`
      : html`<p class="hint">${t("forecast.loading")}</p>`);
    return;
  }
  const kinds = new Set(days.flatMap(({ hours }) => hours.flatMap((hour) => [weather.inspecting(hour), blockerOf(hour)]))), fits = (window) => (needed ? slotText(window) : "—");
  show($("forecast"), html`
    ${failed && html`<p class="notice is-error">${t("forecast.saved")}</p>`}
    <dl class="facts tracks"><div><dt><i class="is-inspection"></i>${t("forecast.inspection")}</dt><dd>${fits(weather.inspection)}</dd></div>
      <div><dt><i class="is-coating"></i>${t("forecast.coating")}</dt><dd>${fits(weather.coating)}${needed > 0 && html`<small>${t("forecast.same")}</small>`}</dd></div></dl>
    ${weatherChart(weather)}
    <ul class="forecast-key">${["rain", "wet", "wind", "humidity", "dew", "missing"].filter((kind) => kinds.has(kind)).map((kind) => html`<li><i class="is-${kind}"></i>${hourVerdict(kind)}</li>`)}</ul>
    <p class="hint">${needed ? t("forecast.needed", { hours: needed, duration: formatDuration(seconds) }) : t("forecast.pick")}</p>
    <p class="caution">${t("forecast.note", { from: WORK_HOURS[0], to: WORK_HOURS[1] })}</p>
    ${!weather.hasWind && html`<p class="hint">${t("forecast.noWind")}</p>`}
    <p class="hint">${t("forecast.updated", { time: formatDateTime(at) })}</p>`);
}

function renderCrew(empty) {
  $("crew").hidden = empty;
  if (empty) return;
  const { language, text } = crewText(), { crewNotice } = state.mission;
  for (const button of $("crew-language").children) button.setAttribute("aria-pressed", String(button.dataset.crew === language));
  Object.assign($("crew-text"), { textContent: text, lang: language, dir: language === "ar" ? "rtl" : "ltr" });
  $("crew-notice").textContent = crewNotice ? t(crewNotice.key) : "";
  $("crew-notice").classList.toggle("is-error", Boolean(crewNotice?.error));
}

async function copyCrewBrief() {
  let crewNotice = { key: "crew.copied" };
  try {
    await navigator.clipboard.writeText(crewText().text);
  } catch {
    $("crew-preview").open = true;
    getSelection().selectAllChildren($("crew-text"));
    crewNotice = { key: "gateway.copyFailed", error: true };
  }
  state.mission.crewNotice = crewNotice;
  $("crew-notice").textContent = t(crewNotice.key);
  $("crew-notice").classList.toggle("is-error", Boolean(crewNotice.error));
}

const crawlerPart = (name) => (name in ROBOT ? "robot" : "limits");

function fillCrawlerForm() {
  for (const input of $("crawler-form").querySelectorAll("input")) {
    const { name } = input, scale = CRAWLER_UNITS[name] ?? 1, [min, max] = (ROBOT_RANGES[name] ?? LIMIT_RANGES[name]).map((value) => value * scale);
    Object.assign(input, { min, max, value: Number((state.crawler[crawlerPart(name)][name] * scale).toFixed(3)) });
  }
}

function changeCrawler(next) {
  state.crawler = { robot: cleanRobot(next.robot), limits: cleanLimits(next.limits) };
  savePreference(CRAWLER_KEY, JSON.stringify(state.crawler));
  state.mission.applied = null;
  routeChanged();
}

function renderCrawlerDetail(plan) {
  const parts = decompose(plan, state.crawler.robot);
  show($("crawler-detail"), html`
    <h3>${t("crawler.energy")}</h3>
    <dl class="facts"><div><dt>${t("crawler.usableWh")}</dt><dd>${measure(plan.budget, "Wh", 1)}</dd></div>
      ${Object.entries(parts).map(([part, { seconds, energy }]) => html`<div><dt>${t(`crawler.part.${part}`)}</dt><dd>${formatDuration(seconds)} • ${measure(energy, "Wh", 1)}</dd></div>`)}
      ${plan.packs.map(({ first, last, energy, share, overrun }, n) => html`<div><dt>${t("crawler.packUse", { n: n + 1, first: first + 1, last: last + 1 })}</dt><dd class="${overrun ? "is-loss" : ""}">${measure(energy, "Wh", 1)} • ${percentText(share)}</dd></div>`)}</dl>
    <ul class="engineer-notes"><li>${t("crawler.noteEnergy")}</li><li>${t("crawler.noteWeather", { humidity: WEATHER_LIMITS.humidity, spread: WEATHER_LIMITS.spread })}</li><li>${t("crawler.noteStandards")}</li></ul>`);
}

/** Loads the forecast when the saved one is over an hour old. The last good one stays on the device for offline use. */
async function loadForecast() {
  const { forecast } = state;
  if (forecast.loading) return;
  if (!forecast.hours) {
    try {
      const saved = JSON.parse(readPreference(FORECAST_KEY));
      if (saved) Object.assign(forecast, { hours: readForecast(saved.response), at: saved.at });
    } catch { /* unreadable: the network copy replaces it */ }
  }
  if (Date.now() - forecast.at < FORECAST_FRESH_MS && missionWeatherNow({ total: 0 }).loaded) return;
  forecast.loading = true;
  try {
    const response = await (await fetchOk(forecastUrl(region(HOME_REGION).coordinates))).json();
    Object.assign(forecast, { hours: readForecast(response), at: Date.now(), failed: false });
    savePreference(FORECAST_KEY, JSON.stringify({ at: forecast.at, response }));
  } catch (error) {
    console.error(error);
    forecast.failed = true;
  }
  forecast.loading = false;
  if (shownTab() === "mission") renderMission();
}

const dayWindows = (days) => days.map(({ date, best }) => ({ date, from: best?.from ?? null, to: best?.to ?? null, hours: best?.hours ?? 0 }));

function exportMission() {
  const { plan, weather, readiness, aside } = missionNow(), { robot, limits } = state.crawler;
  const text = missionFile({
    plan, robot, readingOf: (assetId, index) => latestAssessment(assetId).points[index], site: regionName(HOME_REGION), createdAt: muscatNow(),
    notice: `${t("mission.fileNotice")} ${t("cmms.review")}`, extras: missionExtras({ plan, weather, readiness, aside, robot }),
    weather: weather.loaded ? {
      source: "Open-Meteo", fetched_at: new Date(state.forecast.at).toISOString(), timezone: "Asia/Muscat",
      limits: { humidity_below_percent: WEATHER_LIMITS.humidity, dew_point_margin_c: WEATHER_LIMITS.spread, rain_mm: 0 },
      windows: dayWindows(weather.coatingDays),
      inspection_limits: { dry_grip_dew_margin_c: limits.margin, rain_mm: 0, wind_below_km_h: weather.hasWind ? limits.wind : null },
      inspection_windows: dayWindows(weather.days),
    } : null,
  });
  saveFile(text, MIME.json, `rasd-mission-${today()}.json`);
}

// ---------------------------------------------------------------- Integrity passport

const pageAddress = () => `${location.origin}${location.pathname}`;
const groupedHash = (hash) => html`<code class="fingerprint" dir="ltr">${hash.match(/.{8}/g).join(" ")}</code>`;

function qrMarkup(passport) {
  // The plant passport is long: the lower correction level keeps its modules large enough to scan from paper.
  const code = qrcode(0, passport.facility ? "L" : "M");
  for (const [text, mode] of qrSegments(verifyLink(pageAddress(), passport))) code.addData(text, mode);
  code.make();
  const size = code.getModuleCount(), cells = Array.from({ length: size }, (_, index) => index);
  const path = cells.flatMap((row) => cells.filter((column) => code.isDark(row, column)).map((column) => `M${column + 4} ${row + 4}h1v1h-1z`)).join("");
  // Three whole pixels per module: uneven modules are hard for a camera to read.
  return html`<figure class="passport-qr"><svg width="${(size + 8) * 3}" viewBox="0 0 ${size + 8} ${size + 8}" shape-rendering="crispEdges" role="img" aria-label="${t("passport.qrLabel")}"><path fill="#fff" d="M0 0h${size + 8}v${size + 8}H0z"/><path fill="#000" d="${path}"/></svg><figcaption>${t("passport.scan")}</figcaption></figure>`;
}

const passportSummary = (passport, withCode = true) => html`
  <div class="passport-seal">
    ${withCode && (typeof qrcode === "undefined" ? html`<p class="hint">${t("passport.noQr")}</p>` : qrMarkup(passport))}
    <dl class="facts">
      <div><dt>${t("passport.subject")}</dt><dd><bdi dir="ltr">${passport.subject}</bdi></dd></div>
      <div><dt>${t("passport.issued")}</dt><dd><bdi dir="ltr">${passport.issuedAt.slice(0, 19).replace("T", " ")}</bdi></dd></div>
      <div><dt>${t("passport.points")}</dt><dd>${passport.rows.length}</dd></div>
      <div class="is-stacked"><dt>${t("passport.fingerprint")}</dt><dd>${groupedHash(passport.hash)}</dd></div>
    </dl>
  </div>`;

const passportTable = ({ rows }) => html`<table class="passport-table">
  <thead><tr><th>${t("report.asset")}</th><th>${t("passport.measured")}</th><th>T-min</th><th>CR</th><th>RUL</th><th>${t("passport.date")}</th><th>${t("passport.source")}</th><th>${t("report.status")}</th></tr></thead>
  <tbody>${rows.map(({ tag, point, thickness, minimum, rate, rul, date, cui, source, status }) => html`<tr>
    <td><bdi dir="ltr"><b>${tag}</b> #${point}</bdi></td><td>${measure(thickness, "mm", 1)}</td><td>${measure(minimum, "mm", 1)}</td><td>${measure(rate, "mm/yr", 3)}</td><td>${lifeText(rul)}</td>
    <td><bdi dir="ltr">${date}</bdi></td><td>${t(`passport.source.${source}`)}</td><td>${statusChip(status)}${cui && " CUI"}</td></tr>`)}</tbody></table>`;

const isTrial = ({ rows }) => rows.some(({ source }) => source !== "entered");

async function openPassport(assetId = null) {
  const items = (assetId ? [assetId] : state.assets.map(({ id }) => id)).map(latestAssessment);
  let passport = null;
  try {
    passport = await issuePassport(items, muscatNow(), { facility: !assetId });
  } catch (error) {
    console.error(error);
  }
  state.passport = { passport, verdict: null, checking: false, notice: null };
  showPassport();
}

function showPassport() {
  renderPassport();
  if (!$("passport-dialog").open) $("passport-dialog").showModal();
}

/** Opens the check when the address carries a passport, as it does after scanning a QR code. */
async function checkPassportLink() {
  const code = passportInLink(location.hash);
  if (code === null) return;
  let verdict = null, failed = false;
  state.passport = { passport: null, verdict, checking: true, notice: null };
  showPassport();
  try {
    verdict = await verifyPassport(code);
  } catch (error) {
    console.error(error);
    failed = true;
  }
  state.passport = { passport: verdict?.passport ?? null, verdict, checking: true, failed, notice: null };
  renderPassport();
}

const verdictOf = ({ verdict, failed }) => {
  if (failed) return "failed";
  if (!verdict) return "unreadable";
  return !verdict.intact ? "changed" : verdict.consistent ? "intact" : "inconsistent";
};

function renderPassport() {
  const { passport, checking, notice } = state.passport;
  $("passport-title").textContent = t(checking ? "passport.verifyTitle" : "passport.title");
  $("passport-intro").textContent = checking ? t("passport.verifyIntro") : passport ? t(passport.facility ? "passport.introFacility" : "passport.introAsset", passport) : "";
  $("passport-actions").hidden = checking || !passport;
  const outcome = checking ? verdictOf(state.passport) : passport ? null : "failed";
  show($("passport-content"), html`
    ${outcome && html`<p class="verdict is-${outcome === "intact" ? "intact" : "critical"}" role="status">${icon(outcome === "intact" ? "passport" : "alert")}<b>${t(`passport.${outcome}`)}</b></p>`}
    ${passport && html`${!checking && documentBrand()}${passportSummary(passport, !checking)}
      ${isTrial(passport) && html`<p class="caution">${t("passport.trial")}</p>`}
      <div class="order-table" tabindex="0" role="region" aria-label="${t("passport.points")}">${passportTable(passport)}</div>
      <p class="hint">${t("passport.statement")}${!checking && hasBrand() && ` ${t("brand.unsealed")}`}</p>
      ${!checking && html`<p class="hint">${t("passport.linkHint")}</p>`}`}`);
  $("passport-notice").textContent = notice ? t(notice.key) : "";
  $("passport-notice").classList.toggle("is-error", Boolean(notice?.error));
}

function downloadPassport() {
  const { passport } = state.passport;
  const text = passportFile(passport, { link: verifyLink(pageAddress(), passport), notice: t(isTrial(passport) ? "passport.trial" : "report.notice"), statement: t("passport.statement") });
  saveFile(text, MIME.json, `rasd-passport-${passport.subject}-${today()}.json`);
}

async function copyPassportLink() {
  try {
    await navigator.clipboard.writeText(verifyLink(pageAddress(), state.passport.passport));
    state.passport.notice = { key: "passport.copied" };
  } catch {
    state.passport.notice = { key: "gateway.copyFailed", error: true };
  }
  renderPassport();
}

function passportClosed() {
  if (passportInLink(location.hash) !== null) history.replaceState(null, "", location.pathname + location.search);
  state.passport = { passport: null, verdict: null, checking: false, notice: null };
}

/** One printed page for the passport in the open dialog, with room for the signature that the fingerprint does not replace. */
function renderPassportSheet({ passport, checking }) {
  show($("report"), html`
    <header>${!checking && documentBrand()}<div><h1>${t(checking ? "passport.verifyTitle" : "passport.title")}</h1><p>${t("brand.name")} • ${t("brand.tagline")}</p></div>
      <dl><div><dt>${t("report.site")}</dt><dd>${regionName(HOME_REGION)}</dd></div><div><dt>${t("report.issued")}</dt><dd>${formatDate(passport.issuedAt)}</dd></div></dl></header>
    ${checking && html`<p class="report-notice"><b>${t(`passport.${verdictOf(state.passport)}`)}</b></p>`}
    ${isTrial(passport) && html`<p class="report-notice"><b>${t("passport.trial")}</b></p>`}
    ${passportSummary(passport)}
    ${passportTable(passport)}
    <p class="report-small">${t("passport.statement")} ${!checking && hasBrand() && `${t("brand.unsealed")} `}${t("report.notice")}</p>
    <dl class="signatures">${["engineer", "signature", "signDate"].map((key) => html`<div><dt>${t(`passport.${key}`)}</dt><dd></dd></div>`)}</dl>
    ${visionFooter()}`);
}

async function printReport() {
  const sealed = assessments;
  try {
    reportPassport = { assessments: sealed, passport: await issuePassport(sealed, muscatNow(), { facility: true }) };
  } catch (error) {
    // The report is still useful without its fingerprint, and says that it has none.
    console.error(error);
  }
  window.print();
}

// ---------------------------------------------------------------- Import and report

function importInspections(text, file) {
  try {
    const updates = readInspections(text, state.assets, INSPECTION_DATES);
    const at = Date.now();
    state.imports.push(...updates.map((update) => ({ ...update, at })));
    rebuildAssets();
    state.quarter = Math.max(...updates.map((update) => update.quarter));
    const older = updates.filter(({ assetId, point, quarter, reading }) => (
      state.assets.find((asset) => asset.id === assetId).points[point].readings[quarter].date > reading.date)).length;
    state.notice = { key: older ? "data.importedOlder" : "data.imported", params: { count: updates.length, older, file } };
    stopPlaying();
    assess();
  } catch (error) {
    if (!(error instanceof CsvError)) throw error;
    state.notice = { key: error.code, params: error.params, error: true };
  }
  renderData();
}

async function importFile(file) {
  if (!file) return;
  let text;
  try {
    // A UTF-8 character takes at most four bytes, so larger files cannot pass the character limit.
    text = file.size > MAX_CSV_CHARS * 4 ? "x".repeat(MAX_CSV_CHARS + 1) : await file.text();
  } catch {
    state.notice = { key: "csvUnreadable", error: true };
    renderData();
    return;
  }
  importInspections(text, file.name);
}

function renderReport() {
  const counts = countByStatus(assessments);
  const urgent = assessments.filter((item) => item.status !== "healthy").sort(bySeverity);
  const shortest = assessments.reduce((least, item) => {
    const rul = Math.min(...item.points.map((point) => point.rul));
    return rul < least.rul ? { rul, tag: item.asset.tag } : least;
  }, { rul: Infinity, tag: "" });
  const { plan: waves } = decide("all", REPORT_BASIS);
  const simulated = assessments.filter(({ points }) => points.some(({ reading }) => reading.simulated)).map(({ asset }) => asset.tag);
  const inspected = INSPECTION_DATES[state.quarter].slice(0, 4);
  const actions = [...new Set(urgent.map(({ asset, governing }) => recommendation(asset, governing)))].map((text) => ({
    text, tags: urgent.filter(({ asset, governing }) => recommendation(asset, governing) === text).map(({ asset }) => asset.tag),
  }));
  const proposed = ordersFor(urgentSpots(), HOME_REGION, muscatNow());
  const photos = latestPhotos(state.photos);
  show($("report"), html`
    <header>${documentBrand()}<div><h1>${t("report.title")}</h1><p>${t("brand.name")} • ${t("brand.tagline")}</p></div>
      <dl><div><dt>${t("report.site")}</dt><dd>${regionName(HOME_REGION)}</dd></div><div><dt>${t("report.period")}</dt><dd>${QUARTERS[state.quarter]} ${inspected}</dd></div>
      <div><dt>${t("report.issued")}</dt><dd>${formatDate(Date.now())}</dd></div>${state.status && html`<div><dt>${t("report.data")}</dt><dd>${formatDateTime(state.status.generated_at)}</dd></div>`}</dl></header>
    <p class="report-notice">${t("report.notice")}</p>
    ${simulated.length > 0 && html`<p class="report-notice"><b>${t("report.simulated", { tags: simulated.join(", ") })}</b></p>`}
    <h2>${t("report.summary")}</h2>
    <p>${t("report.summaryText", { total: assessments.length, ...counts, rul: lifeText(shortest.rul), tag: shortest.tag })}</p>
    <h2>${t("report.priority")}</h2>
    ${urgent.length ? html`<table><thead><tr><th>${t("report.asset")}</th><th>${t("report.location")}</th><th>${t("report.status")}</th><th>${t("inspector.current")}</th><th>T-min</th><th>CR</th><th>RUL</th><th>${t("report.next")}</th></tr></thead>
      <tbody>${urgent.map(({ asset, governing, status }) => html`<tr><td><b dir="ltr">${asset.tag}</b> ${localized(asset.name)}</td><td>${pointName(asset, governing.index)}</td><td>${statusChip(status)}${governing.reading.cui && " CUI"}</td>
        <td>${measure(governing.reading.thickness, "mm", 1)}</td><td>${measure(governing.minimum, "mm", 1)}</td><td>${measure(governing.rate, "mm/yr", 3)}</td><td>${lifeText(governing.rul)}</td><td>${status === "critical" ? t("inspector.now") : formatDate(governing.nextInspection)}</td></tr>`)}</tbody></table>
      <h2>${t("report.recommendations")}</h2><ul>${actions.map(({ text, tags }) => html`<li><b dir="ltr">${tags.join(", ")}</b>: ${text}</li>`)}</ul>` : html`<p>${t("report.none")}</p>`}
    ${proposed.length > 0 && html`<h2>${t("report.orders")}</h2>
      <table><thead><tr><th>${t("cmms.number")}</th><th>${t("cmms.tag")}</th><th>${t("cmms.failure")}</th><th>${t("cmms.priority")}</th><th>${t("report.window")}</th><th>${t("plan.coating")}</th><th>${t("plan.cost")}</th></tr></thead>
      <tbody>${proposed.map(({ order, plan, asset, point }) => html`<tr><td><bdi dir="ltr">${order.number}</bdi></td><td><b dir="ltr">${order.tag}</b> ${pointName(asset, point.index)}</td><td>${t(`failure.${order.failure}`)}</td><td>${t(`cmms.priority.${order.priority}`)}</td>
        <td>${planWindow(plan)}</td><td>${t(`coating.${plan.coating}`)}</td><td>${omr(plan.cost.total)}</td></tr>`)}
        <tr><th colspan="6">${t("report.total")}</th><td><b>${omr(proposed.reduce((sum, { plan }) => sum + plan.cost.total, 0))}</b><br>${usd(proposed.reduce((sum, { plan }) => sum + plan.cost.total, 0))}</td></tr></tbody></table>
      <p class="report-small">${t("cmms.batchHint")} ${t("plan.note")}</p>`}
    ${photos.length > 0 && html`<h2>${t("report.evidence")}</h2>
      <div class="report-photos">${photos.map((photo) => html`<figure><img src="${photo.image}" alt=""><figcaption>${gradeBadge(photo.grade)} <b dir="ltr">${photoLabels(photo).tag}</b> ${photoLabels(photo).point}<br>${t(`vision.type.${photo.type}`)} • <bdi dir="ltr">${formatNumber(photo.area, 2)}%</bdi><br>${formatDate(photo.date)}${photo.sample && html` • <b>${t("vision.sampleTag")}</b>`}</figcaption></figure>`)}</div>
      <p class="report-small">${t("vision.note")}</p>`}
    ${state.status && html`<h2>${t("report.climate")}</h2>
      <table><thead><tr><th>${t("report.region")}</th><th>${t("climate.temperature")}</th><th>${t("climate.humidity")}</th><th>${t("climate.chloride")}</th><th>${t("climate.wetness")}</th><th>${t("climate.carbon_steel")}</th><th>${t("climate.category")}</th></tr></thead>
      <tbody>${state.status.comparison.ranking_by_carbon_steel_rate.map(({ location_id: id }) => climateAt(id)).map((location) => html`<tr><td>${regionName(location.location_id)}</td><td>${measure(location.temperature_c, "°C", 1)}</td><td>${measure(location.humidity_percent, "%")}</td>
        <td>${measure(location.chloride_24h_mg_m2_day, "mg/m²·day")}</td><td>${measure(location.annual_tow_hours, "h")}</td><td>${measure(location.carbon_steel_um_per_year, "µm/yr", 1)}</td><td>${location.estimated_iso_9223_category}</td></tr>`)}</tbody></table>
      <p class="report-small">${t("climate.disclaimer")}</p>`}
    <h2>${t("report.decision")}</h2>
    <table class="report-decision"><thead><tr><th>${t("report.wave")}</th><th>${t("report.waveAssets")}</th><th>${t("plan.cost")}</th></tr></thead>
      <tbody>${waves.waves.filter(({ entries }) => entries.length).map(({ id, entries, cost }) => html`<tr><td>${t(`wave.${id}`)} (${entries.length})</td><td><b dir="ltr">${entries.map(({ asset }) => asset.tag).join(", ")}</b></td><td>${cost.total ? rangeText(cost) : "—"}</td></tr>`)}
      <tr><th colspan="2">${t("report.total")}</th><td><b>${rangeText(waves.cost)}</b></td></tr></tbody></table>
    <p>${t("decision.exposure")}: <b>${waves.exposure > 0 ? moneyText(waves.exposure) : t("decision.exposureNone")}</b></p>
    <p class="report-small">${t("report.decisionNote")}</p>
    <h2>${t("passport.title")}</h2>
    ${reportPassport.assessments === assessments ? html`${passportSummary(reportPassport.passport)}<p class="report-small">${t("passport.statement")}${hasBrand() && ` ${t("brand.unsealed")}`}</p>` : html`<p class="report-small">${t("passport.reportHint")}</p>`}
    ${visionFooter()}`);
}

// ---------------------------------------------------------------- Layout and actions

/** Keeps the camera centred on the part of the map that no panel covers. */
function updateLayout(animate = true) {
  const compact = compactLayout.matches;
  $("app").dataset.panel = shownTab() ?? "";
  if (!twin) return;
  const covered = (id) => ($(id).hidden ? null : $(id).getBoundingClientRect());
  const panel = covered("panel"), inspector = covered("inspector");
  const padding = { top: 90, right: 20, bottom: 110, left: 20 };
  if (compact) {
    const sheet = inspector ?? panel;
    padding.top = inspector ? 125 : 160;
    padding.bottom = sheet ? window.innerHeight - sheet.top : state.tour === null ? 190 : 280;
    // Keep clear of the map tools, which sit on the end side while no sheet is open.
    if (!sheet) padding[getLanguage() === "ar" ? "left" : "right"] = 64;
  } else {
    const rail = document.querySelector(".rail").getBoundingClientRect();
    for (const area of [rail, panel, inspector].filter(Boolean)) {
      if (area.left + area.width / 2 < window.innerWidth / 2) padding.left = Math.max(padding.left, area.right + 16);
      else padding.right = Math.max(padding.right, window.innerWidth - area.left + 16);
    }
  }
  twin.setPadding(padding, animate);
}

/** The open side panel, or null while the inspector takes its place on narrower screens. */
const shownTab = () => (singlePanelLayout.matches && state.selected ? null : state.tab);

function renderPanel() {
  const tab = shownTab();
  $("panel").hidden = !tab;
  if (tab !== drawnTab && tab !== "scenario") drawTwin();
  for (const button of document.querySelectorAll("[data-tab]")) button.setAttribute("aria-pressed", String(button.dataset.tab === tab));
  for (const section of document.querySelectorAll("[data-panel].panel-body")) section.hidden = section.dataset.panel !== tab;
  if (!tab) return;
  $("panel-title").textContent = t(TABS[tab]);
  ({ assets: renderAssetTree, field: renderField, climate: renderClimate, scenario: renderScenario, mission: renderMission, data: renderData })[tab]();
  if (tab === "scenario") drawTwin();
}

/** What the map shows: the simulated walls while the simulator is open, otherwise the selected quarter. */
function shownAssessments() {
  if (shownTab() !== "scenario" || !simulation) return assessments;
  const simulated = simulation[state.scenario.scenario].assessments;
  return state.assets.map(({ id }) => simulated.find(({ asset }) => asset.id === id) ?? latestAssessment(id));
}

function drawTwin() {
  const simulating = shownTab() === "scenario";
  drawnTab = shownTab();
  twin?.update(shownAssessments(), state.colorMode);
  twin?.setMission(drawnTab === "mission" ? route : null);
  $("scenario-badge").hidden = !simulating;
  $("scenario-badge").textContent = simulating ? t("scenario.badge", { name: scenarioName(state.scenario.scenario) }) : "";
  // The simulator always starts from today, so the quarter slider would have no effect.
  for (const id of ["timeline", "play-button"]) $(id).disabled = simulating;
}

function openTab(tab) {
  state.tab = tab;
  if (tab && singlePanelLayout.matches) state.selected = null;
  if (tab === "scenario" && playTimer) { stopPlaying(); renderTimeline(); }
  if (tab === "mission") loadForecast();
  renderSelection();
  updateLayout();
}

function renderSelection() {
  renderInspector();
  renderPanel();
  twin?.select(state.selected ? assessmentOf(state.selected.id).asset : null);
}

function selectAsset(id, point = assessmentOf(id).governing.index) {
  const changed = state.selected?.id !== id;
  state.selected = { id, point };
  state.region = HOME_REGION;
  if (!fieldInput("thickness").value) aimField(id, point);
  if (compactLayout.matches) state.tab = null;
  renderSelection();
  renderRegionMenu();
  updateLayout(false);
  if (changed) twin?.focusAsset(assessmentOf(id).asset);
}

/** A click on the map serves the open panel: it adds a waypoint, picks the simulated asset, or opens the inspector. */
function pickOnMap(id, point, spot) {
  if (shownTab() === "mission") addWaypoint(id, point, spot);
  else if (shownTab() === "scenario") changeScenario({ scope: id });
  else selectAsset(id, point);
}

function closeInspector() {
  const id = state.selected.id;
  state.selected = null;
  renderSelection();
  updateLayout();
  document.querySelector(`#asset-tree [data-asset="${id}"]`)?.focus();
}

function goToRegion(id) {
  toggleRegionMenu(false);
  state.region = id;
  if (state.selected && id !== HOME_REGION) state.selected = null;
  renderSelection();
  renderRegionMenu();
  updateLayout(false);
  if (id) twin?.focusRegion(id);
  else twin?.focusOman();
}

function assess() {
  assessments = state.assets.map((asset) => assessAsset(asset, state.quarter));
  renderKpis();
  renderTimeline();
  renderInspector();
  renderAction();
  // New readings, so the map is drawn again even when the open panel is the same. The route follows the new assets.
  planRoute();
  drawnTab = undefined;
  renderPanel();
  const { length } = urgentSpots();
  $("orders-button").querySelector("span").textContent = t("cmms.batchButton", { count: length });
  $("orders-button").disabled = !length;
}

function stopPlaying() {
  clearInterval(playTimer);
  playTimer = null;
}

function togglePlaying() {
  if (playTimer) stopPlaying();
  else {
    if (state.quarter === 3) state.quarter = 0;
    playTimer = setInterval(() => {
      state.quarter += 1;
      if (state.quarter === 3) stopPlaying();
      assess();
    }, PLAY_STEP_MS);
  }
  assess();
}

function renderBasemapButton() {
  const label = t(state.basemap === "dark" ? "map.satellite" : "map.dark");
  $("basemap-button").setAttribute("aria-label", label);
  $("basemap-button").title = label;
  $("basemap-button").setAttribute("aria-pressed", String(state.basemap === "satellite"));
}

function applyLanguage() {
  const language = getLanguage();
  document.documentElement.lang = language;
  document.documentElement.dir = language === "ar" ? "rtl" : "ltr";
  for (const node of document.querySelectorAll("[data-i18n]")) node.textContent = t(node.dataset.i18n);
  for (const node of document.querySelectorAll("[data-i18n-placeholder]")) node.placeholder = t(node.dataset.i18nPlaceholder);
  for (const node of document.querySelectorAll("[data-i18n-alt]")) node.alt = t(node.dataset.i18nAlt);
  for (const node of document.querySelectorAll("[data-i18n-title]")) node.title = t(node.dataset.i18nTitle);
  for (const node of document.querySelectorAll("[data-i18n-label]")) {
    node.setAttribute("aria-label", t(node.dataset.i18nLabel));
    if (node.dataset.tool) node.title = t(node.dataset.i18nLabel);
  }
  for (const span of $("language-button").children) span.classList.toggle("is-active", span.lang === language);
  renderBrand();
  renderTour();
  renderBasemapButton();
  renderRegionMenu();
  renderLegend();
  renderFieldForm();
  renderData();
  assess();
  renderConnection();
  photosChanged();
  renderOrder();
  if ($("passport-dialog").open) renderPassport();
}

// Storage can be blocked by browser privacy settings; the choice then lasts for this visit.
function readPreference(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function savePreference(key, value) {
  try { localStorage.setItem(key, value); return true; } catch { return false; }
}

function switchLanguage() {
  setLanguage(getLanguage() === "ar" ? "en" : "ar");
  savePreference(LANGUAGE_KEY, getLanguage());
  applyLanguage();
  updateLayout();
}

// ---------------------------------------------------------------- Data loading

async function fetchOk(path, options) {
  const response = await fetch(path, options);
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response;
}

async function loadClimate() {
  const [status, insights] = await Promise.allSettled(["latest_status", "regional_insights"].map(
    async (name) => (await fetchOk(`./data/${name}.json`, { cache: "no-store" })).json()));
  for (const result of [status, insights]) if (result.status === "rejected") console.error(result.reason);
  // A failed refresh keeps the last good reading; the header flags it once it is stale.
  if (status.status === "fulfilled") state.status = status.value;
  if (insights.status === "fulfilled") state.insights = insights.value;
  state.dataFailed = !state.status;
  renderConnection();
  renderKpis();
  renderRegionMenu();
  renderInspector();
  renderPanel();
}

async function loadArchive() {
  try {
    state.archive = summarizeArchive(await (await fetchOk("./data/oman_corrosion_archive.csv", { cache: "no-cache" })).text());
    state.archiveFailed = false;
  } catch (error) {
    console.error(error);
    state.archiveFailed = true;
  }
  renderInspector();
  renderPanel();
}

// ---------------------------------------------------------------- Events

function bindEvents() {
  const on = (id, type, handler) => $(id).addEventListener(type, handler);
  /** Delegated clicks: runs `handler(value, element)` for the closest element carrying the data attribute. */
  const onData = (id, name, handler) => on(id, "click", (event) => {
    const target = event.target.closest(`[data-${name}]`);
    if (target) handler(target.dataset[name.replace(/-(\w)/g, (_, letter) => letter.toUpperCase())], target);
  });

  for (const button of document.querySelectorAll("[data-tab]")) {
    button.addEventListener("click", () => openTab(shownTab() === button.dataset.tab ? null : button.dataset.tab));
  }
  on("panel-close", "click", () => {
    const tab = state.tab;
    openTab(null);
    document.querySelector(`[data-tab="${tab}"]`).focus();
  });
  on("language-button", "click", switchLanguage);
  document.querySelector(".skip-link").addEventListener("click", (event) => {
    event.preventDefault();
    openTab("assets");
    $("asset-search").focus();
  });

  on("region-button", "click", () => {
    toggleRegionMenu($("region-menu").hidden);
    if (!$("region-menu").hidden) $("region-menu").querySelector('[aria-current="true"]')?.focus();
  });
  onData("region-menu", "region", (id) => { goToRegion(id || null); $("region-button").focus(); });
  on("command-input", "focus", runSearch);
  on("command-input", "input", runSearch);
  on("command-input", "keydown", searchKey);
  on("command-input", "blur", closeSearch);
  // Keeps the focus in the field, so the list is still open when the click arrives.
  on("command-list", "pointerdown", (event) => event.preventDefault());
  on("command-list", "mousedown", (event) => event.preventDefault());
  onData("command-list", "result", (index) => chooseResult(Number(index)));

  on("action-simulate", "click", openDecision);
  on("action-order", "click", orderCritical);
  on("action-dismiss", "click", () => { state.actionHidden = true; renderAction(); $("language-button").focus(); });
  on("tour-button", "click", () => goToStep(0));
  onData("tour", "tour-go", moveTour);

  on("brand-button", "click", openBrand);
  on("brand-close", "click", () => $("brand-dialog").close());
  on("brand-choose", "click", () => $("brand-file").click());
  on("brand-file", "change", (event) => {
    const [file] = event.target.files;
    if (file) pickLogo(file);
    event.target.value = "";
  });
  on("brand-remove", "click", () => { state.brandDraft = { logo: null, notice: null }; renderBrandForm(); $("brand-choose").focus(); });
  on("brand-reset", "click", () => saveBrand({}));
  on("brand-form", "submit", (event) => { event.preventDefault(); saveBrand({ name: event.target.elements.name.value, logo: state.brandDraft.logo }); });
  $("brand-form").elements.name.maxLength = MAX_NAME;

  document.addEventListener("pointerdown", (event) => {
    if (!event.target.closest(".command")) $("command-input").blur();
    if (!event.target.closest(".region-picker")) toggleRegionMenu(false);
  });
  document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.code === "KeyK" && !document.querySelector("dialog[open]")) {
      event.preventDefault();
      $("command-input").focus();
      return;
    }
    if (event.key !== "Escape" || document.querySelector("dialog[open]")) return;
    if (!$("region-menu").hidden) { toggleRegionMenu(false); $("region-button").focus(); }
    else if (state.tour !== null) endTour();
    else if (state.selected) closeInspector();
    else if (state.tab && compactLayout.matches) openTab(null);
  });

  on("timeline", "input", (event) => { stopPlaying(); state.quarter = Number(event.target.value); assess(); });
  on("play-button", "click", togglePlaying);
  onData("legend", "mode", (mode) => { state.colorMode = mode; renderLegend(); assess(); });

  on("asset-search", "input", (event) => { state.query = event.target.value; renderAssetTree(); });
  onData("asset-filters", "filter", (status) => { state.filter = status || null; renderAssetTree(); });
  onData("asset-tree", "asset", (id) => { selectAsset(id); $("inspector").focus({ preventScroll: true }); });

  onData("inspector", "close", closeInspector);
  onData("inspector", "point", (index) => {
    state.selected.point = Number(index);
    if (!fieldInput("thickness").value) aimField(state.selected.id, state.selected.point);
    renderInspector();
  });
  onData("inspector", "inspect", () => {
    const { id, point } = state.selected;
    fieldInput("thickness").value = "";
    openTab("field");
    aimField(id, point);
    fieldInput("thickness").focus();
  });

  for (const [id, spot] of [["inspector", () => ({ assetId: state.selected.id, point: state.selected.point })], ["field-vision", () => ({ assetId: state.field.assetId, point: state.field.point })]]) {
    onData(id, "photo-action", (action) => {
      if (action === "sample") inspectPhoto(spot());
      else if (action === "mask") { state.vision.mask = !state.vision.mask; photosChanged(); }
      else {
        photoSpot = spot();
        $(action === "camera" ? "photo-camera" : "photo-file").click();
      }
    });
    onData(id, "photo-delete", deletePhoto);
    onData(id, "photo-open", (photoId) => {
      const { assetId, point } = state.photos.find((photo) => photo.id === photoId);
      state.vision.shown = photoId;
      if (id === "inspector") {
        state.selected.point = point;
        renderInspector();
      } else {
        aimField(assetId, point);
      }
    });
  }
  for (const id of ["photo-camera", "photo-file"]) {
    on(id, "change", (event) => {
      const [file] = event.target.files;
      if (file) inspectPhoto(photoSpot, file);
      event.target.value = "";
    });
  }
  on("inspector", "change", (event) => {
    if (!event.target.matches("[data-plan-region]")) return;
    state.planRegion = event.target.value;
    renderInspector();
  });
  onData("inspector", "order", () => openOrder([{ assetId: state.selected.id, point: state.selected.point }], { regionId: state.planRegion }));
  on("orders-button", "click", () => openOrder(urgentSpots(), { batch: true }));
  on("order-close", "click", () => $("order-dialog").close());
  onData("order-systems", "system", (system) => { Object.assign(state.order, { system, notice: null }); renderOrder(); });
  onData("order-formats", "format", (format) => { Object.assign(state.order, { format, notice: null }); renderOrder(); });
  on("order-codes", "submit", (event) => event.preventDefault());
  on("order-codes", "input", (event) => {
    savePreference(CODES_KEY, JSON.stringify(Object.fromEntries(new FormData(event.currentTarget))));
    renderOrder();
  });
  onData("inspector", "passport", () => openPassport(state.selected.id));
  onData("inspector", "what-if", () => {
    Object.assign(state.decision, { mode: "plan", course: state.selected.point });
    state.scenario.scope = state.selected.id;
    openTab("scenario");
    $("panel").focus({ preventScroll: true });
  });
  on("passport-button", "click", () => openPassport());
  on("passport-close", "click", () => $("passport-dialog").close());
  on("passport-dialog", "close", passportClosed);
  on("passport-print", "click", () => window.print());
  on("passport-download", "click", downloadPassport);
  on("passport-copy", "click", copyPassportLink);
  window.addEventListener("hashchange", checkPassportLink);

  on("scenario-form", "submit", (event) => event.preventDefault());
  fillScenarioForm();
  on("scenario-form", "input", (event) => {
    const { name, value, valueAsNumber, checked } = event.target;
    if (name === "scope") return changeScenario({ scope: value });
    if (name === "basis") return changeScenario({ basis: checked ? "fast" : "long" });
    // An emptied field goes back to its default, and an empty coating price to the catalogue.
    const typed = Number.isNaN(valueAsNumber) ? SCENARIO_DEFAULTS[name] : valueAsNumber, [low, high] = SCENARIO_LIMITS[name];
    changeScenario({ [name]: typed === null ? null : Math.min(high, Math.max(low, typed)) });
    if (state.selected) renderInspector();
  });
  // Shows the value in use once the field is left, in case it was limited or emptied.
  on("scenario-form", "change", (event) => { if (event.target.type === "number") event.target.value = state.scenario[event.target.name] ?? ""; });
  on("decision-reset", "click", () => {
    const { scenario, scope } = state.scenario;
    changeScenario({ ...SCENARIO_DEFAULTS, scenario, scope });
    fillScenarioForm();
    renderScenarioForm();
    if (state.selected) renderInspector();
  });
  on("decision-back", "click", () => changeScenario({ scope: "all" }));
  on("engineer", "toggle", () => { if ($("engineer").open) renderScenario(); });
  onData("decision-mode", "mode", (mode) => { state.decision.mode = mode; renderScenario(); });
  onData("scenario-deferral", "deferral", (months) => changeScenario({ deferral: Number(months) }));
  onData("scenario-wash", "wash", (percent) => changeScenario({ wash: Number(percent) }));
  onData("scenario-results", "scenario", (scenario) => changeScenario({ scenario }));
  onData("scenario-results", "asset", (scope) => changeScenario({ scope }));
  onData("scenario-results", "course", (course) => { state.decision.course = Number(course); renderScenario(); });
  onData("scenario-results", "wave", (wave) => {
    $(`wave-${wave}`).open = true;
    $(`wave-${wave}`).scrollIntoView({ block: "nearest" });
  });
  onData("scenario-results", "decide", decideAction);
  onData("decision-actions", "decide", decideAction);

  on("mission-form", "submit", (event) => {
    event.preventDefault();
    const { asset, point } = event.target.elements;
    addWaypoint(asset.value, Number(point.value));
  });
  on("mission-form", "input", (event) => { if (event.target.name === "asset") renderMissionPoints(); });
  onData("mission-presets", "preset", (source) => addPreset(source));
  onData("mission-verdict", "ready", setBlockedAside);
  onData("mission-better", "better", (action) => (action === "undo" ? undoMission() : applyOrder(action)));
  onData("mission-aside", "aside", (action, { dataset }) => (action === "add" ? addWaypoint : selectAsset)(dataset.asset, Number(dataset.point)));
  onData("mission-route", "stop", (order) => changeMission({ waypoints: state.mission.waypoints.filter((_, index) => index !== Number(order)) }));
  onData("mission-route", "route", (action) => (action === "undo" ? undoMission() : changeMission({ waypoints: [], aside: [] })));
  onData("crew-language", "crew", (language) => { Object.assign(state.mission, { language, crewNotice: null }); renderCrew(false); });
  on("crew-copy", "click", copyCrewBrief);
  on("crawler-form", "submit", (event) => event.preventDefault());
  fillCrawlerForm();
  // An emptied or impossible value falls back to the reference one.
  on("crawler-form", "input", ({ target: { name, valueAsNumber } }) => {
    const part = crawlerPart(name);
    changeCrawler({ ...state.crawler, [part]: { ...state.crawler[part], [name]: valueAsNumber / (CRAWLER_UNITS[name] ?? 1) } });
  });
  on("crawler-form", "change", fillCrawlerForm);
  on("crawler-reset", "click", () => { changeCrawler({ robot: ROBOT, limits: LIMITS }); fillCrawlerForm(); });
  on("mission-export", "click", exportMission);
  onData("forecast", "forecast", () => { loadForecast(); renderMission(); });

  on("order-download", "click", downloadOrder);
  on("order-copy", "click", copyOrder);

  on("field-form", "submit", (event) => { event.preventDefault(); saveReading(); });
  on("field-form", "input", (event) => {
    const { name, value } = event.target;
    state.field.notice = null;
    if (name === "asset") {
      aimField(value, 0);
      if (singlePanelLayout.matches) twin?.focusAsset(fieldAsset());
      else selectAsset(value, 0);
    } else if (name === "point") aimField(state.field.assetId, Number(value));
    else {
      if (name === "date") {
        state.field.date = value === today() ? null : value;
        keepMoisture();
      }
      $("field-notice").textContent = "";
      renderFieldPreview();
    }
  });
  onData("field-queue", "delete", deleteReading);
  onData("field-queue", "queue", (action) => (action === "sync" ? runSync() : exportReadings()));
  window.addEventListener("storage", (event) => {
    if (event.key === queue.key) refreshRecords();
    if (event.key === BRAND_KEY) { state.brand = readBrand(event.newValue); brandChanged(); }
  });
  on("update-button", "click", () => applyUpdate());
  on("install-button", "click", () => install());

  on("account-button", "click", () => openAuth());
  on("auth-close", "click", closeAuth);
  on("auth-guest", "click", closeAuth);
  // Escape closes the dialog without a click.
  on("auth-dialog", "close", rememberGuest);
  on("auth-form", "submit", (event) => { event.preventDefault(); submitAuth(); });
  onData("auth-modes", "auth-mode", (mode) => { state.auth.mode = mode; state.auth.notice = null; renderAuth(); });
  on("sign-out", "click", signOut);

  onData("climate", "open-region", (id) => {
    if (state.region === id) { state.region = null; renderClimate(); renderRegionMenu(); } else goToRegion(id);
  });
  onData("climate", "fly", (id) => { if (compactLayout.matches) openTab(null); goToRegion(id); });
  onData("climate", "metric", (metric) => { state.metric = metric; renderClimate(); });
  onData("climate", "retry", () => { state.dataFailed = false; renderClimate(); loadClimate(); });

  on("csv-file", "change", async (event) => { await importFile(event.target.files[0]); event.target.value = ""; });
  const dropzone = $("dropzone");
  for (const type of ["dragenter", "dragover"]) dropzone.addEventListener(type, (event) => { event.preventDefault(); dropzone.classList.add("is-over"); });
  for (const type of ["dragleave", "drop"]) dropzone.addEventListener(type, () => dropzone.classList.remove("is-over"));
  dropzone.addEventListener("drop", (event) => { event.preventDefault(); importFile(event.dataTransfer.files[0]); });
  on("sample-button", "click", () => importInspections(SAMPLE_CSV));
  $("sample-download").href = URL.createObjectURL(new Blob([SAMPLE_CSV], { type: "text/csv" }));
  on("reset-button", "click", () => {
    state.imports = [];
    rebuildAssets();
    state.notice = { key: "data.restored" };
    assess();
    renderSelection();
    $("sample-button").focus();
  });
  on("ping-button", "click", pingRobot);
  on("follow-packets", "change", (event) => savePreference(FOLLOW_KEY, event.target.checked ? "1" : "0"));
  onData("gateway", "copy", copyText);
  onData("gateway-log", "clear-simulated", clearSimulated);
  onData("key-list", "revoke", (id) => {
    const { name } = state.keys.find((key) => key.id === id);
    if (window.confirm(t("gateway.confirmRevoke", { name }))) changeKeys(() => revokeDeviceKey(cloud, id).then(() => null));
  });
  on("key-form", "submit", async (event) => {
    event.preventDefault();
    const form = event.target, button = form.querySelector("button"), name = form.elements.name.value.trim();
    if (!name || button.disabled) return;
    button.disabled = true;
    if (await changeKeys((owner) => createDeviceKey(cloud, owner, name))) form.reset();
    button.disabled = false;
  });
  for (const id of ["gateway-log", "telemetry-card"]) {
    onData(id, "packet", (packetId) => {
      const packet = state.packets.find((item) => item.id === packetId);
      if (packet) openPacket(packet);
    });
  }
  $("webhook-sample").textContent = `curl -X POST ${WEBHOOK_URL} \\
  -H "x-api-key: $RASD_DEVICE_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "asset_id": "TK-610",
    "course_number": 1,
    "thickness_mm": 17.9,
    "cui_detected": false,
    "device_id": "crawler-07",
    "device_type": "magnetic_crawler"
  }'`;
  on("report-button", "click", printReport);
  window.addEventListener("beforeprint", () => (state.passport.passport ? renderPassportSheet(state.passport) : renderReport()));

  for (const button of document.querySelectorAll("[data-tool]")) {
    button.addEventListener("click", () => {
      const tool = button.dataset.tool;
      if (tool === "basemap") {
        state.basemap = state.basemap === "dark" ? "satellite" : "dark";
        twin?.setBasemap(state.basemap);
        renderBasemapButton();
      } else if (tool === "ping") pingRobot();
      else if (tool === "home") goToRegion(HOME_REGION);
      else if (tool === "north") twin?.faceNorth();
      else twin?.zoomBy(tool === "zoomIn" ? 1 : -1);
    });
  }
  for (const layout of [compactLayout, singlePanelLayout]) {
    layout.addEventListener("change", () => {
      // A4 paper is narrower than both limits, so printing also fires this event.
      if (matchMedia("print").matches) return;
      renderSelection();
      updateLayout();
    });
  }
}

function showTooltip(hit) {
  const tooltip = $("map-tooltip");
  tooltip.hidden = !hit;
  if (!hit) return;
  const { asset, points } = shownAssessments().find((item) => item.asset.id === hit.assetId);
  const point = points[hit.point];
  show(tooltip, html`<b><bdi dir="ltr">${asset.tag}</bdi> ${localized(asset.name)}</b><span>${pointName(asset, hit.point)} • ${measure(point.reading.thickness, "mm", 1)} • ${lifeText(point.rul)}</span>${statusChip(point.status)}`);
  tooltip.style.transform = `translate(${Math.min(hit.x + 16, window.innerWidth - tooltip.offsetWidth - 12)}px, ${Math.min(hit.y + 16, window.innerHeight - tooltip.offsetHeight - 12)}px)`;
}

setLanguage(readPreference(LANGUAGE_KEY) ?? "ar");
state.brand = readBrand(readPreference(BRAND_KEY));
state.account = savedAccount(() => localStorage);
state.records = accountRecords();
rebuildAssets();
twin = createTwin({
  container: $("map"), overlay: $("map-overlay"), attribution: $("map-attribution"), assets: state.assets,
  onSelect: pickOnMap, onRegion: goToRegion, onHover: showTooltip,
});
$("map-fallback").hidden = Boolean(twin);
bindEvents();
applyLanguage();
updateLayout(false);
twin?.home({ duration: 0 });
if (new URLSearchParams(location.search).get("action") === "inspect") openTab("field");
loadClimate().then(loadArchive);
loadPhotos();
checkPassportLink();
startAccount();
setInterval(() => { loadClimate(); runSync(); }, REFRESH_MS);
watchInstall((next) => { install = next; renderConnection(); });
watchConnection((online) => {
  const returned = online && state.online === false;
  state.online = online;
  state.sync = null;
  renderConnection();
  if (returned) {
    loadClimate();
    if (stopFollowing) followAccount();
  }
  renderGateway();
  runSync();
});
startServiceWorker({
  onState(next) { state.offlineReady = next; renderConnection(); },
  onUpdate(next) { applyUpdate = next; renderConnection(); },
  onData: (path) => (path.endsWith(".csv") ? loadArchive() : loadClimate()),
});
